package otel

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	commonpb "go.opentelemetry.io/proto/otlp/common/v1"
	tracepb "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
)

// maxSpans is the in-memory cap for spans within a session.
// Large enough that within a typical local dev session spans never roll off.
const maxSpans = 10_000

// minValidStartUnixNano is the sanity floor for span start timestamps:
// 2000-01-01T00:00:00Z in Unix nanoseconds. Anything below it (zero, absent,
// relative/monotonic values, or seconds mistakenly sent in the nano field)
// cannot be a real wall-clock time for a local dev session, so we fall back
// to the time the payload was received and mark the span as estimated.
const minValidStartUnixNano = 946_684_800_000_000_000

// SpanEvent is a timestamped event attached to a span (OTel span event / Jaeger log).
type SpanEvent struct {
	TimeMs int64             `json:"timeMs"`
	Name   string            `json:"name"`
	Attrs  map[string]string `json:"attrs,omitempty"`
}

func spanEvent(e *tracepb.Span_Event) SpanEvent {
	return SpanEvent{
		TimeMs: int64(e.TimeUnixNano) / 1_000_000,
		Name:   e.Name,
		Attrs:  attrsMap(e.Attributes),
	}
}

// Keep library identifiers such as crate::module and @org/package. A rejected
// guest scope must remain distinct from an older exporter with no scope.
var scopeIdentifier = regexp.MustCompile(`^@?[A-Za-z0-9_][A-Za-z0-9_-]*((::|[./])[A-Za-z0-9_][A-Za-z0-9_-]*)*$`)

func scopeName(name string) string {
	if name == "" || (len(name) <= 128 && scopeIdentifier.MatchString(name)) {
		return name
	}
	return "other"
}

// Span is a simplified representation of an OTel span for the dashboard UI.
type Span struct {
	TraceID    string            `json:"traceId"`
	SpanID     string            `json:"spanId"`
	ParentID   string            `json:"parentId,omitempty"`
	Name       string            `json:"name"`
	Kind       string            `json:"kind,omitempty"`
	Scope      string            `json:"scope,omitempty"`
	Component  string            `json:"component,omitempty"`
	StartTime  time.Time         `json:"startTime"`
	Duration   int64             `json:"durationMs"`           // whole milliseconds for existing clients
	DurationNs int64             `json:"durationNs,omitempty"` // preserve the OTLP precision for fast local handlers
	Status     string            `json:"status"`
	Attrs      map[string]string `json:"attrs,omitempty"`
	Events     []SpanEvent       `json:"events,omitempty"`
	// TimeEstimated is true when the span arrived with a zero/absent or
	// implausible start_time_unix_nano and StartTime was substituted with the
	// time the payload reached the receiver. The UI marks such timestamps as
	// approximate instead of rendering near-epoch times.
	TimeEstimated bool `json:"timeEstimated,omitempty"`
}

// Receiver is a lightweight OTLP/HTTP trace receiver that accepts both
// application/x-protobuf (Spin default) and application/json payloads.
// If forwardTo is non-empty, every raw payload is also forwarded there
// asynchronously so multiple dashboard instances can share a central backend
// (e.g. Jaeger, Tempo) for cross-app distributed trace stitching.
type Receiver struct {
	mu        sync.RWMutex
	spans     []Span
	total     uint64        // append position, including evicted spans
	changed   chan struct{} // shared notification for readers waiting at the tail
	forwardTo string
	client    *http.Client
}

// NewReceiver creates a new OTel trace receiver.
// forwardTo is an optional base URL (e.g. "http://localhost:4317") to forward
// raw OTLP payloads to before local filtering. An empty string disables it.
func NewReceiver(forwardTo string) *Receiver {
	r := &Receiver{forwardTo: strings.TrimRight(forwardTo, "/")}
	if forwardTo != "" {
		r.client = &http.Client{Timeout: 5 * time.Second}
	}
	return r
}

// Spans returns a copy of all stored spans (most recent last).
func (r *Receiver) Spans() []Span {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Span, len(r.spans))
	copy(out, r.spans)
	return out
}

// RecordSpan records an operation performed by Dash itself, such as a Hurl
// test run. Child spans exported by Spin are attached through traceparent.
func (r *Receiver) RecordSpan(span Span) {
	r.recordSpans([]Span{span})
}

func (r *Receiver) recordSpans(spans []Span) {
	if len(spans) == 0 {
		return
	}
	r.mu.Lock()
	r.spans = append(r.spans, spans...)
	if len(r.spans) > maxSpans {
		r.spans = r.spans[len(r.spans)-maxSpans:]
	}
	r.total += uint64(len(spans))
	if r.changed != nil {
		close(r.changed)
		r.changed = nil
	}
	r.mu.Unlock()
}

// HandleOTLP is the HTTP handler for POST /v1/traces.
// It accepts application/x-protobuf (Spin default) and application/json.
func (r *Receiver) HandleOTLP(w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	body, err := io.ReadAll(io.LimitReader(req.Body, 4<<20))
	if err != nil {
		http.Error(w, "read error", http.StatusBadRequest)
		return
	}
	defer func() { _ = req.Body.Close() }()

	ct := req.Header.Get("Content-Type")

	// Forward raw payload to the upstream collector before any parsing so
	// that even payloads we fail to decode still reach the central backend.
	if r.forwardTo != "" {
		go r.forward(r.forwardTo+"/v1/traces", ct, body)
	}

	received := time.Now()
	var spans []Span
	if strings.Contains(ct, "application/x-protobuf") {
		spans, err = parseOTLPProto(body, received)
	} else {
		spans, err = parseOTLPJSON(body, received)
	}

	// Never return an error to the client — we must not block the Spin app.
	if err == nil && len(spans) > 0 {
		kept := spans[:0]
		for _, s := range spans {
			if isNoiseSpan(s) {
				continue
			}
			if isSQLiteSpan(s) {
				redactSQLiteSpan(&s)
			} else if (s.Scope == "" || s.Scope == "spin") && (s.Name == "wit-bindgen import" || s.Name == "wit-bindgen export") {
				redactWITSpan(&s)
			}
			kept = append(kept, s)
		}
		if len(kept) > 0 {
			r.recordSpans(kept)
		}
	}

	w.WriteHeader(http.StatusOK)
}

// Ignore isolated connection setup. On a WASI 0.3 worker a client span may
// have its own trace even when the operation ran during an HTTP request.
// Retain those operations with their exported IDs and redact SQL as usual.
func isNoiseSpan(s Span) bool {
	// A guest may start its own trace with the same names as Spin setup spans.
	if s.ParentID != "" || (s.Scope != "" && s.Scope != "spin") {
		return false
	}
	if s.Name == "connect" || strings.HasPrefix(s.Name, "connect ") {
		return true
	}
	return isSQLiteSpan(s) && s.Kind != "client"
}

// Wasmtime can log call arguments and results as events at TRACE level.
// Keep the public interface identifiers only, including for custom hosts.
var witModule = regexp.MustCompile(`^([a-z][a-z0-9-]*:[a-z][a-z0-9-]*/)?[a-z][a-z0-9-]*(@[0-9][0-9a-z.-]*)?$`)
var witFunction = regexp.MustCompile(`^(\[(method|static)\][a-z][a-z0-9-]*\.|\[constructor\])?[a-z][a-z0-9-]*$`)

func redactWITSpan(s *Span) {
	attrs := make(map[string]string, 2)
	if name := s.Attrs["module"]; len(name) <= 256 && witModule.MatchString(name) {
		attrs["module"] = name
	}
	if name := s.Attrs["function"]; len(name) <= 160 && witFunction.MatchString(name) {
		attrs["function"] = name
	}
	s.Attrs = attrs
	s.Events = nil
	s.Component = ""
}

func isSQLiteSpan(s Span) bool {
	return strings.HasPrefix(s.Name, "spin_sqlite.") ||
		s.Attrs["db.system.name"] == "sqlite" || s.Attrs["db.system"] == "sqlite"
}

// Older exporters can put SQL in the name, attributes or error events.
// Retain only fixed metadata for local consumers. The optional OTLP relay
// sends the original payload independently, before decoding.
func redactSQLiteSpan(s *Span) {
	switch s.Name {
	case "spin_sqlite.open", "spin_sqlite.execute":
	default:
		s.Name = "sqlite.query"
	}
	attrs := map[string]string{"db.system.name": "sqlite"}
	if s.Attrs["code.namespace"] == "spin_factor_sqlite::host" {
		attrs["code.namespace"] = "spin_factor_sqlite::host"
	}
	// Scope describes the resolved connection without identifying a database or instance.
	if scope := s.Attrs["spin.sqlite.scope"]; scope == "instance" || scope == "shared" {
		attrs["spin.sqlite.scope"] = scope
	}
	s.Attrs = attrs
	s.Events = nil
	// Retain the guest/runtime distinction without a guest-supplied label.
	if s.Scope != "" && s.Scope != "spin" {
		s.Scope = "other"
	}
	// Component may have been copied from an attribute. The enclosing
	// handler identifies the owning component.
	s.Component = ""
}

// forward fires a best-effort POST of body to url, preserving the original
// Content-Type.  Errors are intentionally silenced — a slow or unavailable
// upstream must never stall the local Spin app.
func (r *Receiver) forward(url, contentType string, body []byte) {
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", contentType)
	resp, err := r.client.Do(req)
	if err != nil {
		return
	}
	_ = resp.Body.Close()
}

// parseOTLPProto decodes an OTLP ExportTraceServiceRequest protobuf payload.
//
// ExportTraceServiceRequest has a single field:
//
//	repeated ResourceSpans resource_spans = 1;
//
// We decode the outer wrapper manually using protowire to avoid importing the
// collector/trace/v1 package which drags in grpc-gateway dependencies.
//
// received is the wall-clock time the payload arrived; it is used as the
// fallback StartTime for spans that carry no plausible start timestamp.
func parseOTLPProto(data []byte, received time.Time) ([]Span, error) {
	var spans []Span
	b := data
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			break
		}
		b = b[n:]

		// Field 1 = resource_spans (bytes / embedded message)
		if num == 1 && typ == protowire.BytesType {
			val, n := protowire.ConsumeBytes(b)
			if n < 0 {
				break
			}
			b = b[n:]

			var rs tracepb.ResourceSpans
			if err := proto.Unmarshal(val, &rs); err != nil {
				continue
			}
			spans = append(spans, resourceSpansToSpans(&rs, received)...)
		} else {
			// Unknown field — skip its value so we stay in sync.
			n := protowire.ConsumeFieldValue(num, typ, b)
			if n < 0 {
				break
			}
			b = b[n:]
		}
	}
	return spans, nil
}

func resourceSpansToSpans(rs *tracepb.ResourceSpans, received time.Time) []Span {
	component := ""
	if rs.Resource != nil {
		component = attrString(rs.Resource.Attributes, "service.name")
	}

	var spans []Span
	for _, ss := range rs.ScopeSpans {
		scope := scopeName(ss.GetScope().GetName())
		for _, s := range ss.Spans {
			durationNs := int64(0)
			if s.EndTimeUnixNano > s.StartTimeUnixNano {
				durationNs = int64(s.EndTimeUnixNano - s.StartTimeUnixNano)
			}

			attrs := make(map[string]string, len(s.Attributes))
			for _, kv := range s.Attributes {
				if v := attrStringKV(kv); v != "" {
					attrs[kv.Key] = v
				}
			}

			status := "OK"
			if s.Status != nil && s.Status.Code == tracepb.Status_STATUS_CODE_ERROR {
				status = "ERROR"
			}
			if status == "OK" {
				status = inferHTTPStatus(attrs, s.Kind)
			}

			// Trim all-zero parent IDs (root spans).
			parentID := hex.EncodeToString(s.ParentSpanId)
			if isZeroHex(parentID) {
				parentID = ""
			}

			// Prefer span-level component_id (set by Spin per-span) over the
			// resource-level service.name, which is the same for every span in
			// the batch and often reflects only one component or the app name.
			spanComponent := component
			if c := attrs["component_id"]; c != "" {
				spanComponent = c
			} else if c := attrs["component"]; c != "" {
				spanComponent = c
			}

			// Parse span events (embedded logs from Spin components via tracing::event!).
			var events []SpanEvent
			for _, e := range s.Events {
				events = append(events, spanEvent(e))
			}

			// Spans occasionally arrive with a zero/absent or relative (e.g.
			// monotonic-since-process-start) start timestamp. Rendering those
			// as near-epoch wall-clock times is misleading, so fall back to
			// the payload arrival time and flag the span as estimated. The
			// duration is still taken from the end-start delta above, which
			// remains valid even for relative clocks.
			startTime := time.Unix(0, int64(s.StartTimeUnixNano))
			timeEstimated := false
			if s.StartTimeUnixNano < minValidStartUnixNano {
				startTime = received
				timeEstimated = true
			}

			spans = append(spans, Span{
				TraceID:       hex.EncodeToString(s.TraceId),
				SpanID:        hex.EncodeToString(s.SpanId),
				ParentID:      parentID,
				Name:          s.Name,
				Kind:          spanKind(s.Kind),
				Scope:         scope,
				Component:     spanComponent,
				StartTime:     startTime,
				Duration:      durationNs / 1_000_000,
				DurationNs:    durationNs,
				Status:        status,
				Attrs:         attrs,
				Events:        events,
				TimeEstimated: timeEstimated,
			})
		}
	}
	return spans
}

// Do not infer the role from the presence or absence of a parent. In
// particular, an outbound client may be the root of its own trace.
func spanKind(kind tracepb.Span_SpanKind) string {
	switch kind {
	case tracepb.Span_SPAN_KIND_INTERNAL:
		return "internal"
	case tracepb.Span_SPAN_KIND_SERVER:
		return "server"
	case tracepb.Span_SPAN_KIND_CLIENT:
		return "client"
	case tracepb.Span_SPAN_KIND_PRODUCER:
		return "producer"
	case tracepb.Span_SPAN_KIND_CONSUMER:
		return "consumer"
	}
	return ""
}

func jsonSpanKind(raw json.RawMessage) tracepb.Span_SpanKind {
	// OTLP JSON uses numeric enums. Some exporters send protobuf enum names.
	value := strings.Trim(string(raw), `"`)
	if n, ok := tracepb.Span_SpanKind_value[value]; ok {
		return tracepb.Span_SpanKind(n)
	}
	n, _ := strconv.ParseInt(value, 10, 32)
	return tracepb.Span_SpanKind(n)
}

// A handler returning a validation error can be working as intended. Follow
// OTel HTTP conventions for 4xx responses unless the exporter reported ERROR.
func inferHTTPStatus(attrs map[string]string, kind tracepb.Span_SpanKind) string {
	raw := attrs["http.response.status_code"]
	if raw == "" {
		raw = attrs["http.status_code"]
	}
	code, _ := strconv.Atoi(raw)
	if code <= 599 && (code >= 500 || (code >= 400 && kind == tracepb.Span_SPAN_KIND_CLIENT)) {
		return "ERROR"
	}
	return "OK"
}

func isZeroHex(s string) bool {
	for _, c := range s {
		if c != '0' {
			return false
		}
	}
	return true
}

func attrString(attrs []*commonpb.KeyValue, key string) string {
	for _, kv := range attrs {
		if kv.Key == key {
			return attrStringKV(kv)
		}
	}
	return ""
}

func attrStringKV(kv *commonpb.KeyValue) string {
	if kv == nil || kv.Value == nil {
		return ""
	}
	switch v := kv.Value.Value.(type) {
	case *commonpb.AnyValue_StringValue:
		return v.StringValue
	case *commonpb.AnyValue_IntValue:
		return strconv.FormatInt(v.IntValue, 10)
	case *commonpb.AnyValue_DoubleValue:
		return strconv.FormatFloat(v.DoubleValue, 'f', -1, 64)
	case *commonpb.AnyValue_BoolValue:
		if v.BoolValue {
			return "true"
		}
		return "false"
	case *commonpb.AnyValue_BytesValue:
		return hex.EncodeToString(v.BytesValue)
	}
	return ""
}

// parseOTLPJSON parses the OTLP JSON trace export format.
// received is the fallback StartTime for spans without a plausible timestamp.
func parseOTLPJSON(data []byte, received time.Time) ([]Span, error) {
	var root struct {
		ResourceSpans []struct {
			Resource struct {
				Attributes []jsonKV `json:"attributes"`
			} `json:"resource"`
			ScopeSpans []struct {
				Scope struct {
					Name string `json:"name"`
				} `json:"scope"`
				Spans []struct {
					TraceID      string            `json:"traceId"`
					SpanID       string            `json:"spanId"`
					ParentSpanID string            `json:"parentSpanId"`
					Kind         json.RawMessage   `json:"kind"`
					Name         string            `json:"name"`
					StartTime    string            `json:"startTimeUnixNano"`
					EndTime      string            `json:"endTimeUnixNano"`
					Attributes   []jsonKV          `json:"attributes"`
					Events       []json.RawMessage `json:"events"`
					Status       struct {
						Code json.RawMessage `json:"code"`
					} `json:"status"`
				} `json:"spans"`
			} `json:"scopeSpans"`
		} `json:"resourceSpans"`
	}

	if err := json.Unmarshal(data, &root); err != nil {
		return nil, err
	}

	var spans []Span
	for _, rs := range root.ResourceSpans {
		component := jsonKVString(rs.Resource.Attributes, "service.name")
		for _, ss := range rs.ScopeSpans {
			scope := scopeName(ss.Scope.Name)
			for _, s := range ss.Spans {
				startNs := parseNano(s.StartTime)
				endNs := parseNano(s.EndTime)
				durationNs := int64(0)
				if endNs > startNs {
					durationNs = endNs - startNs
				}
				attrs := make(map[string]string, len(s.Attributes))
				for _, kv := range s.Attributes {
					if v, ok := kv.stringVal(); ok {
						attrs[kv.Key] = v
					}
				}
				kind := jsonSpanKind(s.Kind)
				status := inferHTTPStatus(attrs, kind)
				if code := strings.Trim(string(s.Status.Code), `"`); code == "2" || code == "STATUS_CODE_ERROR" {
					status = "ERROR"
				}
				parentID := strings.ToLower(s.ParentSpanID)
				if isZeroHex(parentID) {
					parentID = ""
				}
				// Prefer span-level component_id over resource service.name.
				spanComponent := component
				if c := attrs["component_id"]; c != "" {
					spanComponent = c
				} else if c := attrs["component"]; c != "" {
					spanComponent = c
				}
				// Same received-time fallback as the protobuf path: never
				// surface near-epoch times from zero/relative start stamps.
				startTime := time.Unix(0, startNs)
				timeEstimated := false
				if startNs < minValidStartUnixNano {
					startTime = received
					timeEstimated = true
				}
				// Decode each event separately so a malformed event cannot
				// discard the surrounding span or the rest of the batch.
				var events []SpanEvent
				for _, raw := range s.Events {
					var event tracepb.Span_Event
					if err := (protojson.UnmarshalOptions{DiscardUnknown: true}).Unmarshal(raw, &event); err == nil {
						events = append(events, spanEvent(&event))
					}
				}
				spans = append(spans, Span{
					TraceID:       strings.ToLower(s.TraceID),
					SpanID:        strings.ToLower(s.SpanID),
					ParentID:      parentID,
					Name:          s.Name,
					Kind:          spanKind(kind),
					Scope:         scope,
					Component:     spanComponent,
					StartTime:     startTime,
					Duration:      durationNs / 1_000_000,
					DurationNs:    durationNs,
					Status:        status,
					Attrs:         attrs,
					Events:        events,
					TimeEstimated: timeEstimated,
				})
			}
		}
	}
	return spans, nil
}

type jsonKV struct {
	Key   string `json:"key"`
	Value struct {
		StringValue string `json:"stringValue"`
		IntValue    string `json:"intValue"`
	} `json:"value"`
}

func (kv jsonKV) stringVal() (string, bool) {
	if kv.Value.StringValue != "" {
		return kv.Value.StringValue, true
	}
	if kv.Value.IntValue != "" {
		return kv.Value.IntValue, true
	}
	return "", false
}

func jsonKVString(attrs []jsonKV, key string) string {
	for _, a := range attrs {
		if a.Key == key {
			v, _ := a.stringVal()
			return v
		}
	}
	return ""
}

func parseNano(s string) int64 {
	var n int64
	for _, c := range s {
		if c >= '0' && c <= '9' {
			n = n*10 + int64(c-'0')
		}
	}
	return n
}

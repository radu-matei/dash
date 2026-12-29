package otel

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	commonpb "go.opentelemetry.io/proto/otlp/common/v1"
	tracepb "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
)

// received is a fixed wall-clock instant injected into the parsers so the
// fallback behaviour is deterministic in tests.
var received = time.Date(2026, 8, 7, 12, 0, 0, 0, time.UTC)

// mustHex decodes a hex string or fails the test.
func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatalf("bad hex %q: %v", s, err)
	}
	return b
}

// protoPayload wraps ResourceSpans messages into an ExportTraceServiceRequest
// wire payload (field 1, repeated), matching what parseOTLPProto expects.
func protoPayload(t *testing.T, rss ...*tracepb.ResourceSpans) []byte {
	t.Helper()
	var out []byte
	for _, rs := range rss {
		b, err := proto.Marshal(rs)
		if err != nil {
			t.Fatalf("marshal ResourceSpans: %v", err)
		}
		out = protowire.AppendTag(out, 1, protowire.BytesType)
		out = protowire.AppendBytes(out, b)
	}
	return out
}

func spansByTrace(spans []Span) map[string][]Span {
	m := make(map[string][]Span)
	for _, s := range spans {
		m[s.TraceID] = append(m[s.TraceID], s)
	}
	return m
}

const (
	traceA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	traceB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

// validStart is a plausible wall-clock start time (well after 2000-01-01).
var validStart = uint64(time.Date(2026, 8, 7, 11, 59, 58, 0, time.UTC).UnixNano())

// TestParseProtoGroupsSpansByTraceID feeds one rooted trace (root + child)
// plus a set of parentless spans with a second trace ID. The UI groups
// spans by trace ID even when no root span was received.
func TestParseProtoGroupsSpansByTraceID(t *testing.T) {
	rooted := &tracepb.ResourceSpans{
		ScopeSpans: []*tracepb.ScopeSpans{{
			Spans: []*tracepb.Span{
				{
					TraceId: mustHex(t, traceA), SpanId: mustHex(t, "0000000000000001"),
					// All-zero parent must be trimmed to "" (root span).
					ParentSpanId:      mustHex(t, "0000000000000000"),
					Name:              "GET /api/orders",
					StartTimeUnixNano: validStart, EndTimeUnixNano: validStart + 5_000_000,
				},
				{
					TraceId: mustHex(t, traceA), SpanId: mustHex(t, "0000000000000002"),
					ParentSpanId:      mustHex(t, "0000000000000001"),
					Name:              "execute_wasm_component api",
					StartTimeUnixNano: validStart + 1_000_000, EndTimeUnixNano: validStart + 4_000_000,
				},
			},
		}},
	}
	// Three spans, one shared trace id, no root ever arrives (each points at a
	// parent span that was never exported).
	orphans := &tracepb.ResourceSpans{
		ScopeSpans: []*tracepb.ScopeSpans{{
			Spans: []*tracepb.Span{
				{
					TraceId: mustHex(t, traceB), SpanId: mustHex(t, "00000000000000a1"),
					ParentSpanId:      mustHex(t, "00000000000000ff"),
					Name:              "SELECT * FROM cells",
					StartTimeUnixNano: validStart, EndTimeUnixNano: validStart + 1_000_000,
				},
				{
					TraceId: mustHex(t, traceB), SpanId: mustHex(t, "00000000000000a2"),
					ParentSpanId:      mustHex(t, "00000000000000ff"),
					Name:              "INSERT INTO cells",
					StartTimeUnixNano: validStart + 1_000_000, EndTimeUnixNano: validStart + 2_000_000,
				},
				{
					TraceId: mustHex(t, traceB), SpanId: mustHex(t, "00000000000000a3"),
					ParentSpanId:      mustHex(t, "00000000000000ff"),
					Name:              "DELETE FROM cells",
					StartTimeUnixNano: validStart + 2_000_000, EndTimeUnixNano: validStart + 3_000_000,
				},
			},
		}},
	}

	spans, err := parseOTLPProto(protoPayload(t, rooted, orphans), received)
	if err != nil {
		t.Fatalf("parseOTLPProto: %v", err)
	}
	if len(spans) != 5 {
		t.Fatalf("got %d spans, want 5", len(spans))
	}

	byTrace := spansByTrace(spans)
	if len(byTrace) != 2 {
		t.Fatalf("got %d distinct trace ids, want 2 (spans sharing a trace id must stay one trace)", len(byTrace))
	}
	if n := len(byTrace[traceA]); n != 2 {
		t.Errorf("rooted trace has %d spans, want 2", n)
	}
	if n := len(byTrace[traceB]); n != 3 {
		t.Errorf("orphan trace has %d spans, want 3", n)
	}

	// The rooted trace must contain exactly one span with an empty ParentID.
	roots := 0
	for _, s := range byTrace[traceA] {
		if s.ParentID == "" {
			roots++
		}
	}
	if roots != 1 {
		t.Errorf("rooted trace has %d root spans, want 1 (all-zero parent id must be trimmed)", roots)
	}

	// The orphan trace must have no root but keep its dangling parent ids so
	// the UI can flag it as incomplete.
	for _, s := range byTrace[traceB] {
		if s.ParentID != "00000000000000ff" {
			t.Errorf("orphan span %s parent = %q, want dangling 00000000000000ff", s.SpanID, s.ParentID)
		}
	}
}

// TestParseProtoStartTimeFallback covers zero, relative (monotonic-style), and
// plausible start timestamps. Implausible ones must fall back to the received
// time and be marked estimated; plausible ones must pass through untouched.
func TestParseProtoStartTimeFallback(t *testing.T) {
	cases := []struct {
		name          string
		startNano     uint64
		endNano       uint64
		wantEstimated bool
		wantStart     time.Time
		wantDuration  int64
	}{
		{"zero start", 0, 0, true, received, 0},
		{"fast handler", validStart, validStart + 123456, false, time.Unix(0, int64(validStart)), 0},
		// ~30s since process start: a relative/monotonic clock leaking into
		// the field. Duration still derives from the end-start delta.
		{"relative start", 30_085_000_000, 30_090_000_000, true, received, 5},
		// Epoch seconds mistakenly written into the nano field.
		{"seconds in nano field", 1_775_000_000, 1_775_000_000, true, received, 0},
		{"plausible start", validStart, validStart + 12_000_000, false, time.Unix(0, int64(validStart)), 12},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rs := &tracepb.ResourceSpans{
				ScopeSpans: []*tracepb.ScopeSpans{{
					Spans: []*tracepb.Span{{
						TraceId: mustHex(t, traceA), SpanId: mustHex(t, "0000000000000001"),
						Name:              "connect",
						StartTimeUnixNano: tc.startNano, EndTimeUnixNano: tc.endNano,
					}},
				}},
			}
			spans, err := parseOTLPProto(protoPayload(t, rs), received)
			if err != nil {
				t.Fatalf("parseOTLPProto: %v", err)
			}
			if len(spans) != 1 {
				t.Fatalf("got %d spans, want 1", len(spans))
			}
			s := spans[0]
			if s.TimeEstimated != tc.wantEstimated {
				t.Errorf("TimeEstimated = %v, want %v", s.TimeEstimated, tc.wantEstimated)
			}
			if !s.StartTime.Equal(tc.wantStart) {
				t.Errorf("StartTime = %v, want %v", s.StartTime, tc.wantStart)
			}
			if s.DurationNs != int64(tc.endNano-tc.startNano) {
				t.Errorf("DurationNs = %d, want %d", s.DurationNs, tc.endNano-tc.startNano)
			}
			if s.Duration != tc.wantDuration {
				t.Errorf("Duration = %d, want %d", s.Duration, tc.wantDuration)
			}
		})
	}
}

// TestParseJSONStartTimeFallback mirrors the fallback test for the OTLP/JSON
// path, including a span with the field entirely absent.
func TestParseJSONStartTimeFallback(t *testing.T) {
	payload := []byte(fmt.Sprintf(`{
	  "resourceSpans": [{
	    "scopeSpans": [{
	      "spans": [
	        {"traceId": %q, "spanId": "0000000000000001", "name": "no timestamps"},
	        {"traceId": %q, "spanId": "0000000000000002", "name": "relative",
	         "startTimeUnixNano": "30085000000", "endTimeUnixNano": "30090000000"},
	        {"traceId": %q, "spanId": "0000000000000003", "name": "plausible",
	         "startTimeUnixNano": "%d", "endTimeUnixNano": "%d"}
	      ]
	    }]
	  }]
	}`, traceA, traceA, traceA, validStart, validStart+7_123_456))

	spans, err := parseOTLPJSON(payload, received)
	if err != nil {
		t.Fatalf("parseOTLPJSON: %v", err)
	}
	if len(spans) != 3 {
		t.Fatalf("got %d spans, want 3", len(spans))
	}

	if byTrace := spansByTrace(spans); len(byTrace) != 1 {
		t.Fatalf("got %d distinct trace ids, want 1", len(byTrace))
	}

	for _, s := range spans[:2] {
		if !s.TimeEstimated {
			t.Errorf("span %q: TimeEstimated = false, want true", s.Name)
		}
		if !s.StartTime.Equal(received) {
			t.Errorf("span %q: StartTime = %v, want received %v", s.Name, s.StartTime, received)
		}
	}
	if s := spans[1]; s.Duration != 5 {
		t.Errorf("relative span duration = %d, want 5 (end-start delta stays valid)", s.Duration)
	}
	if s := spans[2]; s.DurationNs != 7_123_456 || s.Duration != 7 {
		t.Errorf("JSON duration lost precision: %d ns, %d ms", s.DurationNs, s.Duration)
	}
	if s := spans[2]; s.TimeEstimated || !s.StartTime.Equal(time.Unix(0, int64(validStart))) {
		t.Errorf("plausible span mangled: estimated=%v start=%v", s.TimeEstimated, s.StartTime)
	}
}

// TestHandleOTLPStoresSpans exercises the HTTP ingest path end to end: spans
// posted as OTLP JSON land in the store, zero-timestamp spans get a
// received-time fallback near "now", and the handler never errors out.
func TestHandleOTLPStoresSpans(t *testing.T) {
	payload := []byte(fmt.Sprintf(`{
	  "resourceSpans": [{
	    "scopeSpans": [{
	      "spans": [
	        {"traceId": %q, "spanId": "0000000000000001", "name": "GET /",
	         "startTimeUnixNano": "%d", "endTimeUnixNano": "%d"},
	        {"traceId": %q, "spanId": "00000000000000a1", "parentSpanId": "00000000000000ff",
	         "name": "connect"}
	      ]
	    }]
	  }]
	}`, traceA, validStart, validStart+3_000_000, traceB))

	recv := NewReceiver("")
	before := time.Now()
	req := httptest.NewRequest("POST", "/v1/traces", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	recv.HandleOTLP(w, req)
	after := time.Now()

	if w.Code != 200 {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	spans := recv.Spans()
	if len(spans) != 2 {
		t.Fatalf("stored %d spans, want 2", len(spans))
	}

	orphan := spans[1]
	if !orphan.TimeEstimated {
		t.Errorf("zero-timestamp span not marked TimeEstimated")
	}
	if orphan.StartTime.Before(before) || orphan.StartTime.After(after) {
		t.Errorf("fallback StartTime %v not within receive window [%v, %v]", orphan.StartTime, before, after)
	}
	if orphan.ParentID != "00000000000000ff" {
		t.Errorf("orphan ParentID = %q, want dangling 00000000000000ff", orphan.ParentID)
	}
}

func TestHTTPFailureInference(t *testing.T) {
	const payload = `{"resourceSpans":[{"scopeSpans":[{"spans":[
		{"kind":"SPAN_KIND_CLIENT", "attributes":[{"key":"http.status_code","value":{"intValue":"403"}}]},
		{"kind":2, "attributes":[{"key":"http.response.status_code","value":{"intValue":"404"}}]},
		{"kind":3, "attributes":[{"key":"http.response.status_code","value":{"intValue":"404"}}]},
		{"attributes":[{"key":"http.status_code","value":{"intValue":"503"}}]},
		{"status":{"code":2},"attributes":[{"key":"http.response.status_code","value":{"intValue":"400"}}]},
		{"attributes":[{"key":"http.response.status_code","value":{"intValue":"409"}}]}
	]}]}]}`
	spans, err := parseOTLPJSON([]byte(payload), received)
	if err != nil || len(spans) != 6 {
		t.Fatalf("got %d spans, err %v", len(spans), err)
	}
	for i, want := range []string{"ERROR", "OK", "ERROR", "ERROR", "ERROR", "OK"} {
		if got := spans[i].Status; got != want {
			t.Errorf("span %d status %q, want %q", i, got, want)
		}
	}
}

func TestSpanKindAndParentSurviveBothEncodings(t *testing.T) {
	const root = "1234567890abcdef"
	const child = "1234567890abcdee"
	payload := protoPayload(t, &tracepb.ResourceSpans{
		ScopeSpans: []*tracepb.ScopeSpans{{Spans: []*tracepb.Span{
			{TraceId: mustHex(t, traceA), SpanId: mustHex(t, root), ParentSpanId: make([]byte, 8), Kind: tracepb.Span_SPAN_KIND_SERVER},
			{TraceId: mustHex(t, traceB), SpanId: mustHex(t, root), Kind: tracepb.Span_SPAN_KIND_CLIENT, Status: &tracepb.Status{Code: tracepb.Status_STATUS_CODE_ERROR}},
			{TraceId: mustHex(t, traceB), SpanId: mustHex(t, child), ParentSpanId: mustHex(t, root), Kind: tracepb.Span_SPAN_KIND_INTERNAL},
		}}},
	})
	binarySpans, err := parseOTLPProto(payload, received)
	if err != nil {
		t.Fatal(err)
	}
	jsonSpans, err := parseOTLPJSON([]byte(`{"resourceSpans":[{"scopeSpans":[{"spans":[
		{"traceId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","spanId":"1234567890abcdef","parentSpanId":"0000000000000000","kind":2},
		{"traceId":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","spanId":"1234567890ABCDEF","kind":"SPAN_KIND_CLIENT","status":{"code":"STATUS_CODE_ERROR"}},
		{"traceId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","spanId":"1234567890abcdee","parentSpanId":"1234567890ABCDEF","kind":1}
	]}]}]}`), received)
	if err != nil {
		t.Fatal(err)
	}
	for _, spans := range [][]Span{binarySpans, jsonSpans} {
		if len(spans) != 3 || spans[0].Kind != "server" || spans[0].ParentID != "" ||
			spans[1].Kind != "client" || spans[1].ParentID != "" || spans[1].Status != "ERROR" ||
			spans[2].Kind != "internal" || spans[2].TraceID != spans[1].TraceID || spans[2].ParentID != spans[1].SpanID ||
			spans[0].TraceID == spans[1].TraceID {
			t.Fatalf("lost span roles or linked separate requests: %+v", spans)
		}
	}
}

func TestScopeName(t *testing.T) {
	for _, name := range []string{"", "spin", "app::http_client", "@org/guest-otel", "github.com/team/lib/v2", strings.Repeat("x", 128)} {
		if got := scopeName(name); got != name {
			t.Errorf("scopeName(%q) = %q", name, got)
		}
	}
	for _, name := range []string{"spin ", "spin\n", "https://private", "/tmp/file", "../file", "user@example.com", "query?key=private", "run(private)", strings.Repeat("x", 129)} {
		if got := scopeName(name); got != "other" {
			t.Errorf("unsafe scope %q became %q", name, got)
		}
	}
}

func TestGuestSpanBetweenHandlerAndHostCall(t *testing.T) {
	// Scope groups are exported independently of the span parent hierarchy.
	const handler, guest, call = "0000000000000001", "0000000000000002", "0000000000000003"
	const eventTime = 1775000000123456789
	span := func(id, parent, name string) *tracepb.Span {
		return &tracepb.Span{
			TraceId: mustHex(t, traceA), SpanId: mustHex(t, id), ParentSpanId: mustHex(t, parent), Name: name,
		}
	}
	ok := &commonpb.KeyValue{Key: "ok", Value: &commonpb.AnyValue{Value: &commonpb.AnyValue_BoolValue{BoolValue: true}}}
	child := span(guest, handler, "validate")
	child.Events = []*tracepb.Span_Event{{TimeUnixNano: eventTime, Name: "checked", Attributes: []*commonpb.KeyValue{ok}}}
	payload := protoPayload(t, &tracepb.ResourceSpans{ScopeSpans: []*tracepb.ScopeSpans{
		{
			Scope: &commonpb.InstrumentationScope{Name: "spin"},
			Spans: []*tracepb.Span{span(handler, "", "execute_wasm_component api"), span(call, guest, "spin_variables.get")},
		},
		{
			Scope: &commonpb.InstrumentationScope{Name: "api::guest", Version: "private", Attributes: []*commonpb.KeyValue{{Key: "private", Value: ok.Value}}},
			Spans: []*tracepb.Span{child},
		},
		{
			Scope: &commonpb.InstrumentationScope{Name: "https://private"},
			Spans: []*tracepb.Span{span("0000000000000004", "", "connect")},
		},
	}})
	binarySpans, err := parseOTLPProto(payload, received)
	if err != nil {
		t.Fatal(err)
	}
	jsonSpans, err := parseOTLPJSON([]byte(fmt.Sprintf(`{"resourceSpans":[{"scopeSpans":[
		{"scope":{"name":"spin"},"spans":[
			{"traceId":%q,"spanId":%q,"name":"execute_wasm_component api"},
			{"traceId":%q,"spanId":%q,"parentSpanId":%q,"name":"spin_variables.get"}
		]},
		{"scope":{"name":"api::guest","version":"private","attributes":[{"key":"private","value":{"boolValue":true}}]},
		 "spans":[{"traceId":%q,"spanId":%q,"parentSpanId":%q,"name":"validate","events":[
			{"timeUnixNano":"invalid","name":"malformed"},
			{"timeUnixNano":"%d","name":"checked","attributes":[{"key":"ok","value":{"boolValue":true}}]}
		 ]}]},
		{"scope":{"name":"https://private"},"spans":[{"traceId":%q,"spanId":"0000000000000004","name":"connect"}]}
	]}]}`, traceA, handler, traceA, call, guest, traceA, guest, handler, eventTime, traceA)), received)
	if err != nil {
		t.Fatal(err)
	}
	if len(binarySpans) != 4 || !reflect.DeepEqual(binarySpans, jsonSpans) {
		t.Fatalf("spans differ: protobuf %+v, JSON %+v", binarySpans, jsonSpans)
	}
	root, host, user, detached := binarySpans[0], binarySpans[1], binarySpans[2], binarySpans[3]
	if root.Scope != "spin" || host.Scope != "spin" || user.Scope != "api::guest" ||
		host.ParentID != user.SpanID || user.ParentID != root.SpanID || detached.Scope != "other" || isNoiseSpan(detached) {
		t.Fatalf("lost scope or parent: %+v", binarySpans)
	}
	want := []SpanEvent{{TimeMs: eventTime / 1_000_000, Name: "checked", Attrs: map[string]string{"ok": "true"}}}
	if !reflect.DeepEqual(user.Events, want) {
		t.Fatalf("guest events = %+v, want %+v", user.Events, want)
	}
	encoded, err := json.Marshal(binarySpans)
	if err != nil || bytes.Contains(encoded, []byte("private")) || !bytes.Contains(encoded, []byte(`"scope":"api::guest"`)) {
		t.Fatalf("unexpected scope metadata: %s (%v)", encoded, err)
	}
}

func TestWITBoundaryKeepsIdentifiersWithoutArguments(t *testing.T) {
	body := []byte(`{"resourceSpans":[{"scopeSpans":[{"scope":{"name":"spin"},"spans":[
		{"spanId":"a","name":"wit-bindgen import","events":[{"name":"args"},{"name":"return"}],
		"attributes":[{"key":"module","value":{"stringValue":"example:cart/checkout@1.2.0"}},
		{"key":"function","value":{"stringValue":"[method]cart.reserve"}},
		{"key":"component_id","value":{"stringValue":"private"}},{"key":"path","value":{"stringValue":"/private"}}]},
		{"spanId":"b","name":"wit-bindgen export","events":[{"name":"return"}],
		"attributes":[{"key":"module","value":{"stringValue":"/private"}},
		{"key":"function","value":{"stringValue":"get(private)"}}]}
	]}]}]}`)
	recv := NewReceiver("")
	req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	recv.HandleOTLP(httptest.NewRecorder(), req)
	got := recv.Spans()
	if len(got) != 2 || len(got[0].Attrs) != 2 || got[0].Attrs["module"] != "example:cart/checkout@1.2.0" ||
		got[0].Attrs["function"] != "[method]cart.reserve" || len(got[1].Attrs) != 0 {
		t.Fatalf("unexpected WIT span attributes: %+v", got)
	}
	for _, s := range got {
		if s.Component != "" || len(s.Events) != 0 {
			t.Fatalf("WIT call payload retained: %+v", s)
		}
	}
}

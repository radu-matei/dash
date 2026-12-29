package otel

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	commonpb "go.opentelemetry.io/proto/otlp/common/v1"
	tracepb "go.opentelemetry.io/proto/otlp/trace/v1"
)

func TestSQLiteRedactionBeforeStorageAndStreaming(t *testing.T) {
	const parentID = "0000000000000001"
	const spanID = "0000000000000002"
	attr := func(key, value string) *commonpb.KeyValue {
		return &commonpb.KeyValue{Key: key, Value: &commonpb.AnyValue{
			Value: &commonpb.AnyValue_StringValue{StringValue: value},
		}}
	}
	rs := &tracepb.ResourceSpans{ScopeSpans: []*tracepb.ScopeSpans{{Scope: &commonpb.InstrumentationScope{Name: "spin"}, Spans: []*tracepb.Span{{
		TraceId: mustHex(t, traceA), SpanId: mustHex(t, spanID), ParentSpanId: mustHex(t, parentID),
		Name: "SELECT private_value FROM table", StartTimeUnixNano: validStart, EndTimeUnixNano: validStart + 1234567,
		Status: &tracepb.Status{Code: tracepb.Status_STATUS_CODE_ERROR, Message: "raw error"},
		Attributes: []*commonpb.KeyValue{
			attr("db.system.name", "sqlite"), attr("spin.sqlite.scope", "shared"),
			attr("code.namespace", "spin_factor_sqlite::host"), attr("sqlite.backend", "/private/db"),
			attr("query", "SELECT private_value"), attr("parameters", "private"),
			attr("database", "private"), attr("component_id", "private"),
		},
		Events: []*tracepb.Span_Event{{
			Name: "raw error", Attributes: []*commonpb.KeyValue{attr("exception.message", "private")},
		}},
	}}}}}
	jsonPayload := []byte(fmt.Sprintf(`{"resourceSpans":[{"scopeSpans":[{"scope":{"name":"private"},"spans":[{
		"traceId":%q,"spanId":%q,"parentSpanId":%q,"name":"spin_sqlite.execute",
		"startTimeUnixNano":"%d","endTimeUnixNano":"%d","status":{"code":2},
		"events":[{"name":"private","attributes":[{"key":"query","value":{"stringValue":"SELECT private"}}]}],
		"attributes":[
			{"key":"database","value":{"stringValue":"private"}},
			{"key":"db.statement","value":{"stringValue":"SELECT private_value"}},
			{"key":"code.namespace","value":{"stringValue":"private"}},
			{"key":"spin.sqlite.scope","value":{"stringValue":"instance"}}
		]
	}]}]}]}`, traceA, spanID, parentID, validStart, validStart+1234567))
	for _, tc := range []struct {
		contentType string
		body        []byte
		name        string
		scope       string
		attrs       map[string]string
	}{
		{"application/x-protobuf", protoPayload(t, rs), "sqlite.query", "spin", map[string]string{
			"db.system.name": "sqlite", "code.namespace": "spin_factor_sqlite::host", "spin.sqlite.scope": "shared",
		}},
		{"application/json", jsonPayload, "spin_sqlite.execute", "other", map[string]string{
			"db.system.name": "sqlite", "spin.sqlite.scope": "instance",
		}},
	} {
		t.Run(tc.contentType, func(t *testing.T) {
			recv := NewReceiver("")
			req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(tc.body))
			req.Header.Set("Content-Type", tc.contentType)
			recv.HandleOTLP(httptest.NewRecorder(), req)
			var observed []Span
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			recv.StreamSpans(ctx, func(batch SpanBatch) error {
				observed = batch.Spans
				cancel()
				return nil
			})
			want := []Span{{
				TraceID: traceA, SpanID: spanID, ParentID: parentID,
				Name: tc.name, Scope: tc.scope, Attrs: tc.attrs, Status: "ERROR",
				StartTime: time.Unix(0, int64(validStart)), Duration: 1, DurationNs: 1234567,
			}}
			if !reflect.DeepEqual(observed, want) || !reflect.DeepEqual(recv.Spans(), want) {
				t.Fatalf("observed %+v, stored %+v, want %+v", observed, recv.Spans(), want)
			}
		})
	}
}

func TestSQLiteRedactionOnlyKeepsKnownFields(t *testing.T) {
	body := []byte(`{"resourceSpans":[{"scopeSpans":[{"spans":[
		{"name":"spin_sqlite.open","parentSpanId":"a","attributes":[{"key":"database","value":{"stringValue":"private"}}]},
		{"name":"spin_sqlite.private","parentSpanId":"a","attributes":[
			{"key":"db.query.text","value":{"stringValue":"private"}},
			{"key":"spin.sqlite.scope","value":{"stringValue":"instance/private"}}
		]},
		{"name":"INSERT private","parentSpanId":"a","attributes":[{"key":"db.system","value":{"stringValue":"sqlite"}}]},
		{"name":"spin_sqlite.open"},
		{"name":"application.work","parentSpanId":"a","attributes":[{"key":"query","value":{"stringValue":"unchanged"}}]}
	]}]}]}`)
	recv := NewReceiver("")
	req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	recv.HandleOTLP(httptest.NewRecorder(), req)
	spans := recv.Spans()
	if len(spans) != 4 {
		t.Fatalf("got %d spans, want 4 after dropping noise", len(spans))
	}
	for i, name := range []string{"spin_sqlite.open", "sqlite.query", "sqlite.query"} {
		if spans[i].Name != name || !reflect.DeepEqual(spans[i].Attrs, map[string]string{"db.system.name": "sqlite"}) {
			t.Errorf("unexpected SQLite span %+v", spans[i])
		}
	}
	if spans[3].Name != "application.work" || spans[3].Attrs["query"] != "unchanged" {
		t.Errorf("unrelated span changed: %+v", spans[3])
	}
}

func TestDetachedSQLiteClientRetainsOnlyTimingAndIdentity(t *testing.T) {
	payload := []byte(fmt.Sprintf(`{"resourceSpans":[{"scopeSpans":[{"spans":[{
		"traceId":%q,"spanId":"0000000000000001","kind":3,"name":"SELECT secret FROM table",
		"startTimeUnixNano":"%d","endTimeUnixNano":"%d",
		"attributes":[
			{"key":"db.system.name","value":{"stringValue":"sqlite"}},
			{"key":"component_id","value":{"stringValue":"secret"}}
		]
	}]}]}]}`, traceA, validStart, validStart+345))
	receiver := NewReceiver("")
	req := httptest.NewRequest(http.MethodPost, "/v1/traces", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	receiver.HandleOTLP(httptest.NewRecorder(), req)
	spans := receiver.Spans()
	if len(spans) != 1 || spans[0].Name != "sqlite.query" || spans[0].Kind != "client" ||
		spans[0].TraceID != traceA || spans[0].ParentID != "" || spans[0].Component != "" ||
		spans[0].DurationNs != 345 || !reflect.DeepEqual(spans[0].Attrs, map[string]string{"db.system.name": "sqlite"}) {
		t.Fatalf("detached SQLite span lost or misattributed: %+v", spans)
	}
}

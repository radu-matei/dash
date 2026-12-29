package otel

import (
	"encoding/hex"
	"testing"
	"time"

	commonpb "go.opentelemetry.io/proto/otlp/common/v1"
	logspb "go.opentelemetry.io/proto/otlp/logs/v1"
)

func TestLogRecordsKeepTraceContextAndTimestamp(t *testing.T) {
	trace, _ := hex.DecodeString("0123456789abcdef0123456789abcdef")
	span, _ := hex.DecodeString("1234567890abcdef")
	timestamp := time.Unix(1234567890, 123000000)
	var got []LogRecord
	receiver := NewLogsReceiver(func(record LogRecord) { got = append(got, record) }, "")
	attrs := []*commonpb.KeyValue{{Key: "component_id", Value: &commonpb.AnyValue{Value: &commonpb.AnyValue_StringValue{StringValue: "kernel"}}}}
	body := &commonpb.AnyValue{Value: &commonpb.AnyValue_StringValue{StringValue: "hello"}}
	receiver.processRL(&logspb.ResourceLogs{ScopeLogs: []*logspb.ScopeLogs{{LogRecords: []*logspb.LogRecord{
		{Body: body, Attributes: attrs, TraceId: trace, SpanId: span, TimeUnixNano: uint64(timestamp.UnixNano())},
		{Body: body, Attributes: attrs, ObservedTimeUnixNano: uint64(timestamp.UnixNano())},
		{Body: body, Attributes: attrs, TraceId: make([]byte, 16), SpanId: span},
		{Body: body, Attributes: attrs, TraceId: trace[:8], SpanId: span},
		{Body: body, Attributes: attrs, TraceId: trace, SpanId: make([]byte, 8)},
	}}}})
	if len(got) != 5 {
		t.Fatalf("records: %+v", got)
	}
	if got[0].TraceID != hex.EncodeToString(trace) || got[0].SpanID != hex.EncodeToString(span) || !got[0].Timestamp.Equal(timestamp) {
		t.Fatalf("trace context lost: %+v", got[0])
	}
	for _, record := range got[1:4] {
		if record.TraceID != "" || record.SpanID != "" {
			t.Fatalf("untraced log attributed to a request: %+v", record)
		}
	}
	if got[4].TraceID != hex.EncodeToString(trace) || got[4].SpanID != "" {
		t.Fatalf("trace-only log linked to an invalid span: %+v", got[4])
	}
}

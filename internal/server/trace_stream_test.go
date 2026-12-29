package server

import (
	"bufio"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/spinframework/dash/internal/otel"
)

func TestTraceStreamReconnect(t *testing.T) {
	recv := otel.NewReceiver("")
	mux, err := New(Options{OTel: recv, Hub: NewHub(), Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	client := server.Client()
	client.Timeout = 3 * time.Second

	connect := func() func() otel.SpanBatch {
		t.Helper()
		response, err := client.Get(server.URL + "/api/traces/stream")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { response.Body.Close() })
		if response.Header.Get("Content-Type") != "text/event-stream" {
			t.Fatalf("unexpected stream response %v", response.Header)
		}
		reader := bufio.NewReader(response.Body)
		return func() otel.SpanBatch {
			t.Helper()
			line, err := reader.ReadString('\n')
			if err != nil || !strings.HasPrefix(line, "data: ") {
				t.Fatalf("invalid SSE data %q: %v", line, err)
			}
			var batch otel.SpanBatch
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &batch); err != nil {
				t.Fatal(err)
			}
			if end, err := reader.ReadString('\n'); err != nil || end != "\n" {
				t.Fatal("missing SSE event boundary")
			}
			return batch
		}
	}

	first, second := connect(), connect()
	for _, read := range []func() otel.SpanBatch{first, second} {
		if batch := read(); !batch.Reset || len(batch.Spans) != 0 {
			t.Fatal("expected empty initial snapshot")
		}
	}
	recv.RecordSpan(otel.Span{Name: "first\nsecond", DurationNs: 12345})
	for _, read := range []func() otel.SpanBatch{first, second} {
		batch := read()
		if batch.Reset || len(batch.Spans) != 1 || batch.Spans[0].DurationNs != 12345 || batch.Spans[0].Name != "first\nsecond" {
			t.Fatalf("unexpected live batch %+v", batch)
		}
	}
	if batch := connect()(); !batch.Reset || len(batch.Spans) != 1 {
		t.Fatalf("expected replacement snapshot, got %+v", batch)
	}
}

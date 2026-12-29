package server

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/otel"
	"github.com/spinframework/dash/internal/process"
)

// Exercise the real CLI: syntax/verbose output vary between Hurl releases.
func TestHurlRunCorrelationAndExpectedError(t *testing.T) {
	if _, err := exec.LookPath("hurl"); err != nil {
		t.Skip("hurl is not installed")
	}
	var mu sync.Mutex
	var headers, paths []string
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		headers = append(headers, r.Header.Get("traceparent"))
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"expected validation error"}`))
	}))
	defer app.Close()
	dir := t.TempDir()
	content := "GET {{base_url}}/test-{{run_id}}\ntraceparent: {{traceparent}}\nHTTP 400\n[Asserts]\njsonpath \"$.error\" == \"expected validation error\"\n\nGET {{base_url}}/test-{{run_id}}/again\ntraceparent: {{traceparent}}\nHTTP 400\n"
	if err := os.WriteFile(filepath.Join(dir, "flow.hurl"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	store := newHurlLastRuns(dir)
	traces := otel.NewReceiver("")
	runner := process.New("", nil, nil, nil)
	cfg := &config.AppConfig{ListenAddr: app.URL}
	vars := map[string]string{"run_id": "must-not-reuse", "traceparent": "invalid"}
	first := runHurlFile(context.Background(), dir, "flow.hurl", vars, runner, cfg, store, traces)
	second := runHurlFile(context.Background(), dir, "flow.hurl", vars, runner, cfg, store, traces)
	for _, result := range []HurlRunResult{first, second} {
		if !result.Success {
			t.Fatalf("expected HTTP400 test to pass: %s", result.Output)
		}
		if !regexp.MustCompile(`^[0-9a-f]{32}$`).MatchString(result.RunID) {
			t.Fatalf("invalid run id %q", result.RunID)
		}
	}
	if first.RunID == second.RunID || first.TraceID == second.TraceID {
		t.Fatal("runs reused identifiers")
	}
	spans := traces.Spans()
	if len(spans) != 2 {
		t.Fatalf("got %d root spans", len(spans))
	}
	mu.Lock()
	defer mu.Unlock()
	for i, result := range []HurlRunResult{first, second} {
		span := spans[i]
		if span.TraceID != result.TraceID || span.ParentID != "" || span.Status != "OK" || span.Attrs["test.run_id"] != result.RunID {
			t.Fatalf("incorrect root span: %+v", span)
		}
		want := fmt.Sprintf("00-%s-%s-01", result.TraceID, span.SpanID)
		for _, got := range headers[i*2 : i*2+2] {
			if got != want {
				t.Fatalf("header %q; want %q", got, want)
			}
		}
		if paths[i*2] != "/test-"+result.RunID {
			t.Fatalf("test did not use unique run id: %s", paths[i*2])
		}
	}
	// Only summaries belong on disk; credentials in verbose request output must
	// not survive the run in .spin/dash-test-runs.json.
	disk, err := os.ReadFile(filepath.Join(dir, lastRunsFile))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(disk), "expected validation error") {
		t.Fatal("verbose output persisted to disk")
	}
	restored := newHurlLastRuns(dir).get("flow.hurl")
	if restored == nil || restored.TraceID != second.TraceID || restored.Output != "" {
		t.Fatalf("incorrect restored summary: %+v", restored)
	}
}

func TestHurlFailureAndCancellation(t *testing.T) {
	if _, err := exec.LookPath("hurl"); err != nil {
		t.Skip("hurl is not installed")
	}
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(409) }))
	defer app.Close()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "failure.hurl"), []byte("GET {{base_url}}/\ntraceparent: {{traceparent}}\nHTTP 200\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	store := newHurlLastRuns(dir)
	traces := otel.NewReceiver("")
	runner := process.New("", nil, nil, nil)
	cfg := &config.AppConfig{ListenAddr: app.URL}
	result := runHurlFile(context.Background(), dir, "failure.hurl", nil, runner, cfg, store, traces)
	if result.Success || result.ExitCode == 0 || !strings.Contains(result.Output, "Assert status code") {
		t.Fatalf("failure lost: %+v", result)
	}
	if spans := traces.Spans(); len(spans) != 1 || spans[0].Status != "ERROR" {
		t.Fatalf("failure span: %+v", spans)
	}
	withVars := runHurlFile(context.Background(), dir, "failure.hurl", map[string]string{"custom": "private-value"}, runner, cfg, store, traces)
	cached := store.get("failure.hurl")
	if withVars.Output == "" || cached == nil || cached.Output != "" || cached.RunID != withVars.RunID {
		t.Fatal("parameterized output must be returned only to the caller")
	}

	// The editor may still show an earlier version of this file.
	handler := hurlRunHandler(dir, runner, cfg, store, traces)
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(http.MethodPost, "/api/hurl-run", strings.NewReader(`{"path":"failure.hurl","original":"old"}`)))
	if rec.Code != http.StatusConflict || store.get("failure.hurl").RunID != withVars.RunID {
		t.Fatal("ran a file that had changed on disk")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	stopped := runHurlFile(ctx, dir, "failure.hurl", nil, runner, cfg, store, traces)
	if stopped.Success || !stopped.Cancelled || !strings.Contains(stopped.Output, "context canceled") || time.Since(start) > time.Second {
		t.Fatalf("cancellation lost: %+v", stopped)
	}
}

func TestPublishOTelPreservesCorrelation(t *testing.T) {
	hub := NewHub()
	timestamp := time.Unix(1234567890, 123000000)
	hub.PublishOTel(otel.LogRecord{Component: "kernel", SubStream: "stdout", Line: "test output", Timestamp: timestamp, TraceID: "trace", SpanID: "span"})
	hub.PublishComponent("kernel", "stdout", "untraced output")
	logs, ch := hub.subscribe()
	defer hub.unsubscribe(ch)
	if len(logs) != 2 || logs[0].TraceID != "trace" || logs[0].SpanID != "span" || logs[0].TimestampMs != timestamp.UnixMilli() || logs[1].TraceID != "" {
		t.Fatalf("correlation lost: %+v", logs)
	}
}

func TestHurlEditorConflicts(t *testing.T) {
	dir := t.TempDir()
	handler := hurlFileHandler(dir, true)
	save := func(body string, expected int) {
		t.Helper()
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest(http.MethodPost, "/api/hurl-file", strings.NewReader(body)))
		if w.Code != expected {
			t.Fatalf("save: %v %v", w.Code, w.Body)
		}
	}
	save(`{"path":"tests/demo.hurl","content":"# first","createOnly":true}`, http.StatusOK)
	save(`{"path":"tests/demo","content":"# duplicate","createOnly":true}`, http.StatusConflict)
	save(`{"path":"tests/demo.hurl","content":"# second","original":"# first"}`, http.StatusOK)
	save(`{"path":"tests/demo.hurl","content":"# stale","original":"# first"}`, http.StatusConflict)
	got, err := os.ReadFile(filepath.Join(dir, "tests/demo.hurl"))
	if err != nil || string(got) != "# second" {
		t.Fatalf("conflicting change: %s %v", got, err)
	}
}

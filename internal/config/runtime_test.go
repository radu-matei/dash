package config

import "testing"

func TestRuntimeInfo(t *testing.T) {
	got := runtimeInfo("spin 4.4.0 (87e239c 2026-12-16)\n", []string{
		"--variable", "secret=redacted", "--max-instance-reuse-count=1..8",
		"--max-instance-concurrent-reuse-count", "3", "--idle-instance-timeout", "200ms..1s",
		"--request-timeout=3s", "--", "--idle-instance-timeout=1s",
	})
	want := RuntimeInfo{Version: "4.4.0", Reuse: "1..8", Concurrent: "3", IdleTimeout: "200ms..1s", RequestTimeout: "3s"}
	if got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if got := runtimeInfo("unknown binary", []string{"--request-timeout=invalid"}); got != (RuntimeInfo{}) {
		t.Fatalf("unexpected runtime metadata: %+v", got)
	}
}

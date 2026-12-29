package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/spinframework/dash/internal/config"
)

func TestWasmHandler(t *testing.T) {
	dir := t.TempDir()
	// Exercise manifest selection even where no external tooling is installed.
	t.Setenv("PATH", t.TempDir())
	if err := os.WriteFile(filepath.Join(dir, "one.wasm"), []byte("\x00asm\x01\x00\x00\x00"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{
		{ID: "local", Source: "one.wasm"},
		{ID: "remote", Source: "https://example.invalid/never-fetch.wasm"},
		{ID: "pkg", SourcePackage: "example:hello"},
		{ID: "parent", Source: "missing.wasm", Dependencies: []config.ComponentDependency{
			{Name: "ns:file/foo@1.2.3", Path: "one.wasm"},
			{Name: "ref", Component: "local"},
			{Name: "registry", Package: "ns:remote"},
			{Name: "url", URL: "https://example.invalid/never-fetch.wasm", Digest: "sha256:../one.wasm"},
		}},
	}}
	h := wasmHandler(cfg, &sync.RWMutex{})
	for _, tc := range []struct {
		query  string
		code   int
		status string
	}{
		{"", 400, ""},
		{"path=one.wasm", 400, ""},
		{"component=parent&path=one.wasm", 400, ""},
		{"component=parent&component=local", 400, ""},
		{"component=parent&dependency=", 400, ""},
		{"component=../one.wasm", 404, ""},
		{"component=parent&dependency=one.wasm", 404, ""},
		{"component=local", 200, "tool-unavailable"},
		{"component=parent", 200, "missing"},
		{"component=remote", 200, "remote"},
		{"component=pkg", 200, "remote"},
		{"component=parent&dependency=ns%3Afile%2Ffoo%401.2.3", 200, "tool-unavailable"},
		{"component=parent&dependency=ref", 200, "tool-unavailable"},
		{"component=parent&dependency=registry", 200, "remote"},
		{"component=parent&dependency=url", 200, "remote"},
	} {
		t.Run(tc.query, func(t *testing.T) {
			w := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "/api/wasm?"+tc.query, nil)
			h(w, req)
			if w.Code != tc.code || strings.Contains(w.Body.String(), dir) || strings.Contains(w.Body.String(), "example.invalid") {
				t.Fatalf("HTTP %d: %s", w.Code, w.Body.String())
			}
			if w.Code != http.StatusOK {
				return
			}
			var r wasmResponse
			if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil {
				t.Fatal(err)
			}
			q := req.URL.Query()
			if r.Component != q.Get("component") || r.Dependency != q.Get("dependency") || r.Status != tc.status || r.Imports == nil || r.Exports == nil {
				t.Fatalf("unexpected result: %+v", r)
			}
		})
	}
}

func TestCompositionWasmSource(t *testing.T) {
	cfg, err := config.Load(filepath.Join("..", "..", "examples", "composition"))
	if err != nil {
		t.Fatal(err)
	}
	for imp, want := range map[string]string{"": "checkout.wasm", "shop:cart/pricing": "pricing.wasm"} {
		path, digest, ok := wasmSource(cfg, "checkout", imp)
		if !ok || digest != "" || path != filepath.Join(cfg.Dir, "target", "wasm32-wasip2", "release", want) {
			t.Fatalf("import %q: resolved %q, digest %q, found %t", imp, path, digest, ok)
		}
	}
}

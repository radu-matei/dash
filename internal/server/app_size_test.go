package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/wasm"
)

func TestAppSize(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("spin.toml", `
[component.api]
source = "app.wasm"
files = ["app.wasm", "dist/**/*.js", {source = "public", destination = "/"}, "etc/conf"]
exclude_files = ["*.map", "public/private/**", "dist/skip.js"]

[component.api.dependencies]
"ns:app" = { component = "frontend" }
"ns:helper" = { path = "lib.wasm" }

[component.frontend]
source = "./app.wasm"
files = ["public/icons", "etc/conf"]
`)
	write("app.wasm", "123")
	write("lib.wasm", "45")
	write("public/icons/logo.svg", "123456")
	write("public/index.html", "1234")
	write("public/private/secret", "private")
	write("public/scripts/hidden.map", "hidden")
	write("dist/ok.js", "1")
	write("dist/skip.js", "excluded")
	write("dist/child/nested.js", "12")
	write("dist/readme", "unmatched")
	write("etc/conf", "123")

	cfg, err := config.Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	server, err := New(Options{Dir: dir, Cfg: cfg, Hub: NewHub()})
	if err != nil {
		t.Fatal(err)
	}
	check := func(wasmBytes, fileBytes, shared int64) {
		t.Helper()
		w := httptest.NewRecorder()
		server.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/app-size", nil))
		var got appSize
		if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" ||
			json.Unmarshal(w.Body.Bytes(), &got) != nil || strings.Contains(w.Body.String(), dir) ||
			got.Incomplete || got.WasmCount != 2 || got.FileCount != 5 || got.WasmBytes != wasmBytes || got.FileBytes != fileBytes || got.SharedBytes != shared {
			t.Fatalf("app size = %d %s", w.Code, w.Body.String())
		}
		if len(got.Components) != 2 || len(got.Binaries) != 2 || len(got.LargestFiles) != 5 {
			t.Fatal(w.Body.String())
		}
		api, frontend := got.Components[0], got.Components[1]
		if api.Component != "api" || !reflect.DeepEqual(api.sizeSummary, got.sizeSummary) ||
			frontend.Component != "frontend" || frontend.WasmCount != 1 || frontend.WasmBytes != wasmBytes-2 ||
			frontend.FileCount != 2 || frontend.FileBytes != 9 || frontend.SharedBytes != shared {
			t.Fatalf("components: %+v", got.Components)
		}
		if got.Binaries[0].Name != "app.wasm" || got.Binaries[0].Bytes != wasmBytes-2 ||
			!slices.Equal(got.Binaries[0].Uses, []binaryUse{{"api", ""}, {"frontend", ""}, {"api", "ns:app"}}) ||
			got.Binaries[1].Name != "lib.wasm" || !slices.Equal(got.Binaries[1].Uses, []binaryUse{{"api", "ns:helper"}}) {
			t.Fatal(w.Body.String())
		}
		logo := got.LargestFiles[0]
		if logo.Name != "/icons/logo.svg" || logo.Bytes != 6 || !slices.Equal(logo.Components, []string{"api", "frontend"}) ||
			frontend.LargestFiles[0].Name != "public/icons/logo.svg" || frontend.LargestFiles[1].Name != "etc/conf" {
			t.Fatalf("mounted files: %+v", got.Components)
		}
	}
	check(5, 16, 12)
	// A build or asset edit can change the total without a manifest reload.
	write("app.wasm", "1")
	write("dist/child/nested.js", "")
	check(3, 14, 10)
}

func TestAppSizePartialAndCached(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CACHE_HOME", dir)
	t.Setenv("LocalAppData", dir)
	cache, err := os.UserCacheDir()
	if err != nil {
		t.Fatal(err)
	}
	digest := "sha256:" + strings.Repeat("a", 64)
	file := digest
	if runtime.GOOS == "windows" {
		file = strings.ReplaceAll(file, ":", "_")
	}
	cache = filepath.Join(cache, "spin", "registry", "data")
	if err := os.MkdirAll(cache, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, file), []byte("12345"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{
		{ID: "cached", Source: "https://user:secret@example.invalid/a.wasm?token=hidden", SourceDigest: digest},
	}}
	inspector := wasm.New()
	got := measureApp(t.Context(), cfg, inspector)
	encoded, err := json.Marshal(got)
	if err != nil || got.Incomplete || got.WasmCount != 1 || got.WasmBytes != 5 || len(got.Binaries) != 1 ||
		got.Binaries[0].Name != "a.wasm" || strings.Contains(string(encoded), dir) {
		t.Fatalf("cached size = %s", encoded)
	}
	for _, private := range []string{"secret", "hidden", digest, "example.invalid", "sha256:"} {
		if strings.Contains(string(encoded), private) {
			t.Fatalf("leaked %q in %s", private, encoded)
		}
	}
	for name, extra := range map[string]config.ComponentInfo{
		"missing":               {Source: "missing.wasm"},
		"missing mount":         {SourceDigest: digest, Files: []config.FileMount{{Source: "missing"}}},
		"package":               {SourcePackage: "ns:pkg"},
		"unresolved dependency": {SourceDigest: digest, Dependencies: []config.ComponentDependency{{Name: "ns:pkg", Package: "ns:pkg"}}},
		"remote":                {Source: "https://example.invalid/missing.wasm", SourceDigest: "sha256:../../missing"},
		"invalid glob":          {SourceDigest: digest, Files: []config.FileMount{{Glob: "[bad"}}},
	} {
		extra.ID = name
		cfg.Components = append(cfg.Components[:1], extra)
		got := measureApp(t.Context(), cfg, inspector)
		if !got.Incomplete || got.WasmCount != 1 || got.WasmBytes != 5 || got.FileCount != 0 || len(got.Unavailable) != 1 ||
			got.Unavailable[0].Component != name || got.Unavailable[0].Source == "" || got.Unavailable[0].Reason == "" ||
			got.Components[0].Incomplete || !got.Components[1].Incomplete {
			t.Errorf("%s = %+v", name, got)
		}
	}
}

func TestAppSizeSymlinks(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "app.wasm"), []byte("123"), 0600); err != nil {
		t.Fatal(err)
	}
	for path, target := range map[string]string{"again.wasm": "app.wasm", "loop": "."} {
		if err := os.Symlink(target, filepath.Join(dir, path)); err != nil {
			t.Skip(err)
		}
	}
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{
		{ID: "app", Source: "app.wasm", Files: []config.FileMount{{Source: "."}}},
	}}
	got := measureApp(t.Context(), cfg, wasm.New())
	if !got.Incomplete || got.WasmCount != 1 || got.WasmBytes != 3 || got.FileCount != 0 || len(got.Unavailable) != 1 {
		t.Fatalf("size with symlinks = %+v", got)
	}
}

func TestAppSizeFileRanking(t *testing.T) {
	dir := t.TempDir()
	assets := filepath.Join(dir, "host-only")
	if err := os.Mkdir(assets, 0700); err != nil {
		t.Fatal(err)
	}
	for i := range 25 {
		if err := os.WriteFile(filepath.Join(assets, fmt.Sprintf("asset-%02d", i)), []byte("same"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "empty.wasm"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assets, "large"), []byte("larger"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{
		{ID: "first", Source: "empty.wasm", Files: []config.FileMount{
			{Source: assets, Destination: "/public"},
			{Source: assets, Destination: "/ignored"},
		}},
		{ID: "second", Source: "empty.wasm", Files: []config.FileMount{
			{Source: filepath.Join(assets, "asset-24"), Destination: "/hello"},
		}},
	}}
	result := measureApp(t.Context(), cfg, wasm.New())
	if result.Incomplete || result.WasmBytes != 0 || result.WasmCount != 1 || result.FileCount != 26 ||
		result.FileBytes != 106 || result.SharedBytes != 4 || len(result.LargestFiles) != 20 ||
		result.LargestFiles[0].Name != "/public/large" || result.LargestFiles[19].Name != "/public/asset-18" {
		t.Fatalf("ranked assets: %+v", result)
	}
	second := result.Components[1]
	if !reflect.DeepEqual(result.Components[0].sizeSummary, result.sizeSummary) || second.SharedBytes != 4 ||
		!reflect.DeepEqual(second.LargestFiles, []mountedFileSize{{"/hello", 4, []string{"first", "second"}}}) {
		t.Fatalf("component files: %+v", result.Components)
	}
	if b, err := json.Marshal(result); err != nil || strings.Contains(string(b), "host-only") {
		t.Fatalf("host path exposed: %s", b)
	}
}

func TestAppSizeMissingAndCanceled(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{{
		ID: "missing", Source: filepath.Join(dir, "missing.wasm"),
		Files:        []config.FileMount{{Source: filepath.Join(dir, "missing"), Destination: "/public"}},
		Dependencies: []config.ComponentDependency{{Name: "ns:lib", Component: "absent"}},
	}}}
	got := measureApp(t.Context(), cfg, wasm.New())
	encoded, err := json.Marshal(got)
	if err != nil || !got.Incomplete || got.WasmCount != 0 || got.FileCount != 0 || len(got.Unavailable) != 3 ||
		got.Unavailable[0].Source != "missing.wasm" || got.Unavailable[1].Source != "ns:lib" || got.Unavailable[2].Source != "/public" ||
		strings.Contains(string(encoded), dir) {
		t.Fatalf("missing files: %s", encoded)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if got := measureApp(ctx, cfg, wasm.New()); !got.Incomplete || len(got.Unavailable) > 0 {
		t.Fatalf("canceled scan: %+v", got)
	}
}

func TestAppSizeSeparateBinariesAndSharedDependency(t *testing.T) {
	dir := t.TempDir()
	for _, component := range []string{"a", "b"} {
		if err := os.Mkdir(filepath.Join(dir, component), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, component, "component.wasm"), []byte("123"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{
		{ID: "consumer", Source: "a/component.wasm", Dependencies: []config.ComponentDependency{
			{Name: "ns:lib", Component: "provider"}, {Name: "ns:another", Path: "b/component.wasm"},
		}},
		{ID: "provider", Source: "b/component.wasm"},
	}}
	got := measureApp(t.Context(), cfg, wasm.New())
	if got.WasmCount != 2 || got.WasmBytes != 6 || got.SharedBytes != 3 || got.Components[0].WasmBytes != 6 || got.Components[1].WasmBytes != 3 ||
		len(got.Binaries) != 2 || got.Binaries[0].Name != got.Binaries[1].Name ||
		!slices.Equal(got.Binaries[1].Uses, []binaryUse{{"provider", ""}, {"consumer", "ns:lib"}, {"consumer", "ns:another"}}) {
		t.Fatalf("shared dependency: %+v", got)
	}
}

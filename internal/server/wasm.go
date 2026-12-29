package server

import (
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/wasm"
)

type wasmResponse struct {
	Component  string `json:"component"`
	Dependency string `json:"dependency,omitempty"`
	wasm.Result
}

// Only the manifest supplies paths. A dependency can reference a second
// application component, whose own source may be either local or remote.
func wasmSource(cfg *config.AppConfig, component, dependency string) (path, digest string, found bool) {
	for _, c := range cfg.Components {
		if c.ID != component {
			continue
		}
		path, digest = c.Source, c.SourceDigest
		if c.SourcePackage != "" {
			path = ""
		}
		if dependency != "" {
			for _, d := range c.Dependencies {
				if d.Name != dependency {
					continue
				}
				if d.Component != "" {
					return wasmSource(cfg, d.Component, "")
				}
				path, digest, found = d.Path, d.Digest, true
				break
			}
			if !found {
				return "", "", false
			}
		}
		if path == "" || digest != "" || strings.Contains(path, "://") || strings.HasPrefix(path, `\\`) || strings.HasPrefix(path, "//") {
			return "", digest, true
		}
		if !filepath.IsAbs(path) {
			path = filepath.Join(cfg.Dir, path)
		}
		return path, "", true
	}
	return "", "", false
}

func wasmHandler(cfg *config.AppConfig, cfgMu *sync.RWMutex) http.HandlerFunc {
	inspector := wasm.New()
	return func(w http.ResponseWriter, r *http.Request) {
		q, err := url.ParseQuery(r.URL.RawQuery)
		component, dependency := q.Get("component"), q.Get("dependency")
		valid := component != "" && len(q["component"]) == 1
		if q.Has("dependency") {
			valid = valid && dependency != "" && len(q["dependency"]) == 1
			q.Del("dependency")
		}
		if err != nil || !valid || len(q) != 1 {
			jsonErr(w, http.StatusBadRequest, "specify only a component and an optional dependency")
			return
		}
		cfgMu.RLock()
		path, digest, found := wasmSource(cfg, component, dependency)
		cfgMu.RUnlock()
		if !found {
			jsonErr(w, http.StatusNotFound, "component or dependency not found")
			return
		}
		// Release the configuration lock before reading the binary or running
		// wasm-tools. A build or manifest edit need not wait for inspection.
		w.Header().Set("Cache-Control", "no-store")
		jsonOK(w, wasmResponse{component, dependency, inspector.Inspect(r.Context(), path, digest)})
	}
}

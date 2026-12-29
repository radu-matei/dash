// Package kvexplorer handles injecting the KV explorer Spin component
// into a temporary Spin manifest so the dashboard can browse KV
// stores without modifying the user's spin.toml.
package kvexplorer

import (
	"embed"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/spinframework/dash/internal/config"
)

//go:embed wasm/kv_explorer.wasm
var embeddedWasm embed.FS

// CollectKVStores returns all unique KV store names referenced across all
// components in the config, sorted alphabetically.
func CollectKVStores(cfg *config.AppConfig) []string {
	seen := make(map[string]struct{})
	for _, c := range cfg.Components {
		for _, s := range c.KeyValueStores {
			seen[s] = struct{}{}
		}
	}
	stores := make([]string, 0, len(seen))
	for s := range seen {
		stores = append(stores, s)
	}
	sort.Strings(stores)
	return stores
}

// Manifest owns only the temporary files created by this dashboard. Keep them
// beside the source so Spin resolves components, mounts and .spin normally.
type Manifest struct {
	Source string
	path   string
	wasm   string
}

func (m *Manifest) prepareFile(path *string, pattern string, data []byte) error {
	if *path == "" {
		f, err := os.CreateTemp(filepath.Dir(m.Source), pattern)
		if err != nil {
			return err
		}
		*path = f.Name()
		if err := f.Close(); err != nil {
			return err
		}
	}
	return os.WriteFile(*path, data, 0600)
}

// Prepare returns the single path for spin up --from, including after edits.
func (m *Manifest) Prepare(stores []string) (string, error) {
	if len(stores) == 0 {
		return m.Source, nil
	}
	original, err := os.ReadFile(m.Source)
	if err != nil {
		return "", fmt.Errorf("reading manifest: %w", err)
	}

	// Write the embedded Wasm to disk so Spin can load it.
	wasmData, err := embeddedWasm.ReadFile("wasm/kv_explorer.wasm")
	if err != nil {
		return "", fmt.Errorf("reading embedded wasm: %w", err)
	}
	if err := m.prepareFile(&m.wasm, ".dash_kv_explorer-*.wasm", wasmData); err != nil {
		return "", fmt.Errorf("writing wasm file: %w", err)
	}

	quoted := make([]string, len(stores))
	for i, s := range stores {
		quoted[i] = fmt.Sprintf("%q", s)
	}

	injection := fmt.Sprintf(`

# ─── Injected by Spin Dashboard (KV Explorer) ────────────────────────────────
# This block is auto-generated and only present in the temporary manifest.
# The real spin.toml is not modified.

[component.dash-kv-explorer]
source = %q
key_value_stores = [%s]

[[trigger.http]]
route = "/internal/kv-explorer/..."
component = "dash-kv-explorer"
`, filepath.Base(m.wasm), strings.Join(quoted, ", "))

	if err := m.prepareFile(&m.path, ".dash_manifest-*.toml", append(original, injection...)); err != nil {
		return "", fmt.Errorf("writing temp manifest: %w", err)
	}
	return m.path, nil
}

func (m *Manifest) Cleanup() {
	for _, path := range []string{m.path, m.wasm} {
		if path != "" {
			os.Remove(path)
		}
	}
}

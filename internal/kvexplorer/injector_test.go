package kvexplorer

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spinframework/dash/internal/config"
)

func TestPrepareSelectedManifest(t *testing.T) {
	dir := t.TempDir()
	manifest := Manifest{Source: filepath.Join(dir, "custom.toml")}
	const original = "[application]\nname = 'selected'\n"
	if err := os.WriteFile(manifest.Source, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	if path, err := manifest.Prepare(nil); err != nil || path != manifest.Source {
		t.Fatalf("no KV: %s (%v)", path, err)
	}
	for _, store := range []string{"default", "other"} {
		path, err := manifest.Prepare([]string{store})
		if err != nil || filepath.Dir(path) != dir || path == manifest.Source {
			t.Fatalf("unexpected generated manifest: %s (%v)", path, err)
		}
		cfg, err := config.LoadManifest(path, dir)
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Name != "selected" || strings.Join(CollectKVStores(cfg), ",") != store || len(cfg.Components) != 1 || cfg.Components[0].SourceSize == 0 {
			t.Fatal("expected current store and local KV explorer binary")
		}
	}
	manifest.Cleanup()
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("cleanup left %v (%v)", entries, err)
	}
	if data, err := os.ReadFile(manifest.Source); err != nil || string(data) != original {
		t.Fatal("source manifest changed")
	}
}

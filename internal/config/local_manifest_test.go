package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestNamedManifestAndLaunchDirectory(t *testing.T) {
	cwd, app := t.TempDir(), t.TempDir()
	path := filepath.Join(app, "local.toml")
	for name, content := range map[string]string{
		path:                            "[application]\nname='local'\n[variables]\nmode={required=true}\n[component.app]\nsource='app.wasm'\n",
		filepath.Join(app, "spin.toml"): "[application]\nname='sibling'\n",
		filepath.Join(app, "app.wasm"):  "wasm",
		filepath.Join(app, ".env"):      "SPIN_VARIABLE_MODE=app",
		filepath.Join(cwd, ".env"):      "SPIN_VARIABLE_MODE=caller",
		filepath.Join(cwd, "db.toml"):   "[sqlite_database.test]\ntype='spin'\npath='test.db'",
	} {
		if err := os.WriteFile(name, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	cfg, err := LoadManifest(path, cwd)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Dir != app || cfg.Name != "local" || cfg.Components[0].SourceSize != 4 || cfg.Variables[0].Value != "caller" {
		t.Fatalf("unexpected source or .env: %+v", cfg)
	}
	if _, err := PatchAddKVBinding(cfg.ManifestPath(), "app", "default"); err != nil {
		t.Fatal(err)
	}
	if err := cfg.Reload(nil, nil); err != nil {
		t.Fatal(err)
	}
	if cfg.Name != "local" || cfg.Variables[0].Value != "caller" || len(cfg.Components[0].KeyValueStores) != 1 {
		t.Fatalf("reload lost source, edits or .env: %+v", cfg)
	}
	files, err := SQLiteFiles(app, cwd, []string{"--runtime-config-file", "db.toml"})
	if err != nil || files["default"] != filepath.Join(app, ".spin", "sqlite_db.db") || files["test"] != filepath.Join(cwd, "test.db") {
		t.Fatalf("wrong database paths: %v (%v)", files, err)
	}
	t.Setenv("RUNTIME_CONFIG_FILE", "")
	files, err = SQLiteFiles(app, cwd, []string{"--state-dir=state"})
	if err != nil || files["default"] != filepath.Join(cwd, "state", "sqlite_db.db") {
		t.Fatalf("wrong explicit state path: %v (%v)", files, err)
	}
}

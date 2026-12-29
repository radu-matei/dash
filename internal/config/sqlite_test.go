package config

import (
	"maps"
	"os"
	"path/filepath"
	"testing"
)

func TestSQLiteFiles(t *testing.T) {
	app := t.TempDir()
	external := t.TempDir()
	for name, cfg := range map[string]string{
		"local.toml": `state_dir = "store"
[sqlite_database.orders]
type = "spin"
path = "data/orders.db"
[sqlite_database.scratch]
type = "spin"
[sqlite_database.remote]
type = "libsql"
`,
		"override.toml": `[sqlite_database.default]
type = "spin"
path = "custom.db"
`,
		"remote.toml": `[sqlite_database.default]
type = "libsql"
`,
		"memory.toml": `state_dir = ""`,
		"bad.toml":    "[sqlite_database",
	} {
		if err := os.WriteFile(filepath.Join(external, name), []byte(cfg), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("RUNTIME_CONFIG_FILE", "")
	check := func(args []string, want map[string]string) {
		t.Helper()
		got, err := SQLiteFiles(app, app, args)
		if err != nil || !maps.Equal(got, want) {
			t.Errorf("%v: got %v (%v), want %v", args, got, err, want)
		}
	}
	check(nil, map[string]string{"default": filepath.Join(app, ".spin", "sqlite_db.db")})
	check([]string{"--state-dir="}, nil)
	check([]string{"--state-dir", external}, map[string]string{"default": filepath.Join(external, "sqlite_db.db")})
	t.Setenv("RUNTIME_CONFIG_FILE", filepath.Join(external, "local.toml"))
	orders := filepath.Join(app, "data", "orders.db")
	check(nil, map[string]string{"default": filepath.Join(app, "store", "sqlite_db.db"), "orders": orders})
	check([]string{"--state-dir=state"}, map[string]string{"default": filepath.Join(app, "state", "sqlite_db.db"), "orders": orders})
	check([]string{"--state-dir", ""}, map[string]string{"orders": orders})
	check([]string{"--runtime-config-file", filepath.Join(external, "override.toml")}, map[string]string{"default": filepath.Join(app, "custom.db")})
	for _, file := range []string{"remote.toml", "memory.toml"} {
		check([]string{"--runtime-config-file=" + filepath.Join(external, file)}, nil)
	}
	for _, file := range []string{"bad.toml", "missing.toml"} {
		if files, err := SQLiteFiles(app, app, []string{"--runtime-config-file", filepath.Join(external, file)}); err == nil || len(files) > 0 {
			t.Errorf("unexpected fallback for %s: %v, %v", file, files, err)
		}
	}
}

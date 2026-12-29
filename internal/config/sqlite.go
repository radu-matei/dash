package config

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/BurntSushi/toml"
)

// SQLiteFiles resolves the local files used by spin up. A label must also
// appear in a component's sqlite_databases before Dash can inspect it.
func SQLiteFiles(appDir, launchDir string, args []string) (map[string]string, error) {
	resolve := func(path string) string {
		if filepath.IsAbs(path) {
			return filepath.Clean(path)
		}
		// Spin resolves relative paths from its working directory, including
		// paths specified in a runtime config file in a different directory.
		return filepath.Join(launchDir, path)
	}

	var runtime struct {
		StateDir  string `toml:"state_dir"`
		Databases map[string]struct {
			Type string `toml:"type"`
			Path string `toml:"path"`
		} `toml:"sqlite_database"`
	}
	runtime.StateDir = filepath.Join(appDir, ".spin")
	file := spinFlag(args, "--runtime-config-file", os.Getenv("RUNTIME_CONFIG_FILE"))
	if file != "" {
		if _, err := toml.DecodeFile(resolve(file), &runtime); err != nil {
			return nil, err
		}
	}

	files := make(map[string]string)
	// An explicitly empty directory selects in-memory storage.
	if stateDir := spinFlag(args, "--state-dir", runtime.StateDir); stateDir != "" {
		files["default"] = filepath.Join(resolve(stateDir), "sqlite_db.db")
	}
	for label, database := range runtime.Databases {
		// An explicit binding replaces the default even when it points to
		// memory or a remote backend that the browser cannot open.
		if database.Type == "spin" && database.Path != "" {
			files[label] = resolve(database.Path)
		} else {
			delete(files, label)
		}
	}
	return files, nil
}

func spinFlag(args []string, name, fallback string) string {
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			break
		}
		if args[i] == name && i+1 < len(args) {
			i++
			fallback = args[i]
		} else if v, ok := strings.CutPrefix(args[i], name+"="); ok {
			fallback = v
		}
	}
	return fallback
}

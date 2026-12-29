package cmd

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestDashboardArgs(t *testing.T) {
	for _, tc := range []struct {
		input, want []string
	}{
		{nil, []string{"--"}},
		{[]string{"-f", "my app", "--listen", "localhost:8080", "--port", "4001", "--build"},
			[]string{"--from=my app", "--port", "4001", "--", "--listen", "localhost:8080", "--build"}},
		{[]string{"--no-open", "--", "--variable", "x=a=b", "--from=../local.toml", "--custom-trigger", "z", "--port", "4002"},
			[]string{"--no-open", "--from=../local.toml", "--", "--variable", "x=a=b", "--custom-trigger", "z", "--port", "4002"}},
		{[]string{"--from", "dev.toml", "-c", "one", "-c", "two", "--port=0", "--", "-e", "NAME=--port"},
			[]string{"--from=dev.toml", "--port=0", "--", "-c", "one", "-c", "two", "-e", "NAME=--port"}},
		{[]string{"-f=dir", "--quiet"}, []string{"--from=dir", "--", "--quiet"}},
		{[]string{"-fdir", "--state-dir", ""}, []string{"--from=dir", "--", "--state-dir", ""}},
		{[]string{"--", "--from-file", "dev.toml"}, []string{"--from=dev.toml", "--"}},
	} {
		got, err := dashboardArgs(rootCmd, tc.input)
		if err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("%q: got %q (%v), want %q", tc.input, got, err, tc.want)
		}
	}
	for _, args := range [][]string{
		{"--from="}, {"-f"}, {"-f", "--no-open"}, {"--", "--from", ""},
		{"-f", "a", "--", "--from=b"}, {"--from-prepared", "x"}, {"--from-registry=x"},
	} {
		if got, err := dashboardArgs(rootCmd, args); err == nil {
			t.Errorf("accepted invalid %q: %q", args, got)
		}
	}
}

func TestResolveManifest(t *testing.T) {
	root := t.TempDir()
	app := filepath.Join(root, "my app")
	sub := filepath.Join(app, "component")
	if err := os.MkdirAll(sub, 0755); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"spin.toml", "custom.toml", "test.wasm"} {
		if err := os.WriteFile(filepath.Join(app, path), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ cwd, from, name string }{
		{root, "my app", "spin.toml"}, {root, app, "spin.toml"},
		{root, filepath.Join(app, "custom.toml"), "custom.toml"},
		{sub, "../custom.toml", "custom.toml"}, {sub, "", "spin.toml"}, {app, "", "spin.toml"},
	} {
		got, err := resolveManifest(tc.cwd, tc.from)
		if err != nil || got != filepath.Join(app, tc.name) {
			t.Errorf("cwd %q from %q: %q (%v)", tc.cwd, tc.from, got, err)
		}
	}
	if err := os.Mkdir(filepath.Join(sub, ".git"), 0755); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"", ".", "../missing.toml", "../test.wasm"} {
		if path, err := resolveManifest(sub, source); err == nil {
			t.Errorf("unexpected fallback to %q for %q", path, source)
		}
	}
}

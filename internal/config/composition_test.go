package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadComposition(t *testing.T) {
	dir := t.TempDir()
	manifest := filepath.Join(dir, "spin.toml")
	write := func(source string) {
		t.Helper()
		if err := os.WriteFile(manifest, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(`spin_manifest_version = 2
[application]
name = "shop"
targets = ["spin-up:3.3", {path = "local.toml"}, {url="https://user:private@example.com/cloud.toml?token=private#private"}]

[component.a]
source = { package = "acme:a", registry = "acme.org", version = "1" }
targets = []
[component.a.dependencies]
"c:foo/remote" = {url="https://example.com/c.wasm?private", digest="sha256:abc"}
"a:sum" = { component="c", export="b:add", inherit_configuration=true }
"b:foo" = { path="a.wasm", inherit_configuration=["ai_models", "allowed_outbound_hosts"] }

[component.b]
source = "b.wasm"
dependencies_inherit_configuration = true
[component.b.dependencies]
"d:bar/vat@1.2.3" = "^1.0"
"e:b/runtime" = { version="2", registry="example.com", package="acme:e" }

[component.c]
source = { url="https://user:private@example.com/c.wasm?private", digest="sha256:abc" }
targets = ["spinkube:0.4"]
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Targets) != 3 || cfg.Targets[1].Kind != "path" || cfg.Targets[2].Value != "https://example.com/cloud.toml" {
		t.Fatalf("%+v", cfg.Targets)
	}
	a, b, c := cfg.Components[0], cfg.Components[1], cfg.Components[2]
	if a.SourcePackage != "acme:a" || a.SourceVersion != "1" || a.SourceRegistry != "acme.org" || a.Source != "" || a.Targets == nil || len(*a.Targets) != 0 || b.Targets != nil || c.Targets == nil || (*c.Targets)[0].Value != "spinkube:0.4" {
		t.Fatalf("%+v", cfg.Components)
	}
	da, db := a.Dependencies, b.Dependencies
	if len(da) != 3 || da[0].Name != "a:sum" || da[0].Component != "c" || !da[0].InheritAll || da[0].Export != "b:add" || len(da[1].Inherit) != 2 || da[1].Path != "a.wasm" || da[2].Digest != "sha256:abc" || da[2].InheritAll {
		t.Fatalf("%+v", da)
	}
	if len(db) != 2 || db[0].Version != "^1.0" || db[0].Package != "d:bar" || db[0].InheritAll || db[1].Package != "acme:e" || db[1].Version != "2" || db[1].Registry != "example.com" || !db[1].InheritAll {
		t.Fatalf("%+v", db)
	}
	data, err := json.Marshal(cfg)
	if err != nil || strings.Contains(string(data), "private") || !strings.Contains(string(data), `"targets":[]`) {
		t.Fatal("unexpected source or target serialization")
	}
	write("[application]\nname='shop'\n[component.a]\nsource='app.wasm'\n")
	if err := cfg.Reload(nil, nil); err != nil || len(cfg.Targets) != 0 || len(cfg.Components[0].Dependencies) != 0 {
		t.Fatalf("reload: %v %+v", err, cfg)
	}
}

func TestDecodeDependencyForms(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "spin.toml")
	if err := os.WriteFile(path, []byte(`spin_manifest_version = 2
[application]
name = "shop"
[component.cart]
source = "cart.wasm"
[component.cart.dependencies]
"ns:discount@0.1.0" = "^0.1"
"ns:tax/add" = {version = "1", inherit_configuration = ["sqlite_databases"]}
"receipt" = {path = "receipt.wasm", inherit_configuration = false}
`), 0600); err != nil {
		t.Fatal(err)
	}
	m, err := DecodeManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	d := m.Component["cart"].Dependencies
	if d["ns:discount@0.1.0"].Version != "^0.1" || len(d["ns:tax/add"].Inherit) != 1 || d["receipt"].Path != "receipt.wasm" {
		t.Fatalf("decoded dependencies: %+v", d)
	}
	cfg, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	deps := cfg.Components[0].Dependencies
	if len(deps) != 3 || deps[0].Package != "ns:discount" || deps[1].Package != "ns:tax" || deps[2].InheritAll {
		t.Fatalf("display dependencies: %+v", deps)
	}
}

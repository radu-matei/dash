package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func writeTargetFixture(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestTargetDefinitionsOnLoadAndReload(t *testing.T) {
	dir := t.TempDir()
	writeTargetFixture(t, filepath.Join(dir, "spin.toml"), `spin_manifest_version=2
[application]
name="test"
targets=[{path="targets/first.toml"},{url="https://example.invalid/no-fetch.toml"}]
[component.first]
source="missing.wasm"
targets=[{path="targets/first.toml"},{path="targets/second.toml"}]
[component.second]
source="missing.wasm"
targets=[]`)
	path := filepath.Join(dir, "targets", "first.toml")
	writeTargetFixture(t, path, `[triggers]
redis = {worlds=["local:queue/receive"]}
http = {worlds=[{path="private-wit",world="local:calculator/http@1.0.0"}, {registry="private-registry", world="ns:pkg/view@0.3.0-rc.2"}],capabilities=["private-cap"]}
[default]
worlds=[{reference="private-oci",world="ns:pkg/app@2.0.0"}]
[metadata]
name="Example host"
version="3.3"
plugins=["private-plugin"]
[metadata.templates]
url="https://example.invalid/private"
`)
	writeTargetFixture(t, filepath.Join(dir, "targets", "second.toml"), `[triggers]
http = { worlds = [{ path = "echo-wit", world = "local:echo/http@1.0.0" }] }
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	d := cfg.Targets[0].Definition
	if d == nil || d.Name != "Example host" || d.Version != "3.3" || len(d.Triggers) != 2 || d.Triggers[0].Type != "http" || d.Triggers[1].Type != "redis" || cfg.Targets[1].Definition != nil {
		t.Fatalf("definition %+v", d)
	}
	if !slices.Equal(d.Triggers[0].Worlds, []string{"local:calculator/http@1.0.0", "ns:pkg/view@0.3.0-rc.2"}) || d.DefaultWorlds == nil || !slices.Equal(*d.DefaultWorlds, []string{"ns:pkg/app@2.0.0"}) {
		t.Fatalf("worlds %+v", d)
	}
	component := *cfg.Components[0].Targets
	if component[0].Definition != d || component[1].Definition.Name != "second" || len(*cfg.Components[1].Targets) != 0 {
		t.Fatalf("component targets %+v", component)
	}
	data, err := json.Marshal(d)
	if err != nil || strings.Contains(string(data), "private") {
		t.Fatalf("unexpected metadata leak: %s %v", data, err)
	}
	writeTargetFixture(t, path, `[triggers]
http = {worlds=["local:app/new@1.0.0"]}`)
	if len(cfg.Targets[0].Definition.Triggers) != 2 {
		t.Fatal("definition changed outside reload")
	}
	if err := cfg.Reload(nil, nil); err != nil {
		t.Fatal(err)
	}
	updated := cfg.Targets[0].Definition
	if len(updated.Triggers) != 1 || updated.Triggers[0].Worlds[0] != "local:app/new@1.0.0" {
		t.Fatalf("stale definition %+v", updated)
	}
}

func TestLocalTargetCatalogue(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CACHE_HOME", home)
	t.Setenv("LocalAppData", home)
	cache, err := os.UserCacheDir()
	if err != nil || !strings.HasPrefix(cache, home) {
		t.Skip("test user cache unavailable")
	}
	catalogue := filepath.Join(cache, "spin", "environments", "envs")
	writeTargetFixture(t, filepath.Join(catalogue, "spin-up", "spin-up@3.3.toml"), `[triggers]
http = {worlds=["spin:up/http-trigger@3.3.0"]}`)
	writeTargetFixture(t, filepath.Join(catalogue, "test", "test.toml"), `[triggers]
[default]
worlds=[]`)
	targets := []TargetEnvironment{
		{Kind: "catalogue", Value: "spin-up:3.3"},
		{Kind: "catalogue", Value: "spin-up@3.3"},
		{Kind: "catalogue", Value: "test"},
		{Kind: "catalogue", Value: "missing"},
		{Kind: "catalogue", Value: "../test"},
	}
	resolveTargetDefinitions(t.TempDir(), targets, nil)
	first := targets[0].Definition
	if first == nil || first.Name != "spin-up" || first.Version != "3.3" || first != targets[1].Definition {
		t.Fatalf("catalogue %+v", first)
	}
	if d := targets[2].Definition; d == nil || d.DefaultWorlds == nil || len(*d.DefaultWorlds) != 0 {
		t.Fatal("lost explicit empty default")
	}
	if targets[3].Definition != nil || targets[4].Definition != nil || targetDefinitionPath(home, cache, targets[4]) != "" {
		t.Fatal("resolved missing or unsafe catalogue reference")
	}
}

func TestTargetDefinitionFailuresAreOptional(t *testing.T) {
	dir := t.TempDir()
	writeTargetFixture(t, filepath.Join(dir, "spin.toml"), `[application]
name="still works"
targets=[{path="absent.toml"},{path="invalid.toml"},{path="directory.toml"},{path="invalid-world.toml"},{path="large.toml"}]`)
	writeTargetFixture(t, filepath.Join(dir, "invalid.toml"), "[triggers")
	writeTargetFixture(t, filepath.Join(dir, "invalid-world.toml"), `[triggers]
http = {worlds=["https://example.invalid/private"]}`)
	writeTargetFixture(t, filepath.Join(dir, "large.toml"), "[triggers]\n#"+strings.Repeat("x", maxTargetBytes))
	if err := os.Mkdir(filepath.Join(dir, "directory.toml"), 0700); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(dir)
	if err != nil || len(cfg.Targets) != 5 {
		t.Fatalf("failed to retain references: %v", err)
	}
	for _, target := range cfg.Targets {
		if target.Definition != nil {
			t.Errorf("unexpected definition for %q", target.Value)
		}
	}
}

func TestBundledTargetCatalogue(t *testing.T) {
	// Isolate this check from the developer's installed Spin catalogue.
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("LocalAppData", home)
	t.Setenv("XDG_CACHE_HOME", home)
	values := []string{"spin-up:3.6", "containerd-shim-spin@0.28.0", "akamai-functions",
		"spin-up@3.3", "spinkube:0.4", "akamai-functions@1.2.0", "future-host", "spin-up"}
	var targets []TargetEnvironment
	for _, v := range values {
		targets = append(targets, TargetEnvironment{Kind: "catalogue", Value: v})
	}
	resolveTargetDefinitions(t.TempDir(), targets, nil)
	for _, target := range targets[:3] {
		if target.Definition == nil || target.Source != "snapshot" || target.Revision != targetSnapshotRevision {
			t.Fatalf("missing source for %s: %+v", target.Value, target)
		}
	}
	for _, target := range targets[3:] {
		if target.Definition != nil || target.Source != "missing" || target.Revision != "" {
			t.Fatalf("incorrect fallback for %s", target.Value)
		}
	}
	up := targets[0].Definition
	if len(up.Triggers) != 1 || up.Triggers[0].Type != "http" || len(up.Triggers[0].Worlds) != 2 || up.DefaultWorlds == nil || (*up.DefaultWorlds)[0] != "spin:up/platform@3.6.0" {
		t.Fatalf("unexpected Spin up target: %+v", up)
	}
	kube := targets[1].Definition
	if len(kube.Triggers) != 5 || kube.Triggers[1].Type != "http" || !slices.Equal(kube.Triggers[1].Capabilities, []string{"local_service_chaining", "middleware"}) || kube.Configuration != nil {
		t.Fatalf("unexpected shim target: %+v", kube)
	}
	aka := targets[2].Definition
	if aka.DefaultWorlds != nil || len(aka.Triggers) != 1 || aka.Triggers[0].Type != "http" || len(aka.Triggers[0].Worlds) != 19 {
		t.Fatalf("unexpected functions target: %+v", aka)
	}
	data, _ := json.Marshal(aka.Configuration)
	if string(data) != `{"keyValueStores":["default"],"sqliteDatabases":[],"aiModels":[]}` {
		t.Fatalf("lost explicit restrictions: %s", data)
	}
	for id, raw := range targetSnapshot {
		if d := parseTargetDefinition(id, []byte(raw)); d == nil || len(d.Triggers) == 0 {
			t.Fatalf("invalid bundled %s", id)
		}
	}
}

func TestTargetCachePrecedesSnapshot(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("LocalAppData", home)
	t.Setenv("XDG_CACHE_HOME", home)
	cache, err := os.UserCacheDir()
	if err != nil || !strings.HasPrefix(cache, home) {
		t.Skip("no temporary cache")
	}
	path := filepath.Join(cache, "spin", "environments", "envs", "akamai-functions", "akamai-functions.toml")
	writeTargetFixture(t, path, `[triggers]
http = {worlds=["test:cache/trigger"], capabilities=["middleware","do-not-publish"]}
[configuration]
sqlite_databases = ["analytics"]
`)
	get := func() TargetEnvironment {
		targets := []TargetEnvironment{{Kind: "catalogue", Value: "akamai-functions"}}
		resolveTargetDefinitions(home, targets, nil)
		return targets[0]
	}
	target := get()
	if target.Source != "cache" || target.Revision != "" || target.Definition == nil || target.Definition.Triggers[0].Worlds[0] != "test:cache/trigger" {
		t.Fatalf("cache ignored: %+v", target)
	}
	data, _ := json.Marshal(target)
	if strings.Contains(string(data), "do-not-publish") || !strings.Contains(string(data), `"configuration":{"sqliteDatabases":["analytics"]}`) {
		t.Fatalf("unexpected public fields: %s", data)
	}
	writeTargetFixture(t, path, "[triggers")
	if target := get(); target.Definition != nil || target.Source != "unreadable" {
		t.Fatalf("invalid cache silently replaced: %+v", target)
	}
}

func TestTargetReferencesDoNotFetch(t *testing.T) {
	dir := t.TempDir()
	writeTargetFixture(t, filepath.Join(dir, "spin.toml"), `
[application]
name="test"
targets=[{url="https://user:secret@example.invalid/env.toml?token=secret#secret"}, {path="missing.toml"}, {path="other.txt"}]
[component.main]
source="missing.wasm"
targets=[{path="local.toml"}]
`)
	writeTargetFixture(t, filepath.Join(dir, "local.toml"), `[triggers]
http = {worlds=[]}
[default]
worlds=[]
capabilities=["middleware"]
[configuration]
ai_models=[]
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	for i, source := range []string{"remote", "missing", "skipped"} {
		if cfg.Targets[i].Source != source || strings.Contains(cfg.Targets[i].Value, "secret") {
			t.Fatalf("unexpected target %d: %+v", i, cfg.Targets[i])
		}
	}
	t0 := (*cfg.Components[0].Targets)[0]
	if t0.Source != "local" || t0.Definition == nil || t0.Definition.DefaultWorlds == nil || !slices.Equal(t0.Definition.DefaultCapabilities, []string{"middleware"}) {
		t.Fatalf("local definition: %+v", t0)
	}
}

func TestDecodeManifestTargets(t *testing.T) {
	path := filepath.Join(t.TempDir(), "spin.toml")
	writeTargetFixture(t, path, `spin_manifest_version=2
[application]
name="hosts"
targets=["spin-up@3.6", {url="https://guest:secret@example.invalid/env.toml?secret"}]
[component.api]
source="api.wasm"
targets=[{path="api-host.toml"}]
[component.disabled]
source="worker.wasm"
targets=[]
[component.inherited]
source="inherited.wasm"
`)
	m, err := DecodeManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	refs := m.Application.Targets
	if len(refs) != 2 || refs[0].Kind != "catalogue" || refs[1].Value != "https://example.invalid/env.toml" {
		t.Fatalf("targets: %+v", refs)
	}
	local := m.Component["api"].Targets
	if len(local) != 1 || local[0].Kind != "path" || local[0].Value != "api-host.toml" {
		t.Fatalf("override: %+v", local)
	}
	if m.Component["disabled"].Targets == nil || m.Component["inherited"].Targets != nil {
		t.Fatal("empty override must differ from no override")
	}
}

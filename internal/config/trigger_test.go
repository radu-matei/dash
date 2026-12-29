package config

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestMixedTriggers(t *testing.T) {
	dir := t.TempDir()
	manifest := `spin_manifest_version = 2
[application]
name = "messages"
[application.trigger.redis]
address = "redis://user:private@localhost:6379?token=private#private"

[[trigger.redis]]
channel = "news"
component = "subscriber"

[[trigger.redis]]
address = "{{ redis_url }}"
channel = "updates"
component = "subscriber"

[[trigger.http]]
route = "/latest"
component = "inbox"

[[trigger.http]]
route = "/"
component = "inbox"

[component.inbox]
source = "inbox.wasm"
[component.subscriber]
source = "subscriber.wasm"
`
	if err := os.WriteFile(filepath.Join(dir, "spin.toml"), []byte(manifest), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []TriggerInfo{
		{Type: "http", Route: "/latest", Component: "inbox"},
		{Type: "http", Route: "/", Component: "inbox"},
		{Type: "redis", Channel: "news", Component: "subscriber", Address: "redis://localhost:6379"},
		{Type: "redis", Channel: "updates", Component: "subscriber", Address: "{{ redis_url }}"},
	}
	if !reflect.DeepEqual(cfg.Triggers, want) || len(cfg.Components) != 2 ||
		!reflect.DeepEqual(cfg.Components[0].Triggers, want[:2]) ||
		!reflect.DeepEqual(cfg.Components[1].Triggers, want[2:]) {
		t.Fatalf("unexpected triggers: %+v, components: %+v", cfg.Triggers, cfg.Components)
	}
}

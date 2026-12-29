package config

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/BurntSushi/toml"
)

type TargetEnvironment struct {
	Kind       string            `json:"kind"`
	Value      string            `json:"value"`
	Source     string            `json:"source"` // local, cache, snapshot, remote, missing, unreadable or skipped
	Revision   string            `json:"revision,omitempty"`
	Definition *TargetDefinition `json:"definition,omitempty"`
}

// UnmarshalTOML handles the three deployment target forms accepted by Spin.
func (t *TargetEnvironment) UnmarshalTOML(raw any) error {
	m := toMap(raw)
	switch {
	case strVal(raw) != "":
		*t = TargetEnvironment{Kind: "catalogue", Value: strVal(raw)}
	case len(m) == 1 && strVal(m["url"]) != "":
		*t = TargetEnvironment{Kind: "url", Value: displayURL(strVal(m["url"]))}
	case len(m) == 1 && strVal(m["path"]) != "":
		*t = TargetEnvironment{Kind: "path", Value: strVal(m["path"])}
	default:
		return errors.New("expected a catalogue ID, target URL or local target path")
	}
	return nil
}

func extractTargets(raw any) []TargetEnvironment {
	targets := []TargetEnvironment{}
	for _, v := range toSlice(raw) {
		var t TargetEnvironment
		if t.UnmarshalTOML(v) == nil {
			targets = append(targets, t)
		}
	}
	return targets
}

// TargetDefinition is a display-only summary of Spin's environment definition.
// Never resolve the WIT locations or expose registry, template or plugin data.
type TargetDefinition struct {
	Name     string          `json:"name,omitempty"`
	Version  string          `json:"version,omitempty"`
	Triggers []TargetTrigger `json:"triggers"`
	// The default applies only to trigger types omitted from the table.
	DefaultWorlds       *[]string            `json:"defaultWorlds,omitempty"`
	DefaultCapabilities []string             `json:"defaultCapabilities,omitempty"`
	Configuration       *TargetConfiguration `json:"configuration,omitempty"`
}

// An omitted restriction permits any value. An explicit [] permits none.
type TargetConfiguration struct {
	KeyValueStores  *[]string `toml:"key_value_stores" json:"keyValueStores,omitempty"`
	SQLiteDatabases *[]string `toml:"sqlite_databases" json:"sqliteDatabases,omitempty"`
	AIModels        *[]string `toml:"ai_models" json:"aiModels,omitempty"`
}

type TargetTrigger struct {
	Type         string   `json:"type"`
	Worlds       []string `json:"worlds"`
	Capabilities []string `json:"capabilities,omitempty"`
}

const (
	maxTargetFiles = 64
	maxTargetBytes = 64 << 10
)

var (
	catalogueID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*(?:@[a-zA-Z0-9][a-zA-Z0-9_.+-]*)?$`)
	targetLabel = regexp.MustCompile(`^[\pL\pN][\pL\pN ._+-]{0,119}$`)
	triggerID   = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
	worldID     = regexp.MustCompile(`^[a-zA-Z0-9-]+:[a-zA-Z0-9-]+/[a-zA-Z0-9-]+(?:@[0-9]+\.[0-9]+\.[0-9]+[-+.a-zA-Z0-9]*)?$`)
)

// Resolve each distinct local definition once per manifest load. Unavailable
// targets stay visible as manifest references and never prevent app startup.
func resolveTargetDefinitions(dir string, targets []TargetEnvironment, components []ComponentInfo) {
	cache, _ := os.UserCacheDir()
	type lookup struct {
		def    *TargetDefinition
		source string
	}
	seen := map[string]lookup{}
	resolve := func(list []TargetEnvironment) {
		for i := range list {
			t := &list[i]
			if t.Kind == "url" {
				t.Source = "remote"
				continue
			}
			path := targetDefinitionPath(dir, cache, *t)
			key := t.Kind + ":" + path
			id := strings.ReplaceAll(t.Value, ":", "@")
			if path == "" {
				if t.Kind != "catalogue" || len(id) > 200 || !catalogueID.MatchString(id) {
					t.Source = "skipped"
					continue
				}
				key = "catalogue:" + id
			}
			item, ok := seen[key]
			if !ok {
				if len(seen) >= maxTargetFiles {
					t.Source = "skipped"
					continue
				}
				item.def, item.source = readTargetDefinition(path, t.Kind, id)
				seen[key] = item
			}
			t.Definition, t.Source = item.def, item.source
			if item.source == "snapshot" {
				t.Revision = targetSnapshotRevision
			}
		}
	}
	resolve(targets)
	for _, c := range components {
		if c.Targets != nil {
			resolve(*c.Targets)
		}
	}
}

func targetDefinitionPath(dir, cache string, t TargetEnvironment) string {
	switch t.Kind {
	case "path":
		path := t.Value
		if !strings.EqualFold(filepath.Ext(path), ".toml") || strings.Contains(path, "://") || strings.HasPrefix(path, "//") || strings.HasPrefix(path, `\\`) {
			return ""
		}
		if !filepath.IsAbs(path) {
			path = filepath.Join(dir, path)
		}
		return filepath.Clean(path)
	case "catalogue":
		// spin-environments normalizes spin-up:3.3 to spin-up@3.3 and
		// groups versions by namespace. Only consult the existing checkout.
		id := strings.ReplaceAll(t.Value, ":", "@")
		if cache == "" || len(id) > 200 || !catalogueID.MatchString(id) {
			return ""
		}
		namespace, _, _ := strings.Cut(id, "@")
		return filepath.Join(cache, "spin", "environments", "envs", namespace, id+".toml")
	}
	return ""
}

// Prefer the definition Spin actually has. A corrupt or inaccessible local
// file must never look like a different, valid version from the snapshot.
func readTargetDefinition(path, kind, id string) (*TargetDefinition, string) {
	info, err := os.Lstat(path)
	if path == "" || errors.Is(err, os.ErrNotExist) {
		if raw, ok := targetSnapshot[id]; ok && kind == "catalogue" {
			return parseTargetDefinition(id, []byte(raw)), "snapshot"
		}
		return nil, "missing"
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxTargetBytes {
		return nil, "unreadable"
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, "unreadable"
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxTargetBytes+1))
	if err != nil || len(data) > maxTargetBytes {
		return nil, "unreadable"
	}
	stem := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	def := parseTargetDefinition(stem, data)
	if def == nil {
		return nil, "unreadable"
	}
	if kind == "catalogue" {
		return def, "cache"
	}
	return def, "local"
}

// Only publish known Spin capabilities. Arbitrary host-specific strings,
// registry references and plugin metadata are unnecessary for inspection.
func targetCapabilities(values []string) []string {
	var out []string
	for _, value := range values {
		switch value {
		case "local_service_chaining", "middleware":
			out = append(out, value)
		}
	}
	return out
}

func parseTargetDefinition(stem string, data []byte) *TargetDefinition {
	type trigger struct {
		Worlds       []any    `toml:"worlds"`
		Capabilities []string `toml:"capabilities"`
	}
	var doc struct {
		Configuration *TargetConfiguration           `toml:"configuration"`
		Triggers      map[string]trigger             `toml:"triggers"`
		Default       *trigger                       `toml:"default"`
		Metadata      struct{ Name, Version string } `toml:"metadata"`
	}
	if err := toml.Unmarshal(data, &doc); err != nil || doc.Triggers == nil {
		return nil
	}
	name, version, _ := strings.Cut(stem, "@")
	if targetLabel.MatchString(doc.Metadata.Name) {
		name = doc.Metadata.Name
	}
	if targetLabel.MatchString(doc.Metadata.Version) {
		version = doc.Metadata.Version
	}
	def := &TargetDefinition{Name: name, Version: version, Triggers: []TargetTrigger{}, Configuration: doc.Configuration}
	for typ, rule := range doc.Triggers {
		worlds := targetWorlds(rule.Worlds)
		if !triggerID.MatchString(typ) || worlds == nil {
			return nil
		}
		def.Triggers = append(def.Triggers, TargetTrigger{Type: typ, Worlds: worlds, Capabilities: targetCapabilities(rule.Capabilities)})
	}
	sort.Slice(def.Triggers, func(i, j int) bool { return def.Triggers[i].Type < def.Triggers[j].Type })
	if doc.Default != nil {
		worlds := targetWorlds(doc.Default.Worlds)
		if worlds == nil {
			return nil
		}
		def.DefaultWorlds = &worlds
		def.DefaultCapabilities = targetCapabilities(doc.Default.Capabilities)
	}
	return def
}

// Spin accepts a bare qualified name, or a table with a world and a path,
// registry or OCI reference. Only the name is relevant to the dashboard.
func targetWorlds(refs []any) []string {
	if refs == nil {
		return nil
	}
	names := make([]string, 0, len(refs))
	for _, ref := range refs {
		name := strVal(ref)
		if name == "" {
			m := toMap(ref)
			if len(m) != 2 || (strVal(m["reference"]) == "" && strVal(m["registry"]) == "" && strVal(m["path"]) == "") {
				return nil
			}
			name = strVal(m["world"])
		}
		if len(name) > 512 || !worldID.MatchString(name) {
			return nil
		}
		names = append(names, name)
	}
	return names
}

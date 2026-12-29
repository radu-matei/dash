package config

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/BurntSushi/toml"
)

// ─── Public types ─────────────────────────────────────────────────────────────

// VarEntry represents a single resolved variable with its source.
type VarEntry struct {
	Key      string `json:"key"`
	Value    string `json:"value"`
	Source   string `json:"source"`   // "spin.toml" | ".env" | "SPIN_VARIABLE" | "--variable"
	Secret   bool   `json:"secret"`   // true when declared secret = true in spin.toml
	Declared bool   `json:"declared"` // true only when the variable is declared in [variables]
	Unset    bool   `json:"-"`        // no default or override, distinct from an explicit empty string
}

// TriggerInfo is a normalised trigger entry.
type TriggerInfo struct {
	Type      string `json:"type"`
	Route     string `json:"route,omitempty"`
	Channel   string `json:"channel,omitempty"`
	Address   string `json:"address,omitempty"`
	Component string `json:"component"`
	// Private is true when the trigger uses route = { private = true }.
	// Such components have no public HTTP endpoint and are reachable only
	// via local service chaining from within the same Spin application.
	Private bool `json:"private,omitempty"`
}

// FileMount and BuildConfig (previously BuildInfo) are now defined in
// manifest.go as part of the full manifest type reference.

// ComponentInfo is a normalised component entry.
type ComponentInfo struct {
	SourcePackage  string                `json:"sourcePackage,omitempty"`
	SourceVersion  string                `json:"sourceVersion,omitempty"`
	SourceRegistry string                `json:"sourceRegistry,omitempty"`
	Dependencies   []ComponentDependency `json:"dependencies,omitempty"`
	// nil inherits [application].targets, an explicit [] disables them.
	Targets              *[]TargetEnvironment `json:"targets,omitempty"`
	ID                   string               `json:"id"`
	Description          string               `json:"description,omitempty"`
	Source               string               `json:"source"`
	SourceDigest         string               `json:"sourceDigest,omitempty"` // sha256:... for remote URL sources
	SourceSize           int64                `json:"sourceSize,omitempty"`   // bytes, 0 for remote URLs
	AllowedOutboundHosts []string             `json:"allowedOutboundHosts,omitempty"`
	KeyValueStores       []string             `json:"keyValueStores,omitempty"`
	SQLiteDatabases      []string             `json:"sqliteDatabases,omitempty"`
	AIModels             []string             `json:"aiModels,omitempty"`
	Variables            map[string]string    `json:"variables,omitempty"`
	Environment          map[string]string    `json:"environment,omitempty"`
	Files                []FileMount          `json:"files,omitempty"`
	ExcludeFiles         []string             `json:"-"`
	Build                *BuildConfig         `json:"build,omitempty"`
	Triggers             []TriggerInfo        `json:"triggers,omitempty"`
}

// AppConfig holds the full parsed Spin application metadata.
type AppConfig struct {
	Runtime RuntimeInfo
	Targets []TargetEnvironment
	// App sources are relative to Dir, the manifest's parent. Spin's default
	// .env provider reads from the directory where spin up was invoked.
	Dir          string
	manifestPath string
	launchDir    string
	Name         string
	Description  string
	Variables    []VarEntry
	Components   []ComponentInfo
	Triggers     []TriggerInfo
	// ListenAddr is the URL where the Spin app is reachable (derived from --listen).
	// Empty when no --listen flag was provided.
	ListenAddr string
}

// ApplyOverrides overlays a map of key→value pairs into cfg.Variables, tagging
// each updated (or newly added) entry with the given source label.
// This is the same logic as the private applyVarOverride in cmd/root.go, but
// exported so the server mutation handlers can re-apply overrides after reload.
func ApplyOverrides(cfg *AppConfig, overrides map[string]string, source string) {
	for k, v := range overrides {
		applied := false
		for i := range cfg.Variables {
			if cfg.Variables[i].Key == k {
				cfg.Variables[i].Value = v
				cfg.Variables[i].Source = source
				cfg.Variables[i].Unset = false
				applied = true
				break
			}
		}
		if !applied {
			cfg.Variables = append(cfg.Variables, VarEntry{
				Key:    k,
				Value:  v,
				Source: source,
			})
		}
	}
}

// ManifestPath is the original local manifest, never the KV explorer copy.
func (cfg *AppConfig) ManifestPath() string {
	if cfg.manifestPath != "" {
		return cfg.manifestPath
	}
	return filepath.Join(cfg.Dir, "spin.toml")
}

// Reload re-parses the selected manifest and replaces all mutable fields
// in-place. It then re-applies the provided env and CLI variable overrides so
// the in-memory state stays consistent with what is on disk.
// ListenAddr is preserved (it is set by the process watcher, not the file).
func (cfg *AppConfig) Reload(envOverrides, cliOverrides map[string]string) error {
	fresh, err := LoadManifest(cfg.ManifestPath(), cfg.launchDir)
	if err != nil {
		return err
	}
	ApplyOverrides(fresh, envOverrides, "SPIN_VARIABLE")
	ApplyOverrides(fresh, cliOverrides, "--variable")

	cfg.Targets = fresh.Targets
	cfg.Name = fresh.Name
	cfg.Description = fresh.Description
	cfg.Variables = fresh.Variables
	cfg.Components = fresh.Components
	cfg.Triggers = fresh.Triggers
	// cfg.ListenAddr intentionally not overwritten
	return nil
}

// ─── Load ─────────────────────────────────────────────────────────────────────

// Load parses spin.toml and .env from dir and returns the full AppConfig.
func Load(dir string) (*AppConfig, error) {
	return LoadManifest(filepath.Join(dir, "spin.toml"), dir)
}

// LoadManifest keeps the app root separate from the caller's working directory.
func LoadManifest(tomlPath, launchDir string) (*AppConfig, error) {
	dir := filepath.Dir(tomlPath)
	if launchDir == "" {
		launchDir = dir
	}

	appName, appDesc, rawVars, components, triggers, targets, err := decodeSpinTOML(tomlPath)
	if err != nil {
		return nil, fmt.Errorf("reading spin.toml: %w", err)
	}

	vars := buildVarEntries(rawVars)

	// Overlay .env values.
	envPath := filepath.Join(launchDir, ".env")
	envEntries, err := parseEnvFile(envPath)
	if err != nil && !os.IsNotExist(err) {
		return nil, fmt.Errorf("reading .env: %w", err)
	}
	// Match Spin's default environment provider first. Keep bare keys as
	// a fallback for existing dashboard users, independent of file order.
	// Only update declared variables so a secret keeps its manifest flag.
	for i, v := range vars {
		value, ok := envEntries["SPIN_VARIABLE_"+strings.ToUpper(v.Key)]
		if !ok {
			value, ok = envEntries[v.Key]
		}
		if ok {
			vars[i].Value = value
			vars[i].Source = ".env"
			vars[i].Unset = false
		}
	}

	// Synthesize VarEntry items for variable names referenced in component
	// bindings that are not declared in [variables].  This covers apps where
	// [variables] is absent or only partially defined, so the Variables page
	// always surfaces every variable the app actually uses.
	knownVarKeys := make(map[string]struct{}, len(vars))
	for _, v := range vars {
		knownVarKeys[v.Key] = struct{}{}
	}
	for _, comp := range components {
		for k := range comp.Variables {
			if _, exists := knownVarKeys[k]; !exists {
				vars = append(vars, VarEntry{Key: k, Source: "spin.toml"})
				knownVarKeys[k] = struct{}{}
			}
		}
	}
	sort.Slice(vars, func(i, j int) bool { return vars[i].Key < vars[j].Key })

	sort.Slice(components, func(i, j int) bool { return components[i].ID < components[j].ID })

	// Stat local source files for size; skip remote URLs.
	for i := range components {
		src := components[i].Source
		if src == "" || strings.HasPrefix(src, "http://") || strings.HasPrefix(src, "https://") {
			continue
		}
		p := src
		if !filepath.IsAbs(src) {
			p = filepath.Join(dir, src)
		}
		if info, statErr := os.Stat(p); statErr == nil {
			components[i].SourceSize = info.Size()
		}
	}

	resolveTargetDefinitions(dir, targets, components)
	return &AppConfig{
		Dir:          dir,
		manifestPath: tomlPath,
		launchDir:    launchDir,
		Targets:      targets,
		Name:         appName,
		Description:  appDesc,
		Variables:    vars,
		Components:   components,
		Triggers:     triggers,
	}, nil
}

// ─── Decode – raw map approach (handles any manifest version) ─────────────────

// decodeSpinTOML decodes the TOML file into a generic map and extracts
// application metadata.  Using a raw map avoids type-mismatch panics when the
// caller struct doesn't perfectly match the manifest version on disk.
func decodeSpinTOML(path string) (
	name, description string,
	variables map[string]map[string]interface{},
	components []ComponentInfo,
	triggers []TriggerInfo,
	targets []TargetEnvironment,
	err error,
) {
	var raw map[string]interface{}
	if _, decErr := toml.DecodeFile(path, &raw); decErr != nil {
		err = decErr
		return
	}

	// ── Application section ──────────────────────────────────────────────────
	if appRaw, ok := raw["application"]; ok {
		if appMap := toMap(appRaw); appMap != nil {
			targets = extractTargets(appMap["targets"])
			name = strVal(appMap["name"])
			description = strVal(appMap["description"])
		}
	}

	// ── Variables section ────────────────────────────────────────────────────
	variables = make(map[string]map[string]interface{})
	if varsRaw, ok := raw["variables"]; ok {
		if varsMap := toMap(varsRaw); varsMap != nil {
			for k, v := range varsMap {
				if def := toMap(v); def != nil {
					variables[k] = def
				} else {
					variables[k] = map[string]interface{}{"default": strVal(v)}
				}
			}
		}
	}

	// ── Triggers section ─────────────────────────────────────────────────────
	//
	// Spin v2: [[trigger.http]], [[trigger.redis]], etc.
	// In raw form this arrives as:
	//   trigger → map{ "http" → []interface{}{map{...}, ...} }
	if trigRaw, ok := raw["trigger"]; ok {
		if trigMap := toMap(trigRaw); trigMap != nil {
			defaults := toMap(toMap(raw["application"])["trigger"])
			for trigType, entries := range trigMap {
				for _, entry := range toSlice(entries) {
					if em := toMap(entry); em != nil {
						// route may be a string ("/foo/...") or a table ({ private = true }).
						route := ""
						private := false
						if routeRaw, ok := em["route"]; ok {
							if s, ok := routeRaw.(string); ok {
								route = s
							} else if routeMap := toMap(routeRaw); routeMap != nil {
								if p, _ := routeMap["private"].(bool); p {
									private = true
								}
							}
						}
						address := strVal(em["address"])
						if trigType == "redis" && em["address"] == nil {
							address = strVal(toMap(defaults[trigType])["address"])
						}
						// Retain expressions such as {{ redis_url }} without resolving
						// them. Strip credentials and query strings from broker URLs.
						if strings.ContainsAny(address, "@?#") {
							address = displayURL(address)
						}
						triggers = append(triggers, TriggerInfo{
							Type:      trigType,
							Route:     route,
							Channel:   strVal(em["channel"]),
							Address:   address,
							Component: strVal(em["component"]),
							Private:   private,
						})
					}
				}
			}
		}
	}

	// Keep trigger nodes stable across reloads while retaining route order.
	sort.SliceStable(triggers, func(i, j int) bool { return triggers[i].Type < triggers[j].Type })

	// ── Components section ───────────────────────────────────────────────────
	//
	// Spin v2: [component.id]  → map[string]interface{}
	// Spin v1: [[component]]   → []map[string]interface{} (BurntSushi/toml
	//                            represents arrays-of-tables this way when
	//                            the destination type is interface{})
	trigsByComponent := make(map[string][]TriggerInfo)
	for _, t := range triggers {
		if t.Component != "" {
			trigsByComponent[t.Component] = append(trigsByComponent[t.Component], t)
		}
	}

	if compRaw, ok := raw["component"]; ok {
		switch cv := compRaw.(type) {

		// v2: [component.id] is a map keyed by component ID
		case map[string]interface{}:
			for id, def := range cv {
				if dm := toMap(def); dm != nil {
					components = append(components, extractComponent(id, dm, trigsByComponent))
				}
			}

		// v1: [[component]] decodes as []map[string]interface{}
		case []map[string]interface{}:
			for _, dm := range cv {
				id := strVal(dm["id"])
				components = append(components, extractComponent(id, dm, trigsByComponent))
			}

		// defensive: some decoders may use []interface{}
		case []interface{}:
			for _, elem := range cv {
				if dm := toMap(elem); dm != nil {
					id := strVal(dm["id"])
					components = append(components, extractComponent(id, dm, trigsByComponent))
				}
			}
		}
	}

	return
}

// extractComponent builds a ComponentInfo from a raw TOML map.
func extractComponent(id string, dm map[string]interface{}, trigsByComponent map[string][]TriggerInfo) ComponentInfo {
	// source may be a string or a map { url = "...", digest = "..." }
	source := ""
	sourceDigest := ""
	if s, ok := dm["source"]; ok {
		switch sv := s.(type) {
		case string:
			source = sv
		case map[string]interface{}:
			source = displayURL(strVal(sv["url"]))
			sourceDigest = strVal(sv["digest"])
		}
	}

	vars := map[string]string{}
	if vm := toMap(dm["variables"]); vm != nil {
		for k, v := range vm {
			vars[k] = strVal(v)
		}
	}

	env := map[string]string{}
	if em := toMap(dm["environment"]); em != nil {
		for k, v := range em {
			env[k] = strVal(v)
		}
	}
	if len(env) == 0 {
		env = nil
	}

	// files: array of strings or {source, destination} maps
	var files []FileMount
	for _, f := range toSlice(dm["files"]) {
		switch fv := f.(type) {
		case string:
			files = append(files, FileMount{Glob: fv})
		case map[string]interface{}:
			files = append(files, FileMount{
				Source:      strVal(fv["source"]),
				Destination: strVal(fv["destination"]),
			})
		}
	}

	// [component.id.build]
	var build *BuildConfig
	if bm := toMap(dm["build"]); bm != nil {
		build = &BuildConfig{
			Command: strVal(bm["command"]),
			Workdir: strVal(bm["workdir"]),
			Watch:   toStringSlice(bm["watch"]),
		}
	}

	sourceDef := toMap(dm["source"])
	var targets *[]TargetEnvironment
	if raw, ok := dm["targets"]; ok {
		override := extractTargets(raw)
		targets = &override
	}
	return ComponentInfo{
		SourcePackage:        strVal(sourceDef["package"]),
		SourceVersion:        strVal(sourceDef["version"]),
		SourceRegistry:       strVal(sourceDef["registry"]),
		Targets:              targets,
		Dependencies:         extractDependencies(dm),
		ID:                   id,
		Description:          strVal(dm["description"]),
		Source:               source,
		SourceDigest:         sourceDigest,
		AllowedOutboundHosts: toStringSlice(dm["allowed_outbound_hosts"]),
		KeyValueStores:       toStringSlice(dm["key_value_stores"]),
		SQLiteDatabases:      toStringSlice(dm["sqlite_databases"]),
		AIModels:             toStringSlice(dm["ai_models"]),
		Variables:            vars,
		Environment:          env,
		Files:                files,
		ExcludeFiles:         toStringSlice(dm["exclude_files"]),
		Build:                build,
		Triggers:             trigsByComponent[id],
	}
}

// ─── Variable helpers ─────────────────────────────────────────────────────────

func buildVarEntries(variables map[string]map[string]interface{}) []VarEntry {
	vars := make([]VarEntry, 0, len(variables))
	for key, def := range variables {
		value, hasDefault := def["default"].(string)
		vars = append(vars, VarEntry{
			Key:      key,
			Value:    value,
			Unset:    !hasDefault,
			Source:   "spin.toml",
			Secret:   boolVal(def["secret"]),
			Declared: true, // came from [variables] — a true app-level declaration
		})
	}
	sort.Slice(vars, func(i, j int) bool { return vars[i].Key < vars[j].Key })
	return vars
}

// ─── .env parser ─────────────────────────────────────────────────────────────

func parseEnvFile(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	entries := make(map[string]string)
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		idx := strings.IndexByte(line, '=')
		if idx < 0 {
			continue
		}
		key := strings.TrimSpace(line[:idx])
		val := strings.TrimSpace(line[idx+1:])
		if len(val) >= 2 &&
			((val[0] == '"' && val[len(val)-1] == '"') ||
				(val[0] == '\'' && val[len(val)-1] == '\'')) {
			val = val[1 : len(val)-1]
		}
		entries[key] = val
	}
	return entries, scanner.Err()
}

// ─── Tiny TOML-raw helpers ────────────────────────────────────────────────────

func toMap(v interface{}) map[string]interface{} {
	if v == nil {
		return nil
	}
	m, _ := v.(map[string]interface{})
	return m
}

// toSlice normalises both slice forms BurntSushi/toml can produce when
// decoding into interface{}.
//
//   - Regular arrays decode as []interface{}
//   - Arrays-of-tables (e.g. [[trigger.http]]) decode as []map[string]interface{}
func toSlice(v interface{}) []interface{} {
	if v == nil {
		return nil
	}
	switch sv := v.(type) {
	case []interface{}:
		return sv
	case []map[string]interface{}:
		out := make([]interface{}, len(sv))
		for i, m := range sv {
			out[i] = m
		}
		return out
	}
	return nil
}

func strVal(v interface{}) string {
	if v == nil {
		return ""
	}
	s, _ := v.(string)
	return s
}

func boolVal(v interface{}) bool {
	if v == nil {
		return false
	}
	b, _ := v.(bool)
	return b
}

func toStringSlice(v interface{}) []string {
	items := toSlice(v)
	if len(items) == 0 {
		return nil
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		if s := strVal(item); s != "" {
			out = append(out, s)
		}
	}
	return out
}

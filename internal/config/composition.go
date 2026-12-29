package config

import (
	"fmt"
	"net/url"
	"sort"
	"strings"
)

// Only publish the location. Source and target URLs may include credentials
// or signed query parameters that are unnecessary for display.
func displayURL(raw string) string {
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "(invalid URL)"
	}
	u.User, u.RawQuery, u.ForceQuery, u.Fragment = nil, "", false, ""
	return u.String()
}

// UnmarshalTOML accepts both the registry version shorthand and source tables.
func (d *ComponentDependency) UnmarshalTOML(raw any) error {
	if version, ok := raw.(string); ok {
		*d = ComponentDependency{Version: version}
		return nil
	}
	m := toMap(raw)
	if m == nil {
		return fmt.Errorf("unexpected type %T for dependency", raw)
	}
	inherit := m["inherit_configuration"]
	*d = ComponentDependency{
		Path: strVal(m["path"]), Component: strVal(m["component"]),
		URL: strVal(m["url"]), Digest: strVal(m["digest"]),
		Package: strVal(m["package"]), Version: strVal(m["version"]),
		Registry: strVal(m["registry"]), Export: strVal(m["export"]),
		InheritAll: boolVal(inherit), Inherit: toStringSlice(inherit),
	}
	return nil
}

func extractDependencies(c map[string]any) []ComponentDependency {
	var deps []ComponentDependency
	for name, raw := range toMap(c["dependencies"]) {
		var d ComponentDependency
		if err := d.UnmarshalTOML(raw); err != nil {
			continue
		}
		d.Name, d.URL = name, displayURL(d.URL)
		// Spin only applies the component-wide default to table entries.
		if table := toMap(raw); table != nil && table["inherit_configuration"] == nil {
			d.InheritAll = boolVal(c["dependencies_inherit_configuration"])
		}
		if d.Version != "" && d.Package == "" {
			// The package of ns:pkg/interface@version is ns:pkg.
			d.Package, _, _ = strings.Cut(name, "/")
			d.Package, _, _ = strings.Cut(d.Package, "@")
		}
		deps = append(deps, d)
	}
	sort.Slice(deps, func(i, j int) bool { return deps[i].Name < deps[j].Name })
	return deps
}

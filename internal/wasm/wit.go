package wasm

import (
	"regexp"
	"strings"
)

// Read the canonical, doc-free text emitted by wasm-tools. Keeping signatures
// verbatim preserves future/stream types, resource methods and async functions.
// A world may reference an interface defined later in another package.
func parseWIT(wit string, r *Result) bool {
	functions := map[string][]Function{}
	var pkg, iface, resource string
	world, found := false, false
	ifaceIndent, resourceIndent := 0, 0
	// A single long package or resource name can be repeated across many
	// declarations. Bound intermediate expansion as well as output size.
	remaining := maxOutput
	for raw := range strings.SplitSeq(wit, "\n") {
		remaining -= len(raw) + len(pkg) + len(resource)
		if remaining < 0 {
			r.Truncated = true
			break
		}
		s := strings.TrimSpace(raw)
		indent := len(raw) - len(s)
		s = strings.TrimSuffix(s, ";")
		switch {
		case s == "}":
			if indent == 0 {
				world = false
			}
			if indent <= ifaceIndent {
				iface = ""
			}
			if indent <= resourceIndent {
				resource = ""
			}
		case strings.HasPrefix(s, "package "):
			pkg = strings.TrimSuffix(s[len("package "):], " {")
		case strings.HasPrefix(s, "world "):
			world, found = true, true
		case strings.HasPrefix(s, "interface "):
			name := strings.TrimSuffix(s[len("interface "):], " {")
			iface, ifaceIndent = name, indent
			if indent > 0 {
				base, version, versioned := strings.Cut(pkg, "@")
				iface = base + "/" + name
				if versioned {
					iface += "@" + version
				}
			}
		case strings.HasPrefix(s, "resource "):
			name, body := strings.CutSuffix(s[len("resource "):], " {")
			if body {
				resource, resourceIndent = name, indent
			}
			if world && iface == "" {
				r.Imports = append(r.Imports, Binding{Kind: "type", Name: name, Signature: "resource"})
			}
		case world && (strings.HasPrefix(s, "import ") || strings.HasPrefix(s, "export ")):
			direction, item, _ := strings.Cut(s, " ")
			name, typ, _ := strings.Cut(item, ": ")
			b := Binding{Kind: "interface", Name: name}
			switch {
			case strings.HasPrefix(typ, "interface "):
				if strings.HasSuffix(typ, "{") {
					iface, ifaceIndent = name, indent
				}
			case strings.Contains(typ, "func("):
				b.Kind, b.Signature = "function", typ
			case typ != "":
				b.Kind, b.Signature = "type", typ
			}
			if direction == "import" {
				r.Imports = append(r.Imports, b)
			} else {
				r.Exports = append(r.Exports, b)
			}
		case iface != "" && (strings.Contains(s, "func(") || strings.HasPrefix(s, "constructor(")):
			name, sig, _ := strings.Cut(s, ": ")
			if strings.HasPrefix(s, "constructor(") {
				name, sig = "constructor", "func"+strings.TrimPrefix(s, "constructor")
			}
			if resource != "" {
				name = resource + "." + name
			}
			functions[iface] = append(functions[iface], Function{name, sig})
		case world && iface == "" && strings.HasPrefix(s, "type "):
			name, typ, _ := strings.Cut(s[len("type "):], " = ")
			r.Imports = append(r.Imports, Binding{Kind: "type", Name: name, Signature: typ})
		}
	}
	for _, list := range [][]Binding{r.Imports, r.Exports} {
		for n, b := range list {
			if b.Kind == "interface" {
				list[n].Functions = functions[b.Name]
			}
		}
	}
	return found
}

var wasiVersion = regexp.MustCompile(`^wasi:[^@]+@0\.([23])(?:\.|$)`)

// Only identify WASI versions present in the public imports and exports. A
// Preview 3 component can legitimately depend on Preview 2 interfaces as well.
func (r *Result) finish() {
	var previews [3]bool
	budget := 512 << 10
	count := maxBindings
	for _, list := range []*[]Binding{&r.Exports, &r.Imports} {
		out := []Binding{}
		for _, b := range *list {
			for _, name := range []string{b.Module, b.Name} {
				if name == "wasi_snapshot_preview1" {
					previews[0] = true
				}
				if match := wasiVersion.FindStringSubmatch(name); match != nil {
					previews[match[1][0]-'1'] = true
				}
			}
			// Clone the small public strings so a cached result never holds the
			// original WAT (which can include thousands of internal symbol names).
			budget -= len(b.Name) + len(b.Module) + len(b.Signature)
			if count == 0 || budget < 0 {
				r.Truncated = true
				continue
			}
			count--
			b.Name, b.Module, b.Signature = strings.Clone(b.Name), strings.Clone(b.Module), strings.Clone(b.Signature)
			fns := b.Functions
			b.Functions = nil
			for _, f := range fns {
				budget -= len(f.Name) + len(f.Signature)
				if count == 0 || budget < 0 {
					r.Truncated = true
					break
				}
				count--
				b.Functions = append(b.Functions, Function{strings.Clone(f.Name), strings.Clone(f.Signature)})
			}
			out = append(out, b)
		}
		*list = out
	}
	for n, label := range []string{"Preview 1", "Preview 2", "Preview 3"} {
		if previews[n] {
			r.WASI = append(r.WASI, label)
		}
	}
}

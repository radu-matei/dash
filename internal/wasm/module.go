package wasm

import (
	"regexp"
	"strconv"
	"strings"
)

// Match the top-level declarations emitted by wasm-tools print --skeleton.
// An export can refer to an import or a definition that follows it, by name
// or by index. The index spaces for functions, globals, tables etc. differ.
var (
	watImport = regexp.MustCompile(`^\(import "([^"]*)" "([^"]*)" (\(.*\))\)$`)
	watExport = regexp.MustCompile(`^\(export "([^"]*)" \((\w+) ([^ )]+)\)\)$`)
	watDecl   = regexp.MustCompile(`^\((type|func|global|memory|table|tag) (?:(\$[^ ]+) )?\(;([0-9]+);\) (.*)\)$`)
	watRef    = regexp.MustCompile(`^\(type ([^)]+)\)`)
	watGlobal = regexp.MustCompile(`^(\(mut (?:[^()]+|\(ref [^)]+\))\)|\(ref [^)]+\)|\w+)`)
	watTypes  = regexp.MustCompile(`\((param|result) ((?:[^()]|\(ref [^()]+\))+)\)`)
	watValue  = regexp.MustCompile(`\(ref [^()]+\)|[^ ]+`)
	watEscape = regexp.MustCompile(`\\u\{[0-9a-fA-F]+\}`)
)

func watName(s string) string {
	return watEscape.ReplaceAllStringFunc(s, func(esc string) string {
		n, _ := strconv.ParseUint(esc[3:len(esc)-1], 16, 32)
		return string(rune(n))
	})
}

func functionType(desc string) string {
	if !strings.HasPrefix(desc, "(func") {
		return ""
	}
	var params, results []string
	for _, m := range watTypes.FindAllStringSubmatch(desc, -1) {
		values := watValue.FindAllString(m[2], -1)
		if m[1] == "param" {
			params = append(params, values...)
		} else {
			results = append(results, values...)
		}
	}
	sig := "func(" + strings.Join(params, ", ") + ")"
	switch len(results) {
	case 0:
		return sig
	case 1:
		return sig + " -> " + results[0]
	default:
		return sig + " -> (" + strings.Join(results, ", ") + ")"
	}
}

func coreKind(kind string) string {
	if kind == "func" {
		return "function"
	}
	return kind
}

func parseModule(wat string, r *Result) {
	type ref struct{ kind, id string }
	exports := make(map[ref][]int)
	for line := range strings.SplitSeq(wat, "\n") {
		if !strings.HasPrefix(line, "  (export ") {
			continue
		}
		m := watExport.FindStringSubmatch(line[2:])
		if m == nil || len(r.Exports) >= maxBindings {
			r.Truncated = true
			continue
		}
		key := ref{m[2], m[3]}
		exports[key] = append(exports[key], len(r.Exports))
		r.Exports = append(r.Exports, Binding{Kind: coreKind(m[2]), Name: watName(m[1])})
	}
	types := map[string]string{}
	for line := range strings.SplitSeq(wat, "\n") {
		if !strings.HasPrefix(line, "  (") {
			continue
		}
		decl := line[2:]
		imported := strings.HasPrefix(decl, "(import ")
		var b Binding
		if imported {
			m := watImport.FindStringSubmatch(decl)
			if m == nil || len(r.Imports) >= maxBindings {
				r.Truncated = true
				continue
			}
			b.Module, b.Name, decl = watName(m[1]), watName(m[2]), m[3]
		}
		m := watDecl.FindStringSubmatch(decl)
		if m == nil {
			if imported {
				r.Truncated = true
			}
			continue
		}
		kind, name, index, desc := m[1], m[2], m[3], m[4]
		if kind == "type" {
			sig := functionType(desc)
			types[index] = sig
			if name != "" {
				types[name] = sig
			}
			continue
		}
		b.Kind = coreKind(kind)
		switch kind {
		case "func", "tag":
			if t := watRef.FindStringSubmatch(desc); t != nil {
				b.Signature = types[t[1]]
			}
		case "global":
			// Never include the initializer, which may contain a private value.
			b.Signature = watGlobal.FindString(desc)
		case "memory", "table":
			b.Signature, _, _ = strings.Cut(desc, " (ref.")
		}
		if imported {
			r.Imports = append(r.Imports, b)
		}
		for _, id := range []string{name, index} {
			for _, n := range exports[ref{kind, id}] {
				r.Exports[n].Signature = b.Signature
			}
		}
	}
}

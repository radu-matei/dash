package server

import (
	"bytes"
	"net/http"
	"os"
	"path/filepath"
	"regexp"

	"github.com/BurntSushi/toml"
)

func readSpinTomlHandler(path string, allowEdits bool) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		content, err := os.ReadFile(path)
		if err != nil {
			jsonErr(w, http.StatusInternalServerError, "Could not read spin.toml.")
			return
		}
		redacted := false
		if !allowEdits {
			content, redacted, err = manifestPreview(content)
			if err != nil {
				// Syntax errors can include the source line and its literal values.
				jsonErr(w, http.StatusUnprocessableEntity, "Cannot preview spin.toml. Check the file for TOML syntax errors.")
				return
			}
		}
		jsonOK(w, map[string]any{"name": filepath.Base(path), "content": string(content), "readOnly": !allowEdits, "redacted": redacted})
	}
}

// Read the manifest as data, without ever expanding references or reading
// runtime overrides. Preserve comments and formatting when no masking is needed.
func manifestPreview(content []byte) ([]byte, bool, error) {
	var doc map[string]any
	if _, err := toml.Decode(string(content), &doc); err != nil {
		return nil, false, err
	}
	if !maskManifestValues(doc, "") {
		return content, false, nil
	}
	var out bytes.Buffer
	err := toml.NewEncoder(&out).Encode(doc)
	return out.Bytes(), true, err
}

var (
	credentialName    = regexp.MustCompile("(?i)(password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|access[_-]?key)$")
	credentialURL     = regexp.MustCompile("(?i)://[^/?#[:space:]]+@|[?&](token|key|api[_-]?key|password|signature)=")
	manifestReference = regexp.MustCompile("^[[:space:]]*[{][{][[:space:]]*[a-zA-Z0-9_]+[[:space:]]*[}][}][[:space:]]*$")
)

// Walk decoded TOML so inline, dotted and multiline declarations receive the
// same treatment. In addition to Spin's explicit secret flag, mask common
// credential literals in component variables, environment and URLs.
func maskManifestValues(table map[string]any, name string) bool {
	changed := false
	if _, ok := table["default"]; ok && (table["secret"] == true || credentialName.MatchString(name)) {
		table["default"] = "[redacted]"
		changed = true
	}
	for key, value := range table {
		switch v := value.(type) {
		case map[string]any:
			changed = maskManifestValues(v, key) || changed
		case []map[string]any:
			for _, entry := range v {
				changed = maskManifestValues(entry, key) || changed
			}
		case []any:
			for i, item := range v {
				if entry, ok := item.(map[string]any); ok {
					changed = maskManifestValues(entry, key) || changed
				} else if str, ok := item.(string); ok && credentialURL.MatchString(str) {
					v[i] = "[redacted]"
					changed = true
				}
			}
		case string:
			if credentialURL.MatchString(v) || (credentialName.MatchString(key) && !manifestReference.MatchString(v)) {
				table[key] = "[redacted]"
				changed = true
			}
		}
	}
	return changed
}

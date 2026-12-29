package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/BurntSushi/toml"
	"github.com/spinframework/dash/internal/config"
)

func TestManifestAccess(t *testing.T) {
	const source = "# Keep formatting\r\n[variables]\r\npin = { default = 'private', secret = true }\r\n"
	for _, allow := range []bool{false, true} {
		dir := t.TempDir()
		path := filepath.Join(dir, "spin.toml")
		if err := os.WriteFile(path, []byte(source), 0o600); err != nil {
			t.Fatal(err)
		}
		mux, err := New(Options{Dir: dir, Hub: NewHub(), Cfg: &config.AppConfig{}, AllowMutations: allow})
		if err != nil {
			t.Fatal(err)
		}
		get := func() *httptest.ResponseRecorder {
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/spin-toml", nil))
			return rec
		}

		rec := get()
		var result struct {
			Content            string
			ReadOnly, Redacted bool
		}
		if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("GET returned %d, headers %v", rec.Code, rec.Header())
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if result.ReadOnly != !allow || result.Redacted != !allow || result.Content == "" {
			t.Fatalf("allow edits %t, result %+v", allow, result)
		}
		if allow && result.Content != source || !allow && strings.Contains(rec.Body.String(), "private") {
			t.Fatalf("allow edits %t, unexpected source %q", allow, result.Content)
		}

		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/spin-toml", strings.NewReader("{\"content\":\"[bad\"}")))
		if !allow && rec.Code != http.StatusForbidden || allow && rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("allow edits %t, POST returned %d", allow, rec.Code)
		}
		if actual, err := os.ReadFile(path); err != nil || string(actual) != source {
			t.Fatal("an unsuccessful request changed spin.toml")
		}
		if !allow {
			if err := os.WriteFile(path, []byte("pin = 'private"), 0o600); err != nil {
				t.Fatal(err)
			}
			if rec := get(); rec.Code != http.StatusUnprocessableEntity || strings.Contains(rec.Body.String(), "private") {
				t.Fatalf("unsafe parse failure: %d %s", rec.Code, rec.Body)
			}
		}
	}
}

func TestManifestPreview(t *testing.T) {
	plain := "# Original comment\r\n[component.api.variables]\r\napi_key = '{{ api_key }}'\r\n"
	if data, masked, err := manifestPreview([]byte(plain)); err != nil || masked || string(data) != plain {
		t.Fatalf("unexpected preview %q, masked %t, error %v", data, masked, err)
	}
	sensitive := "[variables.pin]\nsecret = true\ndefault = \"\"\"private\nvalue\"\"\"\n" +
		"[component.api]\nenvironment = { API_KEY = 'private', TOKEN = '{{ token }}', LOG = 'info' }\n" +
		"allowed_outbound_hosts = ['https://user:private@example.com']\n" +
		"[[trigger.redis]]\naddress = 'redis://:private@localhost'\n"
	data, masked, err := manifestPreview([]byte(sensitive))
	if err != nil || !masked || strings.Contains(string(data), "private") ||
		!strings.Contains(string(data), "{{ token }}") || !strings.Contains(string(data), "info") {
		t.Fatalf("unexpected preview %q, masked %t, error %v", data, masked, err)
	}
	var doc map[string]any
	if _, err := toml.Decode(string(data), &doc); err != nil {
		t.Fatalf("invalid preview TOML: %v", err)
	}
}

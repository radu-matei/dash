package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/process"
)

func TestUnknownAPIRoute(t *testing.T) {
	mux, err := New(Options{Dir: t.TempDir(), Hub: NewHub(), Cfg: &config.AppConfig{}})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/missing", nil))
	if rec.Code != http.StatusNotFound || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("unexpected API response: %d %s", rec.Code, rec.Body)
	}
}

func TestAppOverviewVariables(t *testing.T) {
	dir := t.TempDir()
	for file, data := range map[string]string{
		"spin.toml": `
[variables]
api_key = { required = true, secret = true }
cli = { default = "manifest" }
empty = { default = "" }
env = { required = true }
file = { required = true }
missing = { required = true }
model_origin = { default = "http://localhost:9000" }
optional = { default = "fallback" }
region = { default = "local" }
token = { required = true, secret = true }

[component.api.variables]
alias = "{{ token }}"
`,
		".env": `
file=
SPIN_VARIABLE_ENV=file
SPIN_VARIABLE_CLI=file
SPIN_VARIABLE_TOKEN=private-file
api_key=private-bare
SPIN_VARIABLE_API_KEY=private-key
SPIN_VARIABLE_MODEL_ORIGIN="https://model.example"
model_origin=http://localhost:8080
SPIN_VARIABLE_OPTIONAL=
extra=private-extra
`,
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := &config.AppConfig{Dir: dir}
	env := map[string]string{"env": "process", "cli": "process", "token": "private-token"}
	if err := cfg.Reload(env, map[string]string{"cli": ""}); err != nil {
		t.Fatal(err)
	}
	var mu sync.RWMutex
	rec := httptest.NewRecorder()
	appHandler(cfg, &mu, process.New("", nil, nil, nil), false)(rec, httptest.NewRequest(http.MethodGet, "/api/app", nil))
	if strings.Contains(rec.Body.String(), "private-") {
		t.Fatal("overview exposed a secret or undeclared value")
	}
	var got struct {
		OverviewVariables []map[string]any `json:"overviewVariables"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := []map[string]any{
		{"key": "api_key", "source": ".env", "secret": true},
		{"key": "cli", "source": "--variable", "secret": false, "value": ""},
		{"key": "empty", "source": "spin.toml", "secret": false, "value": ""},
		{"key": "env", "source": "SPIN_VARIABLE", "secret": false, "value": "process"},
		{"key": "file", "source": ".env", "secret": false, "value": ""},
		{"key": "missing", "source": "spin.toml", "secret": false},
		{"key": "model_origin", "source": ".env", "secret": false, "value": "https://model.example"},
		{"key": "optional", "source": ".env", "secret": false, "value": ""},
		{"key": "region", "source": "spin.toml", "secret": false, "value": "local"},
		{"key": "token", "source": "SPIN_VARIABLE", "secret": true},
	}
	if !reflect.DeepEqual(got.OverviewVariables, want) {
		t.Fatalf("overviewVariables = %#v, want %#v", got.OverviewVariables, want)
	}

	// Redaction is specific to the overview. The explicit variable inspector
	// still receives the resolved value for its reveal action.
	rec = httptest.NewRecorder()
	varsHandler(cfg, &mu)(rec, httptest.NewRequest(http.MethodGet, "/api/vars", nil))
	if !strings.Contains(rec.Body.String(), `"value":"private-token"`) ||
		!strings.Contains(rec.Body.String(), `"value":"private-key"`) {
		t.Error("inspector lost the resolved secrets")
	}
}

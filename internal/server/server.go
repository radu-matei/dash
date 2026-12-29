package server

import (
	"embed"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"strconv"
	"sync"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/otel"
	"github.com/spinframework/dash/internal/process"
)

//go:embed ui/dist
var embeddedUI embed.FS

// Options configures the dashboard HTTP server.
type Options struct {
	Port        int
	Hub         *Hub
	Runner      *process.Runner
	OTel        *otel.Receiver
	OTelMetrics *otel.MetricsReceiver
	Cfg         *config.AppConfig
	// SQLiteFiles maps runtime labels to local files. The manifest determines
	// which of these labels the browser may inspect.
	SQLiteFiles map[string]string

	// Dir is the working directory of the Spin application (where spin.toml lives).
	Dir string
	// SpinBin is the path to the spin binary used to run sub-commands like `spin add`.
	SpinBin string
	// EnvOverrides are the SPIN_VARIABLE_* values collected at startup.
	// They are re-applied after each spin.toml reload so the in-memory config
	// stays consistent.
	EnvOverrides map[string]string
	// CliOverrides are the --variable flag values from the original CLI invocation.
	CliOverrides map[string]string
	// AllowMutations controls whether spin.toml mutation endpoints are active.
	// Must be explicitly opted into via --allow-edits on the CLI.
	AllowMutations bool
	// CommitSHA is the git commit hash injected at build time (via ldflags).
	// Falls back to "dev" for local builds.
	CommitSHA string
}

// New builds and returns a configured http.ServeMux ready to Serve.
func New(opts Options) (*http.ServeMux, error) {
	mux := http.NewServeMux()
	if opts.Cfg == nil {
		opts.Cfg = &config.AppConfig{}
	}
	if opts.Cfg.Dir == "" {
		opts.Cfg.Dir = opts.Dir
	}

	// cfgMu guards concurrent reads of opts.Cfg (from API handlers) against
	// writes triggered by mutation handlers (add-variable, add-binding, etc.).
	cfgMu := &sync.RWMutex{}

	// hurlStore holds the most recent run result for each .hurl test file.
	hurlStore := newHurlLastRuns(opts.Dir)

	// --- Read-only API routes ---
	mux.Handle("/api/logs", opts.Hub)
	mux.HandleFunc("/api/status", statusHandler(opts.Runner))
	mux.HandleFunc("GET /api/spin-toml", readSpinTomlHandler(opts.Cfg.ManifestPath(), opts.AllowMutations))
	mux.HandleFunc("GET /api/wasm", wasmHandler(opts.Cfg, cfgMu))
	mux.HandleFunc("GET /api/app-size", appSizeHandler(opts.Cfg, cfgMu))
	mux.HandleFunc("/api/app", appHandler(opts.Cfg, cfgMu, opts.Runner, opts.AllowMutations))
	mux.HandleFunc("/api/vars", varsHandler(opts.Cfg, cfgMu))
	mux.HandleFunc("/api/traces", tracesHandler(opts.OTel))
	mux.HandleFunc("GET /api/traces/stream", traceStreamHandler(opts.OTel))
	mux.HandleFunc("/api/otel-metrics", otelMetricsHandler(opts.OTelMetrics))
	mux.HandleFunc("/api/templates", templatesHandler())
	mux.HandleFunc("/api/version", versionHandler(opts.CommitSHA))

	// --- KV Explorer routes (always registered; stores can be added dynamically) ---
	mux.HandleFunc("/api/kv/stores", kvStoresHandler(opts.Cfg, cfgMu))
	mux.HandleFunc("/api/kv/stores/", kvProxyHandler(opts.Runner))

	// --- Read-only SQLite browser ---
	browser := sqliteBrowser{dir: opts.Dir, paths: opts.SQLiteFiles, cfg: opts.Cfg, mu: cfgMu}
	mux.HandleFunc("GET /api/sqlite", browser.list)
	mux.HandleFunc("GET /api/sqlite/db", browser.tables)
	mux.HandleFunc("POST /api/sqlite/query", browser.query)

	// --- Hurl HTTP testing routes ---
	mux.HandleFunc("/api/hurl-tests", hurlTestsHandler(opts.Dir, hurlStore))
	mux.HandleFunc("/api/hurl-run", hurlRunHandler(opts.Dir, opts.Runner, opts.Cfg, hurlStore, opts.OTel))
	mux.HandleFunc("/api/hurl-run-all", hurlRunAllHandler(opts.Dir, opts.Runner, opts.Cfg, hurlStore, opts.OTel))

	// --- Mutation routes (require --allow-edits) ---
	mutationGuard := func(h http.HandlerFunc) http.HandlerFunc {
		if opts.AllowMutations {
			return h
		}
		return func(w http.ResponseWriter, r *http.Request) {
			jsonErr(w, http.StatusForbidden, "edits are disabled; restart the dashboard with --allow-edits to enable them")
		}
	}
	mux.HandleFunc("/api/hurl-file", hurlFileHandler(opts.Dir, opts.AllowMutations))
	mux.HandleFunc("/api/hurl-delete", mutationGuard(hurlDeleteHandler(opts.Dir)))
	mux.HandleFunc("POST /api/spin-toml", mutationGuard(saveSpinTomlHandler(&opts, cfgMu)))
	mux.HandleFunc("/api/add-component", mutationGuard(addComponentHandler(&opts, cfgMu)))
	mux.HandleFunc("/api/add-variable", mutationGuard(addVariableHandler(&opts, cfgMu)))
	mux.HandleFunc("/api/add-binding", mutationGuard(addBindingHandler(&opts, cfgMu)))
	mux.HandleFunc("/api/add-component-variable", mutationGuard(addComponentVariableHandler(&opts, cfgMu)))
	mux.HandleFunc("/api/remove-binding", mutationGuard(removeBindingHandler(&opts, cfgMu)))
	mux.HandleFunc("/api/restart", restartHandler(opts.Runner))
	mux.HandleFunc("/api/build-restart", buildAndRestartHandler(&opts))

	// Unknown API routes should never return a successful HTML response.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		jsonErr(w, http.StatusNotFound, "unknown API route")
	})

	// --- SPA static file handler ---
	distFS, err := fs.Sub(embeddedUI, "ui/dist")
	if err != nil {
		return nil, fmt.Errorf("creating sub-FS for ui/dist: %w", err)
	}
	fileServer := http.FileServer(http.FS(distFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		// Let the file server handle assets that exist; fall back to index.html
		// for all other paths so React Router can manage client-side routing.
		_, statErr := fs.Stat(distFS, r.URL.Path[1:])
		if r.URL.Path != "/" && statErr != nil {
			r.URL.Path = "/"
		}
		fileServer.ServeHTTP(w, r)
	})

	return mux, nil
}

// Addr returns the listen address string for the given host and port. An
// empty host is every interface.
func Addr(host string, port int) string {
	return net.JoinHostPort(host, strconv.Itoa(port))
}

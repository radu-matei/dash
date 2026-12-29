package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/otel"
	"github.com/spinframework/dash/internal/process"
)

// HurlTestFile represents a discovered .hurl test file.
type HurlTestFile struct {
	Name         string         `json:"name"`
	ModifiedAtMs int64          `json:"modifiedAtMs"`
	Path         string         `json:"path"` // relative to project root
	Dir          string         `json:"dir"`
	Content      string         `json:"content,omitempty"`
	LastRun      *HurlRunResult `json:"lastRun,omitempty"`
}

// HurlRunResult is returned after executing a hurl test.
type HurlRunResult struct {
	Success     bool   `json:"success"`
	Cancelled   bool   `json:"cancelled,omitempty"`
	Output      string `json:"output"`
	DurationMs  int64  `json:"durationMs"`
	StartTimeMs int64  `json:"startTimeMs"`
	EndTimeMs   int64  `json:"endTimeMs"`
	File        string `json:"file"`
	ExitCode    int    `json:"exitCode"`
	RunID       string `json:"runId"`
	TraceID     string `json:"traceId"`
}

// hurlLastRuns stores the most recent run result for each test file path.
type hurlLastRuns struct {
	mu   sync.RWMutex
	runs map[string]HurlRunResult
	dir  string // project directory, for persisting to disk
}

const lastRunsFile = ".spin/dash-test-runs.json"

func newHurlLastRuns(dir string) *hurlLastRuns {
	s := &hurlLastRuns{
		runs: make(map[string]HurlRunResult),
		dir:  dir,
	}
	s.load()
	return s
}

func (s *hurlLastRuns) store(path string, result HurlRunResult) {
	s.mu.Lock()
	s.runs[path] = result
	s.mu.Unlock()
	s.persist()
}

func (s *hurlLastRuns) get(path string) *HurlRunResult {
	s.mu.RLock()
	r, ok := s.runs[path]
	s.mu.RUnlock()
	if !ok {
		return nil
	}
	return &r
}

// persist writes the last-run map to disk so it survives restarts.
func (s *hurlLastRuns) persist() {
	s.mu.RLock()
	summaries := make(map[string]HurlRunResult, len(s.runs))
	for path, result := range s.runs {
		result.Output = "" // Verbose output can contain request credentials.
		summaries[path] = result
	}
	data, err := json.Marshal(summaries)
	s.mu.RUnlock()
	if err != nil {
		return
	}
	p := filepath.Join(s.dir, lastRunsFile)
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	_ = os.WriteFile(p, data, 0o644)
}

// load reads persisted last-run results from disk.
func (s *hurlLastRuns) load() {
	p := filepath.Join(s.dir, lastRunsFile)
	data, err := os.ReadFile(p)
	if err != nil {
		return
	}
	var runs map[string]HurlRunResult
	if err := json.Unmarshal(data, &runs); err != nil {
		return
	}
	// Ignore output in files persisted by older dashboard versions.
	for k, v := range runs {
		v.Output = ""
		runs[k] = v
	}
	s.mu.Lock()
	s.runs = runs
	s.mu.Unlock()
}

// skipDirs contains directories we skip when scanning for .hurl files.
var skipDirs = map[string]bool{
	".git": true, "node_modules": true, "target": true, ".spin": true,
	"__pycache__": true, "dist": true, "build": true, ".venv": true,
	"venv": true, ".next": true,
}

// discoverHurlFiles walks dir and returns all .hurl files found.
func discoverHurlFiles(dir string) []HurlTestFile {
	var files []HurlTestFile
	_ = filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		if info.IsDir() {
			if skipDirs[info.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasSuffix(info.Name(), ".hurl") {
			relPath, _ := filepath.Rel(dir, path)
			files = append(files, HurlTestFile{
				Name:         info.Name(),
				ModifiedAtMs: info.ModTime().UnixMilli(),
				Path:         relPath,
				Dir:          filepath.Dir(relPath),
			})
		}
		return nil
	})
	if files == nil {
		files = []HurlTestFile{}
	}
	return files
}

// runHurlFile executes a single hurl test file and stores the result.
func runHurlFile(ctx context.Context, dir, relPath string, variables map[string]string, runner *process.Runner, cfg *config.AppConfig, store *hurlLastRuns, traces *otel.Receiver) HurlRunResult {
	absPath := filepath.Join(dir, relPath)

	// Each file is one trace; its requests explicitly send {{traceparent}}.
	// The parent span measures the actual Hurl process, including assertions.
	runID := randomHurlID(16)
	traceID := randomHurlID(16)
	spanID := randomHurlID(8)
	args := []string{"--test", "--very-verbose", "--no-color", "--error-format", "long",
		"--connect-timeout", "30", "--max-time", "120"}

	addr := runner.ListenAddr()
	if addr == "" {
		addr = cfg.ListenAddr
	}
	if addr != "" {
		args = append(args, "--variable", "base_url="+addr)
	}

	keys := make([]string, 0, len(variables))
	for k := range variables {
		if k != "run_id" && k != "traceparent" { // Reserved: every run must be isolated.
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		args = append(args, "--variable", k+"="+variables[k])
	}
	args = append(args, "--variable", "run_id="+runID,
		"--variable", "traceparent=00-"+traceID+"-"+spanID+"-01", absPath)

	// Disconnecting the caller stops the process; a lost UI cannot leave a
	// test running indefinitely. Individual requests also have a 120s limit.
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "hurl", args...)
	cmd.Dir = dir

	startTime := time.Now()
	output, err := cmd.CombinedOutput()
	endTime := time.Now()
	if ctx.Err() != nil {
		output = append(output, []byte("\nHurl run stopped: "+ctx.Err().Error()+"\n")...)
	} else if err != nil && len(output) == 0 {
		output = []byte(err.Error())
	}

	exitCode := 0
	success := true
	if err != nil {
		success = false
		if exitErr, ok := err.(*exec.ExitError); ok {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = -1
		}
	}

	result := HurlRunResult{
		Success:     success,
		Cancelled:   !success && ctx.Err() == context.Canceled,
		Output:      string(output),
		DurationMs:  endTime.Sub(startTime).Milliseconds(),
		StartTimeMs: startTime.UnixMilli(),
		EndTimeMs:   endTime.UnixMilli(),
		File:        relPath,
		ExitCode:    exitCode,
		RunID:       runID,
		TraceID:     traceID,
	}

	if traces != nil {
		status := "OK"
		if !success {
			status = "ERROR"
		}
		traces.RecordSpan(otel.Span{
			TraceID: traceID, SpanID: spanID, Name: "Hurl " + relPath,
			StartTime: startTime, Duration: result.DurationMs, Status: status,
			Attrs: map[string]string{"test.run_id": runID, "test.file": relPath, "test.exit_code": fmt.Sprint(exitCode)},
		})
	}
	// Keep parameterized output in the initiating tab only. Hurl's verbose
	// diagnostics can echo private variables, even when a test fails early.
	cached := result
	if len(keys) > 0 {
		cached.Output = ""
	}
	store.store(relPath, cached)
	return result
}

// randomHurlID returns a W3C-compatible, non-zero lowercase hex identifier.
func randomHurlID(bytes int) string {
	buf := make([]byte, bytes)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf)
}

// hurlTestsHandler serves GET /api/hurl-tests — discovers all .hurl files in the project.
func hurlTestsHandler(dir string, store *hurlLastRuns) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			jsonErr(w, http.StatusMethodNotAllowed, "GET required")
			return
		}

		files := discoverHurlFiles(dir)

		// Attach last run results to each file.
		for i := range files {
			files[i].LastRun = store.get(files[i].Path)
		}

		jsonOK(w, map[string]interface{}{
			"files":         files,
			"hurlInstalled": isHurlInstalled(),
			"defaultDir":    "tests",
		})
	}
}

// hurlFileHandler serves GET/POST /api/hurl-file — reads or writes a .hurl file.
// Writing (POST) requires allowMutations; reading (GET) is always permitted.
func hurlFileHandler(dir string, allowMutations bool) http.HandlerFunc {
	var writeMu sync.Mutex
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			relPath := r.URL.Query().Get("path")
			if relPath == "" {
				jsonErr(w, http.StatusBadRequest, "path query parameter is required")
				return
			}
			if !isSafePath(relPath) {
				jsonErr(w, http.StatusBadRequest, "invalid path")
				return
			}

			absPath := filepath.Join(dir, relPath)
			content, err := os.ReadFile(absPath)
			if err != nil {
				jsonErr(w, http.StatusNotFound, "file not found: "+relPath)
				return
			}

			jsonOK(w, HurlTestFile{
				Name:    filepath.Base(relPath),
				Path:    relPath,
				Dir:     filepath.Dir(relPath),
				Content: string(content),
			})

		case http.MethodPost:
			if !allowMutations {
				jsonErr(w, http.StatusForbidden, "edits are disabled; restart the dashboard with --allow-edits to enable them")
				return
			}
			var req struct {
				Path       string  `json:"path"`
				Content    string  `json:"content"`
				Original   *string `json:"original"`
				CreateOnly bool    `json:"createOnly"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				jsonErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
				return
			}
			if req.Path == "" || req.Content == "" {
				jsonErr(w, http.StatusBadRequest, "path and content are required")
				return
			}
			if !isSafePath(req.Path) {
				jsonErr(w, http.StatusBadRequest, "invalid path")
				return
			}
			if !strings.HasSuffix(req.Path, ".hurl") {
				req.Path += ".hurl"
			}

			absPath := filepath.Join(dir, req.Path)

			// Create parent directory if it doesn't exist.
			if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
				jsonErr(w, http.StatusInternalServerError, "creating directory: "+err.Error())
				return
			}

			// The editor can remain open while an agent changes the same file.
			// Compare against the snapshot read by the UI before overwriting it.
			writeMu.Lock()
			defer writeMu.Unlock()
			if req.Original != nil {
				previous, err := os.ReadFile(absPath)
				if err != nil || string(previous) != *req.Original {
					jsonErr(w, http.StatusConflict, "The file changed on disk. Copy your edits before reloading the file.")
					return
				}
			}
			flags := os.O_WRONLY | os.O_CREATE | os.O_TRUNC
			if req.CreateOnly {
				flags |= os.O_EXCL
			}
			f, err := os.OpenFile(absPath, flags, 0o644)
			if os.IsExist(err) {
				jsonErr(w, http.StatusConflict, "A test with that name already exists. Choose a different name.")
				return
			}
			if err == nil {
				_, err = f.WriteString(req.Content)
				if closeErr := f.Close(); err == nil {
					err = closeErr
				}
			}
			if err != nil {
				jsonErr(w, http.StatusInternalServerError, "writing file: "+err.Error())
				return
			}

			jsonOK(w, map[string]string{
				"message": fmt.Sprintf("Saved %s", req.Path),
				"path":    req.Path,
			})

		default:
			jsonErr(w, http.StatusMethodNotAllowed, "GET or POST required")
		}
	}
}

// hurlRunHandler serves POST /api/hurl-run — executes a hurl test file.
func hurlRunHandler(dir string, runner *process.Runner, cfg *config.AppConfig, store *hurlLastRuns, traces *otel.Receiver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			jsonErr(w, http.StatusMethodNotAllowed, "POST required")
			return
		}

		if !isHurlInstalled() {
			jsonErr(w, http.StatusPreconditionFailed,
				"hurl is not installed. Install it from https://hurl.dev — e.g. `brew install hurl`")
			return
		}

		var req struct {
			Path      string            `json:"path"`
			Original  *string           `json:"original"`
			Variables map[string]string `json:"variables"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			jsonErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
			return
		}
		if req.Path == "" {
			jsonErr(w, http.StatusBadRequest, "path is required")
			return
		}
		if !isSafePath(req.Path) {
			jsonErr(w, http.StatusBadRequest, "invalid path")
			return
		}

		absPath := filepath.Join(dir, req.Path)
		if _, err := os.Stat(absPath); os.IsNotExist(err) {
			jsonErr(w, http.StatusNotFound, "file not found: "+req.Path)
			return
		}

		if req.Original != nil {
			content, err := os.ReadFile(absPath)
			if err != nil || string(content) != *req.Original {
				jsonErr(w, http.StatusConflict, "The file changed on disk. Reload it to review the changes before running.")
				return
			}
		}

		result := runHurlFile(r.Context(), dir, req.Path, req.Variables, runner, cfg, store, traces)
		jsonOK(w, result)
	}
}

// hurlRunAllHandler serves POST /api/hurl-run-all — runs multiple hurl test files sequentially.
func hurlRunAllHandler(dir string, runner *process.Runner, cfg *config.AppConfig, store *hurlLastRuns, traces *otel.Receiver) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			jsonErr(w, http.StatusMethodNotAllowed, "POST required")
			return
		}

		if !isHurlInstalled() {
			jsonErr(w, http.StatusPreconditionFailed,
				"hurl is not installed. Install it from https://hurl.dev — e.g. `brew install hurl`")
			return
		}

		var req struct {
			Paths     []string          `json:"paths"`
			Variables map[string]string `json:"variables"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			jsonErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
			return
		}

		// If no paths specified, discover all .hurl files.
		paths := req.Paths
		if len(paths) == 0 {
			for _, f := range discoverHurlFiles(dir) {
				paths = append(paths, f.Path)
			}
		}

		var results []HurlRunResult
		for _, p := range paths {
			if r.Context().Err() != nil {
				break
			}
			if !isSafePath(p) {
				continue
			}
			absPath := filepath.Join(dir, p)
			if _, err := os.Stat(absPath); os.IsNotExist(err) {
				continue
			}
			result := runHurlFile(r.Context(), dir, p, req.Variables, runner, cfg, store, traces)
			results = append(results, result)
		}

		if results == nil {
			results = []HurlRunResult{}
		}

		jsonOK(w, map[string]interface{}{
			"results": results,
		})
	}
}

// hurlDeleteHandler serves POST /api/hurl-delete — deletes a .hurl file.
func hurlDeleteHandler(dir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			jsonErr(w, http.StatusMethodNotAllowed, "POST required")
			return
		}

		var req struct {
			Path string `json:"path"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			jsonErr(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
			return
		}
		if req.Path == "" {
			jsonErr(w, http.StatusBadRequest, "path is required")
			return
		}
		if !isSafePath(req.Path) || !strings.HasSuffix(req.Path, ".hurl") {
			jsonErr(w, http.StatusBadRequest, "invalid path — must be a .hurl file")
			return
		}

		absPath := filepath.Join(dir, req.Path)
		if err := os.Remove(absPath); err != nil {
			if os.IsNotExist(err) {
				jsonErr(w, http.StatusNotFound, "file not found")
			} else {
				jsonErr(w, http.StatusInternalServerError, "deleting file: "+err.Error())
			}
			return
		}

		jsonOK(w, map[string]string{"message": fmt.Sprintf("Deleted %s", req.Path)})
	}
}

func isHurlInstalled() bool {
	_, err := exec.LookPath("hurl")
	return err == nil
}

// isSafePath prevents directory traversal attacks.
func isSafePath(p string) bool {
	if p == "" {
		return false
	}
	cleaned := filepath.Clean(p)
	return !strings.HasPrefix(cleaned, "..") && !filepath.IsAbs(cleaned)
}

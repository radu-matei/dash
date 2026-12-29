// Package wasm inspects a local binary using wasm-tools. It never instantiates
// a module, invokes a guest, downloads dependencies or modifies an artifact.
package wasm

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type Result struct {
	Status    string    `json:"status"`
	Message   string    `json:"message,omitempty"`
	Format    string    `json:"format,omitempty"`
	SizeBytes int64     `json:"sizeBytes,omitempty"`
	Cached    bool      `json:"cached,omitempty"`
	WASI      []string  `json:"wasi"`
	Imports   []Binding `json:"imports"`
	Exports   []Binding `json:"exports"`
	WIT       string    `json:"wit,omitempty"`
	Truncated bool      `json:"truncated,omitempty"`
}

type Binding struct {
	Kind      string     `json:"kind"`
	Name      string     `json:"name"`
	Module    string     `json:"module,omitempty"`
	Signature string     `json:"signature,omitempty"`
	Functions []Function `json:"functions,omitempty"`
}

type Function struct {
	Name      string `json:"name"`
	Signature string `json:"signature"`
}

const (
	maxFile     = 128 << 20
	maxOutput   = 8 << 20
	maxWIT      = 512 << 10
	maxBindings = 2048
	maxCache    = 12
)

type entry struct {
	path   string
	info   os.FileInfo
	result Result
}

// Inspector belongs to a single dashboard. Serialize expensive tool invocations
// and cache only successful shapes. Never retain binaries or module bodies.
type Inspector struct {
	slot     chan struct{}
	registry string
	cache    []entry
}

func New() *Inspector {
	i := &Inspector{slot: make(chan struct{}, 1)}
	if root, err := os.UserCacheDir(); err == nil {
		i.registry = filepath.Join(root, "spin", "registry")
	}
	return i
}

// CachedPath mirrors spin-loader's cache lookup for a pinned source (including the data
// fallback). Never use a URL, package name or unvalidated digest as a path.
func (i *Inspector) CachedPath(digest string) string {
	hash, ok := strings.CutPrefix(digest, "sha256:")
	if !ok || i.registry == "" || len(hash) != 64 {
		return ""
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return ""
	}
	if runtime.GOOS == "windows" {
		digest = strings.ReplaceAll(digest, ":", "_")
	}
	for _, sub := range []string{"wasm", "data"} {
		path := filepath.Join(i.registry, sub, digest)
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path
		}
	}
	return ""
}

func (r Result) fail(status, message string) Result {
	r.Status, r.Message = status, message
	return r
}

// Inspect accepts only paths or digests resolved by the server from spin.toml.
// An empty path denotes a remote source. Returned slices are immutable.
func (i *Inspector) Inspect(ctx context.Context, path, digest string) Result {
	r := Result{Imports: []Binding{}, Exports: []Binding{}, WASI: []string{}}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	select {
	case i.slot <- struct{}{}:
		defer func() { <-i.slot }()
	case <-ctx.Done():
		return r.fail("error", "Inspection timed out. Try again.")
	}
	if path == "" || digest != "" {
		path = i.CachedPath(digest)
		if path == "" {
			return r.fail("remote", "This source is remote. Inspection requires a local file or a pinned binary in Spin’s default cache.")
		}
		r.Cached = true
	}
	info, err := os.Stat(path)
	if os.IsNotExist(err) {
		return r.fail("missing", "The Wasm file is missing. Build the application and try again.")
	}
	if err != nil || !info.Mode().IsRegular() {
		return r.fail("unsupported", "The source is not a readable Wasm file.")
	}
	r.SizeBytes = info.Size()
	if info.Size() > maxFile {
		return r.fail("too-large", "Inspection is limited to binaries up to 128 MiB.")
	}
	for n, it := range i.cache {
		if it.path == path && it.result.Cached == r.Cached && it.info.Size() == info.Size() &&
			it.info.ModTime() == info.ModTime() && os.SameFile(info, it.info) {
			// Move the hit to the front of the small, bounded cache.
			copy(i.cache[1:n+1], i.cache[:n])
			i.cache[0] = it
			return it.result
		}
	}
	f, err := os.Open(path)
	if err != nil {
		return r.fail("error", "Could not read the Wasm file.")
	}
	defer f.Close()
	// Read one bounded snapshot. In particular, a rebuild must not change
	// the bytes between digest verification and either wasm-tools invocation.
	data := make([]byte, info.Size())
	_, readErr := io.ReadFull(f, data)
	after, err := f.Stat()
	if readErr != nil || err != nil || !os.SameFile(info, after) ||
		info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return r.fail("error", "The Wasm file could not be read completely. Retry after the build finishes.")
	}
	if r.Cached {
		hash := sha256.Sum256(data)
		if !strings.EqualFold(digest, "sha256:"+hex.EncodeToString(hash[:])) {
			return r.fail("error", "The cached binary does not match the manifest digest.")
		}
	}
	switch {
	case bytes.HasPrefix(data, []byte("\x00asm\x01\x00\x00\x00")):
		r.Format = "module"
	case bytes.HasPrefix(data, []byte("\x00asm\x0d\x00\x01\x00")):
		r.Format = "component"
	default:
		return r.fail("unsupported", "The source is not a supported WebAssembly binary.")
	}
	tool, err := exec.LookPath("wasm-tools")
	if err != nil {
		return r.fail("tool-unavailable", "Install wasm-tools and make sure it is on the dashboard’s PATH to inspect this binary.")
	}
	r = inspect(ctx, tool, data, r)
	if r.Status == "ok" {
		i.cache = append([]entry{{path, info, r}}, i.cache[:min(len(i.cache), maxCache-1)]...)
	}
	return r
}

// stopWriter makes the child lose its stdout pipe once the budget is spent.
// Stderr can include paths, data or terminal escape sequences and is discarded.
type stopWriter struct {
	buf      bytes.Buffer
	exceeded bool
}

func (w *stopWriter) Write(p []byte) (int, error) {
	if w.buf.Len()+len(p) > maxOutput {
		w.exceeded = true
		return 0, errOutputLimit
	}
	return w.buf.Write(p)
}

func run(ctx context.Context, tool string, data []byte, args ...string) (string, error) {
	var out stopWriter
	cmd := exec.CommandContext(ctx, tool, args...)
	cmd.Stdin = bytes.NewReader(data)
	cmd.Stdout = &out
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	if out.exceeded {
		return "", errOutputLimit
	}
	if err != nil {
		return "", err
	}
	return out.buf.String(), nil
}

var errOutputLimit = errors.New("wasm-tools output too large")

func inspect(ctx context.Context, tool string, data []byte, r Result) Result {
	// Some core modules also carry component-type custom sections. Preserve
	// their embedded WIT alongside the actual low-level ABI.
	var err error
	if r.Format == "module" {
		var wat string
		wat, err = run(ctx, tool, data, "print", "--skeleton", "--color", "never")
		if err == nil {
			parseModule(wat, &r)
		}
	}
	if err == nil && (r.Format == "component" || bytes.Contains(data, []byte("component-type"))) {
		var wit string
		wit, err = run(ctx, tool, data, "component", "wit", "--no-docs", "--color", "never")
		if r.Format == "component" && err == nil {
			if !parseWIT(wit, &r) {
				return r.fail("unsupported", "The artifact has no inspectable component world.")
			}
		} else if r.Format == "module" && err != nil {
			// WIT metadata is optional on a core module.
			r.Truncated = r.Truncated || errors.Is(err, errOutputLimit)
			err = nil
		}
		r.WIT = wit
	}
	// Apply the same result limits if a secondary metadata query fails.
	if len(r.WIT) > maxWIT {
		r.WIT = strings.Clone(r.WIT[:strings.LastIndexByte(r.WIT[:maxWIT], '\n')+1])
		r.Truncated = true
	}
	r.finish()
	if ctx.Err() != nil {
		return r.fail("error", "Wasm inspection timed out. Try again.")
	}
	if errors.Is(err, errOutputLimit) {
		return r.fail("too-large", "The Wasm interface is too large to inspect.")
	}
	if err != nil {
		return r.fail("unsupported", "wasm-tools could not decode this artifact. Check the build and your wasm-tools version.")
	}
	r.Status = "ok"
	return r
}

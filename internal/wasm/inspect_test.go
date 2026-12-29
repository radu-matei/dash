package wasm

import (
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestComponentWIT(t *testing.T) {
	const input = `package root:component;

world root {
  import wasi:io/poll@0.2.9;
  import hello: interface {
    echo: func(value: string) -> string;
  }
  import lookup: func(name: string) -> option<string>;
  export wasi:http/handler@0.3.0-rc.2;
  export run: async func();
}
package wasi:io@0.2.9 {
  interface poll {
    resource pollable {
      constructor();
      block: func();
    }
    poll: func(in: list<borrow<pollable>>) -> list<u32>;
  }
}
package wasi:http@0.3.0-rc.2 {
  interface handler {
    handle: async func(request: request) -> result<response, error-code>;
  }
}`
	var r Result
	if !parseWIT(input, &r) {
		t.Fatal("missing world")
	}
	r.finish()
	if len(r.Imports) != 3 || len(r.Exports) != 2 || !slices.Equal(r.WASI, []string{"Preview 2", "Preview 3"}) {
		t.Fatalf("wrong shape: %+v", r)
	}
	want := []Function{{"pollable.constructor", "func()"}, {"pollable.block", "func()"}, {"poll", "func(in: list<borrow<pollable>>) -> list<u32>"}}
	if !slices.Equal(r.Imports[0].Functions, want) || r.Imports[1].Functions[0].Name != "echo" || r.Imports[2].Signature != "func(name: string) -> option<string>" {
		t.Fatalf("imports: %+v", r.Imports)
	}
	if r.Exports[0].Functions[0].Signature != "async func(request: request) -> result<response, error-code>" || r.Exports[1].Signature != "async func()" {
		t.Fatalf("exports: %+v", r.Exports)
	}
}

func TestCoreBindings(t *testing.T) {
	const wat = `(module
  (type $f (;0;) (func (param i32 i64) (result i32 i64)))
  (type (;1;) (func))
  (import "wasi_snapshot_preview1" "fd_write" (func $fd (;0;) (type $f)))
  (import "env" "m\u{22}" (memory (;0;) 1 4))
  (global (;0;) (mut i32) i32.const 123456)
  (table $tb (;0;) 4 funcref)
  (export "echo" (func $fd))
  (export "entry" (func 1))
  (export "memory" (memory 0))
  (export "counter" (global 0))
  (export "table" (table $tb))
  (func (;1;) (type 1) ...)
)`
	var r Result
	parseModule(wat, &r)
	r.finish()
	if len(r.Imports) != 2 || len(r.Exports) != 5 || !slices.Equal(r.WASI, []string{"Preview 1"}) || r.Truncated {
		t.Fatalf("wrong shape: %+v", r)
	}
	if r.Imports[0].Signature != "func(i32, i64) -> (i32, i64)" || r.Imports[1].Name != `m"` {
		t.Fatalf("imports: %+v", r.Imports)
	}
	for n, want := range []string{r.Imports[0].Signature, "func()", "1 4", "(mut i32)", "4 funcref"} {
		if b := r.Exports[n]; b.Signature != want {
			t.Errorf("%s got %s want %s", b.Name, b.Signature, want)
		}
	}
}

func writeArtifact(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestUnavailable(t *testing.T) {
	i := New()
	path := filepath.Join(t.TempDir(), "fake.wasm")
	t.Setenv("PATH", t.TempDir())
	check := func(want string) {
		t.Helper()
		if got := i.Inspect(t.Context(), path, ""); got.Status != want || got.Message == "" || got.Imports == nil || got.Exports == nil || got.WASI == nil {
			t.Fatalf("got %+v want %s", got, want)
		}
	}
	check("missing")
	writeArtifact(t, path, []byte("not a Wasm binary"))
	check("unsupported")
	writeArtifact(t, path, []byte("\x00asm\x01\x00\x00\x00"))
	check("tool-unavailable")
	if err := os.Truncate(path, maxFile+1); err != nil {
		t.Fatal(err)
	}
	check("too-large")
}

func TestSpinCache(t *testing.T) {
	i := New()
	i.registry = t.TempDir()
	t.Setenv("PATH", t.TempDir())
	for _, value := range []string{"", "sha256:../app.wasm", "sha256:" + strings.Repeat("/", 64)} {
		if r := i.Inspect(t.Context(), "", value); r.Status != "remote" {
			t.Fatalf("bad digest accepted: %+v", r)
		}
	}
	data := []byte("\x00asm\x0d\x00\x01\x00")
	digest := fmt.Sprintf("sha256:%x", sha256.Sum256(data))
	file := digest
	if runtime.GOOS == "windows" {
		file = strings.ReplaceAll(file, ":", "_")
	}
	for _, sub := range []string{"data", "wasm"} {
		dir := filepath.Join(i.registry, sub)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, file)
		writeArtifact(t, path, []byte("wrong"))
		if r := i.Inspect(t.Context(), "", digest); r.Status != "error" || !strings.Contains(r.Message, "digest") {
			t.Fatalf("digest mismatch: %+v", r)
		}
		writeArtifact(t, path, data)
		if r := i.Inspect(t.Context(), "", digest); !r.Cached || r.Format != "component" || r.Status != "tool-unavailable" {
			t.Fatalf("missing cache hit: %+v", r)
		}
	}
}

func TestLimits(t *testing.T) {
	r := Result{Imports: make([]Binding, maxBindings+10), Exports: []Binding{{Name: "run"}}}
	r.finish()
	if !r.Truncated || len(r.Imports)+len(r.Exports) != maxBindings || len(r.Exports) != 1 {
		t.Fatal("result budget lost entry point")
	}
	var w stopWriter
	if _, err := w.Write(make([]byte, maxOutput+1)); err == nil || !w.exceeded {
		t.Fatal("oversized tool output accepted")
	}
}

// Exercise the installed toolchain when available. The parser and failure
// tests above also run in a plain Go checkout with no wasm-tools installed.
func TestInspectWithWasmTools(t *testing.T) {
	tool, err := exec.LookPath("wasm-tools")
	if err != nil {
		t.Skip("wasm-tools not installed")
	}
	i := New()
	path := filepath.Join(t.TempDir(), "component with spaces.wasm")
	build := func(wat string) {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), tool, "parse")
		cmd.Stdin = strings.NewReader(wat)
		data, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		writeArtifact(t, path, data)
	}
	// A start function that would trap if any guest code were executed.
	build(`(module (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32))) (func $trap unreachable) (start $trap) (export "exit" (func $exit)))`)
	r := i.Inspect(t.Context(), path, "")
	if r.Status != "ok" || r.Format != "module" || len(r.Exports) != 1 || r.Exports[0].Signature != "func(i32)" || r.WIT != "" {
		t.Fatalf("module: %+v", r)
	}
	build(`(component (import "wasi:sample/source@0.2.9" (instance $source (export "next" (func (result u32))))) (export "wasi:sample/sink@0.3.2" (instance $source)))`)
	r = i.Inspect(t.Context(), path, "")
	if r.Status != "ok" || r.Format != "component" || len(r.Imports) != 1 || len(r.Exports) != 1 || len(r.Exports[0].Functions) != 1 || r.Exports[0].Functions[0].Signature != "func() -> u32" || r.WIT == "" || len(r.WASI) != 2 {
		t.Fatalf("component rebuild: %+v", r)
	}
	t.Setenv("PATH", t.TempDir())
	if hit := i.Inspect(t.Context(), path, ""); hit.Status != "ok" || hit.WIT != r.WIT {
		t.Fatal("unchanged artifact was not cached")
	}
}

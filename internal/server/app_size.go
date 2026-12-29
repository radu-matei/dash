package server

import (
	"cmp"
	"context"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/bmatcuk/doublestar/v4"
	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/wasm"
)

type appSize struct {
	sizeSummary
	Components  []componentSize `json:"components"`
	Binaries    []*binarySize   `json:"binaries,omitempty"`
	Unavailable []missingSource `json:"unavailable,omitempty"`
}

type componentSize struct {
	Component string `json:"component"`
	sizeSummary
}

type sizeSummary struct {
	WasmBytes    int64             `json:"wasmBytes"`
	FileBytes    int64             `json:"fileBytes"`
	WasmCount    int               `json:"wasmCount"`
	FileCount    int               `json:"fileCount"`
	SharedBytes  int64             `json:"sharedBytes"`
	Incomplete   bool              `json:"incomplete"`
	LargestFiles []mountedFileSize `json:"largestFiles,omitempty"`
}

type mountedFileSize struct {
	Name       string   `json:"name"`
	Bytes      int64    `json:"bytes"`
	Components []string `json:"components"`
}

type binarySize struct {
	Name  string      `json:"name"`
	Bytes int64       `json:"bytes"`
	Uses  []binaryUse `json:"uses"`
}

type binaryUse struct {
	Component  string `json:"component"`
	Dependency string `json:"dependency,omitempty"`
}

type missingSource struct {
	Component string `json:"component"`
	Source    string `json:"source"`
	Reason    string `json:"reason"`
}

func appSizeHandler(cfg *config.AppConfig, mu *sync.RWMutex) http.HandlerFunc {
	inspector := wasm.New()
	return func(w http.ResponseWriter, r *http.Request) {
		// Reload replaces the component slice. Keep that snapshot and release
		// the lock before scanning potentially large asset directories.
		mu.RLock()
		app := config.AppConfig{Dir: cfg.Dir, Components: cfg.Components}
		mu.RUnlock()
		w.Header().Set("Cache-Control", "no-store")
		jsonOK(w, measureApp(r.Context(), &app, inspector))
	}
}

// The first use determines whether the app counts a source as Wasm or a file.
// Within a component, its own first use determines that classification.
func (s *sizeSummary) add(file mountedFileSize) {
	if len(file.Components) > 1 {
		s.SharedBytes += file.Bytes
	}
	if file.Name == "" {
		s.WasmCount++
		s.WasmBytes += file.Bytes
		return
	}
	s.FileCount++
	s.FileBytes += file.Bytes
	// Keep the response bounded even for very large asset trees.
	const limit = 20
	index, _ := slices.BinarySearchFunc(s.LargestFiles, file, func(a, b mountedFileSize) int {
		return cmp.Or(cmp.Compare(b.Bytes, a.Bytes), strings.Compare(a.Name, b.Name), slices.Compare(a.Components, b.Components))
	})
	if index < limit {
		if len(s.LargestFiles) == limit {
			s.LargestFiles = s.LargestFiles[:limit-1]
		}
		s.LargestFiles = slices.Insert(s.LargestFiles, index, file)
	}
}

// Display only a manifest basename. Resolved paths can reveal host names,
// symlink targets and registry cache keys. URLs may carry credentials.
func binaryLabel(source string) string {
	if strings.Contains(source, "://") {
		u, err := url.Parse(source)
		if err != nil {
			return "Remote Wasm"
		}
		source = u.Path
	}
	name := path.Base(strings.ReplaceAll(source, "\\", "/"))
	if name == "." || name == "/" || strings.HasPrefix(name, "sha256:") || strings.HasPrefix(name, "sha256_") {
		return "Wasm binary"
	}
	return name
}

func measureApp(ctx context.Context, cfg *config.AppConfig, inspector *wasm.Inspector) appSize {
	type owner struct {
		index int
		guest string // Empty for a Wasm component or dependency.
	}
	type source struct {
		bytes  int64
		binary *binarySize
		owners []owner
	}
	size := appSize{Components: make([]componentSize, len(cfg.Components))}
	missing := func(i int, label, reason string) {
		size.Incomplete = true
		size.Components[i].Incomplete = true
		size.Unavailable = append(size.Unavailable, missingSource{cfg.Components[i].ID, label, reason})
	}
	// A canonical path is measured once. Multiple dependency references and
	// overlapping mounts still contribute only once to each component.
	seen := make(map[string]*source)
	record := func(file string, i int, guest string) *source {
		if file == "" {
			return nil
		}
		s := seen[file]
		if s == nil {
			info, err := os.Stat(file)
			if err != nil || !info.Mode().IsRegular() {
				return nil
			}
			s = &source{bytes: info.Size()}
			seen[file] = s
		}
		for _, use := range s.owners {
			if use.index == i {
				return s
			}
		}
		s.owners = append(s.owners, owner{i, guest})
		return s
	}
	addWasm := func(i int, dependency, name string) {
		id := cfg.Components[i].ID
		file, digest, found := wasmSource(cfg, id, dependency)
		name = binaryLabel(name)
		label := cmp.Or(dependency, name)
		switch {
		case !found:
			missing(i, label, "Referenced component is missing")
			return
		case digest != "":
			file = inspector.CachedPath(digest)
			if file == "" {
				missing(i, label, "Binary unavailable in the Spin cache")
				return
			}
		case file == "":
			missing(i, label, "No local binary or pinned cache entry")
			return
		}
		resolved, _ := filepath.EvalSymlinks(file)
		s := record(resolved, i, "")
		if s == nil {
			missing(i, label, "Binary missing or unreadable")
			return
		}
		if s.binary == nil {
			s.binary = &binarySize{Name: name, Bytes: s.bytes}
			size.Binaries = append(size.Binaries, s.binary)
		}
		s.binary.Uses = append(s.binary.Uses, binaryUse{id, dependency})
	}
	// Prefer direct component names over dependency aliases. Process all
	// binaries before broad file globs can claim them.
	for i, c := range cfg.Components {
		if ctx.Err() != nil {
			size.Incomplete = true
			return size
		}
		size.Components[i].Component = c.ID
		addWasm(i, "", c.Source)
	}
	for i, c := range cfg.Components {
		for _, dep := range c.Dependencies {
			if ctx.Err() != nil {
				size.Incomplete = true
				return size
			}
			addWasm(i, dep.Name, cmp.Or(dep.Path, dep.URL))
		}
	}
	for i, c := range cfg.Components {
		for _, mount := range c.Files {
			if ctx.Err() != nil {
				size.Incomplete = true
				return size
			}
			failed := false
			err := walkMount(ctx, cfg.Dir, mount, c.ExcludeFiles, func(file, guest string) {
				if record(file, i, guest) == nil {
					failed = true
				}
			})
			if err != nil || failed {
				label := cmp.Or(mount.Destination, mount.Glob, "File mount")
				if (mount.Destination == "" && !filepath.IsLocal(label)) || strings.Contains(label, "://") {
					label = "File mount"
				}
				missing(i, label, "Check the mount path, glob and file permissions")
			}
		}
	}
	// Resolve sharing after all uses are known. No second filesystem scan.
	for _, s := range seen {
		if ctx.Err() != nil {
			size.Incomplete = true
			return size
		}
		file := mountedFileSize{Bytes: s.bytes, Components: make([]string, len(s.owners))}
		for j, u := range s.owners {
			file.Components[j] = size.Components[u.index].Component
		}
		for j, u := range s.owners {
			file.Name = u.guest
			if j == 0 {
				size.sizeSummary.add(file)
			}
			size.Components[u.index].add(file)
		}
	}
	return size
}

// Return sandbox names, never a host path. A single-file placement uses its
// exact destination. A directory placement appends the path inside the mount.
func guestName(mount config.FileMount, relative, suffix string) string {
	if mount.Destination != "" && !strings.Contains(mount.Destination, "://") {
		return path.Join(mount.Destination, suffix)
	}
	if !filepath.IsLocal(relative) || filepath.IsAbs(mount.Glob) {
		return filepath.Base(relative)
	}
	return filepath.ToSlash(relative)
}

// Like spin-loader, distinguish a literal file, a directory and a string
// glob. Exclusions apply to expanded files relative to the manifest root.
func walkMount(ctx context.Context, dir string, mount config.FileMount, excludes []string, add func(string, string)) error {
	source := mount.Source
	if source == "" {
		source = mount.Glob
	}
	if source == "" || strings.HasPrefix(source, "//") || strings.HasPrefix(source, `\\`) || strings.Contains(source, "://") {
		return fs.ErrInvalid
	}
	root := filepath.Clean(source)
	if !filepath.IsAbs(root) {
		root = filepath.Join(dir, root)
	}
	pattern := "**"
	info, err := os.Stat(root)
	if err == nil && !info.IsDir() {
		file, err := filepath.EvalSymlinks(root)
		if err == nil {
			add(file, guestName(mount, source, ""))
		}
		return err
	}
	if err != nil {
		if mount.Glob == "" || !strings.ContainsAny(source, "*?[") {
			return err
		}
		base, glob := doublestar.SplitPattern(filepath.ToSlash(filepath.Clean(source)))
		root, pattern = filepath.FromSlash(base), glob
		if !filepath.IsAbs(root) {
			root = filepath.Join(dir, root)
		}
	}
	prefix, err := filepath.Rel(dir, root)
	if err != nil {
		return err
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return err
	}
	return doublestar.GlobWalk(os.DirFS(root), pattern, func(name string, entry fs.DirEntry) error {
		if err := ctx.Err(); err != nil || entry.IsDir() {
			return err
		}
		relative := filepath.ToSlash(filepath.Join(prefix, name))
		for _, exclude := range excludes {
			// Spin applies exclusions with glob::Pattern::matches_path,
			// where even a single * may span directory separators.
			pattern, candidate := filepath.ToSlash(exclude), relative
			if !strings.Contains(pattern, "**") {
				pattern = strings.ReplaceAll(pattern, "/", "\x00")
				candidate = strings.ReplaceAll(candidate, "/", "\x00")
			}
			match, err := doublestar.Match(pattern, candidate)
			if err != nil || match {
				return err
			}
		}
		file := filepath.Join(root, name)
		if entry.Type()&fs.ModeSymlink != 0 {
			// A broken link leaves this file unresolved, but other files still count.
			file, _ = filepath.EvalSymlinks(file)
		}
		add(file, guestName(mount, relative, name))
		return nil
	}, doublestar.WithNoFollow(), doublestar.WithFailOnIOErrors())
}

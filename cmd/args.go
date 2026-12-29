package cmd

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
)

// Let Cobra parse only dashboard flags. Leave all other options, including
// plugin-specific trigger options, in their original order for Spin. A local
// source is special on either side of -- because the dashboard also needs it.
func dashboardArgs(cmd *cobra.Command, args []string) ([]string, error) {
	cmd.InitDefaultHelpFlag()
	var dashboard, spin []string
	var forwarded, selected bool
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			if forwarded {
				spin = append(spin, args[i:]...)
				break
			}
			forwarded = true
			continue
		}

		name, value, inline := strings.Cut(arg, "=")
		switch {
		case name == "--from-registry" || name == "--from-prepared":
			return nil, fmt.Errorf("dashboard requires a local Spin manifest or app directory (use -f PATH)")
		case name == "--from" || name == "--from-file" || name == "--file" || strings.HasPrefix(arg, "-f"):
			if selected {
				return nil, fmt.Errorf("specify only one application with -f or --from")
			}
			if strings.HasPrefix(arg, "-f") && name != "-f" {
				value, inline = arg[2:], true
			}
			if !inline && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				value = args[i]
			}
			if value == "" {
				return nil, fmt.Errorf("-f/--from requires an app directory or manifest path")
			}
			selected = true
			dashboard = append(dashboard, "--from="+value)
			continue
		}

		if !forwarded {
			if name == "-h" {
				name = "--help"
			}
			if key, ok := strings.CutPrefix(name, "--"); ok {
				if flag := cmd.Flags().Lookup(key); flag != nil {
					dashboard = append(dashboard, arg)
					if !inline && flag.NoOptDefVal == "" {
						if i+1 >= len(args) || args[i+1] == "--" {
							return nil, fmt.Errorf("%s requires a value", name)
						}
						i++
						dashboard = append(dashboard, args[i])
					}
					continue
				}
			}
		}
		spin = append(spin, arg)
	}
	return append(append(dashboard, "--"), spin...), nil
}

func resolveManifest(cwd, from string) (string, error) {
	if from != "" {
		path := from
		if !filepath.IsAbs(path) {
			path = filepath.Join(cwd, path)
		}
		info, err := os.Stat(path)
		if err == nil && info.IsDir() {
			path = filepath.Join(path, "spin.toml")
			info, err = os.Stat(path)
		}
		if err != nil {
			return "", fmt.Errorf("dashboard requires a local Spin manifest: %w", err)
		}
		if !info.Mode().IsRegular() || strings.EqualFold(filepath.Ext(path), ".wasm") {
			return "", fmt.Errorf("expected a local Spin manifest or app directory, got %q", from)
		}
		return filepath.Clean(path), nil
	}

	// Like spin up, search the current directory and up to 19 parents,
	// stopping at the repository boundary.
	dir := cwd
	for range 20 {
		path := filepath.Join(dir, "spin.toml")
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path, nil
		} else if err != nil && !os.IsNotExist(err) {
			return "", err
		}
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil || filepath.Dir(dir) == dir {
			break
		}
		dir = filepath.Dir(dir)
	}
	return "", fmt.Errorf("no spin.toml found from %s. Use 'spin dashboard -f <directory or manifest>'", cwd)
}

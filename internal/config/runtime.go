package config

import (
	"context"
	"os/exec"
	"regexp"
	"time"
)

// RuntimeInfo describes the Spin invocation. It does not expose arbitrary
// spin up arguments, which can include variables and credentials.
type RuntimeInfo struct {
	Version        string `json:"version,omitempty"`
	Reuse          string `json:"reuse,omitempty"`
	Concurrent     string `json:"concurrent,omitempty"`
	IdleTimeout    string `json:"idleTimeout,omitempty"`
	RequestTimeout string `json:"requestTimeout,omitempty"`
}

var versionLine = regexp.MustCompile(`^spin (\d+\.\d+\.\d+[-+.a-zA-Z0-9]*)(?:\s|$)`)
var countValue = regexp.MustCompile(`^[0-9]+(?:\.\.[0-9]+)?$`)
var timeValue = regexp.MustCompile(`^[0-9]+(?:[munμ]?s)?(?:\.\.[0-9]+(?:[munμ]?s)?)?$`)

// Read the version from the same executable as spin up, once at startup.
func InspectRuntime(bin string, args []string) RuntimeInfo {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, bin, "--version").Output()
	return runtimeInfo(string(out), args)
}

func runtimeInfo(version string, args []string) RuntimeInfo {
	var info RuntimeInfo
	if match := versionLine.FindStringSubmatch(version); match != nil {
		info.Version = match[1]
	}
	limit := func(name string, valid *regexp.Regexp) string {
		if value := spinFlag(args, name, ""); valid.MatchString(value) {
			return value
		}
		return ""
	}
	info.Reuse = limit("--max-instance-reuse-count", countValue)
	info.Concurrent = limit("--max-instance-concurrent-reuse-count", countValue)
	info.IdleTimeout = limit("--idle-instance-timeout", timeValue)
	info.RequestTimeout = limit("--request-timeout", timeValue)
	return info
}

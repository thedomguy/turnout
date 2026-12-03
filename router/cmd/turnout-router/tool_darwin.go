//go:build darwin && cgo

package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	"turnout/router/internal/dispatch"
)

// runTool handles the commands the settings window runs this binary with, before AppKit starts:
//
//	Turnout --check-config < router.yaml   → {"error": "..."} or {}
//	Turnout --describe <url>               → dispatch.Decision, or {"error": "..."}
//
// It reports whether args named one.
func runTool(args []string) bool {
	if len(args) == 0 {
		return false
	}
	var out any
	switch args[0] {
	case "--check-config":
		data, err := io.ReadAll(os.Stdin)
		if err == nil {
			err = dispatch.CheckConfig(data)
		}
		out = errorJSON(err)
	case "--describe":
		if len(args) < 2 {
			out = errorJSON(fmt.Errorf("--describe needs a URL"))
			break
		}
		d, err := dispatch.Describe(args[1])
		if err != nil {
			out = errorJSON(err)
		} else {
			out = d
		}
	default:
		return false
	}
	_ = json.NewEncoder(os.Stdout).Encode(out)
	return true
}

func errorJSON(err error) map[string]string {
	if err == nil {
		return map[string]string{}
	}
	return map[string]string{"error": err.Error()}
}

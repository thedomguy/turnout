package dispatch

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPolicyReloadsWhenConfigChanges(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	cfgPath := filepath.Join(home, ".config", "turnout", "router.yaml")
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(body string, mod time.Time) {
		t.Helper()
		if err := os.WriteFile(cfgPath, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(cfgPath, mod, mod); err != nil {
			t.Fatal(err)
		}
	}
	explain := func() string {
		t.Helper()
		out, err := Explain("https://example.com/", false)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	now := time.Now()
	write("defaultBrowser: Safari\n", now.Add(-time.Minute))
	if out := explain(); !strings.Contains(out, "browser: Safari") {
		t.Fatalf("first load: %s", out)
	}
	cached := policy.engine
	if explain(); policy.engine != cached {
		t.Fatal("unchanged router.yaml was parsed again")
	}

	write("defaultBrowser: Firefox\n", now)
	if out := explain(); !strings.Contains(out, "browser: Firefox") {
		t.Fatalf("edited router.yaml not picked up: %s", out)
	}
}

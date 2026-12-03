package config

import "testing"

func TestDenylistMatchesWholeName(t *testing.T) {
	c := &RouterConfig{Denylist: []string{"arc", " Figma "}}
	for name, want := range map[string]bool{
		"Arc":    true,
		"ARC":    true,
		"Figma":  true,
		"Search": false,
		"Arc 2":  false,
		"":       false,
	} {
		if got := c.Denylisted(name); got != want {
			t.Errorf("Denylisted(%q) = %v, want %v", name, got, want)
		}
	}
}

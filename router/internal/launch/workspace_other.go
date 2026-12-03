//go:build !darwin || !cgo

package launch

func openInProcess(string, []string, string, bool) bool { return false }

//go:build !darwin

package launch

func notifyRunningPicker(string) bool { return false }

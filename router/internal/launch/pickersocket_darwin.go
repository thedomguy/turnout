//go:build darwin

package launch

import (
	"net"
	"path/filepath"
	"time"
)

// PickerSocketPath is the Unix socket a running picker listens on for turnout://pick URLs.
func PickerSocketPath() string {
	dir, ok := turnoutConfigDir()
	if !ok {
		return ""
	}
	return filepath.Join(dir, "picker.sock")
}

// notifyRunningPicker hands pick to a picker that is already running, in well under a
// millisecond. Exec'ing the picker binary instead starts a whole Electron process (~0.2-0.5 s,
// ~110 MB) only for it to lose the single-instance lock and forward the URL.
func notifyRunningPicker(pick string) bool {
	sock := PickerSocketPath()
	if sock == "" {
		return false
	}
	conn, err := net.DialTimeout("unix", sock, 250*time.Millisecond)
	if err != nil {
		return false // not running (or a stale socket): start it instead
	}
	defer conn.Close()
	_ = conn.SetWriteDeadline(time.Now().Add(250 * time.Millisecond))
	_, err = conn.Write([]byte(pick + "\n"))
	return err == nil
}

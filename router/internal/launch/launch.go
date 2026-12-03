package launch

import (
	"fmt"
	"os/exec"
)

// OpenArgs builds the `open` arguments for url in the named macOS application (-a name).
// A non-empty profile is resolved to browser-specific flags; -n makes macOS start a new
// process so the flags reach it, and the browser forwards the URL to an already-running
// instance of that profile.
func OpenArgs(appName, profile, targetURL string, background bool) ([]string, error) {
	profileArgs, err := resolveProfile(appName, profile)
	if err != nil {
		return nil, err
	}
	return openArgs(appName, profileArgs, targetURL, background), nil
}

func resolveProfile(appName, profile string) ([]string, error) {
	if appName == "" {
		return nil, fmt.Errorf("launch: empty app name")
	}
	if profile == "" {
		return nil, nil
	}
	return ProfileArgs(appName, profile)
}

func openArgs(appName string, profileArgs []string, targetURL string, background bool) []string {
	args := []string{"-a", appName}
	if background {
		args = append(args, "-g")
	}
	if len(profileArgs) == 0 {
		return append(args, targetURL)
	}
	args = append(args, "-n", "--args")
	args = append(args, profileArgs...)
	return append(args, targetURL)
}

// OpenApp opens url in the named macOS application, in the given profile when set. It asks
// LaunchServices directly (no `open` process) and falls back to `open` when that fails.
func OpenApp(appName, profile, targetURL string, background bool) error {
	profileArgs, err := resolveProfile(appName, profile)
	if err != nil {
		return err
	}
	if openInProcess(appName, profileArgs, targetURL, background) {
		return nil
	}
	return exec.Command("open", openArgs(appName, profileArgs, targetURL, background)...).Run()
}

// OpenPicker shows the picker: a running picker gets the URL over its socket; otherwise start
// the dev checkout when picker-dev-path exists, else the picker bundled inside this app, else
// (legacy standalone install) turnout://pick via open -b so no other app registered for
// turnout:// (e.g. a bare dev Electron) can intercept it.
func OpenPicker(targetURL, pickerBundleID string) error {
	if targetURL == "" {
		return fmt.Errorf("launch: empty target URL")
	}
	pick := "turnout://pick?u=" + encodePickParam(targetURL)
	if notifyRunningPicker(pick) {
		return nil
	}
	if trySpawnPickerDev(pick) {
		return nil
	}
	if trySpawnPickerEmbedded(pick) {
		return nil
	}
	if pickerBundleID == "" {
		return exec.Command("open", pick).Run()
	}
	return exec.Command("open", "-b", pickerBundleID, pick).Run()
}

// OpenSettings shows the settings window, which lives in the picker app: over the socket when
// the picker is running, else by starting it with turnout://settings in argv.
func OpenSettings() error {
	const settings = "turnout://settings"
	if notifyRunningPicker(settings) || trySpawnPickerDev(settings) || trySpawnPickerEmbedded(settings) {
		return nil
	}
	return fmt.Errorf("launch: no picker to show settings")
}

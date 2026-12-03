package dispatch

import (
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"turnout/router/internal/config"
	"turnout/router/internal/frecency"
	"turnout/router/internal/launch"
	"turnout/router/internal/route"
)

type resolved struct {
	cfg      *config.RouterConfig
	data     *frecency.Data
	freqPath string
	res      *route.Result
}

// fileStamp identifies one version of a file, so an unchanged file is not re-parsed.
type fileStamp struct {
	path  string
	mod   time.Time
	size  int64
	found bool
}

func stampOf(path string) fileStamp {
	st, err := os.Stat(path)
	if err != nil {
		return fileStamp{path: path}
	}
	return fileStamp{path: path, mod: st.ModTime(), size: st.Size(), found: true}
}

// policy caches router.yaml (with its compiled handlers) and frecency.json across links in the
// long-running router; each link costs two stats unless a file changed.
var policy struct {
	sync.Mutex
	cfgStamp, freqStamp fileStamp
	cfg                 *config.RouterConfig
	engine              *route.Engine
	data                *frecency.Data
}

func loadPolicy() (*config.RouterConfig, *route.Engine, *frecency.Data, string, error) {
	cfgPath := config.DefaultRouterPath()
	freqPath := config.DefaultFrecencyPath()

	if st := stampOf(cfgPath); policy.engine == nil || st != policy.cfgStamp {
		cfg, err := config.Load(cfgPath)
		if err != nil {
			slog.Error("config load", "path", cfgPath, "err", err)
			return nil, nil, nil, "", err
		}
		engine, err := route.NewEngine(cfg)
		if err != nil {
			slog.Error("route engine", "err", err)
			return nil, nil, nil, "", err
		}
		policy.cfg, policy.engine, policy.cfgStamp = cfg, engine, st
	}

	if st := stampOf(freqPath); policy.data == nil || st != policy.freqStamp {
		data, err := frecency.Load(freqPath)
		if err != nil {
			slog.Error("frecency load", "path", freqPath, "err", err)
			return nil, nil, nil, "", err
		}
		policy.data, policy.freqStamp = data, st
	}
	return policy.cfg, policy.engine, policy.data, freqPath, nil
}

// resolve loads config + frecency and decides where absURL goes.
// forcePicker (Option held while clicking) bypasses policy and always shows the picker.
// The caller holds policy's lock.
func resolve(absURL string, forcePicker bool) (*resolved, error) {
	cfg, engine, data, freqPath, err := loadPolicy()
	if err != nil {
		return nil, err
	}

	var res *route.Result
	if forcePicker {
		res = &route.Result{Decision: route.DelegatePicker, TargetURL: absURL, Reason: "Option-click"}
	} else if res, err = engine.Resolve(absURL, data); err != nil {
		return nil, err
	}
	return &resolved{cfg: cfg, data: data, freqPath: freqPath, res: res}, nil
}

// HandleURL resolves routing, launches browser or picker, updates frecency when needed.
func HandleURL(absURL string, forcePicker bool) error {
	policy.Lock()
	defer policy.Unlock()
	r, err := resolve(absURL, forcePicker)
	if err != nil {
		return err
	}
	res := r.res

	slog.Info("route resolved", "decision", res.Decision.String(), "browser", res.Browser, "profile", res.Profile, "target_url", res.TargetURL)

	switch res.Decision {
	case route.Launch:
		err := launch.OpenApp(res.Browser, res.Profile, res.TargetURL, false)
		if err != nil && res.Profile != "" {
			// A renamed/missing profile shouldn't swallow the link: open it in the browser anyway.
			slog.Error("open profile, falling back to browser default", "browser", res.Browser, "profile", res.Profile, "err", err)
			err = launch.OpenApp(res.Browser, "", res.TargetURL, false)
		}
		if err != nil {
			slog.Error("open app", "browser", res.Browser, "err", err)
			return err
		}
		if res.RecordFrecency && res.FrecencyDomain != "" {
			frecency.Bump(r.data, res.FrecencyDomain, res.Browser, 1)
			if err := frecency.SaveAtomic(r.freqPath, r.data); err != nil {
				slog.Error("frecency save", "err", err)
				policy.data = nil // memory now differs from disk; reload next time
			} else {
				policy.freqStamp = stampOf(r.freqPath)
			}
		}
	case route.DelegatePicker:
		if err := launch.OpenPicker(res.TargetURL, r.cfg.Picker.BundleID); err != nil {
			slog.Error("open picker", "err", err)
			return err
		}
	}
	return nil
}

// Explain describes what HandleURL would do for absURL without opening anything.
func Explain(absURL string, forcePicker bool) (string, error) {
	policy.Lock()
	defer policy.Unlock()
	r, err := resolve(absURL, forcePicker)
	if err != nil {
		return "", err
	}
	res := r.res
	if res.Decision == route.DelegatePicker {
		return fmt.Sprintf("decision: %s (picker %s)\nreason: %s", res.Decision, r.cfg.Picker.BundleID, res.Reason), nil
	}
	args, err := launch.OpenArgs(res.Browser, res.Profile, res.TargetURL, false)
	if err != nil {
		return "", err
	}
	quoted := make([]string, len(args))
	for i, a := range args {
		quoted[i] = fmt.Sprintf("%q", a)
	}
	return fmt.Sprintf("decision: %s\nbrowser: %s\nprofile: %s\nreason: %s\nopen %s",
		res.Decision, res.Browser, res.Profile, res.Reason, strings.Join(quoted, " ")), nil
}

// Decision is what Describe reports to the settings window's URL tester.
type Decision struct {
	Picker  bool   `json:"picker"`
	Browser string `json:"browser,omitempty"`
	Profile string `json:"profile,omitempty"`
	URL     string `json:"url"`
	Reason  string `json:"reason"`
}

// Describe is Explain in a form the settings window can show.
func Describe(absURL string) (*Decision, error) {
	policy.Lock()
	defer policy.Unlock()
	r, err := resolve(absURL, false)
	if err != nil {
		return nil, err
	}
	res := r.res
	return &Decision{
		Picker:  res.Decision == route.DelegatePicker,
		Browser: res.Browser,
		Profile: res.Profile,
		URL:     res.TargetURL,
		Reason:  res.Reason,
	}, nil
}

// CheckConfig parses router.yaml contents and compiles their handlers, the way a link would,
// so the settings window never saves a file the router would reject.
func CheckConfig(data []byte) error {
	cfg, err := config.Parse(data)
	if err != nil {
		return err
	}
	_, err = route.NewEngine(cfg)
	return err
}

//go:build darwin && cgo

package main

/*
#include <stdlib.h>
*/
import "C"

import (
	"log/slog"
	"os"
	"sync/atomic"
	"time"

	"turnout/router/internal/config"
	"turnout/router/internal/dispatch"
	"turnout/router/internal/launch"
)

type urlEvent struct {
	url         string
	forcePicker bool
}

// urlEvents feeds one worker, so links open in the order they were clicked while the main
// thread goes straight back to receiving Apple events.
var urlEvents = make(chan urlEvent, 64)

func init() {
	go func() {
		for ev := range urlEvents {
			start := time.Now()
			if err := dispatch.HandleURL(ev.url, ev.forcePicker); err != nil {
				slog.Error("dispatch", "url", ev.url, "err", err)
			}
			slog.Info("url handled", "ms", float64(time.Since(start).Microseconds())/1000)
		}
	}()
}

//export TurnoutHandleURL
func TurnoutHandleURL(url *C.char, forcePicker C.int) {
	if url == nil {
		return
	}
	u := C.GoString(url)
	force := forcePicker != 0
	slog.Info("url event", "url", u, "force_picker", force)
	urlEvents <- urlEvent{url: u, forcePicker: force}
}

//export TurnoutPrewarm
func TurnoutPrewarm() {
	launch.PrewarmPicker()
}

//export TurnoutOpenSettings
func TurnoutOpenSettings() {
	go func() {
		if err := launch.OpenSettings(); err != nil {
			slog.Error("open settings", "err", err)
		}
	}()
}

// menuBarIcon mirrors router.yaml's menuBarIcon, kept fresh by a goroutine so the main thread
// only reads a bool (dispatch's policy lock can be held for seconds while a browser launches).
var menuBarIcon atomic.Bool

func init() {
	menuBarIcon.Store(true)
	go func() {
		path := config.DefaultRouterPath()
		var mod time.Time
		var size int64 = -1
		for {
			if st, err := os.Stat(path); err != nil {
				menuBarIcon.Store(true)
				size = -1
			} else if !st.ModTime().Equal(mod) || st.Size() != size {
				mod, size = st.ModTime(), st.Size()
				if cfg, err := config.Load(path); err == nil {
					menuBarIcon.Store(cfg.ShowsMenuBarIcon())
				}
			}
			time.Sleep(2 * time.Second)
		}
	}()
}

//export TurnoutMenuBarIconVisible
func TurnoutMenuBarIconVisible() C.int {
	if menuBarIcon.Load() {
		return 1
	}
	return 0
}

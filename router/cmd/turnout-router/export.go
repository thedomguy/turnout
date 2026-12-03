//go:build darwin && cgo

package main

/*
#include <stdlib.h>
*/
import "C"

import (
	"log/slog"
	"time"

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

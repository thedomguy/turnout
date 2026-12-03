//go:build darwin && cgo

package launch

/*
#cgo CFLAGS: -x objective-c -fobjc-arc -mmacosx-version-min=12.0
#cgo LDFLAGS: -framework AppKit

#import <AppKit/AppKit.h>
#include <stdlib.h>

// Path of the application LaunchServices picks for name (what `open -a name` uses), or NULL.
static char *turnout_app_path(const char *name) {
	@autoreleasepool {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
		NSString *p = [[NSWorkspace sharedWorkspace] fullPathForApplication:[NSString stringWithUTF8String:name]];
#pragma clang diagnostic pop
		return p ? strdup(p.fileSystemRepresentation) : NULL;
	}
}

// Opens url in the app at appPath, the way `open -a` does: as an open-URL event, or with
// nargs > 0 in a new instance whose argv carries args (which end with the URL), like
// `open -n --args`. Returns 0 on success.
static int turnout_open(const char *appPath, const char *url, char **args, int nargs, int activate) {
	@autoreleasepool {
		NSString *path = [NSString stringWithUTF8String:appPath];
		NSURL *app = [NSURL fileURLWithPath:path isDirectory:YES];
		NSWorkspaceOpenConfiguration *cfg = [NSWorkspaceOpenConfiguration configuration];
		cfg.activates = activate != 0;

		dispatch_semaphore_t done = dispatch_semaphore_create(0);
		__block int status = 0;
		void (^finished)(NSRunningApplication *, NSError *) = ^(NSRunningApplication *ran, NSError *err) {
			(void)ran;
			if (err) {
				NSLog(@"Turnout: open %@: %@", path, err);
				status = 1;
			}
			dispatch_semaphore_signal(done);
		};

		if (nargs > 0) {
			NSMutableArray<NSString *> *argv = [NSMutableArray arrayWithCapacity:nargs];
			for (int i = 0; i < nargs; i++) {
				[argv addObject:[NSString stringWithUTF8String:args[i]]];
			}
			cfg.arguments = argv;
			cfg.createsNewApplicationInstance = YES;
			[[NSWorkspace sharedWorkspace] openApplicationAtURL:app configuration:cfg completionHandler:finished];
		} else {
			NSURL *target = [NSURL URLWithString:[NSString stringWithUTF8String:url]];
			if (!target) {
				return 1;
			}
			[[NSWorkspace sharedWorkspace] openURLs:@[ target ] withApplicationAtURL:app configuration:cfg completionHandler:finished];
		}

		// The handler runs once the app has the URL, which for a cold browser launch can take a
		// few seconds. Waiting keeps links in order; past the deadline assume it is on its way.
		if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) != 0) {
			return 0;
		}
		return status;
	}
}
*/
import "C"

import (
	"log/slog"
	"os"
	"sync"
	"unsafe"
)

var (
	appPathsMu sync.Mutex
	appPaths   = map[string]string{}
)

// appPath resolves an app name once per process; later lookups only stat the cached bundle.
func appPath(name string) string {
	appPathsMu.Lock()
	defer appPathsMu.Unlock()
	if p, ok := appPaths[name]; ok {
		if _, err := os.Stat(p); err == nil {
			return p
		}
		delete(appPaths, name)
	}
	cname := C.CString(name)
	defer C.free(unsafe.Pointer(cname))
	cpath := C.turnout_app_path(cname)
	if cpath == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(cpath))
	p := C.GoString(cpath)
	appPaths[name] = p
	return p
}

// openInProcess asks NSWorkspace to open targetURL, skipping the ~40 ms fork/exec of /usr/bin/open.
// It returns false when the app can't be found or the open fails, so the caller can fall back
// to `open`, which reports the error.
func openInProcess(appName string, profileArgs []string, targetURL string, background bool) bool {
	p := appPath(appName)
	if p == "" {
		return false
	}
	cpath := C.CString(p)
	defer C.free(unsafe.Pointer(cpath))
	curl := C.CString(targetURL)
	defer C.free(unsafe.Pointer(curl))

	var argv **C.char
	nargs := 0
	if len(profileArgs) > 0 {
		args := append(append([]string{}, profileArgs...), targetURL)
		nargs = len(args)
		argv = (**C.char)(C.malloc(C.size_t(nargs) * C.size_t(unsafe.Sizeof(uintptr(0)))))
		defer C.free(unsafe.Pointer(argv))
		cargs := unsafe.Slice(argv, nargs)
		for i, a := range args {
			cargs[i] = C.CString(a)
			defer C.free(unsafe.Pointer(cargs[i]))
		}
	}

	activate := C.int(1)
	if background {
		activate = 0
	}
	if C.turnout_open(cpath, curl, argv, C.int(nargs), activate) != 0 {
		slog.Error("workspace open failed, retrying with open", "app", appName, "path", p)
		return false
	}
	return true
}

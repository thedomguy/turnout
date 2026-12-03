#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#import <ServiceManagement/ServiceManagement.h>

extern void TurnoutHandleURL(char *url, int forcePicker);
extern void TurnoutPrewarm(void);
extern void TurnoutOpenSettings(void);
extern int TurnoutMenuBarIconVisible(void);

@interface TurnoutDelegate : NSObject <NSApplicationDelegate>
@property(strong) NSStatusItem *statusItem;
@end

@implementation TurnoutDelegate

- (void)applicationWillFinishLaunching:(NSNotification *)notification {
    (void)notification;
    [[NSAppleEventManager sharedAppleEventManager]
        setEventHandler:self
            andSelector:@selector(handleGetURLEvent:withReplyEvent:)
          forEventClass:kInternetEventClass
             andEventID:kAEGetURL];
}

- (void)handleGetURLEvent:(NSAppleEventDescriptor *)event
         withReplyEvent:(NSAppleEventDescriptor *)replyEvent {
    (void)replyEvent;
    NSString *urlString = [[event paramDescriptorForKeyword:keyDirectObject] stringValue];
    if (!urlString || urlString.length == 0) {
        return;
    }
    [self routeURLString:urlString];
}

// Local .html/.xhtml files opened from Finder arrive here as file:// URLs; http(s) links take the
// Apple event handler above.
- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    (void)application;
    for (NSURL *url in urls) {
        [self routeURLString:url.absoluteString];
    }
}

- (void)routeURLString:(NSString *)urlString {
    // Holding Option while clicking a link skips handlers/frecency/default and shows the picker.
    BOOL forcePicker = ([NSEvent modifierFlags] & NSEventModifierFlagOption) != 0;

    const char *utf8 = [urlString UTF8String];
    char *copy = strdup(utf8);
    if (!copy) {
        return;
    }
    TurnoutHandleURL(copy, forcePicker ? 1 : 0);
    free(copy);
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    [self registerLoginItemOnce];
    TurnoutPrewarm();
    [self syncStatusItem];
    // router.yaml's menuBarIcon can change while Turnout runs (from Settings or an editor).
    [NSTimer scheduledTimerWithTimeInterval:2.0
                                     target:self
                                   selector:@selector(syncStatusItem)
                                   userInfo:nil
                                    repeats:YES];
}

// Opening Turnout.app while it runs (Spotlight, Finder) shows Settings: the way in when the
// menu bar icon is hidden.
- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    (void)sender;
    (void)flag;
    TurnoutOpenSettings();
    return NO;
}

- (void)syncStatusItem {
    BOOL want = TurnoutMenuBarIconVisible() != 0;
    if (want && !self.statusItem) {
        self.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
        NSImage *icon = [NSImage imageWithSystemSymbolName:@"arrow.triangle.branch"
                                  accessibilityDescription:@"Turnout"];
        [icon setTemplate:YES];
        self.statusItem.button.image = icon;
        self.statusItem.button.toolTip = @"Turnout";

        NSMenu *menu = [[NSMenu alloc] init];
        NSMenuItem *settings = [menu addItemWithTitle:@"Settings\u2026"
                                               action:@selector(openSettings:)
                                        keyEquivalent:@","];
        settings.target = self;
        NSMenuItem *config = [menu addItemWithTitle:@"Open router.yaml"
                                             action:@selector(openConfigFile:)
                                      keyEquivalent:@""];
        config.target = self;
        [menu addItem:[NSMenuItem separatorItem]];
        [menu addItemWithTitle:@"Quit Turnout" action:@selector(terminate:) keyEquivalent:@"q"];
        self.statusItem.menu = menu;
    } else if (!want && self.statusItem) {
        [[NSStatusBar systemStatusBar] removeStatusItem:self.statusItem];
        self.statusItem = nil;
    }
}

- (void)openSettings:(id)sender {
    (void)sender;
    TurnoutOpenSettings();
}

// Opens router.yaml in the default text editor (`open -t`), not whatever claims .yaml.
- (void)openConfigFile:(id)sender {
    (void)sender;
    NSString *path = [NSHomeDirectory() stringByAppendingPathComponent:@".config/turnout/router.yaml"];
    NSTask *task = [[NSTask alloc] init];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/open"];
    task.arguments = @[ @"-t", path ];
    NSError *err = nil;
    if (![task launchAndReturnError:&err]) {
        NSLog(@"Turnout: open router.yaml: %@", err);
    }
}

// Start at login so neither the router nor the picker pays a cold start on the first link.
// Registered once per install (from /Applications only, never dev builds); if the user later
// turns it off in Login Items, that choice sticks.
- (void)registerLoginItemOnce {
    if (![[[NSBundle mainBundle] bundlePath] hasPrefix:@"/Applications/"]) {
        return;
    }
    NSString *key = @"TurnoutLoginItemRegistered";
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    if ([defaults boolForKey:key]) {
        return;
    }
    if (@available(macOS 13.0, *)) {
        NSError *err = nil;
        if ([[SMAppService mainAppService] registerAndReturnError:&err]) {
            [defaults setBool:YES forKey:key];
        } else {
            NSLog(@"Turnout: login item registration failed: %@", err);
        }
    }
}

@end

void turnout_run_app(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        TurnoutDelegate *delegate = [[TurnoutDelegate alloc] init];
        [NSApp setDelegate:delegate];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp run];
    }
}

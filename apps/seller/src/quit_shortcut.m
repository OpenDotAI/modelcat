#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

static const NSTimeInterval confirmationInterval = 2.0;
static NSTimeInterval confirmationDeadline;
static NSTimer *dismissTimer;
static NSVisualEffectView *hint;
static BOOL quitting = NO;

static void hideHint(void) {
    confirmationDeadline = 0;
    [dismissTimer invalidate];
    dismissTimer = nil;
    [hint removeFromSuperview];
    hint = nil;
}

static void showHint(NSWindow *window) {
    NSView *parent = window.contentView;
    if (!parent) return;
    NSString *message = @"再按一次 ⌘Q 退出";
    NSTextField *label = [NSTextField labelWithString:message];
    label.font = [NSFont systemFontOfSize:18 weight:NSFontWeightSemibold];
    label.alignment = NSTextAlignmentCenter;
    [label sizeToFit];
    NSSize size = NSMakeSize(label.frame.size.width + 48, label.frame.size.height + 28);
    hint = [[NSVisualEffectView alloc] initWithFrame:NSMakeRect(
        round(NSMidX(parent.bounds) - size.width / 2), round(NSMidY(parent.bounds) - size.height / 2),
        size.width, size.height)];
    hint.material = NSVisualEffectMaterialHUDWindow;
    hint.blendingMode = NSVisualEffectBlendingModeWithinWindow;
    hint.state = NSVisualEffectStateActive;
    hint.wantsLayer = YES;
    hint.layer.cornerRadius = 13;
    hint.layer.masksToBounds = YES;
    hint.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
    [label setFrameOrigin:NSMakePoint(24, 14)];
    [hint addSubview:label];
    [parent addSubview:hint positioned:NSWindowAbove relativeTo:nil];
    NSAccessibilityPostNotificationWithUserInfo(parent, NSAccessibilityAnnouncementRequestedNotification,
        @{NSAccessibilityAnnouncementKey:message, NSAccessibilityPriorityKey:@(NSAccessibilityPriorityHigh)});
}

static BOOL isQuitKeyEvent(NSEvent *event) {
    NSString *chars = event.charactersIgnoringModifiers.lowercaseString;
    if ([chars isEqualToString:@"q"]) {
        return YES;
    }
    if (chars.length == 0 || [chars characterAtIndex:0] > 0x7f) {
        return event.keyCode == 12; // kVK_ANSI_Q
    }
    return NO;
}

static BOOL isCloseKeyEvent(NSEvent *event) {
    NSString *chars = event.charactersIgnoringModifiers.lowercaseString;
    if ([chars isEqualToString:@"w"]) {
        return YES;
    }
    // Only fall back to physical ANSI W (keyCode 13) when charactersIgnoringModifiers is empty or
    // non-ASCII (e.g., Cyrillic/Greek/IME), so layouts like Dvorak (Cmd+, on keyCode 13) are safe.
    if (chars.length == 0 || [chars characterAtIndex:0] > 0x7f) {
        return event.keyCode == 13; // kVK_ANSI_W
    }
    return NO;
}

void modelcat_install_desktop_shortcuts(void (*quit)(void), void (*close_window)(void)) {
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidResignActiveNotification
        object:NSApp queue:nil usingBlock:^(NSNotification * __unused notification) {
            hideHint();
        }];
    NSEventModifierFlags relevant = NSEventModifierFlagCommand | NSEventModifierFlagControl |
        NSEventModifierFlagOption | NSEventModifierFlagShift;
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
        handler:^NSEvent *(NSEvent *event) {
            NSEventModifierFlags flags = event.modifierFlags & relevant;
            if (flags == NSEventModifierFlagCommand && isCloseKeyEvent(event)) {
                if (confirmationDeadline) hideHint();
                if (!close_window) {
                    return event;
                }
                // Let native modal dialogs (NSOpenPanel / NSSavePanel) and floating NSPanels
                // (About panel, sheets, etc.) handle Cmd+W through AppKit normally.
                NSWindow *keyWin = NSApp.keyWindow;
                if (NSApp.modalWindow != nil || !keyWin || [keyWin isKindOfClass:[NSPanel class]]) {
                    return event;
                }
                if (event.isARepeat || quitting) {
                    return nil;
                }
                // Discard any active IME marked text (e.g., WeType / Pinyin preedit) so the
                // candidate bar cannot strand on screen when closing a terminal tab.
                NSTextInputContext *ctx = [NSTextInputContext currentInputContext];
                if (ctx) {
                    [ctx discardMarkedText];
                }
                close_window();
                return nil;
            }

            if (flags != NSEventModifierFlagCommand || !isQuitKeyEvent(event)) {
                if (confirmationDeadline) hideHint();
                return event;
            }
            if (event.isARepeat || quitting) return nil;

            BOOL confirmed = confirmationDeadline && event.timestamp <= confirmationDeadline;
            hideHint();
            if (confirmed) {
                quitting = YES;
                quit();
            } else {
                confirmationDeadline = event.timestamp + confirmationInterval;
                showHint(NSApp.keyWindow);
                dismissTimer = [NSTimer scheduledTimerWithTimeInterval:confirmationInterval repeats:NO
                    block:^(NSTimer * __unused timer) { hideHint(); }];
            }
            return nil;
        }];
}


int modelcat_launch_application(const char *app_path, const char *const *argv, size_t argc) {
    if (!app_path) return -1;
    if (argc > 0 && !argv) return -1;
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:app_path];
        if (!path) return -1;
        if (![[NSFileManager defaultManager] fileExistsAtPath:path]) {
            return -1;
        }
        NSURL *url = [NSURL fileURLWithPath:path];
        if (!url) return -1;

        NSMutableArray<NSString *> *args = [NSMutableArray arrayWithCapacity:argc];
        for (size_t i = 0; i < argc; i++) {
            if (!argv[i]) return -1;
            NSString *arg = [NSString stringWithUTF8String:argv[i]];
            if (!arg) return -1;
            [args addObject:arg];
        }

        NSWorkspaceOpenConfiguration *config = [NSWorkspaceOpenConfiguration configuration];
        config.createsNewApplicationInstance = YES;
        config.activates = YES;
        config.addsToRecentItems = NO;
        config.promptsUserIfNeeded = NO;
        config.arguments = args;

        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int launched_pid = -1;
        [[NSWorkspace sharedWorkspace] openApplicationAtURL:url
                                              configuration:config
                                          completionHandler:^(NSRunningApplication *app, NSError *error) {
            if (app && !error) {
                pid_t pid = app.processIdentifier;
                if (pid > 0) {
                    launched_pid = (int)pid;
                }
            }
            dispatch_semaphore_signal(done);
        }];

        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(15 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(done, deadline) != 0) {
            return -1;
        }
        return launched_pid;
    }
}

bool modelcat_is_authorization_running(int pid) {
    if (pid <= 0) return false;
    @autoreleasepool {
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        return app != nil && !app.terminated;
    }
}

bool modelcat_focus_authorization(int pid) {
    if (pid <= 0) return false;
    @autoreleasepool {
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        return [app activateWithOptions:NSApplicationActivateAllWindows];
    }
}

bool modelcat_quit_authorization(int pid) {
    if (pid <= 0) return false;
    @autoreleasepool {
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        return [app terminate];
    }
}

static NSTextInputContext *modelcat_find_view_input_context(NSView *view, int depth) {
    if (!view || depth > 8) {
        return nil;
    }
    if ([view conformsToProtocol:@protocol(NSTextInputClient)]) {
        NSTextInputContext *ctx = [view inputContext];
        if (ctx) {
            return ctx;
        }
    }
    for (NSView *sub in [view subviews]) {
        NSTextInputContext *ctx = modelcat_find_view_input_context(sub, depth + 1);
        if (ctx) {
            return ctx;
        }
    }
    return nil;
}

static NSTextInputContext *modelcat_find_input_context(NSWindow *win, NSResponder *fr) {
    NSTextInputContext *ctx = [NSTextInputContext currentInputContext];
    if (ctx) {
        return ctx;
    }
    if ([fr isKindOfClass:[NSView class]]) {
        ctx = [(NSView *)fr inputContext];
        if (ctx) {
            return ctx;
        }
        ctx = modelcat_find_view_input_context((NSView *)fr, 0);
        if (ctx) {
            return ctx;
        }
    }
    NSView *contentView = win ? [win contentView] : nil;
    if (contentView && contentView != fr) {
        ctx = [contentView inputContext];
        if (ctx) {
            return ctx;
        }
        ctx = modelcat_find_view_input_context(contentView, 0);
        if (ctx) {
            return ctx;
        }
    }
    return nil;
}

void modelcat_reset_ime_context(bool cycle_responder) {
    if (![NSThread isMainThread]) {
        return;
    }
    @autoreleasepool {
        NSWindow *win = NSApp.keyWindow ?: NSApp.mainWindow;
        NSResponder *fr = win ? win.firstResponder : nil;
        NSTextInputContext *ctx = modelcat_find_input_context(win, fr);
        if (ctx) {
            [ctx discardMarkedText];
            [ctx deactivate];
            if (!cycle_responder || !win || !fr) {
                [ctx activate];
            }
        }
        if (cycle_responder && win && fr) {
            __weak NSWindow *weakWin = win;
            __weak NSResponder *weakFr = fr;
            [win makeFirstResponder:nil];
            dispatch_async(dispatch_get_main_queue(), ^{
                @autoreleasepool {
                    NSWindow *strongWin = weakWin;
                    NSResponder *strongFr = weakFr;
                    if (!strongWin || !strongFr || !strongWin.isVisible) {
                        return;
                    }
                    if ([strongFr isKindOfClass:[NSView class]] && [(NSView *)strongFr window] != strongWin) {
                        return;
                    }
                    [strongWin makeFirstResponder:strongFr];
                    NSTextInputContext *reCtx = modelcat_find_input_context(strongWin, strongFr);
                    if (reCtx) {
                        [reCtx activate];
                    }
                }
            });
        }
    }
}

static id<NSObject> fullscreenExitObserver = nil;
static NSTimer *fullscreenExitTimer = nil;
static uint64_t fullscreenExitGen = 0;

static void clearFullscreenHideObserver(void) {
    if (fullscreenExitObserver) {
        [NSNotificationCenter.defaultCenter removeObserver:fullscreenExitObserver];
        fullscreenExitObserver = nil;
    }
    if (fullscreenExitTimer) {
        [fullscreenExitTimer invalidate];
        fullscreenExitTimer = nil;
    }
}

void modelcat_cancel_pending_fullscreen_hide(void) {
    if (![NSThread isMainThread]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            modelcat_cancel_pending_fullscreen_hide();
        });
        return;
    }
    fullscreenExitGen = 0;
    clearFullscreenHideObserver();
}

bool modelcat_exit_fullscreen_then_notify(
    void *ns_window_ptr,
    uint64_t gen,
    void (*on_complete)(uint64_t gen)
) {
    if (![NSThread isMainThread] || !ns_window_ptr || !on_complete || gen == 0) {
        return false;
    }
    @autoreleasepool {
        NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
        if ((win.styleMask & NSWindowStyleMaskFullScreen) == 0) {
            return false;
        }
        clearFullscreenHideObserver();
        fullscreenExitGen = gen;
        __weak NSWindow *weakWin = win;

        void (^finishDeferred)(BOOL requireExitedMask) = ^(BOOL requireExitedMask) {
            if (fullscreenExitGen != gen) {
                return;
            }
            NSWindow *strongWin = weakWin;
            if (requireExitedMask && strongWin && (strongWin.styleMask & NSWindowStyleMaskFullScreen) != 0) {
                // Fullscreen exit failed or was vetoed; never hide/Accessory while still in a fullscreen Space.
                fullscreenExitGen = 0;
                clearFullscreenHideObserver();
                on_complete(0);
                return;
            }
            clearFullscreenHideObserver();
            // Defer one main-queue runloop turn so AppKit's fullscreen exit notification stack unwinds
            // cleanly before orderOut: and setActivationPolicy:Accessory execute.
            dispatch_async(dispatch_get_main_queue(), ^{
                if (fullscreenExitGen != gen) {
                    return;
                }
                fullscreenExitGen = 0;
                on_complete(gen);
            });
        };

        fullscreenExitObserver = [NSNotificationCenter.defaultCenter
            addObserverForName:NSWindowDidExitFullScreenNotification
                        object:win
                         queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification * __unused notification) {
            finishDeferred(NO);
        }];

        fullscreenExitTimer = [NSTimer scheduledTimerWithTimeInterval:2.5
                                                              repeats:NO
                                                                block:^(NSTimer * __unused timer) {
            finishDeferred(YES);
        }];

        [win toggleFullScreen:nil];
        return true;
    }
}

bool modelcat_write_clipboard_utf8(const uint8_t *bytes, size_t len) {
    if (![NSThread isMainThread] || !bytes || len == 0) {
        return false;
    }
    @autoreleasepool {
        NSString *text = [[NSString alloc] initWithBytes:bytes
                                                  length:len
                                                encoding:NSUTF8StringEncoding];
        if (!text) {
            return false;
        }
        NSPasteboard *pasteboard = [NSPasteboard generalPasteboard];
        if (!pasteboard) {
            return false;
        }
        [pasteboard clearContents];
        return [pasteboard setString:text forType:NSPasteboardTypeString] ? true : false;
    }
}

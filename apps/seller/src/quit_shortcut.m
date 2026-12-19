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

void modelcat_install_quit_shortcut(void (*quit)(void)) {
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidResignActiveNotification
        object:NSApp queue:nil usingBlock:^(NSNotification * __unused notification) {
            hideHint();
        }];
    NSEventModifierFlags relevant = NSEventModifierFlagCommand | NSEventModifierFlagControl |
        NSEventModifierFlagOption | NSEventModifierFlagShift;
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
        handler:^NSEvent *(NSEvent *event) {
            if ((event.modifierFlags & relevant) != NSEventModifierFlagCommand ||
                ![event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"q"]) {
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

void modelcat_reset_ime_context(bool cycle_responder) {
    if (![NSThread isMainThread]) {
        return;
    }
    @autoreleasepool {
        NSWindow *win = NSApp.keyWindow ?: NSApp.mainWindow;
        NSResponder *fr = win ? win.firstResponder : nil;
        NSTextInputContext *ctx = [NSTextInputContext currentInputContext];
        if (!ctx && [fr isKindOfClass:[NSView class]]) {
            ctx = [(NSView *)fr inputContext];
        }
        if (ctx) {
            [ctx discardMarkedText];
            [ctx deactivate];
            [ctx activate];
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
                    NSTextInputContext *reCtx = [NSTextInputContext currentInputContext];
                    if (!reCtx && [strongFr isKindOfClass:[NSView class]]) {
                        reCtx = [(NSView *)strongFr inputContext];
                    }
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

        void (^finish)(void) = ^{
            if (fullscreenExitGen != gen) {
                return;
            }
            fullscreenExitGen = 0;
            clearFullscreenHideObserver();
            on_complete(gen);
        };

        fullscreenExitObserver = [NSNotificationCenter.defaultCenter
            addObserverForName:NSWindowDidExitFullScreenNotification
                        object:win
                         queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification * __unused notification) {
            finish();
        }];

        fullscreenExitTimer = [NSTimer scheduledTimerWithTimeInterval:1.5
                                                              repeats:NO
                                                                block:^(NSTimer * __unused timer) {
            finish();
        }];

        [win toggleFullScreen:nil];
        return true;
    }
}

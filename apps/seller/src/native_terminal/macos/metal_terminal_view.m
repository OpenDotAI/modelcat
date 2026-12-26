#import "metal_terminal_bridge.h"
#import "metal_renderer.h"
#import "paste_peek_view.h"
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <math.h>
#import <stdlib.h>
#import <string.h>

static const NSUInteger kFpsRingCapacity = 256;
static const CFTimeInterval kFpsWindowSeconds = 1.0;
static const NSTimeInterval kFpsRefreshInterval = 0.25;
static const CGFloat kSplitterPassThroughPt = 4.0;

@interface MCFpsHudView : NSVisualEffectView
@end

@implementation MCFpsHudView

- (NSView *)hitTest:(NSPoint __unused)point {
    return nil;
}

@end

@interface MCHudOverlayView : NSVisualEffectView
@property (nonatomic, weak) NSView *ibeamSubview;
@property (nonatomic, assign) BOOL suppressCursorRects;
@end

@implementation MCHudOverlayView

- (void)resetCursorRects {
    [super resetCursorRects];
    if (self.suppressCursorRects) return;
    NSRect b = self.bounds;
    if (NSIsEmptyRect(b)) return;
    NSView *field = self.ibeamSubview;
    if (field && !field.hidden && field.superview == self) {
        NSRect f = NSIntersectionRect(b, field.frame);
        if (!NSIsEmptyRect(f)) {
            if (f.origin.x > b.origin.x) {
                [self addCursorRect:NSMakeRect(b.origin.x, b.origin.y, f.origin.x - b.origin.x, b.size.height)
                             cursor:[NSCursor arrowCursor]];
            }
            CGFloat fMaxX = NSMaxX(f);
            CGFloat bMaxX = NSMaxX(b);
            if (bMaxX > fMaxX) {
                [self addCursorRect:NSMakeRect(fMaxX, b.origin.y, bMaxX - fMaxX, b.size.height)
                             cursor:[NSCursor arrowCursor]];
            }
            if (f.origin.y > b.origin.y) {
                [self addCursorRect:NSMakeRect(f.origin.x, b.origin.y, f.size.width, f.origin.y - b.origin.y)
                             cursor:[NSCursor arrowCursor]];
            }
            CGFloat fMaxY = NSMaxY(f);
            CGFloat bMaxY = NSMaxY(b);
            if (bMaxY > fMaxY) {
                [self addCursorRect:NSMakeRect(f.origin.x, fMaxY, f.size.width, bMaxY - fMaxY)
                             cursor:[NSCursor arrowCursor]];
            }
            [self addCursorRect:f cursor:[NSCursor IBeamCursor]];
            return;
        }
    }
    [self addCursorRect:b cursor:[NSCursor arrowCursor]];
}

@end

@interface MCShortcutBinding : NSObject
@property (nonatomic, copy) NSString *action;
@property (nonatomic, copy) NSString *key;
@property (nonatomic, assign) BOOL cmd;
@property (nonatomic, assign) BOOL ctrl;
@property (nonatomic, assign) BOOL alt;
@property (nonatomic, assign) BOOL shift;
@end

@implementation MCShortcutBinding
@end

static NSString *canonicalShortcutKeyFromEvent(NSEvent *event) {
    switch (event.keyCode) {
        // Letters (US ANSI physical keyCodes so Shift/Option/IME layouts stay consistent)
        case 0:  return @"a";
        case 11: return @"b";
        case 8:  return @"c";
        case 2:  return @"d";
        case 14: return @"e";
        case 3:  return @"f";
        case 5:  return @"g";
        case 4:  return @"h";
        case 34: return @"i";
        case 38: return @"j";
        case 40: return @"k";
        case 37: return @"l";
        case 46: return @"m";
        case 45: return @"n";
        case 31: return @"o";
        case 35: return @"p";
        case 12: return @"q";
        case 15: return @"r";
        case 1:  return @"s";
        case 17: return @"t";
        case 32: return @"u";
        case 9:  return @"v";
        case 13: return @"w";
        case 7:  return @"x";
        case 16: return @"y";
        case 6:  return @"z";
        // Digits & Numpad equivalents
        case 29: case 82: return @"0";
        case 18: return @"1";
        case 19: return @"2";
        case 20: return @"3";
        case 21: return @"4";
        case 23: return @"5";
        case 22: return @"6";
        case 26: return @"7";
        case 28: return @"8";
        case 25: return @"9";
        // Punctuation
        case 33: return @"[";
        case 30: return @"]";
        case 42: return @"\\";
        case 44: return @"/";
        case 43: return @",";
        case 47: return @".";
        case 41: return @";";
        case 39: return @"'";
        case 27: case 78: return @"-";
        case 24: case 69: return @"=";
        case 50: return @"`";
        // Named keys
        case 36: case 76: return @"Enter";
        case 49: return @"Space";
        case 48: return @"Tab";
        case 51: return @"Backspace";
        case 117: return @"Delete";
        case 53: return @"Escape";
        case 126: return @"ArrowUp";
        case 125: return @"ArrowDown";
        case 123: return @"ArrowLeft";
        case 124: return @"ArrowRight";
        case 115: return @"Home";
        case 119: return @"End";
        case 116: return @"PageUp";
        case 121: return @"PageDown";
        case 122: return @"F1";
        case 120: return @"F2";
        case 99:  return @"F3";
        case 118: return @"F4";
        case 96:  return @"F5";
        case 97:  return @"F6";
        case 98:  return @"F7";
        case 100: return @"F8";
        case 101: return @"F9";
        case 109: return @"F10";
        case 103: return @"F11";
        case 111: return @"F12";
        default: break;
    }

    NSString *chars = event.charactersIgnoringModifiers;
    if (chars.length == 0) return nil;
    unichar ch = [chars characterAtIndex:0];
    switch (ch) {
        case '{': return @"[";
        case '}': return @"]";
        case '|': return @"\\";
        case '?': return @"/";
        case '<': return @",";
        case '>': return @".";
        case ':': return @";";
        case '"': return @"'";
        case '_': return @"-";
        case '+': return @"=";
        case '~': return @"`";
        case ' ': return @"Space";
        case '\r': case '\n': return @"Enter";
        case '\t': return @"Tab";
        default: break;
    }
    if (ch >= 'A' && ch <= 'Z') {
        unichar lower = (unichar)(ch - 'A' + 'a');
        return [NSString stringWithCharacters:&lower length:1];
    }
    if (ch < 128 && ch > 32) {
        return [NSString stringWithCharacters:&ch length:1];
    }
    return nil;
}

static uint8_t modifiersFromEventFlags(NSEventModifierFlags flags) {
    uint8_t mods = 0;
    if (flags & NSEventModifierFlagShift)   mods |= MC_MOD_SHIFT;
    if (flags & NSEventModifierFlagOption)  mods |= MC_MOD_ALT;
    if (flags & NSEventModifierFlagControl) mods |= MC_MOD_CTRL;
    if (flags & NSEventModifierFlagCommand) mods |= MC_MOD_SUPER;
    return mods;
}

static uint16_t specialKeyFromKeyCode(unsigned short keyCode) {
    switch (keyCode) {
        case 36:  return MC_KEY_ENTER;     // Return
        case 76:  return MC_KEY_ENTER;     // Keypad Enter
        case 48:  return MC_KEY_TAB;       // Tab
        case 51:  return MC_KEY_BACKSPACE; // Delete (Backspace)
        case 53:  return MC_KEY_ESCAPE;    // Escape
        case 126: return MC_KEY_UP;
        case 125: return MC_KEY_DOWN;
        case 123: return MC_KEY_LEFT;
        case 124: return MC_KEY_RIGHT;
        case 115: return MC_KEY_HOME;
        case 119: return MC_KEY_END;
        case 116: return MC_KEY_PAGE_UP;
        case 121: return MC_KEY_PAGE_DOWN;
        case 114: return MC_KEY_INSERT;    // Help/Insert
        case 117: return MC_KEY_DELETE;    // Forward Delete
        case 122: return MC_KEY_F1;
        case 120: return MC_KEY_F2;
        case 99:  return MC_KEY_F3;
        case 118: return MC_KEY_F4;
        case 96:  return MC_KEY_F5;
        case 97:  return MC_KEY_F6;
        case 98:  return MC_KEY_F7;
        case 100: return MC_KEY_F8;
        case 101: return MC_KEY_F9;
        case 109: return MC_KEY_F10;
        case 103: return MC_KEY_F11;
        case 111: return MC_KEY_F12;
        default:  return MC_KEY_NONE;
    }
}

@interface ModelCatMetalTerminalView : NSView <NSTextInputClient, NSTextFieldDelegate> {
    MCMetalRenderer *_renderer;
    ModelCatTerminalCallbacks _callbacks;
    void *_ctx;
    BOOL _destroyed;

    // Owned copy of latest render frame for safe redraw on resize / preedit / scale change.
    ModelCatTerminalFrame _frame;
    ModelCatTerminalCell *_cellsBuf;
    size_t _cellsCap;
    uint8_t *_extraBuf;
    size_t _extraCap;
    BOOL _hasFrame;

    // IME composition state
    NSMutableString *_markedText;
    NSRange _markedSelectedRange;
    BOOL _handledByInputClient;

    // Grid & theme state
    uint32_t _lastCols;
    uint32_t _lastRows;
    BOOL _isDark;
    uint32_t _bgRGBA;
    BOOL _suppressLayoutRender;
    BOOL _liveResizing;

    // Mouse / drag / scroll state
    NSTrackingArea *_trackingArea;
    CGFloat _scrollPixelAccum;
    BOOL _isDraggingSelection;
    NSPoint _lastDragPoint;
    NSTimer *_autoScrollTimer;
    BOOL _hoveringLink;
    BOOL _consumedLinkClick;

    // Native HUD overlays
    MCHudOverlayView *_scrollPill;
    NSButton *_scrollPillButton;
    NSView *_scrollPillDot;
    BOOL _scrollPillHasNewOutput;

    MCHudOverlayView *_searchBar;
    NSTextField *_searchField;
    NSTextField *_searchCountLabel;
    NSButton *_searchPrevBtn;
    NSButton *_searchNextBtn;
    NSButton *_searchCloseBtn;
    BOOL _searchVisible;

    ModelCatPastePeekView *_pastePeek;

    // Debug FPS HUD overlay
    MCFpsHudView *_fpsHud;
    NSTextField *_fpsHudLabel;
    BOOL _showFpsHud;
    NSTimer *_fpsHudTimer;
    double _fpsTimestamps[256];
    NSUInteger _fpsWriteIndex;
    NSUInteger _fpsCount;
    double _lastRenderMs;

    // User-synced custom keyboard shortcuts table
    NSArray<MCShortcutBinding *> *_customShortcuts;
    BOOL _hasCustomShortcuts;

    // Local CAShapeLayer cutouts for floating WKWebView menus/popovers & modal cards
    NSArray<NSValue *> *_cutoutRects;
    NSArray<NSNumber *> *_cutoutRadii;
    CAShapeLayer *_cutoutMaskLayer;

    // Native CoreAnimation modal backdrop scrim (keeps live Metal terminal smoothly dimmed behind modals)
    BOOL _overlayDimmed;
    CALayer *_backdropDimLayer;
}

- (instancetype)initWithFrame:(NSRect)frameRect
                   fontSizePt:(CGFloat)fontSizePt
                 backingScale:(CGFloat)backingScale
                       isDark:(BOOL)isDark
                    callbacks:(const ModelCatTerminalCallbacks *)callbacks
                          ctx:(void *)ctx;

- (BOOL)applyFrame:(const ModelCatTerminalFrame *)frame;
- (void)updateFontSize:(CGFloat)fontSizePt;
- (void)updateThemeDark:(BOOL)isDark bgRGBA:(uint32_t)bgRGBA;
- (void)setSearchBarOpen:(BOOL)open;
- (void)showPastePeekWithId:(uint64_t)peekId
                  imageData:(NSData *)imageData
                      title:(NSString *)title
                       meta:(NSString *)meta
                     isDark:(BOOL)isDark;
- (void)dismissPastePeekNotify:(BOOL)notify;
- (void)setShowFpsHud:(BOOL)show;
- (void)updateCustomShortcuts:(const ModelCatShortcutBinding *)bindings count:(size_t)count;
- (void)setCutoutRects:(const ModelCatCutoutRect *)rects count:(size_t)count;
- (void)syncCutoutMaskLayer;
- (void)setOverlayDimmed:(BOOL)dimmed;
- (void)syncBackdropDimLayer;
- (void)syncFpsHudVisibility;
- (void)syncLayerBackgroundColor;
- (void)setLiveResizing:(BOOL)liveResizing;
- (void)setFrameSuppressingRender:(NSRect)frame;
- (void)getGridCols:(uint32_t *)outCols rows:(uint32_t *)outRows;
- (void)performSmartPaste;
- (void)detachAndDestroy;

@end

@implementation ModelCatMetalTerminalView

- (instancetype)initWithFrame:(NSRect)frameRect
                   fontSizePt:(CGFloat)fontSizePt
                 backingScale:(CGFloat)backingScale
                       isDark:(BOOL)isDark
                    callbacks:(const ModelCatTerminalCallbacks *)callbacks
                          ctx:(void *)ctx {
    self = [super initWithFrame:frameRect];
    if (!self) return nil;

    if (callbacks) {
        _callbacks = *callbacks;
    } else {
        memset(&_callbacks, 0, sizeof(_callbacks));
    }
    _ctx = ctx;
    _isDark = isDark;
    _bgRGBA = isDark ? 0x141618FFu : 0xF8F9FAFFu;
    _markedText = [[NSMutableString alloc] init];
    _markedSelectedRange = NSMakeRange(NSNotFound, 0);

    self.wantsLayer = YES;
    self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawDuringViewResize;
    // macOS 14+ (Sonoma/Sequoia) defaults NSView.clipsToBounds to NO and resets
    // self.layer.masksToBounds = NO, which lets an unscaled kCAGravityTopLeft
    // CAMetalLayer drawable bleed past the splitter edge into adjacent panes during drag!
    if ([self respondsToSelector:@selector(setClipsToBounds:)]) {
        self.clipsToBounds = YES;
    }

    CAMetalLayer *metalLayer = (CAMetalLayer *)self.layer;
    metalLayer.contentsGravity = kCAGravityTopLeft;
    metalLayer.masksToBounds = YES;
    CGFloat scale = backingScale > 0.0 ? backingScale : (NSScreen.mainScreen.backingScaleFactor ?: 2.0);
    _renderer = [[MCMetalRenderer alloc] initWithLayer:metalLayer
                                            fontSizePt:fontSizePt
                                          backingScale:scale];

    [self setupHUD];
    [self updateHUDAppearance];
    [self syncLayerBackgroundColor];
    [self registerForDraggedTypes:@[
        NSPasteboardTypeFileURL,
        NSPasteboardTypePNG,
        NSPasteboardTypeTIFF,
    ]];
    [self recomputeGridAndNotify:NO];
    return self;
}

- (CALayer *)makeBackingLayer {
    CAMetalLayer *layer = [CAMetalLayer layer];
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = YES;
    layer.presentsWithTransaction = NO;
    // Pin drawable to visual top-left (NSView.isFlipped == NO => kCAGravityTopLeft anchors
    // to maxY/minX) and clip overflow so drawer/splitter resizes never squish the previous
    // drawable horizontally for 1 vsync before the resized Metal frame commits.
    layer.contentsGravity = kCAGravityTopLeft;
    layer.masksToBounds = YES;
    return layer;
}

- (BOOL)isOpaque {
    return _cutoutRects.count == 0;
}

- (BOOL)isPointInCutoutRect:(NSPoint)localPt {
    for (NSValue *val in _cutoutRects) {
        if (NSPointInRect(localPt, [val rectValue])) {
            return YES;
        }
    }
    return NO;
}

- (void)setCutoutRects:(const ModelCatCutoutRect *)rects count:(size_t)count {
    if (_destroyed) return;
    size_t capped = (rects && count > 0) ? (count > 16 ? 16 : count) : 0;
    NSMutableArray<NSValue *> *nextRects = [NSMutableArray arrayWithCapacity:capped];
    NSMutableArray<NSNumber *> *nextRadii = [NSMutableArray arrayWithCapacity:capped];
    for (size_t i = 0; i < capped; i++) {
        const ModelCatCutoutRect *c = &rects[i];
        if (!isfinite(c->x) || !isfinite(c->y) || !isfinite(c->width) || !isfinite(c->height)) {
            continue;
        }
        if (c->width <= 0.5 || c->height <= 0.5) {
            continue;
        }
        double rad = isfinite(c->radius) ? fmax(0.0, fmin(24.0, c->radius)) : 0.0;
        [nextRects addObject:[NSValue valueWithRect:NSMakeRect(c->x, c->y, c->width, c->height)]];
        [nextRadii addObject:@(rad)];
    }

    if (nextRects.count > 0 && _pastePeek != nil) {
        [self dismissPastePeekNotify:YES];
    }

    if (nextRects.count == _cutoutRects.count) {
        BOOL same = YES;
        for (NSUInteger i = 0; i < nextRects.count; i++) {
            NSRect a = [nextRects[i] rectValue];
            NSRect b = [_cutoutRects[i] rectValue];
            double ra = [nextRadii[i] doubleValue];
            double rb = [_cutoutRadii[i] doubleValue];
            if (fabs(a.origin.x - b.origin.x) > 0.25 ||
                fabs(a.origin.y - b.origin.y) > 0.25 ||
                fabs(a.size.width - b.size.width) > 0.25 ||
                fabs(a.size.height - b.size.height) > 0.25 ||
                fabs(ra - rb) > 0.25) {
                same = NO;
                break;
            }
        }
        if (same) {
            return;
        }
    }

    _cutoutRects = [nextRects copy];
    _cutoutRadii = [nextRadii copy];
    [self syncCutoutMaskLayer];
}

- (void)syncCutoutMaskLayer {
    CALayer *layer = self.layer;
    if (!layer) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (_cutoutRects.count == 0) {
        if (layer.mask != nil) {
            layer.mask = nil;
        }
        layer.opaque = YES;
        [CATransaction commit];
        return;
    }
    NSRect bounds = self.bounds;
    if (bounds.size.width <= 0.5 || bounds.size.height <= 0.5) {
        layer.mask = nil;
        layer.opaque = YES;
        [CATransaction commit];
        return;
    }
    if (!_cutoutMaskLayer) {
        _cutoutMaskLayer = [CAShapeLayer layer];
        _cutoutMaskLayer.fillRule = kCAFillRuleEvenOdd;
    }
    _cutoutMaskLayer.frame = bounds;
    _cutoutMaskLayer.masksToBounds = YES;

    NSUInteger count = MIN(_cutoutRects.count, _cutoutRadii.count);
    // Keep unclipped slot-relative rects (so edges crossing bounds clip straight via
    // masksToBounds instead of rounding artificial clipped corners) and union overlapping
    // cutouts on macOS 13+ to prevent even-odd overlap inversion.
    CGPathRef combinedCutout = NULL;
    CGMutablePathRef fallbackCutout = NULL;
    NSUInteger activeCount = 0;

    for (NSUInteger i = 0; i < count; i++) {
        NSRect raw = [_cutoutRects[i] rectValue];
        if (!NSIntersectsRect(raw, bounds)) {
            continue;
        }
        NSRect inter = NSIntersectionRect(raw, bounds);
        if (inter.size.width <= 0.5 || inter.size.height <= 0.5) {
            continue;
        }
        CGFloat rad = (CGFloat)[_cutoutRadii[i] doubleValue];
        CGFloat maxRad = fmin(raw.size.width, raw.size.height) * 0.5;
        rad = fmax(0.0, fmin(rad, maxRad));

        CGMutablePathRef itemPath = CGPathCreateMutable();
        if (rad >= 0.5) {
            CGPathAddRoundedRect(itemPath, NULL, raw, rad, rad);
        } else {
            CGPathAddRect(itemPath, NULL, raw);
        }

        if (activeCount == 0) {
            if (@available(macOS 13.0, *)) {
                combinedCutout = itemPath;
            } else {
                fallbackCutout = itemPath;
            }
        } else {
            if (@available(macOS 13.0, *)) {
                CGPathRef unioned = CGPathCreateCopyByUnioningPath(combinedCutout, itemPath, false);
                if (unioned) {
                    CGPathRelease(combinedCutout);
                    combinedCutout = unioned;
                } else {
                    CGMutablePathRef merged = CGPathCreateMutableCopy(combinedCutout);
                    CGPathAddPath(merged, NULL, itemPath);
                    CGPathRelease(combinedCutout);
                    combinedCutout = merged;
                }
            } else {
                CGPathAddPath(fallbackCutout, NULL, itemPath);
            }
            CGPathRelease(itemPath);
        }
        activeCount += 1;
    }

    if (activeCount == 0) {
        if (combinedCutout) CGPathRelease(combinedCutout);
        if (fallbackCutout) CGPathRelease(fallbackCutout);
        if (layer.mask != nil) {
            layer.mask = nil;
        }
        layer.opaque = YES;
        [CATransaction commit];
        return;
    }

    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddRect(path, NULL, bounds);
    if (combinedCutout) {
        CGPathAddPath(path, NULL, combinedCutout);
        CGPathRelease(combinedCutout);
    } else if (fallbackCutout) {
        CGPathAddPath(path, NULL, fallbackCutout);
        CGPathRelease(fallbackCutout);
    }
    _cutoutMaskLayer.path = path;
    CGPathRelease(path);
    layer.opaque = NO;
    if (layer.mask != _cutoutMaskLayer) {
        layer.mask = _cutoutMaskLayer;
    }
    [CATransaction commit];
}

- (BOOL)isPointInSplitterPassThroughMargin:(NSPoint)localPoint {
    NSRect b = self.bounds;
    if (b.size.width <= 12.0 || b.size.height <= 12.0) {
        return NO;
    }
    return localPoint.x < kSplitterPassThroughPt
        || localPoint.x > b.size.width - kSplitterPassThroughPt
        || localPoint.y < kSplitterPassThroughPt
        || localPoint.y > b.size.height - kSplitterPassThroughPt;
}

- (void)syncBackdropDimLayer {
    CALayer *layer = self.layer;
    if (!layer) return;
    if (!_overlayDimmed && !_backdropDimLayer) return;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (_overlayDimmed) {
        if (!_backdropDimLayer) {
            _backdropDimLayer = [CALayer layer];
            _backdropDimLayer.zPosition = 1000.0;
            [layer addSublayer:_backdropDimLayer];
        }
        _backdropDimLayer.frame = self.bounds;
        _backdropDimLayer.hidden = NO;
        _backdropDimLayer.backgroundColor = _isDark
            ? [NSColor colorWithSRGBRed:0.0 green:0.0 blue:0.0 alpha:0.44].CGColor
            : [NSColor colorWithSRGBRed:(20.0 / 255.0) green:(20.0 / 255.0) blue:(18.0 / 255.0) alpha:0.22].CGColor;
    } else if (_backdropDimLayer) {
        _backdropDimLayer.hidden = YES;
    }
    [CATransaction commit];
}

- (void)setOverlayDimmed:(BOOL)dimmed {
    if (_destroyed) return;
    BOOL next = dimmed ? YES : NO;
    if (next) {
        [self dismissPastePeekNotify:YES];
        [self clearLinkHoverIfNeeded];
        [self restoreWebViewFocusIfNeeded];
    }
    if (_overlayDimmed != next) {
        _overlayDimmed = next;
        _scrollPill.suppressCursorRects = next;
        _searchBar.suppressCursorRects = next;
        [self syncBackdropDimLayer];
        if (self.window) {
            if (_scrollPill) [self.window invalidateCursorRectsForView:_scrollPill];
            if (_searchBar) [self.window invalidateCursorRectsForView:_searchBar];
        }
        if (next) {
            [[NSCursor arrowCursor] set];
        } else if (self.window) {
            [self.window invalidateCursorRectsForView:self];
        }
    } else if (next && _backdropDimLayer) {
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        _backdropDimLayer.frame = self.bounds;
        [CATransaction commit];
    }
}

- (NSView *)hitTest:(NSPoint)point {
    if (_destroyed || self.hidden || _liveResizing || _overlayDimmed) {
        return nil;
    }
    if (self.superview != nil) {
        // Pass through active floating-menu cutouts and a 4pt outer perimeter inside the
        // terminal's 8-10pt visual padding so WKWebView popovers, split-pane dividers, and
        // the preview drawer resizer receive hover cursors and pointer clicks effortlessly.
        NSPoint local = [self convertPoint:point fromView:self.superview];
        if ([self isPointInCutoutRect:local] || [self isPointInSplitterPassThroughMargin:local]) {
            return nil;
        }
    }
    return [super hitTest:point];
}

- (BOOL)acceptsFirstResponder {
    return !_destroyed && !self.hidden && !_overlayDimmed;
}

- (BOOL)becomeFirstResponder {
    BOOL ok = [super becomeFirstResponder];
    if (ok && !_destroyed && _callbacks.on_focus) {
        _callbacks.on_focus(_ctx, 1);
    }
    return ok;
}

- (BOOL)resignFirstResponder {
    BOOL ok = [super resignFirstResponder];
    if (ok) {
        if (_markedText.length > 0) {
            [_markedText setString:@""];
            _markedSelectedRange = NSMakeRange(NSNotFound, 0);
            [self.inputContext discardMarkedText];
            [self renderCurrentFrame];
        }
        if (!_destroyed && _callbacks.on_focus) {
            _callbacks.on_focus(_ctx, 0);
        }
    }
    return ok;
}

- (void)dealloc {
    [self stopAutoScrollTimer];
    [self stopFpsHudTimer];
    free(_cellsBuf);
    free(_extraBuf);
}

- (void)focusAppropriateResponder {
    if (_destroyed || self.hidden || _overlayDimmed || !self.window) return;
    NSResponder *fr = self.window.firstResponder;
    if (_searchVisible && _searchBar && !_searchBar.hidden && _searchField) {
        if (fr == _searchField || fr == _searchField.currentEditor) {
            return;
        }
        [self.window makeFirstResponder:_searchField];
    } else {
        if (fr == self) {
            return;
        }
        [self.window makeFirstResponder:self];
    }
}

- (void)restoreWebViewFocusIfNeeded {
    NSWindow *win = self.window;
    if (!win) return;
    NSResponder *fr = win.firstResponder;
    BOOL ownsFocus = (fr == self) ||
        (_searchField && (fr == _searchField || fr == _searchField.currentEditor));
    if (!ownsFocus && [fr isKindOfClass:[NSView class]]) {
        ownsFocus = [(NSView *)fr isDescendantOf:self];
    }
    if (!ownsFocus) return;

    NSView *fallback = nil;
    NSView *content = win.contentView;
    if (content) {
        for (NSView *sub in content.subviews) {
            if (sub != self &&
                ![sub isKindOfClass:[ModelCatMetalTerminalView class]] &&
                ![sub isKindOfClass:[ModelCatPastePeekView class]] &&
                !sub.hidden &&
                sub.acceptsFirstResponder) {
                fallback = sub;
                break;
            }
        }
    }
    [win makeFirstResponder:fallback];
}

- (void)detachAndDestroy {
    if (_destroyed) return;
    _destroyed = YES;
    _consumedLinkClick = NO;
    memset(&_callbacks, 0, sizeof(_callbacks));
    _ctx = NULL;

    [self stopAutoScrollTimer];
    [self dismissPastePeekNotify:NO];
    [self stopFpsHudTimer];
    self.layer.mask = nil;
    _cutoutMaskLayer = nil;
    _cutoutRects = nil;
    _cutoutRadii = nil;
    [_backdropDimLayer removeFromSuperlayer];
    _backdropDimLayer = nil;
    _overlayDimmed = NO;
    if (_trackingArea) {
        [self removeTrackingArea:_trackingArea];
        _trackingArea = nil;
    }
    if (_markedText.length > 0) {
        [_markedText setString:@""];
        [self.inputContext discardMarkedText];
    }
    [self restoreWebViewFocusIfNeeded];
    [self removeFromSuperview];
}

#pragma mark - HUD Setup

- (void)setupHUD {
    // 1. Bottom-right frosted scroll-to-bottom pill
    _scrollPill = [[MCHudOverlayView alloc] initWithFrame:NSMakeRect(0, 0, 114, 28)];
    _scrollPill.material = NSVisualEffectMaterialHUDWindow;
    _scrollPill.blendingMode = NSVisualEffectBlendingModeWithinWindow;
    _scrollPill.state = NSVisualEffectStateActive;
    _scrollPill.wantsLayer = YES;
    _scrollPill.layer.cornerRadius = 14.0;
    _scrollPill.layer.masksToBounds = YES;
    _scrollPill.layer.borderWidth = 0.5;
    _scrollPill.hidden = YES;

    _scrollPillDot = [[NSView alloc] initWithFrame:NSMakeRect(10, 11, 6, 6)];
    _scrollPillDot.wantsLayer = YES;
    _scrollPillDot.layer.cornerRadius = 3.0;
    _scrollPillDot.layer.backgroundColor = [NSColor colorWithRed:0.35 green:0.75 blue:0.55 alpha:1.0].CGColor;
    _scrollPillDot.hidden = YES;
    [_scrollPill addSubview:_scrollPillDot];

    _scrollPillButton = [NSButton buttonWithTitle:@"↓ 回到底部" target:self action:@selector(handleScrollPillClicked:)];
    _scrollPillButton.bordered = NO;
    _scrollPillButton.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    _scrollPillButton.frame = _scrollPill.bounds;
    _scrollPillButton.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [_scrollPill addSubview:_scrollPillButton];
    [self addSubview:_scrollPill];

    // 2. Top-right compact search bar (⌘F)
    _searchBar = [[MCHudOverlayView alloc] initWithFrame:NSMakeRect(0, 0, 312, 34)];
    _searchBar.material = NSVisualEffectMaterialHUDWindow;
    _searchBar.blendingMode = NSVisualEffectBlendingModeWithinWindow;
    _searchBar.state = NSVisualEffectStateActive;
    _searchBar.wantsLayer = YES;
    _searchBar.layer.cornerRadius = 8.0;
    _searchBar.layer.masksToBounds = YES;
    _searchBar.layer.borderWidth = 0.5;
    _searchBar.hidden = YES;

    _searchField = [[NSTextField alloc] initWithFrame:NSMakeRect(10, 6, 166, 22)];
    _searchField.placeholderString = @"搜索终端输出…";
    _searchField.font = [NSFont systemFontOfSize:12];
    _searchField.bordered = NO;
    _searchField.drawsBackground = NO;
    _searchField.focusRingType = NSFocusRingTypeNone;
    _searchField.delegate = self;
    [_searchBar addSubview:_searchField];
    _searchBar.ibeamSubview = _searchField;

    _searchCountLabel = [NSTextField labelWithString:@""];
    _searchCountLabel.font = [NSFont monospacedDigitSystemFontOfSize:11 weight:NSFontWeightRegular];
    _searchCountLabel.alignment = NSTextAlignmentRight;
    _searchCountLabel.frame = NSMakeRect(178, 9, 52, 16);
    [_searchBar addSubview:_searchCountLabel];

    _searchPrevBtn = [NSButton buttonWithTitle:@"↑" target:self action:@selector(handleSearchPrev:)];
    _searchPrevBtn.bordered = NO;
    _searchPrevBtn.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    _searchPrevBtn.frame = NSMakeRect(234, 5, 22, 24);
    [_searchBar addSubview:_searchPrevBtn];

    _searchNextBtn = [NSButton buttonWithTitle:@"↓" target:self action:@selector(handleSearchNext:)];
    _searchNextBtn.bordered = NO;
    _searchNextBtn.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    _searchNextBtn.frame = NSMakeRect(258, 5, 22, 24);
    [_searchBar addSubview:_searchNextBtn];

    _searchCloseBtn = [NSButton buttonWithTitle:@"✕" target:self action:@selector(handleSearchClose:)];
    _searchCloseBtn.bordered = NO;
    _searchCloseBtn.font = [NSFont systemFontOfSize:11 weight:NSFontWeightMedium];
    _searchCloseBtn.frame = NSMakeRect(284, 5, 22, 24);
    [_searchBar addSubview:_searchCloseBtn];

    [self addSubview:_searchBar];

    // 3. Top-right debug FPS HUD pill (click-through, hidden by default)
    _fpsHud = [[MCFpsHudView alloc] initWithFrame:NSMakeRect(0, 0, 128, 22)];
    _fpsHud.material = NSVisualEffectMaterialHUDWindow;
    _fpsHud.blendingMode = NSVisualEffectBlendingModeWithinWindow;
    _fpsHud.state = NSVisualEffectStateActive;
    _fpsHud.wantsLayer = YES;
    _fpsHud.layer.cornerRadius = 11.0;
    _fpsHud.layer.masksToBounds = YES;
    _fpsHud.layer.borderWidth = 0.5;
    _fpsHud.hidden = YES;

    _fpsHudLabel = [NSTextField labelWithString:@"原生 0 FPS"];
    _fpsHudLabel.font = [NSFont monospacedDigitSystemFontOfSize:11.0 weight:NSFontWeightMedium];
    _fpsHudLabel.alignment = NSTextAlignmentCenter;
    _fpsHudLabel.lineBreakMode = NSLineBreakByClipping;
    _fpsHudLabel.frame = NSMakeRect(9, 3, 110, 16);
    [_fpsHud addSubview:_fpsHudLabel];

    [self addSubview:_fpsHud];
}

- (void)updateHUDAppearance {
    NSAppearance *appearance = [NSAppearance appearanceNamed:_isDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    _scrollPill.appearance = appearance;
    _searchBar.appearance = appearance;
    _fpsHud.appearance = appearance;
    CGColorRef border = _isDark
        ? [NSColor colorWithWhite:1.0 alpha:0.14].CGColor
        : [NSColor colorWithWhite:0.0 alpha:0.12].CGColor;
    _scrollPill.layer.borderColor = border;
    _searchBar.layer.borderColor = border;
    _fpsHud.layer.borderColor = border;
    NSColor *textColor = _isDark ? [NSColor colorWithWhite:0.92 alpha:1.0] : [NSColor colorWithWhite:0.14 alpha:1.0];
    NSColor *mutedColor = _isDark ? [NSColor colorWithWhite:0.65 alpha:1.0] : [NSColor colorWithWhite:0.42 alpha:1.0];
    _scrollPillButton.contentTintColor = textColor;
    _searchField.textColor = textColor;
    _searchCountLabel.textColor = mutedColor;
    _searchPrevBtn.contentTintColor = textColor;
    _searchNextBtn.contentTintColor = textColor;
    _searchCloseBtn.contentTintColor = mutedColor;
    if (_pastePeek) {
        [_pastePeek updateAppearanceDark:_isDark];
    }
    _fpsHudLabel.textColor = textColor;
}

- (void)layoutFpsHud {
    if (!_fpsHud || !_fpsHudLabel) return;
    NSRect b = self.bounds;
    [_fpsHudLabel sizeToFit];
    CGSize textSize = _fpsHudLabel.frame.size;
    CGFloat hudH = 22.0;
    CGFloat hudW = ceil(fmax(72.0, textSize.width + 18.0));
    CGFloat searchBarH = 34.0;
    CGFloat topMargin = _searchVisible ? (10.0 + searchBarH + 8.0) : 10.0;
    CGFloat hudX = fmax(10.0, b.size.width - hudW - 12.0);
    CGFloat hudY = fmax(8.0, b.size.height - hudH - topMargin);
    _fpsHud.frame = NSMakeRect(hudX, hudY, hudW, hudH);
    CGFloat labelH = ceil(textSize.height);
    _fpsHudLabel.frame = NSMakeRect(
        9.0,
        floor((hudH - labelH) * 0.5),
        hudW - 18.0,
        labelH
    );
}

- (void)layoutHUD {
    NSRect b = self.bounds;
    // Bottom-right scroll pill (AppKit y=0 is bottom!)
    CGFloat pillW = _scrollPillHasNewOutput ? 124.0 : 108.0;
    CGFloat pillH = 28.0;
    _scrollPill.frame = NSMakeRect(
        fmax(8.0, b.size.width - pillW - 14.0),
        14.0,
        pillW,
        pillH
    );
    _scrollPillDot.frame = NSMakeRect(10.0, (pillH - 6.0) * 0.5, 6.0, 6.0);
    CGFloat btnLeft = _scrollPillHasNewOutput ? 16.0 : 0.0;
    _scrollPillButton.frame = NSMakeRect(btnLeft, 0.0, pillW - btnLeft, pillH);

    // Top-right search bar (AppKit y=height is top!)
    CGFloat barW = fmin(312.0, fmax(220.0, b.size.width - 24.0));
    CGFloat barH = 34.0;
    _searchBar.frame = NSMakeRect(
        fmax(10.0, b.size.width - barW - 12.0),
        fmax(10.0, b.size.height - barH - 10.0),
        barW,
        barH
    );

    // Bottom-right floating paste-peek card (attached as sibling in window.contentView so
    // ModelCatMetalTerminalView's CAMetalLayer subview tree is never mutated on image paste!)
    if (_pastePeek) {
        NSView *hostView = self.superview;
        if (hostView && _pastePeek.superview == hostView) {
            NSRect frame = self.frame;
            CGFloat bottomMargin = (_scrollPill && !_scrollPill.hidden) ? 50.0 : 14.0;
            CGFloat topMargin = (_searchVisible && _searchBar && !_searchBar.hidden) ? 52.0 : 14.0;
            CGFloat maxW = fmax(168.0, frame.size.width - 24.0);
            CGFloat maxH = fmax(104.0, frame.size.height - bottomMargin - topMargin);
            NSSize sz = [_pastePeek preferredSizeForMaxWidth:maxW maxHeight:maxH];
            CGFloat localX = fmax(8.0, frame.size.width - sz.width - 14.0);
            CGFloat localY = fmin(fmax(8.0, bottomMargin), fmax(8.0, frame.size.height - sz.height - 8.0));
            CGFloat hostX = frame.origin.x + localX;
            CGFloat hostY = hostView.isFlipped
                ? (frame.origin.y + fmax(8.0, frame.size.height - sz.height - localY))
                : (frame.origin.y + localY);
            [CATransaction begin];
            [CATransaction setDisableActions:YES];
            _pastePeek.frame = NSMakeRect(hostX, hostY, sz.width, sz.height);
            [CATransaction commit];
        }
    }

    [self layoutFpsHud];
    if (self.window) {
        if (_scrollPill && !_scrollPill.hidden) {
            [self.window invalidateCursorRectsForView:_scrollPill];
        }
        if (_searchBar && !_searchBar.hidden) {
            [self.window invalidateCursorRectsForView:_searchBar];
        }
    }
}

- (void)showPastePeekWithId:(uint64_t)peekId
                  imageData:(NSData *)imageData
                      title:(NSString *)title
                       meta:(NSString *)meta
                     isDark:(BOOL)isDark {
    if (_destroyed || self.hidden || imageData.length == 0) return;
    NSView *hostView = self.superview;
    if (!hostView) return;
    [self dismissPastePeekNotify:NO];
    __weak ModelCatMetalTerminalView *weakSelf = self;
    __block __weak ModelCatPastePeekView *weakCard = nil;
    ModelCatPastePeekView *card = [[ModelCatPastePeekView alloc]
        initWithImageData:imageData
                    title:title
                     meta:meta
                   isDark:isDark
                 onAction:^(NSString *action) {
        ModelCatMetalTerminalView *strongSelf = weakSelf;
        if (!strongSelf) return;
        ModelCatPastePeekView *resolvedCard = weakCard;
        if (resolvedCard && strongSelf->_pastePeek == resolvedCard) {
            strongSelf->_pastePeek = nil;
        }
        if (strongSelf->_destroyed || !strongSelf->_callbacks.on_paste_peek_action || action.length == 0) {
            return;
        }
        NSData *utf8 = [action dataUsingEncoding:NSUTF8StringEncoding];
        if (utf8.length > 0) {
            strongSelf->_callbacks.on_paste_peek_action(
                strongSelf->_ctx,
                peekId,
                (const uint8_t *)utf8.bytes,
                utf8.length
            );
        }
    }];
    weakCard = card;
    _pastePeek = card;
    [hostView addSubview:card positioned:NSWindowAbove relativeTo:nil];
    [self layoutHUD];
}

- (void)dismissPastePeekNotify:(BOOL)notify {
    if (!_pastePeek) return;
    ModelCatPastePeekView *card = _pastePeek;
    _pastePeek = nil;
    [card invalidateAndDismissNotify:notify];
}

- (void)resetFpsStats {
    _fpsWriteIndex = 0;
    _fpsCount = 0;
    _lastRenderMs = 0.0;
}

- (void)stopFpsHudTimer {
    if (_fpsHudTimer) {
        [_fpsHudTimer invalidate];
        _fpsHudTimer = nil;
    }
}

- (void)startFpsHudTimerIfNeeded {
    if (_destroyed || !_showFpsHud || self.hidden) {
        [self stopFpsHudTimer];
        return;
    }
    if (_fpsHudTimer) return;
    __weak typeof(self) weakSelf = self;
    _fpsHudTimer = [NSTimer timerWithTimeInterval:kFpsRefreshInterval
                                          repeats:YES
                                            block:^(NSTimer *timer) {
        ModelCatMetalTerminalView *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_destroyed || !strongSelf->_showFpsHud || strongSelf.hidden) {
            [timer invalidate];
            if (strongSelf && strongSelf->_fpsHudTimer == timer) {
                strongSelf->_fpsHudTimer = nil;
            }
            return;
        }
        [strongSelf refreshFpsHudLabel];
    }];
    [[NSRunLoop mainRunLoop] addTimer:_fpsHudTimer forMode:NSRunLoopCommonModes];
}

- (NSInteger)screenMaxFramesPerSecond {
    NSScreen *screen = self.window.screen ?: [NSScreen mainScreen];
    if (!screen) return 0;
    if (@available(macOS 12.0, *)) {
        return screen.maximumFramesPerSecond;
    }
    return 0;
}

- (void)refreshFpsHudLabel {
    if (!_showFpsHud || !_fpsHud || !_fpsHudLabel) return;
    CFTimeInterval now = CACurrentMediaTime();
    CFTimeInterval cutoff = now - kFpsWindowSeconds;
    NSUInteger fps = 0;
    for (NSUInteger i = 0; i < _fpsCount; i++) {
        if (_fpsTimestamps[i] >= cutoff) {
            fps += 1;
        }
    }
    NSInteger maxHz = [self screenMaxFramesPerSecond];
    NSString *nextText = nil;
    if (maxHz > 0) {
        nextText = fps > 0
            ? [NSString stringWithFormat:@"原生 %lu/%ld FPS %.1fms", (unsigned long)fps, (long)maxHz, _lastRenderMs]
            : [NSString stringWithFormat:@"原生 0/%ld FPS", (long)maxHz];
    } else {
        nextText = fps > 0
            ? [NSString stringWithFormat:@"原生 %lu FPS %.1fms", (unsigned long)fps, _lastRenderMs]
            : @"原生 0 FPS";
    }
    if (![_fpsHudLabel.stringValue isEqualToString:nextText]) {
        _fpsHudLabel.stringValue = nextText;
        [self layoutFpsHud];
    }
}

- (void)syncFpsHudVisibility {
    if (!_fpsHud) return;
    if (_destroyed || !_showFpsHud || self.hidden) {
        [self stopFpsHudTimer];
        [self resetFpsStats];
        _fpsHud.hidden = YES;
        return;
    }
    _fpsHud.hidden = NO;
    [self refreshFpsHudLabel];
    [self layoutFpsHud];
    [self startFpsHudTimerIfNeeded];
}

- (void)setShowFpsHud:(BOOL)show {
    if (_destroyed) return;
    BOOL next = show ? YES : NO;
    if (_showFpsHud == next) {
        [self syncFpsHudVisibility];
        return;
    }
    _showFpsHud = next;
    [self resetFpsStats];
    [self syncFpsHudVisibility];
}

- (void)updateScrollPillFromFrame {
    if (!_hasFrame) {
        BOOL wasVisible = !_scrollPill.hidden;
        _scrollPill.hidden = YES;
        if (wasVisible && _pastePeek) {
            [self layoutHUD];
        }
        return;
    }
    BOOL show = (_frame.display_offset > 0) && (_frame.alt_screen == 0);
    BOOL visibilityChanged = (_scrollPill.hidden != !show);
    _scrollPill.hidden = !show;
    if (show) {
        BOOL hasNew = (_frame.has_new_output != 0);
        if (hasNew != _scrollPillHasNewOutput) {
            _scrollPillHasNewOutput = hasNew;
            _scrollPillDot.hidden = !hasNew;
            _scrollPillButton.title = hasNew ? @"↓ 有新输出" : @"↓ 回到底部";
            [self layoutHUD];
            return;
        }
    }
    if (visibilityChanged && _pastePeek) {
        [self layoutHUD];
    }
}

- (void)updateSearchCountFromFrame {
    if (!_hasFrame || !_searchVisible) return;
    if (_searchField.stringValue.length == 0) {
        _searchCountLabel.stringValue = @"";
    } else if (_frame.search_match_count == 0) {
        _searchCountLabel.stringValue = @"0/0";
    } else {
        _searchCountLabel.stringValue = [NSString stringWithFormat:@"%u/%u",
            _frame.search_current_index, _frame.search_match_count];
    }
}

- (void)handleScrollPillClicked:(id __unused)sender {
    if (!_destroyed && _callbacks.on_scroll_to_bottom) {
        _callbacks.on_scroll_to_bottom(_ctx);
    }
    if (self.window) {
        [self.window makeFirstResponder:self];
    }
}

- (void)handleSearchPrev:(id __unused)sender {
    if (!_destroyed && _callbacks.on_search_step) {
        _callbacks.on_search_step(_ctx, -1);
    }
}

- (void)handleSearchNext:(id __unused)sender {
    if (!_destroyed && _callbacks.on_search_step) {
        _callbacks.on_search_step(_ctx, 1);
    }
}

- (void)handleSearchClose:(id __unused)sender {
    [self setSearchBarOpen:NO];
    if (!_destroyed && _callbacks.on_search_step) {
        _callbacks.on_search_step(_ctx, 0);
    }
    if (self.window) {
        [self.window makeFirstResponder:self];
    }
}

- (void)setSearchBarOpen:(BOOL)open {
    _searchVisible = open;
    _searchBar.hidden = !open;
    [self layoutHUD];
    if (open) {
        if (self.window) {
            [self.window makeFirstResponder:_searchField];
            [_searchField selectText:nil];
        }
        [self updateSearchCountFromFrame];
    } else {
        _searchField.stringValue = @"";
        _searchCountLabel.stringValue = @"";
        if (self.window && !self.hidden) {
            [self.window makeFirstResponder:self];
        }
    }
}

#pragma mark - NSTextFieldDelegate (Search Bar)

- (void)controlTextDidChange:(NSNotification * __unused)notification {
    if (_destroyed || !_callbacks.on_search_query) return;
    NSData *utf8 = [_searchField.stringValue dataUsingEncoding:NSUTF8StringEncoding];
    _callbacks.on_search_query(_ctx, (const uint8_t *)utf8.bytes, utf8.length);
}

- (BOOL)control:(NSControl * __unused)control textView:(NSTextView * __unused)textView doCommandBySelector:(SEL)commandSelector {
    if (commandSelector == @selector(cancelOperation:)) {
        [self handleSearchClose:nil];
        return YES;
    }
    if (commandSelector == @selector(insertNewline:)) {
        BOOL shift = (NSApp.currentEvent.modifierFlags & NSEventModifierFlagShift) != 0;
        if (!_destroyed && _callbacks.on_search_step) {
            _callbacks.on_search_step(_ctx, shift ? -1 : 1);
        }
        return YES;
    }
    return NO;
}

#pragma mark - Layout, Backing Scale, and Rendering

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (_trackingArea) {
        [self removeTrackingArea:_trackingArea];
        _trackingArea = nil;
    }
    NSTrackingAreaOptions opts = NSTrackingMouseMoved | NSTrackingMouseEnteredAndExited |
        NSTrackingCursorUpdate | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect;
    _trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds options:opts owner:self userInfo:nil];
    [self addTrackingArea:_trackingArea];
}

- (CGFloat)effectiveBackingScale {
    if (self.window && self.window.backingScaleFactor > 0.0) {
        return self.window.backingScaleFactor;
    }
    return NSScreen.mainScreen.backingScaleFactor ?: 2.0;
}

- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    if (_renderer) {
        [_renderer updateFontSizePt:_renderer.atlas.fontSizePt backingScale:[self effectiveBackingScale]];
    }
    [self recomputeGridAndNotify:YES];
    [self renderCurrentFrame];
}

- (void)syncLayerBackgroundColor {
    CALayer *layer = self.layer;
    if (!layer) return;
    CGFloat r = (CGFloat)((_bgRGBA >> 24) & 0xFFu) / 255.0;
    CGFloat g = (CGFloat)((_bgRGBA >> 16) & 0xFFu) / 255.0;
    CGFloat b = (CGFloat)((_bgRGBA >> 8) & 0xFFu) / 255.0;
    CGFloat a = (CGFloat)(_bgRGBA & 0xFFu) / 255.0;
    NSColor *bg = [NSColor colorWithSRGBRed:r green:g blue:b alpha:(a > 0.0 ? a : 1.0)];
    layer.backgroundColor = bg.CGColor;
}

- (void)setLiveResizing:(BOOL)liveResizing {
    _liveResizing = liveResizing ? YES : NO;
}

- (void)setFrameSuppressingRender:(NSRect)frame {
    BOOL prev = _suppressLayoutRender;
    _suppressLayoutRender = YES;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    self.frame = frame;
    if ([self respondsToSelector:@selector(setClipsToBounds:)]) {
        self.clipsToBounds = YES;
    }
    if (self.layer) {
        self.layer.contentsGravity = kCAGravityTopLeft;
        self.layer.masksToBounds = YES;
    }
    if (_cutoutRects.count > 0) {
        [self syncCutoutMaskLayer];
    }
    [self syncBackdropDimLayer];
    [CATransaction commit];
    _suppressLayoutRender = prev;
}

- (void)setFrame:(NSRect)frame {
    [super setFrame:frame];
    [self layoutHUD];
    if (_cutoutRects.count > 0) {
        [self syncCutoutMaskLayer];
    }
    [self syncBackdropDimLayer];
    if (_suppressLayoutRender) {
        return;
    }
    [self recomputeGridAndNotify:YES];
    [self renderCurrentFrame];
}

- (void)getGridCols:(uint32_t *)outCols rows:(uint32_t *)outRows {
    CGFloat cellW = _renderer ? _renderer.atlas.cellWidthPt : 8.0;
    CGFloat cellH = _renderer ? _renderer.atlas.cellHeightPt : 16.0;
    CGFloat padH = _renderer ? (_renderer.paddingLeftPt + _renderer.paddingRightPt) : 20.0;
    CGFloat padV = _renderer ? (_renderer.paddingTopPt + _renderer.paddingBottomPt) : 16.0;
    CGFloat availW = fmax(0.0, self.bounds.size.width - padH);
    CGFloat availH = fmax(0.0, self.bounds.size.height - padV);
    uint32_t cols = (uint32_t)fmax(2.0, floor(availW / fmax(1.0, cellW)));
    uint32_t rows = (uint32_t)fmax(1.0, floor(availH / fmax(1.0, cellH)));
    if (outCols) *outCols = cols;
    if (outRows) *outRows = rows;
}

- (void)recomputeGridAndNotify:(BOOL)notify {
    if (self.bounds.size.width <= 10.0 || self.bounds.size.height <= 10.0) {
        return;
    }
    uint32_t cols = 80, rows = 24;
    [self getGridCols:&cols rows:&rows];
    if (cols != _lastCols || rows != _lastRows) {
        _lastCols = cols;
        _lastRows = rows;
        if (notify && !_destroyed && _callbacks.on_resize) {
            _callbacks.on_resize(_ctx, cols, rows);
        }
    }
}

- (void)updateFontSize:(CGFloat)fontSizePt {
    if (!_renderer) return;
    [_renderer updateFontSizePt:fontSizePt backingScale:[self effectiveBackingScale]];
    [self recomputeGridAndNotify:YES];
    [self renderCurrentFrame];
}

- (void)updateThemeDark:(BOOL)isDark bgRGBA:(uint32_t)bgRGBA {
    _isDark = isDark;
    _bgRGBA = bgRGBA;
    [self syncLayerBackgroundColor];
    [self updateHUDAppearance];
    [self syncBackdropDimLayer];
    if (_hasFrame) {
        _frame.is_dark = isDark ? 1 : 0;
        _frame.bg_rgba = bgRGBA;
        [self renderCurrentFrame];
    }
}

- (BOOL)applyFrame:(const ModelCatTerminalFrame *)frame {
    if (_destroyed || !frame) return NO;

    if (frame->cells_len > _cellsCap) {
        ModelCatTerminalCell *grown = (ModelCatTerminalCell *)realloc(_cellsBuf, frame->cells_len * sizeof(ModelCatTerminalCell));
        if (!grown) return NO;
        _cellsBuf = grown;
        _cellsCap = frame->cells_len;
    }
    if (frame->cells_len > 0 && frame->cells != NULL) {
        memcpy(_cellsBuf, frame->cells, frame->cells_len * sizeof(ModelCatTerminalCell));
    }

    if (frame->extra_utf8_len > _extraCap) {
        uint8_t *grown = (uint8_t *)realloc(_extraBuf, frame->extra_utf8_len);
        if (!grown) return NO;
        _extraBuf = grown;
        _extraCap = frame->extra_utf8_len;
    }
    if (frame->extra_utf8_len > 0 && frame->extra_utf8 != NULL) {
        memcpy(_extraBuf, frame->extra_utf8, frame->extra_utf8_len);
    }

    _frame = *frame;
    _frame.cells = _cellsBuf;
    _frame.extra_utf8 = _extraBuf;
    _hasFrame = YES;

    if ((_frame.is_dark != 0) != _isDark) {
        _isDark = (_frame.is_dark != 0);
        [self updateHUDAppearance];
        [self syncBackdropDimLayer];
    }
    [self updateScrollPillFromFrame];
    [self updateSearchCountFromFrame];
    if (_liveResizing) {
        // Keep the latest frame buffered while dragging without reallocating drawableSize
        // or triggering GPU redraws mid-drag; final release performs one crisp redraw.
        return YES;
    }
    return [self renderCurrentFrame];
}

- (BOOL)renderCurrentFrame {
    if (_destroyed || self.hidden || _liveResizing || !_hasFrame || !_renderer) return NO;
    if (self.bounds.size.width <= 1.0 || self.bounds.size.height <= 1.0) return NO;
    CAMetalLayer *metalLayer = (CAMetalLayer *)self.layer;
    if (!metalLayer) return NO;

    CFTimeInterval renderStart = _showFpsHud ? CACurrentMediaTime() : 0.0;
    BOOL presented = [_renderer renderFrame:&_frame
                                    toLayer:metalLayer
                                 markedText:_markedText.length > 0 ? _markedText : nil
                           markedSelectedAt:_markedSelectedRange
                                viewportPts:self.bounds.size
                               backingScale:[self effectiveBackingScale]];
    if (_showFpsHud && presented) {
        CFTimeInterval renderEnd = CACurrentMediaTime();
        _fpsTimestamps[_fpsWriteIndex] = renderEnd;
        _fpsWriteIndex = (_fpsWriteIndex + 1) % kFpsRingCapacity;
        if (_fpsCount < kFpsRingCapacity) {
            _fpsCount += 1;
        }
        _lastRenderMs = fmax(0.0, (renderEnd - renderStart) * 1000.0);
    }
    return presented;
}

#pragma mark - Coordinate Helpers

- (void)pointInView:(NSPoint)pt
              toCol:(uint32_t *)outCol
                row:(uint32_t *)outRow
          sideRight:(uint8_t *)outSideRight {
    CGFloat cellW = _renderer ? _renderer.atlas.cellWidthPt : 8.0;
    CGFloat cellH = _renderer ? _renderer.atlas.cellHeightPt : 16.0;
    CGFloat padL = _renderer ? _renderer.paddingLeftPt : 10.0;
    CGFloat padT = _renderer ? _renderer.paddingTopPt : 8.0;

    // AppKit view coordinates have y=0 at bottom; convert to top-down.
    CGFloat topY = self.bounds.size.height - pt.y;
    CGFloat relX = pt.x - padL;
    CGFloat relY = topY - padT;

    double rawCol = floor(relX / fmax(1.0, cellW));
    double rawRow = floor(relY / fmax(1.0, cellH));
    uint32_t maxCol = (_lastCols > 0) ? (_lastCols - 1) : 0;
    uint32_t maxRow = (_lastRows > 0) ? (_lastRows - 1) : 0;

    uint32_t col = (rawCol < 0.0) ? 0u : (uint32_t)fmin((double)maxCol, rawCol);
    uint32_t row = (rawRow < 0.0) ? 0u : (uint32_t)fmin((double)maxRow, rawRow);

    CGFloat inCellX = relX - (CGFloat)col * cellW;
    if (outCol) *outCol = col;
    if (outRow) *outRow = row;
    if (outSideRight) *outSideRight = (inCellX >= cellW * 0.5) ? 1u : 0u;
}

#pragma mark - Keyboard & Shortcuts

- (void)discardMarkedTextIfNeeded {
    if (_markedText.length > 0) {
        [_markedText setString:@""];
        _markedSelectedRange = NSMakeRange(NSNotFound, 0);
        [self.inputContext discardMarkedText];
        [self renderCurrentFrame];
    }
}

- (void)emitShortcut:(NSString *)action {
    if (_destroyed || !_callbacks.on_shortcut || action.length == 0) return;
    [self discardMarkedTextIfNeeded];
    NSData *data = [action dataUsingEncoding:NSUTF8StringEncoding];
    _callbacks.on_shortcut(_ctx, (const uint8_t *)data.bytes, data.length);
}

- (void)updateCustomShortcuts:(const ModelCatShortcutBinding *)bindings count:(size_t)count {
    if (_destroyed) return;
    if (!bindings || count == 0) {
        _customShortcuts = nil;
        _hasCustomShortcuts = NO;
        return;
    }
    NSMutableArray<MCShortcutBinding *> *parsed = [NSMutableArray arrayWithCapacity:count];
    for (size_t i = 0; i < count; i++) {
        const ModelCatShortcutBinding *entry = &bindings[i];
        if (!entry->action_utf8 || entry->action_len == 0 || !entry->key_utf8 || entry->key_len == 0) {
            continue;
        }
        NSString *action = [[NSString alloc] initWithBytes:entry->action_utf8
                                                    length:entry->action_len
                                                  encoding:NSUTF8StringEncoding];
        NSString *key = [[NSString alloc] initWithBytes:entry->key_utf8
                                                 length:entry->key_len
                                               encoding:NSUTF8StringEncoding];
        if (action.length == 0 || key.length == 0) continue;
        MCShortcutBinding *b = [[MCShortcutBinding alloc] init];
        b.action = action;
        b.key = key;
        b.cmd = entry->cmd != 0;
        b.ctrl = entry->ctrl != 0;
        b.alt = entry->alt != 0;
        b.shift = entry->shift != 0;
        [parsed addObject:b];
    }
    _customShortcuts = [parsed copy];
    _hasCustomShortcuts = (_customShortcuts.count > 0);
}

- (NSString *)matchCustomShortcutForKey:(NSString *)canonicalKey
                                    cmd:(BOOL)hasCmd
                                   ctrl:(BOOL)hasCtrl
                                    alt:(BOOL)hasAlt
                                  shift:(BOOL)hasShift {
    if (!_hasCustomShortcuts || _customShortcuts.count == 0 || canonicalKey.length == 0) {
        return nil;
    }
    for (MCShortcutBinding *b in _customShortcuts) {
        if (b.cmd == hasCmd && b.ctrl == hasCtrl && b.alt == hasAlt && b.shift == hasShift &&
            [b.key isEqualToString:canonicalKey]) {
            return b.action;
        }
    }
    // Allow shifted '+' (e.g. Cmd+Shift+=) to also match bindings on '=' without Shift.
    if (hasShift && [canonicalKey isEqualToString:@"="]) {
        for (MCShortcutBinding *b in _customShortcuts) {
            if (!b.shift && b.cmd == hasCmd && b.ctrl == hasCtrl && b.alt == hasAlt &&
                [b.key isEqualToString:@"="]) {
                return b.action;
            }
        }
    }
    return nil;
}

- (BOOL)emitShortcutRespectingRepeat:(NSString *)shortcut event:(NSEvent *)event {
    if (event.isARepeat &&
        ![shortcut isEqualToString:@"zoom_in"] &&
        ![shortcut isEqualToString:@"zoom_out"]) {
        return YES;
    }
    [self emitShortcut:shortcut];
    return YES;
}

- (BOOL)handleCommandShortcut:(NSEvent *)event {
    NSEventModifierFlags flags = event.modifierFlags &
        (NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagControl);
    BOOL hasCmd = (flags & NSEventModifierFlagCommand) != 0;
    BOOL hasShift = (flags & NSEventModifierFlagShift) != 0;
    BOOL hasAlt = (flags & NSEventModifierFlagOption) != 0;
    BOOL hasCtrl = (flags & NSEventModifierFlagControl) != 0;

    // Never intercept unmodified typing or plain terminal control keys (Ctrl+C, Ctrl+D, Ctrl+R, etc.).
    if (!hasCmd && !hasCtrl && !hasAlt) {
        return NO;
    }
    if (hasCtrl && !hasCmd && !hasAlt && !hasShift) {
        return NO;
    }
    // Without Command, only consider explicitly synced custom bindings (and never bare Option+<key> punctuation).
    if (!hasCmd && (!_hasCustomShortcuts || (hasAlt && !hasCtrl && !hasShift))) {
        return NO;
    }

    NSString *canonicalKey = canonicalShortcutKeyFromEvent(event);
    NSString *chars = event.charactersIgnoringModifiers.lowercaseString ?: @"";
    unsigned short kc = event.keyCode;

    // Never intercept macOS system Cmd+Q / Cmd+, / Cmd+H / Cmd+M.
    if (flags == NSEventModifierFlagCommand) {
        if ([canonicalKey isEqualToString:@"q"] || [chars isEqualToString:@"q"] || kc == 12) {
            return NO;
        }
        if ([canonicalKey isEqualToString:@","] || [canonicalKey isEqualToString:@"h"] || [canonicalKey isEqualToString:@"m"] ||
            [chars isEqualToString:@","] || [chars isEqualToString:@"h"] || [chars isEqualToString:@"m"]) {
            return NO;
        }
    }

    // Built-in macOS copy/paste/close/tab-number/pane-direction shortcuts (always preserved).
    if (flags == NSEventModifierFlagCommand) {
        if ([canonicalKey isEqualToString:@"c"] || [chars isEqualToString:@"c"]) {
            if (event.isARepeat) return YES;
            [self discardMarkedTextIfNeeded];
            if (_callbacks.on_copy_request) _callbacks.on_copy_request(_ctx);
            return YES;
        }
        if ([canonicalKey isEqualToString:@"v"] || [chars isEqualToString:@"v"]) {
            if (event.isARepeat) return YES;
            [self discardMarkedTextIfNeeded];
            [self performSmartPaste];
            return YES;
        }
        if ([canonicalKey isEqualToString:@"w"] || [chars isEqualToString:@"w"]) {
            return [self emitShortcutRespectingRepeat:@"close_tab" event:event];
        }
        if (canonicalKey.length == 1) {
            unichar digit = [canonicalKey characterAtIndex:0];
            if (digit >= '1' && digit <= '9') {
                return [self emitShortcutRespectingRepeat:[NSString stringWithFormat:@"tab_number:%c", (char)digit]
                                                    event:event];
            }
        }
    }

    if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagOption)) {
        if (kc == 123) { return [self emitShortcutRespectingRepeat:@"pane_dir:left" event:event]; }
        if (kc == 124) { return [self emitShortcutRespectingRepeat:@"pane_dir:right" event:event]; }
        if (kc == 126) { return [self emitShortcutRespectingRepeat:@"pane_dir:up" event:event]; }
        if (kc == 125) { return [self emitShortcutRespectingRepeat:@"pane_dir:down" event:event]; }
    }

    // User-synced customizable shortcuts (overrides defaults & Cmd+F / Cmd+Alt+F if explicitly bound).
    if (_hasCustomShortcuts) {
        NSString *matched = [self matchCustomShortcutForKey:canonicalKey
                                                        cmd:hasCmd
                                                       ctrl:hasCtrl
                                                        alt:hasAlt
                                                      shift:hasShift];
        if (matched.length > 0) {
            return [self emitShortcutRespectingRepeat:matched event:event];
        }
        // Built-in search & FPS HUD shortcuts when not overridden by custom bindings.
        if (flags == NSEventModifierFlagCommand && ([canonicalKey isEqualToString:@"f"] || [chars isEqualToString:@"f"])) {
            if (event.isARepeat) return YES;
            [self discardMarkedTextIfNeeded];
            [self setSearchBarOpen:YES];
            return YES;
        }
        if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagOption) &&
            (kc == 3 || [canonicalKey isEqualToString:@"f"] || [chars isEqualToString:@"f"])) {
            return [self emitShortcutRespectingRepeat:@"toggle_fps_hud" event:event];
        }
        return NO;
    }

    // Legacy fallback defaults (used only before the WebUI syncs ShortcutsConfig).
    if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagShift)) {
        if (kc == 36 || kc == 76) {
            return [self emitShortcutRespectingRepeat:@"toggle_zoom" event:event];
        }
        if ([chars isEqualToString:@"n"] || kc == 45) {
            return [self emitShortcutRespectingRepeat:@"quick_launch" event:event];
        }
        if ([chars isEqualToString:@"d"] || kc == 2) {
            return [self emitShortcutRespectingRepeat:@"split_down" event:event];
        }
        if ([chars isEqualToString:@"["] || [chars isEqualToString:@"{"] || kc == 33) {
            return [self emitShortcutRespectingRepeat:@"prev_tab" event:event];
        }
        if ([chars isEqualToString:@"]"] || [chars isEqualToString:@"}"] || kc == 30) {
            return [self emitShortcutRespectingRepeat:@"next_tab" event:event];
        }
    }

    if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagOption)) {
        if (kc == 3 || [chars isEqualToString:@"f"]) {
            return [self emitShortcutRespectingRepeat:@"toggle_fps_hud" event:event];
        }
    }

    if (flags == NSEventModifierFlagCommand ||
        (flags == (NSEventModifierFlagCommand | NSEventModifierFlagShift) && ([chars isEqualToString:@"+"] || [chars isEqualToString:@"="]))) {
        if ([chars isEqualToString:@"f"]) {
            if (event.isARepeat) return YES;
            [self discardMarkedTextIfNeeded];
            [self setSearchBarOpen:YES];
            return YES;
        }
        if ([chars isEqualToString:@"k"]) {
            return [self emitShortcutRespectingRepeat:@"clear_terminal" event:event];
        }
        if ([chars isEqualToString:@"d"]) {
            return [self emitShortcutRespectingRepeat:@"split_right" event:event];
        }
        if ([chars isEqualToString:@"t"]) {
            return [self emitShortcutRespectingRepeat:@"new_terminal_tab" event:event];
        }
        if ([chars isEqualToString:@"p"]) {
            return [self emitShortcutRespectingRepeat:@"jump_palette" event:event];
        }
        if ([chars isEqualToString:@"+"] || [chars isEqualToString:@"="]) {
            return [self emitShortcutRespectingRepeat:@"zoom_in" event:event];
        }
        if ([chars isEqualToString:@"-"]) {
            return [self emitShortcutRespectingRepeat:@"zoom_out" event:event];
        }
        if ([chars isEqualToString:@"0"]) {
            return [self emitShortcutRespectingRepeat:@"zoom_reset" event:event];
        }
    }

    return NO;
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (_destroyed || self.hidden) {
        return [super performKeyEquivalent:event];
    }
    // Only intercept when our terminal view is the active first responder.
    // Let the search field handle Cmd+C/V/A naturally, except Cmd+F re-focuses it.
    NSResponder *fr = self.window.firstResponder;
    if (fr == _searchField.currentEditor) {
        NSEventModifierFlags flags = event.modifierFlags &
            (NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagControl);
        if (flags == NSEventModifierFlagCommand && [event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"f"]) {
            [_searchField selectText:nil];
            return YES;
        }
        return [super performKeyEquivalent:event];
    }
    if (fr != self) {
        return [super performKeyEquivalent:event];
    }
    if ([self handleCommandShortcut:event]) {
        return YES;
    }
    return [super performKeyEquivalent:event];
}

- (void)keyDown:(NSEvent *)event {
    if (_destroyed) return;

    if ([self handleCommandShortcut:event]) {
        return;
    }

    // While IME composition (marked text) is active, ALWAYS let NSTextInputContext process the event
    // so Chinese Pinyin / WeType candidate selection, Backspace, Return, Escape, and arrows work natively!
    if (_markedText.length > 0) {
        _handledByInputClient = NO;
        [self interpretKeyEvents:@[event]];
        return;
    }

    uint8_t mods = modifiersFromEventFlags(event.modifierFlags);
    uint16_t special = specialKeyFromKeyCode(event.keyCode);

    // Special non-text keys (Enter, Tab, Backspace, Escape, Arrows, Home/End, PageUp/Down, F1..F12)
    if (special != MC_KEY_NONE) {
        if (_callbacks.on_key_event) {
            _callbacks.on_key_event(_ctx, special, 0, mods);
        }
        return;
    }

    // Ctrl-modified ASCII keys (Ctrl+C, Ctrl+D, Ctrl+A, Ctrl+R, Ctrl+[, etc.)
    if ((mods & MC_MOD_CTRL) != 0 && (mods & MC_MOD_SUPER) == 0) {
        NSString *raw = event.charactersIgnoringModifiers;
        if (raw.length > 0) {
            unichar ch = [raw characterAtIndex:0];
            if (ch < 128) {
                if (_callbacks.on_key_event) {
                    _callbacks.on_key_event(_ctx, MC_KEY_NONE, (uint32_t)ch, mods);
                }
                return;
            }
        }
    }

    // All normal typing, macOS Option punctuation (`Option+[` -> `“`, dead keys), and IME input
    // (Chinese Pinyin / WeType) flow through AppKit's NSTextInputClient pipeline
    // (`interpretKeyEvents:` -> `setMarkedText:` / `insertText:`) matching `macOptionIsMeta: false`.
    _handledByInputClient = NO;
    [self interpretKeyEvents:@[event]];
}

- (void)flagsChanged:(NSEvent *)event {
    [super flagsChanged:event];
    if (_destroyed || self.hidden || _overlayDimmed || !self.window) return;
    NSPoint winPt = self.window.mouseLocationOutsideOfEventStream;
    NSView *contentView = self.window.contentView;
    NSPoint superPt = (contentView && contentView.superview)
        ? [contentView.superview convertPoint:winPt fromView:nil]
        : winPt;
    NSView *hit = contentView ? [contentView hitTest:superPt] : nil;
    if (hit != self) {
        [self clearLinkHoverIfNeeded];
        return;
    }
    NSPoint viewPt = [self convertPoint:winPt fromView:nil];
    if (NSPointInRect(viewPt, self.bounds) &&
        ![self isPointInCutoutRect:viewPt] &&
        ![self isPointInSplitterPassThroughMargin:viewPt]) {
        [self updateHoverAtPoint:viewPt flags:event.modifierFlags];
    }
}

#pragma mark - <NSTextInputClient>

- (void)insertText:(id)string replacementRange:(NSRange __unused)replacementRange {
    _handledByInputClient = YES;
    NSString *text = [string isKindOfClass:[NSAttributedString class]]
        ? [(NSAttributedString *)string string]
        : (NSString *)string;

    BOOL hadMarked = (_markedText.length > 0);
    [_markedText setString:@""];
    _markedSelectedRange = NSMakeRange(NSNotFound, 0);

    if (!_destroyed && text.length > 0 && _callbacks.on_text_input) {
        NSData *utf8 = [text dataUsingEncoding:NSUTF8StringEncoding];
        if (utf8.length > 0) {
            _callbacks.on_text_input(_ctx, (const uint8_t *)utf8.bytes, utf8.length);
        }
    }
    if (hadMarked) {
        [self renderCurrentFrame];
    }
}

- (void)setMarkedText:(id)string
        selectedRange:(NSRange)selectedRange
     replacementRange:(NSRange __unused)replacementRange {
    _handledByInputClient = YES;
    NSString *text = [string isKindOfClass:[NSAttributedString class]]
        ? [(NSAttributedString *)string string]
        : (NSString *)string;

    if (text.length > 0) {
        [_markedText setString:text];
        _markedSelectedRange = selectedRange;
    } else {
        [_markedText setString:@""];
        _markedSelectedRange = NSMakeRange(NSNotFound, 0);
    }
    [self renderCurrentFrame];
}

- (void)unmarkText {
    if (_markedText.length > 0) {
        [_markedText setString:@""];
        _markedSelectedRange = NSMakeRange(NSNotFound, 0);
        [self renderCurrentFrame];
    }
}

- (BOOL)hasMarkedText {
    return _markedText.length > 0;
}

- (NSRange)markedRange {
    if (_markedText.length == 0) {
        return NSMakeRange(NSNotFound, 0);
    }
    return NSMakeRange(0, _markedText.length);
}

- (NSRange)selectedRange {
    if (_markedText.length > 0 && _markedSelectedRange.location != NSNotFound) {
        return _markedSelectedRange;
    }
    return NSMakeRange(0, 0);
}

- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText {
    return @[
        NSUnderlineStyleAttributeName,
        NSForegroundColorAttributeName,
        NSBackgroundColorAttributeName,
    ];
}

- (nullable NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range
                                                        actualRange:(nullable NSRangePointer)actualRange {
    if (_markedText.length == 0) return nil;
    NSRange clamped = NSIntersectionRange(range, NSMakeRange(0, _markedText.length));
    if (clamped.length == 0) return nil;
    if (actualRange) *actualRange = clamped;
    return [[NSAttributedString alloc] initWithString:[_markedText substringWithRange:clamped]];
}

- (NSUInteger)characterIndexForPoint:(NSPoint __unused)point {
    return 0;
}

// Returns the exact screen-space rect of the active terminal cursor cell so macOS Pinyin / WeType
// candidate bars track the terminal cursor accurately across splits & Retina displays!
- (NSRect)firstRectForCharacterRange:(NSRange)range
                         actualRange:(nullable NSRangePointer)actualRange {
    if (actualRange) {
        *actualRange = range;
    }
    CGFloat cellW = _renderer ? _renderer.atlas.cellWidthPt : 8.0;
    CGFloat cellH = _renderer ? _renderer.atlas.cellHeightPt : 16.0;
    CGFloat padL = _renderer ? _renderer.paddingLeftPt : 10.0;
    CGFloat padT = _renderer ? _renderer.paddingTopPt : 8.0;

    uint32_t col = _hasFrame ? _frame.cursor_col : 0;
    uint32_t row = _hasFrame ? _frame.cursor_row : 0;

    CGFloat maxX = fmax(padL, self.bounds.size.width - cellW - padL);
    CGFloat x = fmin(maxX, padL + (CGFloat)col * cellW);
    CGFloat yTop = padT + (CGFloat)row * cellH;
    // Convert top-down pixel offset to AppKit bottom-up view rect.
    CGFloat yBottom = fmax(0.0, self.bounds.size.height - yTop - cellH);
    NSRect localRect = NSMakeRect(x, yBottom, cellW, cellH);

    if (!self.window) {
        return localRect;
    }
    NSRect winRect = [self convertRect:localRect toView:nil];
    return [self.window convertRectToScreen:winRect];
}

- (void)doCommandBySelector:(SEL)selector {
    _handledByInputClient = YES;
    if (_destroyed || !_callbacks.on_key_event) return;

    uint8_t mods = NSApp.currentEvent ? modifiersFromEventFlags(NSApp.currentEvent.modifierFlags) : 0;
    uint16_t key = MC_KEY_NONE;
    if (selector == @selector(insertNewline:) || selector == @selector(insertNewlineIgnoringFieldEditor:)) {
        key = MC_KEY_ENTER;
    } else if (selector == @selector(deleteBackward:)) {
        key = MC_KEY_BACKSPACE;
    } else if (selector == @selector(deleteForward:)) {
        key = MC_KEY_DELETE;
    } else if (selector == @selector(insertTab:)) {
        key = MC_KEY_TAB;
    } else if (selector == @selector(insertBacktab:)) {
        key = MC_KEY_TAB;
        mods |= MC_MOD_SHIFT;
    } else if (selector == @selector(cancelOperation:)) {
        key = MC_KEY_ESCAPE;
    } else if (selector == @selector(moveUp:)) {
        key = MC_KEY_UP;
    } else if (selector == @selector(moveDown:)) {
        key = MC_KEY_DOWN;
    } else if (selector == @selector(moveLeft:)) {
        key = MC_KEY_LEFT;
    } else if (selector == @selector(moveRight:)) {
        key = MC_KEY_RIGHT;
    } else if (selector == @selector(moveToBeginningOfLine:) || selector == @selector(scrollToBeginningOfDocument:)) {
        key = MC_KEY_HOME;
    } else if (selector == @selector(moveToEndOfLine:) || selector == @selector(scrollToEndOfDocument:)) {
        key = MC_KEY_END;
    } else if (selector == @selector(pageUp:) || selector == @selector(scrollPageUp:)) {
        key = MC_KEY_PAGE_UP;
    } else if (selector == @selector(pageDown:) || selector == @selector(scrollPageDown:)) {
        key = MC_KEY_PAGE_DOWN;
    }

    if (key != MC_KEY_NONE) {
        _callbacks.on_key_event(_ctx, key, 0, mods);
    }
}

#pragma mark - Drag & Drop (Images & Files)

static NSString *shellEscapePosixPath(NSString *path) {
    if (path.length == 0) return @"''";
    NSCharacterSet *safe = [NSCharacterSet characterSetWithCharactersInString:
        @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./:@%+=,-"];
    if ([path rangeOfCharacterFromSet:safe.invertedSet].location == NSNotFound) {
        return path;
    }
    NSString *escaped = [path stringByReplacingOccurrencesOfString:@"'" withString:@"'\\''"];
    return [NSString stringWithFormat:@"'%@'", escaped];
}

static BOOL isImageFileURL(NSURL *url) {
    NSString *ext = url.pathExtension.lowercaseString;
    if (ext.length == 0) return NO;
    NSSet<NSString *> *imageExts = [NSSet setWithArray:@[
        @"png", @"jpg", @"jpeg", @"gif", @"webp", @"bmp", @"tif", @"tiff", @"heic", @"heif"
    ]];
    return [imageExts containsObject:ext];
}

static BOOL isSingleHttpUrlOrImageFilename(NSString *trimmed) {
    if (trimmed.length == 0) return NO;
    if ([trimmed rangeOfCharacterFromSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].location != NSNotFound) {
        return NO;
    }
    NSString *lower = trimmed.lowercaseString;
    if (([lower hasPrefix:@"http://"] && trimmed.length > 7)
        || ([lower hasPrefix:@"https://"] && trimmed.length > 8)) {
        return YES;
    }
    NSString *unquoted = [trimmed stringByTrimmingCharactersInSet:
        [NSCharacterSet characterSetWithCharactersInString:@"\"'"]];
    NSString *unquotedLower = unquoted.lowercaseString;
    NSString *candidate = unquoted;
    if ([unquotedLower hasPrefix:@"file://"]) {
        NSRange qRange = [unquoted rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"?#"]];
        if (qRange.location != NSNotFound) {
            candidate = [unquoted substringToIndex:qRange.location];
        }
    }
    NSURL *fakeUrl = [NSURL fileURLWithPath:candidate];
    return isImageFileURL(fakeUrl);
}

- (nullable NSData *)pngDataFromImageFileURL:(NSURL *)imgUrl {
    if (!imgUrl) return nil;
    if ([imgUrl.pathExtension.lowercaseString isEqualToString:@"png"]) {
        NSData *raw = [NSData dataWithContentsOfURL:imgUrl];
        if (raw.length > 0) return raw;
    }
    NSImage *img = [[NSImage alloc] initWithContentsOfURL:imgUrl];
    NSData *tiff = [img TIFFRepresentation];
    if (tiff.length > 0) {
        NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff];
        if (rep) {
            return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        }
    }
    return nil;
}

- (nullable NSData *)pngDataFromPasteboard:(NSPasteboard *)pb {
    if (!pb) return nil;
    NSData *pngData = [pb dataForType:NSPasteboardTypePNG];
    if (pngData.length > 0) return pngData;
    NSData *tiffData = [pb dataForType:NSPasteboardTypeTIFF];
    if (tiffData.length > 0) {
        NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiffData];
        if (rep) {
            return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        }
    }
    return nil;
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
    if (_destroyed || self.hidden || _overlayDimmed) return NSDragOperationNone;
    NSPasteboard *pb = [sender draggingPasteboard];
    if ([pb canReadObjectForClasses:@[[NSURL class]] options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}]
        || [pb dataForType:NSPasteboardTypePNG] != nil
        || [pb dataForType:NSPasteboardTypeTIFF] != nil) {
        return NSDragOperationCopy;
    }
    return NSDragOperationNone;
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    if (_destroyed || self.hidden || _overlayDimmed) return NO;
    if (self.window && self.window.firstResponder != self) {
        [self.window makeFirstResponder:self];
    }
    NSPasteboard *pb = [sender draggingPasteboard];
    NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[[NSURL class]]
                                               options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    if (urls.count > 0) {
        // Single image drop -> route through image paste/upload pipeline (works on Local & SSH Remote!).
        if (urls.count == 1 && isImageFileURL(urls.firstObject) && _callbacks.on_paste_image) {
            NSData *pngData = [self pngDataFromImageFileURL:urls.firstObject];
            if (pngData.length > 0) {
                _callbacks.on_paste_image(_ctx, (const uint8_t *)pngData.bytes, pngData.length);
                return YES;
            }
        }
        // Non-image file(s) or multi-file drop -> shell-escape POSIX paths into PTY.
        if (_callbacks.on_paste_text) {
            NSMutableArray<NSString *> *parts = [NSMutableArray arrayWithCapacity:urls.count];
            for (NSURL *u in urls) {
                if (u.path.length > 0) {
                    [parts addObject:shellEscapePosixPath(u.path)];
                }
            }
            if (parts.count > 0) {
                NSString *joined = [[parts componentsJoinedByString:@" "] stringByAppendingString:@" "];
                NSData *utf8 = [joined dataUsingEncoding:NSUTF8StringEncoding];
                if (utf8.length > 0) {
                    _callbacks.on_paste_text(_ctx, (const uint8_t *)utf8.bytes, utf8.length);
                    return YES;
                }
            }
        }
    }

    if (_callbacks.on_paste_image) {
        NSData *pngData = [pb dataForType:NSPasteboardTypePNG];
        if (!pngData) {
            NSData *tiffData = [pb dataForType:NSPasteboardTypeTIFF];
            if (tiffData.length > 0) {
                NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiffData];
                pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            }
        }
        if (pngData.length > 0) {
            _callbacks.on_paste_image(_ctx, (const uint8_t *)pngData.bytes, pngData.length);
            return YES;
        }
    }
    return NO;
}

#pragma mark - Clipboard Smart Paste

- (void)performSmartPaste {
    if (_destroyed) return;
    NSPasteboard *pb = [NSPasteboard generalPasteboard];
    if (!pb) return;

    NSArray<NSURL *> *fileUrls = [pb readObjectsForClasses:@[[NSURL class]]
                                                   options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    NSString *text = [pb stringForType:NSPasteboardTypeString];
    BOOL hasImageData = ([pb availableTypeFromArray:@[NSPasteboardTypePNG, NSPasteboardTypeTIFF]] != nil);

    uint8_t action = MC_PASTE_ACTION_NONE;
    if (_callbacks.on_classify_paste) {
        NSData *singleUrlUtf8 = (fileUrls.count == 1 && fileUrls.firstObject.path.length > 0)
            ? [fileUrls.firstObject.path dataUsingEncoding:NSUTF8StringEncoding]
            : nil;
        NSData *textUtf8 = text.length > 0 ? [text dataUsingEncoding:NSUTF8StringEncoding] : nil;
        action = _callbacks.on_classify_paste(
            _ctx,
            (size_t)fileUrls.count,
            singleUrlUtf8 ? (const uint8_t *)singleUrlUtf8.bytes : NULL,
            singleUrlUtf8 ? singleUrlUtf8.length : 0,
            hasImageData ? 1u : 0u,
            textUtf8 ? (const uint8_t *)textUtf8.bytes : NULL,
            textUtf8 ? textUtf8.length : 0
        );
    } else if (fileUrls.count > 0) {
        if (fileUrls.count == 1 && isImageFileURL(fileUrls.firstObject)) {
            action = MC_PASTE_ACTION_IMAGE_FILE;
        } else if (text.length > 0) {
            action = MC_PASTE_ACTION_TEXT;
        }
    } else if (hasImageData) {
        NSString *trimmed = [text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
        if (trimmed.length == 0 || isSingleHttpUrlOrImageFilename(trimmed)) {
            action = MC_PASTE_ACTION_IMAGE_DATA;
        } else if (text.length > 0) {
            action = MC_PASTE_ACTION_TEXT;
        }
    } else if (text.length > 0) {
        action = MC_PASTE_ACTION_TEXT;
    }

    if (action == MC_PASTE_ACTION_IMAGE_FILE && fileUrls.count == 1 && _callbacks.on_paste_image) {
        NSData *pngData = [self pngDataFromImageFileURL:fileUrls.firstObject];
        if (pngData.length > 0) {
            _callbacks.on_paste_image(_ctx, (const uint8_t *)pngData.bytes, pngData.length);
            return;
        }
        // Fall through to text if image file could not be read.
        if (text.length > 0) {
            action = MC_PASTE_ACTION_TEXT;
        }
    }

    if (action == MC_PASTE_ACTION_IMAGE_DATA && _callbacks.on_paste_image) {
        NSData *pngData = [self pngDataFromPasteboard:pb];
        if (pngData.length > 0) {
            _callbacks.on_paste_image(_ctx, (const uint8_t *)pngData.bytes, pngData.length);
            return;
        }
        if (text.length > 0) {
            action = MC_PASTE_ACTION_TEXT;
        }
    }

    if (action == MC_PASTE_ACTION_TEXT && text.length > 0 && _callbacks.on_paste_text) {
        NSData *utf8 = [text dataUsingEncoding:NSUTF8StringEncoding];
        if (utf8.length > 0) {
            _callbacks.on_paste_text(_ctx, (const uint8_t *)utf8.bytes, utf8.length);
        }
    }
}

#pragma mark - Mouse, Selection Auto-Scroll, Hover Links, Trackpad Scroll

- (void)stopAutoScrollTimer {
    if (_autoScrollTimer) {
        [_autoScrollTimer invalidate];
        _autoScrollTimer = nil;
    }
}

- (void)startAutoScrollTimer {
    if (_autoScrollTimer) return;
    __weak ModelCatMetalTerminalView *weakSelf = self;
    _autoScrollTimer = [NSTimer scheduledTimerWithTimeInterval:1.0 / 30.0
                                                       repeats:YES
                                                         block:^(NSTimer * __unused timer) {
        ModelCatMetalTerminalView *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_destroyed || !strongSelf->_isDraggingSelection) {
            [strongSelf stopAutoScrollTimer];
            return;
        }
        NSPoint pt = strongSelf->_lastDragPoint;
        CGFloat h = strongSelf.bounds.size.height;
        int32_t scrollDelta = 0;
        if (pt.y > h) {
            // Dragged above top edge -> scroll up into history
            scrollDelta = (int32_t)fmax(1.0, floor((pt.y - h) / 14.0));
        } else if (pt.y < 0.0) {
            // Dragged below bottom edge -> scroll down toward bottom
            scrollDelta = -(int32_t)fmax(1.0, floor((-pt.y) / 14.0));
        }
        if (scrollDelta != 0) {
            uint32_t col = 0, row = 0;
            uint8_t sideRight = 0;
            [strongSelf pointInView:pt toCol:&col row:&row sideRight:&sideRight];
            if (strongSelf->_callbacks.on_scroll) {
                strongSelf->_callbacks.on_scroll(strongSelf->_ctx, scrollDelta, col, row, 0);
            }
            if (strongSelf->_callbacks.on_mouse_event) {
                strongSelf->_callbacks.on_mouse_event(
                    strongSelf->_ctx, MC_MOUSE_DRAG, MC_MOUSE_BTN_LEFT, col, row, 1, 0, sideRight
                );
            }
        }
    }];
}

- (void)updateHoverAtPoint:(NSPoint)pt flags:(NSEventModifierFlags)flags {
    if (_destroyed || !_callbacks.on_link_hover) return;
    uint32_t col = 0, row = 0;
    [self pointInView:pt toCol:&col row:&row sideRight:NULL];
    uint8_t cmdDown = (flags & NSEventModifierFlagCommand) ? 1u : 0u;
    uint8_t isLink = _callbacks.on_link_hover(_ctx, col, row, cmdDown);
    BOOL nowHover = (isLink != 0);
    if (nowHover != _hoveringLink) {
        _hoveringLink = nowHover;
        if (_hoveringLink) {
            [[NSCursor pointingHandCursor] set];
        } else {
            [[NSCursor IBeamCursor] set];
        }
    }
}

- (void)clearLinkHoverIfNeeded {
    if (_hoveringLink) {
        _hoveringLink = NO;
        if (!_destroyed && _callbacks.on_link_hover) {
            _callbacks.on_link_hover(_ctx, 0, 0, 0);
        }
    }
}

- (BOOL)isEventTargetingSelfCanvas:(NSEvent *)event localPoint:(NSPoint *)outLocalPt {
    if (!self.window) {
        return NO;
    }
    NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
    if (outLocalPt) {
        *outLocalPt = pt;
    }
    if (!NSPointInRect(pt, self.bounds) ||
        [self isPointInCutoutRect:pt] ||
        [self isPointInSplitterPassThroughMargin:pt]) {
        return NO;
    }
    NSView *contentView = self.window.contentView;
    if (!contentView) {
        return NO;
    }
    NSPoint superPt = contentView.superview
        ? [contentView.superview convertPoint:event.locationInWindow fromView:nil]
        : event.locationInWindow;
    NSView *hit = [contentView hitTest:superPt];
    return hit == self;
}

- (void)ensureActiveTerminalCursor {
    NSCursor *desiredCursor = _hoveringLink ? [NSCursor pointingHandCursor] : [NSCursor IBeamCursor];
    if ([NSCursor currentCursor] != desiredCursor) {
        [desiredCursor set];
    }
}

- (void)cursorUpdate:(NSEvent *)event {
    if (_destroyed || self.hidden || _liveResizing || _overlayDimmed) {
        [super cursorUpdate:event];
        return;
    }
    if (![self isEventTargetingSelfCanvas:event localPoint:NULL]) {
        [self clearLinkHoverIfNeeded];
        [super cursorUpdate:event];
        return;
    }
    [self ensureActiveTerminalCursor];
}

- (void)mouseEntered:(NSEvent *)event {
    [super mouseEntered:event];
    if (_destroyed || self.hidden || _liveResizing || _overlayDimmed) return;
    NSPoint pt = NSZeroPoint;
    if (![self isEventTargetingSelfCanvas:event localPoint:&pt]) {
        [self clearLinkHoverIfNeeded];
        return;
    }
    [self updateHoverAtPoint:pt flags:event.modifierFlags];
    [self ensureActiveTerminalCursor];
}

- (void)mouseExited:(NSEvent *)event {
    [super mouseExited:event];
    if (_destroyed || self.hidden || _overlayDimmed) return;
    [self clearLinkHoverIfNeeded];
    if (!_liveResizing && !_overlayDimmed) {
        [[NSCursor arrowCursor] set];
    }
}

- (void)mouseMoved:(NSEvent *)event {
    if (_destroyed || self.hidden || _liveResizing || _overlayDimmed) return;
    NSPoint pt = NSZeroPoint;
    if (![self isEventTargetingSelfCanvas:event localPoint:&pt]) {
        [self clearLinkHoverIfNeeded];
        return;
    }
    [self updateHoverAtPoint:pt flags:event.modifierFlags];
    [self ensureActiveTerminalCursor];
    if (_callbacks.on_mouse_event) {
        uint32_t col = 0, row = 0;
        uint8_t sideRight = 0;
        [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];
        _callbacks.on_mouse_event(
            _ctx,
            MC_MOUSE_MOVE,
            MC_MOUSE_BTN_LEFT,
            col,
            row,
            0,
            modifiersFromEventFlags(event.modifierFlags),
            sideRight
        );
    }
}

- (void)mouseDown:(NSEvent *)event {
    if (_destroyed) return;
    _consumedLinkClick = NO;
    BOOL becameFirstResponder = NO;
    if (self.window && self.window.firstResponder != self) {
        becameFirstResponder = [self.window makeFirstResponder:self];
    }
    if (!becameFirstResponder && _cutoutRects.count > 0 && _callbacks.on_focus) {
        _callbacks.on_focus(_ctx, 1);
    }
    NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
    uint32_t col = 0, row = 0;
    uint8_t sideRight = 0;
    [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];

    // Cmd+Click opens detected URL or file path!
    if ((event.modifierFlags & NSEventModifierFlagCommand) != 0 && event.clickCount == 1) {
        if (_callbacks.on_link_click) {
            _consumedLinkClick = YES;
            _callbacks.on_link_click(_ctx, col, row);
            return;
        }
    }

    _isDraggingSelection = YES;
    _lastDragPoint = pt;

    if (_callbacks.on_mouse_event) {
        uint8_t clicks = (uint8_t)MIN(event.clickCount, 3);
        _callbacks.on_mouse_event(
            _ctx,
            MC_MOUSE_PRESS,
            MC_MOUSE_BTN_LEFT,
            col,
            row,
            clicks,
            modifiersFromEventFlags(event.modifierFlags),
            sideRight
        );
    }
}

- (void)mouseDragged:(NSEvent *)event {
    if (_destroyed || _consumedLinkClick) return;
    NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
    _lastDragPoint = pt;

    if (pt.y > self.bounds.size.height || pt.y < 0.0) {
        [self startAutoScrollTimer];
    } else {
        [self stopAutoScrollTimer];
    }

    if (_callbacks.on_mouse_event) {
        uint32_t col = 0, row = 0;
        uint8_t sideRight = 0;
        [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];
        _callbacks.on_mouse_event(
            _ctx,
            MC_MOUSE_DRAG,
            MC_MOUSE_BTN_LEFT,
            col,
            row,
            1,
            modifiersFromEventFlags(event.modifierFlags),
            sideRight
        );
    }
}

- (void)mouseUp:(NSEvent *)event {
    if (_destroyed) return;
    if (_consumedLinkClick) {
        _consumedLinkClick = NO;
        return;
    }
    _isDraggingSelection = NO;
    [self stopAutoScrollTimer];

    if (_callbacks.on_mouse_event) {
        NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
        uint32_t col = 0, row = 0;
        uint8_t sideRight = 0;
        [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];
        _callbacks.on_mouse_event(
            _ctx,
            MC_MOUSE_RELEASE,
            MC_MOUSE_BTN_LEFT,
            col,
            row,
            1,
            modifiersFromEventFlags(event.modifierFlags),
            sideRight
        );
    }
}

- (void)rightMouseDown:(NSEvent *)event {
    if (_destroyed) return;
    BOOL becameFirstResponder = NO;
    if (self.window && self.window.firstResponder != self) {
        becameFirstResponder = [self.window makeFirstResponder:self];
    }
    if (!becameFirstResponder && _cutoutRects.count > 0 && _callbacks.on_focus) {
        _callbacks.on_focus(_ctx, 1);
    }
    if (_callbacks.on_mouse_event) {
        NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
        uint32_t col = 0, row = 0;
        uint8_t sideRight = 0;
        [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];
        _callbacks.on_mouse_event(
            _ctx,
            MC_MOUSE_PRESS,
            MC_MOUSE_BTN_RIGHT,
            col,
            row,
            1,
            modifiersFromEventFlags(event.modifierFlags),
            sideRight
        );
    }
}

- (void)rightMouseUp:(NSEvent *)event {
    if (_destroyed || !_callbacks.on_mouse_event) return;
    NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
    uint32_t col = 0, row = 0;
    uint8_t sideRight = 0;
    [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];
    _callbacks.on_mouse_event(
        _ctx,
        MC_MOUSE_RELEASE,
        MC_MOUSE_BTN_RIGHT,
        col,
        row,
        1,
        modifiersFromEventFlags(event.modifierFlags),
        sideRight
    );
}

- (void)otherMouseDown:(NSEvent *)event {
    if (_destroyed) return;
    if (_cutoutRects.count > 0 && _callbacks.on_focus) {
        _callbacks.on_focus(_ctx, 1);
    }
    if (!_callbacks.on_mouse_event) return;
    NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
    uint32_t col = 0, row = 0;
    uint8_t sideRight = 0;
    [self pointInView:pt toCol:&col row:&row sideRight:&sideRight];
    _callbacks.on_mouse_event(
        _ctx,
        MC_MOUSE_PRESS,
        MC_MOUSE_BTN_MIDDLE,
        col,
        row,
        1,
        modifiersFromEventFlags(event.modifierFlags),
        sideRight
    );
}

- (void)scrollWheel:(NSEvent *)event {
    if (_destroyed || !_callbacks.on_scroll) return;
    CGFloat dy = event.scrollingDeltaY;
    if (fabs(dy) < 0.001) return;

    int32_t lines = 0;
    if (event.hasPreciseScrollingDeltas) {
        // Trackpad pixel accumulation for smooth native inertia scrolling.
        CGFloat lineStep = _renderer ? fmax(8.0, _renderer.atlas.cellHeightPt * 0.75) : 12.0;
        _scrollPixelAccum += dy;
        lines = (int32_t)trunc(_scrollPixelAccum / lineStep);
        if (lines != 0) {
            _scrollPixelAccum -= (CGFloat)lines * lineStep;
        }
        if (event.phase == NSEventPhaseEnded || event.momentumPhase == NSEventPhaseEnded) {
            _scrollPixelAccum = 0.0;
        }
    } else {
        // Discrete mouse wheel notches.
        lines = (int32_t)round(dy * 3.0);
        if (lines == 0) {
            lines = (dy > 0.0) ? 1 : -1;
        }
    }

    if (lines != 0) {
        NSPoint pt = [self convertPoint:event.locationInWindow fromView:nil];
        uint32_t col = 0, row = 0;
        [self pointInView:pt toCol:&col row:&row sideRight:NULL];
        _callbacks.on_scroll(_ctx, lines, col, row, modifiersFromEventFlags(event.modifierFlags));
    }
}

@end

#pragma mark - C FFI Exports

void *modelcat_metal_view_create(
    void *ns_window_ptr,
    double x,
    double y,
    double w,
    double h,
    double font_size,
    bool is_dark,
    const ModelCatTerminalCallbacks *callbacks,
    void *ctx
) {
    if (![NSThread isMainThread] || !ns_window_ptr) {
        return NULL;
    }
    @autoreleasepool {
        NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
        NSView *contentView = window.contentView;
        if (!contentView) {
            return NULL;
        }
        NSRect frame = NSMakeRect(x, y, fmax(0.0, w), fmax(0.0, h));
        CGFloat scale = window.backingScaleFactor > 0.0
            ? window.backingScaleFactor
            : (NSScreen.mainScreen.backingScaleFactor ?: 2.0);
        ModelCatMetalTerminalView *view = [[ModelCatMetalTerminalView alloc]
            initWithFrame:frame
               fontSizePt:font_size > 0.0 ? font_size : 13.0
             backingScale:scale
                   isDark:is_dark ? YES : NO
                callbacks:callbacks
                      ctx:ctx];
        if (!view) {
            return NULL;
        }
        [contentView addSubview:view positioned:NSWindowAbove relativeTo:nil];
        return (__bridge_retained void *)view;
    }
}

void modelcat_metal_view_destroy(void *view_ptr) {
    if (![NSThread isMainThread] || !view_ptr) {
        return;
    }
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge_transfer ModelCatMetalTerminalView *)view_ptr;
        [view detachAndDestroy];
    }
}

void modelcat_metal_view_set_frame(
    void *view_ptr,
    double x,
    double y,
    double w,
    double h,
    bool visible,
    bool live_resizing
) {
    if (![NSThread isMainThread] || !view_ptr) {
        return;
    }
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        BOOL shouldHide = !visible || w <= 1.0 || h <= 1.0;
        if (shouldHide) {
            [view setLiveResizing:NO];
            [view setOverlayDimmed:NO];
            [view dismissPastePeekNotify:NO];
            if (!view.hidden) {
                [view restoreWebViewFocusIfNeeded];
                view.hidden = YES;
            }
            [view syncFpsHudVisibility];
            // Keep view.frame intact while hidden so warm pooled tabs do not reset grid dims
            // or trigger a spurious resize/redraw when switching back to the same pane size.
            return;
        }
        [view setLiveResizing:(live_resizing ? YES : NO)];
        [view syncLayerBackgroundColor];
        NSRect nextFrame = NSMakeRect(x, y, fmax(0.0, w), fmax(0.0, h));
        if (!NSEqualRects(view.frame, nextFrame)) {
            [view setFrameSuppressingRender:nextFrame];
        }
        if (view.hidden) {
            view.hidden = NO;
            [view syncFpsHudVisibility];
        }
        if (!live_resizing) {
            // Recompute grid cols/rows ONCE and notify Rust `on_resize` if changed.
            // Do not call `renderCurrentFrame` here: `host_native_terminal_sync_layout`
            // (or `on_resize`) performs the single final present on the main thread,
            // eliminating back-to-back `nextDrawable` storms.
            [view recomputeGridAndNotify:YES];
        }
    }
}

void modelcat_metal_view_set_font_size(void *view_ptr, double font_size) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view updateFontSize:font_size];
    }
}

void modelcat_metal_view_set_theme(void *view_ptr, bool is_dark, uint32_t bg_rgba) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view updateThemeDark:(is_dark ? YES : NO) bgRGBA:bg_rgba];
    }
}

void modelcat_metal_view_focus(void *view_ptr) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view focusAppropriateResponder];
    }
}

void modelcat_metal_view_unfocus(void *view_ptr) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view restoreWebViewFocusIfNeeded];
    }
}

bool modelcat_metal_view_update_frame(void *view_ptr, const ModelCatTerminalFrame *frame) {
    if (![NSThread isMainThread] || !view_ptr || !frame) return false;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        return [view applyFrame:frame] ? true : false;
    }
}

void modelcat_metal_view_set_search_open(void *view_ptr, bool open) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view setSearchBarOpen:(open ? YES : NO)];
    }
}

void modelcat_metal_view_set_show_fps(void *view_ptr, bool show) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view setShowFpsHud:(show ? YES : NO)];
    }
}

void modelcat_metal_view_set_shortcuts(
    void *view_ptr,
    const ModelCatShortcutBinding *bindings,
    size_t count
) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view updateCustomShortcuts:bindings count:count];
    }
}

void modelcat_metal_view_set_cutouts(
    void *view_ptr,
    const ModelCatCutoutRect *rects,
    size_t count
) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view setCutoutRects:rects count:count];
    }
}

void modelcat_metal_view_set_overlay_dimmed(void *view_ptr, bool dimmed) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view setOverlayDimmed:(dimmed ? YES : NO)];
    }
}

void modelcat_metal_view_get_grid_size(void *view_ptr, uint32_t *out_cols, uint32_t *out_rows) {
    if (![NSThread isMainThread] || !view_ptr) {
        if (out_cols) *out_cols = 80;
        if (out_rows) *out_rows = 24;
        return;
    }
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view getGridCols:out_cols rows:out_rows];
    }
}

void modelcat_metal_view_trigger_paste(void *view_ptr) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view performSmartPaste];
    }
}

void modelcat_metal_view_show_paste_peek(
    void *view_ptr,
    uint64_t peek_id,
    const uint8_t *image_bytes,
    size_t image_len,
    const uint8_t *title_utf8,
    size_t title_len,
    const uint8_t *meta_utf8,
    size_t meta_len,
    bool is_dark
) {
    if (![NSThread isMainThread] || !view_ptr || !image_bytes || image_len == 0) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        NSData *imgData = [NSData dataWithBytes:image_bytes length:image_len];
        NSString *title = (title_utf8 && title_len > 0)
            ? [[NSString alloc] initWithBytes:title_utf8 length:title_len encoding:NSUTF8StringEncoding]
            : @"";
        NSString *meta = (meta_utf8 && meta_len > 0)
            ? [[NSString alloc] initWithBytes:meta_utf8 length:meta_len encoding:NSUTF8StringEncoding]
            : @"";
        [view showPastePeekWithId:peek_id
                        imageData:imgData
                            title:title ?: @""
                             meta:meta ?: @""
                           isDark:(is_dark ? YES : NO)];
    }
}

void modelcat_metal_view_dismiss_paste_peek(void *view_ptr) {
    if (![NSThread isMainThread] || !view_ptr) return;
    @autoreleasepool {
        ModelCatMetalTerminalView *view = (__bridge ModelCatMetalTerminalView *)view_ptr;
        [view dismissPastePeekNotify:NO];
    }
}

bool modelcat_metal_view_copy_utf8(const uint8_t *utf8, size_t len) {
    if (![NSThread isMainThread] || !utf8 || len == 0) {
        return false;
    }
    @autoreleasepool {
        NSString *text = [[NSString alloc] initWithBytes:utf8 length:len encoding:NSUTF8StringEncoding];
        if (!text) return false;
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        if (!pb) return false;
        [pb clearContents];
        return [pb setString:text forType:NSPasteboardTypeString] ? true : false;
    }
}

double modelcat_metal_window_content_height(void *ns_window_ptr) {
    if (![NSThread isMainThread] || !ns_window_ptr) {
        return 0.0;
    }
    @autoreleasepool {
        NSWindow *window = (__bridge NSWindow *)ns_window_ptr;
        NSView *contentView = window.contentView;
        return contentView ? (double)contentView.bounds.size.height : 0.0;
    }
}

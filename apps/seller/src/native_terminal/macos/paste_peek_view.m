#import "paste_peek_view.h"
#import <QuartzCore/QuartzCore.h>
#import <math.h>

static const NSTimeInterval kPastePeekAutoDismissSec = 7.0;
static const NSTimeInterval kPastePeekLeaveGraceSec = 2.5;
static const CGFloat kPastePeekDefaultWidth = 244.0;
static const CGFloat kPastePeekPadding = 10.0;
static const CGFloat kPastePeekGap = 8.0;
static const CGFloat kPastePeekHeaderHeight = 32.0;
static const CGFloat kPastePeekThumbMinHeight = 76.0;
static const CGFloat kPastePeekThumbMaxHeight = 128.0;
static const CGFloat kPastePeekActionsHeight = 26.0;

@interface ModelCatPastePeekThumbButton : NSButton
@end

@implementation ModelCatPastePeekThumbButton

- (void)resetCursorRects {
    [self addCursorRect:self.bounds cursor:[NSCursor pointingHandCursor]];
}

@end

@implementation ModelCatPastePeekView {
    NSImage *_image;
    BOOL _isDark;
    BOOL _dismissed;
    BOOL _hovered;
    ModelCatPastePeekActionBlock _onAction;

    NSTimer *_dismissTimer;
    NSTrackingArea *_trackingArea;

    NSView *_cardContainer;
    NSTextField *_titleLabel;
    NSTextField *_metaLabel;
    NSButton *_closeButton;
    NSView *_thumbFrame;
    NSImageView *_thumbImageView;
    ModelCatPastePeekThumbButton *_thumbHitButton;
    NSButton *_fullscreenButton;
    NSButton *_drawerButton;
}

- (instancetype)initWithImageData:(NSData *)imageData
                            title:(NSString *)title
                             meta:(NSString *)meta
                           isDark:(BOOL)isDark
                         onAction:(ModelCatPastePeekActionBlock)onAction {
    self = [super initWithFrame:NSMakeRect(0, 0, kPastePeekDefaultWidth, 196.0)];
    if (!self) return nil;

    _image = imageData.length > 0 ? [[NSImage alloc] initWithData:imageData] : nil;
    _isDark = isDark;
    _onAction = [onAction copy];

    self.wantsLayer = YES;
    self.layer.masksToBounds = NO;

    _cardContainer = [[NSView alloc] initWithFrame:self.bounds];
    _cardContainer.wantsLayer = YES;
    _cardContainer.layer.cornerRadius = 10.0;
    _cardContainer.layer.masksToBounds = YES;
    _cardContainer.layer.borderWidth = 1.0;
    [self addSubview:_cardContainer];

    _titleLabel = [NSTextField labelWithString:(title.length > 0 ? title : @"剪贴板图片")];
    _titleLabel.font = [NSFont systemFontOfSize:12.0 weight:NSFontWeightSemibold];
    _titleLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    _titleLabel.maximumNumberOfLines = 1;
    [_cardContainer addSubview:_titleLabel];

    _metaLabel = [NSTextField labelWithString:(meta.length > 0 ? meta : @"剪贴板图片")];
    _metaLabel.font = [NSFont monospacedDigitSystemFontOfSize:11.0 weight:NSFontWeightRegular];
    _metaLabel.lineBreakMode = NSLineBreakByTruncatingTail;
    _metaLabel.maximumNumberOfLines = 1;
    [_cardContainer addSubview:_metaLabel];

    _closeButton = [NSButton buttonWithTitle:@"×" target:self action:@selector(handleCloseClicked:)];
    _closeButton.bordered = NO;
    _closeButton.font = [NSFont systemFontOfSize:15.0 weight:NSFontWeightRegular];
    _closeButton.toolTip = @"关闭预览卡片";
    _closeButton.wantsLayer = YES;
    _closeButton.layer.cornerRadius = 5.0;
    [_cardContainer addSubview:_closeButton];

    _thumbFrame = [[NSView alloc] initWithFrame:NSZeroRect];
    _thumbFrame.wantsLayer = YES;
    _thumbFrame.layer.cornerRadius = 7.0;
    _thumbFrame.layer.masksToBounds = YES;
    _thumbFrame.layer.borderWidth = 1.0;
    [_cardContainer addSubview:_thumbFrame];

    _thumbImageView = [[NSImageView alloc] initWithFrame:NSZeroRect];
    _thumbImageView.image = _image;
    _thumbImageView.imageScaling = NSImageScaleProportionallyDown;
    _thumbImageView.imageAlignment = NSImageAlignCenter;
    _thumbImageView.animates = NO;
    _thumbImageView.wantsLayer = YES;
    _thumbImageView.layer.cornerRadius = 4.0;
    _thumbImageView.layer.masksToBounds = YES;
    [_thumbFrame addSubview:_thumbImageView];

    _thumbHitButton = [[ModelCatPastePeekThumbButton alloc] initWithFrame:NSZeroRect];
    _thumbHitButton.title = @"";
    _thumbHitButton.bordered = NO;
    _thumbHitButton.transparent = YES;
    _thumbHitButton.target = self;
    _thumbHitButton.action = @selector(handleFullscreenClicked:);
    _thumbHitButton.toolTip = @"点击全屏预览";
    [_thumbFrame addSubview:_thumbHitButton];

    _fullscreenButton = [NSButton buttonWithTitle:@"全屏" target:self action:@selector(handleFullscreenClicked:)];
    _fullscreenButton.bordered = NO;
    _fullscreenButton.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium];
    _fullscreenButton.toolTip = @"全屏预览图片";
    _fullscreenButton.wantsLayer = YES;
    _fullscreenButton.layer.cornerRadius = 6.0;
    [_cardContainer addSubview:_fullscreenButton];

    _drawerButton = [NSButton buttonWithTitle:@"产物栏" target:self action:@selector(handleDrawerClicked:)];
    _drawerButton.bordered = NO;
    _drawerButton.font = [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium];
    _drawerButton.toolTip = @"在右侧产物栏中查看";
    _drawerButton.wantsLayer = YES;
    _drawerButton.layer.cornerRadius = 6.0;
    _drawerButton.layer.borderWidth = 1.0;
    [_cardContainer addSubview:_drawerButton];

    [self updateAppearanceDark:isDark];
    [self scheduleDismissAfter:kPastePeekAutoDismissSec];
    return self;
}

- (void)dealloc {
    [self stopDismissTimer];
}

- (BOOL)isFlipped {
    return YES;
}

- (NSSize)preferredSizeForMaxWidth:(CGFloat)maxWidth maxHeight:(CGFloat)maxHeight {
    CGFloat cardW = fmin(kPastePeekDefaultWidth, fmax(168.0, maxWidth));
    CGFloat innerW = fmax(80.0, cardW - kPastePeekPadding * 2.0);

    CGFloat thumbH = 104.0;
    if (_image && _image.size.width > 1.0 && _image.size.height > 1.0) {
        CGFloat aspect = _image.size.height / _image.size.width;
        CGFloat naturalH = round((innerW - 8.0) * aspect) + 8.0;
        thumbH = fmin(kPastePeekThumbMaxHeight, fmax(kPastePeekThumbMinHeight, naturalH));
    }

    CGFloat chromeH = kPastePeekPadding * 2.0 + kPastePeekHeaderHeight + kPastePeekGap * 2.0 + kPastePeekActionsHeight;
    CGFloat totalH = chromeH + thumbH;
    if (maxHeight > 0.0 && totalH > maxHeight) {
        CGFloat availThumb = maxHeight - chromeH;
        if (availThumb < 48.0) {
            // Very short split pane: omit thumbnail gracefully while keeping title + actions usable.
            totalH = kPastePeekPadding * 2.0 + kPastePeekHeaderHeight + kPastePeekGap + kPastePeekActionsHeight;
        } else {
            totalH = chromeH + availThumb;
        }
    }
    return NSMakeSize(cardW, round(totalH));
}

- (void)layout {
    [super layout];
    NSRect b = self.bounds;
    _cardContainer.frame = b;

    CGFloat cardW = b.size.width;
    CGFloat cardH = b.size.height;
    CGFloat innerW = fmax(0.0, cardW - kPastePeekPadding * 2.0);

    // Header row (top-down coordinates because isFlipped == YES)
    CGFloat closeSize = 22.0;
    CGFloat infoW = fmax(0.0, innerW - closeSize - 6.0);
    _titleLabel.frame = NSMakeRect(kPastePeekPadding, kPastePeekPadding, infoW, 16.0);
    _metaLabel.frame = NSMakeRect(kPastePeekPadding, kPastePeekPadding + 17.0, infoW, 15.0);
    _closeButton.frame = NSMakeRect(cardW - kPastePeekPadding - closeSize + 2.0, kPastePeekPadding - 2.0, closeSize, closeSize);

    // Actions row pinned to bottom
    CGFloat actionsY = fmax(kPastePeekPadding + kPastePeekHeaderHeight + kPastePeekGap,
                            cardH - kPastePeekPadding - kPastePeekActionsHeight);
    CGFloat btnGap = 6.0;
    CGFloat btnW = fmax(40.0, floor((innerW - btnGap) * 0.5));
    _fullscreenButton.frame = NSMakeRect(kPastePeekPadding, actionsY, btnW, kPastePeekActionsHeight);
    _drawerButton.frame = NSMakeRect(kPastePeekPadding + btnW + btnGap, actionsY, innerW - btnW - btnGap, kPastePeekActionsHeight);

    // Thumbnail container between header and actions
    CGFloat thumbY = kPastePeekPadding + kPastePeekHeaderHeight + kPastePeekGap;
    CGFloat thumbH = actionsY - kPastePeekGap - thumbY;
    if (thumbH >= 48.0) {
        _thumbFrame.hidden = NO;
        _thumbFrame.frame = NSMakeRect(kPastePeekPadding, thumbY, innerW, thumbH);
        _thumbImageView.frame = NSInsetRect(_thumbFrame.bounds, 4.0, 4.0);
        _thumbHitButton.frame = _thumbFrame.bounds;
    } else {
        _thumbFrame.hidden = YES;
    }
    if (self.window) {
        [self.window invalidateCursorRectsForView:self];
    }
}

- (void)resetCursorRects {
    [super resetCursorRects];
    NSRect b = self.bounds;
    if (NSIsEmptyRect(b)) return;
    if (_thumbFrame && !_thumbFrame.hidden) {
        NSRect thumb = NSIntersectionRect(b, _thumbFrame.frame);
        if (!NSIsEmptyRect(thumb)) {
            if (thumb.origin.x > b.origin.x) {
                [self addCursorRect:NSMakeRect(b.origin.x, b.origin.y, thumb.origin.x - b.origin.x, b.size.height)
                             cursor:[NSCursor arrowCursor]];
            }
            CGFloat tMaxX = NSMaxX(thumb);
            CGFloat bMaxX = NSMaxX(b);
            if (bMaxX > tMaxX) {
                [self addCursorRect:NSMakeRect(tMaxX, b.origin.y, bMaxX - tMaxX, b.size.height)
                             cursor:[NSCursor arrowCursor]];
            }
            if (thumb.origin.y > b.origin.y) {
                [self addCursorRect:NSMakeRect(thumb.origin.x, b.origin.y, thumb.size.width, thumb.origin.y - b.origin.y)
                             cursor:[NSCursor arrowCursor]];
            }
            CGFloat tMaxY = NSMaxY(thumb);
            CGFloat bMaxY = NSMaxY(b);
            if (bMaxY > tMaxY) {
                [self addCursorRect:NSMakeRect(thumb.origin.x, tMaxY, thumb.size.width, bMaxY - tMaxY)
                             cursor:[NSCursor arrowCursor]];
            }
            return;
        }
    }
    [self addCursorRect:b cursor:[NSCursor arrowCursor]];
}

- (void)updateAppearanceDark:(BOOL)isDark {
    _isDark = isDark;
    NSAppearance *appearance = [NSAppearance appearanceNamed:isDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    self.appearance = appearance;

    NSColor *surface = isDark
        ? [NSColor colorWithRed:0.125 green:0.133 blue:0.149 alpha:0.97]
        : [NSColor colorWithRed:0.996 green:0.996 blue:1.000 alpha:0.98];
    NSColor *subtle = isDark
        ? [NSColor colorWithRed:0.086 green:0.094 blue:0.106 alpha:1.0]
        : [NSColor colorWithRed:0.945 green:0.953 blue:0.965 alpha:1.0];
    NSColor *border = isDark
        ? [NSColor colorWithWhite:1.0 alpha:0.14]
        : [NSColor colorWithWhite:0.0 alpha:0.12];
    NSColor *divider = isDark
        ? [NSColor colorWithWhite:1.0 alpha:0.09]
        : [NSColor colorWithWhite:0.0 alpha:0.08];
    NSColor *ink = isDark
        ? [NSColor colorWithWhite:0.94 alpha:1.0]
        : [NSColor colorWithWhite:0.11 alpha:1.0];
    NSColor *muted = isDark
        ? [NSColor colorWithWhite:0.64 alpha:1.0]
        : [NSColor colorWithWhite:0.43 alpha:1.0];
    NSColor *primaryBg = isDark
        ? [NSColor colorWithRed:0.231 green:0.510 blue:0.965 alpha:1.0]
        : [NSColor colorWithRed:0.145 green:0.388 blue:0.922 alpha:1.0];

    self.layer.shadowColor = [NSColor blackColor].CGColor;
    self.layer.shadowOpacity = isDark ? 0.42f : 0.16f;
    self.layer.shadowRadius = 14.0;
    self.layer.shadowOffset = NSMakeSize(0.0, -4.0);

    _cardContainer.layer.backgroundColor = surface.CGColor;
    _cardContainer.layer.borderColor = border.CGColor;

    _titleLabel.textColor = ink;
    _metaLabel.textColor = muted;
    _closeButton.contentTintColor = muted;

    _thumbFrame.layer.backgroundColor = subtle.CGColor;
    _thumbFrame.layer.borderColor = divider.CGColor;

    _fullscreenButton.layer.backgroundColor = primaryBg.CGColor;
    _fullscreenButton.attributedTitle = [[NSAttributedString alloc]
        initWithString:@"全屏"
            attributes:@{
                NSFontAttributeName: [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium],
                NSForegroundColorAttributeName: [NSColor whiteColor],
            }];

    _drawerButton.layer.backgroundColor = subtle.CGColor;
    _drawerButton.layer.borderColor = border.CGColor;
    _drawerButton.attributedTitle = [[NSAttributedString alloc]
        initWithString:@"产物栏"
            attributes:@{
                NSFontAttributeName: [NSFont systemFontOfSize:11.5 weight:NSFontWeightMedium],
                NSForegroundColorAttributeName: ink,
            }];
}

#pragma mark - Hover & Auto-Dismiss Timer

- (void)stopDismissTimer {
    if (_dismissTimer) {
        [_dismissTimer invalidate];
        _dismissTimer = nil;
    }
}

- (void)scheduleDismissAfter:(NSTimeInterval)seconds {
    [self stopDismissTimer];
    if (_dismissed || _hovered) return;
    __weak ModelCatPastePeekView *weakSelf = self;
    _dismissTimer = [NSTimer scheduledTimerWithTimeInterval:seconds
                                                    repeats:NO
                                                      block:^(NSTimer * __unused timer) {
        ModelCatPastePeekView *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_dismissed || strongSelf->_hovered) return;
        [strongSelf invalidateAndDismissNotify:YES];
    }];
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (_trackingArea) {
        [self removeTrackingArea:_trackingArea];
        _trackingArea = nil;
    }
    if (_dismissed) return;
    NSTrackingAreaOptions opts = NSTrackingMouseEnteredAndExited
        | NSTrackingActiveInKeyWindow
        | NSTrackingInVisibleRect;
    _trackingArea = [[NSTrackingArea alloc] initWithRect:self.bounds options:opts owner:self userInfo:nil];
    [self addTrackingArea:_trackingArea];
}

- (void)mouseEntered:(NSEvent * __unused)event {
    if (_dismissed) return;
    _hovered = YES;
    [self stopDismissTimer];
}

- (void)mouseExited:(NSEvent * __unused)event {
    if (_dismissed) return;
    _hovered = NO;
    [self scheduleDismissAfter:kPastePeekLeaveGraceSec];
}

#pragma mark - Swallow Mouse/Scroll Events (Never Pass Through to Metal Terminal)

- (void)mouseDown:(NSEvent * __unused)event {}
- (void)mouseUp:(NSEvent * __unused)event {}
- (void)mouseDragged:(NSEvent * __unused)event {}
- (void)mouseMoved:(NSEvent * __unused)event {}
- (void)rightMouseDown:(NSEvent * __unused)event {}
- (void)rightMouseUp:(NSEvent * __unused)event {}
- (void)otherMouseDown:(NSEvent * __unused)event {}
- (void)otherMouseUp:(NSEvent * __unused)event {}
- (void)scrollWheel:(NSEvent * __unused)event {}

#pragma mark - Actions & Teardown

- (void)triggerActionAndDismiss:(NSString *)action {
    if (_dismissed) return;
    _dismissed = YES;
    [self stopDismissTimer];
    if (_trackingArea) {
        [self removeTrackingArea:_trackingArea];
        _trackingArea = nil;
    }
    ModelCatPastePeekActionBlock cb = _onAction;
    _onAction = nil;
    [self removeFromSuperview];
    if (cb && action.length > 0) {
        cb(action);
    }
}

- (void)handleFullscreenClicked:(id __unused)sender {
    [self triggerActionAndDismiss:@"fullscreen"];
}

- (void)handleDrawerClicked:(id __unused)sender {
    [self triggerActionAndDismiss:@"drawer"];
}

- (void)handleCloseClicked:(id __unused)sender {
    [self triggerActionAndDismiss:@"dismiss"];
}

- (void)invalidateAndDismissNotify:(BOOL)notify {
    if (_dismissed) return;
    _dismissed = YES;
    [self stopDismissTimer];
    if (_trackingArea) {
        [self removeTrackingArea:_trackingArea];
        _trackingArea = nil;
    }
    ModelCatPastePeekActionBlock cb = _onAction;
    _onAction = nil;
    [self removeFromSuperview];
    if (notify && cb) {
        cb(@"dismiss");
    }
}

@end

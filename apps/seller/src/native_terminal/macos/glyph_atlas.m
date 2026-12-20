#import "glyph_atlas.h"
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <math.h>
#import <string.h>

static const NSUInteger kAlphaAtlasSize = 2048;
static const NSUInteger kColorAtlasSize = 1024;
static const NSUInteger kGlyphPaddingPx = 2;

@interface MCGlyphBox : NSObject
@property (nonatomic) MCGlyphEntry entry;
@end

@implementation MCGlyphBox
@end

@interface MCGlyphAtlas () {
    id<MTLDevice> _device;
    id<MTLTexture> _alphaTexture;
    id<MTLTexture> _colorTexture;
    uint64_t _generation;

    CTFontRef _fontRegular;
    CTFontRef _fontBold;
    CTFontRef _fontItalic;
    CTFontRef _fontBoldItalic;

    NSMutableDictionary<NSString *, MCGlyphBox *> *_cache;

    NSUInteger _alphaCursorX;
    NSUInteger _alphaCursorY;
    NSUInteger _alphaRowHeight;

    NSUInteger _colorCursorX;
    NSUInteger _colorCursorY;
    NSUInteger _colorRowHeight;
}
@end

static CTFontRef createMonospaceFont(CGFloat sizePx, NSFontWeight weight, BOOL italic) {
    NSFont *nsFont = nil;
    if (@available(macOS 10.15, *)) {
        nsFont = [NSFont monospacedSystemFontOfSize:sizePx weight:weight];
    }
    if (!nsFont) {
        NSString *name = (weight >= NSFontWeightSemibold) ? @"Menlo-Bold" : @"Menlo-Regular";
        nsFont = [NSFont fontWithName:name size:sizePx];
    }
    if (!nsFont) {
        nsFont = [NSFont userFixedPitchFontOfSize:sizePx] ?: [NSFont systemFontOfSize:sizePx];
    }
    if (italic) {
        NSFontDescriptor *desc = [nsFont.fontDescriptor fontDescriptorWithSymbolicTraits:NSFontDescriptorTraitItalic];
        NSFont *italicFont = [NSFont fontWithDescriptor:desc size:sizePx];
        if (italicFont) {
            nsFont = italicFont;
        }
    }

    // Attach cascade fallback list: PingFang SC -> Hiragino Sans -> Apple Symbols -> Apple Color Emoji
    NSArray<NSString *> *fallbacks = @[
        @"PingFangSC-Regular",
        @"HiraginoSans-W3",
        @"AppleSymbols",
        @"AppleColorEmoji",
    ];
    NSMutableArray<NSFontDescriptor *> *cascade = [NSMutableArray arrayWithCapacity:fallbacks.count];
    for (NSString *fname in fallbacks) {
        NSFontDescriptor *fd = [NSFontDescriptor fontDescriptorWithName:fname size:sizePx];
        if (fd) {
            [cascade addObject:fd];
        }
    }
    NSFontDescriptor *baseDesc = nsFont.fontDescriptor;
    NSFontDescriptor *withCascade = [baseDesc fontDescriptorByAddingAttributes:@{
        NSFontCascadeListAttribute: cascade,
    }];
    CTFontRef ctFont = CTFontCreateWithFontDescriptor((__bridge CTFontDescriptorRef)withCascade, sizePx, NULL);
    if (!ctFont) {
        ctFont = (__bridge_retained CTFontRef)nsFont;
    }
    return ctFont;
}

static BOOL isLikelyEmojiString(NSString *text) {
    if (text.length == 0) return NO;
    // Check for variation selector-16 (emoji presentation) or ZWJ.
    for (NSUInteger i = 0; i < text.length; i++) {
        unichar u = [text characterAtIndex:i];
        if (u == 0xFE0F || u == 0x200D) {
            return YES;
        }
    }
    uint32_t cp = 0;
    if (text.length >= 2 && CFStringIsSurrogateHighCharacter([text characterAtIndex:0]) &&
        CFStringIsSurrogateLowCharacter([text characterAtIndex:1])) {
        cp = CFStringGetLongCharacterForSurrogatePair([text characterAtIndex:0], [text characterAtIndex:1]);
    } else {
        cp = [text characterAtIndex:0];
    }
    if ((cp >= 0x1F300 && cp <= 0x1FAFF) || (cp >= 0x1F1E6 && cp <= 0x1F1FF)) {
        return YES;
    }
    return NO;
}

@implementation MCGlyphAtlas

- (nullable instancetype)initWithDevice:(id<MTLDevice>)device
                             fontSizePt:(CGFloat)fontSizePt
                           backingScale:(CGFloat)backingScale {
    self = [super init];
    if (!self) return nil;
    _device = device;
    _cache = [NSMutableDictionary dictionaryWithCapacity:1024];

    if (![self allocateTextures]) {
        return nil;
    }
    [self updateFontSizePt:fontSizePt backingScale:backingScale];
    return self;
}

- (void)dealloc {
    [self releaseFonts];
}

- (void)releaseFonts {
    if (_fontRegular) { CFRelease(_fontRegular); _fontRegular = NULL; }
    if (_fontBold) { CFRelease(_fontBold); _fontBold = NULL; }
    if (_fontItalic) { CFRelease(_fontItalic); _fontItalic = NULL; }
    if (_fontBoldItalic) { CFRelease(_fontBoldItalic); _fontBoldItalic = NULL; }
}

- (BOOL)allocateFreshTextures {
    MTLTextureDescriptor *alphaDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm
                                                                                         width:kAlphaAtlasSize
                                                                                        height:kAlphaAtlasSize
                                                                                     mipmapped:NO];
    alphaDesc.usage = MTLTextureUsageShaderRead;
#if TARGET_CPU_ARM64
    alphaDesc.storageMode = MTLStorageModeShared;
#else
    alphaDesc.storageMode = MTLStorageModeManaged;
#endif
    id<MTLTexture> nextAlpha = [_device newTextureWithDescriptor:alphaDesc];
    if (!nextAlpha) return NO;

    MTLTextureDescriptor *colorDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                         width:kColorAtlasSize
                                                                                        height:kColorAtlasSize
                                                                                     mipmapped:NO];
    colorDesc.usage = MTLTextureUsageShaderRead;
#if TARGET_CPU_ARM64
    colorDesc.storageMode = MTLStorageModeShared;
#else
    colorDesc.storageMode = MTLStorageModeManaged;
#endif
    id<MTLTexture> nextColor = [_device newTextureWithDescriptor:colorDesc];
    if (!nextColor) return NO;

    // Zero-initialize fresh textures before swapping so in-flight GPU command buffers
    // continue reading the previously retained textures without mid-frame corruption.
    size_t alphaBytes = kAlphaAtlasSize * kAlphaAtlasSize;
    void *zerosA = calloc(1, alphaBytes);
    if (zerosA) {
        [nextAlpha replaceRegion:MTLRegionMake2D(0, 0, kAlphaAtlasSize, kAlphaAtlasSize)
                     mipmapLevel:0
                       withBytes:zerosA
                     bytesPerRow:kAlphaAtlasSize];
        free(zerosA);
    }

    size_t colorBytes = kColorAtlasSize * kColorAtlasSize * 4;
    void *zerosC = calloc(1, colorBytes);
    if (zerosC) {
        [nextColor replaceRegion:MTLRegionMake2D(0, 0, kColorAtlasSize, kColorAtlasSize)
                     mipmapLevel:0
                       withBytes:zerosC
                     bytesPerRow:kColorAtlasSize * 4];
        free(zerosC);
    }

    _alphaTexture = nextAlpha;
    _colorTexture = nextColor;
    return YES;
}

- (BOOL)allocateTextures {
    if (![self allocateFreshTextures]) {
        return NO;
    }
    [self resetAtlasesKeepFreshTextures];
    return YES;
}

- (void)resetAtlasesKeepFreshTextures {
    [_cache removeAllObjects];
    _alphaCursorX = kGlyphPaddingPx;
    _alphaCursorY = kGlyphPaddingPx;
    _alphaRowHeight = 0;

    _colorCursorX = kGlyphPaddingPx;
    _colorCursorY = kGlyphPaddingPx;
    _colorRowHeight = 0;
    _generation += 1;
}

- (void)resetAtlases {
    // Allocate brand-new MTLTextures so any in-flight GPU frame still referencing the old
    // textures renders cleanly, and bump `_generation` so MCMetalRenderer can rebuild the
    // current frame's glyph list cleanly if an eviction occurred mid-frame.
    if ([self allocateFreshTextures]) {
        [self resetAtlasesKeepFreshTextures];
        return;
    }
    // Fallback if texture allocation fails under extreme memory pressure.
    [self resetAtlasesKeepFreshTextures];
    size_t alphaBytes = kAlphaAtlasSize * kAlphaAtlasSize;
    void *zerosA = calloc(1, alphaBytes);
    if (zerosA) {
        [_alphaTexture replaceRegion:MTLRegionMake2D(0, 0, kAlphaAtlasSize, kAlphaAtlasSize)
                         mipmapLevel:0
                           withBytes:zerosA
                         bytesPerRow:kAlphaAtlasSize];
        free(zerosA);
    }
    size_t colorBytes = kColorAtlasSize * kColorAtlasSize * 4;
    void *zerosC = calloc(1, colorBytes);
    if (zerosC) {
        [_colorTexture replaceRegion:MTLRegionMake2D(0, 0, kColorAtlasSize, kColorAtlasSize)
                         mipmapLevel:0
                           withBytes:zerosC
                         bytesPerRow:kColorAtlasSize * 4];
        free(zerosC);
    }
}

- (void)updateFontSizePt:(CGFloat)fontSizePt backingScale:(CGFloat)backingScale {
    CGFloat clampedSize = fmax(9.0, fmin(36.0, fontSizePt));
    CGFloat clampedScale = fmax(1.0, fmin(4.0, backingScale));
    if (fabs(clampedSize - _fontSizePt) < 0.01 && fabs(clampedScale - _backingScale) < 0.01 && _fontRegular != NULL) {
        return;
    }

    _fontSizePt = clampedSize;
    _backingScale = clampedScale;
    CGFloat fontSizePx = clampedSize * clampedScale;

    [self releaseFonts];
    _fontRegular = createMonospaceFont(fontSizePx, NSFontWeightRegular, NO);
    _fontBold = createMonospaceFont(fontSizePx, NSFontWeightSemibold, NO);
    _fontItalic = createMonospaceFont(fontSizePx, NSFontWeightRegular, YES);
    _fontBoldItalic = createMonospaceFont(fontSizePx, NSFontWeightSemibold, YES);

    // Measure advance of 'M' and vertical line metrics in pixels.
    UniChar sample = 'M';
    CGGlyph glyph = 0;
    CGFloat advancePx = ceil(fontSizePx * 0.6);
    if (CTFontGetGlyphsForCharacters(_fontRegular, &sample, &glyph, 1)) {
        CGSize adv = CGSizeZero;
        CTFontGetAdvancesForGlyphs(_fontRegular, kCTFontOrientationHorizontal, &glyph, &adv, 1);
        if (adv.width > 1.0) {
            advancePx = ceil(adv.width);
        }
    }

    CGFloat ascent = CTFontGetAscent(_fontRegular);
    CGFloat descent = CTFontGetDescent(_fontRegular);
    CGFloat leading = CTFontGetLeading(_fontRegular);
    CGFloat rawHeight = ascent + descent + fmax(leading, 0.0);
    CGFloat lineHeightPx = ceil(rawHeight * 1.18);
    CGFloat extraLeading = fmax(0.0, lineHeightPx - (ascent + descent));

    _cellWidthPx = fmax(4.0, advancePx);
    _cellHeightPx = fmax(8.0, lineHeightPx);
    _cellWidthPt = _cellWidthPx / _backingScale;
    _cellHeightPt = _cellHeightPx / _backingScale;
    _baselinePx = floor(descent + extraLeading * 0.5);
    _underlinePosPx = fmax(1.0, floor(_baselinePx - fmax(1.0, round(1.5 * _backingScale))));
    _underlineThicknessPx = fmax(1.0, round(1.0 * _backingScale));

    [self resetAtlases];
}

- (CTFontRef)fontForStyle:(uint8_t)styleFlags {
    BOOL bold = (styleFlags & 1u) != 0;
    BOOL italic = (styleFlags & 2u) != 0;
    if (bold && italic) return _fontBoldItalic;
    if (bold) return _fontBold;
    if (italic) return _fontItalic;
    return _fontRegular;
}

- (MCGlyphEntry)glyphForText:(NSString *)text
                       style:(uint8_t)styleFlags
                      isWide:(BOOL)isWide {
    MCGlyphEntry empty = {0};
    empty.isEmpty = YES;
    if (text.length == 0 || [text isEqualToString:@" "]) {
        return empty;
    }

    NSString *key = [NSString stringWithFormat:@"%u:%u:%@", (unsigned)styleFlags, (unsigned)(isWide ? 1 : 0), text];
    MCGlyphBox *cached = _cache[key];
    if (cached) {
        return cached.entry;
    }

    MCGlyphEntry entry = [self rasterizeText:text style:styleFlags isWide:isWide];
    MCGlyphBox *box = [[MCGlyphBox alloc] init];
    box.entry = entry;
    _cache[key] = box;
    return entry;
}

- (MCGlyphEntry)rasterizeText:(NSString *)text
                        style:(uint8_t)styleFlags
                       isWide:(BOOL)isWide {
    MCGlyphEntry empty = {0};
    empty.isEmpty = YES;

    CTFontRef baseFont = [self fontForStyle:styleFlags];
    if (!baseFont) return empty;

    // Resolve actual font for this string to detect color emoji glyphs.
    CTFontRef runFont = CTFontCreateForString(baseFont, (__bridge CFStringRef)text, CFRangeMake(0, (CFIndex)text.length));
    BOOL isColor = NO;
    if (runFont) {
        CTFontSymbolicTraits traits = CTFontGetSymbolicTraits(runFont);
        if ((traits & kCTFontColorGlyphsTrait) != 0) {
            isColor = YES;
        }
        CFRelease(runFont);
    }
    if (!isColor && isLikelyEmojiString(text)) {
        isColor = YES;
    }

    CGFloat targetW = ceil(_cellWidthPx * (isWide ? 2.0 : 1.0));
    CGFloat padX = ceil(_cellWidthPx * 0.25);
    NSUInteger bmpW = (NSUInteger)fmin(512.0, fmax(4.0, targetW + padX * 2.0));
    NSUInteger bmpH = (NSUInteger)fmin(512.0, fmax(4.0, ceil(_cellHeightPx + 4.0)));

    NSDictionary *attrs = @{
        (__bridge id)kCTFontAttributeName: (__bridge id)baseFont,
        (__bridge id)kCTForegroundColorAttributeName: (__bridge id)CGColorGetConstantColor(kCGColorWhite),
    };
    NSAttributedString *attrStr = [[NSAttributedString alloc] initWithString:text attributes:attrs];
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attrStr);
    if (!line) return empty;

    // Measure typographic width so wide emoji / CJK glyphs scale cleanly into their cell box.
    CGFloat typographicW = (CGFloat)CTLineGetTypographicBounds(line, NULL, NULL, NULL);
    CGFloat drawScale = 1.0;
    if (isColor && typographicW > targetW * 1.05) {
        drawScale = (targetW * 0.96) / typographicW;
    } else if (isWide && typographicW > targetW * 1.15) {
        drawScale = targetW / typographicW;
    }

    CGFloat drawX = padX;
    if (isColor) {
        CGFloat scaledW = typographicW * drawScale;
        drawX = padX + fmax(0.0, (targetW - scaledW) * 0.5);
    }

    if (isColor) {
        size_t bytesPerRow = bmpW * 4;
        uint8_t *pixels = (uint8_t *)calloc(bmpH, bytesPerRow);
        if (!pixels) {
            CFRelease(line);
            return empty;
        }
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGBitmapInfo info = (CGBitmapInfo)(kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst);
        CGContextRef ctx = CGBitmapContextCreate(pixels, bmpW, bmpH, 8, bytesPerRow, cs, info);
        CGColorSpaceRelease(cs);
        if (!ctx) {
            free(pixels);
            CFRelease(line);
            return empty;
        }

        CGContextSetAllowsAntialiasing(ctx, true);
        CGContextSetShouldAntialias(ctx, true);
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGContextSaveGState(ctx);
        CGContextTranslateCTM(ctx, drawX, _baselinePx + 2.0);
        if (drawScale < 0.999) {
            CGContextScaleCTM(ctx, drawScale, drawScale);
        }
        CGContextSetTextPosition(ctx, 0.0, 0.0);
        CTLineDraw(line, ctx);
        CGContextRestoreGState(ctx);
        CGContextRelease(ctx);
        CFRelease(line);

        // Allocate space in color atlas (reset if full).
        if (_colorCursorX + bmpW + kGlyphPaddingPx > kColorAtlasSize) {
            _colorCursorX = kGlyphPaddingPx;
            _colorCursorY += _colorRowHeight + kGlyphPaddingPx;
            _colorRowHeight = 0;
        }
        if (_colorCursorY + bmpH + kGlyphPaddingPx > kColorAtlasSize) {
            [self resetAtlases];
        }

        NSUInteger dstX = _colorCursorX;
        NSUInteger dstY = _colorCursorY;
        _colorCursorX += bmpW + kGlyphPaddingPx;
        if (bmpH > _colorRowHeight) _colorRowHeight = bmpH;

        [_colorTexture replaceRegion:MTLRegionMake2D(dstX, dstY, bmpW, bmpH)
                         mipmapLevel:0
                           withBytes:pixels
                         bytesPerRow:bytesPerRow];
        free(pixels);

        MCGlyphEntry entry;
        entry.uvX = (float)dstX / (float)kColorAtlasSize;
        entry.uvY = (float)dstY / (float)kColorAtlasSize;
        entry.uvW = (float)bmpW / (float)kColorAtlasSize;
        entry.uvH = (float)bmpH / (float)kColorAtlasSize;
        entry.widthPx = (float)bmpW;
        entry.heightPx = (float)bmpH;
        entry.offsetXPx = -(float)padX;
        entry.offsetYPx = -2.0f;
        entry.isColor = YES;
        entry.isEmpty = NO;
        return entry;
    } else {
        size_t bytesPerRow = bmpW;
        uint8_t *pixels = (uint8_t *)calloc(bmpH, bytesPerRow);
        if (!pixels) {
            CFRelease(line);
            return empty;
        }
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceGray();
        CGContextRef ctx = CGBitmapContextCreate(pixels, bmpW, bmpH, 8, bytesPerRow, cs, (CGBitmapInfo)kCGImageAlphaNone);
        CGColorSpaceRelease(cs);
        if (!ctx) {
            free(pixels);
            CFRelease(line);
            return empty;
        }

        CGContextSetAllowsAntialiasing(ctx, true);
        CGContextSetShouldAntialias(ctx, true);
        CGContextSetAllowsFontSmoothing(ctx, true);
        CGContextSetShouldSmoothFonts(ctx, true);
        CGContextSetAllowsFontSubpixelPositioning(ctx, true);
        CGContextSetShouldSubpixelPositionFonts(ctx, true);
        CGContextSetGrayFillColor(ctx, 1.0, 1.0);

        CGContextSaveGState(ctx);
        CGContextTranslateCTM(ctx, drawX, _baselinePx + 2.0);
        if (drawScale < 0.999) {
            CGContextScaleCTM(ctx, drawScale, drawScale);
        }
        CGContextSetTextPosition(ctx, 0.0, 0.0);
        CTLineDraw(line, ctx);
        CGContextRestoreGState(ctx);
        CGContextRelease(ctx);
        CFRelease(line);

        if (_alphaCursorX + bmpW + kGlyphPaddingPx > kAlphaAtlasSize) {
            _alphaCursorX = kGlyphPaddingPx;
            _alphaCursorY += _alphaRowHeight + kGlyphPaddingPx;
            _alphaRowHeight = 0;
        }
        if (_alphaCursorY + bmpH + kGlyphPaddingPx > kAlphaAtlasSize) {
            [self resetAtlases];
        }

        NSUInteger dstX = _alphaCursorX;
        NSUInteger dstY = _alphaCursorY;
        _alphaCursorX += bmpW + kGlyphPaddingPx;
        if (bmpH > _alphaRowHeight) _alphaRowHeight = bmpH;

        [_alphaTexture replaceRegion:MTLRegionMake2D(dstX, dstY, bmpW, bmpH)
                         mipmapLevel:0
                           withBytes:pixels
                         bytesPerRow:bytesPerRow];
        free(pixels);

        MCGlyphEntry entry;
        entry.uvX = (float)dstX / (float)kAlphaAtlasSize;
        entry.uvY = (float)dstY / (float)kAlphaAtlasSize;
        entry.uvW = (float)bmpW / (float)kAlphaAtlasSize;
        entry.uvH = (float)bmpH / (float)kAlphaAtlasSize;
        entry.widthPx = (float)bmpW;
        entry.heightPx = (float)bmpH;
        entry.offsetXPx = -(float)padX;
        entry.offsetYPx = -2.0f;
        entry.isColor = NO;
        entry.isEmpty = NO;
        return entry;
    }
}

@end

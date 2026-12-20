#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <CoreText/CoreText.h>

NS_ASSUME_NONNULL_BEGIN

typedef struct {
    float uvX;
    float uvY;
    float uvW;
    float uvH;
    float widthPx;
    float heightPx;
    float offsetXPx;
    float offsetYPx;
    BOOL isColor;
    BOOL isEmpty;
} MCGlyphEntry;

@interface MCGlyphAtlas : NSObject

@property (nonatomic, readonly) id<MTLTexture> alphaTexture;
@property (nonatomic, readonly) id<MTLTexture> colorTexture;
@property (nonatomic, readonly) uint64_t generation;
@property (nonatomic, readonly) CGFloat fontSizePt;
@property (nonatomic, readonly) CGFloat backingScale;
@property (nonatomic, readonly) CGFloat cellWidthPt;
@property (nonatomic, readonly) CGFloat cellHeightPt;
@property (nonatomic, readonly) CGFloat cellWidthPx;
@property (nonatomic, readonly) CGFloat cellHeightPx;
@property (nonatomic, readonly) CGFloat baselinePx;
@property (nonatomic, readonly) CGFloat underlinePosPx;
@property (nonatomic, readonly) CGFloat underlineThicknessPx;

- (nullable instancetype)initWithDevice:(id<MTLDevice>)device
                             fontSizePt:(CGFloat)fontSizePt
                           backingScale:(CGFloat)backingScale;

- (void)updateFontSizePt:(CGFloat)fontSizePt backingScale:(CGFloat)backingScale;

- (MCGlyphEntry)glyphForText:(NSString *)text
                       style:(uint8_t)styleFlags
                      isWide:(BOOL)isWide;

@end

NS_ASSUME_NONNULL_END

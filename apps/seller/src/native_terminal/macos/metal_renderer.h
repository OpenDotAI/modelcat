#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#import "glyph_atlas.h"
#import "metal_terminal_bridge.h"

NS_ASSUME_NONNULL_BEGIN

@interface MCMetalRenderer : NSObject

@property (nonatomic, readonly, nullable) id<MTLDevice> device;
@property (nonatomic, readonly, nullable) MCGlyphAtlas *atlas;
@property (nonatomic, readonly) CGFloat paddingLeftPt;
@property (nonatomic, readonly) CGFloat paddingTopPt;
@property (nonatomic, readonly) CGFloat paddingRightPt;
@property (nonatomic, readonly) CGFloat paddingBottomPt;

- (nullable instancetype)initWithLayer:(CAMetalLayer *)layer
                            fontSizePt:(CGFloat)fontSizePt
                          backingScale:(CGFloat)backingScale;

- (void)updateFontSizePt:(CGFloat)fontSizePt backingScale:(CGFloat)backingScale;

- (BOOL)renderFrame:(const ModelCatTerminalFrame *)frame
            toLayer:(CAMetalLayer *)layer
         markedText:(nullable NSString *)markedText
   markedSelectedAt:(NSRange)markedSelectedRange
        viewportPts:(CGSize)viewportPts
       backingScale:(CGFloat)backingScale;

@end

NS_ASSUME_NONNULL_END

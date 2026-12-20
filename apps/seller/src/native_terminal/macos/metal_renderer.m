#import "metal_renderer.h"
#import <simd/simd.h>
#import <math.h>
#import <stdatomic.h>
#import <stdlib.h>
#import <string.h>

typedef struct {
    simd_float2 viewportSize;
} MCUniforms;

typedef struct {
    simd_float4 rect;  // x, y, w, h in top-left pixel coordinates
    simd_float4 color; // r, g, b, a (0..1)
} MCQuadInstance;

typedef struct {
    simd_float4 rect;   // x, y, w, h in top-left pixel coordinates
    simd_float4 uvRect; // u, v, uw, vh
    simd_float4 color;  // r, g, b, a (0..1)
    uint32_t atlasKind; // 0 = R8Unorm alpha atlas, 1 = BGRA8Unorm color emoji atlas
    uint32_t _pad[3];
} MCGlyphInstance;

// Runtime-compiled Metal Shading Language source (zero Xcode dependency).
static NSString *const kMetalTerminalShaders = @"\
#include <metal_stdlib>\n\
using namespace metal;\n\
\n\
struct Uniforms {\n\
    float2 viewportSize;\n\
};\n\
\n\
struct QuadInstance {\n\
    float4 rect;\n\
    float4 color;\n\
};\n\
\n\
struct GlyphInstance {\n\
    float4 rect;\n\
    float4 uvRect;\n\
    float4 color;\n\
    uint atlasKind;\n\
    uint _pad0;\n\
    uint _pad1;\n\
    uint _pad2;\n\
};\n\
\n\
struct QuadOut {\n\
    float4 position [[position]];\n\
    float4 color;\n\
};\n\
\n\
struct GlyphOut {\n\
    float4 position [[position]];\n\
    float2 uv;\n\
    float4 color;\n\
    uint atlasKind;\n\
};\n\
\n\
constant float2 kUnitQuad[6] = {\n\
    float2(0.0, 0.0), float2(1.0, 0.0), float2(0.0, 1.0),\n\
    float2(1.0, 0.0), float2(1.0, 1.0), float2(0.0, 1.0)\n\
};\n\
\n\
static inline float4 pixelToNDC(float2 pos, float2 viewport) {\n\
    float ndcX = (pos.x / max(viewport.x, 1.0)) * 2.0 - 1.0;\n\
    float ndcY = 1.0 - (pos.y / max(viewport.y, 1.0)) * 2.0;\n\
    return float4(ndcX, ndcY, 0.0, 1.0);\n\
}\n\
\n\
vertex QuadOut quad_vertex(\n\
    uint vid [[vertex_id]],\n\
    uint iid [[instance_id]],\n\
    constant Uniforms &u [[buffer(0)]],\n\
    const device QuadInstance *instances [[buffer(1)]]\n\
) {\n\
    QuadInstance inst = instances[iid];\n\
    float2 corner = kUnitQuad[vid];\n\
    float2 pos = inst.rect.xy + corner * inst.rect.zw;\n\
    QuadOut out;\n\
    out.position = pixelToNDC(pos, u.viewportSize);\n\
    out.color = inst.color;\n\
    return out;\n\
}\n\
\n\
fragment float4 quad_fragment(QuadOut in [[stage_in]]) {\n\
    return in.color;\n\
}\n\
\n\
vertex GlyphOut glyph_vertex(\n\
    uint vid [[vertex_id]],\n\
    uint iid [[instance_id]],\n\
    constant Uniforms &u [[buffer(0)]],\n\
    const device GlyphInstance *instances [[buffer(1)]]\n\
) {\n\
    GlyphInstance inst = instances[iid];\n\
    float2 corner = kUnitQuad[vid];\n\
    float2 pos = inst.rect.xy + corner * inst.rect.zw;\n\
    GlyphOut out;\n\
    out.position = pixelToNDC(pos, u.viewportSize);\n\
    out.uv = inst.uvRect.xy + corner * inst.uvRect.zw;\n\
    out.color = inst.color;\n\
    out.atlasKind = inst.atlasKind;\n\
    return out;\n\
}\n\
\n\
fragment float4 glyph_fragment(\n\
    GlyphOut in [[stage_in]],\n\
    texture2d<float> alphaTex [[texture(0)]],\n\
    texture2d<float> colorTex [[texture(1)]],\n\
    sampler texSampler [[sampler(0)]]\n\
) {\n\
    if (in.atlasKind == 1u) {\n\
        float4 c = colorTex.sample(texSampler, in.uv);\n\
        if (c.a < 0.004) discard_fragment();\n\
        return float4(c.rgb / max(c.a, 0.0001), c.a * in.color.a);\n\
    } else {\n\
        float a = alphaTex.sample(texSampler, in.uv).r;\n\
        if (a < 0.004) discard_fragment();\n\
        return float4(in.color.rgb, in.color.a * a);\n\
    }\n\
}\n\
";

static inline simd_float4 unpackRGBA(uint32_t rgba) {
    float r = (float)((rgba >> 24) & 0xFFu) / 255.0f;
    float g = (float)((rgba >> 16) & 0xFFu) / 255.0f;
    float b = (float)((rgba >> 8) & 0xFFu) / 255.0f;
    float a = (float)(rgba & 0xFFu) / 255.0f;
    return simd_make_float4(r, g, b, a);
}

typedef struct {
    MCQuadInstance *data;
    NSUInteger count;
    NSUInteger capacity;
} MCQuadList;

typedef struct {
    MCGlyphInstance *data;
    NSUInteger count;
    NSUInteger capacity;
} MCGlyphList;

static void quadListPush(MCQuadList *list, float x, float y, float w, float h, simd_float4 color) {
    if (w <= 0.0f || h <= 0.0f || color.w <= 0.001f) return;
    if (list->count >= list->capacity) {
        NSUInteger nextCap = list->capacity ? list->capacity * 2 : 1024;
        MCQuadInstance *grown = (MCQuadInstance *)realloc(list->data, nextCap * sizeof(MCQuadInstance));
        if (!grown) return;
        list->data = grown;
        list->capacity = nextCap;
    }
    MCQuadInstance *dst = &list->data[list->count++];
    dst->rect = simd_make_float4(x, y, w, h);
    dst->color = color;
}

static void glyphListPush(
    MCGlyphList *list,
    float x,
    float y,
    float w,
    float h,
    MCGlyphEntry g,
    simd_float4 color
) {
    if (g.isEmpty || w <= 0.0f || h <= 0.0f) return;
    if (list->count >= list->capacity) {
        NSUInteger nextCap = list->capacity ? list->capacity * 2 : 2048;
        MCGlyphInstance *grown = (MCGlyphInstance *)realloc(list->data, nextCap * sizeof(MCGlyphInstance));
        if (!grown) return;
        list->data = grown;
        list->capacity = nextCap;
    }
    MCGlyphInstance *dst = &list->data[list->count++];
    dst->rect = simd_make_float4(x, y, w, h);
    dst->uvRect = simd_make_float4(g.uvX, g.uvY, g.uvW, g.uvH);
    dst->color = color;
    dst->atlasKind = g.isColor ? 1u : 0u;
    dst->_pad[0] = dst->_pad[1] = dst->_pad[2] = 0;
}

// Programmatic pixel-exact rendering for Box Drawing (U+2500..U+257F), Block Elements (U+2580..U+259F),
// and Braille Patterns (U+2800..U+28FF) so TUI borders have zero seams or antialiasing gaps.
static BOOL emitProceduralCellGlyph(
    MCQuadList *quads,
    uint32_t cp,
    float x,
    float y,
    float w,
    float h,
    float scale,
    simd_float4 fg
) {
    // Braille Patterns U+2800..U+28FF
    if (cp >= 0x2800u && cp <= 0x28FFu) {
        uint32_t bits = cp - 0x2800u;
        if (bits == 0) return YES;
        float dotW = fmaxf(1.5f, floorf(w * 0.24f));
        float dotH = fmaxf(1.5f, floorf(h * 0.14f));
        float colX[2] = { x + floorf(w * 0.22f), x + floorf(w * 0.62f) };
        float rowY[4] = {
            y + floorf(h * 0.10f),
            y + floorf(h * 0.34f),
            y + floorf(h * 0.58f),
            y + floorf(h * 0.80f),
        };
        static const uint8_t kBitCol[8] = { 0, 0, 0, 1, 1, 1, 0, 1 };
        static const uint8_t kBitRow[8] = { 0, 1, 2, 0, 1, 2, 3, 3 };
        for (int b = 0; b < 8; b++) {
            if ((bits & (1u << b)) != 0) {
                quadListPush(quads, colX[kBitCol[b]], rowY[kBitRow[b]], dotW, dotH, fg);
            }
        }
        return YES;
    }

    // Block Elements U+2580..U+259F
    if (cp >= 0x2580u && cp <= 0x259Fu) {
        if (cp == 0x2580u) { // Upper half block
            quadListPush(quads, x, y, w, floorf(h * 0.5f), fg);
            return YES;
        }
        if (cp >= 0x2581u && cp <= 0x2588u) { // Lower 1/8 .. Full block
            float frac = (float)(cp - 0x2580u) / 8.0f;
            float bh = ceilf(h * frac);
            quadListPush(quads, x, y + h - bh, w, bh, fg);
            return YES;
        }
        if (cp >= 0x2589u && cp <= 0x258Fu) { // Left 7/8 .. 1/8
            float frac = (float)(0x2590u - cp) / 8.0f;
            quadListPush(quads, x, y, ceilf(w * frac), h, fg);
            return YES;
        }
        if (cp == 0x2590u) { // Right half
            float bw = ceilf(w * 0.5f);
            quadListPush(quads, x + w - bw, y, bw, h, fg);
            return YES;
        }
        if (cp == 0x2591u || cp == 0x2592u || cp == 0x2593u) { // Light/Medium/Dark shade
            float alpha = (cp == 0x2591u) ? 0.25f : (cp == 0x2592u ? 0.50f : 0.75f);
            quadListPush(quads, x, y, w, h, simd_make_float4(fg.x, fg.y, fg.z, fg.w * alpha));
            return YES;
        }
        if (cp == 0x2594u) { // Upper 1/8
            quadListPush(quads, x, y, w, ceilf(h / 8.0f), fg);
            return YES;
        }
        if (cp == 0x2595u) { // Right 1/8
            float bw = ceilf(w / 8.0f);
            quadListPush(quads, x + w - bw, y, bw, h, fg);
            return YES;
        }
        // Quadrants U+2596..U+259F
        static const uint8_t kQuadMasks[10] = {
            0x4, 0x8, 0x1, 0xD, 0x9, 0x7, 0xB, 0x2, 0x6, 0xE
        };
        uint8_t mask = kQuadMasks[cp - 0x2596u];
        float hw = floorf(w * 0.5f);
        float hh = floorf(h * 0.5f);
        if (mask & 0x1) quadListPush(quads, x, y, hw, hh, fg);
        if (mask & 0x2) quadListPush(quads, x + hw, y, w - hw, hh, fg);
        if (mask & 0x4) quadListPush(quads, x, y + hh, hw, h - hh, fg);
        if (mask & 0x8) quadListPush(quads, x + hw, y + hh, w - hw, h - hh, fg);
        return YES;
    }

    // Core Box Drawing U+2500..U+257F (light, heavy, double, rounded corners, tees, crosses)
    if (cp >= 0x2500u && cp <= 0x257Fu) {
        float light = fmaxf(1.0f, roundf(1.0f * scale));
        float heavy = fmaxf(2.0f, roundf(2.0f * scale));
        float cx = x + floorf((w - light) * 0.5f);
        float cy = y + floorf((h - light) * 0.5f);
        float hcx = x + floorf((w - heavy) * 0.5f);
        float hcy = y + floorf((h - heavy) * 0.5f);

        // Direction arms: 0=none, 1=light, 2=heavy, 3=double
        uint8_t l = 0, r = 0, u = 0, d = 0;
        switch (cp) {
            case 0x2500: l = r = 1; break; // ─
            case 0x2501: l = r = 2; break; // ━
            case 0x2502: u = d = 1; break; // │
            case 0x2503: u = d = 2; break; // ┃
            case 0x250C: case 0x256D: r = d = 1; break; // ┌ ╭
            case 0x250F: r = d = 2; break; // ┏
            case 0x2510: case 0x256E: l = d = 1; break; // ┐ ╮
            case 0x2513: l = d = 2; break; // ┓
            case 0x2514: case 0x2570: r = u = 1; break; // └ ╰
            case 0x2517: r = u = 2; break; // ┗
            case 0x2518: case 0x256F: l = u = 1; break; // ┘ ╯
            case 0x251B: l = u = 2; break; // ┛
            case 0x251C: u = d = r = 1; break; // ├
            case 0x2523: u = d = r = 2; break; // ┣
            case 0x2524: u = d = l = 1; break; // ┤
            case 0x252B: u = d = l = 2; break; // ┫
            case 0x252C: l = r = d = 1; break; // ┬
            case 0x2533: l = r = d = 2; break; // ┳
            case 0x2534: l = r = u = 1; break; // ┴
            case 0x253B: l = r = u = 2; break; // ┻
            case 0x253C: l = r = u = d = 1; break; // ┼
            case 0x254B: l = r = u = d = 2; break; // ╋
            case 0x2550: l = r = 3; break; // ═
            case 0x2551: u = d = 3; break; // ║
            case 0x2554: r = d = 3; break; // ╔
            case 0x2557: l = d = 3; break; // ╗
            case 0x255A: r = u = 3; break; // ╚
            case 0x255D: l = u = 3; break; // ╝
            case 0x2560: u = d = r = 3; break; // ╠
            case 0x2563: u = d = l = 3; break; // ╣
            case 0x2566: l = r = d = 3; break; // ╦
            case 0x2569: l = r = u = 3; break; // ╩
            case 0x256C: l = r = u = d = 3; break; // ╬
            case 0x2574: l = 1; break; // ╴
            case 0x2575: u = 1; break; // ╵
            case 0x2576: r = 1; break; // ╶
            case 0x2577: d = 1; break; // ╷
            case 0x2578: l = 2; break; // ╸
            case 0x2579: u = 2; break; // ╹
            case 0x257A: r = 2; break; // ╺
            case 0x257B: d = 2; break; // ╻
            default:
                return NO; // Let CoreText render dashed/diagonal box characters.
        }

        if (l == 3 || r == 3 || u == 3 || d == 3) {
            float gap = fmaxf(2.0f, roundf(1.5f * scale));
            float x1 = cx - gap;
            float x2 = cx + gap;
            float y1 = cy - gap;
            float y2 = cy + gap;
            if (l == 3) {
                quadListPush(quads, x, y1, (r == 3 ? w : (x2 + light - x)), light, fg);
                quadListPush(quads, x, y2, (r == 3 ? w : (x1 + light - x)), light, fg);
            }
            if (r == 3 && l != 3) {
                quadListPush(quads, x1, y1, x + w - x1, light, fg);
                quadListPush(quads, x2, y2, x + w - x2, light, fg);
            }
            if (u == 3) {
                quadListPush(quads, x1, y, light, (d == 3 ? h : (y2 + light - y)), fg);
                quadListPush(quads, x2, y, light, (d == 3 ? h : (y1 + light - y)), fg);
            }
            if (d == 3 && u != 3) {
                quadListPush(quads, x1, y1, light, y + h - y1, fg);
                quadListPush(quads, x2, y2, light, y + h - y2, fg);
            }
            return YES;
        }

        float midX = (u == 2 || d == 2) ? hcx : cx;
        float midY = (l == 2 || r == 2) ? hcy : cy;
        float midW = (u == 2 || d == 2) ? heavy : light;
        float midH = (l == 2 || r == 2) ? heavy : light;

        if (l > 0) {
            float th = (l == 2) ? heavy : light;
            float ly = (l == 2) ? hcy : cy;
            quadListPush(quads, x, ly, (midX + midW) - x, th, fg);
        }
        if (r > 0) {
            float th = (r == 2) ? heavy : light;
            float ry = (r == 2) ? hcy : cy;
            quadListPush(quads, midX, ry, (x + w) - midX, th, fg);
        }
        if (u > 0) {
            float tw = (u == 2) ? heavy : light;
            float ux = (u == 2) ? hcx : cx;
            quadListPush(quads, ux, y, tw, (midY + midH) - y, fg);
        }
        if (d > 0) {
            float tw = (d == 2) ? heavy : light;
            float dx = (d == 2) ? hcx : cx;
            quadListPush(quads, dx, midY, tw, (y + h) - midY, fg);
        }
        return YES;
    }

    return NO;
}

// Cap in-flight GPU command buffers to 2 (strictly below CAMetalLayer's 3-drawable swapchain)
// using a lock-free atomic counter retained by completion handlers. Unlike dispatch_semaphore_t,
// an atomic counter never asserts/crashes on dealloc if a view is torn down while GPU work is active,
// and never blocks the AppKit main thread inside [CAMetalLayer nextDrawable].
static const int32_t kMaxFramesInFlight = 2;
static const NSUInteger kRingBufferCount = 3;

@interface MCInFlightCounter : NSObject {
    _Atomic int32_t _count;
    int32_t _limit;
}
- (instancetype)initWithLimit:(int32_t)limit;
- (BOOL)tryAcquire;
- (void)releaseOne;
@end

@implementation MCInFlightCounter

- (instancetype)initWithLimit:(int32_t)limit {
    self = [super init];
    if (!self) return nil;
    atomic_init(&_count, 0);
    _limit = limit > 0 ? limit : 1;
    return self;
}

- (BOOL)tryAcquire {
    int32_t cur = atomic_load_explicit(&_count, memory_order_relaxed);
    while (cur < _limit) {
        if (atomic_compare_exchange_weak_explicit(
                &_count,
                &cur,
                cur + 1,
                memory_order_acq_rel,
                memory_order_relaxed)) {
            return YES;
        }
    }
    return NO;
}

- (void)releaseOne {
    atomic_fetch_sub_explicit(&_count, 1, memory_order_release);
}

@end

@interface MCMetalRenderer () {
    id<MTLDevice> _device;
    id<MTLCommandQueue> _commandQueue;
    id<MTLRenderPipelineState> _quadPipeline;
    id<MTLRenderPipelineState> _glyphPipeline;
    id<MTLSamplerState> _sampler;
    MCGlyphAtlas *_atlas;

    // Triple-buffered vertex instance buffers + lock-free non-blocking in-flight frame guard.
    MCInFlightCounter *_inFlightCounter;
    NSUInteger _frameSlot;
    id<MTLBuffer> _quadBuffers[3];
    NSUInteger _quadBufferBytes[3];
    id<MTLBuffer> _glyphBuffers[3];
    NSUInteger _glyphBufferBytes[3];

    MCQuadList _quads;
    MCGlyphList _glyphs;
}
@end

@implementation MCMetalRenderer

- (nullable instancetype)initWithLayer:(CAMetalLayer *)layer
                            fontSizePt:(CGFloat)fontSizePt
                          backingScale:(CGFloat)backingScale {
    self = [super init];
    if (!self) return nil;

    _paddingLeftPt = 10.0;
    _paddingTopPt = 8.0;
    _paddingRightPt = 10.0;
    _paddingBottomPt = 8.0;

    _device = MTLCreateSystemDefaultDevice();
    if (!_device) {
        return nil;
    }

    layer.device = _device;
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = YES;
    layer.presentsWithTransaction = NO;
    layer.opaque = YES;

    _commandQueue = [_device newCommandQueue];
    if (!_commandQueue) return nil;

    NSError *err = nil;
    id<MTLLibrary> library = [_device newLibraryWithSource:kMetalTerminalShaders options:nil error:&err];
    if (!library) {
        NSLog(@"[ModelCat Metal] Failed to compile runtime MSL shaders: %@", err);
        return nil;
    }

    // Quad pipeline
    MTLRenderPipelineDescriptor *quadDesc = [[MTLRenderPipelineDescriptor alloc] init];
    quadDesc.vertexFunction = [library newFunctionWithName:@"quad_vertex"];
    quadDesc.fragmentFunction = [library newFunctionWithName:@"quad_fragment"];
    quadDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    quadDesc.colorAttachments[0].blendingEnabled = YES;
    quadDesc.colorAttachments[0].rgbBlendOperation = MTLBlendOperationAdd;
    quadDesc.colorAttachments[0].alphaBlendOperation = MTLBlendOperationAdd;
    quadDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorSourceAlpha;
    quadDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    quadDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
    quadDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;

    _quadPipeline = [_device newRenderPipelineStateWithDescriptor:quadDesc error:&err];
    if (!_quadPipeline) {
        NSLog(@"[ModelCat Metal] Failed to build quad pipeline: %@", err);
        return nil;
    }

    // Glyph pipeline
    MTLRenderPipelineDescriptor *glyphDesc = [[MTLRenderPipelineDescriptor alloc] init];
    glyphDesc.vertexFunction = [library newFunctionWithName:@"glyph_vertex"];
    glyphDesc.fragmentFunction = [library newFunctionWithName:@"glyph_fragment"];
    glyphDesc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    glyphDesc.colorAttachments[0].blendingEnabled = YES;
    glyphDesc.colorAttachments[0].rgbBlendOperation = MTLBlendOperationAdd;
    glyphDesc.colorAttachments[0].alphaBlendOperation = MTLBlendOperationAdd;
    glyphDesc.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorSourceAlpha;
    glyphDesc.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    glyphDesc.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
    glyphDesc.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;

    _glyphPipeline = [_device newRenderPipelineStateWithDescriptor:glyphDesc error:&err];
    if (!_glyphPipeline) {
        NSLog(@"[ModelCat Metal] Failed to build glyph pipeline: %@", err);
        return nil;
    }

    MTLSamplerDescriptor *samplerDesc = [[MTLSamplerDescriptor alloc] init];
    samplerDesc.minFilter = MTLSamplerMinMagFilterLinear;
    samplerDesc.magFilter = MTLSamplerMinMagFilterLinear;
    samplerDesc.sAddressMode = MTLSamplerAddressModeClampToEdge;
    samplerDesc.tAddressMode = MTLSamplerAddressModeClampToEdge;
    _sampler = [_device newSamplerStateWithDescriptor:samplerDesc];
    if (!_sampler) return nil;

    _atlas = [[MCGlyphAtlas alloc] initWithDevice:_device fontSizePt:fontSizePt backingScale:backingScale];
    if (!_atlas) return nil;

    _inFlightCounter = [[MCInFlightCounter alloc] initWithLimit:kMaxFramesInFlight];
    _frameSlot = 0;

    return self;
}

- (void)dealloc {
    free(_quads.data);
    free(_glyphs.data);
}

- (void)updateFontSizePt:(CGFloat)fontSizePt backingScale:(CGFloat)backingScale {
    [_atlas updateFontSizePt:fontSizePt backingScale:backingScale];
}

- (id<MTLBuffer>)ensureQuadBufferBytes:(NSUInteger)needed forSlot:(NSUInteger)slot {
    if (_quadBuffers[slot] && _quadBufferBytes[slot] >= needed) {
        return _quadBuffers[slot];
    }
    NSUInteger cap = needed < 4096 ? 4096 : needed * 2;
    _quadBuffers[slot] = [_device newBufferWithLength:cap options:MTLResourceStorageModeShared];
    _quadBufferBytes[slot] = cap;
    return _quadBuffers[slot];
}

- (id<MTLBuffer>)ensureGlyphBufferBytes:(NSUInteger)needed forSlot:(NSUInteger)slot {
    if (_glyphBuffers[slot] && _glyphBufferBytes[slot] >= needed) {
        return _glyphBuffers[slot];
    }
    NSUInteger cap = needed < 8192 ? 8192 : needed * 2;
    _glyphBuffers[slot] = [_device newBufferWithLength:cap options:MTLResourceStorageModeShared];
    _glyphBufferBytes[slot] = cap;
    return _glyphBuffers[slot];
}

- (BOOL)renderFrame:(const ModelCatTerminalFrame *)frame
            toLayer:(CAMetalLayer *)layer
         markedText:(nullable NSString *)markedText
   markedSelectedAt:(NSRange)markedSelectedRange
        viewportPts:(CGSize)viewportPts
       backingScale:(CGFloat)backingScale {
    if (!frame || !layer || viewportPts.width <= 1.0 || viewportPts.height <= 1.0) {
        return NO;
    }

    CGFloat scale = fmax(1.0, backingScale);
    CGFloat drawableW = round(viewportPts.width * scale);
    CGFloat drawableH = round(viewportPts.height * scale);
    if (drawableW < 2.0 || drawableH < 2.0) return NO;

    // Non-blocking GPU backpressure guard BEFORE touching [layer nextDrawable] or building
    // per-cell vertex arrays: keeps AppKit main thread 100% responsive under high-rate bursts.
    if (![_inFlightCounter tryAcquire]) {
        return NO;
    }

    if (fabs(layer.contentsScale - scale) > 0.01) {
        layer.contentsScale = scale;
    }
    if (fabs(layer.drawableSize.width - drawableW) > 0.5 || fabs(layer.drawableSize.height - drawableH) > 0.5) {
        layer.drawableSize = CGSizeMake(drawableW, drawableH);
    }

    [_atlas updateFontSizePt:_atlas.fontSizePt backingScale:scale];

    id<CAMetalDrawable> drawable = [layer nextDrawable];
    if (!drawable) {
        [_inFlightCounter releaseOne];
        return NO;
    }

    _quads.count = 0;
    _glyphs.count = 0;

    float cellW = (float)_atlas.cellWidthPx;
    float cellH = (float)_atlas.cellHeightPx;
    float originX = floorf((float)(_paddingLeftPt * scale));
    float originY = floorf((float)(_paddingTopPt * scale));
    float underlineYOffset = cellH - (float)_atlas.underlinePosPx;
    float underlineTh = (float)_atlas.underlineThicknessPx;

    simd_float4 defaultBg = unpackRGBA(frame->bg_rgba);
    simd_float4 selectionColor = unpackRGBA(frame->selection_rgba);
    simd_float4 cursorColor = unpackRGBA(frame->cursor_rgba);
    simd_float4 cursorAccent = unpackRGBA(frame->cursor_accent_rgba);
    simd_float4 searchMatchBg = frame->is_dark
        ? simd_make_float4(0.90f, 0.72f, 0.25f, 0.32f)
        : simd_make_float4(0.95f, 0.76f, 0.22f, 0.40f);
    simd_float4 searchCurrentBg = frame->is_dark
        ? simd_make_float4(0.96f, 0.55f, 0.18f, 0.62f)
        : simd_make_float4(0.92f, 0.48f, 0.12f, 0.55f);
    simd_float4 linkUnderlineColor = frame->is_dark
        ? simd_make_float4(0.54f, 0.68f, 0.85f, 0.92f)
        : simd_make_float4(0.16f, 0.36f, 0.60f, 0.92f);

    uint32_t cols = frame->cols;
    uint32_t rows = frame->rows;
    BOOL hasSolidBlockCursor = frame->cursor_visible && frame->cursor_shape == MC_CURSOR_BLOCK;

    NSUInteger baseQuadCount = 0;
    NSUInteger baseGlyphCount = 0;

    // Build passes with mid-frame glyph atlas eviction guard: if rasterization triggers an
    // atlas reset mid-frame, rebuild once so every glyph references the current atlas generation.
    for (int attempt = 0; attempt < 2; attempt++) {
        uint64_t genBefore = _atlas.generation;
        _quads.count = 0;
        _glyphs.count = 0;

        // Base Pass: cells
        for (uint32_t row = 0; row < rows; row++) {
            float y = originY + (float)row * cellH;
            for (uint32_t col = 0; col < cols; col++) {
                size_t idx = (size_t)row * (size_t)cols + (size_t)col;
                if (idx >= frame->cells_len) break;

                const ModelCatTerminalCell *cell = &frame->cells[idx];
                float x = originX + (float)col * cellW;
                uint16_t flags = cell->flags;

                // Cell background (skip default bg since render pass clears to defaultBg)
                if (cell->bg_rgba != frame->bg_rgba) {
                    quadListPush(&_quads, x, y, cellW, cellH, unpackRGBA(cell->bg_rgba));
                }

                // Search highlight
                if ((flags & MC_CELL_FLAG_SEARCH_CURRENT) != 0) {
                    quadListPush(&_quads, x, y, cellW, cellH, searchCurrentBg);
                } else if ((flags & MC_CELL_FLAG_SEARCH_MATCH) != 0) {
                    quadListPush(&_quads, x, y, cellW, cellH, searchMatchBg);
                }

                // Selection highlight
                if ((flags & MC_CELL_FLAG_SELECTED) != 0) {
                    quadListPush(&_quads, x, y, cellW, cellH, selectionColor);
                }

                // Skip wide-char trailing spacer for glyph drawing
                if ((flags & MC_CELL_FLAG_WIDE_SPACER) != 0) {
                    if ((flags & MC_CELL_FLAG_LINK_HOVER) != 0) {
                        quadListPush(&_quads, x, y + underlineYOffset, cellW, underlineTh, linkUnderlineColor);
                    }
                    continue;
                }

                BOOL isWide = (flags & MC_CELL_FLAG_WIDE) != 0;
                float spanW = isWide ? (cellW * 2.0f) : cellW;
                BOOL underSolidCursor = hasSolidBlockCursor && row == frame->cursor_row &&
                    (col == frame->cursor_col || (isWide && col + 1 == frame->cursor_col));

                // Draw solid block cursor behind glyph so glyph stays crisp on top!
                if (hasSolidBlockCursor && row == frame->cursor_row && col == frame->cursor_col) {
                    quadListPush(&_quads, x, y, spanW, cellH, cursorColor);
                }

                simd_float4 fg = underSolidCursor ? cursorAccent : unpackRGBA(cell->fg_rgba);

                // Underlines & strikethrough
                if ((flags & MC_CELL_FLAG_LINK_HOVER) != 0) {
                    quadListPush(&_quads, x, y + underlineYOffset, spanW, underlineTh, linkUnderlineColor);
                } else if ((flags & MC_CELL_FLAG_DOUBLE_UNDERLINE) != 0) {
                    quadListPush(&_quads, x, y + underlineYOffset - underlineTh, spanW, underlineTh, fg);
                    quadListPush(&_quads, x, y + underlineYOffset + underlineTh, spanW, underlineTh, fg);
                } else if ((flags & (MC_CELL_FLAG_UNDERLINE | MC_CELL_FLAG_UNDERCURL)) != 0) {
                    quadListPush(&_quads, x, y + underlineYOffset, spanW, underlineTh, fg);
                }
                if ((flags & MC_CELL_FLAG_STRIKETHROUGH) != 0) {
                    quadListPush(&_quads, x, y + floorf(cellH * 0.52f), spanW, underlineTh, fg);
                }

                // Glyph content
                uint32_t cp = cell->codepoint;
                if (cell->extra_len == 0 && (cp == 0 || cp == ' ')) {
                    continue;
                }

                // Procedural pixel-accurate Box Drawing / Blocks / Braille
                if (cell->extra_len == 0 && emitProceduralCellGlyph(&_quads, cp, x, y, spanW, cellH, (float)scale, fg)) {
                    continue;
                }

                NSString *glyphStr = nil;
                if (cell->extra_len > 0 && frame->extra_utf8 != NULL &&
                    (size_t)cell->extra_offset + (size_t)cell->extra_len <= frame->extra_utf8_len) {
                    glyphStr = [[NSString alloc] initWithBytes:frame->extra_utf8 + cell->extra_offset
                                                        length:cell->extra_len
                                                      encoding:NSUTF8StringEncoding];
                } else if (cp > 0x20) {
                    UTF32Char u32 = cp;
                    glyphStr = [[NSString alloc] initWithBytes:&u32
                                                        length:sizeof(u32)
                                                      encoding:NSUTF32LittleEndianStringEncoding];
                }

                if (glyphStr.length > 0) {
                    uint8_t style = 0;
                    if (flags & MC_CELL_FLAG_BOLD) style |= 1u;
                    if (flags & MC_CELL_FLAG_ITALIC) style |= 2u;
                    MCGlyphEntry entry = [_atlas glyphForText:glyphStr style:style isWide:isWide];
                    if (!entry.isEmpty) {
                        glyphListPush(
                            &_glyphs,
                            x + entry.offsetXPx,
                            y + entry.offsetYPx,
                            entry.widthPx,
                            entry.heightPx,
                            entry,
                            fg
                        );
                    }
                }
            }
        }

        // Non-block cursor shapes (Beam, Underline, Hollow Block)
        if (frame->cursor_visible && frame->cursor_shape != MC_CURSOR_BLOCK && frame->cursor_shape != MC_CURSOR_HIDDEN) {
            float cx = originX + (float)frame->cursor_col * cellW;
            float cy = originY + (float)frame->cursor_row * cellH;
            float thick = fmaxf(1.5f, roundf(1.5f * (float)scale));
            if (frame->cursor_shape == MC_CURSOR_BEAM) {
                quadListPush(&_quads, cx, cy, thick, cellH, cursorColor);
            } else if (frame->cursor_shape == MC_CURSOR_UNDERLINE) {
                quadListPush(&_quads, cx, cy + cellH - thick, cellW, thick, cursorColor);
            } else if (frame->cursor_shape == MC_CURSOR_HOLLOW_BLOCK) {
                float border = fmaxf(1.0f, roundf(1.0f * (float)scale));
                quadListPush(&_quads, cx, cy, cellW, border, cursorColor);
                quadListPush(&_quads, cx, cy + cellH - border, cellW, border, cursorColor);
                quadListPush(&_quads, cx, cy, border, cellH, cursorColor);
                quadListPush(&_quads, cx + cellW - border, cy, border, cellH, cursorColor);
            }
        }

        // Record split point so inline IME preedit renders in Passes 3 & 4 ON TOP of
        // underlying terminal cell glyphs (zero glyph bleed-through).
        baseQuadCount = _quads.count;
        baseGlyphCount = _glyphs.count;

        // Inline IME Preedit overlay (Chinese Pinyin / WeType composition right at cursor cell!)
        if (markedText.length > 0) {
            float px = originX + (float)frame->cursor_col * cellW;
            float py = originY + (float)frame->cursor_row * cellH;

            NSMutableArray<NSString *> *clusters = [NSMutableArray array];
            NSMutableArray<NSNumber *> *widths = [NSMutableArray array];
            __block float totalCols = 0.0f;
            [markedText enumerateSubstringsInRange:NSMakeRange(0, markedText.length)
                                           options:NSStringEnumerationByComposedCharacterSequences
                                        usingBlock:^(NSString *substring, NSRange __unused r, NSRange __unused er, BOOL * __unused stop) {
                if (!substring.length) return;
                unichar first = [substring characterAtIndex:0];
                BOOL wide = (first >= 0x1100);
                [clusters addObject:substring];
                [widths addObject:@(wide ? 2 : 1)];
                totalCols += wide ? 2.0f : 1.0f;
            }];

            float preeditW = fmaxf(cellW, totalCols * cellW);
            if (px + preeditW > (float)drawableW - originX) {
                px = fmaxf(originX, (float)drawableW - originX - preeditW);
            }
            simd_float4 preeditBg = frame->is_dark
                ? simd_make_float4(0.16f, 0.20f, 0.26f, 0.98f)
                : simd_make_float4(0.91f, 0.94f, 0.98f, 0.98f);
            simd_float4 preeditFg = unpackRGBA(frame->fg_rgba);
            simd_float4 preeditUnderline = frame->is_dark
                ? simd_make_float4(0.54f, 0.72f, 0.95f, 1.0f)
                : simd_make_float4(0.18f, 0.42f, 0.74f, 1.0f);

            quadListPush(&_quads, px, py, preeditW, cellH, preeditBg);
            quadListPush(&_quads, px, py + cellH - fmaxf(2.0f, underlineTh * 1.5f), preeditW, fmaxf(2.0f, underlineTh * 1.5f), preeditUnderline);

            float curX = px;
            NSUInteger utf16Pos = 0;
            for (NSUInteger i = 0; i < clusters.count; i++) {
                NSString *ch = clusters[i];
                BOOL wide = widths[i].intValue >= 2;
                float cw = wide ? (cellW * 2.0f) : cellW;
                MCGlyphEntry entry = [_atlas glyphForText:ch style:0 isWide:wide];
                if (!entry.isEmpty) {
                    glyphListPush(&_glyphs, curX + entry.offsetXPx, py + entry.offsetYPx, entry.widthPx, entry.heightPx, entry, preeditFg);
                }
                if (markedSelectedRange.location == utf16Pos) {
                    quadListPush(&_quads, curX, py, fmaxf(1.5f, (float)scale), cellH, preeditUnderline);
                }
                utf16Pos += ch.length;
                curX += cw;
            }
            if (markedSelectedRange.location >= utf16Pos) {
                quadListPush(&_quads, curX, py, fmaxf(1.5f, (float)scale), cellH, preeditUnderline);
            }
        }

        if (_atlas.generation == genBefore) {
            break;
        }
    }

    // Encode Metal render pass
    MTLRenderPassDescriptor *passDesc = [MTLRenderPassDescriptor renderPassDescriptor];
    passDesc.colorAttachments[0].texture = drawable.texture;
    passDesc.colorAttachments[0].loadAction = MTLLoadActionClear;
    passDesc.colorAttachments[0].storeAction = MTLStoreActionStore;
    passDesc.colorAttachments[0].clearColor = MTLClearColorMake(defaultBg.x, defaultBg.y, defaultBg.z, 1.0);

    id<MTLCommandBuffer> cmdBuf = [_commandQueue commandBuffer];
    if (!cmdBuf) {
        [_inFlightCounter releaseOne];
        return NO;
    }

    id<MTLRenderCommandEncoder> enc = [cmdBuf renderCommandEncoderWithDescriptor:passDesc];
    if (!enc) {
        [_inFlightCounter releaseOne];
        return NO;
    }

    NSUInteger slot = _frameSlot;
    _frameSlot = (_frameSlot + 1) % kRingBufferCount;

    MCUniforms uniforms;
    uniforms.viewportSize = simd_make_float2((float)drawableW, (float)drawableH);

    id<MTLBuffer> quadBuf = nil;
    if (_quads.count > 0) {
        NSUInteger bytes = _quads.count * sizeof(MCQuadInstance);
        quadBuf = [self ensureQuadBufferBytes:bytes forSlot:slot];
        if (quadBuf) {
            memcpy(quadBuf.contents, _quads.data, bytes);
        }
    }

    id<MTLBuffer> glyphBuf = nil;
    if (_glyphs.count > 0) {
        NSUInteger bytes = _glyphs.count * sizeof(MCGlyphInstance);
        glyphBuf = [self ensureGlyphBufferBytes:bytes forSlot:slot];
        if (glyphBuf) {
            memcpy(glyphBuf.contents, _glyphs.data, bytes);
        }
    }

    // Pass 1: Base cell & cursor quads
    if (quadBuf && baseQuadCount > 0) {
        [enc setRenderPipelineState:_quadPipeline];
        [enc setVertexBytes:&uniforms length:sizeof(uniforms) atIndex:0];
        [enc setVertexBuffer:quadBuf offset:0 atIndex:1];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:baseQuadCount];
    }

    // Pass 2: Base terminal glyphs
    if (glyphBuf && baseGlyphCount > 0) {
        [enc setRenderPipelineState:_glyphPipeline];
        [enc setVertexBytes:&uniforms length:sizeof(uniforms) atIndex:0];
        [enc setVertexBuffer:glyphBuf offset:0 atIndex:1];
        [enc setFragmentTexture:_atlas.alphaTexture atIndex:0];
        [enc setFragmentTexture:_atlas.colorTexture atIndex:1];
        [enc setFragmentSamplerState:_sampler atIndex:0];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:baseGlyphCount];
    }

    // Pass 3: Inline IME preedit background / underline / caret ON TOP of terminal glyphs
    NSUInteger preeditQuadCount = _quads.count - baseQuadCount;
    if (quadBuf && preeditQuadCount > 0) {
        [enc setRenderPipelineState:_quadPipeline];
        [enc setVertexBytes:&uniforms length:sizeof(uniforms) atIndex:0];
        [enc setVertexBuffer:quadBuf offset:(baseQuadCount * sizeof(MCQuadInstance)) atIndex:1];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:preeditQuadCount];
    }

    // Pass 4: Inline IME preedit glyphs
    NSUInteger preeditGlyphCount = _glyphs.count - baseGlyphCount;
    if (glyphBuf && preeditGlyphCount > 0) {
        [enc setRenderPipelineState:_glyphPipeline];
        [enc setVertexBytes:&uniforms length:sizeof(uniforms) atIndex:0];
        [enc setVertexBuffer:glyphBuf offset:(baseGlyphCount * sizeof(MCGlyphInstance)) atIndex:1];
        [enc setFragmentTexture:_atlas.alphaTexture atIndex:0];
        [enc setFragmentTexture:_atlas.colorTexture atIndex:1];
        [enc setFragmentSamplerState:_sampler atIndex:0];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:preeditGlyphCount];
    }

    [enc endEncoding];
    MCInFlightCounter *counter = _inFlightCounter;
    [cmdBuf addCompletedHandler:^(id<MTLCommandBuffer> __unused cb) {
        [counter releaseOne];
    }];
    [cmdBuf presentDrawable:drawable];
    [cmdBuf commit];
    return YES;
}

@end

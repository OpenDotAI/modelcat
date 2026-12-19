import type { XtermTerminal, XtermUnicodeVersionProvider } from '../types';

export const TERMINAL_UNICODE_VERSION = '15-emoji';

// Bit layout matching vendored xterm.js 5.5.0 UnicodeService:
//   bit 0:      shouldJoin (0 | 1)
//   bits 1..2:  width (0 | 1 | 2)
//   bits 3..26: charKind (24-bit integer state passed as `preceding` to next codepoint)
const KIND_NORMAL = 0;
const KIND_KEYCAP_BASE = 1; // ASCII [0-9#*]
const KIND_KEYCAP_VS16 = 2; // [0-9#*] + U+FE0F
const KIND_EMOJI_TEXT = 3; // Extended_Pictographic with default width 1 (e.g. ⚠, 🛠, ⚙, ℹ, ✔, ▶, ✳)
const KIND_EMOJI_MOD_BASE_TEXT = 4; // Extended_Pictographic & Emoji_Modifier_Base with width 1 (e.g. ☝, ✌)
const KIND_EMOJI_BASE = 5; // Emoji_Presentation (width 2) or VS16-promoted emoji
const KIND_EMOJI_MOD_BASE = 6; // Emoji_Presentation & Emoji_Modifier_Base (width 2, e.g. 👍, 👨, 👩)
const KIND_EMOJI_MODIFIER = 7; // Fitzpatrick skin-tone modifier U+1F3FB..U+1F3FF
const KIND_REGIONAL_INDICATOR = 8; // U+1F1E6..U+1F1FF
const KIND_EMOJI_ZWJ = 9; // Transient state after U+200D following an emoji

const MAX_CACHE_ENTRIES = 16384;

const RE_EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;
const RE_EXTENDED_PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
const RE_EMOJI_MODIFIER_BASE = /^\p{Emoji_Modifier_Base}$/u;
const RE_ZERO_WIDTH_FALLBACK = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

function extractWidth(props: number): number {
    return (props >> 1) & 3;
}

function extractCharKind(props: number): number {
    return props >> 3;
}

function createPropertyValue(charKind: number, width: number, shouldJoin = false): number {
    return ((charKind & 0xffffff) << 3) | ((width & 3) << 1) | (shouldJoin ? 1 : 0);
}

const PROP_ZERO = createPropertyValue(KIND_NORMAL, 0, false);
const PROP_ASCII_1 = createPropertyValue(KIND_NORMAL, 1, false);
const PROP_KEYCAP_BASE = createPropertyValue(KIND_KEYCAP_BASE, 1, false);

interface BaseWcwidthProvider {
    readonly version?: string;
    wcwidth(codepoint: number): number;
}

interface XtermCoreUnicodeAccess {
    unicodeService?: {
        _providers?: Record<string, BaseWcwidthProvider | undefined>;
        _activeProvider?: BaseWcwidthProvider;
    };
}

function fallbackBaseWcwidth(cp: number): 0 | 1 | 2 {
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
    if (cp < 0x7f) return 1;
    if (
        (cp >= 0x1100 && cp <= 0x115f)
        || cp === 0x2329
        || cp === 0x232a
        || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f)
        || (cp >= 0xac00 && cp <= 0xd7a3)
        || (cp >= 0xf900 && cp <= 0xfaff)
        || (cp >= 0xfe10 && cp <= 0xfe19)
        || (cp >= 0xfe30 && cp <= 0xfe6f)
        || (cp >= 0xff00 && cp <= 0xff60)
        || (cp >= 0xffe0 && cp <= 0xffe6)
        || (cp >= 0x20000 && cp <= 0x2fffd)
        || (cp >= 0x30000 && cp <= 0x3fffd)
    ) {
        return 2;
    }
    if (cp >= 0xd800 && cp <= 0xdfff) return 1;
    if (cp <= 0x10ffff && RE_ZERO_WIDTH_FALLBACK.test(String.fromCodePoint(cp))) {
        return 0;
    }
    return 1;
}

function isEmojiJoinSourceKind(kind: number): boolean {
    return (
        kind === KIND_EMOJI_BASE
        || kind === KIND_EMOJI_MOD_BASE
        || kind === KIND_EMOJI_TEXT
        || kind === KIND_EMOJI_MOD_BASE_TEXT
    );
}

/**
 * Create an xterm.js IUnicodeVersionProvider that delegates base CJK / combining /
 * control widths to xterm's built-in UnicodeV6 provider while giving modern
 * Emoji_Presentation glyphs, VS16-promoted emoji, keycaps, skin-tone modifiers,
 * ZWJ emoji sequences, and Regional Indicator flag pairs accurate 2-cell widths.
 *
 * Text-presentation symbols used heavily by TUIs (box drawing, Braille spinners,
 * bullets, arrows, ✓/✗/✳/⚠ without VS16) stay strictly width 1.
 */
export function createTerminalUnicodeProvider(
    baseProvider?: BaseWcwidthProvider | null
): XtermUnicodeVersionProvider {
    const safeBase =
        baseProvider && baseProvider.version !== TERMINAL_UNICODE_VERSION
            ? baseProvider
            : null;
    const cache = new Map<number, number>();

    function classify(cp: number): number {
        const cached = cache.get(cp);
        if (cached !== undefined) return cached;

        let packed: number;
        if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            packed = (KIND_NORMAL << 2) | 1;
        } else {
            const rawBaseWidth = safeBase ? safeBase.wcwidth(cp) : fallbackBaseWcwidth(cp);
            const baseWidth: 0 | 1 | 2 = rawBaseWidth === 0 ? 0 : rawBaseWidth === 2 ? 2 : 1;

            if (baseWidth === 0) {
                packed = (KIND_NORMAL << 2) | 0;
            } else if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
                packed = (KIND_REGIONAL_INDICATOR << 2) | 2;
            } else if (cp >= 0x1f3fb && cp <= 0x1f3ff) {
                packed = (KIND_EMOJI_MODIFIER << 2) | 2;
            } else if (cp >= 0x4e00 && cp <= 0x9fff) {
                // Fast path for CJK Unified Ideographs (never emoji, always width 2).
                packed = (KIND_NORMAL << 2) | 2;
            } else {
                const ch = String.fromCodePoint(cp);
                if (RE_EMOJI_PRESENTATION.test(ch)) {
                    const kind = RE_EMOJI_MODIFIER_BASE.test(ch)
                        ? KIND_EMOJI_MOD_BASE
                        : KIND_EMOJI_BASE;
                    packed = (kind << 2) | 2;
                } else if (RE_EXTENDED_PICTOGRAPHIC.test(ch)) {
                    if (baseWidth === 2) {
                        // Wide CJK-compat pictographs (〰 〽 ㊗ ㊙) already occupy 2 cells.
                        packed = (KIND_EMOJI_BASE << 2) | 2;
                    } else {
                        const kind = RE_EMOJI_MODIFIER_BASE.test(ch)
                            ? KIND_EMOJI_MOD_BASE_TEXT
                            : KIND_EMOJI_TEXT;
                        packed = (kind << 2) | 1;
                    }
                } else {
                    packed = (KIND_NORMAL << 2) | baseWidth;
                }
            }
        }

        if (cache.size >= MAX_CACHE_ENTRIES) {
            cache.clear();
        }
        cache.set(cp, packed);
        return packed;
    }

    return {
        version: TERMINAL_UNICODE_VERSION,

        wcwidth(codepoint: number): 0 | 1 | 2 {
            if (codepoint < 0x20) return 0;
            if (codepoint < 0x7f) return 1;
            if (codepoint < 0xa0) return 0;
            return (classify(codepoint) & 3) as 0 | 1 | 2;
        },

        charProperties(codepoint: number, preceding: number): number {
            // Fast path for ASCII (0x00..0x7E) and C1 controls (0x7F..0x9F).
            if (codepoint < 0x7f) {
                if (codepoint < 0x20) return PROP_ZERO;
                if (
                    (codepoint >= 0x30 && codepoint <= 0x39)
                    || codepoint === 0x23
                    || codepoint === 0x2a
                ) {
                    return PROP_KEYCAP_BASE;
                }
                return PROP_ASCII_1;
            }
            if (codepoint < 0xa0) {
                return PROP_ZERO;
            }

            const entry = classify(codepoint);
            const baseWidth = entry & 3;
            const kind = entry >> 2;

            if (preceding === 0) {
                return createPropertyValue(kind, baseWidth, false);
            }

            const prevWidth = extractWidth(preceding);
            const prevKind = extractCharKind(preceding);

            // 1. Zero-width combining / variation selector / ZWJ / keycap / tag characters.
            // Invariant: whenever shouldJoin=true, prevWidth > 0 and returned width >= prevWidth
            // so xterm.js InputHandler.print never leaves orphaned spacer cells.
            if (baseWidth === 0) {
                if (prevWidth === 0) {
                    return PROP_ZERO;
                }
                // VS16 (U+FE0F): promote text-presentation Extended_Pictographic (e.g. ⚠️, 🛠️, ⚙️, ℹ️)
                // from width 1 to width 2, or mark keycap base as VS16-primed.
                if (codepoint === 0xfe0f) {
                    if (prevKind === KIND_EMOJI_TEXT || prevKind === KIND_EMOJI_MOD_BASE_TEXT) {
                        return createPropertyValue(KIND_EMOJI_BASE, 2, true);
                    }
                    if (prevKind === KIND_KEYCAP_BASE) {
                        return createPropertyValue(KIND_KEYCAP_VS16, prevWidth, true);
                    }
                    if (prevKind === KIND_EMOJI_BASE || prevKind === KIND_EMOJI_MOD_BASE) {
                        return createPropertyValue(prevKind, prevWidth, true);
                    }
                    return createPropertyValue(KIND_NORMAL, prevWidth, true);
                }
                // Combining Enclosing Keycap (U+20E3): e.g. 1️⃣ = '1' + U+FE0F + U+20E3 -> width 2.
                if (codepoint === 0x20e3) {
                    if (prevKind === KIND_KEYCAP_VS16 || prevKind === KIND_KEYCAP_BASE) {
                        return createPropertyValue(KIND_EMOJI_BASE, 2, true);
                    }
                    return createPropertyValue(KIND_NORMAL, prevWidth, true);
                }
                // ZWJ (U+200D): join emoji sequences (e.g. 👨‍💻, ❤️‍🔥) into a single width-2 cell.
                if (codepoint === 0x200d) {
                    if (isEmojiJoinSourceKind(prevKind)) {
                        return createPropertyValue(KIND_EMOJI_ZWJ, prevWidth, true);
                    }
                    return createPropertyValue(KIND_NORMAL, prevWidth, true);
                }
                // VS15 (U+FE0E): text presentation selector; keep existing width (cannot shrink).
                if (codepoint === 0xfe0e) {
                    return createPropertyValue(KIND_NORMAL, prevWidth, true);
                }
                // Other combining marks and emoji tag characters (U+E0020..U+E007F).
                const preservedKind =
                    prevKind === KIND_EMOJI_BASE || prevKind === KIND_EMOJI_MOD_BASE
                        ? prevKind
                        : KIND_NORMAL;
                return createPropertyValue(preservedKind, prevWidth, true);
            }

            // 2. Emoji ZWJ continuation: <emoji> + U+200D + <Extended_Pictographic>.
            if (prevKind === KIND_EMOJI_ZWJ && prevWidth > 0 && isEmojiJoinSourceKind(kind)) {
                const nextKind =
                    kind === KIND_EMOJI_MOD_BASE || kind === KIND_EMOJI_MOD_BASE_TEXT
                        ? KIND_EMOJI_MOD_BASE
                        : KIND_EMOJI_BASE;
                return createPropertyValue(nextKind, Math.max(prevWidth, 2), true);
            }

            // 3. Fitzpatrick skin-tone modifier joining onto an Emoji_Modifier_Base (e.g. 👍🏽, ✌🏽).
            if (
                kind === KIND_EMOJI_MODIFIER
                && prevWidth > 0
                && (prevKind === KIND_EMOJI_MOD_BASE || prevKind === KIND_EMOJI_MOD_BASE_TEXT)
            ) {
                return createPropertyValue(KIND_EMOJI_BASE, Math.max(prevWidth, 2), true);
            }

            // 4. Regional Indicator pair (e.g. 🇺🇸 = U+1F1FA + U+1F1F8) joins into one width-2 cell.
            if (kind === KIND_REGIONAL_INDICATOR && prevKind === KIND_REGIONAL_INDICATOR && prevWidth === 2) {
                return createPropertyValue(KIND_NORMAL, 2, true);
            }

            return createPropertyValue(kind, baseWidth, false);
        },
    };
}

let sharedXtermUnicodeProvider: XtermUnicodeVersionProvider | null = null;

export function activateTerminalUnicodeProvider(term: XtermTerminal): boolean {
    const unicode = term.unicode;
    if (!unicode) return false;
    if (unicode.activeVersion === TERMINAL_UNICODE_VERSION) return true;

    if (!sharedXtermUnicodeProvider) {
        const core = (term as unknown as { _core?: XtermCoreUnicodeAccess })._core;
        const v6 =
            core?.unicodeService?._providers?.['6']
            ?? (core?.unicodeService?._activeProvider?.version === '6'
                ? core.unicodeService._activeProvider
                : null);
        if (v6) {
            sharedXtermUnicodeProvider = createTerminalUnicodeProvider(v6);
        }
    }

    const provider = sharedXtermUnicodeProvider ?? createTerminalUnicodeProvider(null);
    unicode.register(provider);
    unicode.activeVersion = provider.version;
    return true;
}

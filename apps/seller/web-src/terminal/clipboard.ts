import type { XtermDisposable, XtermTerminal } from '../types';
import { utf8ByteLength } from './utils';

export const MAX_TERMINAL_CLIPBOARD_BYTES = 1024 * 1024;
const MAX_OSC52_BASE64_CHARS = Math.ceil(MAX_TERMINAL_CLIPBOARD_BYTES / 3) * 4;
const MAX_OSC52_RAW_PAYLOAD_CHARS = MAX_OSC52_BASE64_CHARS + 256 * 1024;
const VALID_OSC52_TARGET_RE = /^[cps0-7]*$/;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isSupportedOsc52Target(target: string): boolean {
    if (target === '') return true;
    return VALID_OSC52_TARGET_RE.test(target) && target.includes('c');
}

/**
 * Parse an OSC 52 payload (`<selection>;<base64>`) into UTF-8 text to write to the local clipboard.
 *
 * Security invariants:
 * - Strictly write-only: `?` read queries always return `null` and NEVER trigger a PTY response.
 * - Rejects unknown/non-clipboard targets, empty payloads, malformed base64, and payloads > 1 MiB.
 */
export function parseOsc52ClipboardWrite(data: string): string | null {
    if (typeof data !== 'string') return null;
    const sepIdx = data.indexOf(';');
    if (sepIdx === -1) return null;

    const target = data.slice(0, sepIdx);
    if (!isSupportedOsc52Target(target)) return null;

    const rawPayload = data.slice(sepIdx + 1);
    if (rawPayload.length === 0 || rawPayload.length > MAX_OSC52_RAW_PAYLOAD_CHARS) return null;

    const cleaned = rawPayload.replace(/[\t\n\f\r ]+/g, '');
    if (!cleaned || cleaned === '?') return null;
    if (cleaned.length > MAX_OSC52_BASE64_CHARS) return null;
    if (cleaned.length % 4 !== 0 || !STRICT_BASE64_RE.test(cleaned)) return null;

    const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
    const expectedByteLen = (cleaned.length / 4) * 3 - padding;
    if (expectedByteLen <= 0 || expectedByteLen > MAX_TERMINAL_CLIPBOARD_BYTES) return null;

    let binary: string;
    try {
        binary = globalThis.atob(cleaned);
    } catch {
        return null;
    }
    if (binary.length === 0 || binary.length > MAX_TERMINAL_CLIPBOARD_BYTES) return null;

    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (!text || text.length > MAX_TERMINAL_CLIPBOARD_BYTES || utf8ByteLength(text) > MAX_TERMINAL_CLIPBOARD_BYTES) {
        return null;
    }
    return text;
}

export function writeTerminalClipboard(text: string): boolean {
    if (typeof text !== 'string' || text.length === 0) return false;
    if (text.length > MAX_TERMINAL_CLIPBOARD_BYTES || utf8ByteLength(text) > MAX_TERMINAL_CLIPBOARD_BYTES) {
        return false;
    }
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'terminal-clipboard-write', text }, '*');
        return true;
    }
    if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => {});
        return true;
    }
    return false;
}

export function registerOsc52ClipboardHandler(
    term: XtermTerminal,
    canWrite: () => boolean
): XtermDisposable | undefined {
    return term.parser?.registerOscHandler?.(52, data => {
        if (!canWrite()) return true;
        const text = parseOsc52ClipboardWrite(data);
        if (text !== null) {
            writeTerminalClipboard(text);
        }
        // Always consume OSC 52 (including blocked `?` read queries) without writing back to the PTY.
        return true;
    });
}

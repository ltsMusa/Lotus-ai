/**
 * Lotus AI - Video Stüdyosu: hareket yardımcıları (saf)
 */

export const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export const lerp = (a, b, t) => a + (b - a) * t;

/** 0..1 inside the window [start, start + length] of time `t`. */
export const window01 = (t, start, length) => clamp((t - start) / Math.max(1e-6, length));

export const easeOutCubic = t => 1 - Math.pow(1 - clamp(t), 3);

export const easeInOutCubic = t => { const x = clamp(t); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };

export const easeOutBack = t => { const x = clamp(t); const c1 = 1.5; const c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };

export const easeOutQuint = t => 1 - Math.pow(1 - clamp(t), 5);

/** A small deterministic random generator: the same seed gives the same sequence (so a video renders the same every time). */
export function mulberry32(seed) {

    let state = (seed >>> 0) || 1;

    return () => {

        state = (state + 0x6d2b79f5) >>> 0;

        let value = state;

        value = Math.imul(value ^ (value >>> 15), value | 1);

        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

/** A number from a text (stable): used so every video has its own particle layout. */
export function hashSeed(text) {

    let hash = 2166136261;

    for (const char of String(text ?? "")) {

        hash ^= char.codePointAt(0);

        hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
}

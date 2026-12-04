/**
 * Lotus AI - Video Stüdyosu: renk temaları (saf veri)
 * Her tema: 3 renkli zemin, iki vurgu rengi, yazı rengi ve sahnelerin sırayla kullandığı iki zemin deseni.
 */

export const THEMES = {
    neon: { dark: true, bg: ["#13062e", "#2b0b63", "#0a1c4d"], accent: "#c084fc", accent2: "#22d3ee", text: "#ffffff", muted: "#d8c8ff", glow: true, patterns: ["bokeh", "grid"] },
    sunset: { dark: true, bg: ["#2a0a1f", "#7b1f3f", "#ff7a45"], accent: "#ffd166", accent2: "#ff5d8f", text: "#fff8ef", muted: "#ffe3cf", glow: true, patterns: ["waves", "bokeh"] },
    ocean: { dark: true, bg: ["#021a2d", "#0a4a6e", "#0fa3b1"], accent: "#7ae7ff", accent2: "#5eead4", text: "#f2fcff", muted: "#c9f1f7", glow: false, patterns: ["waves", "bokeh"] },
    forest: { dark: true, bg: ["#04170f", "#0f4a2e", "#3b8f4b"], accent: "#b9f27c", accent2: "#6ee7b7", text: "#f4fff0", muted: "#d3f0cf", glow: false, patterns: ["bokeh", "stripes"] },
    aurora: { dark: true, bg: ["#050b1f", "#0b2f4a", "#3d1a6e"], accent: "#5eead4", accent2: "#a78bfa", text: "#f4f9ff", muted: "#cbd9f5", glow: true, patterns: ["aurora", "stars"] },
    night: { dark: true, bg: ["#05060a", "#10131c", "#1b2030"], accent: "#93c5fd", accent2: "#f0abfc", text: "#f5f7ff", muted: "#b8c0d8", glow: false, patterns: ["stars", "grid"] },
    paper: { dark: false, bg: ["#fbf7ef", "#f2e9d7", "#eadcc0"], accent: "#b45309", accent2: "#0f766e", text: "#241a12", muted: "#5b4a3a", glow: false, patterns: ["stripes", "bokeh"] }
};

export function themeOf(key) {

    return THEMES[key] ?? THEMES.neon;
}

/** "#rrggbb" + alpha → "rgba(r,g,b,a)" */
export function rgba(hex, alpha = 1) {

    const value = String(hex).replace("#", "");

    const full = value.length === 3 ? [...value].map(c => c + c).join("") : value.padEnd(6, "0");

    const number = parseInt(full.slice(0, 6), 16);

    return `rgba(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255}, ${Math.min(1, Math.max(0, alpha))})`;
}

/** The three background colours of a scene: its own `renk:` pair when given, otherwise the theme's. */
export function sceneColors(theme, scene) {

    const [a, b] = scene.colors ?? [];

    if (!a) return { bg: theme.bg, accent: theme.accent, accent2: theme.accent2 };

    // Two colours: dark → bright mix; one colour: shades of it.
    const second = b || a;

    return { bg: [shade(a, -0.62), mix(a, second, 0.35, -0.25), shade(second, -0.1)], accent: theme.dark ? lighten(a) : a, accent2: theme.dark ? lighten(second) : second };
}

function channels(hex) {

    const value = parseInt(String(hex).replace("#", "").padEnd(6, "0").slice(0, 6), 16);

    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex([r, g, b]) {

    return `#${[r, g, b].map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** amount < 0: darker, > 0: lighter */
export function shade(hex, amount) {

    return toHex(channels(hex).map(v => amount < 0 ? v * (1 + amount) : v + (255 - v) * amount));
}

export function lighten(hex) {

    return shade(hex, 0.35);
}

export function mix(a, b, ratio, shadeAmount = 0) {

    const [r1, g1, b1] = channels(a);

    const [r2, g2, b2] = channels(b);

    return shade(toHex([r1 + (r2 - r1) * ratio, g1 + (g2 - g1) * ratio, b1 + (b2 - b1) * ratio]), shadeAmount);
}

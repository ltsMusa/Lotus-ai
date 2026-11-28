/**
 * ==========================================================
 * Lotus AI - API key pool: the rules (pure)
 * ==========================================================
 * No DOM, no network, no storage — everything here can be tested with
 * plain `node --test` (tests/keypool.test.mjs). js/keyPool.js keeps the
 * state in localStorage and runs requests through these rules.
 *
 *  • which provider a pasted key belongs to (by its shape)
 *  • pulling keys out of whatever text the user pasted (many, mixed, messy)
 *  • which key to use next: not resting, not rejected, LEAST USED first
 *  • what to do with a key after a failure (rest it for a while / mark it rejected)
 *
 * Honest limits: a provider's real remaining quota is not readable from
 * a browser (Groq/Gemini/OpenAI do not tell it, CORS hides the headers),
 * so "least used" means the number of requests THIS device made with the
 * key in the current day (month for the search providers). The keys of
 * one provider normally share the same plan, so that is a fair proxy; a
 * key that really is out of quota says so (429) and is rested until the
 * provider's own "retry after", or for a growing pause when it gives none.
 * ==========================================================
 */

import { maskKey } from "./keyTools.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Providers that can hold several keys. `window` = how the usage count resets. */
export const POOL_PROVIDERS = {
    groq: { label: "Groq", kind: "chat", window: "day" },
    gemini: { label: "Gemini", kind: "chat", window: "day" },
    openai: { label: "OpenAI", kind: "chat", window: "day" },
    openrouter: { label: "OpenRouter", kind: "chat", window: "day" },
    tavily: { label: "Tavily", kind: "search", window: "month" },
    jina: { label: "Jina", kind: "search", window: "month" }
};

export const CHAT_PROVIDERS = Object.keys(POOL_PROVIDERS).filter(name => POOL_PROVIDERS[name].kind === "chat");
export const SEARCH_PROVIDERS = Object.keys(POOL_PROVIDERS).filter(name => POOL_PROVIDERS[name].kind === "search");

/** Whole-key shapes. OpenRouter is checked before OpenAI (both start with "sk-"). */
const SHAPES = [
    ["groq", /^gsk_[A-Za-z0-9]{20,100}$/],
    ["gemini", /^AIza[A-Za-z0-9_-]{35}$/],
    ["openrouter", /^sk-or-[A-Za-z0-9_-]{20,250}$/],
    ["openai", /^sk-(?!or-)[A-Za-z0-9_-]{20,250}$/],
    ["tavily", /^tvly-[A-Za-z0-9_-]{16,120}$/],
    ["jina", /^jina_[A-Za-z0-9_-]{20,250}$/]
];

/** @returns {string|null} the provider this exact key belongs to, or null */
export function classifyKey(key) {

    const value = String(key ?? "").trim();

    for (const [provider, shape] of SHAPES) if (shape.test(value)) return provider;

    return null;
}

export const LIMITS = {
    textChars: 200_000,
    keys: 300,
    unknown: 50,
    keyChars: 400,
    perProvider: 60
};

/**
 * Finds every key in a pasted text — one per line, separated by spaces or
 * commas, inside quotes, after "NAME=", in a mess of different providers.
 * @returns {{ found: { provider: string, key: string }[], unknown: number, duplicates: number, truncated: boolean }}
 */
export function extractKeys(text) {

    const source = String(text ?? "").slice(0, LIMITS.textChars);

    const found = [];
    const seen = new Set();

    let unknown = 0;
    let duplicates = 0;
    let truncated = String(text ?? "").length > LIMITS.textChars;

    for (const token of source.match(/[A-Za-z0-9_-]{8,}/g) ?? []) {

        if (token.length > LIMITS.keyChars) { unknown++; continue; }

        const provider = classifyKey(token);

        if (!provider) {

            // Only something that was clearly meant as a key counts as "not recognised".
            if (token.length >= 24 && /\d/.test(token) && /[A-Za-z]/.test(token)) unknown++;

            continue;
        }

        if (seen.has(token)) { duplicates++; continue; }

        if (found.length >= LIMITS.keys) { truncated = true; continue; }

        seen.add(token);

        found.push({ provider, key: token });
    }

    return { found, unknown: Math.min(unknown, LIMITS.unknown), duplicates, truncated };
}

/** Text keys only (a number or object in a damaged save is not a key); trimmed, de-duplicated, order kept, capped. */
export function uniqueKeys(list, max = LIMITS.perProvider) {

    const out = [];

    for (const item of Array.isArray(list) ? list : []) {

        if (typeof item !== "string") continue;

        const key = item.trim();

        if (key && key.length <= LIMITS.keyChars && !out.includes(key)) out.push(key);

        if (out.length >= max) break;
    }

    return out;
}

// ----------------------------------------------------------
// State: one small record per key, never the key itself
// ----------------------------------------------------------

/** A short, stable label for a key (FNV-1a, two seeds). The state never holds the key. */
export function fingerprint(provider, key) {

    const text = `${provider}:${key}`;

    let a = 0x811c9dc5;
    let b = 0x01000193 ^ 0x9e3779b9;

    for (let index = 0; index < text.length; index++) {

        const code = text.charCodeAt(index);

        a = Math.imul(a ^ code, 0x01000193) >>> 0;
        b = Math.imul(b + code, 0x85ebca6b) >>> 0;
        b ^= b >>> 13;
    }

    return `${provider}.${a.toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

/** The counting period a use belongs to: the UTC day, or the UTC month for the search providers. */
export function bucketOf(provider, now = Date.now()) {

    const iso = new Date(now).toISOString();

    return POOL_PROVIDERS[provider]?.window === "month" ? iso.slice(0, 7) : iso.slice(0, 10);
}

const blank = () => ({ bucket: "", n: 0, until: 0, strikes: 0, invalid: false, lastUsed: 0, reason: "" });

function entryOf(state, provider, key) {

    const id = fingerprint(provider, key);

    if (!state[id] || typeof state[id] !== "object") state[id] = blank();

    return state[id];
}

/** Requests made with this key in the current period. */
export function usageOf(state, provider, key, now = Date.now()) {

    const entry = state[fingerprint(provider, key)];

    return entry && entry.bucket === bucketOf(provider, now) ? Math.max(0, Number(entry.n) || 0) : 0;
}

/** Counted when a request starts, so two requests at the same time do not pick the same key. */
export function recordUse(state, provider, key, now = Date.now()) {

    const entry = entryOf(state, provider, key);

    const bucket = bucketOf(provider, now);

    if (entry.bucket !== bucket) { entry.bucket = bucket; entry.n = 0; }

    entry.n += 1;
    entry.lastUsed = now;

    return state;
}

export function recordSuccess(state, provider, key) {

    const entry = entryOf(state, provider, key);

    entry.strikes = 0;
    entry.until = 0;
    entry.invalid = false;
    entry.reason = "";

    return state;
}

/** Rest after a quota failure: the provider's own "retry after" when it gave one, else 2 → 6 → 18 → 54 → 120 minutes. */
export function restAfterQuota(strikes, retryAfterMs = 0) {

    const given = Number(retryAfterMs);

    if (Number.isFinite(given) && given > 0) return Math.min(DAY, Math.max(30 * 1000, given));

    return Math.min(2 * HOUR, 2 * MINUTE * 3 ** Math.min(Math.max(strikes, 0), 4));
}

export const INVALID_REST_MS = 7 * DAY;

/**
 * What a failure means for the key.
 *  AUTH                        → rejected (wrong, revoked, no permission): left alone for a week, or until the user tries it again
 *  RATE_LIMIT / KEYS_EXHAUSTED → out of quota or asked to slow down: rests, then comes back
 *  anything else               → not the key's fault: nothing changes
 * @returns {boolean} true when the key was penalised (the caller may try the next key)
 */
export function recordFailure(state, provider, key, code, { retryAfterMs = 0, now = Date.now() } = {}) {

    if (code !== "AUTH" && code !== "RATE_LIMIT" && code !== "KEYS_EXHAUSTED") return false;

    const entry = entryOf(state, provider, key);

    // The request did not use up quota (it was refused): take back the count made at the start.
    if (entry.n > 0 && entry.bucket === bucketOf(provider, now)) entry.n -= 1;

    if (code === "AUTH") {

        entry.invalid = true;
        entry.until = now + INVALID_REST_MS;
        entry.reason = "AUTH";

        return true;
    }

    entry.until = now + restAfterQuota(entry.strikes, retryAfterMs);
    entry.strikes += 1;
    entry.reason = "RATE_LIMIT";
    entry.invalid = false;

    return true;
}

/** The user presses "try again": forget the penalties of these keys (the usage count stays). */
export function forgive(state, provider, keys) {

    for (const key of keys) {

        const entry = state[fingerprint(provider, key)];

        if (entry) { entry.until = 0; entry.strikes = 0; entry.invalid = false; entry.reason = ""; }
    }

    return state;
}

/** Drops the records of keys that are no longer in any pool. */
export function prune(state, liveFingerprints) {

    const live = new Set(liveFingerprints);

    for (const id of Object.keys(state)) if (!live.has(id)) delete state[id];

    return state;
}

// ----------------------------------------------------------
// Choosing
// ----------------------------------------------------------

/**
 * Keys of one provider in the order they should be tried:
 * least used first; with equal use, the one used longest ago (so equal keys take turns);
 * with equal everything, the order the user added them.
 * @returns {{ ready: string[], resting: { key: string, until: number, reason: string }[], rejected: string[] }}
 */
export function orderKeys(provider, keys, state, now = Date.now()) {

    const ready = [];
    const resting = [];
    const rejected = [];

    uniqueKeys(keys).forEach((key, index) => {

        const entry = state[fingerprint(provider, key)];

        if (entry && entry.invalid && entry.until > now) { rejected.push(key); return; }

        if (entry && entry.until > now) { resting.push({ key, until: entry.until, reason: entry.reason || "RATE_LIMIT" }); return; }

        ready.push({ key, index, used: usageOf(state, provider, key, now), last: entry ? Number(entry.lastUsed) || 0 : 0 });
    });

    ready.sort((a, b) => a.used - b.used || a.last - b.last || a.index - b.index);

    resting.sort((a, b) => a.until - b.until);

    return { ready: ready.map(item => item.key), resting, rejected };
}

/**
 * One line per key for the settings screen.
 * status: "next" (will be used next) | "ready" | "resting" | "rejected"
 */
export function describePool(provider, keys, state, now = Date.now()) {

    const order = orderKeys(provider, keys, state, now);

    const next = order.ready[0];

    return uniqueKeys(keys).map(key => {

        const entry = state[fingerprint(provider, key)];

        let status = "ready";
        let until = 0;

        if (order.rejected.includes(key)) status = "rejected";
        else if (order.resting.some(item => item.key === key)) { status = "resting"; until = entry.until; }
        else if (key === next) status = "next";

        return { key, masked: maskKey(key), status, until, used: usageOf(state, provider, key, now) };
    });
}

/** "12 dk", "3 sa", "2 gün" — how long until a resting key comes back. */
export function waitText(ms) {

    const value = Math.max(0, Number(ms) || 0);

    if (value < 90 * 1000) return "1 dk";

    if (value < 90 * MINUTE) return `${Math.round(value / MINUTE)} dk`;

    if (value < 36 * HOUR) return `${Math.round(value / HOUR)} sa`;

    return `${Math.round(value / DAY)} gün`;
}

/**
 * Most keys one request walks through before giving up. A refused key answers within a moment,
 * so a pile of dead keys costs seconds, not minutes — and each one is marked, so the next message
 * starts with the ones not yet tried. (Timeouts and network errors are never retried with another key.)
 */
export const MAX_ATTEMPTS = 25;

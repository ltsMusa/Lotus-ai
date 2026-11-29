/**
 * ==========================================================
 * Lotus AI - API key pool: state and the request runner
 * ==========================================================
 * Several keys per provider (Groq, Gemini, OpenAI, OpenRouter, and the
 * search providers Tavily / Jina). Every request goes through
 * `withKeyPool(provider, attempt)`:
 *
 *   1. the LEAST USED key that is neither resting nor rejected is chosen
 *   2. a key the provider refuses (401/403, "API key not valid") is marked
 *      rejected and the next key is tried at once; a key that is out of
 *      quota (429/402/Tavily 432) rests for the provider's "retry after"
 *      (or a growing pause) and the next key is tried at once
 *   3. any other failure (network, timeout, server error, Stop button) is
 *      not the key's fault — it goes up unchanged, exactly as before
 *   4. when every key is spent, the provider as a whole reports quota/auth
 *      trouble and js/router.js moves on to the next provider
 *
 * The rules are in js/keyPoolPolicy.js (pure, tested); this file only
 * keeps the small per-key records in localStorage (never the keys).
 * ==========================================================
 */

import config from "./config.js";
import { ProviderError } from "./providers/providerError.js";
import {
    POOL_PROVIDERS,
    MAX_ATTEMPTS,
    uniqueKeys,
    fingerprint,
    orderKeys,
    describePool,
    recordUse,
    recordSuccess,
    recordFailure,
    forgive,
    prune,
    waitText
} from "./keyPoolPolicy.js";

const STATE_KEY = "lotus_key_pool_v1";

function readState() {

    try {

        const data = JSON.parse(localStorage.getItem(STATE_KEY) || "{}");

        return data && typeof data === "object" && !Array.isArray(data) ? data : {};

    } catch {

        return {};
    }
}

function writeState(state) {

    try {

        localStorage.setItem(STATE_KEY, JSON.stringify(state));

    } catch {

        // storage unavailable — the records then only live for this request
    }

    try {

        window.dispatchEvent(new CustomEvent("lotus:key-pool-changed"));

    } catch {

        // no window (tests)
    }
}

/** Which search provider a search key belongs to: a forced choice in settings, else its prefix. */
export function searchProviderOf(key) {

    if (config.searchProvider === "tavily" || config.searchProvider === "jina") return config.searchProvider;

    return /^tvly-/i.test(String(key)) ? "tavily" : "jina";
}

export function searchKeysOf(provider) {

    return config.getSearchKeys().filter(key => searchProviderOf(key) === provider);
}

/** The keys a provider has right now, as the settings hold them. */
export function poolKeys(provider) {

    if (provider === "tavily" || provider === "jina") return searchKeysOf(provider);

    return config.getProviderKeys(provider);
}

/**
 * Runs `attempt(key)` with the best key, moving to the next key when this one is refused or spent.
 * @template T
 * @param {string} provider  "groq" | "gemini" | "openai" | "openrouter" | "tavily" | "jina"
 * @param {(key: string) => Promise<T>} attempt  must throw a ProviderError (with .code) on a failure
 * @param {{ keys?: string[], label?: string, now?: () => number }} [options]
 * @returns {Promise<T>}
 */
export async function withKeyPool(provider, attempt, { keys = poolKeys(provider), label = POOL_PROVIDERS[provider]?.label || provider, now = Date.now } = {}) {

    const list = uniqueKeys(keys);

    if (!list.length) throw new ProviderError(`${label} API anahtarı ayarlanmamış.`, "NO_KEY");

    const tried = new Set();

    for (let round = 0; round < MAX_ATTEMPTS; round++) {

        const state = readState();

        const key = orderKeys(provider, list, state, now()).ready.find(candidate => !tried.has(candidate));

        if (!key) break;

        tried.add(key);

        recordUse(state, provider, key, now());

        writeState(state);

        try {

            const result = await attempt(key);

            const after = readState();

            recordSuccess(after, provider, key);

            writeState(after);

            return result;

        } catch (error) {

            const after = readState();

            const penalised = recordFailure(after, provider, key, error?.code, { retryAfterMs: error?.retryAfterMs, now: now() });

            writeState(after);

            // Not the key's fault (network, timeout, Stop, server error, wrong model…): unchanged.
            if (!penalised) throw error;
        }
    }

    throw exhaustedError(provider, list, label, now());
}

/** Every key was refused or is resting: say it in the provider's name so the router parks the provider the right way. */
function exhaustedError(provider, list, label, now) {

    const order = orderKeys(provider, list, readState(), now);

    // Some key will be back after a rest → this is a quota situation, not a dead provider.
    if (order.resting.length) {

        const wait = Math.max(0, order.resting[0].until - now);

        return new ProviderError(`${label} anahtarlarının hepsi dinleniyor (en yakını ${waitText(wait)} sonra).`, "RATE_LIMIT", { retryAfterMs: wait });
    }

    // The walk stopped at its limit while untried keys are left: a short pause, not a verdict on the provider.
    if (order.ready.length) return new ProviderError(`${label}: denenmemiş anahtarlar kaldı, sonraki mesajda devam edilecek.`, "UNKNOWN");

    return new ProviderError(`${label} anahtarlarının hiçbiri kabul edilmedi.`, "AUTH");
}

// ----------------------------------------------------------
// For the settings screen
// ----------------------------------------------------------

export const KeyPool = {

    /** [{ key, masked, status: "next"|"ready"|"resting"|"rejected", until, used }] */
    describe(provider, now = Date.now()) {

        return describePool(provider, poolKeys(provider), readState(), now);
    },

    /** Forget the penalties of every key of this provider (the "try again" button). */
    retryAll(provider) {

        const state = readState();

        forgive(state, provider, poolKeys(provider));

        writeState(state);
    },

    /** Forget the penalty of one key (after the user tested it successfully). */
    clear(provider, key) {

        const state = readState();

        forgive(state, provider, [key]);

        writeState(state);
    },

    /** Marks a key rejected right away (the test found it invalid). */
    reject(provider, key, now = Date.now()) {

        const state = readState();

        recordFailure(state, provider, key, "AUTH", { now });

        writeState(state);
    },

    /** Drops the records of keys the user removed. */
    tidy() {

        const live = [];

        for (const provider of Object.keys(POOL_PROVIDERS)) {

            for (const key of poolKeys(provider)) live.push(fingerprint(provider, key));
        }

        const state = readState();

        const before = Object.keys(state).length;

        prune(state, live);

        if (Object.keys(state).length !== before) writeState(state);
    }
};

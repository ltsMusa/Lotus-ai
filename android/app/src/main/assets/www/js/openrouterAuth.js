/**
 * ==========================================================
 * Lotus AI - "OpenRouter ile bağlan" (OAuth PKCE) — pure helpers
 * ==========================================================
 * OpenRouter is the one free-model provider that lets an app obtain
 * the user's OWN api key after the user approves it in the browser:
 *
 *   1. the app opens  openrouter.ai/auth?callback_url=…&code_challenge=…
 *      (the user signs in at OpenRouter and taps "Authorize")
 *   2. OpenRouter sends the user back with  ?code=…
 *      — or, when the app has no address to be sent back to (the
 *      Android app), the page shows the code and the user copies it
 *   3. the app trades  code + verifier  for the key:
 *      POST https://openrouter.ai/api/v1/auth/keys
 *
 * The key is created in the user's own OpenRouter account (they can
 * revoke it there at any time); the app never sees a password.
 *
 * Everything here is pure (no DOM, no network at import time, `fetch`
 * and storage are injectable) so tests/openrouter.test.mjs can run it
 * with plain `node --test`. js/keyWizard.js does the screens.
 *
 * Honest limits:
 *  • OpenRouter documents https and localhost callbacks only, so the
 *    Android app (whose page is not a web address) uses the "copy the
 *    code" way instead of a lotusai:// callback.
 *  • The free router (`openrouter/free`) has lower rate limits than a
 *    paid model and can be unavailable at busy times.
 * ==========================================================
 */

import { classifyKey } from "./keyPoolPolicy.js";

export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";

export const OPENROUTER_KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";

/** The model id that picks a free model for every request. */
export const FREE_MODEL = "openrouter/free";

/** What js/config.js ships as the OpenRouter model (a PAID one). */
export const DEFAULT_PAID_MODEL = "openai/gpt-4o-mini";

/** The label the key gets in the user's OpenRouter account. */
export const KEY_LABEL = "Lotus AI";

const PENDING_KEY = "lotus_openrouter_pending";

/** OpenRouter's code lives 10 minutes; signing in first can take a while, so wait longer for the start. */
export const PENDING_MAX_AGE_MS = 30 * 60 * 1000;

/** Query parameters the return address carries (removed from the address bar after use). */
export const CALLBACK_PARAMS = ["code", "state"];

// ----------------------------------------------------------
// PKCE
// ----------------------------------------------------------

/** @returns {string} base64url without padding */
export function base64Url(bytes) {

    let binary = "";

    for (const byte of bytes) binary += String.fromCharCode(byte);

    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Random URL-safe text: 43–128 characters is what PKCE allows for a verifier. */
export function randomToken(byteLength = 48, cryptoApi = globalThis.crypto) {

    if (!cryptoApi?.getRandomValues) throw new Error("no-crypto");

    return base64Url(cryptoApi.getRandomValues(new Uint8Array(byteLength)));
}

/** S256 challenge of a verifier. */
export async function challengeFor(verifier, cryptoApi = globalThis.crypto) {

    if (!cryptoApi?.subtle?.digest) throw new Error("no-crypto");

    const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(String(verifier)));

    return base64Url(new Uint8Array(digest));
}

// ----------------------------------------------------------
// Where the user is sent back to
// ----------------------------------------------------------

/**
 * The address OpenRouter sends the user back to, or "" when there is none
 * it would accept (then the "copy the code" way is used).
 * @param {{ origin?: string, pathname?: string }} location
 * @param {{ native?: boolean }} [options]  native = inside the Android app
 */
export function callbackUrlFor(location = {}, { native = false } = {}) {

    if (native) return "";

    const origin = String(location.origin ?? "");

    const https = /^https:\/\/[^/]+$/.test(origin);
    const localhost = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

    if (!https && !localhost) return "";

    const pathname = String(location.pathname ?? "/");

    return `${origin}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
}

/**
 * The page the user is sent to.
 * @param {{ challenge: string, state: string, callbackUrl?: string, label?: string }} input
 */
export function buildAuthUrl({ challenge, state = "", callbackUrl = "", label = KEY_LABEL }) {

    const url = new URL(OPENROUTER_AUTH_URL);

    if (callbackUrl) url.searchParams.set("callback_url", callbackUrl);

    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");

    if (state && callbackUrl) url.searchParams.set("state", state);

    if (label) url.searchParams.set("key_label", label);

    return url.toString();
}

// ----------------------------------------------------------
// "A connection is under way" (survives the trip to OpenRouter and back)
// ----------------------------------------------------------

function safeStorage(storage) {

    if (storage) return storage;

    try {

        return typeof localStorage !== "undefined" ? localStorage : null;

    } catch {

        return null;
    }
}

/**
 * @param {{ verifier: string, state: string, mode: "redirect"|"code" }} pending
 * @returns {boolean} false when it could not be remembered (then the way back cannot work)
 */
export function savePending(pending, now = Date.now(), storage) {

    const target = safeStorage(storage);

    if (!target) return false;

    try {

        target.setItem(PENDING_KEY, JSON.stringify({
            verifier: String(pending.verifier),
            state: String(pending.state ?? ""),
            mode: pending.mode === "code" ? "code" : "redirect",
            at: now
        }));

        return true;

    } catch {

        return false;
    }
}

/** @returns {{ verifier: string, state: string, mode: string, at: number } | null} null when none or too old */
export function readPending(now = Date.now(), storage) {

    try {

        const raw = safeStorage(storage)?.getItem(PENDING_KEY);

        if (!raw) return null;

        const value = JSON.parse(raw);

        const age = now - Number(value?.at);

        if (typeof value?.verifier !== "string" || value.verifier.length < 43) return null;

        if (!Number.isFinite(age) || age < 0 || age > PENDING_MAX_AGE_MS) return null;

        return {
            verifier: value.verifier,
            state: typeof value.state === "string" ? value.state : "",
            mode: value.mode === "code" ? "code" : "redirect",
            at: Number(value.at)
        };

    } catch {

        return null;
    }
}

export function clearPending(storage) {

    try { safeStorage(storage)?.removeItem(PENDING_KEY); } catch { /* storage unavailable */ }
}

// ----------------------------------------------------------
// Reading what OpenRouter sends back
// ----------------------------------------------------------

/** Authorization codes are opaque; this only filters out text that cannot be one. */
const CODE_SHAPE = /^[A-Za-z0-9._~-]{10,300}$/;

/** Starts of the api keys the app knows (a half-copied key must not pass for a code either). */
const KEY_PREFIX = /^(gsk_|AIza|sk-|tvly-|jina_)/;

/** @returns {boolean} true for text that could be an authorization code */
export function looksLikeCode(text) {

    const value = String(text ?? "").trim();

    // A finished api key is not a code (the user pasted the wrong thing).
    return CODE_SHAPE.test(value) && !classifyKey(value) && !KEY_PREFIX.test(value);
}

/**
 * Reads `?code=…&state=…` from the address the user came back to.
 * Only reports a callback when a connection of ours is under way, so a
 * stray or forged link cannot make the app trade somebody else's code.
 * @param {string} search  location.search
 * @param {ReturnType<typeof readPending>} pending
 * @returns {{ present: boolean, ok: boolean, code: string, reason: string }}
 */
export function parseCallback(search, pending) {

    const none = { present: false, ok: false, code: "", reason: "" };

    let params;

    try {

        params = new URLSearchParams(String(search ?? ""));

    } catch {

        return none;
    }

    if (!params.has("code")) return none;

    // Without a connection of ours under way the "code" is somebody else's business (leave it alone).
    if (!pending || pending.mode !== "redirect") return none;

    const code = params.get("code") ?? "";
    const state = params.get("state");

    if (!CODE_SHAPE.test(code)) return { present: true, ok: false, code: "", reason: "bad-code" };

    // The state is ours alone: when it comes back it must be the one we sent.
    // (PKCE already makes a foreign code useless; this is the second lock.)
    if (state !== null && state !== pending.state) return { present: true, ok: false, code: "", reason: "state" };

    return { present: true, ok: true, code, reason: "" };
}

/** The address without the return parameters (keeps everything else). */
export function stripCallbackParams(search) {

    const params = new URLSearchParams(String(search ?? ""));

    for (const name of CALLBACK_PARAMS) params.delete(name);

    const text = params.toString();

    return text ? `?${text}` : "";
}

// ----------------------------------------------------------
// The code → key trade
// ----------------------------------------------------------

/**
 * @param {{ code: string, verifier: string, fetchImpl?: typeof fetch, signal?: AbortSignal }} input
 * @returns {Promise<{ ok: true, key: string } | { ok: false, reason: string, message: string }>}
 */
export async function exchangeCode({ code, verifier, fetchImpl = globalThis.fetch, signal }) {

    let response;

    try {

        response = await fetchImpl(OPENROUTER_KEYS_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: String(code), code_verifier: String(verifier), code_challenge_method: "S256" }),
            signal
        });

    } catch (error) {

        if (error?.name === "AbortError") return { ok: false, reason: "aborted", message: "" };

        return {
            ok: false,
            reason: "network",
            message: "OpenRouter’a ulaşılamadı. İnternetini kontrol et ve tekrar dene."
        };
    }

    if (!response.ok) {

        if (response.status === 403 || response.status === 400) {

            return {
                ok: false,
                reason: "code",
                message: "Kod geçersiz ya da süresi dolmuş (10 dakika geçerli, bir kez kullanılır). Baştan başlayalım."
            };
        }

        if (response.status === 429 || response.status >= 500) {

            return { ok: false, reason: "busy", message: "OpenRouter şu an yanıt vermiyor. Biraz sonra tekrar dene." };
        }

        return { ok: false, reason: "failed", message: `OpenRouter anahtarı vermedi (hata ${response.status}).` };
    }

    let data;

    try {

        data = await response.json();

    } catch {

        data = null;
    }

    const key = String(data?.key ?? "").trim();

    if (classifyKey(key) !== "openrouter") {

        return { ok: false, reason: "shape", message: "OpenRouter’dan beklenmeyen bir yanıt geldi. Tekrar dene." };
    }

    return { ok: true, key };
}

// ----------------------------------------------------------
// What to change once the key is in
// ----------------------------------------------------------

/**
 * A key from a fresh OpenRouter account has no credit: the app's default
 * model (paid) would answer 402 on the first message. Switch to the free
 * router unless the user chose a model themselves.
 * @returns {string} the model to use
 */
export function modelAfterConnect(currentModel) {

    const model = String(currentModel ?? "").trim();

    if (!model || model === DEFAULT_PAID_MODEL) return FREE_MODEL;

    return model;
}

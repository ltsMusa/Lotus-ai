// Tests for "OpenRouter ile bağlan" (js/openrouterAuth.js) and its wiring.
// Run:  node --test tests/openrouter.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
    OPENROUTER_AUTH_URL,
    OPENROUTER_KEYS_URL,
    FREE_MODEL,
    DEFAULT_PAID_MODEL,
    PENDING_MAX_AGE_MS,
    base64Url,
    randomToken,
    challengeFor,
    callbackUrlFor,
    buildAuthUrl,
    savePending,
    readPending,
    clearPending,
    looksLikeCode,
    parseCallback,
    stripCallbackParams,
    exchangeCode,
    modelAfterConnect
} from "../js/openrouterAuth.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Made-up, and not 64 hex digits (the real shape), so secret scanners leave the fixture alone.
const KEY = "sk-or-v1-aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3kL5mN7pQ";

/** Tiny in-memory Storage. */
function memoryStorage() {

    const data = new Map();

    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: key => { data.delete(key); }
    };
}

const reply = (status, body) => async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {

        if (body === undefined) throw new Error("not json");

        return body;
    }
});

// ---------------- PKCE ----------------

test("the S256 challenge matches the RFC 7636 example", async () => {

    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

    assert.equal(await challengeFor(verifier, webcrypto), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("random tokens are URL-safe, long enough for PKCE and different every time", () => {

    const a = randomToken(48, webcrypto);
    const b = randomToken(48, webcrypto);

    assert.match(a, /^[A-Za-z0-9_-]+$/);
    assert.ok(a.length >= 43 && a.length <= 128, `verifier length ${a.length}`);
    assert.notEqual(a, b);
    assert.equal(base64Url(new Uint8Array([251, 255, 254])), "-__-");
    assert.throws(() => randomToken(48, {}), /no-crypto/);
});

// ---------------- the return address ----------------

test("callbackUrlFor: https and localhost pages are sent back to; the app and other origins are not", () => {

    assert.equal(callbackUrlFor({ origin: "https://lotus.example.com", pathname: "/" }), "https://lotus.example.com/");
    assert.equal(callbackUrlFor({ origin: "https://lotus.example.com", pathname: "/chat/" }), "https://lotus.example.com/chat/");
    assert.equal(callbackUrlFor({ origin: "http://localhost:8080", pathname: "/" }), "http://localhost:8080/");
    assert.equal(callbackUrlFor({ origin: "http://127.0.0.1:3000", pathname: "/" }), "http://127.0.0.1:3000/");

    // OpenRouter documents https and localhost only.
    assert.equal(callbackUrlFor({ origin: "http://192.168.1.20:8080", pathname: "/" }), "");
    assert.equal(callbackUrlFor({ origin: "file://", pathname: "/index.html" }), "");
    assert.equal(callbackUrlFor({ origin: "null", pathname: "/" }), "");

    // Inside the Android app (https://appassets…) the page is not a web address OpenRouter could open.
    assert.equal(callbackUrlFor({ origin: "https://appassets.androidplatform.net", pathname: "/assets/www/index.html" }, { native: true }), "");
});

test("buildAuthUrl: challenge always, callback and state only with a return address", () => {

    const withCallback = new URL(buildAuthUrl({ challenge: "abc", state: "xyz", callbackUrl: "https://lotus.example.com/" }));

    assert.equal(`${withCallback.origin}${withCallback.pathname}`, OPENROUTER_AUTH_URL);
    assert.equal(withCallback.searchParams.get("callback_url"), "https://lotus.example.com/");
    assert.equal(withCallback.searchParams.get("code_challenge"), "abc");
    assert.equal(withCallback.searchParams.get("code_challenge_method"), "S256");
    assert.equal(withCallback.searchParams.get("state"), "xyz");
    assert.equal(withCallback.searchParams.get("key_label"), "Lotus AI");

    const headless = new URL(buildAuthUrl({ challenge: "abc", state: "xyz" }));

    assert.equal(headless.searchParams.has("callback_url"), false, "no callback → OpenRouter shows the code");
    assert.equal(headless.searchParams.has("state"), false);
    assert.equal(headless.searchParams.get("code_challenge"), "abc");
});

// ---------------- the "connection under way" memory ----------------

test("pending: kept, expires, and is cleared", () => {

    const storage = memoryStorage();
    const verifier = "v".repeat(64);

    assert.equal(readPending(1000, storage), null);

    assert.equal(savePending({ verifier, state: "s1", mode: "redirect" }, 1000, storage), true);

    assert.deepEqual(readPending(1000 + 60_000, storage), { verifier, state: "s1", mode: "redirect", at: 1000 });
    assert.equal(readPending(1000 + PENDING_MAX_AGE_MS + 1, storage), null, "too old");
    assert.equal(readPending(500, storage), null, "a clock that went backwards");

    clearPending(storage);

    assert.equal(readPending(1000, storage), null);
});

test("pending: broken or tiny stored values are ignored; unwritable storage is reported", () => {

    const storage = memoryStorage();

    storage.setItem("lotus_openrouter_pending", "{nope");
    assert.equal(readPending(1000, storage), null);

    storage.setItem("lotus_openrouter_pending", JSON.stringify({ verifier: "short", state: "", mode: "code", at: 1000 }));
    assert.equal(readPending(1000, storage), null, "a verifier below the PKCE minimum is not ours");

    const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };

    assert.equal(savePending({ verifier: "v".repeat(64), state: "s" }, 1, broken), false);
    assert.equal(readPending(1, broken), null);
    assert.doesNotThrow(() => clearPending(broken));
});

// ---------------- reading the callback ----------------

test("parseCallback accepts only a code that matches a connection of ours", () => {

    const pending = { verifier: "v".repeat(64), state: "state-1", mode: "redirect", at: 1 };

    assert.deepEqual(parseCallback("?code=abcdef1234567890&state=state-1", pending), { present: true, ok: true, code: "abcdef1234567890", reason: "" });

    // OpenRouter may not echo the state back: PKCE still locks the code to our verifier.
    assert.equal(parseCallback("?code=abcdef1234567890", pending).ok, true);

    const wrongState = parseCallback("?code=abcdef1234567890&state=other", pending);

    assert.equal(wrongState.present, true);
    assert.equal(wrongState.ok, false);
    assert.equal(wrongState.reason, "state");

    assert.equal(parseCallback("?code=%3Cscript%3E", pending).reason, "bad-code");

    // Not ours: no connection under way, or one waiting for a pasted code → left alone.
    assert.equal(parseCallback("?code=abcdef1234567890&state=state-1", null).present, false);
    assert.equal(parseCallback("?code=abcdef1234567890", { ...pending, mode: "code" }).present, false);
    assert.equal(parseCallback("?other=1", pending).present, false);
    assert.equal(parseCallback("", pending).present, false);
});

test("stripCallbackParams removes code and state and keeps the rest", () => {

    assert.equal(stripCallbackParams("?code=abc&state=xyz"), "");
    assert.equal(stripCallbackParams("?share=1&code=abc&state=xyz"), "?share=1");
    assert.equal(stripCallbackParams(""), "");
});

test("looksLikeCode: a pasted code yes; keys, sentences and junk no", () => {

    assert.equal(looksLikeCode("a1b2c3d4-e5f6-7890-abcd-ef1234567890"), true);
    assert.equal(looksLikeCode("  Zm9vYmFyYmF6cXV4MTIzNDU2  "), true);

    assert.equal(looksLikeCode(KEY), false, "a finished key is not a code");
    assert.equal(looksLikeCode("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"), false);
    assert.equal(looksLikeCode("gsk_halfcopiedkey"), false, "the start of a key is not a code");
    assert.equal(looksLikeCode("two words here"), false);
    assert.equal(looksLikeCode("short"), false);
    assert.equal(looksLikeCode(""), false);
    assert.equal(looksLikeCode(null), false);
    assert.equal(looksLikeCode("x".repeat(500)), false);
});

// ---------------- the trade ----------------

test("exchangeCode posts the code and verifier to OpenRouter and returns the key", async () => {

    let seen;

    const result = await exchangeCode({
        code: "code-123456",
        verifier: "v".repeat(64),
        fetchImpl: async (url, init) => {

            seen = { url, init };

            return reply(200, { key: KEY, user_id: "user_1" })();
        }
    });

    assert.deepEqual(result, { ok: true, key: KEY });
    assert.equal(seen.url, OPENROUTER_KEYS_URL);
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.headers["Content-Type"], "application/json");
    assert.equal(seen.init.headers.Authorization, undefined, "no auth header: the code is the credential");
    assert.deepEqual(JSON.parse(seen.init.body), { code: "code-123456", code_verifier: "v".repeat(64), code_challenge_method: "S256" });
});

test("exchangeCode: every failure has a Turkish message and a reason", async () => {

    const run = fetchImpl => exchangeCode({ code: "code-123456", verifier: "v".repeat(64), fetchImpl });

    const expired = await run(reply(403, {}));

    assert.equal(expired.ok, false);
    assert.equal(expired.reason, "code");
    assert.match(expired.message, /süresi dolmuş/);

    assert.equal((await run(reply(400, {}))).reason, "code");
    assert.equal((await run(reply(429, {}))).reason, "busy");
    assert.equal((await run(reply(503, {}))).reason, "busy");
    assert.equal((await run(reply(404, {}))).reason, "failed");

    const offline = await run(async () => { throw new TypeError("Failed to fetch"); });

    assert.equal(offline.reason, "network");
    assert.match(offline.message, /ulaşılamadı/);

    const aborted = await run(async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); });

    assert.equal(aborted.reason, "aborted");
    assert.equal(aborted.message, "");

    assert.equal((await run(reply(200, {}))).reason, "shape", "no key in the answer");
    assert.equal((await run(reply(200, { key: "not-a-key" }))).reason, "shape");
    assert.equal((await run(reply(200, undefined))).reason, "shape", "an answer that is not JSON");
});

// ---------------- the model ----------------

test("a fresh key switches the paid default model to the free router, but never overrides a choice", () => {

    assert.equal(FREE_MODEL, "openrouter/free");
    assert.equal(modelAfterConnect(DEFAULT_PAID_MODEL), FREE_MODEL);
    assert.equal(modelAfterConnect(""), FREE_MODEL);
    assert.equal(modelAfterConnect(undefined), FREE_MODEL);
    assert.equal(modelAfterConnect("anthropic/claude-3.5-sonnet"), "anthropic/claude-3.5-sonnet");
    assert.equal(modelAfterConnect("meta-llama/llama-3.3-70b-instruct:free"), "meta-llama/llama-3.3-70b-instruct:free");
});

test("the paid default the module assumes is the one config.js ships", async () => {

    const config = await readFile(join(root, "js/config.js"), "utf8");

    assert.match(config, new RegExp(`openrouter:[^}]*model: "${DEFAULT_PAID_MODEL}"`, "s"));
});

// ---------------- wiring ----------------

test("the wizard offers OpenRouter first and handles the way back; the worker caches the module", async () => {

    const wizard = await readFile(join(root, "js/keyWizard.js"), "utf8");
    const worker = await readFile(join(root, "sw.js"), "utf8");

    assert.match(wizard, /data-action="openrouter"/);
    assert.ok(wizard.indexOf('data-action="openrouter"') < wizard.indexOf('data-provider="groq"'), "OpenRouter card comes first");
    assert.match(wizard, /handleReturn\(\);/);
    assert.match(wizard, /history\.replaceState/);
    assert.match(worker, /"\.\/js\/openrouterAuth\.js"/);

    // The verifier and the code never travel in a URL we control.
    const auth = await readFile(join(root, "js/openrouterAuth.js"), "utf8");

    assert.doesNotMatch(auth, /searchParams\.set\("code_verifier"/);
});

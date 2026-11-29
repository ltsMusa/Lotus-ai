// Tests for the API key pool: the rules (js/keyPoolPolicy.js), the runner (js/keyPool.js),
// the keys kept in config, and how providers and the streaming helper report a refused key.
// Run:  node --test tests/keypool.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
    key: index => [...store.keys()][index] ?? null,
    get length() { return store.size; }
};

const policy = await import("../js/keyPoolPolicy.js");
const { ProviderError, classifyHttpStatus, retryAfterMs, errorFromResponse } = await import("../js/providers/providerError.js");
const { default: config } = await import("../js/config.js");
const { withKeyPool, KeyPool, searchKeysOf, searchProviderOf } = await import("../js/keyPool.js");
const { streamSSE } = await import("../js/streaming.js");
const { default: GroqProvider } = await import("../js/providers/groq.js");

const {
    classifyKey, extractKeys, uniqueKeys, fingerprint, bucketOf, usageOf, recordUse, recordSuccess, recordFailure,
    restAfterQuota, forgive, prune, orderKeys, describePool, waitText, MAX_ATTEMPTS, INVALID_REST_MS, LIMITS
} = policy;

// Made-up keys with the real shapes.
const groq = n => `gsk_${String(n).padStart(2, "0")}${"aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3k".slice(0, 40)}`;
const gemini = n => `AIzaSy${String(n).padStart(2, "0")}b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q`.slice(0, 39);
const tavily = n => `tvly-dev-${String(n).padStart(2, "0")}aB3dE5fG7hJ9kL1mN3p`;
const jina = n => `jina_${String(n).padStart(2, "0")}aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY`;
const openrouter = n => `sk-or-v1-${String(n).padStart(2, "0")}aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY`;
const openai = n => `sk-proj-${String(n).padStart(2, "0")}aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY`;

const DAY = 24 * 3600 * 1000;
const T0 = Date.parse("2026-11-14T10:00:00Z");

function reset() {

    store.clear();

    for (const name of ["groq", "gemini", "openai", "openrouter"]) config.setProviderKeys(name, []);

    config.setSearchKeys([]);
    config.searchProvider = "auto";
}

// ---------- shapes and pasted text ----------

test("classifyKey recognises each provider by shape, OpenRouter before OpenAI", () => {

    assert.equal(classifyKey(groq(1)), "groq");
    assert.equal(classifyKey(gemini(1)), "gemini");
    assert.equal(classifyKey(openrouter(1)), "openrouter");
    assert.equal(classifyKey(openai(1)), "openai");
    assert.equal(classifyKey(tavily(1)), "tavily");
    assert.equal(classifyKey(jina(1)), "jina");
    assert.equal(classifyKey(`  ${groq(2)}\n`), "groq");

    for (const junk of ["", null, undefined, "hello", "gsk_short", "AIza123", "sk-", "tvly-", "xoxb-123456789012345678901234", groq(1) + "!", "x" + groq(1)]) {

        assert.equal(classifyKey(junk), null, String(junk));
    }
});

test("extractKeys finds many mixed keys in a messy paste and says what it could not use", () => {

    const text = [
        `GROQ_API_KEY="${groq(1)}"`,
        `${groq(2)}, ${gemini(1)};${tavily(1)}`,
        `  'gemini': '${gemini(2)}'  `,
        `${jina(1)} ${openrouter(1)}\t${openai(1)}`,
        `${groq(1)}`,                                  // repeated
        "a1b2c3d4e5f6g7h8i9j0k1l2m3n4",                // looks like a key, belongs to nobody
        "merhaba bunlar benim anahtarlarım",           // words
        "short_tok"
    ].join("\n");

    const result = extractKeys(text);

    assert.deepEqual(result.found.map(item => item.provider), ["groq", "groq", "gemini", "tavily", "gemini", "jina", "openrouter", "openai"]);
    assert.equal(result.duplicates, 1);
    assert.equal(result.unknown, 1);
    assert.equal(result.truncated, false);

    assert.deepEqual(extractKeys("").found, []);
    assert.deepEqual(extractKeys(null).found, []);
    assert.deepEqual(extractKeys("nothing here, just words and 12345").found, []);
});

test("extractKeys is bounded: huge pastes and floods of keys are cut, not processed forever", () => {

    const many = Array.from({ length: LIMITS.keys + 50 }, (_, index) => groq(index) + String(index).padStart(4, "0")).join("\n");

    const flood = extractKeys(many);

    assert.equal(flood.found.length, LIMITS.keys);
    assert.equal(flood.truncated, true);

    const huge = extractKeys("a".repeat(LIMITS.textChars + 10));

    assert.equal(huge.truncated, true);
    assert.equal(huge.found.length, 0);

    // one absurdly long token is not a key
    assert.equal(extractKeys("gsk_" + "a".repeat(5000)).found.length, 0);
});

test("uniqueKeys trims, drops blanks and repeats, keeps order, and caps", () => {

    assert.deepEqual(uniqueKeys([" a ", "b", "a", "", null, undefined, 5, {}, ["x"], "b"]), ["a", "b"]);
    assert.deepEqual(uniqueKeys("not a list"), []);
    assert.equal(uniqueKeys(Array.from({ length: 200 }, (_, i) => "k" + i)).length, LIMITS.perProvider);
});

// ---------- state ----------

test("fingerprint is stable, per provider, never holds the key and never has a sign", () => {

    const key = groq(7);

    assert.equal(fingerprint("groq", key), fingerprint("groq", key));
    assert.notEqual(fingerprint("groq", key), fingerprint("gemini", key));
    assert.ok(!fingerprint("groq", key).includes(key.slice(4, 16)));

    for (let index = 0; index < 3000; index++) {

        assert.match(fingerprint("groq", groq(index) + index), /^groq\.[0-9a-f]{16}$/);
    }
});

test("usage is counted per day (UTC) for chat providers and per month for search providers", () => {

    const state = {};

    recordUse(state, "groq", groq(1), T0);
    recordUse(state, "groq", groq(1), T0 + 1000);
    recordUse(state, "tavily", tavily(1), T0);

    assert.equal(usageOf(state, "groq", groq(1), T0 + 5000), 2);
    assert.equal(usageOf(state, "groq", groq(1), T0 + DAY), 0, "a new day starts from zero");
    assert.equal(usageOf(state, "tavily", tavily(1), T0 + 10 * DAY), 1, "the month has not changed");
    assert.equal(usageOf(state, "tavily", tavily(1), T0 + 25 * DAY), 0, "a new month starts from zero");
    assert.equal(bucketOf("groq", T0), "2026-11-14");
    assert.equal(bucketOf("jina", T0), "2026-11");

    recordUse(state, "groq", groq(1), T0 + DAY);
    assert.equal(usageOf(state, "groq", groq(1), T0 + DAY), 1, "counting restarts in the new period");
});

test("restAfterQuota: the provider's own wait wins (clamped), otherwise 2, 6, 18, 54, 120 minutes", () => {

    const MIN = 60 * 1000;

    assert.deepEqual([0, 1, 2, 3, 4, 9].map(strikes => restAfterQuota(strikes) / MIN), [2, 6, 18, 54, 120, 120]);

    assert.equal(restAfterQuota(0, 5 * MIN), 5 * MIN);
    assert.equal(restAfterQuota(0, 1000), 30 * 1000, "never shorter than 30 seconds");
    assert.equal(restAfterQuota(0, 9 * DAY), DAY, "never longer than a day");
    assert.equal(restAfterQuota(2, NaN), 18 * MIN);
    assert.equal(restAfterQuota(-3), 2 * MIN);
});

test("recordFailure: refused → rejected for a week; out of quota → rests and escalates; anything else changes nothing", () => {

    const state = {};
    const key = groq(1);

    recordUse(state, "groq", key, T0);

    assert.equal(recordFailure(state, "groq", key, "NETWORK", { now: T0 }), false);
    assert.equal(recordFailure(state, "groq", key, "TIMEOUT", { now: T0 }), false);
    assert.equal(recordFailure(state, "groq", key, "SERVER", { now: T0 }), false);
    assert.equal(recordFailure(state, "groq", key, undefined, { now: T0 }), false);
    assert.equal(usageOf(state, "groq", key, T0), 1, "a failure that is not the key's does not touch the count");
    assert.deepEqual(orderKeys("groq", [key], state, T0).ready, [key]);

    assert.equal(recordFailure(state, "groq", key, "RATE_LIMIT", { now: T0 }), true);
    assert.equal(usageOf(state, "groq", key, T0), 0, "a refused request is not counted as use");
    assert.deepEqual(orderKeys("groq", [key], state, T0 + 60 * 1000).resting.map(item => item.key), [key]);
    assert.deepEqual(orderKeys("groq", [key], state, T0 + 3 * 60 * 1000).ready, [key], "back after two minutes");

    recordFailure(state, "groq", key, "RATE_LIMIT", { now: T0 + 3 * 60 * 1000 });
    assert.equal(orderKeys("groq", [key], state, T0 + 8 * 60 * 1000).ready.length, 0, "second time the rest is longer");
    assert.equal(orderKeys("groq", [key], state, T0 + 10 * 60 * 1000).ready.length, 1);

    recordFailure(state, "groq", key, "RATE_LIMIT", { retryAfterMs: 3 * 3600 * 1000, now: T0 });
    assert.equal(orderKeys("groq", [key], state, T0 + 2 * 3600 * 1000).ready.length, 0, "the provider's own retry-after is obeyed");

    recordFailure(state, "groq", key, "AUTH", { now: T0 });
    assert.deepEqual(orderKeys("groq", [key], state, T0 + 6 * DAY).rejected, [key]);
    assert.deepEqual(orderKeys("groq", [key], state, T0 + INVALID_REST_MS + 1).ready, [key], "a rejected key gets another chance after a week");

    recordSuccess(state, "groq", key);
    assert.deepEqual(orderKeys("groq", [key], state, T0).ready, [key], "one success clears the penalty");

    recordFailure(state, "groq", key, "KEYS_EXHAUSTED", { now: T0 });
    assert.equal(orderKeys("groq", [key], state, T0 + 1000).resting.length, 1, "the server's 'all keys at limit' also rests the key");

    forgive(state, "groq", [key]);
    assert.deepEqual(orderKeys("groq", [key], state, T0 + 1000).ready, [key], "'try again' forgets the penalty");
});

test("orderKeys: least used first, equal use → the one used longest ago, then the order added; resting and rejected are left out", () => {

    const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(groq);
    const state = {};

    // never used: the order they were added
    assert.deepEqual(orderKeys("groq", [a, b, c], state, T0).ready, [a, b, c]);

    recordUse(state, "groq", a, T0);
    recordUse(state, "groq", a, T0 + 1);
    recordUse(state, "groq", b, T0 + 2);

    assert.deepEqual(orderKeys("groq", [a, b, c], state, T0 + 10).ready, [c, b, a], "c unused, b once, a twice");

    recordUse(state, "groq", c, T0 + 3);
    recordUse(state, "groq", c, T0 + 4);
    recordUse(state, "groq", b, T0 + 5);

    assert.deepEqual(orderKeys("groq", [a, b, c], state, T0 + 10).ready, [a, c, b], "all twice: the one used longest ago first");

    recordFailure(state, "groq", a, "RATE_LIMIT", { now: T0 + 10 });
    recordFailure(state, "groq", b, "AUTH", { now: T0 + 10 });

    const order = orderKeys("groq", [a, b, c, d, e], state, T0 + 20);

    assert.deepEqual(order.ready.slice(0, 2), [d, e], "the untouched ones come before the used one");
    assert.equal(order.ready[2], c);
    assert.deepEqual(order.resting.map(item => item.key), [a]);
    assert.deepEqual(order.rejected, [b]);

    // duplicates in the pool are one key
    assert.deepEqual(orderKeys("groq", [c, c, " " + c], {}, T0).ready, [c]);
});

test("describePool says which key is next, which rests, which is rejected, and how much each was used", () => {

    const [a, b, c, d] = [1, 2, 3, 4].map(groq);
    const state = {};

    recordUse(state, "groq", a, T0);
    recordUse(state, "groq", a, T0);
    recordUse(state, "groq", b, T0);
    recordFailure(state, "groq", c, "RATE_LIMIT", { now: T0 });
    recordFailure(state, "groq", d, "AUTH", { now: T0 });

    const lines = describePool("groq", [a, b, c, d], state, T0 + 1000);

    assert.deepEqual(lines.map(line => line.status), ["ready", "next", "resting", "rejected"]);
    assert.deepEqual(lines.map(line => line.used), [2, 1, 0, 0]);
    assert.ok(lines[2].until > T0);
    assert.ok(lines.every(line => !line.masked.includes(line.key.slice(8, 30))), "keys are only shown masked");
    assert.match(lines[0].masked, /^gsk_/);
});

test("prune drops the records of keys that were removed; waitText reads naturally", () => {

    const state = {};

    recordUse(state, "groq", groq(1), T0);
    recordUse(state, "groq", groq(2), T0);

    prune(state, [fingerprint("groq", groq(2))]);

    assert.deepEqual(Object.keys(state), [fingerprint("groq", groq(2))]);

    assert.equal(waitText(5000), "1 dk");
    assert.equal(waitText(12 * 60 * 1000), "12 dk");
    assert.equal(waitText(3 * 3600 * 1000), "3 sa");
    assert.equal(waitText(3 * DAY), "3 gün");
    assert.equal(waitText(-5), "1 dk");
});

// ---------- the keys kept in config ----------

test("config: the main key stays first, extras follow, no blanks or repeats, and the old single field keeps working", () => {

    reset();

    assert.equal(config.setProviderKey("groq", ` ${groq(1)} `), true);
    assert.equal(config.providers.groq.apiKey, groq(1));

    assert.equal(config.addProviderKeys("groq", [groq(2), groq(1), "", "  ", groq(3), groq(2)]), 2);
    assert.deepEqual(config.getProviderKeys("groq"), [groq(1), groq(2), groq(3)]);
    assert.deepEqual(config.providers.groq.extraKeys, [groq(2), groq(3)]);

    // replacing the main key keeps the extras; a key typed that is already an extra is not kept twice
    config.setProviderKey("groq", groq(9));
    assert.deepEqual(config.getProviderKeys("groq"), [groq(9), groq(2), groq(3)]);

    config.setProviderKey("groq", groq(3));
    assert.deepEqual(config.getProviderKeys("groq"), [groq(3), groq(2)]);

    // clearing the main key promotes the next one, so "has a key" stays true while any key is left
    config.setProviderKey("groq", "");
    assert.equal(config.providers.groq.apiKey, groq(2));
    assert.deepEqual(config.providers.groq.extraKeys, []);

    config.removeProviderKey("groq", groq(2));
    assert.equal(config.providers.groq.apiKey, "");
    assert.deepEqual(config.getProviderKeys("groq"), []);

    // every pooled provider
    for (const [name, make] of [["gemini", gemini], ["openai", openai], ["openrouter", openrouter]]) {

        config.addProviderKeys(name, [make(1), make(2)]);
        assert.deepEqual(config.getProviderKeys(name), [make(1), make(2)], name);
    }

    // unknown providers and the one without a pool
    assert.equal(config.setProviderKeys("nope", [groq(1)]), false);
    assert.equal(config.addProviderKeys("nope", [groq(1)]), 0);
    assert.deepEqual(config.getProviderKeys("ollama"), []);
    assert.equal(config.setProviderKey("nope", "x"), false);
});

test("config: a pool is capped, and persists across a reload", async () => {

    reset();

    config.addProviderKeys("groq", Array.from({ length: 100 }, (_, i) => groq(i) + i));

    assert.equal(config.getProviderKeys("groq").length, LIMITS.perProvider);

    const saved = JSON.parse(store.get("lotus_config_v1"));

    assert.equal(saved.providers.groq.apiKey, config.providers.groq.apiKey);
    assert.equal(saved.providers.groq.extraKeys.length, LIMITS.perProvider - 1);

    // a fresh load of the same storage gives the same pool
    const again = (await import("../js/config.js?reload=1")).default;

    assert.deepEqual(again.getProviderKeys("groq"), config.getProviderKeys("groq"));
});

test("config: a hand-edited or damaged saved pool is cleaned when loaded", async () => {

    reset();

    store.set("lotus_config_v1", JSON.stringify({
        providers: {
            groq: { apiKey: "  ", extraKeys: [groq(1), groq(1), "", null, 7, groq(2)] },
            gemini: { apiKey: gemini(1), extraKeys: "not a list" },
            openai: { apiKey: null, extraKeys: { a: 1 } },
            openrouter: { apiKey: openrouter(1), extraKeys: [openrouter(1)] }
        },
        searchApiKey: tavily(1),
        searchExtraKeys: [tavily(1), 42, jina(1)]
    }));

    const loaded = (await import("../js/config.js?damaged=1")).default;

    assert.deepEqual(loaded.getProviderKeys("groq"), [groq(1), groq(2)], "blanks, repeats, nulls and numbers are dropped");
    assert.equal(loaded.providers.groq.apiKey, groq(1), "a blank main key is replaced by the first real one");
    assert.ok(!loaded.getProviderKeys("groq").includes(""));
    assert.deepEqual(loaded.getProviderKeys("gemini"), [gemini(1)]);
    assert.deepEqual(loaded.getProviderKeys("openai"), []);
    assert.deepEqual(loaded.getProviderKeys("openrouter"), [openrouter(1)]);
    assert.deepEqual(loaded.getSearchKeys(), [tavily(1), jina(1)]);

    store.clear();
});

test("config: search keys have a main key plus extras, and split between Tavily and Jina by their prefix", () => {

    reset();

    config.setSearchApiKey(` ${jina(1)} `);
    assert.equal(config.searchApiKey, jina(1));

    assert.equal(config.addSearchKeys([tavily(1), jina(1), tavily(2), jina(2)]), 3);
    assert.deepEqual(config.getSearchKeys(), [jina(1), tavily(1), tavily(2), jina(2)]);

    assert.deepEqual(searchKeysOf("tavily"), [tavily(1), tavily(2)]);
    assert.deepEqual(searchKeysOf("jina"), [jina(1), jina(2)]);
    assert.equal(searchProviderOf(tavily(1)), "tavily");
    assert.equal(searchProviderOf("anything-else"), "jina");

    // a provider forced in settings applies to every key, as it always did for the single key
    config.searchProvider = "tavily";
    assert.equal(searchProviderOf(jina(1)), "tavily");
    assert.equal(searchKeysOf("tavily").length, 4);
    assert.equal(searchKeysOf("jina").length, 0);
    config.searchProvider = "auto";

    config.setSearchApiKey("");
    assert.equal(config.searchApiKey, tavily(1), "clearing the main search key promotes the next");

    config.removeSearchKey(tavily(1));
    assert.deepEqual(config.getSearchKeys(), [tavily(2), jina(2)]);
});

// ---------- the runner ----------

const refuse = (code, extra) => new ProviderError(`${code}`, code, extra);

test("withKeyPool: equal keys take turns, so use stays even", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2), groq(3)]);

    const used = [];

    for (let index = 0; index < 9; index++) await withKeyPool("groq", async key => { used.push(key); return "ok"; });

    assert.deepEqual(used.slice(0, 3).sort(), [groq(1), groq(2), groq(3)].sort());
    assert.deepEqual(used.slice(3, 6), used.slice(0, 3), "the same turn again");

    for (const key of [groq(1), groq(2), groq(3)]) assert.equal(used.filter(item => item === key).length, 3);
});

test("withKeyPool: a spent key is skipped in the same request, rests, and is not picked again until it is back", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2), groq(3)]);

    const calls = [];
    let time = T0;

    const options = { now: () => time };

    const result = await withKeyPool("groq", async key => {

        calls.push(key);

        if (key === groq(1)) throw refuse("RATE_LIMIT", { retryAfterMs: 10 * 60 * 1000 });

        return `answer via ${key}`;

    }, options);

    assert.equal(result, `answer via ${groq(2)}`);
    assert.deepEqual(calls, [groq(1), groq(2)]);

    // the next requests do not touch key 1 while it rests
    for (let index = 0; index < 4; index++) await withKeyPool("groq", async key => { calls.push(key); return "ok"; }, options);

    assert.equal(calls.slice(2).filter(key => key === groq(1)).length, 0);

    // ten minutes later it is back and, having been used least, it goes first
    time += 11 * 60 * 1000;

    const back = [];

    await withKeyPool("groq", async key => { back.push(key); return "ok"; }, options);

    assert.deepEqual(back, [groq(1)]);
    assert.deepEqual(KeyPool.describe("groq", time).map(line => line.status).includes("resting"), false);
});

test("withKeyPool: a refused key (401, bad key) is marked rejected and the next one answers", async () => {

    reset();
    config.setProviderKeys("gemini", [gemini(1), gemini(2)]);

    const result = await withKeyPool("gemini", async key => {

        if (key === gemini(1)) throw refuse("AUTH");

        return key;
    });

    assert.equal(result, gemini(2));
    assert.equal(KeyPool.describe("gemini")[0].status, "rejected");

    // the rejected key is not tried again on the next request
    const calls = [];

    await withKeyPool("gemini", async key => { calls.push(key); return "ok"; });

    assert.deepEqual(calls, [gemini(2)]);

    // "try again" gives it another chance
    KeyPool.retryAll("gemini");
    assert.notEqual(KeyPool.describe("gemini")[0].status, "rejected");
});

test("withKeyPool: network errors, timeouts, server errors and Stop are not the key's fault — one attempt, key untouched", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2)]);

    for (const code of ["NETWORK", "TIMEOUT", "SERVER", "UNKNOWN", "NOT_FOUND", "ABORTED"]) {

        let calls = 0;

        await assert.rejects(

            withKeyPool("groq", async () => { calls++; throw refuse(code); }),

            error => error.code === code
        );

        assert.equal(calls, 1, code);
    }

    // a plain Error (a failed fetch, an abort) goes up unchanged too
    await assert.rejects(withKeyPool("groq", async () => { throw new TypeError("Failed to fetch"); }), TypeError);

    assert.ok(KeyPool.describe("groq").every(line => line.status === "next" || line.status === "ready"));
});

test("withKeyPool: when every key is spent the provider reports quota (with the wait) so the router moves on", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2)]);

    let calls = 0;

    await assert.rejects(

        withKeyPool("groq", async () => { calls++; throw refuse("RATE_LIMIT", { retryAfterMs: 20 * 60 * 1000 }); }),

        error => error.code === "RATE_LIMIT" && error.retryAfterMs > 10 * 60 * 1000 && /dinleniyor/.test(error.message)
    );

    assert.equal(calls, 2, "each key was tried once");

    // asked again while all rest: no request is made at all
    await assert.rejects(withKeyPool("groq", async () => { calls++; return "never"; }), error => error.code === "RATE_LIMIT");

    assert.equal(calls, 2);
});

test("withKeyPool: all keys refused → AUTH; some refused and some resting → quota (they will come back)", async () => {

    reset();
    config.setProviderKeys("openai", [openai(1), openai(2)]);

    await assert.rejects(withKeyPool("openai", async () => { throw refuse("AUTH"); }), error => error.code === "AUTH" && /kabul edilmedi/.test(error.message));

    reset();
    config.setProviderKeys("openai", [openai(1), openai(2)]);

    await assert.rejects(

        withKeyPool("openai", async key => { throw refuse(key === openai(1) ? "AUTH" : "RATE_LIMIT"); }),

        error => error.code === "RATE_LIMIT"
    );
});

test("withKeyPool: no keys → NO_KEY with the same message the providers always gave", async () => {

    reset();

    await assert.rejects(withKeyPool("groq", async () => "x"), error => error.code === "NO_KEY" && error.message === "Groq API anahtarı ayarlanmamış.");
    await assert.rejects(withKeyPool("openrouter", async () => "x"), error => error.message === "OpenRouter API anahtarı ayarlanmamış.");
});

test("withKeyPool: a pile of dead keys is walked through quickly, capped, and the next request carries on from where it stopped", async () => {

    reset();

    const dead = Array.from({ length: 40 }, (_, index) => groq(index) + "d" + index);
    const good = groq(77) + "good";

    config.setProviderKeys("groq", [...dead, good]);

    let calls = 0;

    const attempt = async key => {

        calls++;

        if (key !== good) throw refuse("AUTH");

        return "answered";
    };

    await assert.rejects(withKeyPool("groq", attempt), error => error.code === "UNKNOWN" && /denenmemiş/.test(error.message));

    assert.equal(calls, MAX_ATTEMPTS);

    // the 25 refused keys are marked; the second request reaches the good key (the 41st) after the other 15
    assert.equal(await withKeyPool("groq", attempt), "answered");
    assert.equal(calls, MAX_ATTEMPTS + 16);

    // and from then on the good key answers at once
    assert.equal(await withKeyPool("groq", attempt), "answered");
    assert.equal(calls, MAX_ATTEMPTS + 17);
});

test("withKeyPool: two requests at the same moment do not pick the same key", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2), groq(3)]);

    const picked = [];

    const slow = async key => { picked.push(key); await new Promise(resolve => setTimeout(resolve, 20)); return key; };

    await Promise.all([withKeyPool("groq", slow), withKeyPool("groq", slow), withKeyPool("groq", slow)]);

    assert.equal(new Set(picked).size, 3);
});

test("the stored state never contains a key, and tidy() forgets removed keys", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2)]);

    await withKeyPool("groq", async () => "ok");
    await withKeyPool("groq", async key => { if (key === groq(2)) throw refuse("AUTH"); return "ok"; });

    const raw = store.get("lotus_key_pool_v1");

    assert.ok(raw && raw.length > 10);
    assert.ok(!raw.includes("gsk_"));
    assert.ok(!raw.includes(groq(1).slice(4)));
    assert.ok(!raw.includes(groq(2).slice(4)));

    config.removeProviderKey("groq", groq(2));
    KeyPool.tidy();

    assert.deepEqual(Object.keys(JSON.parse(store.get("lotus_key_pool_v1"))).every(id => id !== fingerprint("groq", groq(2))), true);

    // a damaged state file is just an empty one
    store.set("lotus_key_pool_v1", "{not json");
    assert.equal(await withKeyPool("groq", async () => "fine"), "fine");

    store.set("lotus_key_pool_v1", JSON.stringify([1, 2]));
    assert.equal(await withKeyPool("groq", async () => "fine"), "fine");
});

// ---------- how a refused key is recognised ----------

test("classifyHttpStatus: 401/403 and a 400 'API key not valid' are AUTH; quota statuses are RATE_LIMIT", () => {

    assert.equal(classifyHttpStatus(401), "AUTH");
    assert.equal(classifyHttpStatus(403), "AUTH");
    assert.equal(classifyHttpStatus(400, '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'), "AUTH");
    assert.equal(classifyHttpStatus(400, '{"error":{"message":"Invalid API Key","type":"invalid_request_error","code":"invalid_api_key"}}'), "AUTH");
    assert.equal(classifyHttpStatus(400, '{"error":{"message":"messages must not be empty"}}'), "UNKNOWN", "another 400 is not a key problem");
    assert.equal(classifyHttpStatus(400), "UNKNOWN");

    for (const status of [429, 402, 432, 433]) assert.equal(classifyHttpStatus(status), "RATE_LIMIT", String(status));

    assert.equal(classifyHttpStatus(404), "NOT_FOUND");
    assert.equal(classifyHttpStatus(500), "SERVER");
    assert.equal(classifyHttpStatus(503), "SERVER");
    assert.equal(classifyHttpStatus(418), "UNKNOWN");
});

test("retryAfterMs reads seconds or a date, and ignores anything else", () => {

    const headers = value => new Headers(value === null ? {} : { "retry-after": value });

    assert.equal(retryAfterMs(headers("30")), 30000);
    assert.equal(retryAfterMs(headers("1.5")), 1500);
    assert.equal(retryAfterMs(headers(new Date(Date.now() + 90_000).toUTCString())) > 80_000, true);
    assert.equal(retryAfterMs(headers(new Date(Date.now() - 90_000).toUTCString())), 0);
    assert.equal(retryAfterMs(headers("soon")), 0);
    assert.equal(retryAfterMs(headers(null)), 0);
    assert.equal(retryAfterMs(undefined), 0);
    assert.equal(retryAfterMs({ get() { throw new Error("boom"); } }), 0);
});

test("errorFromResponse keeps the old short message and adds the code and the wait", async () => {

    const make = (status, body, headers = {}) => new Response(body, { status, headers });

    const quota = await errorFromResponse(make(429, "{}", { "retry-after": "45" }), "Groq");

    assert.equal(quota.message, "Groq hatası (429)");
    assert.equal(quota.code, "RATE_LIMIT");
    assert.equal(quota.retryAfterMs, 45000);

    const badKey = await errorFromResponse(make(400, '{"error":{"message":"API key not valid."}}'), "Gemini");

    assert.equal(badKey.code, "AUTH");
    assert.equal(badKey.message, "Gemini hatası (400)");

    assert.equal((await errorFromResponse(make(401, ""), "OpenAI")).code, "AUTH");
    assert.equal((await errorFromResponse(make(500, ""), "OpenRouter")).code, "SERVER");
    assert.equal((await errorFromResponse(make(400, "not even json"), "Groq")).code, "UNKNOWN");
});

test("streamSSE: a provider's error object no longer shows as [object Object]; bad key, quota and wait are recognised", async () => {

    const answer = (status, body, headers = {}) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers }); };

    const run = () => streamSSE("https://example.test/x", { method: "POST" }, () => {}, "Gemini", 1000);

    answer(400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });

    await assert.rejects(run(), error => error.code === "AUTH" && error.message === "Gemini hatası (400)");

    answer(429, { error: { message: "Rate limit reached for model on tokens per day (TPD)", type: "tokens" } }, { "retry-after": "1500" });

    await assert.rejects(run(), error => error.code === "RATE_LIMIT" && error.retryAfterMs === 1_500_000 && !/object/.test(error.message));

    // the Lotus server keeps its own words and codes
    answer(429, { error: "Tüm anahtarlar limitte", keysExhausted: true }, { "retry-after": "60" });

    await assert.rejects(run(), error => error.code === "KEYS_EXHAUSTED" && error.message === "Tüm anahtarlar limitte" && error.retryAfterMs === 60000);

    answer(500, { error: "GROQ_API_KEY tanımlı değil" });

    await assert.rejects(run(), error => error.code === "NO_KEY");

    answer(503, { error: { message: "overloaded" } });

    await assert.rejects(run(), error => error.code === "SERVER");
});

// ---------- a provider with several keys ----------

test("GroqProvider: sends each request with the best key and moves to the next key on 401/429 — both plain and streaming", async () => {

    reset();
    config.setProviderKeys("groq", [groq(1), groq(2), groq(3)]);

    const seen = [];

    globalThis.fetch = async (url, options) => {

        const key = String(options.headers.Authorization).replace("Bearer ", "");

        seen.push(key);

        if (key === groq(1)) return new Response('{"error":{"message":"Invalid API Key"}}', { status: 401 });

        if (key === groq(2)) return new Response('{"error":{"message":"limit"}}', { status: 429, headers: { "retry-after": "600" } });

        if (options.body.includes('"stream":true')) {

            const body = 'data: {"choices":[{"delta":{"content":"mer"}}]}\n\ndata: {"choices":[{"delta":{"content":"haba"}}]}\n\ndata: [DONE]\n\n';

            return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
        }

        return new Response(JSON.stringify({ choices: [{ message: { content: "merhaba" } }] }), { status: 200 });
    };

    const provider = new GroqProvider();

    assert.equal(await provider.sendMessage({ history: [{ role: "user", content: "selam" }], systemPrompt: "s" }), "merhaba");
    assert.deepEqual(seen, [groq(1), groq(2), groq(3)], "refused key, spent key, then the working one");

    // key 1 is rejected and key 2 rests: the streaming request goes straight to key 3
    seen.length = 0;

    const tokens = [];

    const text = await provider.sendMessageStream({ history: [{ role: "user", content: "selam" }], systemPrompt: "s" }, delta => tokens.push(delta));

    assert.equal(text, "merhaba");
    assert.deepEqual(tokens, ["mer", "haba"]);
    assert.deepEqual(seen, [groq(3)]);

    // no key at all behaves as before
    reset();

    await assert.rejects(provider.sendMessage({ history: [], systemPrompt: "" }), error => error.code === "NO_KEY");

    delete globalThis.fetch;
});

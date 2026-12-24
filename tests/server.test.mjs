// Tests for "Kendi sunucum": the person's own AI server (a Colab GPU, a home PC …).
// Covers the pure rules (js/serverPolicy.js), the provider (js/providers/server.js, with a faked fetch),
// how it is routed (js/api.js), the picture route (js/imageGen.js) and the settings page.
// The server itself has its own tests: python3 -m unittest discover -s colab/tests
// Run:  node --test tests/server.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const store = new Map();
globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
};

// Just enough browser for the modules that read window.location / build markup.
globalThis.window = Object.assign(new EventTarget(), { location: { protocol: "https:", hostname: "lotus.example.com" } });
globalThis.CustomEvent = class extends Event {
    constructor(type, init = {}) {
        super(type);
        this.detail = init.detail;
    }
};
globalThis.document = {
    createElement: () => {
        let text = "";
        return {
            set textContent(value) { text = String(value); },
            get innerHTML() { return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
        };
    }
};

const {
    CODE_PREFIX, normalizeServerUrl, isPlausibleKey, encodeConnectionCode, parseConnectionCode, serverHeaders,
    isServerConfigured, serverImageSize, describeServerFailure, summarizeStatus, chooseModel
} = await import("../js/serverPolicy.js");

const { default: config } = await import("../js/config.js");
const { default: ServerProvider } = await import("../js/providers/server.js");
const { default: APIManager } = await import("../js/api.js");
const { generateImage, imageRoute } = await import("../js/imageGen.js");
const { routeHint } = await import("../js/imagePolicy.js");
const { renderServerSettings } = await import("../js/settingsServer.js");
const { ProviderError } = await import("../js/providers/providerError.js");

const KEY = "test-key-0123456789abcdef";
const URL_OK = "https://quiet-lotus-demo.trycloudflare.com";

// ---------- addresses ----------

test("addresses: https for the internet, http only for this device and the home network", () => {

    const table = [
        ["https://a-b.trycloudflare.com", "https://a-b.trycloudflare.com"],
        ["a-b.trycloudflare.com", "https://a-b.trycloudflare.com"],
        ["  https://a-b.trycloudflare.com/  ", "https://a-b.trycloudflare.com"],
        ["https://a-b.trycloudflare.com/v1", "https://a-b.trycloudflare.com"],
        ["https://a-b.trycloudflare.com/v1/chat/completions", "https://a-b.trycloudflare.com"],
        ["https://host.example.com/lotus/v1/", "https://host.example.com/lotus"],
        ["http://127.0.0.1:8000", "http://127.0.0.1:8000"],
        ["localhost:8000", "http://localhost:8000"],
        ["192.168.1.20:8000", "http://192.168.1.20:8000"],
        ["http://10.0.0.5:8000/", "http://10.0.0.5:8000"],
        ["http://172.16.4.2:8000", "http://172.16.4.2:8000"],
        ["http://pc.local:8000", "http://pc.local:8000"]
    ];

    for (const [input, expected] of table) {

        const result = normalizeServerUrl(input);

        assert.equal(result.ok, true, input);
        assert.equal(result.url, expected, input);
    }
});

test("addresses: what is refused, with a plain reason", () => {

    const refused = [
        "",
        "   ",
        "http://a-b.trycloudflare.com",
        "http://8.8.8.8:8000",
        "http://172.32.0.1:8000",
        "http://192.169.1.1",
        "ftp://host.example.com",
        "https://user:pass@host.example.com",
        "https://host with spaces.example.com",
        "https://",
        "not a url",
        encodeConnectionCode({ url: URL_OK, key: KEY })
    ];

    for (const input of refused) {

        const result = normalizeServerUrl(input);

        assert.equal(result.ok, false, JSON.stringify(input));
        assert.ok(result.error.length > 5, JSON.stringify(input));
        assert.equal(result.url, "");
    }

    assert.match(normalizeServerUrl(encodeConnectionCode({ url: URL_OK, key: KEY })).error, /Kodu uygula/);
    assert.match(normalizeServerUrl("http://a-b.trycloudflare.com").error, /https/);
    assert.equal(normalizeServerUrl(undefined).ok, false);
    assert.equal(normalizeServerUrl(null).ok, false);
});

test("keys: printable, no spaces, a sensible length", () => {

    assert.equal(isPlausibleKey(KEY), true);
    assert.equal(isPlausibleKey("12345678"), true);
    assert.equal(isPlausibleKey("1234567"), false);
    assert.equal(isPlausibleKey("a".repeat(201)), false);
    assert.equal(isPlausibleKey("has space 12345"), false);
    assert.equal(isPlausibleKey("türkçe-anahtar-123"), false);
    assert.equal(isPlausibleKey("tab\tkey123456"), false);
    assert.equal(isPlausibleKey(null), false);
    assert.equal(isPlausibleKey(undefined), false);
});

// ---------- connection code ----------

test("connection code: one string carries address, key, model and the picture switch", () => {

    const code = encodeConnectionCode({ url: URL_OK, key: KEY, model: "gemma3:12b", images: true });

    assert.ok(code.startsWith(CODE_PREFIX));
    assert.match(code, /^lotus1\.[A-Za-z0-9_-]+$/, "safe to paste anywhere: no +, / or =");
    assert.deepEqual(parseConnectionCode(code), { url: URL_OK, key: KEY, model: "gemma3:12b", images: true });
    assert.deepEqual(parseConnectionCode(encodeConnectionCode({ url: URL_OK, key: KEY })), { url: URL_OK, key: KEY, model: "", images: false });
});

test("connection code: found inside other text, as a phone clipboard or a notebook output brings it", () => {

    const code = encodeConnectionCode({ url: URL_OK, key: KEY, model: "m", images: false });

    for (const text of [`  ${code}\n`, `Bağlantı kodu:\n\n${code}\n===`, `"${code}"`, `(${code})`]) {

        assert.equal(parseConnectionCode(text)?.key, KEY, text);
    }
});

test("connection code: anything wrong is simply 'not a code'", () => {

    const make = data => CODE_PREFIX + Buffer.from(JSON.stringify(data)).toString("base64url");

    const good = { v: 1, u: URL_OK, k: KEY, m: "m", i: 0 };

    assert.ok(parseConnectionCode(make(good)));

    assert.equal(parseConnectionCode(make({ ...good, v: 2 })), null, "an unknown version");
    assert.equal(parseConnectionCode(make({ ...good, u: "http://evil.example.com" })), null, "plain http to the internet");
    assert.equal(parseConnectionCode(make({ ...good, u: "https://user:pw@evil.example.com" })), null, "credentials in the address");
    assert.equal(parseConnectionCode(make({ ...good, k: "kisa" })), null, "a weak key");
    assert.equal(parseConnectionCode(make({ ...good, k: "has space 123456" })), null);
    assert.equal(parseConnectionCode(make("just a string")), null);
    assert.equal(parseConnectionCode(make(null)), null);
    assert.equal(parseConnectionCode(CODE_PREFIX + "!!!!!!!!!!"), null);
    assert.equal(parseConnectionCode(CODE_PREFIX + "bm90LWpzb24"), null, "base64 of text that is not JSON");
    assert.equal(parseConnectionCode(CODE_PREFIX), null);
    assert.equal(parseConnectionCode("lotus2.abcdefghijkl"), null);
    assert.equal(parseConnectionCode(""), null);
    assert.equal(parseConnectionCode(undefined), null);
    assert.equal(parseConnectionCode("sadece bir cümle"), null);
});

test("connection code: model names are trimmed and bounded, non-ASCII survives", () => {

    const code = encodeConnectionCode({ url: URL_OK, key: KEY, model: `  ${"ş".repeat(300)}  `, images: false });

    const parsed = parseConnectionCode(code);

    assert.equal(parsed.model.length, 100);
    assert.equal(parsed.model, "ş".repeat(100));
});

const python = spawnSync("python3", ["--version"]).status === 0;

test("connection code: JavaScript and the Colab server (Python) read each other's codes", { skip: !python && "python3 missing" }, () => {

    const run = script => spawnSync("python3", ["-I", "-c", script], { cwd: root, encoding: "utf8" });

    // the fixed vector the Python tests use as well
    const fixed = encodeConnectionCode({ url: "https://x.example.com", key: "abcdefghijkl", model: "m", images: false });

    assert.equal(fixed, "lotus1.eyJ2IjoxLCJ1IjoiaHR0cHM6Ly94LmV4YW1wbGUuY29tIiwiayI6ImFiY2RlZmdoaWprbCIsIm0iOiJtIiwiaSI6MH0");

    // Python → JavaScript
    const made = run(`import sys; sys.path.insert(0, 'colab'); import lotus_server as s; print(s.connection_code('${URL_OK}', '${KEY}', 'gemma3:12b', True))`);

    assert.equal(made.status, 0, made.stderr);
    assert.deepEqual(parseConnectionCode(made.stdout), { url: URL_OK, key: KEY, model: "gemma3:12b", images: true });

    // JavaScript → Python
    const code = encodeConnectionCode({ url: URL_OK, key: KEY, model: "gemma3:12b", images: true });

    const read = run(`import sys, json; sys.path.insert(0, 'colab'); import lotus_server as s; print(json.dumps(s.decode_connection_code(sys.argv[1] if len(sys.argv) > 1 else '${code}')))`);

    assert.equal(read.status, 0, read.stderr);
    assert.deepEqual(JSON.parse(read.stdout), { v: 1, u: URL_OK, k: KEY, m: "gemma3:12b", i: 1 });
});

// ---------- small rules ----------

test("headers: the key goes in Authorization, ngrok's warning page is skipped, JSON only when asked", () => {

    assert.deepEqual(serverHeaders(KEY), { "Content-Type": "application/json", "Authorization": `Bearer ${KEY}`, "ngrok-skip-browser-warning": "1" });
    assert.equal(serverHeaders(KEY, { json: false })["Content-Type"], undefined);
    assert.equal(serverHeaders(undefined).Authorization, "Bearer ");
});

test("configured means a usable address AND key", () => {

    assert.equal(isServerConfigured({ baseUrl: URL_OK, apiKey: KEY }), true);
    assert.equal(isServerConfigured({ baseUrl: URL_OK, apiKey: "" }), false);
    assert.equal(isServerConfigured({ baseUrl: "", apiKey: KEY }), false);
    assert.equal(isServerConfigured({ baseUrl: "http://a.example.com", apiKey: KEY }), false);
    assert.equal(isServerConfigured(undefined), false);
    assert.equal(isServerConfigured(null), false);
});

test("picture sizes: every shape is a multiple of 8 and small enough for a free T4", () => {

    for (const aspect of ["square", "wide", "tall", "photo", "portrait", "anything-else"]) {

        const { width, height } = serverImageSize(aspect);

        assert.equal(width % 8, 0, aspect);
        assert.equal(height % 8, 0, aspect);
        assert.ok(width * height <= 512 * 512 * 1.2, aspect);
        assert.ok(Math.min(width, height) >= 256, aspect);
    }

    assert.deepEqual(serverImageSize("anything-else"), serverImageSize("square"));
    assert.ok(serverImageSize("wide").width > serverImageSize("wide").height);
    assert.ok(serverImageSize("tall").width < serverImageSize("tall").height);
});

test("failures are explained in plain Turkish, never as a code", () => {

    const cases = [
        [{ code: "NO_KEY" }, /ayarlı değil/],
        [{ code: "AUTH" }, /anahtar/],
        [{ status: 401 }, /anahtar/],
        [{ code: "NOT_FOUND" }, /Colab/],
        [{ status: 404 }, /Colab/],
        [{ code: "RATE_LIMIT" }, /meşgul/],
        [{ code: "TIMEOUT" }, /zamanında/],
        [{ code: "NETWORK" }, /Colab/],
        [{ status: 0 }, /Colab/],
        [{ status: 502 }, /Colab/],
        [{ status: 507 }, /GPU belleği/]
    ];

    for (const [input, pattern] of cases) assert.match(describeServerFailure(input), pattern, JSON.stringify(input));

    assert.ok(describeServerFailure({ status: 418 }).length > 5);
    assert.ok(describeServerFailure().length > 5);
});

test("status lines: GPU, model, pictures — and a half-empty answer is no problem", () => {

    assert.deepEqual(
        summarizeStatus({ gpu: { name: "Tesla T4", vram_total_mb: 15360, vram_used_mb: 2048 }, model: "gemma3:12b", images: { enabled: true } }),
        ["Tesla T4 · 15.0 GB bellek (2.0 GB dolu)", "Model: gemma3:12b", "Görsel üretimi açık"]
    );

    assert.deepEqual(summarizeStatus({ gpu: null, model: "", images: { enabled: false } }), ["Görsel üretimi kapalı"]);
    assert.deepEqual(summarizeStatus({ gpu: { name: "GPU X" } }), ["GPU X", "Görsel üretimi kapalı"]);

    for (const odd of [undefined, null, "x", 5, [], { gpu: "x", images: 5 }]) {

        const lines = summarizeStatus(odd);

        assert.ok(Array.isArray(lines) && lines.length >= 1, JSON.stringify(odd));
    }
});

test("model choice: keep the saved one if the server has it, else the server's own default", () => {

    assert.equal(chooseModel("b", ["a", "b"], "a"), "b");
    assert.equal(chooseModel("zzz", ["a", "b"], "a"), "a");
    assert.equal(chooseModel("", ["a", "b"], "b"), "b");
    assert.equal(chooseModel("", ["a", "b"], ""), "a");
    assert.equal(chooseModel("zzz", ["a", "b"], "nope"), "a");
    assert.equal(chooseModel("saved", [], ""), "saved", "nothing known: leave what is there");
    assert.equal(chooseModel("", [], "dflt"), "dflt");
    assert.equal(chooseModel("b", [{ id: "a" }, { id: "b" }], "a"), "b");
});

test("picture hint: says the picture is made on the person's own server", () => {

    assert.match(routeHint({ server: "ready" }), /kendi sunucunda/);
    assert.match(routeHint({ server: "ready", gemini: "ready" }), /kendi sunucunda/, "the server comes before Gemini");
    assert.doesNotMatch(routeHint({ server: "off", gemini: "ready" }), /kendi sunucunda/);
    assert.match(routeHint({ gemini: "ready" }), /Gemini/);
});

// ---------- the provider, with a faked network ----------

function setup(extra = {}) {

    config.providers.server = { baseUrl: URL_OK, apiKey: KEY, model: "gemma3:12b", images: false, ...extra };
}

function reset() {

    config.providers.server = { baseUrl: "", apiKey: "", model: "", images: false };
    config.provider = "groq";
}

function sse(lines, { status = 200, delay = 0 } = {}) {

    const encoder = new TextEncoder();

    const stream = new ReadableStream({
        async start(controller) {

            for (const line of lines) {

                if (delay) await new Promise(resolve => setTimeout(resolve, delay));

                controller.enqueue(encoder.encode(line));
            }

            controller.close();
        }
    });

    return new Response(stream, { status, headers: { "Content-Type": "text/event-stream" } });
}

const delta = text => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/** Replaces fetch for one test; `handler(url, init)` answers. Returns the calls. */
async function withFetch(handler, run) {

    const original = globalThis.fetch;

    const calls = [];

    globalThis.fetch = async (url, init = {}) => {

        calls.push({ url: String(url), init });

        return handler(String(url), init, calls);
    };

    try {

        await run(calls);

    } finally {

        globalThis.fetch = original;
    }
}

test("provider: a streamed answer arrives piece by piece, sent to the person's address with the key", async () => {

    setup();

    await withFetch(() => sse([delta("Mer"), ": bekleniyor\n\n", delta("haba"), "data: [DONE]\n\n"]), async calls => {

        const pieces = [];

        const text = await new ServerProvider().sendMessageStream(
            { history: [{ role: "user", content: "selam" }], systemPrompt: "Sen Lotus'sun." },
            (piece, full) => pieces.push([piece, full])
        );

        assert.equal(text, "Merhaba");
        assert.deepEqual(pieces, [["Mer", "Mer"], ["haba", "Merhaba"]]);

        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, `${URL_OK}/v1/chat/completions`);
        assert.equal(calls[0].init.method, "POST");
        assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
        assert.equal(calls[0].init.headers["ngrok-skip-browser-warning"], "1");

        const body = JSON.parse(calls[0].init.body);

        assert.equal(body.model, "gemma3:12b");
        assert.equal(body.stream, true);
        assert.deepEqual(body.messages, [{ role: "system", content: "Sen Lotus'sun." }, { role: "user", content: "selam" }]);
    });

    reset();
});

test("provider: an empty model means 'auto' (the server picks its own)", async () => {

    setup({ model: "" });

    await withFetch(() => sse([delta("x")]), async calls => {

        await new ServerProvider().sendMessageStream({ history: [], systemPrompt: "" }, () => {});

        assert.equal(JSON.parse(calls[0].init.body).model, "auto");
    });

    reset();
});

test("provider: an error that arrives INSIDE the stream (after the tunnel was kept alive) is not 'empty answer'", async () => {

    setup();

    await withFetch(() => sse([": bekleniyor\n\n", `data: ${JSON.stringify({ error: { message: "GPU belleği doldu." } })}\n\n`, "data: [DONE]\n\n"]), async () => {

        await assert.rejects(
            new ServerProvider().sendMessageStream({ history: [], systemPrompt: "" }, () => {}),
            error => error instanceof ProviderError && /GPU belleği doldu/.test(error.message)
        );
    });

    reset();
});

test("provider: text that arrived before an in-stream error is kept", async () => {

    setup();

    await withFetch(() => sse([delta("Yarım"), `data: ${JSON.stringify({ error: { message: "koptu" } })}\n\n`]), async () => {

        assert.equal(await new ServerProvider().sendMessageStream({ history: [], systemPrompt: "" }, () => {}), "Yarım");
    });

    reset();
});

test("provider: only heartbeats and no text is an error, not silence", async () => {

    setup();

    await withFetch(() => sse([": bekleniyor\n\n", "data: [DONE]\n\n"]), async () => {

        await assert.rejects(new ServerProvider().sendMessageStream({ history: [], systemPrompt: "" }, () => {}), /boş yanıt/);
    });

    reset();
});

test("provider: HTTP failures become ProviderError codes the router understands, with the server's own words", async () => {

    setup();

    const cases = [
        [401, { error: "Geçersiz anahtar." }, "AUTH", /Geçersiz anahtar/],
        [404, { error: "“x” modeli sunucuda yüklü değil." }, "NOT_FOUND", /yüklü değil/],
        [429, { error: "Sunucu meşgul." }, "RATE_LIMIT", /meşgul/],
        [502, { error: "Ollama hata verdi: boom" }, "SERVER", /boom/],
        [507, { error: "GPU belleği yetmedi." }, "SERVER", /GPU belleği/]
    ];

    for (const [status, body, code, pattern] of cases) {

        await withFetch(() => json(body, status, status === 429 ? { "Retry-After": "10" } : {}), async () => {

            for (const call of ["sendMessage", "sendMessageStream"]) {

                await assert.rejects(
                    new ServerProvider()[call]({ history: [], systemPrompt: "" }, () => {}),
                    error => error instanceof ProviderError && error.code === code && pattern.test(error.message) && (status !== 429 || error.retryAfterMs === 10000),
                    `${status} ${call}`
                );
            }
        });
    }

    reset();
});

test("provider: a tunnel's own error page (not JSON) still gets a plain explanation", async () => {

    setup();

    await withFetch(() => new Response("<html>Bad gateway</html>", { status: 502 }), async () => {

        await assert.rejects(
            new ServerProvider().sendMessage({ history: [], systemPrompt: "" }),
            error => error.code === "SERVER" && /Colab/.test(error.message)
        );
    });

    reset();
});

test("provider: no connection at all is a NETWORK error that mentions Colab", async () => {

    setup();

    await withFetch(() => { throw new TypeError("fetch failed"); }, async () => {

        await assert.rejects(
            new ServerProvider().sendMessage({ history: [], systemPrompt: "" }),
            error => error.code === "NETWORK" && /Colab/.test(error.message)
        );
    });

    reset();
});

test("provider: not set up is NO_KEY, and nothing leaves the device", async () => {

    reset();

    await withFetch(() => { throw new Error("must not be called"); }, async calls => {

        await assert.rejects(new ServerProvider().sendMessage({ history: [], systemPrompt: "" }), error => error.code === "NO_KEY");
        await assert.rejects(new ServerProvider().sendMessageStream({ history: [], systemPrompt: "" }, () => {}), error => error.code === "NO_KEY");
        await assert.rejects(new ServerProvider().generateImage({ prompt: "kedi" }), error => error.code === "NO_KEY");

        assert.equal(calls.length, 0);
    });
});

test("provider: a non-stream answer, including the '200 but {error}' the server may send after keeping the tunnel alive", async () => {

    setup();

    await withFetch(() => json({ choices: [{ message: { content: "Merhaba!" } }] }), async () => {

        assert.equal(await new ServerProvider().sendMessage({ history: [], systemPrompt: "" }), "Merhaba!");
    });

    await withFetch(() => json({ error: "Sunucuda hiç model yüklü değil." }), async () => {

        await assert.rejects(new ServerProvider().sendMessage({ history: [], systemPrompt: "" }), /hiç model yüklü değil/);
    });

    reset();
});

test("provider: pictures the person attached go as image_url parts", async () => {

    setup();

    await withFetch(() => json({ choices: [{ message: { content: "Bir kedi." } }] }), async calls => {

        const text = await new ServerProvider().sendMessageWithImages({
            history: [{ role: "assistant", content: "Merhaba" }],
            systemPrompt: "S",
            message: "bu ne?",
            images: [{ dataUrl: "data:image/png;base64,AAAA" }, { dataUrl: "data:image/jpeg;base64,BBBB" }]
        });

        assert.equal(text, "Bir kedi.");

        const body = JSON.parse(calls[0].init.body);

        assert.equal(body.stream, false);
        assert.deepEqual(body.messages.at(-1).content, [
            { type: "text", text: "bu ne?" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } }
        ]);
    });

    reset();
});

test("test connection: reads the status and the model list, never throws", async () => {

    const status = { service: "lotus-server", model: "gemma3:12b", gpu: { name: "Tesla T4" }, images: { enabled: true } };

    await withFetch(url => (url.endsWith("/v1/status") ? json(status) : json({ data: [{ id: "gemma3:12b" }, { id: "qwen2.5:7b" }] })), async calls => {

        const result = await new ServerProvider().testConnection({ url: `${URL_OK}/`, key: KEY });

        assert.equal(result.ok, true);
        assert.deepEqual(result.models, ["gemma3:12b", "qwen2.5:7b"]);
        assert.equal(result.status.gpu.name, "Tesla T4");
        assert.deepEqual(calls.map(call => call.url), [`${URL_OK}/v1/status`, `${URL_OK}/v1/models`]);
        assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
        assert.equal(calls[0].init.headers["Content-Type"], undefined, "a GET carries no body type");
    });

    // the model list failing does not undo a good status
    await withFetch(url => (url.endsWith("/v1/status") ? json(status) : json({ error: "Ollama yok" }, 502)), async () => {

        const result = await new ServerProvider().testConnection({ url: URL_OK, key: KEY });

        assert.equal(result.ok, true);
        assert.deepEqual(result.models, []);
    });

    // a wrong key
    await withFetch(() => json({ error: "Geçersiz anahtar." }, 401), async () => {

        const result = await new ServerProvider().testConnection({ url: URL_OK, key: KEY });

        assert.equal(result.ok, false);
        assert.equal(result.code, "AUTH");
        assert.match(result.error, /anahtar/i);
    });

    // nobody there
    await withFetch(() => { throw new TypeError("fetch failed"); }, async () => {

        const result = await new ServerProvider().testConnection({ url: URL_OK, key: KEY });

        assert.equal(result.ok, false);
        assert.equal(result.code, "NETWORK");
    });

    // bad input is answered without any request
    await withFetch(() => { throw new Error("must not be called"); }, async calls => {

        assert.equal((await new ServerProvider().testConnection({ url: "http://evil.example.com", key: KEY })).ok, false);
        assert.equal((await new ServerProvider().testConnection({ url: URL_OK, key: "kisa" })).ok, false);
        assert.equal((await new ServerProvider().testConnection({ url: "", key: "" })).ok, false);
        assert.equal(calls.length, 0);
    });
});

test("provider: a picture comes back as base64 with its type, asked in the size the app chose", async () => {

    setup({ images: true });

    await withFetch(() => json({ data: [{ b64_json: "QUJD", mime: "image/jpeg" }] }), async calls => {

        const result = await new ServerProvider().generateImage({ prompt: "bir kedi", width: 704, height: 400 });

        assert.deepEqual(result, { mime: "image/jpeg", base64: "QUJD" });
        assert.equal(calls[0].url, `${URL_OK}/v1/images/generations`);

        const body = JSON.parse(calls[0].init.body);

        assert.equal(body.prompt, "bir kedi");
        assert.equal(body.size, "704x400");
        assert.equal(body.n, 1);
    });

    // the server's own reason, whether as a status or as a 200 body
    await withFetch(() => json({ error: "Sunucuda görsel modülü kapalı." }, 404), async () => {

        await assert.rejects(new ServerProvider().generateImage({ prompt: "x" }), /görsel modülü kapalı/);
    });

    await withFetch(() => json({ error: "Görsel için GPU belleği yetmedi." }), async () => {

        await assert.rejects(new ServerProvider().generateImage({ prompt: "x" }), /GPU belleği/);
    });

    reset();
});

test("provider: the Stop button ends a picture request at once and says so (not 'timeout')", async () => {

    setup({ images: true });

    await withFetch((url, init) => new Promise((resolve, reject) => {

        const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));

        if (init.signal.aborted) fail();
        else init.signal.addEventListener("abort", fail);

    }), async calls => {

        const stop = new AbortController();

        const pending = new ServerProvider().generateImage({ prompt: "x", signal: stop.signal });

        setTimeout(() => stop.abort(), 20);

        await assert.rejects(pending, error => error.code === "ABORTED");

        assert.equal(calls.length, 1);

        // already stopped before it began: nothing is even sent
        await assert.rejects(new ServerProvider().generateImage({ prompt: "x", signal: stop.signal }), error => error.code === "ABORTED");

        assert.equal(calls.length, 1);
    });

    reset();
});

// ---------- routing ----------

test("routing: the server is never the first thing tried until the person chooses it, and never through the Lotus proxy", () => {

    const api = new APIManager();

    reset();

    assert.equal(api.cloudCandidates().includes("server"), false, "not set up: absent");

    setup();

    config.provider = "groq";
    config.providers.groq.apiKey = "gsk_test_key_1234567890";

    const before = api.cloudCandidates();

    assert.equal(before[0], "groq");
    assert.equal(before.at(-1), "server", "a fallback behind the hosted ones");
    assert.equal(before.filter(name => name === "server").length, 1);

    config.provider = "server";

    const chosen = api.cloudCandidates();

    assert.equal(chosen[0], "server");
    assert.equal(chosen.filter(name => name === "server").length, 1);
    assert.ok(chosen.includes("groq"), "the hosted providers stay behind it");

    // half set up (a key but no address) → absent
    config.providers.server.baseUrl = "";

    assert.equal(api.cloudCandidates().includes("server"), false);

    config.providers.groq.apiKey = "";

    reset();
});

test("routing: 'Kendi sunucum' has a label and is a real provider", () => {

    const api = new APIManager();

    assert.ok(api.providers.server instanceof ServerProvider);
    assert.ok(config.providers.server);
    assert.deepEqual(Object.keys(config.providers.server).sort(), ["apiKey", "baseUrl", "images", "model"]);
});

test("config: setServer saves, trims and tells the router to forget a parked server", () => {

    reset();

    const seen = [];

    const listener = event => seen.push(event.detail?.provider);

    window.addEventListener("lotus:provider-key-changed", listener);

    config.setServer({ baseUrl: `  ${URL_OK}  `, apiKey: ` ${KEY} `, model: " gemma3:12b ", images: true });

    assert.equal(config.providers.server.baseUrl, URL_OK);
    assert.equal(config.providers.server.apiKey, KEY);
    assert.equal(config.providers.server.model, "gemma3:12b");
    assert.equal(config.providers.server.images, true);
    assert.deepEqual(seen, ["server"]);

    const saved = JSON.parse(store.get([...store.keys()].find(key => /config/i.test(key))) ?? "{}");

    assert.equal(saved.providers?.server?.apiKey, KEY, "persisted on this device");

    // a partial update leaves the rest alone, and a non-boolean cannot switch pictures on
    config.setServer({ model: "qwen2.5:7b", images: "yes" });

    assert.equal(config.providers.server.baseUrl, URL_OK);
    assert.equal(config.providers.server.model, "qwen2.5:7b");
    assert.equal(config.providers.server.images, true);

    window.removeEventListener("lotus:provider-key-changed", listener);

    reset();
});

test("privacy: the server key is never part of what is synced to the account", async () => {

    const { WIZARD_PROVIDERS } = await import("../js/keyTools.js");

    assert.equal(WIZARD_PROVIDERS.includes("server"), false);

    const sync = await readFile(join(root, "js/keySync.js"), "utf8");

    assert.doesNotMatch(sync, /providers\.server|"server"/);
});

// ---------- pictures: server first, Gemini and the free service behind ----------

test("pictures: off by default, ready only when switched on AND set up", () => {

    reset();

    assert.equal(imageRoute().server, "off");

    setup({ images: false });

    assert.equal(imageRoute().server, "off", "set up but pictures not switched on");

    setup({ images: true });

    assert.equal(imageRoute().server, "ready");

    config.providers.server.apiKey = "";

    assert.equal(imageRoute().server, "off", "switched on but half set up");

    reset();
});

test("pictures: made on the server when it is ready", async () => {

    setup({ images: true });

    const statuses = [];

    await withFetch(() => json({ data: [{ b64_json: "QUJD", mime: "image/jpeg" }] }), async calls => {

        const result = await generateImage("bir kedi", { settings: { aspect: "wide", style: "auto", enhance: false }, onStatus: text => statuses.push(text) });

        assert.equal(result.provider, "server");
        assert.equal(result.note, null);
        assert.equal(result.url, "data:image/jpeg;base64,QUJD");
        assert.equal(calls.length, 1, "no other service was asked");
        assert.equal(JSON.parse(calls[0].init.body).size, "704x400");
        assert.ok(statuses.some(text => /Kendi sunucunda/.test(text)));
    });

    reset();
});

test("pictures: a failing server is explained and the next route takes over; the server then rests for a while", async () => {

    setup({ images: true });

    config.providers.gemini.apiKey = "AIza-test-key-1234567890";

    let geminiCalls = 0;

    const handler = url => {

        if (url.startsWith(URL_OK)) return json({ error: "Sunucuda görsel modülü kapalı." }, 404);

        geminiCalls++;

        return json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "R0VNSU5J" } }] } }] });
    };

    await withFetch(handler, async calls => {

        const first = await generateImage("bir kedi", { settings: { aspect: "square", style: "auto", enhance: false } });

        assert.equal(first.provider, "gemini");
        assert.match(first.note, /Kendi sunucun görsel üretemedi: .*görsel modülü kapalı/);
        assert.equal(geminiCalls, 1);
        assert.equal(calls.filter(call => call.url.startsWith(URL_OK)).length, 1);
        assert.equal(imageRoute().server, "off", "paused after a failure");

        // the next picture does not wait for a server that just said no
        const second = await generateImage("bir köpek", { settings: { aspect: "square", style: "auto", enhance: false } });

        assert.equal(second.provider, "gemini");
        assert.equal(second.note, null, "said once, not on every picture");
        assert.equal(calls.filter(call => call.url.startsWith(URL_OK)).length, 1, "the server was not asked again");
    });

    // a new address or key is a fresh start
    assert.equal(imageRoute().server, "off");

    window.dispatchEvent(new CustomEvent("lotus:provider-key-changed", { detail: { provider: "server" } }));

    assert.equal(imageRoute().server, "ready");

    config.providers.gemini.apiKey = "";

    reset();
});

// ---------- the settings page ----------

test("settings: the card shows the code field, the address, the key (hidden), the model, the picture switch and the privacy note", () => {

    reset();

    const empty = renderServerSettings();

    for (const id of ["settings-server-code", "settings-server-apply", "settings-server-url", "settings-server-key", "settings-server-model", "settings-server-images", "settings-server-test", "settings-server-status", "settings-server-primary", "settings-server-remove"]) {

        assert.ok(empty.includes(`id="${id}"`), id);
    }

    assert.match(empty, /type="password" id="settings-server-key"/);
    assert.match(empty, /Henüz ayarlı değil/);
    assert.match(empty, /id="settings-server-primary"[^>]*hidden/, "nothing to make primary yet");
    assert.match(empty, /Gizlilik/);
    assert.match(empty, /hesabına eşitlenmez/);

    setup({ images: true });

    const filled = renderServerSettings();

    assert.ok(filled.includes(`value="${URL_OK}"`));
    assert.ok(filled.includes(`value="${KEY}"`));
    assert.match(filled, /id="settings-server-images" checked/);
    assert.doesNotMatch(filled, /id="settings-server-primary"[^>]*hidden/);

    // what is typed into the fields can never break out of the markup
    config.providers.server.model = `"><img src=x onerror=alert(1)>`;

    const hostile = renderServerSettings();

    assert.doesNotMatch(hostile, /<img src=x/);

    reset();
});

test("wiring: the new modules are precached, so the app works offline and the update reaches the phone", async () => {

    const sw = await readFile(join(root, "sw.js"), "utf8");

    for (const file of ["./js/serverPolicy.js", "./js/providers/server.js", "./js/settingsServer.js"]) assert.ok(sw.includes(`"${file}"`), file);

    const settings = await readFile(join(root, "js/settings.js"), "utf8");

    assert.match(settings, /renderServerSettings\(\)/);
    assert.match(settings, /bindServerSettings\(container\)/);
    assert.match(settings, /Kendi sunucum/);
});

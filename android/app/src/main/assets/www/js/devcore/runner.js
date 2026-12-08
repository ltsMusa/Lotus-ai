/**
 * ==========================================================
 * Lotus AI - DevCore: JavaScript çalıştırıcı (`node dosya.js`)
 * ==========================================================
 * The code runs in the same isolated page the workshop uses: an <iframe sandbox="allow-scripts">
 * without allow-same-origin, so it cannot reach the app, its storage, the keys or the virtual disk.
 * What the page needs it gets through messages (js/sandbox/bridge.js, one token per run).
 *
 * "node" here is a small shim, not Node.js: process.argv / env / exit / stdout.write and a
 * require() that explains what is missing. The run ends when the code has nothing left to do
 * (no timers, no fetches), on process.exit(), on an uncaught error, or after the time limit.
 *
 *   buildRunPage()   the page for a run (pure; tests/devcore-run.test.mjs)
 *   runJs()          run it, stream the console, resolve with the exit code
 *   checkJsSyntax()  find a syntax error WITH its line, without running anything
 * ==========================================================
 */

import { buildPage, mapLine, parseBridgeMessage } from "../sandbox/sandboxPolicy.js";

export const RUN_LIMITS = { timeoutMs: 8000, maxTimeoutMs: 30000, guardMs: 3000, maxOutputChars: 200_000, checkMs: 2500 };

const SHIM_NAME = "lotus-node-shim.js";

const EXIT_MARK = "__lotus_exit__";

/** The small "node" the code runs against. Written as a function so it is checked like any code, then sent as text. */
function nodeShim(token, argv, cwd) {

    const post = message => { message.__lotus = token; parent.postMessage(message, "*"); };

    let pending = 0;
    let fetching = 0;
    let idleTimer = 0;

    const live = new Set();

    const realTimeout = window.setTimeout.bind(window);
    const realInterval = window.setInterval.bind(window);
    const realClearTimeout = window.clearTimeout.bind(window);
    const realClearInterval = window.clearInterval.bind(window);

    // "idle" = the code has nothing left to wait for: like a Node process that can exit
    const check = () => {

        if (pending || fetching) return;

        realClearTimeout(idleTimer);

        idleTimer = realTimeout(() => { if (!pending && !fetching) post({ t: "idle" }); }, 40);
    };

    window.setTimeout = function (callback, delay, ...rest) {

        if (typeof callback !== "function") return realTimeout(callback, delay);

        pending += 1;

        const id = realTimeout(() => { live.delete(id); try { callback(...rest); } finally { pending -= 1; check(); } }, delay);

        live.add(id);

        return id;
    };

    window.setInterval = function (callback, delay, ...rest) {

        if (typeof callback !== "function") return realInterval(callback, delay);

        pending += 1;

        const id = realInterval(() => callback(...rest), delay);

        live.add(id);

        return id;
    };

    const clear = real => id => { if (live.delete(id)) pending -= 1; real(id); check(); };

    window.clearTimeout = clear(realClearTimeout);
    window.clearInterval = clear(realClearInterval);

    if (typeof window.fetch === "function") {

        const realFetch = window.fetch.bind(window);

        window.fetch = function (...args) {

            fetching += 1;

            return realFetch(...args).finally(() => { fetching -= 1; check(); });
        };
    }

    const line = (level, text) => console[level](String(text).replace(/\n$/, ""));

    window.process = {
        argv: ["node", ...argv],
        env: {},
        platform: "lotus",
        version: "v0.0-devcore",
        versions: { devcore: "1" },
        exitCode: 0,
        cwd: () => cwd,
        exit(code) { post({ t: "exit", code: Number(code ?? window.process.exitCode) || 0 }); throw new Error("__lotus_exit__"); },
        nextTick(callback, ...rest) { Promise.resolve().then(() => callback(...rest)); },
        hrtime: Object.assign(() => { const now = performance.now(); return [Math.floor(now / 1000), Math.floor((now % 1000) * 1e6)]; }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
        uptime: () => performance.now() / 1000,
        memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0 }),
        stdout: { write(text) { line("log", text); return true; }, isTTY: false },
        stderr: { write(text) { line("error", text); return true; }, isTTY: false },
        on() { return window.process; }
    };

    window.global = window;
    window.module = { exports: {} };
    window.exports = window.module.exports;

    window.require = function (name) {

        throw new Error(`require('${name}') çalışmıyor: bu terminal tarayıcı JavaScript'i çalıştırır; fs, http gibi Node modülleri yok. Dosya işleri için terminal komutlarını (cat, ls, echo …) kullan.`);
    };

    window.addEventListener("load", check);
}

/** The shim as the text of a script file. */
function shimSource(token, argv, cwd) {

    const body = nodeShim.toString();

    return `(${body})(${JSON.stringify(String(token))},${JSON.stringify(argv.map(String))},${JSON.stringify(String(cwd))});`;
}

const MODULE_SYNTAX = /^\s*(import\s[\s\S]*?\sfrom\s|import\s*["'(]|export\s+(default|const|let|var|function|class|async|\{))/m;

/** `import`/`export` need a module; a plain script cannot have them. */
export const usesModules = code => MODULE_SYNTAX.test(code);

/**
 * The page for one run.
 * @param {{ code: string, name?: string, argv?: string[], cwd?: string, token: string, mode?: "run"|"check", guard?: boolean }} input
 * @returns {{ html: string, segments: object[], entry: string, shim: string }}
 */
export function buildRunPage({ code, name = "script.js", argv = [], cwd = "/", token, mode = "run", guard = true }) {

    const entryCode = mode === "check" ? `async function __lotusCheck(){\n${code}\n}\n` : code;

    const files = mode === "check"
        ? [{ name, code: entryCode }]
        : [{ name: SHIM_NAME, code: shimSource(token, [name, ...argv], cwd) }, { name, code: entryCode }];

    const page = buildPage(files, { token, guard: mode === "run" && guard, guardMs: RUN_LIMITS.guardMs });

    return { html: page.html, segments: page.segments, entry: name, shim: SHIM_NAME };
}

const randomToken = () => {

    const bytes = new Uint8Array(12);

    crypto.getRandomValues(bytes);

    return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
};

function mountFrame(html) {

    const frame = document.createElement("iframe");

    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.title = "DevCore çalıştırıcı";
    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:320px;height:240px;border:0;opacity:0;pointer-events:none;";
    frame.srcdoc = html;

    document.body.append(frame);

    return frame;
}

/**
 * Runs JavaScript. Resolves (never rejects) with `{ code, timedOut, aborted, errors }`.
 * @param {{ code: string, name?: string, argv?: string[], cwd?: string, timeoutMs?: number, signal?: AbortSignal|null,
 *           onLine?: (level: "log"|"info"|"warn"|"error"|"result", text: string) => void }} options
 */
export function runJs({ code, name = "script.js", argv = [], cwd = "/", timeoutMs = RUN_LIMITS.timeoutMs, signal = null, onLine = () => {} }) {

    return new Promise(resolve => {

        if (usesModules(code)) {

            onLine("error", `${name}: import / export (ES modülü) burada çalışmaz. Tek dosyalık betikler çalışır; birden çok dosya için open ile sayfayı aç.`);

            resolve({ code: 1, timedOut: false, aborted: false, errors: 1 });

            return;
        }

        const token = randomToken();

        const limit = Math.min(Math.max(Number(timeoutMs) || RUN_LIMITS.timeoutMs, 500), RUN_LIMITS.maxTimeoutMs);

        const page = buildRunPage({ code, name, argv, cwd, token });

        let frame = null;

        let finished = false;

        let errors = 0;

        let written = 0;

        let exitCode = null;

        let clipped = false;

        let timer = 0;

        let grace = 0;

        const finish = result => {

            if (finished) return;

            finished = true;

            clearTimeout(timer);
            clearTimeout(grace);

            window.removeEventListener("message", onMessage);

            signal?.removeEventListener("abort", onAbort);

            frame?.remove();

            resolve({ errors, timedOut: false, aborted: false, ...result });
        };

        const say = (level, text) => {

            if (clipped) return;

            written += text.length;

            if (written > RUN_LIMITS.maxOutputChars) { clipped = true; onLine("error", "… çıktı çok uzadı, kesildi"); finish({ code: 1 }); return; }

            onLine(level, text);
        };

        const where = line => {

            const at = mapLine(page.segments, null, line);

            if (!at || at.file === SHIM_NAME) return "";

            return `${at.file === name ? name : at.file}:${at.line}`;
        };

        function onMessage(event) {

            if (finished || !frame || event.source !== frame.contentWindow) return;

            const data = event.data;

            if (data && typeof data === "object" && data.__lotus === token) {

                if (data.t === "exit") { exitCode = Number(data.code) || 0; clearTimeout(grace); grace = setTimeout(() => finish({ code: exitCode }), 40); return; }

                if (data.t === "idle") { clearTimeout(grace); grace = setTimeout(() => finish({ code: exitCode ?? (errors ? 1 : 0) }), 60); return; }
            }

            const message = parseBridgeMessage(data, token);

            if (!message) return;

            if (message.type === "console") {

                if (message.level !== "clear") say(message.level, message.text);

            } else if (message.type === "error") {

                if (message.message.includes(EXIT_MARK)) return;

                errors += 1;

                const at = where(message.line);

                say("error", `${at ? `${at}  ` : ""}${message.message}`);

                // like Node: an uncaught error ends the program
                clearTimeout(grace);

                grace = setTimeout(() => finish({ code: 1 }), 80);
            }
        }

        const onAbort = () => finish({ code: 130, aborted: true });

        window.addEventListener("message", onMessage);

        if (signal) { if (signal.aborted) { onAbort(); return; } signal.addEventListener("abort", onAbort, { once: true }); }

        timer = setTimeout(() => {

            say("error", `Zaman aşımı (${Math.round(limit / 1000)} sn): kod hâlâ çalışıyordu. Sonsuz döngü ya da bitmeyen bir setInterval olabilir.`);

            finish({ code: 124, timedOut: true });

        }, limit);

        frame = mountFrame(page.html);
    });
}

/**
 * A syntax error in a script, with the line it is on — nothing of the code is run (it is wrapped in a
 * function that is never called, so only the parser looks at it).
 * @returns {Promise<null|{ line: number|null, message: string }>}
 */
export function checkJsSyntax(code, name = "script.js") {

    if (usesModules(code)) return Promise.resolve(null);

    return new Promise(resolve => {

        const token = randomToken();

        const page = buildRunPage({ code, name, token, mode: "check" });

        let frame = null;

        let settled = false;

        const done = result => {

            if (settled) return;

            settled = true;

            clearTimeout(timer);

            window.removeEventListener("message", onMessage);

            frame?.remove();

            resolve(result);
        };

        function onMessage(event) {

            if (settled || !frame || event.source !== frame.contentWindow) return;

            const message = parseBridgeMessage(event.data, token);

            if (!message) return;

            if (message.type === "ready") { setTimeout(() => done(null), 30); return; }

            if (message.type === "error") {

                const at = mapLine(page.segments, null, message.line);

                done({ line: at ? Math.max(1, at.line - 1) : null, message: message.message.replace(/^Uncaught\s+/, "") });
            }
        }

        const timer = setTimeout(() => done(null), RUN_LIMITS.checkMs);

        window.addEventListener("message", onMessage);

        frame = mountFrame(page.html);
    });
}

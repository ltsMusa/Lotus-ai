/**
 * ==========================================================
 * Lotus AI - Lotus DevCore: terminal ekranı
 * ==========================================================
 * A full-screen terminal inside the app. By default it is a VIRTUAL terminal: commands run in the page
 * against a small disk that is kept on this device (js/devcore/vfs.js, store.js). In the Android app the
 * word `gercek` switches the SAME screen to a REAL session (js/devcore/realShell.js): the lines then run
 * on the phone itself, after a native permission dialog; `sanal` switches back. What a person sees:
 *
 *   • a mode badge — "AI Mod" (key AND connection present) or "Standart Mod" (otherwise, or by choice)
 *   • while typing: a 1–2 word LABEL of what the line does (+ its switches in plain words, + how risky)
 *   • while typing: SUGGESTION chips — commands, switches, file names, alternatives
 *   • Tab completes; ↑ ↓ walk the history; a quick-key bar gives phones Tab, arrows, Ctrl-C and symbols
 *   • AI Mode: a sentence ("? js dosyalarını say") becomes proposed commands; errors can be explained;
 *     code can be explained, fixed, written — all as cards that need a click (js/devcore/cards.js)
 *
 * The logic is in the other modules (all tested without a DOM); this file only wires them to the page.
 * ==========================================================
 */

import chatManager from "../chat.js";
import { openKeyWizard } from "../keyWizard.js";
import { showToast, showConfirm } from "../toast.js";
import { saveTextFile, saveBytesFile } from "../clipboard.js";
import { fetchPageText } from "../webAnalyze.js";
import { openWorkshop } from "../sandbox/workspace.js";
import { escapeHtml, icon } from "../utils.js";

import { HOME, prettyPath } from "./vfs.js";
import { Shell, describe } from "./shell.js";
import { createCommands } from "./commands.js";
import { devCommands, bytesToBase64 } from "./devCommands.js";
import { aiCommands, applyChangeSet } from "./aiCommands.js";
import { labelFor, suggest, complete, didYouMean, isNaturalLanguage, offlineHint, alternativesFor } from "./hints.js";
import { chooseMode } from "./aiPolicy.js";
import { loadDisk, createSaver, createDiskStore, loadState, saveState, stateFromShell, HISTORY_LIMIT } from "./store.js";
import { runJs, checkJsSyntax } from "./runner.js";
import { renderCard } from "./cards.js";
import { quoteWord } from "./textTools.js";
import { createRealShell, realRisk, DEFAULT_TIMEOUT_MS } from "./realShell.js";
import { nativeBridge } from "../nativeBridge.js";

const MAX_LINES = 2500;

const TEXT_FILE = /\.(txt|md|markdown|js|mjs|json|html?|css|svg|xml|csv|tsv|yml|yaml|ini|log)$/i;

const SYMBOLS = ["/", "-", "~", "|", ">", "*", "$", "&", ";", "\"", "'", "."];

const RISK_NOTE = { safe: "yalnızca bakar", change: "değiştirir", danger: "siler / sıfırlar" };

/** Commands the phone's own shell has (for suggestions only — any other line still runs and the phone answers). */
const REAL_NAMES = new Set([
    "ls", "cat", "pwd", "cd", "echo", "printf", "head", "tail", "wc", "grep", "sort", "uniq", "cut", "tr", "sed", "find", "du", "df", "date",
    "env", "which", "id", "whoami", "uname", "stat", "file", "cp", "mv", "rm", "mkdir", "rmdir", "touch", "ln", "chmod", "diff", "tee", "xargs",
    "basename", "dirname", "readlink", "realpath", "md5sum", "sha1sum", "sha256sum", "tar", "gzip", "gunzip", "zcat", "ps", "free", "uptime",
    "getprop", "ping", "sleep", "seq", "expr", "test", "clear", "help", "sanal"
]);

/** The words that start the AI commands — they do not exist in a real session. */
const AI_WORDS = /^(ai|yaz|yazdır|duzelt|düzelt|acikla|açıkla|oner|öner|analiz)(\s|$)/i;

/** Programs people expect in a terminal that the phone's own shell does not have. */
const MISSING_ON_PHONE = /^(git|python3?|pip3?|node|npm|npx|yarn|vim?|nano|emacs|gcc|clang|make|apt|apt-get|pkg|ssh|scp|rsync|zip|java|php|ruby|go|cargo|rustc|code)$/i;

const REAL_HELP = [
    "GERÇEK KABUK — yazdığın her satır telefonda gerçekten çalışır",
    "",
    "  ls · cd · pwd · cat · grep · cp · mv · rm · mkdir · find · du · df · ps · getprop …   (Android'in kendi komutları)",
    "  sanal            sanal diske ve AI'ya dön (bu oturumu bırakır)",
    "  clear · Ctrl-L   ekranı temizler",
    "  Ctrl-C           çalışan komutu durdurur",
    "",
    "Bilmen gerekenler:",
    "  • Silen / değiştiren komutlar (rm, chmod, kill …) çalışmadan önce sana sorulur.",
    "  • Her satır ayrı çalışır: cd hatırlanır, değişkenler (x=1) hatırlanmaz.",
    "  • Klavye bekleyen programlar (vim, nano, top, ssh) çalışmaz.",
    "  • git, python, node, npm telefonda hazır gelmez; onlar için sanal terminalde node vardır.",
    "  • Bu oturumda yapay zekâ yoktur; önerileri görmek için  sanal  yaz."
].join("\n");

let current = null;

let opening = null;

export const isDevCoreOpen = () => Boolean(current);

export function closeDevCore() { current?.close(); }

/**
 * Opens the terminal (once). `run` is put in the input line, not run: the person looks at it first.
 * @returns {Promise<object>} the handle ({ root, close, fill, focus })
 */
export async function openDevCore({ run = "" } = {}) {

    if (current) { current.focus(); if (run) current.fill(run); return current; }

    opening ??= (async () => {

        const [disk, state] = await Promise.all([loadDisk(), Promise.resolve(loadState())]);

        current = create({ disk, state });

        return current;

    })().finally(() => { opening = null; });

    const handle = await opening;

    if (run) handle.fill(run);

    return handle;
}

// ----------------------------------------------------------
// The page
// ----------------------------------------------------------

function build(settings) {

    const root = document.createElement("div");

    root.id = "devcore";
    root.className = "devcore";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Lotus DevCore terminal");
    root.style.setProperty("--dc-font", `${settings.fontSize}px`);

    root.innerHTML = `
        <header class="dc-top">
            <button type="button" class="dc-icon-btn" data-dc="close" aria-label="Terminali kapat" title="Kapat">${icon("x")}</button>
            <h2 class="dc-title">${icon("terminal")}<span>Lotus DevCore</span></h2>
            <button type="button" class="dc-mode" data-dc="mode" aria-live="polite"><i class="dc-dot" aria-hidden="true"></i><span data-dc-mode-text>…</span></button>
            <button type="button" class="dc-icon-btn" data-dc="menu" aria-label="Ayarlar" aria-haspopup="true" aria-expanded="false" title="Ayarlar">${icon("gear")}</button>

        <div class="dc-menu" data-dc-menu hidden role="menu">
            <label class="dc-opt"><input type="checkbox" data-opt="labels"><span>Komut etiketlerini göster<small>Yazarken ne işe yaradığını söyler</small></span></label>
            <label class="dc-opt"><input type="checkbox" data-opt="suggestions"><span>Öneri çiplerini göster<small>Komut, seçenek ve dosya adı önerir</small></span></label>
            <label class="dc-opt"><input type="checkbox" data-opt="autoRunSafe"><span>AI'nın yalnızca bakan komutlarını kendiliğinden çalıştır<small>Dosya değiştiren komutlar yine sorar</small></span></label>
            <label class="dc-opt"><input type="checkbox" data-opt="standard"><span>Her zaman Standart Mod<small>Yapay zekâ ve internet kullanılmaz</small></span></label>
            <div class="dc-opt-row">
                <span>Yazı boyutu</span>
                <button type="button" class="dc-btn" data-dc="font-down" aria-label="Yazıyı küçült">A−</button>
                <button type="button" class="dc-btn" data-dc="font-up" aria-label="Yazıyı büyüt">A+</button>
            </div>
            <div class="dc-opt-row">
                <button type="button" class="dc-btn" data-dc="clear">Ekranı temizle</button>
                <button type="button" class="dc-btn" data-dc="help">Yardım</button>
                <button type="button" class="dc-btn danger" data-dc="reset">Diski sıfırla</button>
            </div>
        </div>
        </header>

        <main class="dc-output" role="log" aria-live="polite" aria-label="Terminal çıktısı" data-dc-output tabindex="-1"></main>

        <section class="dc-assist" aria-label="Komut etiketi ve öneriler">
            <div class="dc-label-row" data-dc-label hidden></div>
            <div class="dc-chips" data-dc-chips role="group" aria-label="Öneriler"></div>
        </section>

        <form class="dc-input-row" data-dc-form autocomplete="off">
            <label class="dc-prompt" for="dc-input" data-dc-prompt></label>
            <input id="dc-input" class="dc-input" data-dc-input type="text" inputmode="text" enterkeyhint="send" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="komut yaz  ·  ? ile soru sor" aria-label="Komut satırı">
            <button type="submit" class="dc-send" data-dc="send" aria-label="Çalıştır" title="Çalıştır (Enter)">${icon("arrow-up")}</button>
            <button type="button" class="dc-send stop" data-dc="stop" aria-label="Durdur" title="Durdur (Ctrl+C)" hidden>${icon("x")}</button>
        </form>

        <nav class="dc-keys" data-dc-keys aria-label="Hızlı tuşlar">
            <button type="button" data-key="tab">Tab</button>
            <button type="button" data-key="up" aria-label="Önceki komut">↑</button>
            <button type="button" data-key="down" aria-label="Sonraki komut">↓</button>
            <button type="button" data-key="left" aria-label="Sola">←</button>
            <button type="button" data-key="right" aria-label="Sağa">→</button>
            <button type="button" data-key="ctrlc" class="warn">Ctrl-C</button>
            <button type="button" data-key="clear">Ctrl-L</button>
            ${SYMBOLS.map(symbol => `<button type="button" data-ins="${escapeHtml(symbol)}">${escapeHtml(symbol)}</button>`).join("")}
        </nav>
    `;

    return root;
}

/** The terminal's output: text in kinds, lines, cards — with a limit. */
function createView(el) {

    let line = null;

    const stick = () => el.scrollTop + el.clientHeight >= el.scrollHeight - 48;

    const trim = () => {

        const extra = el.childElementCount - MAX_LINES;

        for (let i = 0; i < extra + 100 && extra > 0 && el.firstElementChild; i += 1) el.firstElementChild.remove();
    };

    const open = () => {

        if (!line) { line = document.createElement("div"); line.className = "dc-line"; el.append(line); }

        return line;
    };

    return {

        write(text, kind = "out") {

            const follow = stick();

            const parts = String(text).split("\n");

            parts.forEach((part, index) => {

                if (part) {

                    const span = document.createElement("span");

                    span.className = `k-${kind}`;
                    span.textContent = part;

                    open().append(span);
                }

                if (index < parts.length - 1) {

                    if (!line) open();

                    line = null;
                }
            });

            trim();

            if (follow) el.scrollTop = el.scrollHeight;
        },

        card(node) {

            const follow = stick();

            line = null;

            el.append(node);

            // a tall card (an answer) is read from its top; a small one stays in view at the bottom
            if (node.offsetHeight > el.clientHeight - 24) el.scrollTop = Math.max(0, node.offsetTop - 8);
            else if (follow) el.scrollTop = el.scrollHeight;
        },

        /** A line that is already complete (the typed command, with its coloured prompt). */
        html(markup, cls = "") {

            line = null;

            const node = document.createElement("div");

            node.className = `dc-line ${cls}`.trim();
            node.innerHTML = markup;

            el.append(node);

            trim();

            el.scrollTop = el.scrollHeight;
        },

        endLine() { line = null; },

        clear() { el.replaceChildren(); line = null; }
    };
}

// ----------------------------------------------------------
// The terminal
// ----------------------------------------------------------

function create({ disk, state }) {

    const settings = { preference: state.preference, labels: state.labels, suggestions: state.suggestions, autoRunSafe: state.autoRunSafe, fontSize: state.fontSize };

    const history = [...state.history];

    const root = build(settings);

    const $ = selector => root.querySelector(selector);

    const view = createView($("[data-dc-output]"));

    const input = $("[data-dc-input]");

    const store = createDiskStore();

    const saver = createSaver(disk.fs, store, { onStatus: status => { if (status === "failed") showToast("DevCore diski bu cihaza kaydedilemedi (depolama dolu ya da kapalı olabilir).", "error", 6000); } });

    let busy = false;

    let controller = null;

    let last = null;

    let followUps = [];

    let mode = null;

    let histIndex = -1;

    let draft = "";

    let lastOutput = "";

    // "virtual" = the disk kept on this device; "real" = lines run on the phone (Android app, after the person agrees)
    let session = "virtual";

    let real = null;

    let realCwd = "";

    let realHome = "";

    const realHistory = [];

    const activeHistory = () => (session === "real" ? realHistory : history);

    // ---- the shell and what it can reach in the app ----

    const host = {

        clear: () => view.clear(),

        close: () => close(),

        getHistory: () => [...history],

        clearHistory: () => { history.length = 0; persist(); },

        getMode: () => computeMode(),

        setPreference: value => { settings.preference = value === "standard" ? "standard" : "auto"; syncMenu(); refreshMode({ announce: true }); persist(); },

        getSetting: key => settings[key],

        getLast: () => last,

        print: (text, kind = "info") => { view.write(`${text}\n`, kind); },

        runJs: options => runJs(options),

        checkJs: (code, name) => checkJsSyntax(code, name),

        openWorkshop: options => openWorkshop(options),

        saveFile: ({ name, data, mime }) => (typeof data === "string" ? saveTextFile(name, data, mime) : saveBytesFile(name, data, mime)),

        pickFiles: () => pickFiles(),

        fetchText: async (url, { signal } = {}) => {

            const response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });

            const type = response.headers.get("content-type") ?? "";

            if (type && !/text|json|xml|javascript|svg/i.test(type)) throw new Error(`metin olmayan içerik (${type.split(";")[0]})`);

            return { ok: response.ok, status: response.status, text: await response.text() };
        },

        readPage: (url, { signal } = {}) => fetchPageText(url, { signal }),

        ai: {

            complete: async (system, user, { signal, timeoutMs } = {}) => {

                const own = new AbortController();

                const onAbort = () => own.abort();

                signal?.addEventListener("abort", onAbort, { once: true });

                try {

                    return await chatManager.apiManager.completeOnce(system, user, { controller: own, timeoutMs });

                } finally { signal?.removeEventListener("abort", onAbort); }
            }
        },

        openKeys: () => openKeyWizard(),

        isReal: () => session === "real",

        enterReal: options => enterReal(options),

        leaveReal: () => leaveReal()
    };

    const commands = createCommands(devCommands, aiCommands);

    const shell = new Shell({ fs: disk.fs, commands, host, cwd: disk.fs.isDir(state.cwd) ? state.cwd : HOME, env: state.env, aliases: state.aliases });

    const allNames = new Set(commands.keys());

    // ---- mode ----

    function computeMode() {

        let hasKey = false;

        try { hasKey = chatManager.apiManager.cloudCandidates().length > 0; } catch { hasKey = false; }

        return chooseMode({ preference: settings.preference, hasKey, online: navigator.onLine !== false });
    }

    function refreshMode({ announce = false } = {}) {

        const next = computeMode();

        const changed = !mode || mode.mode !== next.mode;

        mode = next;

        const badge = $("[data-dc='mode']");

        if (session === "real") {

            badge.dataset.mode = "real";
            badge.title = "Gerçek kabuk: komutlar telefonda çalışır. Dokununca ayrıntı.";
            $("[data-dc-mode-text]").textContent = "Gerçek";

            return next;
        }

        badge.dataset.mode = next.mode;
        badge.title = next.mode === "ai" ? "AI Mod: anahtar ve internet var. Dokununca ayrıntı." : `Standart Mod: ${next.reason}. Dokununca ayrıntı.`;
        $("[data-dc-mode-text]").textContent = next.mode === "ai" ? "AI Mod" : "Standart Mod";

        if (announce && changed) view.write(next.mode === "ai" ? "AI Mod'a geçildi: istersen kendi cümlenle sorabilirsin (? ile başla).\n" : `Standart Mod'a geçildi: ${next.reason}. Komutlar çevrimdışı çalışmaya devam eder.\n`, "info");

        return next;
    }

    // ---- persistence ----

    function persist() {

        saveState(stateFromShell(shell, settings, history));

        saver.schedule();
    }

    // ---- the prompt and the typed line ----

    /** The phone's path, with the home folder as ~ . */
    const prettyReal = path => (realHome && (path === realHome || path.startsWith(`${realHome}/`)) ? `~${path.slice(realHome.length)}` : path);

    const promptHtml = () => (session === "real"
        ? `<span class="dc-who"><span class="dc-user">lotus@telefon</span><span class="dc-sep">:</span></span><span class="dc-path">${escapeHtml(prettyReal(realCwd))}</span><span class="dc-sep">$</span>`
        : `<span class="dc-who"><span class="dc-user">lotus@devcore</span><span class="dc-sep">:</span></span><span class="dc-path">${escapeHtml(prettyPath(shell.cwd))}</span><span class="dc-sep">$</span>`);

    function updatePrompt() {

        $("[data-dc-prompt]").innerHTML = promptHtml();
    }

    function echo(text) { view.html(`${promptHtml()} <span class="dc-typed">${escapeHtml(text)}</span>`, "dc-echo"); }

    // in a real session there is no virtual disk to suggest file names from
    const hintContext = () => (session === "real"
        ? { aliases: {}, names: REAL_NAMES, fs: null, cwd: "/", history: realHistory }
        : { aliases: shell.aliases, names: allNames, fs: disk.fs, cwd: shell.cwd, history });

    // ---- running ----

    const lastChars = text => (text.length > 3000 ? text.slice(-3000) : text);

    const sink = {

        write: (text, kind) => { lastOutput = lastChars(lastOutput + text); view.write(text, kind); },

        card: (type, data) => {

            const node = renderCard(type, data, cardApi);

            if (node) view.card(node);
        }
    };

    /** Sentences and free text go to the AI commands as ONE word, so quotes, $ and * in them are just text. */
    function rewrite(text) {

        const free = text.match(/^(\?|ai|yaz|yazdır)\s+([\s\S]+)$/i);

        if (free) return `${free[1] === "?" ? "ai" : free[1].toLowerCase().replace("yazdır", "yaz")} ${quoteWord(free[2].trim())}`;

        const fix = text.match(/^(duzelt|düzelt)\s+(\S+)\s+([\s\S]+)$/i);

        if (fix) return `duzelt ${fix[2]} ${quoteWord(fix[3].trim())}`;

        const explain = text.match(/^(acikla|açıkla)\s+([\s\S]+)$/i);

        if (explain && describe(text).error) return `acikla ${quoteWord(explain[2].trim())}`;

        if (isNaturalLanguage(text, allNames)) return `ai ${quoteWord(text)}`;

        return text;
    }

    function remember(text) {

        // real lines stay in memory only: they can hold paths and secrets, and are not saved with the virtual disk
        const list = activeHistory();

        if (list.at(-1) !== text) list.push(text);

        if (list.length > HISTORY_LIMIT) list.splice(0, list.length - HISTORY_LIMIT);
    }

    function setBusy(on) {

        busy = on;

        root.classList.toggle("is-busy", on);

        $("[data-dc='send']").hidden = on;
        $("[data-dc='stop']").hidden = !on;
    }

    /** Runs one line as if it was typed. Resolves with the shell's result (never rejects). */
    async function execute(line, { fromInput = false } = {}) {

        const text = String(line ?? "").replace(/\r?\n/g, " ").trim();

        if (busy) { showToast("Önceki komut hâlâ çalışıyor. Durdurmak için Ctrl-C.", "info", 2500); return { code: 1 }; }

        if (!text) { echo(""); return { code: 0 }; }

        remember(text);

        histIndex = -1;

        echo(text);

        followUps = [];

        refreshMode({ announce: session !== "real" });

        setBusy(true);

        controller = new AbortController();

        lastOutput = "";

        let result;

        try {

            result = session === "real"
                ? await runRealLine(text)
                : await shell.run(rewrite(text), { out: sink, err: sink, signal: controller.signal });

        } catch (error) {

            view.write(`devcore: ${error?.message ?? error}\n`, "err");

            result = { code: 1 };
        }

        controller = null;

        view.endLine();

        last = { line: text, code: result.code, notFound: result.notFound, syntax: result.syntax, output: lastOutput };

        setBusy(false);

        afterRun(text, result);

        updatePrompt();

        persist();

        if (fromInput) { renderHints(); input.focus({ preventScroll: true }); }

        return result;
    }

    /** What to say and offer after a command that did not work — in plain words, offline. */
    function afterRun(text, result) {

        if (session === "real") { realAfterRun(text, result); return; }

        if (result.aborted || result.code === 0 || result.code === 130) return;

        const hint = offlineHint(text, result, lastOutput, { names: allNames, history, fs: disk.fs, cwd: shell.cwd });

        if (hint) view.write(`${hint}\n`, "hint");

        if (result.notFound) {

            const rest = text.slice(result.notFound.length);

            followUps = didYouMean(result.notFound, { names: allNames, history, limit: 3 }).map(name => ({ kind: "command", text: name, label: "bunu mu demek istedin?", insert: `${name}${rest}` }));

            if (mode?.mode === "ai") followUps.push({ kind: "ai", text: "AI'ya sor", label: "kendi cümlenle", insert: `? ${text}` });

        } else {

            followUps = [{ kind: "explain", text: "Neden?", label: mode?.mode === "ai" ? "AI açıklasın" : "açıklama", insert: "acikla" }];
        }
    }

    // ---- the real session (Android app) ----

    /** Plain-words help after a real line failed. */
    function realAfterRun(text, result) {

        followUps = [];

        if (result.aborted || result.code === 0 || result.code === 130) return;

        const word = (text.trim().split(/\s+/)[0] ?? "").replace(/^.*\//, "");

        if (MISSING_ON_PHONE.test(word) && (result.code === 127 || /not found|inaccessible|No such file/i.test(lastOutput))) {

            view.write(`${word} telefonun kendi kabuğunda yok. JavaScript denemek için sanal terminalde node var (sanal yaz).\n`, "hint");

        } else if (result.code === 127) {

            view.write("Bu komut telefonda yok. Çalışanları görmek için: help\n", "hint");

        } else if (/Permission denied|Operation not permitted/i.test(lastOutput)) {

            view.write("Erişim engellendi: uygulama yalnızca kendi klasörüne ve herkese açık yerlere dokunabilir. Ev klasörüne dönmek için: cd\n", "hint");
        }
    }

    /** One line in the real session. Never throws. */
    async function runRealLine(text) {

        if (/^(sanal|exit|logout)$/i.test(text)) { leaveReal(); return { code: 0 }; }

        if (/^(clear|cls)$/i.test(text)) { view.clear(); return { code: 0 }; }

        if (/^(help|yardim|yardım)$/i.test(text)) { view.write(`${REAL_HELP}\n`, "info"); return { code: 0 }; }

        if (/^gercek$/i.test(text)) { view.write("Zaten gerçek oturumdasın. Sanal diske dönmek için: sanal\n", "info"); return { code: 0 }; }

        if (/^\?/.test(text) || AI_WORDS.test(text)) { view.write("Gerçek oturumda yapay zekâ komutları yok. Sanal oturuma dönmek için: sanal\n", "hint"); return { code: 1 }; }

        const risk = realRisk(text);

        if (risk.level === "danger") {

            const ok = await showConfirm(`Bu komut telefonda GERÇEKTEN çalışacak: ${text} — ${risk.reasons.join("; ")}. Geri alınamayabilir.`, { okLabel: "Çalıştır", danger: true });

            if (!ok) { view.write("iptal edildi\n", "dim"); return { code: 130, aborted: true }; }
        }

        const result = await real.run(text, { cwd: realCwd, signal: controller.signal, onOutput: (chunk, isError) => sink.write(chunk, isError ? "err" : "out") });

        if (result.cwd) realCwd = result.cwd;

        if (result.error) view.write(`telefon: ${result.error}\n`, "err");
        else if (result.timedOut) view.write(`zaman aşımı: komut ${Math.round(DEFAULT_TIMEOUT_MS / 1000)} saniye sonra durduruldu\n`, "err");
        else if (result.truncated) view.write("çıktı çok uzundu: kesildi ve komut durduruldu\n", "warn");
        else if (result.cancelled) view.write("^C\n", "dim");

        return { code: result.code, aborted: result.cancelled };
    }

    /** Asks the phone (native dialog) and, if the person agrees, switches this screen to the real session. */
    async function enterReal({ signal } = {}) {

        if (!nativeBridge()) return { ok: false, message: "gerçek kabuk yalnızca Android uygulamasında var (bu tarayıcıda yok). Sanal terminal her zamanki gibi çalışır." };

        real ??= createRealShell();

        if (!real.available()) return { ok: false, message: "bu uygulama sürümünde gerçek kabuk yok — Lotus AI'nın Android uygulamasını güncelle" };

        if (!real.ready) view.write("Telefonda bir izin penceresi açıldı: devam etmek için \"İzin ver\"e dokun.\n", "info");

        let info;

        try {

            info = await Promise.race([
                real.enable(),
                new Promise((resolve, reject) => {

                    const stop = () => reject(new Error("iptal edildi"));

                    if (signal?.aborted) stop();
                    else signal?.addEventListener("abort", stop, { once: true });
                })
            ]);

        } catch (error) {

            return { ok: false, message: `gerçek kabuk açılmadı: ${error?.message ?? error}` };
        }

        session = "real";

        realHome = info.home;
        realCwd = info.home;

        root.classList.add("dc-real");

        refreshMode();

        updatePrompt();

        view.write("GERÇEK KABUK — komutlar telefonda gerçekten çalışır (sanal disk değil)\n", "warn");
        view.write(`kabuk: ${info.shell}${info.packageFolder ? " + paket klasörü (usr)" : ""}  ·  ev: ${info.home}\n`, "dim");
        view.write("Çıkmak için: sanal  ·  Ctrl-C durdurur  ·  yardım için: help\n", "info");
        view.write("Her satır ayrı çalışır (cd hatırlanır, değişkenler hatırlanmaz); vim/top/ssh gibi klavye bekleyen programlar çalışmaz; git/python/node hazır gelmez.\n", "dim");

        renderHints();

        return { ok: true };
    }

    function leaveReal() {

        if (session !== "real") return;

        session = "virtual";

        root.classList.remove("dc-real");

        refreshMode();

        updatePrompt();

        followUps = [];

        view.write("Sanal oturuma dönüldü (cihazda saklanan disk). AI ve sanal komutlar yeniden açık.\n", "info");

        renderHints();
    }

    function interrupt() {

        if (busy) { controller?.abort(); return; }

        if (input.value) { echo(`${input.value}^C`); input.value = ""; renderHints(); return; }

        view.write("^C\n", "dim");
    }

    // ---- the label and the suggestion chips ----

    let hintFrame = 0;

    function scheduleHints() {

        cancelAnimationFrame(hintFrame);

        hintFrame = requestAnimationFrame(renderHints);
    }

    function renderLabel(value) {

        const row = $("[data-dc-label]");

        row.hidden = true;

        if (!settings.labels || !value.trim()) return;

        if (session === "real") { renderRealLabel(row, value); return; }

        const natural = isNaturalLanguage(value, allNames);

        const label = labelFor(value, hintContext());

        if (natural) {

            row.dataset.risk = "safe";

            row.innerHTML = `<span class="dc-chip-label">${mode?.mode === "ai" ? "AI'ya sorulacak" : "komut aranacak"}</span><span class="dc-risk-note">${mode?.mode === "ai" ? "önerilen komutlar sana gösterilir" : "AI Mod kapalı: komutlar arasında aranır"}</span>`;
            row.hidden = false;

            return;
        }

        if (!label.chip) return;

        row.dataset.risk = label.error ? "safe" : label.risk.level;

        row.title = label.detail || "";

        const flags = [...new Set(label.parts.flatMap(part => part.flags))].slice(0, 4);

        row.innerHTML = `
            <span class="dc-chip-label">${escapeHtml(label.chip)}</span>
            ${flags.map(flag => `<span class="dc-flag">${escapeHtml(flag)}</span>`).join("")}
            ${!label.error && label.parts.length && label.risk.level !== "safe" ? `<span class="dc-risk-note">${escapeHtml(label.risk.reasons[0] ?? RISK_NOTE[label.risk.level])}</span>` : ""}
        `;

        row.hidden = false;
    }

    /** The label of a real line: the same plain words, but risk is judged by the real list. */
    function renderRealLabel(row, value) {

        const risk = realRisk(value);

        const label = labelFor(value, hintContext());

        // the label words describe the virtual commands: trust them only when every part is a known command
        const known = Boolean(label.chip) && !label.error && label.parts.length > 0 && label.parts.every(part => !part.unknown && !part.unsupported && !part.code);

        row.dataset.risk = risk.level;

        row.title = known ? (label.detail || "") : "Bu satır telefonda gerçekten çalışır.";

        const flags = known ? [...new Set(label.parts.flatMap(part => part.flags))].slice(0, 4) : [];

        row.innerHTML = `
            <span class="dc-chip-label">${escapeHtml(known ? label.chip : "telefon komutu")}</span>
            ${flags.map(flag => `<span class="dc-flag">${escapeHtml(flag)}</span>`).join("")}
            <span class="dc-risk-note">${escapeHtml(risk.level === "safe" ? "gerçekten çalışır" : (risk.reasons[0] ?? RISK_NOTE[risk.level]))}</span>
        `;

        row.hidden = false;
    }

    const REAL_STARTERS = [
        { kind: "command", text: "ls", label: "listele", insert: "ls" },
        { kind: "command", text: "pwd", label: "neredeyim", insert: "pwd" },
        { kind: "command", text: "df", label: "disk durumu", insert: "df" },
        { kind: "command", text: "sanal", label: "sanal diske dön", insert: "sanal" }
    ];

    const STARTERS = [
        { kind: "command", text: "ls", label: "listele", insert: "ls" },
        { kind: "command", text: "help", label: "yardım", insert: "help" },
        { kind: "command", text: "oner", label: "sonraki adım", insert: "oner" },
        { kind: "command", text: "analiz", label: "proje özeti", insert: "analiz" }
    ];

    function chipsFor(value) {

        if (session === "real") {

            if (!value.trim()) {

                const recent = [...new Set([...realHistory].reverse())].filter(line => !/^(clear|exit|sanal)\b/.test(line)).slice(0, 3).map(line => ({ kind: "history", text: line, label: "son komut", insert: line }));

                return [...recent, ...REAL_STARTERS].filter((item, index, all) => all.findIndex(other => other.insert === item.insert) === index).slice(0, 8);
            }

            return suggest(value, { ...hintContext(), limit: 8 });
        }

        if (!value.trim()) {

            const recent = [...new Set([...history].reverse())].filter(line => !/^(clear|exit)\b/.test(line)).slice(0, 3).map(line => ({ kind: "history", text: line, label: "son komut", insert: line }));

            return [...followUps, ...recent, ...STARTERS].filter((item, index, all) => all.findIndex(other => other.insert === item.insert) === index).slice(0, 8);
        }

        const items = suggest(value, { ...hintContext(), limit: 8 });

        // a typed line of code: offer to run it
        const info = labelFor(value, hintContext());

        if (info.parts[0]?.code && /JavaScript/.test(info.chip)) items.unshift({ kind: "example", text: "JS olarak çalıştır", label: "node -e", insert: `node -e ${quoteWord(value)}` });

        if (!items.length && !info.error) {

            const alternatives = alternativesFor(value, { names: allNames });

            for (const item of alternatives) items.push({ kind: "alternative", text: item.name, label: `alternatif: ${item.label}`, insert: item.insert });
        }

        return items;
    }

    function renderChips(value) {

        const box = $("[data-dc-chips]");

        if (!settings.suggestions) { box.replaceChildren(); box.hidden = true; return; }

        const items = chipsFor(value);

        box.hidden = !items.length;

        box.innerHTML = items.map((item, index) => `<button type="button" class="dc-chip" data-kind="${escapeHtml(item.kind)}" data-i="${index}" tabindex="-1"><b>${escapeHtml(item.text.length > 34 ? `${item.text.slice(0, 33)}…` : item.text)}</b>${item.label ? `<small>${escapeHtml(item.label)}</small>` : ""}</button>`).join("");

        box._items = items;
    }

    function renderHints() {

        const value = input.value;

        renderLabel(value);

        renderChips(value);
    }

    // ---- input ----

    function setValue(text, { run = false } = {}) {

        input.value = text;

        input.focus({ preventScroll: true });

        try { input.setSelectionRange(text.length, text.length); } catch { /* not focusable yet */ }

        histIndex = -1;

        renderHints();

        if (run) execute(text, { fromInput: true }).then(() => { input.value = ""; renderHints(); });
    }

    function doTab() {

        const before = input.value;

        const result = complete(before, hintContext());

        if (result.line !== before) { input.value = result.line; renderHints(); }

        else if (result.options.length > 1) { echo(before); view.write(`${result.options.slice(0, 40).join("  ")}${result.options.length > 40 ? "  …" : ""}\n`, "info"); }

        input.focus({ preventScroll: true });
    }

    function walkHistory(direction) {

        const list = activeHistory();

        if (!list.length) return;

        if (histIndex === -1) { if (direction > 0) return; draft = input.value; histIndex = list.length; }

        histIndex = Math.min(list.length, Math.max(0, histIndex + direction));

        input.value = histIndex >= list.length ? draft : list[histIndex];

        if (histIndex >= list.length) histIndex = -1;

        try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ }

        renderHints();
    }

    input.addEventListener("input", () => { histIndex = -1; scheduleHints(); });

    input.addEventListener("paste", event => {

        const text = event.clipboardData?.getData("text") ?? "";

        if (!/\r?\n/.test(text.trim())) return;

        // several pasted lines = the same commands one after another
        event.preventDefault();

        const joined = text.split(/\r?\n/).map(line => line.replace(/^\s*\$\s+/, "").trim()).filter(Boolean).join("; ");

        input.setRangeText(joined, input.selectionStart, input.selectionEnd, "end");

        scheduleHints();
    });

    input.addEventListener("keydown", event => {

        if (event.isComposing) return;

        const ctrl = event.ctrlKey || event.metaKey;

        if (event.key === "Tab" && !event.shiftKey) { event.preventDefault(); doTab(); return; }

        if (event.key === "ArrowUp") { event.preventDefault(); walkHistory(-1); return; }

        if (event.key === "ArrowDown") { event.preventDefault(); walkHistory(1); return; }

        if (ctrl && event.key.toLowerCase() === "c" && input.selectionStart === input.selectionEnd) { event.preventDefault(); interrupt(); return; }

        if (ctrl && event.key.toLowerCase() === "l") { event.preventDefault(); view.clear(); return; }

        if (ctrl && event.key.toLowerCase() === "u") { event.preventDefault(); input.value = ""; renderHints(); return; }

        if (event.key === "Escape") { if (!$("[data-dc-menu]").hidden) toggleMenu(false); else if (input.value) { input.value = ""; renderHints(); } }
    });

    $("[data-dc-form]").addEventListener("submit", event => {

        event.preventDefault();

        const text = input.value;

        input.value = "";

        renderHints();

        execute(text, { fromInput: true });
    });

    // the chips and the quick keys must not take the keyboard away
    const keepFocus = event => { if (event.target.closest("button")) event.preventDefault(); };

    $("[data-dc-chips]").addEventListener("pointerdown", keepFocus);
    $("[data-dc-keys]").addEventListener("pointerdown", keepFocus);

    $("[data-dc-chips]").addEventListener("click", event => {

        const button = event.target.closest(".dc-chip");

        if (!button) return;

        const item = $("[data-dc-chips]")._items?.[Number(button.dataset.i)];

        if (!item) return;

        // "Neden?" and the history are for running right away; the rest only fill the line, so it can be read first
        if (item.kind === "explain") { execute(item.insert, { fromInput: true }); return; }

        setValue(item.insert);
    });

    $("[data-dc-label]").addEventListener("click", () => { const detail = $("[data-dc-label]").title; if (detail) showToast(detail, "info", 6000); });

    $("[data-dc-keys]").addEventListener("click", event => {

        const button = event.target.closest("button");

        if (!button) return;

        if (button.dataset.ins) {

            const start = input.selectionStart ?? input.value.length;

            input.setRangeText(button.dataset.ins, start, input.selectionEnd ?? start, "end");

            input.focus({ preventScroll: true });

            scheduleHints();

            return;
        }

        const key = button.dataset.key;

        if (key === "tab") doTab();
        else if (key === "up") walkHistory(-1);
        else if (key === "down") walkHistory(1);
        else if (key === "ctrlc") interrupt();
        else if (key === "clear") view.clear();
        else if (key === "left" || key === "right") {

            const at = (input.selectionStart ?? 0) + (key === "left" ? -1 : 1);

            input.focus({ preventScroll: true });

            input.setSelectionRange(Math.max(0, at), Math.max(0, at));
        }
    });

    $("[data-dc='stop']").addEventListener("click", interrupt);

    // ---- the cards' access to the terminal ----

    // cards come from the virtual (AI) session: their commands must not run on the phone by accident
    const virtualOnly = () => { showToast("Bu öneri sanal oturum içindi. Önce  sanal  yaz.", "info", 3500); };

    const cardApi = {

        run: line => { if (session === "real") { virtualOnly(); return Promise.resolve({ code: 1 }); } return execute(line); },

        fill: line => { if (session === "real") { virtualOnly(); return; } setValue(line); },

        apply: (dir, changes) => {

            const written = applyChangeSet({ fs: disk.fs, shell, dir, changes });

            persist();

            return written;
        },

        readOld: (dir, name) => { try { return disk.fs.readText(`${dir}/${name}`); } catch { return ""; } },

        openKeys: () => openKeyWizard(),

        confirm: (message, options) => { if (session === "real") { virtualOnly(); return Promise.resolve(false); } return showConfirm(message, options); }
    };

    // ---- files from the device ----

    function pickFiles() {

        return new Promise(resolve => {

            const picker = document.createElement("input");

            picker.type = "file";
            picker.multiple = true;
            picker.style.display = "none";

            document.body.append(picker);

            const done = files => { picker.remove(); resolve(files); };

            picker.addEventListener("cancel", () => done([]), { once: true });

            picker.addEventListener("change", async () => {

                const out = [];

                for (const file of picker.files ?? []) {

                    if (file.size > 1_400_000) { host.print(`${file.name}: çok büyük (en çok 1,4 MB), atlandı`, "err"); continue; }

                    try {

                        if (file.type.startsWith("text/") || TEXT_FILE.test(file.name)) out.push({ name: file.name, data: await file.text(), binary: false });
                        else out.push({ name: file.name, data: bytesToBase64(new Uint8Array(await file.arrayBuffer())), binary: true });

                    } catch { host.print(`${file.name}: okunamadı`, "err"); }
                }

                done(out);

            }, { once: true });

            picker.click();
        });
    }

    // ---- the menu ----

    const menu = $("[data-dc-menu]");

    function syncMenu() {

        menu.querySelector("[data-opt='labels']").checked = settings.labels;
        menu.querySelector("[data-opt='suggestions']").checked = settings.suggestions;
        menu.querySelector("[data-opt='autoRunSafe']").checked = settings.autoRunSafe;
        menu.querySelector("[data-opt='standard']").checked = settings.preference === "standard";
    }

    function toggleMenu(open) {

        menu.hidden = !open;

        $("[data-dc='menu']").setAttribute("aria-expanded", String(open));
    }

    menu.addEventListener("change", event => {

        const option = event.target.dataset.opt;

        if (!option) return;

        if (option === "standard") { settings.preference = event.target.checked ? "standard" : "auto"; refreshMode({ announce: true }); }
        else settings[option] = event.target.checked;

        persist();

        renderHints();
    });

    function setFont(size) {

        settings.fontSize = Math.min(20, Math.max(11, size));

        root.style.setProperty("--dc-font", `${settings.fontSize}px`);

        persist();
    }

    root.addEventListener("click", async event => {

        const button = event.target.closest("[data-dc]");

        if (!button) { if (!menu.hidden && !event.target.closest("[data-dc-menu]")) toggleMenu(false); return; }

        const action = button.dataset.dc;

        if (action === "close") close();
        else if (action === "menu") toggleMenu(menu.hidden);
        else if (action === "font-up") setFont(settings.fontSize + 1);
        else if (action === "font-down") setFont(settings.fontSize - 1);
        else if (action === "clear") { view.clear(); toggleMenu(false); }
        else if (action === "help") { toggleMenu(false); execute("help"); }
        else if (action === "reset") {

            toggleMenu(false);

            if (session === "real") { showToast("Sanal diski sıfırlamak için önce  sanal  yaz (gerçek oturumda disk sıfırlanmaz).", "info", 4000); return; }

            if (await showConfirm("Sanal diskteki TÜM dosyalar silinip örnek dosyalarla yeniden başlanır. (Hemen ardından undo yazarak geri alabilirsin.)", { okLabel: "Sıfırla", danger: true })) execute("devcore sifirla --evet");

        } else if (action === "mode") {

            const now = computeMode();

            if (session === "real") showToast("Gerçek kabuk: yazdığın komutlar bu telefonda çalışır; yapay zekâya hiçbir şey gönderilmez. Çıkmak için  sanal  yaz.", "info", 6000);
            else if (now.mode === "ai") showToast("AI Mod: anahtarın ve internet var. Yazdığın istek, ilgili dosya içerikleri ve son çıktı seçtiğin yapay zekâ sağlayıcısına gönderilir; disk ve komutlar cihazında kalır.", "info", 7000);
            else if (/anahtar/i.test(now.reason)) { showToast("Standart Mod: yapay zekâ için bir API anahtarı gerekir.", "info", 4000); openKeyWizard(); }
            else showToast(`Standart Mod: ${now.reason}. Komutlar çevrimdışı çalışır.`, "info", 4500);
        }
    });

    // ---- keeping the layout right when a phone keyboard opens ----

    const viewport = window.visualViewport;

    const fit = () => {

        if (!viewport) return;

        root.style.setProperty("--dc-h", `${Math.round(viewport.height)}px`);
        root.style.setProperty("--dc-top", `${Math.round(viewport.offsetTop)}px`);

        $("[data-dc-output]").scrollTop = $("[data-dc-output]").scrollHeight;
    };

    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);

    // ---- when the world changes: the connection, the keys ----

    const onNetwork = () => refreshMode({ announce: true });

    window.addEventListener("online", onNetwork);
    window.addEventListener("offline", onNetwork);
    window.addEventListener("focus", onNetwork);

    const modeTimer = setInterval(() => { if (!busy) refreshMode({ announce: true }); }, 5000);

    const onHide = () => { saveState(stateFromShell(shell, settings, history)); saver.flush(); };

    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") onHide(); });

    // ---- start ----

    const opener = document.activeElement;

    document.body.append(root);

    document.body.classList.add("devcore-open");

    syncMenu();

    refreshMode();

    updatePrompt();

    renderHints();

    banner();

    fit();

    input.focus({ preventScroll: true });

    function banner() {

        view.write("Lotus DevCore — AI destekli terminal\n", "title");
        view.write(mode.mode === "ai" ? "● AI Mod: anahtarın ve internet var. Kendi cümlenle sorabilirsin:  ? js dosyalarını say\n" : `● Standart Mod: ${mode.reason}. Klasik terminal gibi çalışır; komutlar çevrimdışı çalışır.\n`, "info");
        view.write("Bu, cihazında saklanan sanal bir disk üzerinde çalışır (telefonun gerçek kabuğu değildir).\n", "dim");

        if (typeof nativeBridge()?.shellRequest === "function") view.write("Komutları telefonda gerçekten çalıştırmak için:  gercek   (önce telefon izin sorar)\n", "hint");

        if (disk.fresh) view.write(`Başlamak için örnek bir proje hazır:  cd ornek  →  open index.html   ·   hepsi için  help\n`, "hint");
        else view.write("İpucu: help · Tab tamamlar · ↑ önceki komut · undo son değişikliği geri alır\n", "dim");

        view.write("\n");
    }

    function close() {

        if (current?.root !== root) return;

        current = null;

        clearTimeout(hintFrame);
        clearInterval(modeTimer);

        controller?.abort();

        real?.dispose();

        window.removeEventListener("online", onNetwork);
        window.removeEventListener("offline", onNetwork);
        window.removeEventListener("focus", onNetwork);
        window.removeEventListener("pagehide", onHide);

        viewport?.removeEventListener("resize", fit);
        viewport?.removeEventListener("scroll", fit);

        saveState(stateFromShell(shell, settings, history));

        saver.flush();

        root.remove();

        document.body.classList.remove("devcore-open");

        try { opener?.focus?.({ preventScroll: true }); } catch { /* the opener is gone */ }
    }

    return {

        root,

        close,

        focus: () => input.focus({ preventScroll: true }),

        /** Puts a line in the input (the person presses Enter). */
        fill: text => setValue(text),

        /** Runs a line as if typed (for tests and shortcuts). */
        run: line => execute(line),

        // (for tests)
        get shell() { return shell; },

        get fs() { return disk.fs; }
    };
}

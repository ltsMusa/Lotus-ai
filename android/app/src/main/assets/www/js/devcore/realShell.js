/**
 * ==========================================================
 * Lotus AI - DevCore: gerçek kabuk (Android uygulaması)
 * ==========================================================
 * In the Android app the terminal can leave the virtual disk and run commands for REAL on the phone
 * (MainActivity.java + ShellRunner.java). This file is the page's side of it:
 *
 *   createRealShell()   asks for permission (a native dialog the page can not click), then runs lines
 *                       and streams what they print
 *   realRisk(line)      how risky a real line is — the virtual terminal's own list does not know the
 *                       phone's commands, so real lines are judged here (danger → the person confirms)
 *   stripAnsi(text)     colour codes out of the output
 *
 * What the real shell is: the phone's own sh + toybox (ls, cat, grep, sed, cp, mv, find, …), as this
 * app — no root, no other app's data. Each line is its own `sh -c` without a keyboard (programs that
 * wait for input, like vim or top, do not work); `cd` is remembered, variables are not. git, python,
 * node, npm are not on the phone unless a Termux-style package folder is put in the app's files.
 * ==========================================================
 */

export const FAILSAFE_MS = 20000;

export const READY_TIMEOUT_MS = 90000;

export const DEFAULT_TIMEOUT_MS = 60000;

export const MAX_TIMEOUT_MS = 600000;

/** Colour / cursor codes a program may print even without a terminal. */
export function stripAnsi(text) {

    return String(text)
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/\x1b[()][A-Za-z0-9]/g, "")
        .replace(/\r(?!\n)/g, "\n")
        .replace(/\r/g, "");
}

/** The bridge's own words for "it did not start" → plain Turkish. */
export function describeProblem(code) {

    const map = {
        denied: "izin yok — önce  gercek  yaz ve telefondaki pencerede İzin ver'e dokun",
        busy: "başka bir komut çalışıyor; bitmesini bekle ya da Ctrl-C ile durdur",
        empty: "boş komut",
        "bad-id": "komut kimliği geçersiz",
        "too-long": "komut çok uzun"
    };

    return map[code] ?? `başlatılamadı (${code})`;
}

// ----------------------------------------------------------
// risk
// ----------------------------------------------------------

const DANGER_COMMANDS = new Map([
    ["rm", "Dosya ya da dizin siler"], ["rmdir", "Dizin siler"], ["dd", "Doğrudan diske yazar"], ["shred", "Dosyayı geri getirilemez siler"],
    ["truncate", "Dosyayı keser"], ["mkfs", "Diski biçimlendirir"], ["mount", "Dosya sistemi bağlar"], ["umount", "Dosya sistemi ayırır"],
    ["reboot", "Telefonu yeniden başlatır"], ["shutdown", "Telefonu kapatır"], ["halt", "Telefonu kapatır"], ["poweroff", "Telefonu kapatır"],
    ["kill", "Süreç sonlandırır"], ["killall", "Süreç sonlandırır"], ["pkill", "Süreç sonlandırır"],
    ["chmod", "İzinleri değiştirir"], ["chown", "Sahibi değiştirir"], ["chgrp", "Grubu değiştirir"],
    ["su", "Yönetici olmaya çalışır"], ["sudo", "Yönetici olmaya çalışır"],
    ["pm", "Uygulama yönetir"], ["am", "Uygulama yönetir"], ["settings", "Sistem ayarını değiştirir"], ["svc", "Sistem hizmetini değiştirir"],
    ["setprop", "Sistem özelliğini değiştirir"], ["wipe", "Veri siler"], ["format", "Biçimlendirir"], ["fsck", "Dosya sistemini onarır"]
]);

const SAFE_COMMANDS = new Set([
    "ls", "cat", "pwd", "echo", "printf", "head", "tail", "wc", "grep", "egrep", "fgrep", "sort", "uniq", "cut", "tr", "stat", "file", "du", "df",
    "date", "id", "whoami", "uname", "env", "printenv", "which", "type", "test", "[", "true", "false", "sleep", "basename", "dirname", "readlink",
    "realpath", "md5sum", "sha1sum", "sha256sum", "diff", "cmp", "od", "hexdump", "strings", "seq", "expr", "cd", "find", "tree", "less", "more",
    "nl", "rev", "tac", "paste", "comm", "fold", "xxd", "free", "uptime", "ps", "top", "getprop", "help", "history", "ping", "nslookup"
]);

const WRAPPERS = new Set(["env", "nohup", "exec", "time", "command", "xargs", "busybox", "toybox", "timeout", "nice", "setsid"]);

/**
 * Splits a real shell line into its simple commands (words only; good enough to judge risk, not to run).
 * @returns {string[][]}
 */
function simpleCommands(line) {

    const commands = [];

    let words = [];

    let word = "";

    let quote = null;

    const endWord = () => { if (word !== "") { words.push(word); word = ""; } };

    const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };

    for (let i = 0; i < line.length; i += 1) {

        const ch = line[i];

        if (quote) {

            if (ch === quote) quote = null;
            else if (ch === "\\" && quote === "\"" && i + 1 < line.length) { word += line[i + 1]; i += 1; }
            else word += ch;

            continue;
        }

        if (ch === "'" || ch === "\"") { quote = ch; word += ""; continue; }

        if (ch === "\\" && i + 1 < line.length) { word += line[i + 1]; i += 1; continue; }

        if (/\s/.test(ch)) { if (ch === "\n") endCommand(); else endWord(); continue; }

        if (";&|(){}`".includes(ch)) { endCommand(); continue; }

        word += ch;
    }

    endCommand();

    return commands;
}

/** First real command word of a simple command (past NAME=value, `sudo`, `env`, `nohup` …). */
function commandWord(words) {

    let i = 0;

    while (i < words.length) {

        const word = words[i];

        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { i += 1; continue; }

        if (WRAPPERS.has(word)) { i += 1; while (i < words.length && /^-/.test(words[i])) i += 1; continue; }

        // keywords of the shell itself
        if (["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "for", "in", "case", "esac", "!"].includes(word)) { i += 1; continue; }

        return { name: word.replace(/^.*\//, ""), args: words.slice(i + 1), full: word };
    }

    return null;
}

/**
 * How risky a line for the REAL shell is.
 *   safe   only looks (ls, cat, grep …)
 *   change writes something or runs a program the list does not know
 *   danger deletes, kills, formats, changes the system, or runs downloaded code — the person confirms first
 * @returns {{ level: "safe"|"change"|"danger", reasons: string[] }}
 */
export function realRisk(line) {

    // `2>&1` and `>&2` only join streams (they are not a command after an `&`); `&>file` writes like `>file`
    const text = String(line ?? "").replace(/\d*[<>]&(?:\d+|-)/g, " ").replace(/&>>?/g, ">");

    let level = "safe";

    const reasons = [];

    const raise = (to, reason) => {

        const order = { safe: 0, change: 1, danger: 2 };

        if (order[to] > order[level]) level = to;

        if (reason && !reasons.includes(reason)) reasons.push(reason);
    };

    if (/\$\(|`/.test(text)) raise("change", "Başka bir komutun çıktısını kullanıyor");

    // downloaded text piped into a shell
    if (/\b(curl|wget|fetch|nc)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da|k|a)?sh\b/.test(text)) raise("danger", "İndirilen kodu çalıştırır");

    // writes to a file (not just to the screen or /dev/null)
    const redirects = [...text.matchAll(/(?:^|[^<>&0-9])(?:\d?>>?)\s*([^\s&|;]+)/g)].map(match => match[1]);

    if (redirects.some(target => target !== "/dev/null" && !target.startsWith("&"))) raise("change", "Dosyaya yazar");

    for (const words of simpleCommands(text)) {

        const cmd = commandWord(words);

        if (!cmd) continue;

        const { name, args } = cmd;

        if (/^mkfs/.test(name)) { raise("danger", "Diski biçimlendirir"); continue; }

        if (DANGER_COMMANDS.has(name)) {

            // `am start` / `pm list …` only look or start things; the rest of these always ask
            if ((name === "pm" && /^(list|path|dump|resolve|get)/.test(args[0] ?? "")) || (name === "settings" && /^(get|list)$/.test(args[0] ?? ""))) { continue; }

            raise("danger", DANGER_COMMANDS.get(name));

            continue;
        }

        if (name === "find" && args.some(arg => ["-delete", "-exec", "-execdir", "-ok"].includes(arg))) { raise("danger", "Bulduklarını siler ya da komut çalıştırır"); continue; }

        if (name === "sed" && args.some(arg => /^-[a-zA-Z]*i/.test(arg))) { raise("change", "Dosyayı yerinde değiştirir"); continue; }

        if (name === "git" && /^(reset|clean|checkout|push|rebase|restore)$/.test(args[0] ?? "")) { raise("danger", "Çalışma kopyasını ya da depoyu değiştirir"); continue; }

        if (SAFE_COMMANDS.has(name)) continue;

        raise("change", name === "tee" ? "Dosyaya yazar" : "Telefonda bir program çalıştırır");
    }

    return { level, reasons };
}

// ----------------------------------------------------------
// the page's side of the bridge
// ----------------------------------------------------------

/**
 * @param {object} [options]
 * @param {EventTarget} [options.target] where the app's events arrive (window)
 * @param {() => any} [options.bridge] gives window.LotusNative
 */
export function createRealShell({ target = globalThis.window, bridge = () => globalThis.window?.LotusNative } = {}) {

    let info = null;

    let asking = null;

    let counter = 0;

    const runs = new Map();

    const native = () => { try { return bridge() ?? null; } catch { return null; } };

    const available = () => {

        const api = native();

        return Boolean(api) && typeof api.shellRequest === "function" && typeof api.shellRun === "function" && typeof api.shellCancel === "function"
            && (typeof api.shellSupported !== "function" || api.shellSupported() === true);
    };

    const onOutput = event => {

        const detail = event?.detail;

        const run = runs.get(detail?.id);

        if (!run) return;

        const text = stripAnsi(detail.t ?? "");

        if (text) run.onOutput?.(text, Boolean(detail.e));
    };

    const onExit = event => {

        const detail = event?.detail;

        const run = runs.get(detail?.id);

        if (!run) return;

        finish(detail.id, {
            code: Number.isInteger(detail.code) ? detail.code : 1,
            cwd: typeof detail.cwd === "string" ? detail.cwd : null,
            timedOut: Boolean(detail.timedOut),
            cancelled: Boolean(detail.cancelled),
            truncated: Boolean(detail.truncated),
            error: typeof detail.error === "string" ? detail.error : null
        });
    };

    function finish(id, result) {

        const run = runs.get(id);

        if (!run) return;

        runs.delete(id);

        clearTimeout(run.timer);

        run.signal?.removeEventListener("abort", run.abort);

        run.resolve(result);
    }

    target?.addEventListener?.("lotus-shell-output", onOutput);
    target?.addEventListener?.("lotus-shell-exit", onExit);

    /**
     * Shows the phone's own permission dialog (once per app launch). Resolves with
     * { shell, home, packageFolder } when the person agrees; rejects when they do not.
     */
    function enable({ timeoutMs = READY_TIMEOUT_MS } = {}) {

        if (info) return Promise.resolve({ shell: info.shell, home: info.home, packageFolder: info.packageFolder });

        if (!available()) return Promise.reject(new Error("gerçek kabuk bu uygulamada yok"));

        if (asking) return asking;

        asking = new Promise((resolve, reject) => {

            let timer = 0;

            const cleanup = () => { clearTimeout(timer); target.removeEventListener("lotus-shell-ready", ready); target.removeEventListener("lotus-shell-denied", denied); asking = null; };

            const ready = event => {

                const detail = event?.detail ?? {};

                if (typeof detail.token !== "string" || !detail.token) return;

                info = { token: detail.token, shell: String(detail.shell ?? "sh"), home: String(detail.home ?? "/"), packageFolder: Boolean(detail.packageFolder) };

                cleanup();

                resolve({ shell: info.shell, home: info.home, packageFolder: info.packageFolder });
            };

            const denied = () => { cleanup(); reject(new Error("izin verilmedi")); };

            target.addEventListener("lotus-shell-ready", ready);
            target.addEventListener("lotus-shell-denied", denied);

            timer = setTimeout(() => { cleanup(); reject(new Error("izin penceresi yanıtlanmadı")); }, timeoutMs);

            try { native().shellRequest(); } catch (error) { cleanup(); reject(new Error(`izin istenemedi: ${error?.message ?? error}`)); }
        });

        return asking;
    }

    /**
     * Runs one line for real. Never rejects: problems come back as { error }.
     * @returns {Promise<{ code: number, cwd: string|null, timedOut: boolean, cancelled: boolean, truncated: boolean, error: string|null }>}
     */
    function run(line, { cwd = "", timeoutMs = DEFAULT_TIMEOUT_MS, onOutput: write = null, signal = null } = {}) {

        const fail = message => ({ code: 1, cwd: null, timedOut: false, cancelled: false, truncated: false, error: message });

        if (!info) return Promise.resolve(fail(describeProblem("denied")));

        if (!available()) return Promise.resolve(fail("gerçek kabuk bu uygulamada yok"));

        if (signal?.aborted) return Promise.resolve({ ...fail(null), error: null, code: 130, cancelled: true });

        counter += 1;

        const id = `d${Date.now().toString(36)}${counter.toString(36)}`;

        const limit = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.round(timeoutMs) || DEFAULT_TIMEOUT_MS));

        return new Promise(resolve => {

            const entry = { resolve, onOutput: write, signal, timer: 0, abort: null };

            entry.abort = () => { try { native()?.shellCancel(info.token, id); } catch { /* the bridge is gone */ } };

            signal?.addEventListener("abort", entry.abort, { once: true });

            // if the app never reports back (it was killed, the event was lost) the terminal must not hang
            entry.timer = setTimeout(() => finish(id, { code: 124, cwd: null, timedOut: true, cancelled: false, truncated: false, error: "yanıt gelmedi" }), limit + FAILSAFE_MS);

            runs.set(id, entry);

            let started;

            try { started = native().shellRun(info.token, id, String(cwd ?? ""), String(line), limit); } catch (error) { started = `hata: ${error?.message ?? error}`; }

            if (started !== "ok") finish(id, fail(describeProblem(started)));
        });
    }

    function dispose() {

        target?.removeEventListener?.("lotus-shell-output", onOutput);
        target?.removeEventListener?.("lotus-shell-exit", onExit);

        for (const id of [...runs.keys()]) {

            // the terminal was closed with a command still running: stop it on the phone too
            try { if (info) native()?.shellCancel(info.token, id); } catch { /* the bridge is gone */ }

            finish(id, { code: 130, cwd: null, timedOut: false, cancelled: true, truncated: false, error: null });
        }
    }

    return {

        available,

        enable,

        run,

        dispose,

        get ready() { return Boolean(info); },

        get info() { return info ? { shell: info.shell, home: info.home, packageFolder: info.packageFolder } : null; }
    };
}

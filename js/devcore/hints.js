/**
 * ==========================================================
 * Lotus AI - DevCore: etiketler, öneriler, tamamlama, risk (çevrimdışı)
 * ==========================================================
 * Everything here works without a key and without the internet — the AI layer only adds to it:
 *
 *   labelFor(line)       "ls -la" → "listele" + ["gizliler dahil", "ayrıntılı"]   (Command Labels)
 *   suggest(input, ctx)  chips while typing: commands, switches, paths, alternatives  (Command Suggestions)
 *   complete(input, ctx) what Tab does
 *   riskOf(line, ctx)    "safe" | "change" | "danger" — decides what may run without asking
 *   didYouMean(name)     "lss" → ls
 *   offlineHint(…)       a plain-language tip after a failed command
 *   isNaturalLanguage()  is this a sentence instead of a command?
 *
 * Pure functions: the file system and the history come in as arguments.
 * ==========================================================
 */

import { describe, tokenize } from "./shell.js";
import { HOME, normalizePath, baseName } from "./vfs.js";
import { INFO, COMMAND_INFO, SYNONYMS, UNSUPPORTED } from "./commandInfo.js";
import { plain, distance } from "./textTools.js";
import { searchCommands } from "./commands.js";

// ----------------------------------------------------------
// Typing: where is the cursor in the line?
// ----------------------------------------------------------

/**
 * Splits what is typed into the finished part, and the command being typed now (after the last
 * unquoted | ; & ). `words` are the words so far; `current` is the one under the cursor ("" after a space).
 */
export function inspectInput(input) {

    let quote = null;

    let cut = 0;

    for (let i = 0; i < input.length; i += 1) {

        const char = input[i];

        if (char === "\\" && quote !== "'") { i += 1; continue; }

        if (quote) { if (char === quote) quote = null; continue; }

        if (char === "'" || char === "\"") { quote = char; continue; }

        if (char === "|" || char === ";" || char === "&" || char === "(" || char === "`") cut = i + 1;
    }

    const rest = input.slice(cut);

    const lead = rest.match(/^\s*/)[0].length;

    const segment = rest.slice(lead);

    const before = input.slice(0, cut + lead);

    const words = [];

    let buffer = "";

    let inQuote = null;

    let started = false;

    for (let i = 0; i < segment.length; i += 1) {

        const char = segment[i];

        if (char === "\\" && inQuote !== "'" && i + 1 < segment.length) { buffer += segment[i] + segment[i + 1]; i += 1; started = true; continue; }

        if (inQuote) { buffer += char; if (char === inQuote) inQuote = null; continue; }

        if (char === "'" || char === "\"") { inQuote = char; buffer += char; started = true; continue; }

        if (/\s/.test(char)) { if (started) { words.push(buffer); buffer = ""; started = false; } continue; }

        buffer += char;
        started = true;
    }

    const endsWithSpace = !started && segment.length > 0 && /\s$/.test(segment);

    const current = started ? buffer : "";

    if (started) { /* the word under the cursor is not finished */ }

    return { before, words, current, endsWithSpace, segment, quoted: Boolean(inQuote), cut };
}

const unquote = word => word.replace(/\\(.)/g, "$1").replace(/^(["'])(.*?)\1?$/s, "$2");

const needsEscape = /[\s()&;|<>$"'\\*?[\]{}`!#]/g;

const escapeWord = text => text.replace(needsEscape, match => `\\${match}`);

// ----------------------------------------------------------
// Risk
// ----------------------------------------------------------

/** Commands that only look: running them cannot change anything. */
const READ_ONLY = new Set([
    "pwd", "cd", "ls", "tree", "find", "cat", "head", "tail", "wc", "grep", "sort", "uniq", "cut", "diff", "stat", "du", "df",
    "basename", "dirname", "echo", "printf", "env", "which", "history", "date", "whoami", "hostname", "uname", "help", "apropos",
    "seq", "true", "false", "sleep", "clear", "analiz", "kontrol", "devcore", "alias", "unalias", "export", "unset"
]);

const DELETING = new Set(["rm", "rmdir"]);

/** The command lines inside $( … ) and `…` of a line (not inside single quotes — those are plain text). */
function substitutionsOf(line) {

    try {

        const found = [];

        for (const token of tokenize(line)) if (token.type === "word") for (const part of token.parts) if (part.k === "sub" && part.q !== 1) found.push(part.cmd);

        return found;

    } catch { return []; }
}

/**
 * How much a command line can do. `safe` runs by itself when the person allows it; `change`
 * (writes files, runs code, opens things) and `danger` (deletes, resets) always ask first.
 * @returns {{ level: "safe"|"change"|"danger", reasons: string[] }}
 */
export function riskOf(line, { fs = null, cwd = HOME, aliases = {}, known = null, depth = 0 } = {}) {

    const info = describe(line);

    if (info.error) return { level: "change", reasons: ["Komut anlaşılamadı"] };

    let level = "safe";

    const reasons = [];

    // what runs inside $( … ) counts as part of the line
    if (depth < 3) {

        for (const inner of substitutionsOf(line)) {

            const nested = riskOf(inner, { fs, cwd, aliases, known, depth: depth + 1 });

            if (nested.level === "danger") level = "danger";
            else if (nested.level === "change" && level === "safe") level = "change";

            for (const reason of nested.reasons) if (!reasons.includes(reason)) reasons.push(reason);
        }
    }

    const raise = (to, reason) => {

        const order = { safe: 0, change: 1, danger: 2 };

        if (order[to] > order[level]) level = to;

        if (reason && !reasons.includes(reason)) reasons.push(reason);
    };

    for (const cmd of info.commands) {

        let name = cmd.name;

        if (!name) continue;

        let args = cmd.args;

        if (Object.hasOwn(aliases, name)) {

            const [first, ...more] = aliases[name].split(/\s+/);

            name = first;
            args = [...more, ...args];
        }

        name = SYNONYMS[name] ?? name;

        if (/\$\(|`/.test([name, ...args].join(" "))) raise("change", "Başka bir komutun çıktısını kullanıyor");

        if (DELETING.has(name)) {

            raise("danger", name === "rmdir" ? "Dizin siler" : "Dosya ya da dizin siler");

            continue;
        }

        if (name === "devcore" && /sifirla|sıfırla/.test(args.join(" "))) { raise("danger", "Tüm diski sıfırlar"); continue; }

        if (name === "sed" && args.some(arg => /^-\w*i/.test(arg))) { raise("change", "Dosyayı yerinde değiştirir"); continue; }

        if (name === "devcore" || READ_ONLY.has(name)) {

            if (name === "export" || name === "unset" || name === "alias" || name === "unalias") raise("change", "Kabuk ayarını değiştirir");

            continue;
        }

        if (["mv", "cp", "mkdir", "touch", "tee", "upload", "yukle", "yükle"].includes(name)) { raise("change", name === "mv" ? "Dosya taşır / adını değiştirir" : "Dosya ya da dizin oluşturur / değiştirir"); continue; }

        if (["node", "open", "edit", "download", "curl", "oku", "ai", "acikla", "duzelt", "yaz", "oner", "undo"].includes(name)) {

            raise("change", { node: "Kod çalıştırır", open: "Önizleme açar", edit: "Düzenleyici açar", download: "Dosya indirir", curl: "İnternete bağlanır", oku: "İnternete bağlanır", undo: "Son değişikliği geri alır" }[name] ?? "Yapay zekâya sorar");

            continue;
        }

        if (known && !known.has(name)) { raise("change", "Bilinmeyen komut"); continue; }

        raise("change", "Etkisi bilinmiyor");
    }

    for (const cmd of info.commands) {

        for (const redir of cmd.redirs) {

            if (redir.op !== ">" && redir.op !== ">>" && redir.op !== "2>" && redir.op !== "2>>") continue;

            const target = redir.target;

            if (!target) continue;

            const exists = fs?.exists(normalizePath(target.replace(/^~/, HOME), cwd));

            if (redir.op.endsWith(">>") || !exists) raise("change", "Dosyaya yazar");
            else raise("change", `Var olan ${baseName(target)} dosyasının üzerine yazar`);
        }
    }

    if (!info.commands.length) level = "safe";

    return { level, reasons };
}

// ----------------------------------------------------------
// Labels
// ----------------------------------------------------------

const REDIRECT_LABELS = { ">": "dosyaya yaz", ">>": "dosyaya ekle", "<": "dosyadan oku", "2>": "hataları yaz", "2>>": "hataları ekle", "2>&1": "hataları birleştir" };

const OPERATOR_LABELS = { "|": "çıktıyı aktar", "&&": "başarılıysa devam", "||": "başarısızsa devam", ";": "sonra" };

/** find's switches are words, not letters */
const FIND_WORDS = { "-name": "ada göre", "-iname": "adı (büyük/küçük fark etmez)", "-type": "türe göre", "-maxdepth": "derinlik sınırı" };

const CODE_PATTERNS = [
    [/^\s*(const|let|var|function|class|async|await|import|export|return|if|for|while|try)\b/, "JavaScript kodu"],
    [/^\s*(console|document|window|Math|JSON|Array|Object|Date)\./, "JavaScript kodu"],
    [/^\s*[A-Za-z_$][\w$]*\s*=\s*[^=].*;?\s*$/, "JavaScript kodu"],
    [/^\s*[A-Za-z_$][\w$.]*\([^)]*\)\s*;?\s*$/, "JavaScript kodu"],
    [/^\s*<[a-zA-Z!][^>]*>/, "HTML kodu"],
    [/^\s*[.#]?[a-zA-Z][\w-]*\s*\{[^}]*\}?\s*$/, "CSS kodu"]
];

/** Is this typed line code (not a command)? → what kind, or null. Only for lines that do not start with a known command. */
export function looksLikeCode(line, names) {

    const first = line.trim().split(/\s+/)[0] ?? "";

    if (!first || names?.has(first) || names?.has(first.replace(/\(.*/, ""))) return null;

    for (const [pattern, label] of CODE_PATTERNS) if (pattern.test(line)) return label;

    return null;
}

/**
 * The 1–2 word explanation of what a typed line does, command by command.
 * @returns {{ parts: object[], chip: string, detail: string, risk: object, unknown: string|null, error: string|null }}
 */
export function labelFor(line, { aliases = {}, names = null, fs = null, cwd = HOME } = {}) {

    const text = String(line ?? "").trim();

    if (!text) return { parts: [], chip: "", detail: "", risk: { level: "safe", reasons: [] }, unknown: null, error: null };

    const info = describe(text);

    if (info.error) {

        const code = looksLikeCode(text, names);

        if (code) return { parts: [{ name: "", label: code, detail: "Bu bir komut değil, kod gibi görünüyor. node -e '…' ile çalıştırabilirsin.", flags: [], code: true }], chip: code, detail: "Bu bir komut değil, kod gibi görünüyor.", risk: { level: "change", reasons: ["Kod çalıştırır"] }, unknown: null, error: null };

        // A half-typed quote or pipe is normal while typing: say so gently.
        return { parts: [], chip: "yazmaya devam et…", detail: info.error, risk: { level: "safe", reasons: [] }, unknown: null, error: info.error };
    }

    const parts = [];

    let unknown = null;

    for (const cmd of info.commands) {

        if (!cmd.name) {

            if (cmd.assigns.length) parts.push({ name: "", label: "değişken ata", detail: "Bir değişkene değer verir", flags: [] });

            continue;
        }

        let name = cmd.name;

        let aliasOf = null;

        let args = cmd.args;

        if (Object.hasOwn(aliases, name)) {

            aliasOf = name;

            const [first, ...more] = aliases[name].split(/\s+/);

            name = first;
            args = [...more, ...args];
        }

        const canonical = SYNONYMS[name] ?? name;

        const item = INFO.get(canonical);

        if (!item) {

            const hint = UNSUPPORTED[name];

            if (hint) { parts.push({ name, label: "bu terminalde yok", detail: hint, flags: [], unsupported: true }); continue; }

            const code = looksLikeCode(text, names);

            if (code) { parts.push({ name, label: code, detail: "Bu bir komut değil, kod gibi görünüyor. node -e '…' ile çalıştırabilirsin.", flags: [], code: true }); continue; }

            if (!unknown) unknown = name;

            parts.push({ name, label: "bilinmeyen komut", detail: `'${name}' diye bir komut yok.`, flags: [], unknown: true });

            continue;
        }

        const letters = new Set();

        const words = [];

        for (const arg of args) {

            if (canonical === "find" && FIND_WORDS[arg]) { words.push(FIND_WORDS[arg]); continue; }

            if (/^-[A-Za-z]+$/.test(arg)) for (const letter of arg.slice(1)) letters.add(letter);
        }

        const flags = [...new Set([...[...letters].map(letter => item.flags[letter]).filter(Boolean), ...words])];

        parts.push({
            name: canonical,
            label: item.label,
            detail: aliasOf ? `${aliasOf} = ${aliases[aliasOf]} (kısayol). ${item.summary}` : item.summary,
            flags,
            group: item.group
        });
    }

    for (const cmd of info.commands) for (const redir of cmd.redirs) if (REDIRECT_LABELS[redir.op]) parts.push({ name: redir.op, label: REDIRECT_LABELS[redir.op], detail: "", flags: [], redirect: true });

    const labels = parts.map(part => part.label);

    const chip = labels.length > 3 ? `${labels.slice(0, 3).join(" → ")} …` : labels.join(" → ");

    const main = parts.find(part => part.detail && !part.redirect);

    const flagText = parts.flatMap(part => part.flags);

    return {
        parts,
        chip,
        detail: [main?.detail, flagText.length ? `Seçenekler: ${flagText.join(", ")}` : "", info.operators.length ? info.operators.map(op => `${op}: ${OPERATOR_LABELS[op] ?? ""}`).join(" · ") : ""].filter(Boolean).join("\n"),
        risk: riskOf(text, { fs, cwd, aliases, known: names }),
        unknown,
        error: null
    };
}

// ----------------------------------------------------------
// Typos and sentences
// ----------------------------------------------------------

const transposed = (a, b) => a.length === b.length && a.length > 1 && [...a].sort().join("") === [...b].sort().join("") && distance(a, b, 2) <= 2;

/** An unknown command name → the commands it may have meant, best first. */
export function didYouMean(name, { names = null, history = [], limit = 3 } = {}) {

    const typed = plain(name);

    if (!typed) return [];

    const pool = [...new Set([...(names ?? COMMAND_INFO.map(item => item.name)), ...Object.keys(SYNONYMS)])];

    const used = new Map();

    for (const line of history) { const first = String(line).trim().split(/\s+/)[0]; if (first) used.set(first, (used.get(first) ?? 0) + 1); }

    const scored = [];

    for (const candidate of pool) {

        if (candidate === "?" || UNSUPPORTED[candidate]) continue;

        const other = plain(candidate);

        const gap = distance(typed, other, 3);

        const allowed = typed.length <= 3 ? 1 : typed.length <= 5 ? 2 : 3;

        let score = null;

        if (other.startsWith(typed) && typed.length >= 2) score = 1;
        else if (transposed(typed, other)) score = 0.8;
        else if (gap <= allowed) score = 2 + gap;

        if (score !== null) scored.push({ name: candidate, score: score - Math.min(used.get(candidate) ?? 0, 5) * 0.1 });
    }

    scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));

    const seen = new Set();

    const out = [];

    for (const entry of scored) {

        const target = SYNONYMS[entry.name] ?? entry.name;

        if (seen.has(target)) continue;

        seen.add(target);

        out.push(entry.name);

        if (out.length >= limit) break;
    }

    return out;
}

/** A sentence for the AI ("dosyaları say") rather than a command? */
export function isNaturalLanguage(line, names) {

    const text = String(line ?? "").trim();

    if (!text) return false;

    if (text.startsWith("?")) return true;

    const first = text.split(/\s+/)[0];

    if (names?.has(first) || /^[.~/]/.test(first) || /^[A-Za-z_]\w*=/.test(first) || first.startsWith("$")) return false;

    if (looksLikeCode(text, names)) return false;

    const words = text.split(/\s+/).filter(Boolean);

    if (words.length >= 3) return true;

    if (words.length === 2 && (/[?]$/.test(text) || /[çğıöşüÇĞİÖŞÜ]/.test(text))) return true;

    return false;
}

// ----------------------------------------------------------
// Suggestions and completion
// ----------------------------------------------------------

const DIR_ONLY = new Set(["cd", "rmdir", "tree"]);

const NO_PATHS = new Set(["echo", "printf", "seq", "sleep", "alias", "unalias", "export", "unset", "env", "history", "date", "whoami", "hostname", "uname", "clear", "exit", "true", "false", "ai", "yaz", "oner", "curl", "oku"]);

const COMMAND_NAME_ARGS = new Set(["help", "apropos", "which", "man", "yardim"]);

const DEVCORE_SUB = { "": ["durum", "mod", "sifirla"], mod: ["ai", "standart", "otomatik"] };

/** Entries of a directory for completion, honouring what was typed: "ornek/mer" → ornek/merhaba.js */
function pathCandidates(word, { fs, cwd, dirsOnly = false }) {

    if (!fs) return [];

    const raw = unquote(word);

    const slash = raw.lastIndexOf("/");

    const dirPart = slash === -1 ? "" : raw.slice(0, slash + 1);

    const prefix = slash === -1 ? raw : raw.slice(slash + 1);

    let location;

    try { location = normalizePath(dirPart ? dirPart.replace(/^~(?=\/|$)/, HOME) : ".", cwd); } catch { return []; }

    if (raw === "~") return [{ word: "~/", dir: true }];

    if (!fs.isDir(location)) return [];

    const lower = plain(prefix);

    const matches = fs.list(location).filter(entry => {

        if (dirsOnly && entry.type !== "dir") return false;

        if (entry.name.startsWith(".") && !prefix.startsWith(".")) return false;

        return entry.name.startsWith(prefix) || (lower && plain(entry.name).startsWith(lower));
    });

    matches.sort((a, b) => Number(b.name.startsWith(prefix)) - Number(a.name.startsWith(prefix)) || (a.type === b.type ? a.name.localeCompare(b.name, "tr") : a.type === "dir" ? -1 : 1));

    return matches.map(entry => ({ word: `${dirPart}${entry.name}${entry.type === "dir" ? "/" : ""}`, dir: entry.type === "dir", name: entry.name, size: entry.size }));
}

/** Names of commands to offer (the registry's, minus the stubs that only explain). */
function commandPool(names) {

    return [...(names ?? COMMAND_INFO.map(item => item.name))].filter(name => INFO.has(name) || SYNONYMS[name]);
}

function rankCommands(prefix, { names, history = [], aliases = {}, limit = 8 }) {

    const typed = plain(prefix);

    const used = new Map();

    for (const line of history) { const first = String(line).trim().split(/\s+/)[0]; if (first) used.set(first, (used.get(first) ?? 0) + 1); }

    const pool = [...new Set([...commandPool(names), ...Object.keys(aliases)])].filter(name => name !== "?");

    const rows = [];

    for (const name of pool) {

        const other = plain(name);

        const canonical = SYNONYMS[name] ?? name;

        const item = INFO.get(canonical);

        let rank = null;

        if (!typed) rank = 5;
        else if (other === typed) rank = 0;
        else if (other.startsWith(typed)) rank = 1;
        else if (item && typed.length >= 2 && plain(item.label).split(/\s+/).some(word => word.startsWith(typed))) rank = 2;

        if (rank === null) continue;

        rows.push({ name, rank, label: aliases[name] ? `kısayol: ${aliases[name]}` : item?.label ?? "", uses: used.get(name) ?? 0, synonym: Boolean(SYNONYMS[name]) });
    }

    rows.sort((a, b) => a.rank - b.rank || b.uses - a.uses || Number(a.synonym) - Number(b.synonym) || a.name.localeCompare(b.name));

    return rows.slice(0, limit);
}

/**
 * Chips for what is being typed. Each `insert` is the WHOLE new line, so tapping one just fills the box.
 * @returns {{ kind: "command"|"flag"|"path"|"alternative"|"example"|"search"|"history", text: string, label: string, insert: string }[]}
 */
export function suggest(input, { names = null, history = [], aliases = {}, fs = null, cwd = HOME, limit = 8 } = {}) {

    const text = String(input ?? "");

    if (!text.trim()) return [];

    const state = inspectInput(text);

    const { before, words, current, endsWithSpace } = state;

    const out = [];

    const add = item => { if (out.length < limit && !out.some(other => other.insert === item.insert)) out.push(item); };

    // ---- the command word ----
    if (!words.length && !endsWithSpace) {

        const typed = current;

        const rows = rankCommands(typed, { names, history, aliases, limit });

        for (const row of rows) add({ kind: "command", text: row.name, label: row.label, insert: `${before}${row.name} ` });

        // typed a whole command name: show what else could do the job
        const exact = rows[0]?.rank === 0 ? INFO.get(SYNONYMS[rows[0].name] ?? rows[0].name) : null;

        if (exact) for (const other of exact.related.slice(0, 3)) add({ kind: "alternative", text: other, label: `alternatif: ${INFO.get(other)?.label ?? ""}`, insert: `${before}${other} ` });

        if (!out.length || (out.length < 3 && typed.length >= 3)) {

            for (const name of didYouMean(typed, { names, history, limit: 3 })) add({ kind: "command", text: name, label: `${INFO.get(SYNONYMS[name] ?? name)?.label ?? ""} · benzer`.replace(/^ · /, ""), insert: `${before}${name} ` });

            if (typed.length >= 3) for (const item of searchCommands(typed, 3)) add({ kind: "search", text: item.name, label: item.label, insert: `${before}${item.name} ` });
        }

        return out;
    }

    const name = SYNONYMS[words[0]] ?? words[0];

    const item = INFO.get(name);

    const argIndex = words.length;

    const typingArg = words.length >= 1 && (endsWithSpace || current !== "");

    const head = `${before}${words.join(" ")}${words.length ? " " : ""}`;

    const argsSoFar = words.slice(1);

    // ---- a switch ----
    if (item && typingArg && current.startsWith("-") && !current.startsWith("--")) {

        const used = new Set(current.slice(1));

        for (const [letter, label] of Object.entries(item.flags)) {

            if (used.has(letter)) continue;

            add({ kind: "flag", text: `-${letter}`, label, insert: `${head}${current}${letter} ` });
        }

        if (out.length) return out;
    }

    // ---- subcommands and command names as arguments ----
    if (name === "devcore" && typingArg) {

        const previous = argsSoFar.at(-(endsWithSpace ? 1 : 2)) ?? "";

        for (const sub of DEVCORE_SUB[argIndex === 1 ? "" : previous] ?? []) if (plain(sub).startsWith(plain(current))) add({ kind: "command", text: sub, label: "", insert: `${head}${sub} ` });

        if (out.length) return out;
    }

    if (COMMAND_NAME_ARGS.has(name) && typingArg) {

        for (const row of rankCommands(current, { names, history, limit })) add({ kind: "command", text: row.name, label: row.label, insert: `${head}${row.name} ` });

        if (out.length) return out;
    }

    // ---- paths ----
    if (item && typingArg && fs && !NO_PATHS.has(name) && !current.startsWith("-")) {

        const dirs = DIR_ONLY.has(name);

        for (const candidate of pathCandidates(current, { fs, cwd, dirsOnly: dirs }).slice(0, endsWithSpace && !current ? 5 : limit)) {

            add({ kind: "path", text: candidate.word, label: candidate.dir ? "dizin" : `${candidate.size ?? 0} bayt`, insert: `${head}${escapeWord(candidate.word).replace(/\\\//g, "/")}${candidate.dir ? "" : " "}` });
        }

        if (out.length && !(endsWithSpace && !current && words.length === 1)) return out;
    }

    // ---- the command is complete and the person is looking around: examples and alternatives ----
    if (item && words.length === 1 && endsWithSpace && !current) {

        for (const example of item.examples.slice(0, 3)) add({ kind: "example", text: example, label: "örnek", insert: `${before}${example}` });

        for (const other of item.related.slice(0, 3)) add({ kind: "alternative", text: other, label: `alternatif: ${INFO.get(other)?.label ?? ""}`, insert: `${before}${other} ` });
    }

    return out;
}

/**
 * Alternatives to the command at the start of a finished line, for the chip row under the label:
 * "cat a.txt" → head a.txt / grep … / edit a.txt.  Keeps the arguments when they fit.
 */
export function alternativesFor(line, { names = null, limit = 3 } = {}) {

    const info = describe(line);

    const cmd = info.commands[0];

    if (!cmd || info.error) return [];

    const item = INFO.get(SYNONYMS[cmd.name] ?? cmd.name);

    if (!item) return [];

    const rest = line.trim().slice(cmd.name.length);

    return item.related
        .filter(name => !names || names.has(name))
        .slice(0, limit)
        .map(name => ({ name, label: INFO.get(name)?.label ?? "", insert: `${name}${rest}` }));
}

/**
 * What the Tab key does: completes the command or the path under the cursor.
 * @returns {{ line: string, options: string[] }}  `line` is the new text (unchanged when nothing matches)
 */
export function complete(input, { names = null, history = [], aliases = {}, fs = null, cwd = HOME } = {}) {

    const text = String(input ?? "");

    const state = inspectInput(text);

    const { before, words, current, endsWithSpace } = state;

    if (!text.trim() || (endsWithSpace && !words.length)) return { line: text, options: [] };

    const finish = (candidates, { base, trailing }) => {

        if (!candidates.length) return { line: text, options: [] };

        const common = candidates.reduce((prefix, candidate) => {

            let i = 0;

            while (i < prefix.length && i < candidate.length && prefix[i] === candidate[i]) i += 1;

            return prefix.slice(0, i);
        });

        if (candidates.length === 1) return { line: `${base}${candidates[0]}${trailing(candidates[0])}`, options: candidates };

        return { line: `${base}${common.length > 0 ? common : ""}`, options: candidates };
    };

    // the command word
    if (!words.length) {

        const typed = current;

        const pool = [...new Set([...commandPool(names), ...Object.keys(aliases)])].filter(name => name !== "?" && name.startsWith(typed)).sort();

        const result = finish(pool, { base: before, trailing: () => " " });

        if (!pool.length) {

            const guess = didYouMean(typed, { names, history, limit: 1 })[0];

            if (guess) return { line: `${before}${guess} `, options: [guess], corrected: true };
        }

        return result;
    }

    const name = SYNONYMS[words[0]] ?? words[0];

    const head = `${before}${words.join(" ")} `;

    if (COMMAND_NAME_ARGS.has(name)) {

        const pool = commandPool(names).filter(candidate => candidate.startsWith(current)).sort();

        return finish(pool, { base: head, trailing: () => " " });
    }

    if (name === "devcore") {

        const previous = words.at(-1);

        const pool = (DEVCORE_SUB[words.length === 1 ? "" : previous] ?? []).filter(sub => sub.startsWith(current));

        return finish(pool, { base: head, trailing: () => " " });
    }

    if (NO_PATHS.has(name) || !fs) return { line: text, options: [] };

    const candidates = pathCandidates(current, { fs, cwd, dirsOnly: DIR_ONLY.has(name) }).map(candidate => candidate.word);

    if (!candidates.length) return { line: text, options: [] };

    const escaped = candidates.map(word => escapeWord(word).replace(/\\\//g, "/"));

    const result = finish(escaped, { base: head, trailing: word => (word.endsWith("/") ? "" : " ") });

    return { ...result, options: candidates };
}

// ----------------------------------------------------------
// A tip after something failed (no AI needed)
// ----------------------------------------------------------

/**
 * @param {string} line      the command line that was run
 * @param {{ code: number, notFound?: string, syntax?: string }} result
 * @param {string} errText   what it printed to the error stream
 * @returns {string|null}
 */
export function offlineHint(line, result, errText = "", { names = null, history = [], fs = null, cwd = HOME } = {}) {

    if (!result || result.code === 0 || result.aborted) return null;

    if (result.notFound) {

        const name = result.notFound;

        if (UNSUPPORTED[name]) return UNSUPPORTED[name];

        const guesses = didYouMean(name, { names, history, limit: 3 });

        if (guesses.length) return `'${name}' bulunamadı. Şunu mu demek istedin: ${guesses.join(", ")}?`;

        return `'${name}' diye bir komut yok. help yazarak komutların listesini görebilirsin.`;
    }

    if (result.syntax) {

        if (/tırnak|quote/i.test(result.syntax)) return "Açtığın tırnağı kapatmayı unutmuş olabilirsin (' ya da \").";

        return `Komutun yazımında bir sorun var: ${result.syntax}`;
    }

    if (/Böyle bir dosya ya da dizin yok|ENOENT|yok/i.test(errText)) {

        const target = errText.match(/'([^']+)'|: ([^:\n]+): /)?.slice(1).find(Boolean);

        const hint = "Dosya ya da dizin adı yanlış olabilir (büyük/küçük harfe dikkat). ls ile bulunduğun yerdekilere bakabilirsin.";

        if (target && fs) {

            const near = fs.exists(normalizePath(".", cwd)) ? fs.list(normalizePath(".", cwd)).map(entry => entry.name).filter(name => distance(plain(name), plain(baseName(target)), 2) <= 2).slice(0, 2) : [];

            if (near.length) return `${hint} Belki şunu demek istedin: ${near.join(", ")}.`;
        }

        return hint;
    }

    if (/dizin \(.*-r|bir dizin/i.test(errText)) return "Bu bir dizin. Dizinler için -r (alt dizinler dahil) seçeneğini ekle; örn. rm -r, cp -r, grep -r.";

    if (/zaten var|EEXIST/i.test(errText)) return "Bu adda bir dosya ya da dizin zaten var. Başka bir ad seç ya da mkdir -p kullan.";

    if (/dosya adı gerekli/i.test(errText)) return "Komut bir dosya adı bekliyor. Örn.: cat README.txt (ya da başka bir çıktıyı | ile bağla).";

    if (/kullanım:/i.test(errText)) return "Komutu eksik yazmış olabilirsin. help komut-adı ile örnekleri görebilirsin.";

    if (/geçersiz seçenek/i.test(errText)) return "Bu seçenek yok. help komut-adı ile hangi seçeneklerin olduğuna bakabilirsin.";

    if (/dolu|ENOSPC|yer kalmadı/i.test(errText)) return "Sanal disk dolu. df ile kullanımı görüp gereksiz dosyaları rm ile silebilirsin.";

    void line;

    return null;
}

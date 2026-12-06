/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: kurallar (saf mantık)
 * ==========================================================
 * No DOM here: tests/sandbox.test.mjs covers it all.
 *
 * What the workshop does with the files of a project:
 *   • normalizes them (safe unique names, size limits)
 *   • joins them into ONE page that runs in an isolated iframe: the stylesheet a page links,
 *     the script it loads, an SVG it shows are taken from the project; css / js files the page
 *     does not mention are added; with no page at all one is made around the script
 *   • puts the bridge (console + errors) and the loop guard into that page
 *   • remembers where every file landed in the page, so an error at "line 57 of the page" is
 *     shown as "script.js, line 12"
 *   • keeps the console as a list (repeats counted, length limited)
 * ==========================================================
 */

import { extensionOf, sanitizeFileName, uniqueNames } from "../fileDelivery.js";
import { guardLoops } from "./loopGuard.js";
import { bridgeSource } from "./bridge.js";
import { kindOf, isRunnableLang, friendlyName } from "./kinds.js";

export const LIMITS = { files: 12, fileChars: 200_000, totalChars: 600_000, consoleEntries: 400, entryChars: 2000 };

export { kindOf, isRunnableLang };

const HTML_START = /<!doctype html|<html[\s>]|<body[\s>]|<head[\s>]/i;

/**
 * Takes {name, code, lang?} pieces (name may be empty) and returns the project:
 * safe, unique, limited names; the file kinds sorted (the page first).
 * @returns {{ files: { name: string, code: string }[], dropped: number }}
 */
export function normalizeProject(pieces) {

    const list = (Array.isArray(pieces) ? pieces : []).filter(piece => piece && typeof piece.code === "string");

    let dropped = 0;

    const named = [];

    let total = 0;

    for (const piece of list) {

        if (named.length >= LIMITS.files) { dropped += 1; continue; }

        let name = sanitizeFileName(piece.name);

        if (!name || !extensionOf(name)) name = sanitizeFileName(friendlyName(piece.lang || (HTML_START.test(piece.code) ? "html" : ""), piece.code)) || "dosya.txt";

        const code = piece.code.length > LIMITS.fileChars ? piece.code.slice(0, LIMITS.fileChars) : piece.code;

        if (total + code.length > LIMITS.totalChars) { dropped += 1; continue; }

        total += code.length;

        named.push({ name, code });
    }

    const names = uniqueNames(named.map(file => file.name));

    return { files: named.map((file, index) => ({ name: names[index], code: file.code })), dropped };
}

/** The file that is the page: index.html, otherwise the first html file; null when there is none. */
export function entryOf(files) {

    const pages = files.filter(file => kindOf(file.name) === "html");

    return (pages.find(file => /^index\.html?$/i.test(file.name)) ?? pages[0])?.name ?? null;
}

// ----------------------------------------------------------
// One page out of the files
// ----------------------------------------------------------

const baseName = path => String(path ?? "").split(/[?#]/)[0].split(/[\\/]/).pop().toLowerCase();

function attribute(tag, name) {

    const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));

    return match ? (match[2] ?? match[3] ?? match[4] ?? "") : null;
}

const isExternal = value => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(String(value ?? "").trim());

const escapeScript = code => String(code).replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");

const escapeStyle = code => String(code).replace(/<\/(style)/gi, "<\\/$1");

const SKELETON_HEAD = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">';

/** Is this <script> an ordinary script (not JSON data, a template, …)? */
const isJavaScriptType = type => type === null || /^(?:|module|text\/javascript|application\/javascript|text\/babel)$/i.test(type.trim());

/**
 * @param {{ name: string, code: string }[]} files
 * @param {{ token: string, guard?: boolean, guardMs?: number, bridge?: boolean }} options  bridge: false makes the plain page (for "Tek sayfa olarak indir")
 * @returns {{
 *   html: string, entry: string|null, notes: string[],
 *   segments: { file: string, start: number, lines: number }[]
 * }}
 */
export function buildPage(files, { token, guard = true, guardMs = 3000, bridge: withBridge = true } = {}) {

    const byBase = new Map();

    for (const file of files) byBase.set(baseName(file.name), file);

    const find = reference => (reference && !isExternal(reference) ? byBase.get(baseName(reference)) ?? null : null);

    const entryName = entryOf(files);

    const notes = [];

    const used = new Set();

    // chunks of other files are put in last, as placeholders, so that their line numbers can be noted
    const chunks = [];

    const place = (file, kind, content) => {

        chunks.push({ file: file.name, kind, content });

        return `\u0000LOTUS${chunks.length - 1}\u0000`;
    };

    const guarded = code => guard ? guardLoops(code).code : code;

    let doc;

    if (entryName) {

        const entry = files.find(file => file.name === entryName);

        doc = entry.code;

        used.add(entryName);

        // <link rel="stylesheet" href="style.css">  →  <style>…</style>
        doc = doc.replace(/<link\b[^>]*>/gi, tag => {

            if (!/\brel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag)) return tag;

            const file = find(attribute(tag, "href"));

            if (!file || kindOf(file.name) !== "css") return tag;

            used.add(file.name);

            return `<style data-file="${file.name}">${place(file, "css", escapeStyle(file.code))}</style>`;
        });

        // <script src="app.js"></script>  →  <script>…</script>
        doc = doc.replace(/<script\b([^>]*)>\s*<\/script>/gi, (whole, attrs) => {

            const source = attribute(` ${attrs}`, "src");

            const file = find(source);

            if (!file || kindOf(file.name) !== "js") return whole;

            used.add(file.name);

            const type = attribute(` ${attrs}`, "type");

            return `<script${type ? ` type="${type}"` : ""} data-file="${file.name}">${place(file, "js", escapeScript(guarded(file.code)))}</script>`;
        });

        // scripts written inside the page get the loop guard too (same lines: nothing is added or removed)
        if (guard) {

            doc = doc.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (whole, attrs, code) => {

                if (/\ssrc\s*=/i.test(attrs) || !isJavaScriptType(attribute(` ${attrs}`, "type")) || !code.trim()) return whole;

                return `<script${attrs}>${guardLoops(code).code}</script>`;
            });
        }

        // <img src="logo.svg">  →  data: address (text files only)
        doc = doc.replace(/<img\b[^>]*>/gi, tag => {

            const source = attribute(tag, "src");

            const file = find(source);

            if (!file || kindOf(file.name) !== "svg") return tag;

            used.add(file.name);

            return tag.replace(/(\ssrc\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/i, `$1"data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.code)}"`);
        });

        // A page that never mentions the css / js files of the project (the model gave them as separate blocks): join them.
        const loose = files.filter(file => !used.has(file.name) && (kindOf(file.name) === "css" || kindOf(file.name) === "js"));

        if (loose.length) {

            const styles = loose.filter(file => kindOf(file.name) === "css").map(file => (used.add(file.name), `<style data-file="${file.name}">${place(file, "css", escapeStyle(file.code))}</style>`)).join("");

            const scripts = loose.filter(file => kindOf(file.name) === "js").map(file => (used.add(file.name), `<script data-file="${file.name}">${place(file, "js", escapeScript(guarded(file.code)))}</script>`)).join("");

            if (styles) doc = /<\/head>/i.test(doc) ? doc.replace(/<\/head>/i, `${styles}</head>`) : `${styles}${doc}`;

            if (scripts) doc = /<\/body>/i.test(doc) ? doc.replace(/<\/body>/i, `${scripts}</body>`) : `${doc}${scripts}`;

            notes.push(`${loose.map(file => file.name).join(", ")} sayfada bağlı değildi; birlikte çalıştırıldı.`);
        }

    } else {

        const css = files.filter(file => kindOf(file.name) === "css");
        const scripts = files.filter(file => kindOf(file.name) === "js");
        const svgs = files.filter(file => kindOf(file.name) === "svg");

        const style = css.map(file => `<style data-file="${file.name}">${place(file, "css", escapeStyle(file.code))}</style>`).join("");
        const body = svgs.map(file => file.code).join("\n");
        const script = scripts.map(file => `<script data-file="${file.name}">${place(file, "js", escapeScript(guarded(file.code)))}</script>`).join("");

        doc = `<!doctype html><html><head>${SKELETON_HEAD}${style}</head><body>${body}${script}</body></html>`;

        if (!css.length && !scripts.length && !svgs.length) notes.push("Çalıştırılacak bir dosya yok. HTML, CSS, JS ya da SVG ekle.");
        else if (!svgs.length) notes.push("HTML dosyası yok: kod boş bir sayfada çalıştırıldı. Sonuçları Konsol'da görürsün.");
    }

    // A fragment (no <html> / doctype) would open in quirks mode.
    if (!HTML_START.test(doc)) doc = `<!doctype html><html><head>${SKELETON_HEAD}</head><body>${doc}</body></html>`;

    // The bridge goes first, so it sees everything that follows.
    if (withBridge) {

        const bridge = `<script>${bridgeSource(token, guardMs)}</script>`;

        if (/<head[^>]*>/i.test(doc)) doc = doc.replace(/<head[^>]*>/i, match => `${match}${bridge}`);
        else if (/<html[^>]*>/i.test(doc)) doc = doc.replace(/<html[^>]*>/i, match => `${match}<head>${bridge}</head>`);
        else doc = `${bridge}${doc}`;
    }

    if (!/<!doctype/i.test(doc)) doc = `<!doctype html>${doc}`;

    // Put the files in and note the line each one starts on.
    const segments = [];

    for (let index = 0; index < chunks.length; index += 1) {

        const marker = `\u0000LOTUS${index}\u0000`;

        const at = doc.indexOf(marker);

        if (at === -1) continue;

        const line = doc.slice(0, at).split("\n").length;

        const { file, content } = chunks[index];

        segments.push({ file, start: line, lines: content.split("\n").length });

        doc = doc.slice(0, at) + content + doc.slice(at + marker.length);
    }

    return { html: doc, entry: entryName, notes, segments };
}

/**
 * Where a line of the finished page came from.
 * @returns {{ file: string, line: number }|null}
 */
export function mapLine(segments, entry, pageLine) {

    if (!Number.isFinite(pageLine) || pageLine < 1) return null;

    let shift = 0;

    for (const segment of [...segments].sort((a, b) => a.start - b.start)) {

        if (pageLine >= segment.start && pageLine < segment.start + segment.lines) return { file: segment.file, line: pageLine - segment.start + 1 };

        // a file that was put in above this line pushed it down
        if (segment.start + segment.lines <= pageLine) shift += segment.lines - 1;
    }

    return entry ? { file: entry, line: Math.max(1, pageLine - shift) } : null;
}

// ----------------------------------------------------------
// The console
// ----------------------------------------------------------

/** What a message from the page means, or null when it is not for this run. */
export function parseBridgeMessage(data, token) {

    if (!data || typeof data !== "object" || data.__lotus !== token) return null;

    const clip = text => String(text ?? "").slice(0, LIMITS.entryChars);

    switch (data.t) {

        case "console": return { type: "console", level: ["log", "info", "warn", "error", "clear"].includes(data.level) ? data.level : "log", text: clip(data.text) };

        case "error": return { type: "error", message: clip(data.message), line: Number(data.line) || 0, col: Number(data.col) || 0 };

        case "result": return { type: "result", id: Number(data.id) || 0, ok: Boolean(data.ok), text: clip(data.text) };

        case "ready": return { type: "ready" };

        default: return null;
    }
}

/** The console as a list: a repeated line is counted, the list is limited. */
export function createConsoleModel(max = LIMITS.consoleEntries) {

    let entries = [];

    return {

        add(entry) {

            const last = entries.at(-1);

            if (last && last.level === entry.level && last.text === entry.text && last.where === (entry.where ?? "")) {

                last.count += 1;

                return last;
            }

            const item = { level: entry.level, text: entry.text, where: entry.where ?? "", count: 1 };

            entries.push(item);

            if (entries.length > max) entries = entries.slice(-max);

            return item;
        },

        clear() { entries = []; },

        get entries() { return entries; },

        get errors() { return entries.filter(entry => entry.level === "error").reduce((sum, entry) => sum + entry.count, 0); },

        get warnings() { return entries.filter(entry => entry.level === "warn").reduce((sum, entry) => sum + entry.count, 0); },

        /** The errors and warnings as text, for the assistant. */
        report(limit = 12) {

            return entries.filter(entry => entry.level === "error" || entry.level === "warn").slice(-limit)
                .map(entry => `${entry.level === "error" ? "HATA" : "UYARI"}${entry.where ? ` (${entry.where})` : ""}: ${entry.text}${entry.count > 1 ? ` ×${entry.count}` : ""}`).join("\n");
        }
    };
}

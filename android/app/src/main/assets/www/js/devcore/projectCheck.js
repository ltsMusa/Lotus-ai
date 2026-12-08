/**
 * ==========================================================
 * Lotus AI - DevCore: proje kontrolü (çevrimdışı)
 * ==========================================================
 * `analiz` and `kontrol` without a key: counts the files, lists the TODOs and finds the mistakes
 * a beginner makes most — a script that cannot be parsed, a page that points at a file that is
 * not there, a tag that is never closed, an id the script looks for that the page does not have.
 * Every finding says WHERE (file:line) and WHAT TO DO. With a key, the AI reads the same report
 * and explains it (js/devcore/aiPolicy.js); nothing here needs it.
 * ==========================================================
 */

import { normalizePath, dirName, joinPath, extOf, baseName } from "./vfs.js";
import { humanSize } from "./textTools.js";

const TEXT_TYPES = new Set(["html", "htm", "css", "js", "mjs", "json", "svg", "md", "txt", "csv", "xml"]);

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

/** Tags whose forgotten closing really breaks a page (a missing </p> or </li> is legal HTML). */
const MUST_CLOSE = new Set(["div", "span", "section", "article", "header", "footer", "nav", "main", "aside", "ul", "ol", "table", "form", "button", "a", "h1", "h2", "h3", "h4", "h5", "h6", "label", "select", "textarea", "script", "style", "head", "body", "html", "canvas"]);

const lineAt = (text, index) => {

    let line = 1;

    for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;

    return line;
};

/** Text with comments blanked out (keeps the line numbers). */
const blank = (text, pattern) => text.replace(pattern, match => match.replace(/[^\n]/g, " "));

// ----------------------------------------------------------
// Checks, per file kind
// ----------------------------------------------------------

/** parse-only syntax check with what every browser has; the terminal can pass a better one (with line numbers). */
export function defaultSyntaxCheck(code) {

    if (/^\s*(import|export)\b/m.test(code) || /\bawait\b/.test(code)) return null; // modules: cannot be parsed as a plain script

    try {

        // eslint-disable-next-line no-new-func
        new Function(code);

        return null;

    } catch (error) {

        if (!(error instanceof SyntaxError)) return null;

        return { line: error.lineNumber ?? null, message: error.message };
    }
}

function checkJson(text) {

    try { JSON.parse(text); return []; } catch (error) {

        const at = Number(String(error.message).match(/position (\d+)/)?.[1]);

        return [{ level: "error", line: Number.isFinite(at) ? lineAt(text, at) : null, message: `JSON okunamıyor: ${error.message}`, tip: "Virgülleri, tırnakları ve süslü parantezleri kontrol et; JSON'da çift tırnak kullanılır." }];
    }
}

function checkCss(text) {

    const code = blank(blank(text, /\/\*[\s\S]*?\*\//g), /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g);

    let depth = 0;

    let openedAt = 0;

    for (let i = 0; i < code.length; i += 1) {

        if (code[i] === "{") { if (depth === 0) openedAt = i; depth += 1; }

        else if (code[i] === "}") {

            depth -= 1;

            if (depth < 0) return [{ level: "error", line: lineAt(code, i), message: "Fazladan } var", tip: "Bu satırdaki } işaretinin eşi yok; silmeyi ya da üstteki bloğu kontrol etmeyi dene." }];
        }
    }

    return depth > 0 ? [{ level: "error", line: lineAt(code, openedAt), message: "Kapanmamış { var", tip: "Bu satırda açılan bloğun sonuna } ekle." }] : [];
}

function checkHtml(text, path, fs, issues) {

    const code = blank(blank(text, /<!--[\s\S]*?-->/g), /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi);

    // ---- tags that are never closed / closed in the wrong order ----
    const stack = [];

    const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g;

    for (let match = tag.exec(code); match; match = tag.exec(code)) {

        const [, closing, rawName, selfClosing] = match;

        const name = rawName.toLowerCase();

        if (VOID.has(name) || selfClosing) continue;

        if (!closing) { stack.push({ name, index: match.index }); continue; }

        const found = stack.map(item => item.name).lastIndexOf(name);

        if (found === -1) {

            if (MUST_CLOSE.has(name)) issues.push({ level: "error", line: lineAt(code, match.index), message: `</${name}> var ama açılışı yok`, tip: `Fazladan bir </${name}> yazmış olabilirsin ya da <${name}> silinmiş.` });

            continue;
        }

        for (const skipped of stack.splice(found + 1)) if (MUST_CLOSE.has(skipped.name)) issues.push({ level: "error", line: lineAt(code, skipped.index), message: `<${skipped.name}> kapatılmamış`, tip: `Bu etiketin sonuna </${skipped.name}> ekle.` });

        stack.pop();
    }

    for (const open of stack) if (MUST_CLOSE.has(open.name)) issues.push({ level: "error", line: lineAt(code, open.index), message: `<${open.name}> kapatılmamış`, tip: `Bu etiketin sonuna </${open.name}> ekle.` });

    // ---- files the page points at ----
    const base = dirName(path);

    const reference = /<(script|link|img|a|source|audio|video|iframe)\b[^>]*?\b(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

    for (let match = reference.exec(code); match; match = reference.exec(code)) {

        const [, element, attr, double, single] = match;

        const target = (double ?? single ?? "").trim();

        if (!target || /^(https?:|data:|blob:|mailto:|tel:|javascript:|#|\/\/)/i.test(target)) continue;

        if (element.toLowerCase() === "link" && !/rel\s*=\s*["']?(stylesheet|icon|manifest|preload)/i.test(match[0])) continue;

        const clean = target.split(/[?#]/)[0];

        if (!clean) continue;

        const full = normalizePath(clean, base);

        if (!fs.exists(full)) {

            const guess = fs.exists(base) ? fs.list(base).map(entry => entry.name).find(name => name.toLowerCase() === baseName(clean).toLowerCase()) : null;

            issues.push({
                level: "error",
                line: lineAt(code, match.index),
                message: `${attr}="${target}" dosyası bulunamadı`,
                tip: guess ? `Dosya adı büyük/küçük harf farkıyla "${guess}" olabilir.` : "Dosya adını ve konumunu kontrol et (ls ile bak) ya da dosyayı oluştur."
            });
        }
    }

    // ---- ids used twice ----
    const seen = new Map();

    for (const match of code.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {

        const id = match[1] ?? match[2];

        if (seen.has(id)) issues.push({ level: "warn", line: lineAt(code, match.index), message: `id="${id}" birden fazla kullanılmış (ilki satır ${seen.get(id)})`, tip: "Her id yalnızca bir öğede olmalı; birinin adını değiştir." });
        else seen.set(id, lineAt(code, match.index));
    }

    // ---- inline scripts ----
    for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {

        if (/\bsrc\s*=/.test(match[1]) || /type\s*=\s*["']?(module|application\/json|importmap)/i.test(match[1]) || !match[2].trim()) continue;

        issues.push({ inline: true, code: match[2], line: lineAt(text, match.index + match[0].indexOf(match[2])), file: path });
    }
}

/** ids a script asks the page for */
function scriptIds(text) {

    const code = blank(blank(text, /\/\*[\s\S]*?\*\//g), /\/\/[^\n]*/g);

    const found = [];

    for (const match of code.matchAll(/getElementById\(\s*(["'`])([\w-]+)\1\s*\)|querySelector(?:All)?\(\s*(["'`])#([\w-]+)\3\s*\)/g)) found.push({ id: match[2] ?? match[4], line: lineAt(code, match.index) });

    return found;
}

function todos(text) {

    const out = [];

    text.split("\n").forEach((line, index) => {

        const match = line.match(/\b(TODO|FIXME|HACK|XXX|YAPILACAK|DÜZELT|HATA)\b[:\s-]*(.*)$/);

        if (match) out.push({ line: index + 1, tag: match[1], text: match[2].trim().slice(0, 100) });
    });

    return out;
}

// ----------------------------------------------------------
// The report
// ----------------------------------------------------------

/**
 * @param {import("./vfs.js").VFS} fs
 * @param {string} root                    a directory (or one file)
 * @param {{ checkJs?: (code: string, name: string) => Promise<{line:number|null, message:string}|null>|{line:number|null, message:string}|null, maxFiles?: number }} [options]
 */
export async function analyzeProject(fs, root, { checkJs = defaultSyntaxCheck, maxFiles = 300 } = {}) {

    const base = normalizePath(root);

    const all = fs.files(base);

    const files = all.slice(0, maxFiles);

    const issues = [];

    const report = { root: base, fileCount: all.length, truncated: all.length > files.length, dirCount: 0, chars: 0, byType: {}, largest: [], todos: [], issues, empty: [], notes: [] };

    report.dirCount = fs.walk(base).filter(item => item.type === "dir").length - (fs.isDir(base) ? 1 : 0);

    const htmlIds = new Set();

    let htmlCount = 0;

    const sources = [];

    for (const path of files) {

        const { data, binary } = fs.read(path);

        const type = extOf(path) || "(uzantısız)";

        const entry = (report.byType[type] ??= { count: 0, lines: 0, chars: 0 });

        entry.count += 1;
        entry.chars += data.length;

        report.chars += data.length;

        report.largest.push({ path, size: data.length });

        if (binary || !TEXT_TYPES.has(type)) continue;

        entry.lines += data === "" ? 0 : data.split("\n").length;

        if (data.trim() === "") { report.empty.push(path); continue; }

        for (const item of todos(data)) report.todos.push({ file: path, ...item });

        sources.push({ path, type, text: data });
    }

    report.largest.sort((a, b) => b.size - a.size);
    report.largest = report.largest.slice(0, 3);

    for (const { path, type, text } of sources) {

        const mine = [];

        if (type === "json") mine.push(...checkJson(text));

        else if (type === "css") mine.push(...checkCss(text));

        else if (type === "html" || type === "htm") {

            htmlCount += 1;

            for (const match of text.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) htmlIds.add(match[1] ?? match[2]);

            const inner = [];

            checkHtml(text, path, fs, inner);

            for (const item of inner) {

                if (!item.inline) { mine.push(item); continue; }

                const found = await checkJs(item.code, path);

                if (found) mine.push({ level: "error", line: found.line ? item.line + found.line - 1 : item.line, message: `Sayfadaki betikte yazım hatası: ${found.message}`, tip: "Parantezleri, tırnakları ve süslü parantezleri kontrol et." });
            }

        } else if (type === "js" || type === "mjs") {

            const found = await checkJs(text, path);

            if (found) mine.push({ level: "error", line: found.line ?? null, message: `Yazım hatası: ${found.message}`, tip: "Parantezleri, tırnakları ve süslü parantezleri kontrol et; çoğu zaman hata bu satırın hemen öncesindedir." });
        }

        for (const item of mine) issues.push({ file: path, ...item });
    }

    // a script that asks for an id the page does not have
    if (htmlCount) {

        for (const { path, type, text } of sources) {

            if (type !== "js" && type !== "mjs") continue;

            for (const { id, line } of scriptIds(text)) {

                if (!htmlIds.has(id)) issues.push({ file: path, level: "warn", line, message: `"${id}" kimlikli öğe HTML'de yok`, tip: `HTML'de id="${id}" olan bir öğe olmalı; ad farkı (büyük/küçük harf) ya da yazım hatası olabilir.` });
            }
        }
    }

    for (const path of report.empty) issues.push({ file: path, level: "info", line: null, message: "Dosya boş", tip: "İçine bir şey yazman gerekiyor olabilir." });

    if (report.truncated) report.notes.push(`Yalnızca ilk ${maxFiles} dosya incelendi.`);

    const order = { error: 0, warn: 1, info: 2 };

    issues.sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));

    return report;
}

/**
 * What a file contains, in a few plain lines — for `acikla` without the AI.
 * @returns {string[]}
 */
export function outlineCode(name, text) {

    const type = extOf(name);

    const lines = [];

    const total = text === "" ? 0 : text.split("\n").length;

    lines.push(`${name}: ${total} satır, ${humanSize(text.length)}`);

    if (type === "js" || type === "mjs") {

        const code = blank(blank(text, /\/\*[\s\S]*?\*\//g), /\/\/[^\n]*/g);

        const functions = [...code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g)].map(match => match[1] ?? match[2]);

        const classes = [...code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)].map(match => match[1]);

        const events = [...new Set([...code.matchAll(/addEventListener\(\s*["']([\w-]+)["']/g)].map(match => match[1]))];

        const ids = [...new Set(scriptIds(text).map(item => item.id))];

        const variables = (code.match(/\b(?:const|let|var)\s+[A-Za-z_$]/g) ?? []).length;

        if (functions.length) lines.push(`  Fonksiyonlar (${functions.length}): ${functions.slice(0, 8).join(", ")}${functions.length > 8 ? " …" : ""}`);
        if (classes.length) lines.push(`  Sınıflar: ${classes.join(", ")}`);
        if (events.length) lines.push(`  Olaylar: ${events.join(", ")} (kullanıcı bunlara dokununca çalışır)`);
        if (ids.length) lines.push(`  Sayfadan aldığı öğeler (id): ${ids.join(", ")}`);
        if (/console\.log/.test(code)) lines.push("  console.log ile çıktı yazıyor (node ile çalıştırınca ekranda görürsün)");
        if (/\b(fetch|XMLHttpRequest)\b/.test(code)) lines.push("  İnternetten veri çekiyor (fetch)");
        if (/\blocalStorage\b/.test(code)) lines.push("  Tarayıcıda veri saklıyor (localStorage)");
        if (/\bsetInterval\b/.test(code)) lines.push("  Belirli aralıklarla tekrar çalışan kod var (setInterval)");

        lines.push(`  ${variables} değişken tanımı`);

    } else if (type === "html" || type === "htm") {

        const title = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();

        const headings = [...text.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map(match => match[1].replace(/<[^>]+>/g, "").trim()).filter(Boolean);

        const scripts = [...text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]);

        const styles = [...text.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+\.css)["']/gi)].map(match => match[1]);

        const buttons = (text.match(/<button\b/gi) ?? []).length;

        const inputs = (text.match(/<(input|textarea|select)\b/gi) ?? []).length;

        if (title) lines.push(`  Başlık: ${title}`);
        if (headings.length) lines.push(`  Başlıklar: ${headings.slice(0, 5).join(" · ")}`);
        if (buttons || inputs) lines.push(`  ${buttons} düğme, ${inputs} giriş alanı`);
        if (styles.length) lines.push(`  Stil dosyaları: ${styles.join(", ")}`);
        if (scripts.length) lines.push(`  Betik dosyaları: ${scripts.join(", ")}`);
        if (/<script\b(?![^>]*\bsrc=)/i.test(text)) lines.push("  Sayfanın içinde yazılmış JavaScript de var");

    } else if (type === "css") {

        const code = blank(text, /\/\*[\s\S]*?\*\//g);

        const rules = (code.match(/\{/g) ?? []).length;

        const colors = [...new Set(code.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [])];

        lines.push(`  ${rules} stil kuralı`);
        if (colors.length) lines.push(`  Renkler: ${colors.slice(0, 6).join(", ")}${colors.length > 6 ? " …" : ""}`);
        if (/@media/.test(code)) lines.push("  Küçük/büyük ekran kuralları var (@media)");

    } else if (type === "json") {

        try {

            const data = JSON.parse(text);

            lines.push(Array.isArray(data) ? `  Bir liste: ${data.length} öğe` : typeof data === "object" && data ? `  Bir nesne: ${Object.keys(data).slice(0, 8).join(", ")}` : `  Değer: ${String(data).slice(0, 40)}`);

        } catch { lines.push("  JSON olarak okunamıyor (kontrol yazarak nedenine bak)"); }
    }

    const notes = todos(text);

    if (notes.length) lines.push(`  ${notes.length} yapılacak notu var (${notes.slice(0, 2).map(item => `satır ${item.line}`).join(", ")}${notes.length > 2 ? " …" : ""})`);

    return lines;
}

/** The report as readable lines for the terminal: [{ text, kind }] */
export function renderReport(report, { onlyIssues = false } = {}) {

    const rows = [];

    const say = (text, kind = "out") => rows.push({ text, kind });

    const short = path => (path.startsWith(`${report.root}/`) ? path.slice(report.root.length + 1) : path === report.root ? baseName(path) : path);

    if (!onlyIssues) {

        say(`Proje: ${report.root}`, "info");
        say(`  ${report.fileCount} dosya, ${report.dirCount} dizin, ${humanSize(report.chars)}`);

        const types = Object.entries(report.byType).sort((a, b) => b[1].count - a[1].count);

        for (const [type, info] of types.slice(0, 8)) say(`  ${type.padEnd(8)} ${String(info.count).padStart(3)} dosya${info.lines ? `, ${info.lines} satır` : ""}`);

        if (report.largest.length > 1) say(`  En büyük: ${report.largest.map(item => `${short(item.path)} (${humanSize(item.size)})`).join(", ")}`);

        say("");
    }

    const errors = report.issues.filter(item => item.level === "error");

    const warns = report.issues.filter(item => item.level === "warn");

    const infos = report.issues.filter(item => item.level === "info");

    if (!report.issues.length) say("✓ Sorun bulunmadı: yazım hatası, kırık bağlantı ya da kapanmamış etiket yok.", "ok");
    else say(`${errors.length} hata, ${warns.length} uyarı${infos.length ? `, ${infos.length} not` : ""}`, errors.length ? "err" : "warn");

    for (const item of [...errors, ...warns, ...infos].slice(0, 40)) {

        say(`${item.level === "error" ? "✗" : item.level === "warn" ? "!" : "·"} ${short(item.file)}${item.line ? `:${item.line}` : ""}  ${item.message}`, item.level === "error" ? "err" : item.level === "warn" ? "warn" : "info");

        if (item.tip) say(`    → ${item.tip}`, "info");
    }

    if (report.issues.length > 40) say(`… ve ${report.issues.length - 40} tane daha`, "info");

    if (!onlyIssues && report.todos.length) {

        say("");
        say(`Yapılacaklar (${report.todos.length})`, "info");

        for (const item of report.todos.slice(0, 10)) say(`  ${short(item.file)}:${item.line}  ${item.tag} ${item.text}`);

        if (report.todos.length > 10) say(`  … ve ${report.todos.length - 10} tane daha`, "info");
    }

    for (const note of report.notes) say(note, "info");

    return rows;
}

/** A compact text of the project for a model: tree, issues and the start of each file, within a budget. */
export function projectDigest(fs, root, report, { maxChars = 9000, perFile = 1800 } = {}) {

    const base = normalizePath(root);

    const parts = [];

    parts.push(`Dizin: ${base}`);
    parts.push("Dosyalar:");

    for (const path of fs.files(base).slice(0, 60)) parts.push(`- ${path.startsWith(`${base}/`) ? path.slice(base.length + 1) : baseName(path)} (${fs.read(path).data.length} karakter)`);

    if (report?.issues?.length) {

        parts.push("\nBulunan sorunlar:");

        for (const item of report.issues.slice(0, 15)) parts.push(`- ${item.file.startsWith(`${base}/`) ? item.file.slice(base.length + 1) : baseName(item.file)}${item.line ? `:${item.line}` : ""} ${item.message}`);
    }

    let used = parts.join("\n").length;

    for (const path of fs.files(base)) {

        const { data, binary } = fs.read(path);

        if (binary || !TEXT_TYPES.has(extOf(path))) continue;

        const text = data.length > perFile ? `${data.slice(0, perFile)}\n… (kısaltıldı)` : data;

        const block = `\n--- ${path.startsWith(`${base}/`) ? path.slice(base.length + 1) : baseName(path)} ---\n${text}`;

        if (used + block.length > maxChars) break;

        parts.push(block);

        used += block.length;
    }

    return parts.join("\n");
}

export { joinPath };

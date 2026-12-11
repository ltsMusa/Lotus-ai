/**
 * ==========================================================
 * Lotus AI - DevCore: geliştirme komutları (node, open, edit, download, upload, curl, oku, kontrol)
 * ==========================================================
 * These need things only the app has — the isolated JS runner, the Kod Atölyesi, the file saver,
 * the file picker, the network — so they reach them through `ctx.host` (set up by the terminal,
 * faked in the tests). Without a host feature a command says so plainly instead of failing oddly.
 *
 *   node       run JavaScript            kontrol   find mistakes (offline)
 *   open       preview in the workshop   edit      edit in the workshop; saved back when it closes
 *   download   file or folder (ZIP) → device    upload    files from the device → disk
 *   curl, oku  read a web page
 *   gercek     switch to the REAL shell of the phone (Android app only); sanal = back to the virtual disk
 * ==========================================================
 */

import { VFSError, normalizePath, baseName, dirName, joinPath, extOf, HOME } from "./vfs.js";
import { parseOptions, humanSize } from "./textTools.js";
import { INFO } from "./commandInfo.js";
import { analyzeProject, renderReport, defaultSyntaxCheck } from "./projectCheck.js";
import { buildZip, mimeForName, sanitizeFileName } from "../fileDelivery.js";
import { kindOf } from "../sandbox/kinds.js";

const abs = (ctx, path) => normalizePath(path, ctx.cwd);

const fail = (ctx, message, code = 1) => { ctx.err.line(`${ctx.name}: ${message}`, "err"); return code; };

const reason = error => (error instanceof VFSError ? error.message.replace(/^.*?: /, "") : error?.message ?? String(error));

const usage = ctx => { ctx.err.line(`kullanım: ${INFO.get(ctx.name === "js" ? "node" : ctx.name)?.usage ?? ctx.name}`, "err"); return 2; };

const missing = (ctx, what) => fail(ctx, `${what} bu ortamda kullanılamıyor.`, 1);

// ----------------------------------------------------------
// base64 (binary files are kept as base64 text on the disk)
// ----------------------------------------------------------

export function base64ToBytes(text) {

    const raw = atob(text);

    const bytes = new Uint8Array(raw.length);

    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);

    return bytes;
}

export function bytesToBase64(bytes) {

    let binary = "";

    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

    return btoa(binary);
}

// ----------------------------------------------------------
// node
// ----------------------------------------------------------

const printLine = (ctx, level, text) => {

    if (level === "error") ctx.err.line(text, "err");
    else if (level === "warn") ctx.out.line(text, "warn");
    else if (level === "info") ctx.out.line(text, "info-log");
    else if (level !== "result") ctx.out.line(text);
};

async function node(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "c", value: "ep", long: { check: "c", eval: "e", print: "p" } });

    if (parsed.error) return fail(ctx, parsed.error, 2);

    const { host } = ctx;

    let code;

    let name;

    let argv = [];

    if (parsed.values.e !== undefined || parsed.values.p !== undefined) {

        const expression = parsed.values.e ?? parsed.values.p;

        code = parsed.values.p !== undefined ? `console.log(${expression.replace(/;\s*$/, "")});` : expression;

        name = "eval.js";

        argv = parsed.rest;

    } else if (parsed.rest.length) {

        const file = parsed.rest[0];

        argv = parsed.rest.slice(1);

        try {

            const full = ctx.fs.isDir(abs(ctx, file)) ? joinPath(abs(ctx, file), "index.js") : abs(ctx, file);

            const { data, binary } = ctx.fs.read(full);

            if (binary) return fail(ctx, `${file}: ikili dosya`);

            code = data;

            name = baseName(full);

        } catch (error) {

            return fail(ctx, `${file}: ${reason(error)}`);
        }

    } else if (ctx.stdin !== null && ctx.stdin !== "") {

        code = ctx.stdin;

        name = "girdi.js";

    } else {

        return usage(ctx);
    }

    if (!/\.m?js$/i.test(name)) name = `${name}.js`;

    if (parsed.flags.has("c")) {

        const check = host.checkJs ?? (async source => defaultSyntaxCheck(source));

        const found = await check(code, name);

        if (!found) { ctx.out.line(`${name}: yazım hatası yok`, "ok"); return 0; }

        ctx.err.line(`${name}${found.line ? `:${found.line}` : ""}  ${found.message}`, "err");

        return 1;
    }

    if (!host.runJs) return missing(ctx, "JavaScript çalıştırıcı");

    const result = await host.runJs({ code, name, argv, cwd: ctx.cwd, signal: ctx.signal, onLine: (level, text) => printLine(ctx, level, text) });

    return result.aborted ? 130 : result.code;
}

// ----------------------------------------------------------
// open / edit  →  Kod Atölyesi
// ----------------------------------------------------------

const RUNNABLE = new Set(["html", "css", "js", "svg"]);

const FILE_LIMIT = 12;

const CHAR_LIMIT = 200_000;

/** What goes into the workshop: the target and (for web files) the files next to it. */
export function workshopSelection(fs, target, { create = false } = {}) {

    const full = normalizePath(target);

    const isDirectory = fs.isDir(full);

    const dir = isDirectory ? full : dirName(full);

    const wanted = isDirectory ? null : baseName(full);

    const web = isDirectory || RUNNABLE.has(kindOf(wanted));

    const pieces = [];

    const take = path => {

        const { data, binary } = fs.read(path);

        if (binary || data.length > CHAR_LIMIT || pieces.length >= FILE_LIMIT) return;

        pieces.push({ name: baseName(path), code: data });
    };

    if (wanted && fs.isFile(full)) take(full);

    if (web && fs.isDir(dir)) {

        for (const entry of fs.list(dir)) {

            if (entry.type !== "file" || entry.name === wanted || !RUNNABLE.has(kindOf(entry.name))) continue;

            take(entry.path);
        }
    }

    if (!pieces.length && create && wanted) pieces.push({ name: wanted, code: "" });

    const focus = wanted ?? (pieces.find(piece => /^index\.html?$/i.test(piece.name)) ?? pieces[0])?.name ?? "";

    return { pieces, dir, focus, wanted };
}

/** The files the workshop gave back → the disk (changed and new ones only). Returns the names written. */
export function writeBack(ctx, dir, before, files) {

    const known = new Map(before.map(piece => [piece.name, piece.code]));

    const changed = files.filter(file => !known.has(file.name) || known.get(file.name) !== file.code);

    if (!changed.length) return [];

    ctx.shell.checkpoint();

    const written = [];

    for (const file of changed) {

        try { ctx.fs.write(joinPath(dir, file.name), file.code); written.push(file.name); } catch { /* disk full or a bad name: the rest still go */ }
    }

    return written;
}

async function openInWorkshop(ctx, { editing }) {

    if (!ctx.host.openWorkshop) return missing(ctx, "Kod Atölyesi");

    const target = ctx.args.find(arg => !arg.startsWith("-")) ?? (editing ? "" : ".");

    if (!target) return usage(ctx);

    const full = abs(ctx, target);

    const exists = ctx.fs.exists(full);

    if (!exists && !editing) return fail(ctx, `${target}: Böyle bir dosya ya da dizin yok`);

    if (exists && ctx.fs.isFile(full) && ctx.fs.read(full).binary) return fail(ctx, `${target}: ikili dosya açılamaz`);

    const selection = workshopSelection(ctx.fs, full, { create: editing });

    if (!selection.pieces.length) return fail(ctx, `${target}: açılacak bir web dosyası yok (html, css, js, svg)`);

    ctx.host.openWorkshop({
        pieces: selection.pieces,
        focus: selection.focus,
        onClose: files => {

            const written = writeBack(ctx, selection.dir, selection.pieces, files);

            if (written.length) ctx.host.print?.(`Kod Atölyesi kapandı: ${written.join(", ")} kaydedildi. Beğenmezsen undo yaz.`, "ok");
            else ctx.host.print?.("Kod Atölyesi kapandı; dosyalarda değişiklik yok.", "info");
        }
    });

    ctx.out.line(`${editing ? "Düzenleyici" : "Önizleme"} Kod Atölyesi'nde açıldı (${selection.pieces.map(piece => piece.name).join(", ")}).`, "info");
    ctx.out.line("Atölyeyi kapatınca değişiklikler buraya kaydedilir.", "info");

    return 0;
}

// ----------------------------------------------------------
// download / upload
// ----------------------------------------------------------

const savedMessage = (how, name) => ({
    native: `${name} indirilenler klasörüne kaydedildi.`,
    download: `${name} indiriliyor.`,
    share: `${name} için paylaşım menüsü açıldı.`,
    copied: `${name} panoya kopyalandı (bu cihaz dosya kaydedemedi).`
})[how] ?? null;

function filesUnder(fs, path) {

    const out = [];

    for (const file of fs.files(path)) {

        const { data, binary } = fs.read(file);

        const rel = fs.isDir(path) ? file.slice(path.length + 1) : baseName(file);

        out.push({ name: rel, data: binary ? base64ToBytes(data) : data, binary });
    }

    return out;
}

async function download(ctx) {

    if (!ctx.args.length) return usage(ctx);

    if (!ctx.host.saveFile) return missing(ctx, "Dosya kaydetme");

    const paths = [];

    for (const arg of ctx.args) {

        const full = abs(ctx, arg);

        if (!ctx.fs.exists(full)) return fail(ctx, `${arg}: Böyle bir dosya ya da dizin yok`);

        paths.push({ arg, full });
    }

    const single = paths.length === 1 && ctx.fs.isFile(paths[0].full) ? paths[0] : null;

    let saved;

    let label;

    if (single) {

        const [file] = filesUnder(ctx.fs, single.full);

        label = sanitizeFileName(baseName(single.full)) || "dosya.txt";

        saved = await ctx.host.saveFile({ name: label, data: file.data, mime: mimeForName(label) });

    } else {

        const entries = [];

        for (const { full } of paths) {

            const prefix = ctx.fs.isDir(full) && paths.length > 1 ? `${baseName(full)}/` : "";

            for (const file of filesUnder(ctx.fs, full)) entries.push({ name: `${prefix}${file.name}`, ...(typeof file.data === "string" ? { text: file.data } : { data: file.data }) });
        }

        if (!entries.length) return fail(ctx, "indirilecek dosya yok (dizin boş)");

        const stem = paths.length === 1 ? baseName(paths[0].full) : "lotus-devcore";

        label = `${sanitizeFileName(stem === "/" ? "disk" : stem) || "lotus-devcore"}.zip`;

        saved = await ctx.host.saveFile({ name: label, data: buildZip(entries, new Date(), { paths: true }), mime: "application/zip" });

        ctx.out.line(`${entries.length} dosya ZIP'lendi.`, "info");
    }

    const message = savedMessage(saved, label);

    if (!message) return fail(ctx, `${label} kaydedilemedi`);

    ctx.out.line(message, "ok");

    return 0;
}

const MAX_UPLOAD_CHARS = 2_000_000;

async function upload(ctx) {

    if (!ctx.host.pickFiles) return missing(ctx, "Dosya seçici");

    const targetArg = ctx.args[0] ?? ".";

    const dir = abs(ctx, targetArg);

    if (!ctx.fs.isDir(dir)) return fail(ctx, `${targetArg}: bir dizin değil`);

    let picked;

    try { picked = await ctx.host.pickFiles({ multiple: true }); } catch (error) { return fail(ctx, reason(error)); }

    if (!picked?.length) { ctx.out.line("Dosya seçilmedi.", "info"); return 1; }

    ctx.shell.checkpoint();

    let count = 0;

    for (const file of picked) {

        const clean = sanitizeFileName(file.name) || "dosya";

        const [stem, ext] = clean.includes(".") ? [clean.slice(0, clean.lastIndexOf(".")), clean.slice(clean.lastIndexOf("."))] : [clean, ""];

        let name = clean;

        for (let n = 2; ctx.fs.exists(joinPath(dir, name)); n += 1) name = `${stem} (${n})${ext}`;

        if ((file.data ?? "").length > MAX_UPLOAD_CHARS) { ctx.err.line(`upload: ${clean}: çok büyük (en çok ${humanSize(MAX_UPLOAD_CHARS)})`, "err"); continue; }

        try {

            ctx.fs.write(joinPath(dir, name), file.data ?? "", { binary: Boolean(file.binary) });

            ctx.out.line(`${name}${name === clean ? "" : ` (aynı adlı dosya vardı)`}`, "out");

            count += 1;

        } catch (error) { ctx.err.line(`upload: ${clean}: ${reason(error)}`, "err"); }
    }

    ctx.out.line(`${count} dosya yüklendi.`, count ? "ok" : "err");

    return count ? 0 : 1;
}

// ----------------------------------------------------------
// curl / oku
// ----------------------------------------------------------

const MAX_FETCH_CHARS = 400_000;

async function curl(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "sSLi", value: "oX", long: { output: "o", silent: "s" } });

    if (parsed.error) return fail(ctx, parsed.error, 2);

    const url = parsed.rest[0];

    if (!url) return usage(ctx);

    if (!/^https?:\/\//i.test(url)) return fail(ctx, "adres http:// ya da https:// ile başlamalı", 2);

    if (parsed.values.X && parsed.values.X.toUpperCase() !== "GET") return fail(ctx, "yalnızca GET destekleniyor", 2);

    if (!ctx.host.fetchText) return missing(ctx, "Ağ erişimi");

    if (navigator?.onLine === false) return fail(ctx, "internet bağlantısı yok", 6);

    let result;

    try {

        result = await ctx.host.fetchText(url, { signal: ctx.signal });

    } catch (error) {

        if (error?.code === "ABORTED" || ctx.signal?.aborted) throw error;

        ctx.err.line(`curl: ${url} adresine bağlanılamadı: ${reason(error)}`, "err");
        ctx.err.line("İpucu: tarayıcı kuralları (CORS) birçok siteyi doğrudan açmaz. Sayfanın metnini okumak için:  oku " + url, "info");

        return 7;
    }

    if (!result.ok) { ctx.err.line(`curl: sunucu ${result.status} döndürdü`, "err"); return 22; }

    const text = result.text.length > MAX_FETCH_CHARS ? result.text.slice(0, MAX_FETCH_CHARS) : result.text;

    if (parsed.values.o) {

        try { ctx.fs.write(abs(ctx, parsed.values.o), text); } catch (error) { return fail(ctx, `${parsed.values.o}: ${reason(error)}`); }

        if (!parsed.flags.has("s")) ctx.out.line(`${humanSize(text.length)} → ${parsed.values.o}`, "ok");

        return 0;
    }

    ctx.out.write(text.endsWith("\n") ? text : `${text}\n`);

    if (result.text.length > text.length) ctx.err.line("… çıktı kısaltıldı", "info");

    return 0;
}

async function oku(ctx) {

    const parsed = parseOptions(ctx.args, { value: "o", long: { output: "o" } });

    if (parsed.error) return fail(ctx, parsed.error, 2);

    const url = parsed.rest[0];

    if (!url) return usage(ctx);

    if (!ctx.host.readPage) return missing(ctx, "Sayfa okuyucu");

    let page;

    try {

        page = await ctx.host.readPage(url, { signal: ctx.signal });

    } catch (error) {

        if (error?.code === "ABORTED" || ctx.signal?.aborted) throw error;

        return fail(ctx, reason(error));
    }

    if (parsed.values.o) {

        try { ctx.fs.write(abs(ctx, parsed.values.o), page.text); } catch (error) { return fail(ctx, `${parsed.values.o}: ${reason(error)}`); }

        ctx.out.line(`${humanSize(page.text.length)} → ${parsed.values.o}`, "ok");

        return 0;
    }

    ctx.out.write(page.text.endsWith("\n") ? page.text : `${page.text}\n`);

    if (page.truncated) ctx.out.line("… sayfa uzun, ilk bölümü gösterildi (tamamı için -o dosya kullan)", "info");

    return 0;
}

// ----------------------------------------------------------
// kontrol (offline) — analiz lives with the AI commands since it can also ask the model
// ----------------------------------------------------------

export async function runCheck(ctx, target) {

    const full = abs(ctx, target);

    if (!ctx.fs.exists(full)) { ctx.err.line(`${ctx.name}: ${target}: Böyle bir dosya ya da dizin yok`, "err"); return null; }

    return analyzeProject(ctx.fs, full, { checkJs: ctx.host.checkJs ?? (async source => defaultSyntaxCheck(source)) });
}

async function kontrol(ctx) {

    const target = ctx.args.find(arg => !arg.startsWith("-")) ?? ".";

    const report = await runCheck(ctx, target);

    if (!report) return 1;

    for (const row of renderReport(report, { onlyIssues: true })) ctx.out.line(row.text, row.kind);

    return report.issues.some(item => item.level === "error") ? 1 : 0;
}

/** The commands of this file, ready for createCommands(). */
// ----------------------------------------------------------
// gercek / sanal  (the real shell exists only in the Android app)
// ----------------------------------------------------------

async function gercek(ctx) {

    const { host } = ctx;

    if (typeof host.enterReal !== "function") return fail(ctx, "gerçek kabuk yalnızca Android uygulamasında var (bu tarayıcıda yok). Sanal terminal her zamanki gibi çalışır.");

    if (host.isReal?.()) { ctx.out.line("Zaten gerçek oturumdasın. Sanal diske dönmek için: sanal", "info"); return 0; }

    const result = await host.enterReal({ signal: ctx.signal });

    return result?.ok ? 0 : fail(ctx, result?.message ?? "gerçek kabuğa geçilemedi");
}

function sanal(ctx) {

    if (!ctx.host.isReal?.() || typeof ctx.host.leaveReal !== "function") { ctx.out.line("Zaten sanal oturumdasın (cihazda saklanan disk).", "info"); return 0; }

    ctx.host.leaveReal();

    return 0;
}

export const devCommands = {
    node,
    js: node,
    open: ctx => openInWorkshop(ctx, { editing: false }),
    edit: ctx => openInWorkshop(ctx, { editing: true }),
    download,
    upload,
    curl,
    oku,
    kontrol,
    gercek,
    sanal
};

export { HOME, extOf };

/**
 * ==========================================================
 * Lotus AI - DevCore: yerleşik komutlar (çevrimdışı çalışır)
 * ==========================================================
 * The classic part of the terminal, which never needs the internet or a key: files, text, the
 * shell's own commands. Every command is  `run(ctx) → exit code`  with
 *
 *   ctx.args    words after the name (variables, quotes and globs already expanded)
 *   ctx.stdin   text from a pipe or `<` (null when there is none)
 *   ctx.out / ctx.err   streams: .write(text, kind) .line(text, kind)
 *   ctx.fs ctx.cwd ctx.env ctx.shell ctx.host ctx.signal
 *
 * The commands that need the app (node, open, edit, download, upload, ai …) are in
 * js/devcore/devCommands.js and js/devcore/aiCommands.js; `createCommands()` joins all of them.
 * ==========================================================
 */

import { VFSError, normalizePath, baseName, dirName, joinPath, hasGlob, segmentRegExp, HOME, LIMITS, seedDisk, VFS } from "./vfs.js";
import { INFO, COMMAND_INFO, GROUPS, SYNONYMS, UNSUPPORTED } from "./commandInfo.js";
import { parseOptions, humanSize, shortTime, formatDate, unifiedDiff, plain, distance } from "./textTools.js";

const abs = (ctx, path) => normalizePath(path, ctx.cwd);

const fail = (ctx, message, code = 1) => { ctx.err.line(`${ctx.name}: ${message}`, "err"); return code; };

const usage = ctx => { ctx.err.line(`kullanım: ${INFO.get(ctx.name)?.usage ?? ctx.name}`, "err"); return 2; };

const optionError = (ctx, parsed) => (parsed.error ? fail(ctx, parsed.error, 2) : null);

const lines = text => {

    if (text === "") return [];

    const parts = text.split("\n");

    if (parts.at(-1) === "") parts.pop();

    return parts;
};

const MESSAGE = { notFound: "Böyle bir dosya ya da dizin yok", isDir: "Bir dizin" };

/** Text of the files named (or stdin when none) → [{ name, text }]; prints what could not be read. */
function readInputs(ctx, paths, { dash = true } = {}) {

    if (!paths.length) return ctx.stdin === null ? null : [{ name: "-", text: ctx.stdin }];

    const inputs = [];

    let failed = false;

    for (const path of paths) {

        if (dash && path === "-") { inputs.push({ name: "-", text: ctx.stdin ?? "" }); continue; }

        try {

            const { data, binary } = ctx.fs.read(abs(ctx, path));

            if (binary) { ctx.err.line(`${ctx.name}: ${path}: ikili dosya`, "err"); failed = true; continue; }

            inputs.push({ name: path, text: data });

        } catch (error) {

            ctx.err.line(`${ctx.name}: ${path}: ${error instanceof VFSError ? error.message.replace(/^.*?: /, "") : error.message}`, "err");

            failed = true;
        }
    }

    inputs.failed = failed;

    return inputs;
}

const needInput = ctx => fail(ctx, "dosya adı gerekli (ya da bir çıktıyı | ile bağla)", 2);

// ----------------------------------------------------------
// Gezinme
// ----------------------------------------------------------

function typeMark(entry) { return entry.type === "dir" ? "d" : "-"; }

function ls(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "alRhtSr1dF", long: { all: "a", recursive: "R", "human-readable": "h" } });

    if (optionError(ctx, parsed)) return 2;

    const { flags } = parsed;

    const targets = parsed.rest.length ? parsed.rest : ["."];

    let code = 0;

    const files = [];

    const dirs = [];

    for (const target of targets) {

        const stat = ctx.fs.stat(abs(ctx, target));

        if (!stat) { ctx.err.line(`ls: '${target}': ${MESSAGE.notFound}`, "err"); code = 1; continue; }

        if (stat.type === "dir" && !flags.has("d")) dirs.push({ arg: target, stat });
        else files.push({ ...stat, name: target });
    }

    const sorter = list => {

        const sorted = [...list];

        if (flags.has("t")) sorted.sort((a, b) => b.mtime - a.mtime);
        else if (flags.has("S")) sorted.sort((a, b) => b.size - a.size);

        return flags.has("r") ? sorted.reverse() : sorted;
    };

    const show = (entries, base = "") => {

        const visible = sorter(entries.filter(entry => flags.has("a") || !entry.name.startsWith(".")));

        const label = entry => `${entry.name}${flags.has("F") && entry.type === "dir" ? "/" : ""}`;

        const kind = entry => (entry.type === "dir" ? "dir" : "out");

        if (flags.has("l")) {

            for (const entry of visible) {

                const size = flags.has("h") ? humanSize(entry.size) : String(entry.type === "dir" ? 4096 : entry.size);

                ctx.out.write(`${typeMark(entry)}rw-r--r-- ${size.padStart(7)} ${shortTime(entry.mtime)} `, "out");

                ctx.out.write(label(entry), kind(entry));

                ctx.out.write("\n");
            }

            return;
        }

        const single = flags.has("1") || !ctx.out.sink;

        visible.forEach((entry, index) => {

            ctx.out.write(label(entry), kind(entry));

            ctx.out.write(single || index === visible.length - 1 ? "\n" : "  ");
        });

        void base;
    };

    if (files.length) show(files);

    const header = dirs.length + files.length > 1 || flags.has("R");

    const listDir = (path, shown, first) => {

        if (header) { if (!first || files.length) ctx.out.write("\n"); ctx.out.line(`${shown}:`, "info"); }

        const entries = ctx.fs.list(path);

        show(entries);

        if (flags.has("R")) for (const entry of entries) if (entry.type === "dir" && (flags.has("a") || !entry.name.startsWith("."))) listDir(entry.path, `${shown === "." ? "." : shown}/${entry.name}`, false);
    };

    dirs.forEach((item, index) => {

        try { listDir(item.stat.path, item.arg, index === 0); } catch (error) { ctx.err.line(`ls: ${error.message}`, "err"); code = 1; }
    });

    return code;
}

function tree(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "a", value: "L", long: { all: "a" } });

    if (optionError(ctx, parsed)) return 2;

    const root = parsed.rest[0] ?? ".";

    const stat = ctx.fs.stat(abs(ctx, root));

    if (!stat) return fail(ctx, `${root}: ${MESSAGE.notFound}`);

    if (stat.type !== "dir") { ctx.out.line(root); return 0; }

    const maxDepth = parsed.values.L ? Math.max(1, Number(parsed.values.L) || 1) : Infinity;

    let dirCount = 0;

    let fileCount = 0;

    ctx.out.line(root, "dir");

    const walk = (path, prefix, depth) => {

        const entries = ctx.fs.list(path).filter(entry => parsed.flags.has("a") || !entry.name.startsWith("."));

        entries.forEach((entry, index) => {

            const last = index === entries.length - 1;

            ctx.out.write(`${prefix}${last ? "└── " : "├── "}`, "info");

            ctx.out.write(entry.name, entry.type === "dir" ? "dir" : "out");

            ctx.out.write("\n");

            if (entry.type === "dir") {

                dirCount += 1;

                if (depth < maxDepth) walk(entry.path, `${prefix}${last ? "    " : "│   "}`, depth + 1);

            } else fileCount += 1;
        });
    };

    walk(stat.path, "", 1);

    ctx.out.line(`\n${dirCount} dizin, ${fileCount} dosya`, "info");

    return 0;
}

function find(ctx) {

    const args = ctx.args;

    const starts = [];

    let i = 0;

    while (i < args.length && !args[i].startsWith("-")) starts.push(args[i++]);

    if (!starts.length) starts.push(".");

    let pattern = null;

    let ignoreCase = false;

    let type = null;

    let maxDepth = Infinity;

    for (; i < args.length; i += 1) {

        const flag = args[i];

        if (flag === "-name" || flag === "-iname") { pattern = args[(i += 1)]; ignoreCase = flag === "-iname"; }
        else if (flag === "-type") type = args[(i += 1)];
        else if (flag === "-maxdepth") maxDepth = Number(args[(i += 1)]);
        else return fail(ctx, `bilinmeyen seçenek: ${flag}`, 2);
    }

    if (type && type !== "f" && type !== "d") return fail(ctx, "-type f (dosya) ya da d (dizin) olmalı", 2);

    const matcher = pattern ? new RegExp(segmentRegExp(pattern).source, ignoreCase ? "i" : "") : null;

    let code = 0;

    for (const start of starts) {

        const root = abs(ctx, start);

        if (!ctx.fs.exists(root)) { ctx.err.line(`find: '${start}': ${MESSAGE.notFound}`, "err"); code = 1; continue; }

        for (const item of ctx.fs.walk(root)) {

            if (item.depth > maxDepth) continue;

            if (type === "f" && item.type !== "file") continue;

            if (type === "d" && item.type !== "dir") continue;

            if (matcher && !matcher.test(item.name)) continue;

            const rest = item.path.slice(root.length);

            ctx.out.line(`${start.endsWith("/") ? start.slice(0, -1) : start}${rest}` || start, item.type === "dir" ? "dir" : "out");
        }
    }

    return code;
}

function pwd(ctx) { ctx.out.line(ctx.cwd); return 0; }

function cd(ctx) {

    if (ctx.args.length > 1) return fail(ctx, "çok fazla bağımsız değişken", 2);

    let target = ctx.args[0] ?? "~";

    if (target === "-") {

        if (!ctx.env.OLDPWD) return fail(ctx, "OLDPWD ayarlı değil");

        target = ctx.env.OLDPWD;

        ctx.out.line(target);
    }

    const path = abs(ctx, target);

    const stat = ctx.fs.stat(path);

    if (!stat) return fail(ctx, `${ctx.args[0]}: ${MESSAGE.notFound}`);

    if (stat.type !== "dir") return fail(ctx, `${ctx.args[0]}: Bir dizin değil`);

    ctx.shell.setCwd(path);

    return 0;
}

// ----------------------------------------------------------
// Dosyalar
// ----------------------------------------------------------

function cat(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "n", long: { number: "n" } });

    if (optionError(ctx, parsed)) return 2;

    const inputs = readInputs(ctx, parsed.rest);

    if (!inputs) return needInput(ctx);

    let number = 0;

    for (const input of inputs) {

        if (!parsed.flags.has("n")) { ctx.out.write(input.text); continue; }

        for (const line of lines(input.text)) { number += 1; ctx.out.line(`${String(number).padStart(6)}  ${line}`); }
    }

    return inputs.failed ? 1 : 0;
}

function touch(ctx) {

    if (!ctx.args.length) return usage(ctx);

    let code = 0;

    for (const path of ctx.args) {

        try { ctx.fs.touch(abs(ctx, path)); } catch (error) { ctx.err.line(`touch: ${path}: ${error.message.replace(/^.*?: /, "")}`, "err"); code = 1; }
    }

    return code;
}

function mkdir(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "pv", long: { parents: "p" } });

    if (optionError(ctx, parsed)) return 2;

    if (!parsed.rest.length) return usage(ctx);

    let code = 0;

    for (const path of parsed.rest) {

        try { ctx.fs.mkdir(abs(ctx, path), { parents: parsed.flags.has("p") }); } catch (error) { ctx.err.line(`mkdir: '${path}': ${error.message.replace(/^.*?: /, "")}`, "err"); code = 1; }
    }

    return code;
}

function rmdir(ctx) {

    if (!ctx.args.length) return usage(ctx);

    let code = 0;

    for (const path of ctx.args) {

        const full = abs(ctx, path);

        try {

            if (!ctx.fs.isDir(full)) throw new VFSError(ctx.fs.exists(full) ? "ENOTDIR" : "ENOENT", path);

            ctx.fs.remove(full);

        } catch (error) { ctx.err.line(`rmdir: '${path}': ${error.message.replace(/^.*?: /, "")}`, "err"); code = 1; }
    }

    return code;
}

function rm(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "rRfvi", long: { recursive: "r", force: "f", verbose: "v" } });

    if (optionError(ctx, parsed)) return 2;

    if (!parsed.rest.length) return parsed.flags.has("f") ? 0 : usage(ctx);

    const recursive = parsed.flags.has("r") || parsed.flags.has("R");

    let code = 0;

    for (const path of parsed.rest) {

        const full = abs(ctx, path);

        if (full === "/" || full === HOME || ctx.cwd === full || ctx.cwd.startsWith(`${full}/`)) {

            ctx.err.line(`rm: '${path}' silinemez${full === "/" || full === HOME ? " (ana dizin)" : " (içindesin; önce cd .. yap)"}. Her şeyi sıfırlamak için: devcore sifirla --evet`, "err");

            code = 1;

            continue;
        }

        const stat = ctx.fs.stat(full);

        if (!stat) { if (!parsed.flags.has("f")) { ctx.err.line(`rm: '${path}': ${MESSAGE.notFound}`, "err"); code = 1; } continue; }

        if (stat.type === "dir" && !recursive) { ctx.err.line(`rm: '${path}': bir dizin (silmek için -r kullan)`, "err"); code = 1; continue; }

        try {

            ctx.fs.remove(full, { recursive });

            if (parsed.flags.has("v")) ctx.out.line(`'${path}' silindi`, "info");

        } catch (error) { ctx.err.line(`rm: '${path}': ${error.message.replace(/^.*?: /, "")}`, "err"); code = 1; }
    }

    return code;
}

/** cp and mv share the "into a directory" rules. */
function transfer(ctx, move) {

    const parsed = parseOptions(ctx.args, { bool: "rRfv", long: { recursive: "r", force: "f", verbose: "v" } });

    if (optionError(ctx, parsed)) return 2;

    const operands = parsed.rest;

    if (operands.length < 2) return usage(ctx);

    const destArg = operands.at(-1);

    const sources = operands.slice(0, -1);

    const dest = abs(ctx, destArg);

    const destIsDir = ctx.fs.isDir(dest);

    if (sources.length > 1 && !destIsDir) return fail(ctx, `'${destArg}' bir dizin değil`);

    const recursive = parsed.flags.has("r") || parsed.flags.has("R");

    let code = 0;

    for (const source of sources) {

        const from = abs(ctx, source);

        const to = destIsDir ? joinPath(dest, baseName(from)) : dest;

        try {

            if (!ctx.fs.exists(from)) throw new VFSError("ENOENT", source);

            if (from === "/" || from === HOME) throw new VFSError("EINVAL", source);

            if (ctx.fs.exists(to) && !parsed.flags.has("f") && to !== from) {

                if (ctx.fs.isDir(to) || ctx.fs.isDir(from)) throw new VFSError("EEXIST", destArg);

                ctx.fs.remove(to);
            }

            if (move) ctx.fs.rename(from, to);
            else ctx.fs.copy(from, to, { recursive });

            if (parsed.flags.has("v")) ctx.out.line(`'${source}' -> '${destIsDir ? joinPath(destArg, baseName(from)) : destArg}'`, "info");

        } catch (error) {

            const reason = error.code === "EISDIR" && !move ? `'${source}' bir dizin (kopyalamak için -r kullan)` : error.message.replace(/^.*?: /, "");

            ctx.err.line(`${ctx.name}: ${error.code === "EISDIR" ? "" : `'${source}': `}${reason}`.replace(": '", ": '"), "err");

            code = 1;
        }
    }

    if (move && code === 0 && !ctx.fs.isDir(ctx.cwd)) ctx.shell.setCwd(HOME);

    return code;
}

function stat(ctx) {

    if (!ctx.args.length) return usage(ctx);

    let code = 0;

    for (const path of ctx.args) {

        const item = ctx.fs.stat(abs(ctx, path));

        if (!item) { ctx.err.line(`stat: '${path}': ${MESSAGE.notFound}`, "err"); code = 1; continue; }

        ctx.out.line(`  Dosya: ${path}`);
        ctx.out.line(`    Tür: ${item.type === "dir" ? "dizin" : item.binary ? "ikili dosya" : "metin dosyası"}`);
        ctx.out.line(`  Boyut: ${item.type === "dir" ? `${item.size} öğe` : `${item.size} bayt (${humanSize(item.size)})`}`);
        ctx.out.line(`  Yol:   ${item.path}`);
        ctx.out.line(` Değişti: ${formatDate(new Date(item.mtime), "%F %T")}`);
    }

    return code;
}

function sizeOf(fs, path) {

    return fs.walk(path).reduce((sum, item) => sum + item.size, 0);
}

function du(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "hs", long: { "human-readable": "h", summarize: "s" } });

    if (optionError(ctx, parsed)) return 2;

    const show = size => (parsed.flags.has("h") ? humanSize(size) : String(size));

    let code = 0;

    for (const path of parsed.rest.length ? parsed.rest : ["."]) {

        const full = abs(ctx, path);

        if (!ctx.fs.exists(full)) { ctx.err.line(`du: '${path}': ${MESSAGE.notFound}`, "err"); code = 1; continue; }

        if (!parsed.flags.has("s")) {

            const dirs = ctx.fs.walk(full).filter(item => item.type === "dir").reverse();

            for (const dir of dirs) if (dir.path !== full) ctx.out.line(`${show(sizeOf(ctx.fs, dir.path)).padStart(7)}  ${path === "." ? "." : path.replace(/\/$/, "")}${dir.path.slice(full.length)}`);
        }

        ctx.out.line(`${show(sizeOf(ctx.fs, full)).padStart(7)}  ${path}`);
    }

    return code;
}

function df(ctx) {

    const used = ctx.fs.usage();

    ctx.out.line("Sanal disk (bu cihazda saklanır)", "info");
    ctx.out.line(`  Kullanılan: ${humanSize(used.chars)} / ${humanSize(LIMITS.totalChars)}   (${Math.round((used.chars / LIMITS.totalChars) * 100)}%)`);
    ctx.out.line(`  Dosya: ${used.files}   Dizin: ${used.dirs - 1}   (en çok ${LIMITS.nodes} öğe)`);

    return 0;
}

const basenameCmd = ctx => { if (!ctx.args.length) return usage(ctx); ctx.out.line(baseName(ctx.args[0]).replace(new RegExp(`${(ctx.args[1] ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), "") || baseName(ctx.args[0])); return 0; };

const dirnameCmd = ctx => { if (!ctx.args.length) return usage(ctx); ctx.out.line(ctx.args[0].includes("/") ? dirName(normalizePath(ctx.args[0], "/")) : "."); return 0; };

// ----------------------------------------------------------
// Metin
// ----------------------------------------------------------

function unescapeText(text) {

    return text.replace(/\\(n|t|r|\\|0)/g, (match, key) => ({ n: "\n", t: "\t", r: "\r", "\\": "\\", 0: "\0" })[key]);
}

function echo(ctx) {

    let args = ctx.args;

    let newline = true;

    let escapes = false;

    while (args[0] && /^-[neE]+$/.test(args[0])) {

        if (args[0].includes("n")) newline = false;
        if (args[0].includes("e")) escapes = true;

        args = args.slice(1);
    }

    const text = args.join(" ");

    ctx.out.write(escapes ? unescapeText(text) : text);

    if (newline) ctx.out.write("\n");

    return 0;
}

function printf(ctx) {

    if (!ctx.args.length) return usage(ctx);

    const [format, ...values] = ctx.args;

    let index = 0;

    const render = () => unescapeText(format).replace(/%(%|s|d|i|f|x)/g, (match, kind) => {

        if (kind === "%") return "%";

        const value = values[index++] ?? "";

        if (kind === "d" || kind === "i") return String(parseInt(value, 10) || 0);

        if (kind === "f") return String(parseFloat(value) || 0);

        if (kind === "x") return (parseInt(value, 10) || 0).toString(16);

        return value;
    });

    let guard = 0;

    do { ctx.out.write(render()); guard += 1; } while (index < values.length && index > 0 && guard < 200);

    return 0;
}

function headTail(ctx, tail) {

    const parsed = parseOptions(ctx.args, { value: "n", numeric: "n", long: { lines: "n" } });

    if (optionError(ctx, parsed)) return 2;

    const count = Math.max(0, parseInt(parsed.values.n ?? "10", 10));

    if (!Number.isFinite(count)) return fail(ctx, `geçersiz satır sayısı: ${parsed.values.n}`, 2);

    const inputs = readInputs(ctx, parsed.rest);

    if (!inputs) return needInput(ctx);

    inputs.forEach((input, index) => {

        if (inputs.length > 1) ctx.out.line(`${index ? "\n" : ""}==> ${input.name} <==`, "info");

        const all = lines(input.text);

        for (const line of tail ? all.slice(Math.max(0, all.length - count)) : all.slice(0, count)) ctx.out.line(line);
    });

    return inputs.failed ? 1 : 0;
}

function wc(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "lwcm" });

    if (optionError(ctx, parsed)) return 2;

    const inputs = readInputs(ctx, parsed.rest);

    if (!inputs) return needInput(ctx);

    const any = ["l", "w", "c", "m"].some(letter => parsed.flags.has(letter));

    const want = { l: !any || parsed.flags.has("l"), w: !any || parsed.flags.has("w"), c: !any || parsed.flags.has("c") || parsed.flags.has("m") };

    const total = { l: 0, w: 0, c: 0 };

    const row = (counts, name) => [want.l ? String(counts.l).padStart(6) : "", want.w ? String(counts.w).padStart(6) : "", want.c ? String(counts.c).padStart(6) : "", name === "-" ? "" : name].filter(Boolean).join(" ");

    for (const input of inputs) {

        const counts = { l: (input.text.match(/\n/g) ?? []).length, w: input.text.split(/\s+/).filter(Boolean).length, c: input.text.length };

        total.l += counts.l; total.w += counts.w; total.c += counts.c;

        ctx.out.line(row(counts, input.name));
    }

    if (inputs.length > 1) ctx.out.line(row(total, "toplam"));

    return inputs.failed ? 1 : 0;
}

function grep(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "invrRclwFEHhs", long: { "ignore-case": "i", "line-number": "n", "invert-match": "v", recursive: "r", count: "c", "files-with-matches": "l", "word-regexp": "w", "fixed-strings": "F" } });

    if (optionError(ctx, parsed)) return 2;

    const { flags } = parsed;

    const [pattern, ...paths] = parsed.rest;

    if (pattern === undefined) return usage(ctx);

    let source = flags.has("F") ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pattern;

    if (flags.has("w")) source = `\\b(?:${source})\\b`;

    let matcher;

    try { matcher = new RegExp(source, flags.has("i") ? "gi" : "g"); } catch { return fail(ctx, `geçersiz desen: ${pattern}`, 2); }

    const recursive = flags.has("r") || flags.has("R");

    const sources = [];

    let code = 1;

    let problem = false;

    const addFile = (path, shown) => {

        try {

            const { data, binary } = ctx.fs.read(path);

            if (!binary) sources.push({ name: shown, text: data });

        } catch (error) { ctx.err.line(`grep: ${shown}: ${error.message.replace(/^.*?: /, "")}`, "err"); problem = true; }
    };

    if (!paths.length && !recursive) {

        if (ctx.stdin === null) return needInput(ctx);

        sources.push({ name: "(girdi)", text: ctx.stdin });

    } else {

        for (const path of paths.length ? paths : ["."]) {

            const full = abs(ctx, path);

            const item = ctx.fs.stat(full);

            if (!item) { if (!flags.has("s")) ctx.err.line(`grep: ${path}: ${MESSAGE.notFound}`, "err"); problem = true; continue; }

            if (item.type === "dir") {

                if (!recursive) { ctx.err.line(`grep: ${path}: bir dizin (içinde aramak için -r kullan)`, "err"); problem = true; continue; }

                for (const file of ctx.fs.files(full)) addFile(file, path === "." ? `.${file.slice(full.length)}` : `${path.replace(/\/$/, "")}${file.slice(full.length)}`);

            } else addFile(full, path);
        }
    }

    const withName = (sources.length > 1 || recursive) && !flags.has("h");

    for (const { name, text } of sources) {

        let count = 0;

        lines(text).forEach((line, index) => {

            matcher.lastIndex = 0;

            const hit = matcher.test(line);

            if (hit === flags.has("v")) return;

            count += 1;

            code = 0;

            if (flags.has("c") || flags.has("l")) return;

            if (withName) ctx.out.write(`${name}:`, "info");

            if (flags.has("n")) ctx.out.write(`${index + 1}:`, "info");

            if (ctx.out.sink && !flags.has("v")) {

                let last = 0;

                matcher.lastIndex = 0;

                for (let match = matcher.exec(line); match; match = matcher.exec(line)) {

                    if (match[0] === "") { matcher.lastIndex += 1; continue; }

                    ctx.out.write(line.slice(last, match.index));
                    ctx.out.write(match[0], "hl");

                    last = match.index + match[0].length;
                }

                ctx.out.write(`${line.slice(last)}\n`);

            } else ctx.out.line(line);
        });

        if (flags.has("c")) ctx.out.line(`${withName ? `${name}:` : ""}${count}`);

        if (flags.has("l") && count) ctx.out.line(name);
    }

    return problem && code !== 0 ? 2 : code;
}

function sort(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "rnuf", long: { reverse: "r", numeric: "n", unique: "u" } });

    if (optionError(ctx, parsed)) return 2;

    const inputs = readInputs(ctx, parsed.rest);

    if (!inputs) return needInput(ctx);

    let all = inputs.flatMap(input => lines(input.text));

    const key = line => (parsed.flags.has("f") ? plain(line) : line);

    all.sort(parsed.flags.has("n")
        ? (a, b) => (parseFloat(a) || 0) - (parseFloat(b) || 0) || a.localeCompare(b, "tr")
        : (a, b) => key(a).localeCompare(key(b), "tr"));

    if (parsed.flags.has("u")) all = all.filter((line, index) => index === 0 || key(line) !== key(all[index - 1]));

    if (parsed.flags.has("r")) all.reverse();

    for (const line of all) ctx.out.line(line);

    return inputs.failed ? 1 : 0;
}

function uniq(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "cdi" });

    if (optionError(ctx, parsed)) return 2;

    const inputs = readInputs(ctx, parsed.rest.slice(0, 1));

    if (!inputs) return needInput(ctx);

    const groups = [];

    for (const line of lines(inputs[0].text)) {

        const same = text => (parsed.flags.has("i") ? plain(text) === plain(line) : text === line);

        if (groups.length && same(groups.at(-1).line)) groups.at(-1).count += 1;
        else groups.push({ line, count: 1 });
    }

    for (const group of groups) {

        if (parsed.flags.has("d") && group.count < 2) continue;

        ctx.out.line(parsed.flags.has("c") ? `${String(group.count).padStart(6)} ${group.line}` : group.line);
    }

    return 0;
}

function rangeList(spec) {

    const picks = new Set();

    for (const part of String(spec).split(",")) {

        const match = part.match(/^(\d*)-(\d*)$/);

        if (match) {

            const from = Number(match[1] || 1);

            const to = Number(match[2] || 1000);

            for (let n = from; n <= to && n < 2000; n += 1) picks.add(n);

        } else if (/^\d+$/.test(part)) picks.add(Number(part));
        else return null;
    }

    return picks;
}

function cut(ctx) {

    const parsed = parseOptions(ctx.args, { value: "dfc" });

    if (optionError(ctx, parsed)) return 2;

    const delimiter = parsed.values.d ?? "\t";

    const picks = rangeList(parsed.values.f ?? parsed.values.c ?? "");

    if (!picks) return fail(ctx, "-f ya da -c ile alan ver (örn. -f1,3)", 2);

    const inputs = readInputs(ctx, parsed.rest);

    if (!inputs) return needInput(ctx);

    for (const input of inputs) {

        for (const line of lines(input.text)) {

            if (parsed.values.c !== undefined) ctx.out.line([...line].filter((char, index) => picks.has(index + 1)).join(""));
            else if (!line.includes(delimiter)) ctx.out.line(line);
            else ctx.out.line(line.split(delimiter).filter((field, index) => picks.has(index + 1)).join(delimiter));
        }
    }

    return 0;
}

function sed(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "in", value: "e" });

    if (optionError(ctx, parsed)) return 2;

    const rest = [...parsed.rest];

    const expression = parsed.values.e ?? rest.shift();

    if (!expression) return usage(ctx);

    const delimiter = expression[1];

    if (expression[0] !== "s" || !delimiter || /[\w\s\\]/.test(delimiter)) return fail(ctx, "yalnızca s/eski/yeni/ biçimi destekleniyor", 2);

    const parts = [];

    let current = "";

    for (let i = 2; i < expression.length; i += 1) {

        if (expression[i] === "\\" && expression[i + 1] === delimiter) { current += delimiter; i += 1; continue; }

        if (expression[i] === "\\") { current += expression[i] + (expression[i + 1] ?? ""); i += 1; continue; }

        if (expression[i] === delimiter) { parts.push(current); current = ""; continue; }

        current += expression[i];
    }

    parts.push(current);

    const [find, replacement = "", modifiers = ""] = parts;

    let matcher;

    try { matcher = new RegExp(find, `${modifiers.includes("g") ? "g" : ""}${modifiers.includes("i") ? "i" : ""}`); } catch { return fail(ctx, `geçersiz desen: ${find}`, 2); }

    const withGroups = replacement.replace(/\$/g, "$$$$").replace(/\\&/g, "\u0000").replace(/&/g, "$$&").replace(/\u0000/g, "&").replace(/\\(\d)/g, "$$$1").replace(/\\n/g, "\n").replace(/\\t/g, "\t");

    const convert = text => lines(text).map(line => line.replace(matcher, withGroups)).join("\n") + (text.endsWith("\n") || text === "" ? "\n" : "");

    if (parsed.flags.has("i")) {

        if (!rest.length) return fail(ctx, "-i için dosya adı gerekli", 2);

        let code = 0;

        for (const path of rest) {

            try { ctx.fs.write(abs(ctx, path), convert(ctx.fs.readText(abs(ctx, path)))); } catch (error) { ctx.err.line(`sed: ${path}: ${error.message.replace(/^.*?: /, "")}`, "err"); code = 1; }
        }

        return code;
    }

    const inputs = readInputs(ctx, rest);

    if (!inputs) return needInput(ctx);

    for (const input of inputs) ctx.out.write(convert(input.text));

    return inputs.failed ? 1 : 0;
}

function seq(ctx) {

    const numbers = ctx.args.map(Number);

    if (!numbers.length || numbers.length > 3 || numbers.some(Number.isNaN)) return usage(ctx);

    const [first, step, last] = numbers.length === 1 ? [1, 1, numbers[0]] : numbers.length === 2 ? [numbers[0], 1, numbers[1]] : numbers;

    if (step === 0) return fail(ctx, "adım sıfır olamaz", 2);

    let count = 0;

    for (let n = first; step > 0 ? n <= last : n >= last; n += step) { ctx.out.line(String(n)); count += 1; if (count >= 5000) break; }

    return 0;
}

function tee(ctx) {

    const parsed = parseOptions(ctx.args, { bool: "a" });

    if (optionError(ctx, parsed)) return 2;

    const text = ctx.stdin ?? "";

    ctx.out.write(text);

    let code = 0;

    for (const path of parsed.rest) {

        try { ctx.fs.write(abs(ctx, path), text, { append: parsed.flags.has("a") }); } catch (error) { ctx.err.line(`tee: ${path}: ${error.message.replace(/^.*?: /, "")}`, "err"); code = 1; }
    }

    return code;
}

function diff(ctx) {

    if (ctx.args.length !== 2) return usage(ctx);

    const inputs = readInputs(ctx, ctx.args);

    if (!inputs || inputs.failed) return 2;

    const [a, b] = inputs;

    if (a.text === b.text) return 0;

    ctx.out.line(`--- ${a.name}`, "info");
    ctx.out.line(`+++ ${b.name}`, "info");

    for (const item of unifiedDiff(a.text, b.text)) ctx.out.line(`${item.op === "@" ? "" : item.op}${item.text}`, item.op === "+" ? "ok" : item.op === "-" ? "err" : item.op === "@" ? "info" : "out");

    return 1;
}

// ----------------------------------------------------------
// Kabuk
// ----------------------------------------------------------

function env(ctx) {

    for (const key of Object.keys(ctx.env).sort()) ctx.out.line(`${key}=${ctx.env[key]}`);

    return 0;
}

function exportCmd(ctx) {

    if (!ctx.args.length) { for (const key of Object.keys(ctx.env).sort()) ctx.out.line(`export ${key}="${ctx.env[key]}"`); return 0; }

    let code = 0;

    for (const item of ctx.args) {

        const eq = item.indexOf("=");

        const name = eq === -1 ? item : item.slice(0, eq);

        if (!/^[A-Za-z_]\w*$/.test(name)) { ctx.err.line(`export: '${item}': geçersiz değişken adı`, "err"); code = 1; continue; }

        if (eq !== -1) ctx.env[name] = item.slice(eq + 1);
        else if (!(name in ctx.env)) ctx.env[name] = "";
    }

    return code;
}

function unset(ctx) {

    for (const name of ctx.args) delete ctx.env[name];

    return 0;
}

function alias(ctx) {

    const aliases = ctx.shell.aliases;

    if (!ctx.args.length) { for (const key of Object.keys(aliases).sort()) ctx.out.line(`alias ${key}='${aliases[key]}'`); return 0; }

    let code = 0;

    for (const item of ctx.args) {

        const eq = item.indexOf("=");

        if (eq === -1) {

            if (Object.hasOwn(aliases, item)) ctx.out.line(`alias ${item}='${aliases[item]}'`);
            else { ctx.err.line(`alias: ${item}: bulunamadı`, "err"); code = 1; }

            continue;
        }

        const name = item.slice(0, eq);

        if (!/^[\w.-]+$/.test(name)) { ctx.err.line(`alias: '${name}': geçersiz ad`, "err"); code = 1; continue; }

        aliases[name] = item.slice(eq + 1);
    }

    return code;
}

function unalias(ctx) {

    for (const name of ctx.args) delete ctx.shell.aliases[name];

    return 0;
}

function which(ctx, registry) {

    if (!ctx.args.length) return usage(ctx);

    let code = 0;

    for (const name of ctx.args) {

        if (Object.hasOwn(ctx.shell.aliases, name)) ctx.out.line(`${name}: kısayol → ${ctx.shell.aliases[name]}`);
        else if (registry.has(name)) ctx.out.line(`${name}: yerleşik komut${INFO.get(SYNONYMS[name] ?? name) ? ` (${INFO.get(SYNONYMS[name] ?? name).label})` : ""}`);
        else { ctx.out.line(`${name}: bulunamadı`, "err"); code = 1; }
    }

    return code;
}

function date(ctx) {

    const format = ctx.args.find(arg => arg.startsWith("+"));

    ctx.out.line(formatDate(new Date(), format ? format.slice(1) : undefined));

    return 0;
}

async function sleep(ctx) {

    const seconds = Number(ctx.args[0]);

    if (!Number.isFinite(seconds) || seconds < 0) return usage(ctx);

    await new Promise((resolve, reject) => {

        const timer = setTimeout(resolve, Math.min(seconds, 30) * 1000);

        ctx.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(Object.assign(new Error("durduruldu"), { code: "ABORTED" })); }, { once: true });
    });

    return 0;
}

function undo(ctx) {

    if (ctx.shell.undo()) { ctx.out.line("Son değişiklik geri alındı.", "ok"); return 0; }

    ctx.out.line("Geri alınacak bir şey yok.", "info");

    return 1;
}

function devcore(ctx) {

    const [sub, ...rest] = ctx.args;

    const host = ctx.host;

    if (!sub || sub === "durum" || sub === "status") {

        const mode = host.getMode?.() ?? { mode: "standard", reason: "" };

        ctx.out.line("Lotus DevCore", "info");
        ctx.out.line(`  Mod:     ${mode.mode === "ai" ? "AI Mod" : "Standart Mod"}${mode.reason ? `  (${mode.reason})` : ""}`);
        ctx.out.line(`  Tercih:  ${mode.preference ?? "otomatik"}   (devcore mod ai | standart | otomatik)`);
        ctx.out.line(`  Disk:    ${humanSize(ctx.fs.usage().chars)} kullanılıyor`);
        ctx.out.line("  Not:     Bu gerçek bir işletim sistemi kabuğu değil; bu cihazda saklanan sanal bir disk üzerinde çalışır.");

        return 0;
    }

    if (sub === "mod") {

        const value = (rest[0] ?? "").toLowerCase();

        const map = { ai: "ai", standart: "standard", standard: "standard", oto: "auto", otomatik: "auto", auto: "auto" };

        if (!map[value]) return fail(ctx, "devcore mod ai | standart | otomatik", 2);

        host.setPreference?.(map[value]);

        const mode = host.getMode?.();

        ctx.out.line(`Mod tercihi: ${value}.${mode ? ` Şu an: ${mode.mode === "ai" ? "AI Mod" : "Standart Mod"}${mode.reason ? ` (${mode.reason})` : ""}` : ""}`, "ok");

        return 0;
    }

    if (sub === "sifirla" || sub === "sıfırla") {

        if (rest[0] !== "--evet") { ctx.err.line("Bu, sanal diskteki TÜM dosyaları siler ve örnek dosyalarla yeniden başlatır.\nOnaylamak için:  devcore sifirla --evet", "err"); return 1; }

        ctx.shell.checkpoint();

        ctx.fs.restore(JSON.stringify(seedDisk(new VFS()).toJSON()));

        ctx.shell.setCwd(HOME);

        ctx.out.line("Disk sıfırlandı. (undo ile geri alabilirsin.)", "ok");

        return 0;
    }

    return fail(ctx, `bilinmeyen alt komut: ${sub}`, 2);
}

// ----------------------------------------------------------
// Yardım
// ----------------------------------------------------------

/** Words → commands whose name, label or summary mention them, best first. */
export function searchCommands(query, limit = 8) {

    const words = plain(query).split(/\s+/).filter(word => word.length > 1);

    if (!words.length) return [];

    return COMMAND_INFO
        .map(item => {

            const haystack = plain(`${item.name} ${item.label} ${item.summary} ${item.group}`);

            const name = plain(item.name);

            let score = 0;

            for (const word of words) {

                if (name === word) score += 6;
                else if (name.startsWith(word)) score += 4;
                else if (haystack.includes(word)) score += 2;
                else if (word.length > 4 && haystack.split(/\s+/).some(token => distance(token, word, 1) <= 1)) score += 1;
            }

            return { item, score };
        })
        .filter(entry => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
        .slice(0, limit)
        .map(entry => entry.item);
}

function help(ctx, registry) {

    const topic = ctx.args[0];

    if (!topic) {

        ctx.out.line("Lotus DevCore komutları", "info");

        for (const group of GROUPS) {

            ctx.out.line(`\n${group}`, "info");

            for (const item of COMMAND_INFO.filter(entry => entry.group === group)) ctx.out.line(`  ${item.name.padEnd(9)} ${item.label}`);
        }

        ctx.out.line("\nİpuçları", "info");
        ctx.out.line("  Tab           komutu / dosya adını tamamlar");
        ctx.out.line("  ↑ ↓           önceki komutlar");
        ctx.out.line("  help komut    ayrıntı ve örnekler");
        ctx.out.line("  apropos kelime  ne yapacağını anlatarak komut bul (örn. apropos boyut)");
        ctx.out.line("  ? cümle       AI Mod'da kendi cümlenle sor (örn. ? js dosyalarını say)");

        return 0;
    }

    const name = SYNONYMS[topic] ?? topic;

    const item = INFO.get(name);

    if (!item) {

        if (UNSUPPORTED[topic]) { ctx.out.line(UNSUPPORTED[topic]); return 0; }

        const found = searchCommands(ctx.args.join(" "), 5);

        ctx.out.line(`'${topic}' diye bir komut yok.${found.length ? " Şunlar işine yarayabilir:" : ""}`);

        for (const entry of found) ctx.out.line(`  ${entry.name.padEnd(9)} ${entry.summary}`);

        return found.length ? 0 : 1;
    }

    ctx.out.line(`${item.name} — ${item.label}`, "info");
    ctx.out.line(`  ${item.summary}`);
    ctx.out.line(`\n  Kullanım:  ${item.usage}`);

    const flagLines = Object.entries(item.flags);

    if (flagLines.length) { ctx.out.line("\n  Seçenekler:"); for (const [letter, text] of flagLines) ctx.out.line(`    -${letter}  ${text}`); }

    if (item.examples.length) { ctx.out.line("\n  Örnekler:"); for (const example of item.examples) ctx.out.line(`    ${example}`); }

    if (item.related.length) ctx.out.line(`\n  Alternatifler / ilgili: ${item.related.join(", ")}`);

    void registry;

    return 0;
}

function apropos(ctx) {

    if (!ctx.args.length) return usage(ctx);

    const found = searchCommands(ctx.args.join(" "), 10);

    if (!found.length) { ctx.out.line("Eşleşen komut bulunamadı. help yazarak hepsini görebilirsin."); return 1; }

    for (const item of found) ctx.out.line(`${item.name.padEnd(10)} ${item.summary}`);

    return 0;
}

function history(ctx) {

    if (ctx.args.includes("-c")) { ctx.host.clearHistory?.(); return 0; }

    const list = ctx.host.getHistory?.() ?? [];

    list.forEach((line, index) => ctx.out.line(`${String(index + 1).padStart(4)}  ${line}`));

    return 0;
}

// ----------------------------------------------------------
// The registry
// ----------------------------------------------------------

const unsupported = (name, text) => ({
    run(ctx) { ctx.out.line(text, "warn"); ctx.out.line("İstersen  ? ve ne yapmak istediğini yaz; uygun bir yolu birlikte bulalım.", "info"); return 127; },
    hidden: true,
    name
});

/**
 * @param {object[]} [extra]  more command tables ({ name: run })
 * @returns {Map<string, { run: Function, name: string }>}
 */
export function createCommands(...extraTables) {

    const registry = new Map();

    const own = {
        pwd, cd, ls, tree, find, cat, touch, mkdir, rmdir, rm,
        cp: ctx => transfer(ctx, false), mv: ctx => transfer(ctx, true),
        stat, du, df, basename: basenameCmd, dirname: dirnameCmd,
        echo, printf, head: ctx => headTail(ctx, false), tail: ctx => headTail(ctx, true), wc, grep, sort, uniq, cut, sed, seq, tee, diff,
        env, export: exportCmd, unset, alias, unalias,
        which: ctx => which(ctx, registry),
        date, sleep, undo, devcore, apropos, history,
        help: ctx => help(ctx, registry),
        whoami: ctx => { ctx.out.line(ctx.env.USER); return 0; },
        hostname: ctx => { ctx.out.line(ctx.env.HOSTNAME); return 0; },
        uname: ctx => { ctx.out.line(ctx.args.includes("-a") ? "DevCore 1.0 Lotus-AI web-sanal tarayici" : "DevCore"); return 0; },
        clear: ctx => { ctx.host.clear?.(); return 0; },
        exit: ctx => { ctx.host.close?.(); return 0; },
        true: () => 0,
        false: () => 1
    };

    for (const [name, run] of Object.entries(own)) registry.set(name, { name, run });

    for (const table of extraTables) for (const [name, run] of Object.entries(table)) registry.set(name, { name, run });

    for (const [alias, target] of Object.entries(SYNONYMS)) if (registry.has(target) && !registry.has(alias)) registry.set(alias, { ...registry.get(target), name: alias });

    for (const [name, text] of Object.entries(UNSUPPORTED)) if (!registry.has(name)) registry.set(name, unsupported(name, text));

    return registry;
}

/** The names of the commands that really do something (not the stubs that only explain what is missing). */
export function realCommandNames(registry) {

    return new Set([...registry].filter(([, entry]) => !entry.hidden).map(([name]) => name));
}

export { hasGlob, seedDisk };

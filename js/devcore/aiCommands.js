/**
 * ==========================================================
 * Lotus AI - DevCore: yapay zekâ komutları (ai, acikla, duzelt, yaz, oner, analiz)
 * ==========================================================
 * AI Mode: the person says what they want in their own words and the model PROPOSES — commands,
 * code changes, an explanation. Nothing it proposes runs or changes a file without a click, except
 * read-only commands when "güvenli komutları kendiliğinden çalıştır" is on, and "read-only" is
 * decided by our own check (hints.js riskOf), never by the model.
 *
 * Standard Mode (no key / no connection): the same commands still answer with what works offline —
 * a command search, a code outline, the project check — and say what AI Mode would add.
 *
 * What the terminal shows as a card (js/devcore/terminal.js):
 *   answer     { text }                                  markdown text from the model
 *   proposal   { request, explanation, steps[], suggest } commands to run: Çalıştır / tek tek / Yok say
 *   changes    { message, changes[], dir }               code changes with +/− lines: Uygula / Yok say
 *   notice     { kind: "ai-off", reason, canOpenKeys }   why AI is not available
 * Without a card sink (a pipe, $(…)) the same content is printed as plain lines.
 * ==========================================================
 */

import { normalizePath, baseName, dirName, joinPath, extOf, HOME, prettyPath } from "./vfs.js";
import { INFO } from "./commandInfo.js";
import { labelFor, riskOf, offlineHint } from "./hints.js";
import { searchCommands, realCommandNames } from "./commands.js";
import { analyzeProject, renderReport, projectDigest, outlineCode, defaultSyntaxCheck } from "./projectCheck.js";
import { workshopSelection, runCheck } from "./devCommands.js";
import { commandPrompt, parseCommandReply, canAutoRun, errorPrompt, parseErrorReply, analysisPrompt, labelPrompt, parseLabelReply, suggestPrompt, codePrompt, writePrompt, AI_UNAVAILABLE } from "./aiPolicy.js";
import { parseAssistReply } from "../sandbox/assist.js";

const abs = (ctx, path) => normalizePath(path, ctx.cwd);

const fail = (ctx, message, code = 1) => { ctx.err.line(`${ctx.name}: ${message}`, "err"); return code; };

const reason = error => error?.message ?? String(error);

export const CARD_TYPES = ["answer", "proposal", "changes", "notice"];

// ----------------------------------------------------------
// Talking to the model
// ----------------------------------------------------------

/**
 * @returns {Promise<{ text: string } | { unavailable: string }>}  throws only when the person stopped it (code "ABORTED")
 */
async function askModel(ctx, prompt, { timeoutMs = 60_000 } = {}) {

    const mode = ctx.host.getMode?.() ?? { mode: "standard", reason: "AI bağlı değil" };

    if (mode.mode !== "ai" || !ctx.host.ai?.complete) return { unavailable: mode.mode === "ai" ? "AI bağlı değil" : mode.reason };

    let text;

    try {

        text = await ctx.host.ai.complete(prompt.system, prompt.user, { signal: ctx.signal, timeoutMs });

    } catch (error) {

        if (error?.code === "ABORTED" || ctx.signal?.aborted) throw Object.assign(new Error("durduruldu"), { code: "ABORTED" });

        return { unavailable: reason(error) };
    }

    return text ? { text } : { unavailable: "yanıt alınamadı (anahtar, kota ya da bağlantı sorunu olabilir)" };
}

const noKey = why => /anahtar/i.test(why);

/** Says why the AI did not answer and what still works. */
function explainOff(ctx, why) {

    ctx.out.line(`AI Mod kapalı: ${why}.`, "warn");
    ctx.out.line("Standart Mod'dasın: komutlar, Tab tamamlama, öneriler, kontrol ve help çevrimdışı çalışır.", "info");

    ctx.out.card("notice", { kind: "ai-off", reason: why, canOpenKeys: noKey(why) });

    if (!ctx.out.sink?.card) ctx.out.line(AI_UNAVAILABLE, "info");
}

/** A model answer as markdown text (a card in the terminal, plain lines elsewhere). */
function showAnswer(ctx, text) {

    const clean = String(text ?? "").trim();

    if (!clean) return;

    if (ctx.out.sink?.card) { ctx.out.card("answer", { text: clean }); return; }

    for (const line of clean.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").split("\n")) ctx.out.line(line);
}

/** Steps with what the person needs to decide: a label, the risk and the reasons. */
function describeSteps(ctx, steps) {

    const names = realCommandNames(ctx.shell.commands);

    return steps.map(step => {

        const label = labelFor(step.command, { aliases: ctx.shell.aliases, names, fs: ctx.fs, cwd: ctx.cwd });

        return { command: step.command, why: step.why, label: label.chip, flags: label.parts.flatMap(part => part.flags), risk: label.risk.level, reasons: label.risk.reasons };
    });
}

/** Shows proposed commands: a card with buttons, or numbered lines when there is no card. */
function showProposal(ctx, { request = "", explanation = "", steps, suggest = false, dropped = [] }) {

    const described = describeSteps(ctx, steps);

    if (ctx.out.sink?.card) {

        ctx.out.card("proposal", { request, explanation, steps: described, suggest, dropped });

        return;
    }

    if (explanation) ctx.out.line(explanation);

    described.forEach((step, index) => ctx.out.line(`${index + 1}. ${step.command}${step.why ? `   # ${step.why}` : ""}`, step.risk === "danger" ? "err" : "out"));
}

/** Runs the steps one after another, stopping at the first failure. */
async function runSteps(ctx, steps) {

    let code = 0;

    for (const step of steps) {

        if (ctx.signal?.aborted) return 130;

        ctx.out.line(`▶ ${step.command}`, "info");

        const result = await ctx.shell.run(step.command, { out: ctx.out, err: ctx.err, signal: ctx.signal });

        code = result.code;

        if (code !== 0) break;
    }

    return code;
}

// ----------------------------------------------------------
// ai / ?   natural language → commands
// ----------------------------------------------------------

async function ai(ctx) {

    const request = ctx.args.join(" ").trim();

    if (!request) {

        ctx.err.line("kullanım: ai <ne yapmak istediğini yaz>   (kısaca:  ? <istek>)", "err");
        ctx.out.line("Örnekler:  ? js dosyalarını say   ·   ? en büyük dosya hangisi   ·   ? index.html'i yedekle", "info");

        return 2;
    }

    const names = realCommandNames(ctx.shell.commands);

    const last = ctx.host.getLast?.() ?? null;

    const answer = await askModel(ctx, commandPrompt({ request, cwd: ctx.cwd, fs: ctx.fs, names, history: ctx.host.getHistory?.() ?? [], lastOutput: last?.output ?? "" }));

    if (answer.unavailable) {

        // the offline part: find commands by the words of the request
        const found = searchCommands(request, 5);

        if (found.length) {

            ctx.out.line("İsteğine uyan komutlar:", "info");

            for (const item of found) ctx.out.line(`  ${item.name.padEnd(9)} ${item.summary}`);

            ctx.out.line("Ayrıntı için:  help <komut>", "info");

        } else ctx.out.line("Bu isteğe uyan bir komut bulamadım.", "info");

        explainOff(ctx, answer.unavailable);

        return 1;
    }

    const reply = parseCommandReply(answer.text, { names, aliases: ctx.shell.aliases });

    if (!reply.steps.length) {

        showAnswer(ctx, reply.explanation || "Bunu bir komuta çeviremedim. Biraz daha ayrıntılı anlatır mısın?");

        if (reply.dropped.length) ctx.out.line("(Önerilen komutlar bu terminalde bulunmadığı için gösterilmedi.)", "info");

        return 0;
    }

    const setting = ctx.host.getSetting?.("autoRunSafe") ?? true;

    if (canAutoRun(reply.steps, { setting, fs: ctx.fs, cwd: ctx.cwd, aliases: ctx.shell.aliases, names })) {

        if (reply.explanation) ctx.out.line(reply.explanation, "info");

        return runSteps(ctx, reply.steps);
    }

    showProposal(ctx, { request, explanation: reply.explanation, steps: reply.steps, dropped: reply.dropped });

    return 0;
}

// ----------------------------------------------------------
// acikla   explain a file, a command line, or the last error
// ----------------------------------------------------------

/** Every part of a command line in plain words (offline); the unknown ones may go to the model. */
async function explainLine(ctx, line) {

    const names = realCommandNames(ctx.shell.commands);

    const label = labelFor(line, { aliases: ctx.shell.aliases, names, fs: ctx.fs, cwd: ctx.cwd });

    if (label.error) { ctx.out.line(`Bu satır tam değil: ${label.error}`, "warn"); return 1; }

    let unknownPart = false;

    for (const part of label.parts) {

        if (part.redirect) { ctx.out.line(`  ${part.name}  ${part.label}`); continue; }

        if (part.unknown || part.code) unknownPart = true;

        ctx.out.line(`  ${(part.name || "·").padEnd(9)} ${part.label}${part.flags.length ? ` — ${part.flags.join(", ")}` : ""}`, part.unknown ? "warn" : "out");

        if (part.detail) ctx.out.line(`            ${part.detail}`, "info");
    }

    const risk = label.risk;

    ctx.out.line(risk.level === "safe" ? "Bu satır yalnızca bakar, hiçbir şeyi değiştirmez." : `Dikkat: ${risk.reasons.join("; ") || "bir şeyi değiştirir"}.`, risk.level === "danger" ? "err" : "info");

    if (unknownPart) {

        const answer = await askModel(ctx, labelPrompt(line), { timeoutMs: 20_000 });

        const parsed = answer.text ? parseLabelReply(answer.text) : null;

        if (parsed) ctx.out.line(`AI: ${parsed.label} — ${parsed.detail}`, "info");
        else if (answer.unavailable) ctx.out.line("Bilinmeyen kısım için AI Mod gerekir.", "info");
    }

    return 0;
}

async function explainFile(ctx, arg, full) {

    const { data, binary } = ctx.fs.read(full);

    if (binary) return fail(ctx, `${arg}: ikili dosya`);

    const name = baseName(full);

    const mode = ctx.host.getMode?.() ?? { mode: "standard" };

    const outline = outlineCode(name, data);

    const selection = workshopSelection(ctx.fs, full);

    const files = selection.pieces;

    const answer = mode.mode === "ai" ? await askModel(ctx, codePrompt({ action: "explain", files, focus: name })) : { unavailable: mode.reason };

    if (answer.text) {

        showAnswer(ctx, answer.text);

        return 0;
    }

    // offline: an outline of what is in the file
    for (const line of outline) ctx.out.line(line);

    ctx.out.line("", "out");
    ctx.out.line(mode.mode === "ai" && answer.unavailable ? `(AI şu an yanıt vermedi: ${answer.unavailable})` : "AI Mod'da bu kodu adım adım, sade bir dille de anlatırım.", "info");

    return 0;
}

async function acikla(ctx) {

    const rest = ctx.args.join(" ").trim();

    // nothing given: the last command that failed (or ran)
    if (!rest) {

        const last = ctx.host.getLast?.();

        if (!last) { ctx.err.line("kullanım: acikla <dosya | komut satırı>   — ya da bir komut hata verdikten sonra tek başına: acikla", "err"); return 2; }

        return explainFailure(ctx, last);
    }

    const full = abs(ctx, ctx.args[0]);

    if (ctx.args.length === 1 && ctx.fs.isFile(full)) return explainFile(ctx, ctx.args[0], full);

    if (ctx.args.length === 1 && ctx.fs.isDir(full)) return analiz(ctx);

    if (ctx.args.length === 1 && INFO.has(ctx.args[0])) return (await ctx.shell.run(`help ${ctx.args[0]}`, { out: ctx.out, err: ctx.err, signal: ctx.signal })).code;

    return explainLine(ctx, rest);
}

/** Why did the last command fail? Offline hint first; AI Mode explains in depth and may propose a fix. */
async function explainFailure(ctx, last) {

    const names = realCommandNames(ctx.shell.commands);

    ctx.out.line(`Son komut: ${last.line}`, "info");

    if (last.code === 0) ctx.out.line("Bu komut hatasız çalışmış.", "ok");

    const hint = offlineHint(last.line, { code: last.code, notFound: last.notFound, syntax: last.syntax }, last.output ?? "", { names, history: ctx.host.getHistory?.() ?? [], fs: ctx.fs, cwd: ctx.cwd });

    if (hint) ctx.out.line(hint, "out");

    if (last.code === 0) return 0;

    const answer = await askModel(ctx, errorPrompt({ line: last.line, output: last.output ?? "", code: last.code, cwd: ctx.cwd, fs: ctx.fs, names }));

    if (answer.unavailable) {

        if (!hint) ctx.out.line("Bu hatayı çevrimdışı açıklayamadım.", "info");

        ctx.out.line(`(AI Mod'da hatayı ayrıntılı açıklar ve düzeltme önerir — şu an kapalı: ${answer.unavailable}.)`, "info");

        return 0;
    }

    const reply = parseErrorReply(answer.text, { names, aliases: ctx.shell.aliases });

    if (reply.explanation) { ctx.out.line("", "out"); showAnswer(ctx, reply.explanation); }

    if (reply.steps.length) showProposal(ctx, { request: last.line, explanation: "Düzeltme önerisi:", steps: reply.steps });

    return 0;
}

// ----------------------------------------------------------
// duzelt / yaz   code changes as a card
// ----------------------------------------------------------

/** What the card needs: the answer turned into per-file changes (with +/− counts). */
function showChanges(ctx, { text, files, dir }) {

    const reply = parseAssistReply(text, files);

    if (ctx.out.sink?.card) {

        ctx.out.card("changes", { message: reply.message, changes: reply.changes, dir });

        return reply.changes.length;
    }

    if (reply.message) showAnswer(ctx, reply.message);

    for (const change of reply.changes) ctx.out.line(`${change.status === "new" ? "yeni  " : "değişti"} ${change.name}  +${change.added} −${change.removed}`, "info");

    if (reply.changes.length) ctx.out.line("(Değişiklikleri uygulamak için komutu doğrudan terminalde yaz.)", "info");

    return reply.changes.length;
}

/** Writes the accepted changes to the disk; one undo point first. Returns the names written. */
export function applyChangeSet({ fs, shell, dir, changes }) {

    if (!changes.length) return [];

    shell.checkpoint();

    const written = [];

    for (const change of changes) {

        try { fs.write(joinPath(dir, change.name), change.code); written.push(change.name); } catch { /* a bad name or a full disk: the rest still go */ }
    }

    return written;
}

/** The errors of running a script, as text for the model. */
async function consoleReport(ctx, name, code) {

    if (!ctx.host.runJs || !/^(js|mjs)$/.test(extOf(name))) return "";

    const lines = [];

    await ctx.host.runJs({ code, name, cwd: ctx.cwd, timeoutMs: 3000, signal: ctx.signal, onLine: (level, text) => { if (level === "error" || level === "warn") lines.push(`${level === "error" ? "HATA" : "UYARI"}: ${text}`); } });

    return lines.join("\n").slice(0, 1500);
}

async function duzelt(ctx) {

    const [target, ...words] = ctx.args;

    if (!target) { ctx.err.line("kullanım: duzelt <dosya> [ne düzeltilsin]", "err"); return 2; }

    const full = abs(ctx, target);

    if (!ctx.fs.isFile(full)) return fail(ctx, `${target}: ${ctx.fs.exists(full) ? "bir dizin" : "Böyle bir dosya yok"}`);

    if (ctx.fs.read(full).binary) return fail(ctx, `${target}: ikili dosya`);

    const mode = ctx.host.getMode?.() ?? { mode: "standard", reason: "AI bağlı değil" };

    const selection = workshopSelection(ctx.fs, full);

    const name = baseName(full);

    // offline: the project check on this file is what can be said without a model
    const report = await analyzeProject(ctx.fs, full, { checkJs: ctx.host.checkJs ?? (async source => defaultSyntaxCheck(source)) });

    const issueText = renderReport(report, { onlyIssues: true }).map(row => row.text).join("\n");

    if (mode.mode !== "ai") {

        ctx.out.line(`${name} için çevrimdışı kontrol:`, "info");

        for (const row of renderReport(report, { onlyIssues: true })) ctx.out.line(row.text, row.kind);

        ctx.out.line(`AI Mod'da (${mode.reason ? `şu an kapalı: ${mode.reason}` : "şu an kapalı"}) bu hataları senin yerine düzeltir, sen onaylarsın.`, "info");

        return report.issues.some(item => item.level === "error") ? 1 : 0;
    }

    const request = words.join(" ").trim();

    const logs = await consoleReport(ctx, name, ctx.fs.readText(full));

    const prompt = codePrompt({ action: request ? "custom" : "fix", files: selection.pieces, focus: name, request, report: [issueText, logs].filter(Boolean).join("\n") });

    const answer = await askModel(ctx, prompt, { timeoutMs: 90_000 });

    if (answer.unavailable) { explainOff(ctx, answer.unavailable); return 1; }

    const count = showChanges(ctx, { text: answer.text, files: selection.pieces, dir: selection.dir });

    if (!count) ctx.out.line("Değiştirilecek bir şey bulunmadı.", "info");

    return 0;
}

async function yaz(ctx) {

    const request = ctx.args.join(" ").trim();

    if (!request) { ctx.err.line("kullanım: yaz <ne yazılsın>   örn.  yaz bir hesap makinesi sayfası", "err"); return 2; }

    const mode = ctx.host.getMode?.() ?? { mode: "standard", reason: "AI bağlı değil" };

    if (mode.mode !== "ai") {

        ctx.out.line("Kod yazmak için AI Mod gerekir. Kendin yazmak istersen:  edit index.html  (Kod Atölyesi açılır, canlı önizleme ile)", "info");

        explainOff(ctx, mode.reason);

        return 1;
    }

    const selection = workshopSelection(ctx.fs, ctx.cwd);

    const answer = await askModel(ctx, writePrompt({ request, files: selection.pieces, focus: selection.focus }), { timeoutMs: 120_000 });

    if (answer.unavailable) { explainOff(ctx, answer.unavailable); return 1; }

    const count = showChanges(ctx, { text: answer.text, files: selection.pieces, dir: ctx.cwd });

    if (!count) ctx.out.line("Yazılacak bir dosya çıkmadı. İsteği biraz daha ayrıntılı anlatmayı dene.", "info");

    return 0;
}

// ----------------------------------------------------------
// oner   what could I do now?
// ----------------------------------------------------------

/** Offline suggestions from what is in the folder. */
export function offlineSuggestions({ fs, cwd, report = null }) {

    const out = [];

    const entries = fs.isDir(cwd) ? fs.list(cwd) : [];

    const files = entries.filter(entry => entry.type === "file");

    const html = files.find(entry => /^index\.html?$/i.test(entry.name)) ?? files.find(entry => /\.html?$/i.test(entry.name));

    const script = files.find(entry => /\.m?js$/i.test(entry.name));

    const errors = report?.issues?.filter(item => item.level === "error").length ?? 0;

    if (errors) out.push({ command: "kontrol", why: `${errors} hata var; yerlerini gösterir` });

    if (html) out.push({ command: `open ${html.name}`, why: "Sayfayı Kod Atölyesi'nde önizle" });

    if (script && !html) out.push({ command: `node ${script.name}`, why: "Betiği çalıştır" });

    if (html || script) out.push({ command: `edit ${(html ?? script).name}`, why: "Düzenle ve sonucu anında gör" });

    if (!html && !script) {

        out.push({ command: "edit index.html", why: "Yeni bir sayfa yazmaya başla" });
        out.push({ command: "cd ornek", why: "Örnek projeye geç" });
    }

    if (files.length || entries.some(entry => entry.type === "dir")) out.push({ command: "analiz", why: "Bu klasörün özetini çıkar" });

    out.push({ command: "tree", why: "Klasör yapısını gör" });

    if (cwd === HOME) out.push({ command: "help", why: "Tüm komutları listele" });

    return out.filter((item, index) => out.findIndex(other => other.command === item.command) === index).slice(0, 4);
}

async function oner(ctx) {

    const names = realCommandNames(ctx.shell.commands);

    const report = ctx.fs.isDir(ctx.cwd) && ctx.fs.files(ctx.cwd).length ? await analyzeProject(ctx.fs, ctx.cwd, { checkJs: ctx.host.checkJs ?? (async source => defaultSyntaxCheck(source)) }) : null;

    const answer = await askModel(ctx, suggestPrompt({ cwd: ctx.cwd, fs: ctx.fs, history: ctx.host.getHistory?.() ?? [], report: report ? `${report.issues.length} sorun` : "", names }), { timeoutMs: 30_000 });

    let steps = answer.text ? parseCommandReply(answer.text, { names, aliases: ctx.shell.aliases }).steps : [];

    const offline = !steps.length;

    if (offline) steps = offlineSuggestions({ fs: ctx.fs, cwd: ctx.cwd, report });

    ctx.out.line(offline ? `${prettyPath(ctx.cwd)} için öneriler (çevrimdışı):` : `${prettyPath(ctx.cwd)} için öneriler:`, "info");

    showProposal(ctx, { steps, suggest: true });

    return 0;
}

// ----------------------------------------------------------
// analiz   the project overview (offline report + AI summary in AI Mode)
// ----------------------------------------------------------

async function analiz(ctx) {

    const parsed = ctx.args.filter(arg => !arg.startsWith("-"));

    const target = parsed[0] ?? ".";

    const question = parsed.slice(1).join(" ");

    const report = await runCheck(ctx, target);

    if (!report) return 1;

    for (const row of renderReport(report)) ctx.out.line(row.text, row.kind);

    const mode = ctx.host.getMode?.() ?? { mode: "standard", reason: "AI bağlı değil" };

    if (mode.mode !== "ai") {

        ctx.out.line("AI Mod'da projenin ne yaptığını, risklerini ve sıradaki adımları da anlatırım.", "info");

        return 0;
    }

    const digest = projectDigest(ctx.fs, abs(ctx, target), report);

    const answer = await askModel(ctx, analysisPrompt({ digest, request: question }), { timeoutMs: 90_000 });

    if (answer.unavailable) { ctx.out.line(`(AI özeti alınamadı: ${answer.unavailable})`, "info"); return 0; }

    ctx.out.line("", "out");

    showAnswer(ctx, answer.text);

    return 0;
}

/** The commands of this file, ready for createCommands(). */
export const aiCommands = { ai, acikla, duzelt, yaz, oner, analiz };

export { dirName };

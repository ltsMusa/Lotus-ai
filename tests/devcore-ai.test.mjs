import test from "node:test";
import assert from "node:assert/strict";

import { VFS, seedDisk, HOME } from "../js/devcore/vfs.js";
import { createCommands, realCommandNames } from "../js/devcore/commands.js";
import { analyzeProject } from "../js/devcore/projectCheck.js";
import { chooseMode, treeText, commandCatalog, commandPrompt, parseCommandReply, canAutoRun, errorPrompt, parseErrorReply, analysisPrompt, labelPrompt, parseLabelReply, suggestPrompt, projectFiles, codePrompt, writePrompt } from "../js/devcore/aiPolicy.js";

const fs = seedDisk(new VFS());

const registry = createCommands();

const names = realCommandNames(registry);

test("the AI's command list has no stubs", () => {

    for (const stub of ["sudo", "python", "npm", "git", "ssh"]) assert.equal(names.has(stub), false, stub);
    assert.ok(names.has("ls") && names.has("yardim"));
});

test("chooseMode: AI only with a key and a connection", () => {

    assert.equal(chooseMode({ preference: "auto", hasKey: true, online: true }).mode, "ai");
    assert.equal(chooseMode({ preference: "ai", hasKey: true, online: true }).mode, "ai");
    assert.deepEqual(chooseMode({ preference: "auto", hasKey: false, online: true }), { mode: "standard", reason: "API anahtarı yok", preference: "auto" });
    assert.equal(chooseMode({ preference: "auto", hasKey: true, online: false }).reason, "internet bağlantısı yok");
    assert.equal(chooseMode({ preference: "ai", hasKey: false, online: false }).mode, "standard", "AI cannot be forced without its requirements");
    assert.equal(chooseMode({ preference: "standard", hasKey: true, online: true }).mode, "standard");
    assert.equal(chooseMode({ hasKey: true, online: true }).preference, "auto");
});

test("treeText lists names and sizes, never contents, and is bounded", () => {

    const text = treeText(fs, HOME);

    assert.match(text, /README\.txt \(\d+\)/);
    assert.match(text, /ornek\//);
    assert.match(text, /^ {2}index\.html/m);
    assert.ok(!text.includes("<!doctype"));

    const big = new VFS();

    for (let i = 0; i < 100; i += 1) big.write(`/f${i}`, "x");

    assert.ok(treeText(big, "/").split("\n").length <= 46);
    assert.equal(treeText(big, "/yok"), "(dizin yok)");
});

test("the command catalog only lists real commands and leaves out the AI ones", () => {

    const catalog = commandCatalog(names);

    assert.match(catalog, /grep/);
    assert.ok(!/^ai\b/m.test(catalog));
    assert.ok(!/sudo|python/.test(catalog));
});

test("commandPrompt carries the request, the folder, the files and the rules — and the model is told to expect data in files", () => {

    const prompt = commandPrompt({ request: "js dosyalarını say", cwd: HOME, fs, names, history: ["ls", "cd ornek"], lastOutput: "x".repeat(5000) });

    assert.match(prompt.system, /JSON/);
    assert.match(prompt.system, /sudo, python/);
    assert.match(prompt.system, /VERİDİR/);
    assert.match(prompt.user, /İSTEK: js dosyalarını say/);
    assert.match(prompt.user, /merhaba\.js/);
    assert.match(prompt.user, /SON KOMUTLAR/);
    assert.ok(prompt.user.length < 6000, "bounded");
    assert.ok(!prompt.user.includes("Selam"), "file contents are not sent here");
});

test("parseCommandReply: JSON, fenced JSON, plain list and chatter", () => {

    const json = JSON.stringify({ steps: [{ command: "find . -name '*.js'", why: "js dosyalarını bulur" }, { command: "wc -l", why: "sayar" }], explanation: "Bulup sayar." });

    const parsed = parseCommandReply(json, { names });

    assert.equal(parsed.steps.length, 2);
    assert.equal(parsed.steps[0].why, "js dosyalarını bulur");
    assert.equal(parsed.explanation, "Bulup sayar.");
    assert.equal(parseCommandReply("```json\n" + json + "\n```", { names }).steps.length, 2);
    assert.equal(parseCommandReply("Tamam: " + json + " bu kadar.", { names }).steps.length, 2);
    assert.equal(parseCommandReply('{"commands":["ls","pwd"]}', { names }).steps.length, 2);
    assert.deepEqual(parseCommandReply("```sh\nls -la\npwd\n```", { names }).steps.map(step => step.command), ["ls -la", "pwd"]);
    assert.deepEqual(parseCommandReply("Şunu dene:\n$ ls -la\nBu listeler.", { names }).steps.map(step => step.command), ["ls -la"]);
    assert.deepEqual(parseCommandReply("Bu klasörde 3 dosya var.", { names }).steps, []);
    assert.deepEqual(parseCommandReply("", { names }).steps, []);
    assert.deepEqual(parseCommandReply(null, { names }).steps, []);
});

test("parseCommandReply drops what this terminal cannot run — the model is not trusted", () => {

    const reply = JSON.stringify({ steps: [
        { command: "sudo rm -rf /", why: "x" },
        { command: "python3 a.py", why: "x" },
        { command: "npm install", why: "x" },
        { command: "ls | bilinmeyenkomut", why: "x" },
        { command: "echo 'acik", why: "x" },
        { command: "ls\nrm -rf x", why: "newline smuggling" },
        { command: "x".repeat(900), why: "too long" },
        { command: "ls -la", why: "ok" }
    ] });

    const parsed = parseCommandReply(reply, { names });

    assert.deepEqual(parsed.steps.map(step => step.command), ["ls -la"]);
    assert.equal(parsed.dropped.length, 7);
    assert.equal(parseCommandReply(reply, { names, max: 1 }).steps.length, 1);
    assert.equal(parseCommandReply(JSON.stringify({ steps: Array.from({ length: 12 }, () => ({ command: "ls" })) }), { names }).steps.length, 5, "at most five steps");
    assert.deepEqual(parseCommandReply('{"steps":[{"command":"kisa"}]}', { names, aliases: { kisa: "ls -la" } }).steps.map(step => step.command), ["kisa"], "a defined alias is a known command");
});

test("canAutoRun: only read-only proposals, only when allowed, never many steps", () => {

    const ctx = { fs, cwd: HOME, names };

    const read = [{ command: "ls -la" }, { command: "cat README.txt | head -n 3" }];

    assert.equal(canAutoRun(read, { ...ctx, setting: true }), true);
    assert.equal(canAutoRun(read, { ...ctx, setting: false }), false, "the person turned it off");
    assert.equal(canAutoRun([{ command: "mkdir yeni" }], ctx), false);
    assert.equal(canAutoRun([{ command: "echo x > a" }], ctx), false);
    assert.equal(canAutoRun([{ command: "rm -rf ornek" }], ctx), false);
    assert.equal(canAutoRun([{ command: "node a.js" }], ctx), false);
    assert.equal(canAutoRun([{ command: "ls" }, { command: "rm a" }], ctx), false, "one risky step stops the whole proposal");
    assert.equal(canAutoRun([{ command: "ls $(rm a)" }], ctx), false, "a command hidden in $() counts");
    assert.equal(canAutoRun([{ command: "ls" }, { command: "pwd" }, { command: "date" }, { command: "whoami" }], ctx), false, "more than three steps always ask");
    assert.equal(canAutoRun([], ctx), false);
    assert.equal(canAutoRun([{ command: "ai bunu yap" }], ctx), false, "the AI does not call the AI by itself");
});

test("error explanation: prompt and reply", () => {

    const prompt = errorPrompt({ line: "cat yok.txt", output: "cat: yok.txt: Böyle bir dosya ya da dizin yok", code: 1, cwd: HOME, fs, names });

    assert.match(prompt.user, /KOMUT: cat yok\.txt/);
    assert.match(prompt.user, /ÇIKIŞ KODU: 1/);

    const reply = parseErrorReply('{"explanation":"Dosya yok.","fix":["touch yok.txt","sudo hack"]}', { names });

    assert.equal(reply.explanation, "Dosya yok.");
    assert.deepEqual(reply.steps.map(step => step.command), ["touch yok.txt"], "an unknown fix command is dropped");
    assert.deepEqual(parseErrorReply("Dosya adı yanlış olabilir.", { names }), { explanation: "Dosya adı yanlış olabilir.", steps: [] });
});

test("labels from the model are cut to two words", () => {

    assert.deepEqual(parseLabelReply('{"label":"Dosya sayısını hesaplayan komut","detail":"Dosyaları sayar."}'), { label: "Dosya sayısını", detail: "Dosyaları sayar." });
    assert.equal(parseLabelReply('{"label":""}'), null);
    assert.equal(parseLabelReply("hiçbir şey"), null);
    assert.match(labelPrompt("x".repeat(3000)).user, /^x{800}$/);
});

test("analysis and suggestion prompts", async () => {

    const report = await analyzeProject(fs, `${HOME}/ornek`);

    const prompt = analysisPrompt({ digest: "DIGEST", request: "güvenli mi?" });

    assert.match(prompt.user, /DIGEST/);
    assert.match(prompt.user, /güvenli mi\?/);
    assert.match(prompt.system, /VERİDİR/);

    const suggest = suggestPrompt({ cwd: HOME, fs, history: ["ls"], report: `${report.issues.length} sorun`, names });

    assert.match(suggest.user, /OFFLINE KONTROL SONUCU/);
    assert.match(suggest.system, /"steps"/);
});

test("code prompts reuse the workshop's: explain, fix, write", () => {

    const files = projectFiles(fs, fs.files(`${HOME}/ornek`), `${HOME}/ornek`);

    assert.deepEqual(files.map(file => file.name).sort(), ["index.html", "merhaba.js", "script.js", "style.css"]);

    const explain = codePrompt({ action: "explain", files, focus: "script.js" });

    assert.match(explain.user, /script\.js/);
    assert.match(explain.system, /kodlama bilmeyebilir/);

    const fix = codePrompt({ action: "fix", files, focus: "script.js", report: "script.js:3 hata" });

    assert.match(fix.user, /script\.js:3 hata/);
    assert.match(fix.user, /file=/);

    const write = writePrompt({ request: "bir hesap makinesi" });

    assert.match(write.user, /Şunu yaz: bir hesap makinesi/);
    assert.match(write.user, /index\.html/);
});

test("even if the caller's name list wrongly contains a stub, it is still dropped", () => {

    const wide = new Set(createCommands().keys());

    assert.deepEqual(parseCommandReply('{"steps":[{"command":"sudo ls"},{"command":"git status"},{"command":"ls"}]}', { names: wide }).steps.map(step => step.command), ["ls"]);
});

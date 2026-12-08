import test from "node:test";
import assert from "node:assert/strict";

import { VFS, seedDisk, HOME } from "../js/devcore/vfs.js";
import { createCommands } from "../js/devcore/commands.js";
import { INFO, COMMAND_INFO } from "../js/devcore/commandInfo.js";
import { inspectInput, labelFor, riskOf, suggest, complete, didYouMean, isNaturalLanguage, looksLikeCode, alternativesFor, offlineHint } from "../js/devcore/hints.js";

const fs = seedDisk(new VFS());

fs.write(`${HOME}/notlar.txt`, "x");
fs.mkdir(`${HOME}/notlar-eski`);
fs.write(`${HOME}/Büyük Dosya.txt`, "y");

const names = new Set(createCommands().keys());

const ctx = { names, fs, cwd: HOME, history: [], aliases: {} };

test("inspectInput: current word, finished words, operators and quotes", () => {

    assert.deepEqual(inspectInput("ls -l").words, ["ls"]);
    assert.equal(inspectInput("ls -l").current, "-l");
    assert.equal(inspectInput("ls ").current, "");
    assert.equal(inspectInput("ls ").endsWithSpace, true);
    assert.equal(inspectInput("cat a | gr").current, "gr");
    assert.deepEqual(inspectInput("cat a | gr").words, []);
    assert.equal(inspectInput("cat a | gr").before, "cat a | ");
    assert.equal(inspectInput("echo 'a | b' x").words[1], "'a | b'");
    assert.equal(inspectInput("echo \"acik").quoted, true);
    assert.equal(inspectInput("ls && ca").current, "ca");
});

test("labels: one or two words, per command, with the switches in plain words", () => {

    const ls = labelFor("ls -la", ctx);

    assert.equal(ls.chip, "listele");
    assert.deepEqual(ls.parts[0].flags, ["ayrıntılı", "gizliler dahil"], "in the order typed");

    const pipe = labelFor("cat notlar.txt | sort | uniq", ctx);

    assert.equal(pipe.chip, `${INFO.get("cat").label} → ${INFO.get("sort").label} → ${INFO.get("uniq").label}`);
    assert.equal(labelFor("echo hi > a.txt", ctx).parts.at(-1).label, "dosyaya yaz");
    assert.equal(labelFor("echo hi >> a.txt", ctx).parts.at(-1).label, "dosyaya ekle");
    assert.equal(labelFor("X=3", ctx).parts[0].label, "değişken ata");
    assert.equal(labelFor("find . -name '*.js'", ctx).parts[0].flags[0], "ada göre");
    assert.equal(labelFor("", ctx).chip, "");

    for (const item of COMMAND_INFO) assert.equal(labelFor(item.name, ctx).parts[0].label, item.label, item.name);
});

test("labels: aliases, synonyms, unsupported tools and code", () => {

    assert.match(labelFor("kisa", { ...ctx, aliases: { kisa: "ls -la" } }).parts[0].detail, /kısayol/);
    assert.equal(labelFor("dir", ctx).chip, "listele");
    assert.equal(labelFor("sudo ls", ctx).parts[0].label, "bu terminalde yok");
    assert.equal(labelFor("lss", ctx).unknown, "lss");
    assert.equal(labelFor("lss", ctx).chip, "bilinmeyen komut");
    assert.equal(labelFor("console.log(1)", ctx).chip, "JavaScript kodu");
    assert.equal(labelFor("const a = 5;", ctx).chip, "JavaScript kodu");
    assert.equal(labelFor("<h1>Merhaba</h1>", ctx).chip, "HTML kodu");
    assert.equal(looksLikeCode("ls -la", names), null);
    assert.equal(labelFor("echo 'acik", ctx).error !== null, true, "an unfinished quote is not a crash");
});

test("risk: reading is safe, writing changes, deleting is danger", () => {

    assert.equal(riskOf("ls -la", ctx).level, "safe");
    assert.equal(riskOf("cat notlar.txt | grep x | sort", ctx).level, "safe");
    assert.equal(riskOf("cd ornek && pwd", ctx).level, "safe");
    assert.equal(riskOf("mkdir yeni", ctx).level, "change");
    assert.equal(riskOf("echo x > yeni.txt", ctx).level, "change");
    assert.match(riskOf("echo x > notlar.txt", ctx).reasons.join(" "), /üzerine yazar/);
    assert.equal(riskOf("rm notlar.txt", ctx).level, "danger");
    assert.equal(riskOf("rm -rf *", ctx).level, "danger");
    assert.equal(riskOf("ls; rm x", ctx).level, "danger");
    assert.equal(riskOf("devcore sifirla --evet", ctx).level, "danger");
    assert.equal(riskOf("node a.js", ctx).level, "change");
    assert.equal(riskOf("curl https://x.y", ctx).level, "change");
    assert.equal(riskOf("sed -i s/a/b/ f", ctx).level, "change");
    assert.equal(riskOf("ls $(rm x)", ctx).level, "danger", "a command inside $() still counts");
    assert.equal(riskOf("echo 'acik", ctx).level, "change", "what cannot be read is not safe");
    assert.equal(riskOf("bilinmeyen", { ...ctx }).level, "change");
    assert.equal(riskOf("kisa", { ...ctx, aliases: { kisa: "rm -r ornek" } }).level, "danger", "an alias is looked through");
    assert.equal(riskOf("ll", { ...ctx }).level, "safe", "a synonym is looked through");
});

test("suggestions: command prefix, ranked by history, with labels", () => {

    const result = suggest("gr", ctx);

    assert.equal(result[0].text, "grep");
    assert.equal(result[0].insert, "grep ");
    assert.equal(result[0].label, INFO.get("grep").label);

    const used = suggest("c", { ...ctx, history: ["cd ornek", "cd ..", "cd ornek"] });

    assert.equal(used[0].text, "cd", "the most used command comes first");

    assert.ok(suggest("sil", ctx).some(item => item.text === "rm"), "a Turkish word finds the command by its description");
    assert.ok(suggest("lss", ctx).some(item => item.text === "ls"), "a typo still suggests the real command");
    assert.ok(suggest("cat a | gr", ctx)[0].insert.startsWith("cat a | grep"));
    assert.deepEqual(suggest("", ctx), []);
});

test("suggestions: alternatives appear when a whole command is typed", () => {

    const result = suggest("cat", ctx);

    assert.ok(result.some(item => item.kind === "alternative" && item.text === "head"));
    assert.equal(alternativesFor("cat notlar.txt", ctx)[0].insert.endsWith(" notlar.txt"), true);
});

test("suggestions: switches with meaning, paths, subcommands, examples", () => {

    const flags = suggest("ls -", ctx);

    assert.ok(flags.some(item => item.text === "-l" && item.label === "ayrıntılı"));
    assert.equal(flags.find(item => item.text === "-l").insert, "ls -l ");
    assert.equal(suggest("ls -l", ctx).find(item => item.text === "-a").insert, "ls -la ");
    assert.ok(!suggest("ls -l", ctx).some(item => item.text === "-l"), "a switch already typed is not offered again");

    const paths = suggest("cat not", ctx);

    assert.deepEqual(paths.map(item => item.text), ["notlar-eski/", "notlar.txt"], "directories first");
    assert.equal(paths[1].insert, "cat notlar.txt ");
    assert.equal(paths[0].insert, "cat notlar-eski/");
    assert.deepEqual(suggest("cd or", ctx).map(item => item.text), ["ornek/"]);
    assert.deepEqual(suggest("cd not", ctx).map(item => item.text), ["notlar-eski/"], "cd only offers directories");
    assert.ok(suggest("cat Büy", ctx)[0].insert.includes("Büyük\\ Dosya.txt"), "spaces are escaped");
    assert.deepEqual(suggest("cat ornek/mer", ctx).map(item => item.text), ["ornek/merhaba.js"]);
    assert.ok(suggest("devcore m", ctx).some(item => item.text === "mod"));
    assert.ok(suggest("help gre", ctx).some(item => item.text === "grep"));
    assert.ok(suggest("grep ", ctx).some(item => item.kind === "example"));
    assert.ok(suggest("echo ", ctx).some(item => item.kind === "example"), "commands without paths show examples");
});

test("suggestions never throw and stay within the limit", () => {

    for (const line of ["", " ", "|", "ls |", "ls 'x", "cat \"", "cd /yok/yok/", "ls -- -", "echo $(", "cat ~/", "cat ../../..", "x".repeat(300)]) {

        const result = suggest(line, ctx);

        assert.ok(Array.isArray(result) && result.length <= 8, line);
    }
});

test("complete: command, unique path, common prefix, directories", () => {

    assert.equal(complete("hist", ctx).line, "history ");
    assert.equal(complete("cat not", ctx).line, "cat notlar", "common prefix first");
    assert.equal(complete("cat notlar.", ctx).line, "cat notlar.txt ");
    assert.equal(complete("cd or", ctx).line, "cd ornek/");
    assert.equal(complete("cat ornek/mer", ctx).line, "cat ornek/merhaba.js ");
    assert.equal(complete("cat Büy", ctx).line, "cat Büyük\\ Dosya.txt ");
    assert.equal(complete("ls | gre", ctx).line, "ls | grep ");
    assert.deepEqual(complete("cat not", ctx).options.sort(), ["notlar-eski/", "notlar.txt"]);
    assert.equal(complete("cat zzz", ctx).line, "cat zzz", "nothing to complete");
    assert.equal(complete("lss", ctx).line, "ls ", "a typo is corrected");
    assert.equal(complete("help gre", ctx).line, "help grep ");
    assert.equal(complete("devcore mo", ctx).line, "devcore mod ");
    assert.equal(complete("", ctx).line, "");
});

test("didYouMean: typos, transpositions, synonyms and nothing for gibberish", () => {

    assert.equal(didYouMean("sl")[0], "ls");
    assert.equal(didYouMean("lss")[0], "ls");
    assert.equal(didYouMean("grpe")[0], "grep");
    assert.equal(didYouMean("mkidr")[0], "mkdir");
    assert.equal(didYouMean("cta")[0], "cat");
    assert.ok(didYouMean("tre").includes("tree"));
    assert.ok(didYouMean("yardm").includes("yardim") || didYouMean("yardm").includes("help"));
    assert.deepEqual(didYouMean("zzzzzzzz"), []);
    assert.deepEqual(didYouMean(""), []);
    assert.ok(didYouMean("lss").length <= 3);
});

test("isNaturalLanguage: sentences yes, commands and code no", () => {

    assert.equal(isNaturalLanguage("? js dosyalarını say", names), true);
    assert.equal(isNaturalLanguage("tüm js dosyalarını bul", names), true);
    assert.equal(isNaturalLanguage("bu klasörde ne var?", names), true);
    assert.equal(isNaturalLanguage("ls -la", names), false);
    assert.equal(isNaturalLanguage("grep ne yapar bu", names), false, "starts with a known command");
    assert.equal(isNaturalLanguage("./calistir", names), false);
    assert.equal(isNaturalLanguage("X=5", names), false);
    assert.equal(isNaturalLanguage("lss", names), false, "a single unknown word is a typo, not a sentence");
    assert.equal(isNaturalLanguage("console.log('merhaba dünya')", names), false);
    assert.equal(isNaturalLanguage("", names), false);
});

test("offlineHint: plain-language help after a failure", () => {

    assert.match(offlineHint("lss", { code: 127, notFound: "lss" }, "", { names, fs, cwd: HOME }), /ls/);
    assert.match(offlineHint("sudo x", { code: 127, notFound: "sudo" }, ""), /sudo/);
    assert.match(offlineHint("zzzzzzzz", { code: 127, notFound: "zzzzzzzz" }, ""), /help/);
    assert.match(offlineHint("echo 'a", { code: 2, syntax: "Kapanmamış tırnak" }, "", {}), /tırnağı/i);
    assert.match(offlineHint("cat nolar.txt", { code: 1 }, "cat: nolar.txt: Böyle bir dosya ya da dizin yok\n", { names, fs, cwd: HOME }), /notlar\.txt/);
    assert.match(offlineHint("rm ornek", { code: 1 }, "rm: 'ornek': bir dizin (silmek için -r kullan)\n"), /-r/);
    assert.equal(offlineHint("ls", { code: 0 }, ""), null);
    assert.equal(offlineHint("sleep 9", { code: 130, aborted: true }, ""), null);
    assert.equal(offlineHint("x", { code: 1 }, "bambaşka bir hata"), null);
});

// ----------------------------------------------------------
// Project check (offline analiz / kontrol)
// ----------------------------------------------------------

import { analyzeProject, renderReport, projectDigest } from "../js/devcore/projectCheck.js";

test("analyzeProject: the sample project is clean", async () => {

    const report = await analyzeProject(seedDisk(new VFS()), `${HOME}/ornek`);

    assert.equal(report.fileCount, 4);
    assert.deepEqual(report.issues, []);
    assert.ok(report.byType.js.count >= 2);
    assert.match(renderReport(report).map(row => row.text).join("\n"), /Sorun bulunmadı/);
});

test("analyzeProject finds the mistakes a beginner makes, with file and line", async () => {

    const disk = new VFS();

    disk.mkdir("/p");
    disk.write("/p/index.html", `<!doctype html>
<html>
<head><link rel="stylesheet" href="stil.css"></head>
<body>
<div id="kutu">
<button id="dugme">Tıkla</button>
<script src="script.js"></script>
</body>
</html>
`);
    disk.write("/p/style.css", "body { color: red;\n");
    disk.write("/p/script.js", "const a = document.getElementById('yok');\nconst b = (1 + ;\n");
    disk.write("/p/veri.json", "{ \"a\": 1, }");
    disk.write("/p/bos.txt", "");
    disk.write("/p/not.md", "bir şey\nTODO: bitir\n");

    const report = await analyzeProject(disk, "/p");

    const text = renderReport(report).map(row => row.text).join("\n");

    const messages = report.issues.map(item => `${item.file}|${item.line}|${item.message}`);

    assert.ok(messages.some(line => /index\.html\|3\|href="stil\.css" dosyası bulunamadı/.test(line)), messages.join("\n"));
    assert.ok(messages.some(line => /index\.html\|5\|<div> kapatılmamış/.test(line)));
    assert.ok(messages.some(line => /style\.css\|1\|Kapanmamış \{/.test(line)));
    assert.ok(messages.some(line => /script\.js\|.*Yazım hatası/.test(line)));
    assert.ok(messages.some(line => /script\.js\|1\|"yok" kimlikli öğe HTML'de yok/.test(line)));
    assert.ok(messages.some(line => /veri\.json.*JSON okunamıyor/.test(line)));
    assert.ok(messages.some(line => /bos\.txt.*Dosya boş/.test(line)));
    assert.equal(report.todos.length, 1);
    assert.match(text, /✗ index\.html:3/);
    assert.match(text, /Yapılacaklar \(1\)/);
    assert.ok(report.issues[0].level === "error", "errors come first");
});

test("analyzeProject: case-different file names get a pointed tip, remote links are ignored", async () => {

    const disk = new VFS();

    disk.mkdir("/p");
    disk.write("/p/index.html", `<img src="Resim.png"><a href="https://x.y/z">x</a><a href="#ust">ust</a><script src="https://cdn.x/y.js"></script>`);
    disk.write("/p/resim.png", "x");

    const report = await analyzeProject(disk, "/p");

    assert.equal(report.issues.length, 1);
    assert.match(report.issues[0].tip, /resim\.png/);
});

test("analyzeProject: inline scripts are checked with the line inside the page", async () => {

    const disk = new VFS();

    disk.write("/s.html", `<html>\n<body>\n<script>\nlet x = ;\n</script>\n</body>\n</html>\n`);

    const report = await analyzeProject(disk, "/s.html", { checkJs: () => ({ line: 2, message: "Unexpected token ';'" }) });

    assert.equal(report.issues[0].line, 4);
});

test("analyzeProject: a single file, an injected checker, limits", async () => {

    const disk = new VFS();

    disk.mkdir("/q");

    for (let i = 0; i < 12; i += 1) disk.write(`/q/f${i}.txt`, "x");

    const report = await analyzeProject(disk, "/q", { maxFiles: 5 });

    assert.equal(report.truncated, true);
    assert.equal(report.fileCount, 12);

    disk.write("/one.js", "let a = 1;");

    assert.deepEqual((await analyzeProject(disk, "/one.js")).issues, []);
});

test("projectDigest stays inside its budget and names the files", async () => {

    const disk = seedDisk(new VFS());

    const report = await analyzeProject(disk, `${HOME}/ornek`);

    const digest = projectDigest(disk, `${HOME}/ornek`, report, { maxChars: 2500 });

    assert.ok(digest.length <= 2600);
    assert.match(digest, /index\.html/);
    assert.match(digest, /--- /);
});

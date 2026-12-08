import test from "node:test";
import assert from "node:assert/strict";

import { VFS, seedDisk, HOME } from "../js/devcore/vfs.js";
import { Shell } from "../js/devcore/shell.js";
import { createCommands } from "../js/devcore/commands.js";
import { devCommands, workshopSelection, writeBack, base64ToBytes, bytesToBase64 } from "../js/devcore/devCommands.js";
import { aiCommands, applyChangeSet, offlineSuggestions } from "../js/devcore/aiCommands.js";
import { buildRunPage, usesModules } from "../js/devcore/runner.js";
import { quoteWord } from "../js/devcore/textTools.js";
import { outlineCode } from "../js/devcore/projectCheck.js";

// ----------------------------------------------------------
// A terminal-like harness with a fake host
// ----------------------------------------------------------

function setup({ mode = "standard", reason = "API anahtarı yok", reply = null, hostExtra = {}, sink = true } = {}) {

    const fs = seedDisk(new VFS());

    const calls = { workshop: [], saved: [], prints: [], ai: [] };

    let last = null;

    const host = {
        getMode: () => ({ mode, reason, preference: "auto" }),
        getHistory: () => ["ls", "cd ornek"],
        getSetting: () => true,
        getLast: () => last,
        print: (text, kind) => calls.prints.push([text, kind]),
        runJs: async ({ code, name, argv, onLine }) => {

            if (/throw/.test(code)) { onLine("error", `${name}:1  Uncaught Error: bum`); return { code: 1 }; }

            onLine("log", `calisti:${name}:${(argv ?? []).join(",")}`);

            return { code: 0 };
        },
        openWorkshop: options => { calls.workshop.push(options); return {}; },
        saveFile: async file => { calls.saved.push(file); return "download"; },
        pickFiles: async () => [{ name: "Not Defteri.txt", data: "merhaba" }, { name: "resim.png", data: "AAEC", binary: true }],
        fetchText: async url => ({ ok: true, status: 200, text: `<html>${url}</html>` }),
        readPage: async url => ({ url, text: `Sayfa metni: ${url}`, truncated: false }),
        ai: { complete: async (system, user) => { calls.ai.push({ system, user }); return typeof reply === "function" ? reply(system, user) : reply; } },
        ...hostExtra
    };

    const shell = new Shell({ fs, commands: createCommands(devCommands, aiCommands), host });

    const run = async (line, { signal } = {}) => {

        let out = "";
        let err = "";

        const cards = [];

        const io = {
            out: sink ? { write: text => { out += text; }, card: (type, data) => cards.push({ type, data }) } : { write: text => { out += text; } },
            err: { write: text => { err += text; } },
            signal
        };

        const result = await shell.run(line, io);

        last = { line, code: result.code, notFound: result.notFound, syntax: result.syntax, output: out + err };

        return { ...result, out, err, cards };
    };

    return { fs, shell, run, calls, host };
}

const json = value => JSON.stringify(value);

// ----------------------------------------------------------
// node
// ----------------------------------------------------------

test("node: a file, arguments, -e, -p, stdin, errors", async () => {

    const { run } = setup();

    assert.equal((await run("node ornek/merhaba.js a b")).out, "calisti:merhaba.js:a,b\n");
    assert.equal((await run("node -e 'console.log(1)'")).out, "calisti:eval.js:\n");
    assert.equal((await run("echo 'x' | node")).out, "calisti:girdi.js:\n");
    assert.equal((await run("js ornek/merhaba.js")).code, 0, "js is a synonym of node");
    assert.equal((await run("node yok.js")).code, 1);
    assert.equal((await run("node")).code, 2);

    const failing = await run("node -e 'throw 1'");

    assert.equal(failing.code, 1);
    assert.match(failing.err, /bum/);
});

test("node --check finds a syntax error without running", async () => {

    const { run, fs } = setup();

    fs.write(`${HOME}/kotu.js`, "let a = ;\n");

    const bad = await run("node --check kotu.js");

    assert.equal(bad.code, 1);
    assert.match(bad.err, /kotu\.js/);
    assert.match((await run("node -c ornek/merhaba.js")).out, /yazım hatası yok/);
});

test("node without a runner says so", async () => {

    const { run } = setup({ hostExtra: { runJs: undefined } });

    assert.match((await run("node -e 1")).err, /kullanılamıyor/);
});

test("node on a module explains instead of crashing", async () => {

    assert.equal(usesModules("import a from './a.js';"), true);
    assert.equal(usesModules("export const a = 1;"), true);
    assert.equal(usesModules("const x = 'import'; console.log(x)"), false);
});

// ----------------------------------------------------------
// open / edit
// ----------------------------------------------------------

test("workshopSelection: a web file brings its neighbours, a directory brings its web files", () => {

    const { fs } = setup();

    const page = workshopSelection(fs, `${HOME}/ornek/index.html`);

    assert.deepEqual(page.pieces.map(piece => piece.name).sort(), ["index.html", "merhaba.js", "script.js", "style.css"]);
    assert.equal(page.focus, "index.html");
    assert.equal(page.dir, `${HOME}/ornek`);

    const dir = workshopSelection(fs, `${HOME}/ornek`);

    assert.equal(dir.focus, "index.html");
    assert.equal(workshopSelection(fs, `${HOME}/README.txt`).pieces.length, 1, "a text file opens alone");
    assert.equal(workshopSelection(fs, `${HOME}/yok.js`).pieces.length, 0);
    assert.equal(workshopSelection(fs, `${HOME}/yeni.js`, { create: true }).pieces[0].name, "yeni.js");
});

test("open and edit hand the files to the workshop, and what comes back is saved (with undo)", async () => {

    const { run, calls, fs } = setup();

    const opened = await run("edit ornek/script.js");

    assert.equal(opened.code, 0);
    assert.equal(calls.workshop.length, 1);
    assert.equal(calls.workshop[0].focus, "script.js");

    // the workshop is closed with one file changed and one new
    const files = calls.workshop[0].pieces.map(piece => ({ ...piece }));

    files.find(file => file.name === "script.js").code = "// yeni\n";
    files.push({ name: "yeni.css", code: "a{}" });

    calls.workshop[0].onClose(files);

    assert.equal(fs.readText(`${HOME}/ornek/script.js`), "// yeni\n");
    assert.equal(fs.readText(`${HOME}/ornek/yeni.css`), "a{}");
    assert.match(calls.prints.at(-1)[0], /script\.js, yeni\.css kaydedildi/);

    await run("undo");

    assert.notEqual(fs.readText(`${HOME}/ornek/script.js`), "// yeni\n");
    assert.equal(fs.exists(`${HOME}/ornek/yeni.css`), false);
});

test("open: unchanged files write nothing, missing files are refused, new files can be edited", async () => {

    const { run, calls, fs, shell } = setup();

    await run("open ornek");

    calls.workshop[0].onClose(calls.workshop[0].pieces);

    assert.equal(shell.undoStack.length, 0, "nothing changed: no undo point");
    assert.match(calls.prints.at(-1)[0], /değişiklik yok/);
    assert.equal((await run("open yok.html")).code, 1);

    await run("edit yeni.js");

    assert.equal(calls.workshop.at(-1).pieces[0].name, "yeni.js");
    assert.equal(fs.exists(`${HOME}/yeni.js`), false, "nothing is created until the workshop returns something");
    assert.equal((await run("edit")).code, 2);
});

test("writeBack ignores a bad name and a full disk but keeps going", () => {

    const { fs, shell } = setup();

    const ctx = { fs, shell };

    const written = writeBack(ctx, HOME, [], [{ name: "a.txt", code: "1" }, { name: "x".repeat(300), code: "2" }, { name: "b.txt", code: "3" }]);

    assert.deepEqual(written, ["a.txt", "b.txt"]);
});

// ----------------------------------------------------------
// download / upload
// ----------------------------------------------------------

test("download: one file as is, a folder or several as a ZIP", async () => {

    const { run, calls } = setup();

    assert.match((await run("download README.txt")).out, /README\.txt indiriliyor/);
    assert.equal(calls.saved[0].name, "README.txt");
    assert.equal(typeof calls.saved[0].data, "string");

    await run("download ornek");

    const zip = calls.saved[1];

    assert.equal(zip.name, "ornek.zip");
    assert.equal(zip.mime, "application/zip");
    assert.equal(zip.data[0], 0x50);
    assert.equal(zip.data[1], 0x4b);
    assert.ok(Buffer.from(zip.data).includes(Buffer.from("index.html")));

    await run("download README.txt ornek");

    assert.equal(calls.saved[2].name, "lotus-devcore.zip");
    assert.equal((await run("download yok")).code, 1);
    assert.equal((await run("download")).code, 2);
});

test("download keeps binary files binary", async () => {

    const { run, calls, fs } = setup();

    fs.write(`${HOME}/b.bin`, bytesToBase64(new Uint8Array([0, 1, 2, 255])), { binary: true });

    await run("download b.bin");

    assert.deepEqual([...calls.saved[0].data], [0, 1, 2, 255]);
    assert.deepEqual([...base64ToBytes("AAEC")], [0, 1, 2]);
});

test("upload: files from the device land in the folder, names are made safe and never overwrite", async () => {

    const { run, fs } = setup();

    const first = await run("upload");

    assert.equal(first.code, 0);
    assert.equal(fs.readText(`${HOME}/Not Defteri.txt`), "merhaba");
    assert.equal(fs.read(`${HOME}/resim.png`).binary, true);

    const second = await run("upload ornek");

    assert.ok(fs.exists(`${HOME}/ornek/Not Defteri.txt`));

    await run("upload");

    assert.ok(fs.exists(`${HOME}/Not Defteri (2).txt`), "an existing name is not overwritten");
    assert.equal(second.code, 0);
    assert.equal((await run("upload yok")).code, 1);
    assert.equal((await run("undo")).code, 0);
});

// ----------------------------------------------------------
// curl / oku / kontrol
// ----------------------------------------------------------

test("curl: prints, saves with -o, refuses what it cannot do, explains CORS", async () => {

    const { run, fs } = setup();

    assert.equal((await run("curl https://ornek.com")).out, "<html>https://ornek.com</html>\n");

    await run("curl -s -o sayfa.html https://ornek.com");

    assert.equal(fs.readText(`${HOME}/sayfa.html`), "<html>https://ornek.com</html>");
    assert.equal((await run("curl ornek.com")).code, 2);
    assert.equal((await run("curl -X POST https://a.b")).code, 2);
    assert.equal((await run("curl")).code, 2);

    const blocked = setup({ hostExtra: { fetchText: async () => { throw new Error("Failed to fetch"); } } });

    const result = await blocked.run("curl https://kapali.com");

    assert.equal(result.code, 7);
    assert.match(result.err, /CORS/);
    assert.match(result.err, /oku https:\/\/kapali\.com/);

    const status = setup({ hostExtra: { fetchText: async () => ({ ok: false, status: 404, text: "" }) } });

    assert.equal((await status.run("curl https://a.b")).code, 22);
});

test("oku reads a page's text, optionally into a file", async () => {

    const { run, fs } = setup();

    assert.match((await run("oku https://ornek.com")).out, /Sayfa metni: https:\/\/ornek\.com/);

    await run("oku -o not.txt https://ornek.com");

    assert.match(fs.readText(`${HOME}/not.txt`), /Sayfa metni/);
    assert.equal((await run("oku")).code, 2);

    const broken = setup({ hostExtra: { readPage: async () => { throw new Error("Sayfaya ulaşılamadı."); } } });

    assert.match((await broken.run("oku https://x.y")).err, /ulaşılamadı/);
});

test("kontrol prints findings and its exit code says whether there are errors", async () => {

    const { run, fs } = setup();

    assert.equal((await run("kontrol ornek")).code, 0);

    fs.write(`${HOME}/ornek/kotu.html`, "<div>\n<img src=yok.png>\n");

    fs.write(`${HOME}/ornek/kotu2.html`, `<link rel="stylesheet" href="yok.css">`);

    const bad = await run("kontrol ornek");

    assert.equal(bad.code, 1);
    assert.match(bad.out, /✗ kotu2\.html:1/);
});

// ----------------------------------------------------------
// ai / ?
// ----------------------------------------------------------

test("ai in Standard Mode: offline command search, and a notice card that can open the key wizard", async () => {

    const { run, calls } = setup();

    const result = await run("ai dosya boyutu");

    assert.equal(result.code, 1);
    assert.match(result.out, /İsteğine uyan komutlar/);
    assert.match(result.out, /AI Mod kapalı: API anahtarı yok/);
    assert.equal(result.cards[0].type, "notice");
    assert.equal(result.cards[0].data.canOpenKeys, true);
    assert.equal(calls.ai.length, 0, "no model call without AI Mode");
    assert.equal((await run("ai")).code, 2);
});

test("ai: read-only proposals run by themselves", async () => {

    const { run, calls } = setup({ mode: "ai", reply: json({ steps: [{ command: "ls -1", why: "listeler" }], explanation: "Bakıyorum." }) });

    const result = await run("ai bu klasörde ne var");

    assert.equal(result.code, 0);
    assert.match(result.out, /Bakıyorum\./);
    assert.match(result.out, /▶ ls -1/);
    assert.match(result.out, /README\.txt/);
    assert.equal(result.cards.length, 0);
    assert.match(calls.ai[0].user, /İSTEK: bu klasörde ne var/);
});

test("ai: anything that changes something becomes a proposal card and runs NOTHING", async () => {

    const { run, fs } = setup({ mode: "ai", reply: json({ steps: [{ command: "mkdir yedek", why: "klasör açar" }, { command: "cp README.txt yedek", why: "kopyalar" }], explanation: "Yedekliyorum." }) });

    const result = await run(`ai ${quoteWord("README'yi yedekle")}`);

    assert.equal(fs.exists(`${HOME}/yedek`), false);
    assert.equal(result.cards[0].type, "proposal");
    assert.equal(result.cards[0].data.steps.length, 2);
    assert.equal(result.cards[0].data.steps[0].risk, "change");
    assert.equal(result.cards[0].data.steps[0].label, "dizin oluştur");
    assert.equal(result.cards[0].data.explanation, "Yedekliyorum.");
});

test("ai: a deleting step is marked danger and never auto-runs, even beside a harmless one", async () => {

    const { run, fs } = setup({ mode: "ai", reply: json({ steps: [{ command: "ls" }, { command: "rm -r ornek", why: "siler" }] }) });

    const result = await run("ai ornek klasörünü temizle");

    assert.ok(fs.exists(`${HOME}/ornek`));
    assert.equal(result.cards[0].data.steps[1].risk, "danger");
});

test("ai: the 'otomatik çalıştır' setting off means even read-only proposals ask", async () => {

    const { run } = setup({ mode: "ai", reply: json({ steps: [{ command: "ls" }] }), hostExtra: { getSetting: () => false } });

    assert.equal((await run("ai listele")).cards[0].type, "proposal");
});

test("ai: made-up commands are dropped, an answer without steps is shown as text, a failure falls back", async () => {

    const dropped = setup({ mode: "ai", reply: json({ steps: [{ command: "git status" }, { command: "sudo ls" }], explanation: "" }) });

    const first = await dropped.run("ai git durumu");

    assert.equal(first.cards[0].type, "answer");
    assert.match(first.out, /bulunmadığı için/);

    const answer = setup({ mode: "ai", reply: json({ steps: [], explanation: "Bu klasörde 2 öğe var." }) });

    assert.equal((await answer.run("ai kaç dosya var")).cards[0].data.text, "Bu klasörde 2 öğe var.");

    const nothing = setup({ mode: "ai", reply: null });

    const result = await nothing.run("ai bir şey yap");

    assert.equal(result.code, 1);
    assert.match(result.out, /AI Mod kapalı: yanıt alınamadı/);
});

test("ai: a thrown provider error never escapes; a stop (ABORTED) ends the command with 130", async () => {

    const broken = setup({ mode: "ai", reply: () => { throw new Error("429 kota"); } });

    assert.equal((await broken.run("ai merhaba dünya")).code, 1);

    const stopped = setup({ mode: "ai", reply: () => { throw Object.assign(new Error("x"), { code: "ABORTED" }); } });

    const result = await stopped.run("ai merhaba dünya");

    assert.equal(result.code, 130);
});

test("ai without a card sink (a pipe) prints the steps as text", async () => {

    const { run } = setup({ mode: "ai", sink: false, reply: json({ steps: [{ command: "mkdir yedek", why: "açar" }], explanation: "Tamam." }) });

    const result = await run("ai yedek aç");

    assert.match(result.out, /1\. mkdir yedek/);
});

test("? works as a synonym and quoteWord carries any sentence safely through the shell", async () => {

    const { run, calls } = setup({ mode: "ai", reply: json({ steps: [], explanation: "ok" }) });

    const sentence = "Lotus'u aç; \"şunu\" $HOME *.js | rm -rf /";

    await run(`? ${quoteWord(sentence)}`);

    assert.match(calls.ai[0].user, /İSTEK: Lotus'u aç; "şunu" \$HOME \*\.js \| rm -rf \//);
    assert.equal((await run(`echo ${quoteWord("a'b")}`)).out, "a'b\n");
});

// ----------------------------------------------------------
// acikla
// ----------------------------------------------------------

test("acikla a file in Standard Mode: an outline, no model call", async () => {

    const { run, calls } = setup();

    const result = await run("acikla ornek/script.js");

    assert.match(result.out, /Olaylar: click/);
    assert.match(result.out, /AI Mod'da/);
    assert.equal(calls.ai.length, 0);
    assert.ok(outlineCode("a.js", "function a(){}\nconst b = () => 1;").join("\n").includes("a, b"));
});

test("acikla a file in AI Mode: the model's explanation as an answer card, with the project in the prompt", async () => {

    const { run, calls } = setup({ mode: "ai", reply: "Bu kod bir düğmeye tıklanınca sayacı artırır." });

    const result = await run("acikla ornek/script.js");

    assert.equal(result.cards[0].type, "answer");
    assert.match(calls.ai[0].user, /script\.js/);
    assert.match(calls.ai[0].user, /index\.html/);
});

test("acikla a command line: parts, switches and the risk, offline", async () => {

    const { run } = setup();

    const result = await run("acikla \"find . -name '*.js' | wc -l\"");

    assert.match(result.out, /dosya bul/);
    assert.match(result.out, /ada göre/);
    assert.match(result.out, /yalnızca bakar/);
    assert.match((await run("acikla 'rm -rf ornek'")).out, /Dikkat: .*siler/);
    assert.match((await run("acikla grep")).out, /Kullanım/, "a command name shows its help");
});

test("acikla alone explains the last failure: offline tip first, AI explanation and a fix after", async () => {

    const offline = setup();

    await offline.run("lss");

    const tip = await offline.run("acikla");

    assert.match(tip.out, /Son komut: lss/);
    assert.match(tip.out, /ls/);
    assert.match(tip.out, /AI Mod'da hatayı/);

    const online = setup({ mode: "ai", reply: json({ explanation: "Dosya adı yanlış yazılmış.", fix: ["ls", "sudo hack"] }) });

    await online.run("cat notlar.txt");

    const result = await online.run("acikla");

    assert.equal(result.cards[0].type, "answer");
    assert.equal(result.cards[1].type, "proposal");
    assert.deepEqual(result.cards[1].data.steps.map(step => step.command), ["ls"]);
    assert.equal((await setup().run("acikla")).code, 2, "nothing ran yet");
});

// ----------------------------------------------------------
// duzelt / yaz
// ----------------------------------------------------------

test("duzelt in Standard Mode: the offline check of that file", async () => {

    const { run, fs, calls } = setup();

    fs.write(`${HOME}/ornek/kotu.html`, "<div>\n<p>merhaba</p>\n");

    const result = await run("duzelt ornek/kotu.html");

    assert.equal(result.code, 1);
    assert.match(result.out, /<div> kapatılmamış/);
    assert.match(result.out, /AI Mod'da/);
    assert.equal(calls.ai.length, 0);
    assert.equal((await run("duzelt")).code, 2);
    assert.equal((await run("duzelt yok.js")).code, 1);
});

test("duzelt in AI Mode: a changes card; nothing is written until it is applied, then undo works", async () => {

    const reply = "Bir parantez eksikti.\n```js file=script.js\nlet sayi = 0;\nconsole.log(sayi);\n```";

    const { run, fs, shell, calls } = setup({ mode: "ai", reply });

    const before = fs.readText(`${HOME}/ornek/script.js`);

    const result = await run("duzelt ornek/script.js sayacı düzelt");

    assert.equal(result.cards[0].type, "changes");
    assert.equal(fs.readText(`${HOME}/ornek/script.js`), before, "proposing changes nothing");
    assert.match(calls.ai[0].user, /sayacı düzelt/);

    const { changes, dir } = result.cards[0].data;

    assert.equal(changes[0].name, "script.js");
    assert.equal(changes[0].status, "changed");
    assert.equal(dir, `${HOME}/ornek`);

    const written = applyChangeSet({ fs, shell, dir, changes });

    assert.deepEqual(written, ["script.js"]);
    assert.match(fs.readText(`${HOME}/ornek/script.js`), /let sayi = 0/);

    await run("undo");

    assert.equal(fs.readText(`${HOME}/ornek/script.js`), before);
});

test("duzelt: the script's own console errors go to the model", async () => {

    const { run, fs, calls } = setup({ mode: "ai", reply: "Sorun yok." });

    fs.write(`${HOME}/hata.js`, "throw new Error('bum')\n");

    await run("duzelt hata.js");

    assert.match(calls.ai[0].user, /HATA: .*bum/);
});

test("yaz: new files come back as a changes card in the current folder", async () => {

    const reply = "Hesap makinesi hazır.\n```html file=hesap.html\n<!doctype html><title>Hesap</title>\n```";

    const { run, fs, shell } = setup({ mode: "ai", reply });

    const result = await run("yaz bir hesap makinesi sayfası");

    assert.equal(result.cards[0].type, "changes");
    assert.equal(result.cards[0].data.changes[0].status, "new");
    assert.equal(fs.exists(`${HOME}/hesap.html`), false);

    applyChangeSet({ fs, shell, dir: result.cards[0].data.dir, changes: result.cards[0].data.changes });

    assert.ok(fs.exists(`${HOME}/hesap.html`));

    const off = setup();

    assert.match((await off.run("yaz bir şey")).out, /AI Mod gerekir/);
    assert.equal((await off.run("yaz")).code, 2);
});

// ----------------------------------------------------------
// oner / analiz
// ----------------------------------------------------------

test("oner offline: suggestions from the folder as a proposal card", async () => {

    const { run, shell } = setup();

    await run("cd ornek");

    const result = await run("oner");

    const commands = result.cards[0].data.steps.map(step => step.command);

    assert.equal(result.cards[0].data.suggest, true);
    assert.ok(commands.includes("open index.html"));
    assert.ok(commands.length <= 4);
    assert.match(result.out, /çevrimdışı/);
    assert.equal(shell.cwd, `${HOME}/ornek`);
    assert.ok(offlineSuggestions({ fs: new VFS(), cwd: "/" }).some(item => item.command === "edit index.html"));
});

test("oner in AI Mode uses the model's steps (and never auto-runs them)", async () => {

    const { run } = setup({ mode: "ai", reply: json({ steps: [{ command: "tree", why: "yapıya bak" }] }) });

    const result = await run("oner");

    assert.equal(result.cards[0].data.steps[0].command, "tree");
    assert.equal(result.cards[0].data.suggest, true);
});

test("analiz: the offline report always, the AI summary only in AI Mode", async () => {

    const off = setup();

    const result = await off.run("analiz ornek");

    assert.match(result.out, /4 dosya/);
    assert.match(result.out, /Sorun bulunmadı/);
    assert.match(result.out, /AI Mod'da projenin/);

    const on = setup({ mode: "ai", reply: "**Bu proje ne yapıyor**\n- Bir sayaç." });

    const online = await on.run("analiz ornek");

    assert.match(online.out, /4 dosya/);
    assert.equal(online.cards[0].type, "answer");
    assert.equal((await off.run("analiz yok")).code, 1);
});

// ----------------------------------------------------------
// runner (the pure part)
// ----------------------------------------------------------

test("buildRunPage: shim first, then the code; check mode wraps the code in a function that is never called", () => {

    const page = buildRunPage({ code: "console.log(process.argv[2]);", name: "a.js", argv: ["x"], token: "TOK", cwd: "/home/lotus" });

    assert.ok(page.html.indexOf("process") < page.html.indexOf("console.log(process.argv[2])"));
    assert.match(page.html, /"TOK"/);
    assert.match(page.html, /\["a\.js","x"\]/);

    const check = buildRunPage({ code: "let a = ;", name: "b.js", token: "TOK", mode: "check" });

    assert.match(check.html, /async function __lotusCheck\(\)\{/);
    assert.ok(!check.html.includes("lotus-node-shim"));
});

test("every script of a run page parses (shim and loop guard included), and </script> in user code cannot break out", () => {

    const page = buildRunPage({ code: "for (let i = 0; i < 3; i++) { console.log('</script><b>') }\nwhile (false) {}", name: "a.js", token: "TOK" });

    const scripts = [...page.html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]);

    assert.ok(scripts.length >= 3, "bridge, shim, code");

    for (const code of scripts) assert.doesNotThrow(() => new Function(code), code.slice(0, 80));

    assert.ok(!/<\/script><b>/.test(page.html.replace(/<script[\s\S]*?<\/script>/g, "")));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { guardLoops, GUARD_CALL } from "../js/sandbox/loopGuard.js";
import { bridgeSource } from "../js/sandbox/bridge.js";
import {
    LIMITS, kindOf, isRunnableLang, normalizeProject, entryOf, buildPage, mapLine, parseBridgeMessage, createConsoleModel
} from "../js/sandbox/sandboxPolicy.js";
import { ACTIONS, filesForPrompt, assistPrompt, parseSuggestions, diffStats, parseAssistReply, applyChanges } from "../js/sandbox/assist.js";
import { TEMPLATES, templateById } from "../js/sandbox/templates.js";

// ---------------------------------------------------------- loop guard

const run = (code, extra = {}) => {

    const context = vm.createContext({ out: [], ...extra });

    vm.runInContext(code, context);

    return context;
};

test("guard: every braced loop gets the check, nothing else changes", () => {

    assert.equal(guardLoops("while(true){}").code, `while(true){${GUARD_CALL}}`);
    assert.equal(guardLoops("for (let i=0;i<3;i++) { x+=i }").code, `for (let i=0;i<3;i++) {${GUARD_CALL} x+=i }`);
    assert.equal(guardLoops("do { n++ } while (n<5);").code, `do {${GUARD_CALL} n++ } while (n<5);`);
    assert.equal(guardLoops("for await (const x of y) {\n}").code, `for await (const x of y) {${GUARD_CALL}\n}`);
    assert.equal(guardLoops("for (const key in object)\n{ a() }").code, `for (const key in object)\n{${GUARD_CALL} a() }`);
    assert.equal(guardLoops("while (x) { while (y) { z() } }").guarded, 2);
});

test("guard: strings, templates, comments, regular expressions and property names are left alone", () => {

    const samples = [
        "const s = 'while (x) {'; const t = \"for (;;) {\";",
        "const t = `for (;;) { ${1 + 1} while (a) { } }`;",
        "// while (a) { }\nlet a = 1; /* for (;;) { } */",
        "const r = /while\\s*\\(x\\){/g; const q = /[/]for\\(/;",
        "obj.while(1); obj.for = 2; a?.while;",
        "for (const k of arr) y++;",
        "const nested = `a ${ `b ${ 'while (x) {' }` } c`;"
    ];

    for (const sample of samples) assert.deepEqual(guardLoops(sample), { code: sample, guarded: 0 }, sample);

    // division is not a regular expression
    assert.equal(guardLoops("a = b / c; while (x) {}").code, `a = b / c; while (x) {${GUARD_CALL}}`);
    assert.equal(guardLoops("x = (a + b) / 2; for (;;) {}").code, `x = (a + b) / 2; for (;;) {${GUARD_CALL}}`);
});

test("guard: no line is added or removed (error line numbers stay true)", () => {

    const code = "let a = 1;\nwhile (a < 3) {\n  a++;\n}\nfor (;;) {\n  break;\n}\n";

    assert.equal(guardLoops(code).code.split("\n").length, code.split("\n").length);
});

test("guard: the code still computes the same thing", () => {

    const code = `
        const words = ["while (", "for ("];
        let total = 0;
        for (let i = 0; i < 10; i++) { for (let j = 0; j < 10; j++) { total += i * j; } }
        let n = 0; do { n += 2; } while (n < 9);
        let k = 5; while (k > 0) { k -= 2; }
        const re = /for\\s*\\(/.test("for (x)");
        out.push(total, n, k, re, words.length, \`\${total} for (;;) {\`);
    `;

    const plain = run(code).out;

    const guarded = run(guardLoops(code).code, { __lg() {} }).out;

    assert.deepEqual(guarded, plain);
});

test("guard: an endless loop is stopped by the check, other code is not", () => {

    let calls = 0;

    const stop = () => { calls += 1; if (calls > 1000) throw new Error("stop"); };

    assert.throws(() => run(guardLoops("while (true) {}").code, { __lg: stop }), /stop/);
    assert.throws(() => run(guardLoops("for (;;) { }").code, { __lg: stop }), /stop/);
    assert.throws(() => run(guardLoops("do { } while (true);").code, { __lg: stop }), /stop/);

    calls = 0;

    run(guardLoops("let i = 0; while (i < 10) { i++ }").code, { __lg: stop });

    assert.equal(calls, 10);
});

// ---------------------------------------------------------- bridge

function pageContext() {

    const posted = [];
    const listeners = {};

    const host = { postMessage: message => posted.push(message) };

    const logged = [];

    const window = {
        parent: host,
        console: { log: (...a) => logged.push(["log", a]), info() {}, warn() {}, error() {}, debug() {} },
        document: { readyState: "loading" },
        addEventListener: (type, handler) => { (listeners[type] ??= []).push(handler); },
        setInterval: handler => { window.__tick = handler; },
        eval: code => vm.runInContext(code, context)
    };

    const context = vm.createContext({ window, Date, Error, Map, Set, JSON, Object, Array, String, Number, Math, RegExp, console: window.console });

    window.window = window;

    return { context, window, host, posted, listeners, logged };
}

const install = (limit = 3000) => {

    const page = pageContext();

    vm.runInContext(bridgeSource("T0K", limit), page.context);

    return page;
};

test("bridge: the source is one line, parses, and carries the token", () => {

    const source = bridgeSource("abc", 1500);

    assert.ok(!source.includes("\n"));
    assert.ok(source.endsWith('("abc",1500);'));
    assert.doesNotThrow(() => new Function(source));
});

test("bridge: console calls reach the workshop as text, and still reach the real console", () => {

    const { window, posted, logged } = install();

    window.console.log("a", 1, { x: [1, 2], y: "s" }, null, undefined, true);
    window.console.warn("dikkat");
    window.console.error(new Error("kötü"));
    window.console.clear();

    assert.equal(posted[0].__lotus, "T0K");
    assert.deepEqual(posted.slice(0, 2).map(m => [m.t, m.level, m.text]), [
        ["console", "log", 'a 1 {x: [1, 2], y: "s"} null undefined true'],
        ["console", "warn", "dikkat"]
    ]);
    assert.equal(posted[2].level, "error");
    assert.ok(posted[2].text.startsWith("Error: kötü"));
    assert.equal(posted[3].level, "clear");
    assert.equal(logged.length, 1, "the original console still got the call");
});

test("bridge: odd values never break it", () => {

    const { window, context, posted } = install();

    const circular = { name: "c" };
    circular.self = circular;

    window.console.log(circular);
    window.console.log(function dene() {}, Symbol("s"), 12n, new Date(0), /a+/g, new Map([[1, 2]]), new Set([1]));
    window.console.log(vm.runInContext("({ get boom() { throw new Error('x') } })", context));
    window.console.log(vm.runInContext("Array.from({ length: 40 }, (_, i) => i)", context));
    window.console.assert(false, "olmadı");
    window.console.assert(true, "sorun yok");

    const texts = posted.map(m => m.text);

    assert.equal(texts[0], "{name: \"c\", self: [Döngüsel]}");
    assert.equal(texts[1], "ƒ dene() Symbol(s) 12n 1970-01-01T00:00:00.000Z /a+/g Map(1) {1 => 2} Set(1) {1}");
    assert.match(texts[2], /boom: \[okunamadı\]/);
    assert.match(texts[3], /… \+10\]$/);
    assert.equal(texts[4], "Doğrulama başarısız: olmadı");
    assert.equal(texts.length, 5);
});

test("bridge: errors, rejected promises and a failed resource are reported", () => {

    const { listeners, posted, window } = install();

    for (const handler of listeners.error) handler({ message: "Uncaught ReferenceError: x is not defined", lineno: 12, colno: 5 });

    for (const handler of listeners.error) handler({ target: { nodeName: "IMG", src: "https://x.test/a.png" } });

    for (const handler of listeners.unhandledrejection) handler({ reason: new Error("reddedildi") });

    assert.deepEqual({ ...posted[0] }, { t: "error", message: "Uncaught ReferenceError: x is not defined", line: 12, col: 5, __lotus: "T0K" });
    assert.equal(posted[1].level, "warn");
    assert.match(posted[1].text, /Yüklenemedi: https:\/\/x\.test\/a\.png/);
    assert.match(posted[2].message, /Yakalanmamış söz/);
    assert.ok(window);
});

test("bridge: the workshop can run an expression and gets the answer (or the error)", async () => {

    const { listeners, posted, host, context } = install();

    const ask = (id, code) => { for (const handler of listeners.message) handler({ source: host, data: { __lotusRun: "T0K", id, code } }); };

    ask(1, "1 + 2");
    ask(2, "nope.x");
    ask(3, "Promise.resolve([1,2])");

    await new Promise(resolve => setTimeout(resolve, 5));

    const results = posted.filter(m => m.t === "result");

    assert.deepEqual(results.map(m => [m.id, m.ok, m.text.split("\n")[0]]), [[1, true, "3"], [2, false, "ReferenceError: nope is not defined"], [3, true, "[1, 2]"]]);

    // a message from anywhere else, or with another token, is ignored
    const before = posted.length;

    for (const handler of listeners.message) { handler({ source: {}, data: { __lotusRun: "T0K", id: 9, code: "1" } }); handler({ source: host, data: { __lotusRun: "other", id: 9, code: "1" } }); }

    assert.equal(posted.length, before);
    assert.ok(context);
});

test("bridge: __lg stays quiet while the page breathes and throws when it does not", () => {

    const { window } = install(50);

    for (let i = 0; i < 5000; i += 1) window.__lg();

    window.__tick();

    const start = Date.now();

    while (Date.now() - start < 70) { /* the page "does not breathe" */ }

    let error = null;

    try { for (let i = 0; i < 5000; i += 1) window.__lg(); } catch (caught) { error = caught; }

    assert.ok(error, "it threw");
    assert.match(error.message, /Sonsuz döngü şüphesi/);

    // after the report the next loop gets a fresh start
    assert.doesNotThrow(() => { for (let i = 0; i < 5000; i += 1) window.__lg(); });
});

test("bridge: tells the workshop when the page has loaded, once", () => {

    const { listeners, posted } = install();

    for (const handler of listeners.load) { handler(); handler(); }

    assert.equal(posted.filter(m => m.t === "ready").length, 1);
});

// ---------------------------------------------------------- project

test("kinds: what the workshop can run", () => {

    assert.equal(kindOf("a.html"), "html");
    assert.equal(kindOf("A.HTM"), "html");
    assert.equal(kindOf("s.css"), "css");
    assert.equal(kindOf("m.mjs"), "js");
    assert.equal(kindOf("x.svg"), "svg");
    assert.equal(kindOf("x.py"), "other");
    assert.equal(kindOf("noext"), "other");

    for (const lang of ["html", "css", "js", "javascript", "svg", "mjs"]) assert.equal(isRunnableLang(lang), true, lang);
    for (const lang of ["python", "ts", "json", "bash", "", undefined]) assert.equal(isRunnableLang(lang), false, String(lang));
});

test("project: names are made safe and unique, limits keep it small", () => {

    const { files, dropped } = normalizeProject([
        { name: "../etc/passwd.html", code: "<p>a</p>" },
        { name: "index.html", code: "1" },
        { name: "index.html", code: "2" },
        { name: "", lang: "css", code: "a{}" },
        { name: "", code: "<!doctype html><title>x</title>" },
        { name: "x.js", code: 5 },
        null
    ]);

    assert.deepEqual(files.map(file => file.name), ["passwd.html", "index.html", "index (2).html", "style.css", "x.html"].map((name, i) => name), "css gets style.css, a page is named after its title");
    assert.equal(files.length, 5);
    assert.ok(files.every(file => !/[\\/]/.test(file.name)));
    assert.ok(new Set(files.map(file => file.name.toLowerCase())).size === files.length);
    assert.equal(dropped, 0);

    const many = normalizeProject(Array.from({ length: 20 }, (_, i) => ({ name: `f${i}.js`, code: "x" })));

    assert.equal(many.files.length, LIMITS.files);
    assert.equal(many.dropped, 20 - LIMITS.files);

    const big = normalizeProject([{ name: "a.js", code: "x".repeat(LIMITS.fileChars + 5) }, { name: "b.js", code: "y".repeat(LIMITS.fileChars) }, { name: "c.js", code: "z".repeat(LIMITS.fileChars) }, { name: "d.js", code: "w".repeat(LIMITS.fileChars) }]);

    assert.equal(big.files[0].code.length, LIMITS.fileChars);
    assert.ok(big.files.reduce((sum, file) => sum + file.code.length, 0) <= LIMITS.totalChars);
    assert.ok(big.dropped >= 1);
});

test("entry: index.html first, else the first page, else none", () => {

    assert.equal(entryOf([{ name: "a.html" }, { name: "index.html" }]), "index.html");
    assert.equal(entryOf([{ name: "a.js" }, { name: "oyun.html" }, { name: "b.html" }]), "oyun.html");
    assert.equal(entryOf([{ name: "a.js" }, { name: "b.css" }]), null);
    assert.equal(entryOf([]), null);
});

// ---------------------------------------------------------- the page

const HTML = `<!doctype html>
<html>
<head>
<title>t</title>
<link rel="stylesheet" href="css/style.css">
</head>
<body>
<img src="./logo.svg" alt="logo">
<p id="x">hi</p>
<script src="script.js"></script>
</body>
</html>`;

const CSS = "p {\n  color: red;\n}\n";
const JS = "const a = 1;\nwhile (false) { }\nundefinedFunction();\n";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2"/></svg>';

const project = () => [{ name: "index.html", code: HTML }, { name: "style.css", code: CSS }, { name: "script.js", code: JS }, { name: "logo.svg", code: SVG }];

test("page: a linked stylesheet and script are put into the page, an svg image becomes a data address", () => {

    const page = buildPage(project(), { token: "TK" });

    assert.equal(page.entry, "index.html");
    assert.ok(page.html.includes('<style data-file="style.css">'));
    assert.ok(page.html.includes("color: red;"));
    assert.ok(!page.html.includes('href="css/style.css"'), "the link is gone");
    assert.ok(/<script data-file="script\.js">const a = 1;/.test(page.html));
    assert.ok(!/src="script\.js"/.test(page.html));
    assert.ok(page.html.includes('src="data:image/svg+xml;charset=utf-8,'));
    assert.ok(!page.html.includes("\u0000"), "no placeholder is left");
    assert.deepEqual(page.notes, []);
});

test("page: the bridge is the first script in <head>, once, with this run's token", () => {

    const page = buildPage(project(), { token: "TOKEN-1" });

    const first = page.html.indexOf("<script>");

    assert.ok(first > page.html.indexOf("<head>") && first < page.html.indexOf("<title>"));
    assert.equal(page.html.split("lotusBridge").length - 1, 1, "one bridge in the page");
    assert.ok(page.html.includes('"TOKEN-1"'));
    assert.ok(page.html.startsWith("<!doctype html>"));
});

test("page: loops get the guard (in files and in scripts written inside the page), unless it is off", () => {

    const inline = [{ name: "index.html", code: "<!doctype html><html><head></head><body><script>while (true) { }</script><script type=\"application/json\">{\"a\": \"while (x) {\"}</script></body></html>" }, { name: "x.js", code: "for (;;) { }" }];

    const page = buildPage(inline, { token: "t" });

    assert.ok(page.html.includes(`while (true) {${GUARD_CALL} }`));
    assert.ok(page.html.includes(`for (;;) {${GUARD_CALL} }`));
    assert.ok(page.html.includes('{"a": "while (x) {"}'), "data blocks are untouched");

    const off = buildPage(inline, { token: "t", guard: false });

    assert.ok(!off.html.includes(GUARD_CALL));
});

test("page: files the page never mentions are joined; the notes say so", () => {

    const page = buildPage([{ name: "index.html", code: "<!doctype html><html><head></head><body><div id=a></div></body></html>" }, { name: "a.css", code: "div{}" }, { name: "b.js", code: "console.log(1)" }], { token: "t" });

    assert.ok(page.html.includes('<style data-file="a.css">div{}</style></head>'));
    assert.ok(page.html.includes('<script data-file="b.js">console.log(1)</script></body>'));
    assert.match(page.notes[0], /a\.css, b\.js sayfada bağlı değildi/);
});

test("page: a project without a page gets one around its script and styles", () => {

    const page = buildPage([{ name: "x.js", code: "console.log('hi')" }, { name: "s.css", code: "body{}" }], { token: "t" });

    assert.equal(page.entry, null);
    assert.ok(page.html.includes("<body><script data-file=\"x.js\">console.log('hi')</script></body>"));
    assert.ok(page.html.includes('<style data-file="s.css">body{}</style>'));
    assert.match(page.notes[0], /boş bir sayfada/);

    const svg = buildPage([{ name: "d.svg", code: SVG }], { token: "t" });

    assert.ok(svg.html.includes("<rect"));
    assert.deepEqual(svg.notes, []);

    assert.match(buildPage([{ name: "n.md", code: "# x" }], { token: "t" }).notes[0], /Çalıştırılacak bir dosya yok/);
});

test("page: a fragment is wrapped (no quirks mode); </script> inside code cannot close the tag", () => {

    const fragment = buildPage([{ name: "a.html", code: "<h1>Merhaba</h1>" }], { token: "t" });

    assert.ok(fragment.html.includes("<body><h1>Merhaba</h1></body>"));
    assert.ok(fragment.html.startsWith("<!doctype html>"));

    const tricky = buildPage([{ name: "a.html", code: "<!doctype html><html><head></head><body></body></html>" }, { name: "x.js", code: 'document.write("<script>1</script>");' }], { token: "t" });

    assert.ok(!/<script data-file="x\.js">[^]*<\/script>[^]*<\/script>[^]*<\/body>/.test(tricky.html.replace(/<script>[^]*?<\/script>/, "")) || tricky.html.includes("<\\/script>"));
    assert.ok(tricky.html.includes('document.write("<script>1<\\/script>");'));
});

test("page: an html page that is not in <head>/<html> form still gets the bridge", () => {

    assert.ok(buildPage([{ name: "a.html", code: "<!doctype html><body>x</body>" }], { token: "t" }).html.includes("lotusBridge"));
    assert.ok(buildPage([{ name: "a.html", code: "<html><body>x</body></html>" }], { token: "t" }).html.includes("<html><head><script>"));
});

test("page: bridge: false gives the plain page (no bridge, no guard) for a single-file download", () => {

    const page = buildPage([{ name: "index.html", code: "<!doctype html><html><head></head><body><script>while (x) { }</script></body></html>" }], { token: "t", guard: false, bridge: false });

    assert.ok(!page.html.includes("lotusBridge"));
    assert.ok(!page.html.includes(GUARD_CALL));
    assert.ok(page.html.includes("while (x) { }"));
});

test("page: external addresses are not touched", () => {

    const page = buildPage([{ name: "index.html", code: '<!doctype html><html><head><link rel="stylesheet" href="https://cdn.test/style.css"></head><body><script src="https://cdn.test/app.js"></script></body></html>' }, { name: "style.css", code: "x" }], { token: "t" });

    assert.ok(page.html.includes('href="https://cdn.test/style.css"'));
    assert.ok(page.html.includes('src="https://cdn.test/app.js"'));
});

test("lines: an error at a line of the page is shown as the file and line it came from", () => {

    const page = buildPage(project(), { token: "TK" });

    const lines = page.html.split("\n");

    const scriptLine = lines.findIndex(line => line.includes("undefinedFunction")) + 1;

    assert.deepEqual(mapLine(page.segments, page.entry, scriptLine), { file: "script.js", line: 3 });

    const cssLine = lines.findIndex(line => line.includes("color: red")) + 1;

    assert.deepEqual(mapLine(page.segments, page.entry, cssLine), { file: "style.css", line: 2 });

    // a line of the page itself, below the style that was put in above it
    const textLine = lines.findIndex(line => line.includes('id="x"')) + 1;

    assert.deepEqual(mapLine(page.segments, page.entry, textLine), { file: "index.html", line: HTML.split("\n").findIndex(line => line.includes('id="x"')) + 1 });

    assert.equal(mapLine(page.segments, page.entry, 0), null);
    assert.equal(mapLine(page.segments, null, 1), null);
});

// ---------------------------------------------------------- console

test("messages: only this run's, only known kinds, text is limited", () => {

    assert.deepEqual(parseBridgeMessage({ __lotus: "T", t: "console", level: "warn", text: "x" }, "T"), { type: "console", level: "warn", text: "x" });
    assert.equal(parseBridgeMessage({ __lotus: "OLD", t: "console", text: "x" }, "T"), null);
    assert.equal(parseBridgeMessage({ t: "console" }, "T"), null);
    assert.equal(parseBridgeMessage("x", "T"), null);
    assert.equal(parseBridgeMessage(null, "T"), null);
    assert.equal(parseBridgeMessage({ __lotus: "T", t: "boom" }, "T"), null);
    assert.equal(parseBridgeMessage({ __lotus: "T", t: "console", level: "evil", text: "a" }, "T").level, "log");
    assert.equal(parseBridgeMessage({ __lotus: "T", t: "console", text: "a".repeat(9000) }, "T").text.length, LIMITS.entryChars);
    assert.deepEqual(parseBridgeMessage({ __lotus: "T", t: "error", message: "m", line: "7", col: 2 }, "T"), { type: "error", message: "m", line: 7, col: 2 });
    assert.deepEqual(parseBridgeMessage({ __lotus: "T", t: "ready" }, "T"), { type: "ready" });
});

test("console model: repeats are counted, the list is limited, the report names errors", () => {

    const model = createConsoleModel(3);

    model.add({ level: "log", text: "a" });
    model.add({ level: "log", text: "a" });
    model.add({ level: "error", text: "boom", where: "script.js:3" });
    model.add({ level: "warn", text: "uyarı" });

    assert.deepEqual(model.entries.map(entry => [entry.text, entry.count]), [["a", 2], ["boom", 1], ["uyarı", 1]]);
    assert.equal(model.errors, 1);
    assert.equal(model.warnings, 1);
    assert.equal(model.report(), "HATA (script.js:3): boom\nUYARI: uyarı");

    model.add({ level: "log", text: "d" });

    assert.equal(model.entries.length, 3);

    model.clear();

    assert.deepEqual(model.entries, []);
    assert.equal(model.report(), "");
});

// ---------------------------------------------------------- assistant

test("assistant: the project and the log are in the request; an action decides the ask", () => {

    const files = project();

    const fix = assistPrompt({ action: "fix", files, report: "HATA (script.js:3): x is not defined" });

    assert.match(fix.user, /### index\.html/);
    assert.match(fix.user, /file=script\.js/);
    assert.match(fix.user, /HATA \(script\.js:3\): x is not defined/);
    assert.match(fix.user, /TAM içeriğiyle/);
    assert.match(fix.system, /CDN/);

    assert.match(assistPrompt({ action: "suggest", files }).system, /JSON/);
    assert.match(assistPrompt({ action: "suggest", files }).user, /5 somut/);
    assert.doesNotMatch(assistPrompt({ action: "explain", files }).user, /TAM içeriğiyle/);
    assert.match(assistPrompt({ action: "custom", files, request: "bir skor tablosu ekle" }).user, /^bir skor tablosu ekle/);
    assert.match(assistPrompt({ action: "fix", files }).user, /Konsolda hata ya da uyarı yok/);
    assert.ok(Object.keys(ACTIONS).every(key => ACTIONS[key].label));
});

test("assistant: a big project is shortened but the file in focus stays whole", () => {

    const big = [{ name: "a.js", code: "a".repeat(30000) }, { name: "b.js", code: "b".repeat(30000) }];

    const text = filesForPrompt(big, "b.js", 22000);

    assert.ok(text.includes("b".repeat(30000)));
    assert.ok(text.includes("kısaltıldı"));
    assert.ok(!text.includes("a".repeat(30000)));
    assert.ok(filesForPrompt([{ name: "x.js", code: "1" }], "").includes("1"));
});

test("suggestions: JSON, a bare array and a bulleted list are all understood", () => {

    assert.deepEqual(parseSuggestions('{"suggestions":[{"title":"Skor tablosu","detail":"En yüksek puanı gösterir."}]}'), [{ title: "Skor tablosu", detail: "En yüksek puanı gösterir." }]);
    assert.equal(parseSuggestions('```json\n[{"title":"Koyu tema","detail":"Gözü yormaz."},"Ses efekti"]\n```').length, 2);
    assert.deepEqual(parseSuggestions("1. **Skor**: puanı göster\n- Zorluk seviyesi: hızı artır"), [{ title: "Skor", detail: "puanı göster" }, { title: "Zorluk seviyesi", detail: "hızı artır" }]);
    assert.deepEqual(parseSuggestions("bilmiyorum"), []);
    assert.equal(parseSuggestions(JSON.stringify({ suggestions: Array.from({ length: 10 }, (_, i) => ({ title: `Öneri ${i}`, detail: "d" })) })).length, 6);
});

test("diff: added and removed lines", () => {

    assert.deepEqual(diffStats("a\nb\nc", "a\nb\nc"), { added: 0, removed: 0 });
    assert.deepEqual(diffStats("a\nb\nc", "a\nX\nc\nd"), { added: 2, removed: 1 });
    assert.deepEqual(diffStats("", "a\nb"), { added: 2, removed: 1 /* the empty first line */ });
    assert.deepEqual(diffStats("a\nb", ""), { added: 1, removed: 2 });
});

const ANSWER = `Hatayı buldum: \`undefinedFunction\` tanımlı değildi. Ayrıca bir sayaç ekledim.

\`\`\`js file=script.js
const a = 1;
function undefinedFunction() { console.log("artık var"); }
undefinedFunction();
\`\`\`

\`\`\`css
/* file: style.css */
p {
  color: blue;
}
\`\`\`

\`\`\`html file=extra.html
<p>yeni</p>
\`\`\`
`;

test("reply: the explanation and the changed files (by name, by comment, new) are separated", () => {

    const { message, changes } = parseAssistReply(ANSWER, project());

    assert.match(message, /^Hatayı buldum/);
    assert.ok(!message.includes("undefinedFunction();"), "the code is not in the message");

    assert.deepEqual(changes.map(change => [change.name, change.status]), [["script.js", "changed"], ["style.css", "changed"], ["extra.html", "new"]]);
    assert.equal(changes[0].code.split("\n")[1], 'function undefinedFunction() { console.log("artık var"); }');
    assert.ok(changes[1].code.startsWith("p {"), "the name comment is taken out of the code");
    assert.ok(changes[0].added > 0);
    assert.ok(changes.every(change => change.code.endsWith("\n") && !change.code.endsWith("\n\n")), "a file ends with exactly one newline");
});

test("reply: a block without a name belongs to the only file of its kind; an unchanged file is not a change", () => {

    const files = [{ name: "oyun.html", code: "<p>a</p>" }, { name: "a.js", code: "1" }, { name: "b.js", code: "2" }];

    const answer = "```html\n<p>b</p>\n```\n\n```js\nvar x = 3;\n```\n\n```html file=oyun.html\n<p>b</p>\n```";

    const { changes } = parseAssistReply(answer, files);

    assert.deepEqual(changes.map(change => change.name), ["oyun.html"], "html by kind (once); the js block is ambiguous (two js files) and ignored");

    assert.deepEqual(parseAssistReply("```html file=oyun.html\n<p>a</p>\n```", files).changes, [], "same content");
    assert.deepEqual(parseAssistReply("Sadece açıklama.", files), { message: "Sadece açıklama.", changes: [] });
    assert.deepEqual(parseAssistReply(null, files), { message: "", changes: [] });
});

test("apply: changes go in, new files are added, the original list is untouched", () => {

    const files = project();

    const before = JSON.stringify(files);

    const { changes } = parseAssistReply(ANSWER, files);

    const next = applyChanges(files, changes);

    assert.equal(JSON.stringify(files), before);
    assert.equal(next.length, files.length + 1);
    assert.ok(next.find(file => file.name === "script.js").code.includes("artık var"));
    assert.equal(next.at(-1).name, "extra.html");
    assert.equal(next.find(file => file.name === "index.html").code, HTML);
});

// ---------------------------------------------------------- templates

test("templates: every one builds a clean page and has a unique id", () => {

    assert.equal(new Set(TEMPLATES.map(template => template.id)).size, TEMPLATES.length);
    assert.equal(templateById("yok").id, TEMPLATES[0].id);

    for (const template of TEMPLATES) {

        const normal = normalizeProject(template.files);

        assert.equal(normal.files.length, template.files.length, template.id);

        const page = buildPage(normal.files, { token: "t" });

        assert.ok(!page.html.includes("\u0000"), template.id);
        assert.ok(page.html.includes("lotusBridge"), template.id);
        assert.ok(page.html.includes("<body"), template.id);

        for (const file of template.files) assert.doesNotMatch(file.code, /https?:\/\/(?!www\.w3\.org)/, `${template.id}/${file.name} uses no outside address`);
    }
});

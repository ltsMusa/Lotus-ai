import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";

import {
    parseFenceInfo, fileNameFromCode, sanitizeFileName, guessFileName, withExtension, describeFile,
    formatSize, isWorthDownloading, isFileRequest, uniqueNames, buildZip, crc32, mimeForName, languageInfo,
    bytesToBase64, extensionOf, isPreviewable, slug, countLines, byteLength
} from "../js/fileDelivery.js";

test("the fence line: every spelling of 'this is a file' is understood", () => {

    assert.deepEqual(parseFenceInfo('html file="index.html"'), { lang: "html", name: "index.html" });
    assert.deepEqual(parseFenceInfo("html filename=index.html"), { lang: "html", name: "index.html" });
    assert.deepEqual(parseFenceInfo("html title='oyun.html'"), { lang: "html", name: "oyun.html" });
    assert.deepEqual(parseFenceInfo("python dosya=\"main.py\""), { lang: "python", name: "main.py" });
    assert.deepEqual(parseFenceInfo("html:index.html"), { lang: "html", name: "index.html" });
    assert.deepEqual(parseFenceInfo("index.html"), { lang: "html", name: "index.html" });
    assert.deepEqual(parseFenceInfo("html index.html"), { lang: "html", name: "index.html" });
    assert.deepEqual(parseFenceInfo("js {file=app.js}"), { lang: "js", name: "app.js" });
    assert.deepEqual(parseFenceInfo('file="notlar.md"'), { lang: "md", name: "notlar.md" });
});

test("an ordinary fence has no file name", () => {

    assert.deepEqual(parseFenceInfo("python"), { lang: "python", name: "" });
    assert.deepEqual(parseFenceInfo("c++"), { lang: "c++", name: "" });
    assert.deepEqual(parseFenceInfo(""), { lang: "", name: "" });
    assert.deepEqual(parseFenceInfo(null), { lang: "", name: "" });
    assert.deepEqual(parseFenceInfo("js"), { lang: "js", name: "" });
});

test("a name from the info line is made safe", () => {

    assert.equal(parseFenceInfo('html file="../../etc/index.html"').name, "index.html");
    assert.equal(parseFenceInfo('html file="C:\\Users\\x\\sayfa.html"').name, "sayfa.html");
    assert.equal(parseFenceInfo('html file="a<b>:c|d.html"').name, "a_b_c_d.html");
});

test("first-line comment names the file and is taken out of the code", () => {

    assert.deepEqual(fileNameFromCode("<!-- file: index.html -->\n<h1>Merhaba</h1>"), { name: "index.html", code: "<h1>Merhaba</h1>" });
    assert.deepEqual(fileNameFromCode("# file: main.py\nprint('a')"), { name: "main.py", code: "print('a')" });
    assert.deepEqual(fileNameFromCode("// filename: app.js\nlet a = 1;"), { name: "app.js", code: "let a = 1;" });
    assert.deepEqual(fileNameFromCode("/* dosya: stil.css */\nbody{}"), { name: "stil.css", code: "body{}" });
    assert.deepEqual(fileNameFromCode("let a = 1;\n// file: x.js"), { name: "", code: "let a = 1;\n// file: x.js" });
    assert.deepEqual(fileNameFromCode("-- file: tablo.sql"), { name: "tablo.sql", code: "" });
});

test("file names: no paths, no odd characters, never empty, never too long", () => {

    assert.equal(sanitizeFileName("src/js/app.js"), "app.js");
    assert.equal(sanitizeFileName("  .hidden  "), "hidden");
    assert.equal(sanitizeFileName("Çalışma Özeti (1).md"), "Çalışma Özeti (1).md");
    assert.equal(sanitizeFileName("a\u0000b\nc.txt"), "abc.txt");
    assert.equal(sanitizeFileName("***"), "");
    assert.equal(sanitizeFileName(""), "");
    assert.equal(sanitizeFileName(null), "");
    assert.equal(sanitizeFileName("..."), "");

    const long = `${"a".repeat(200)}.html`;

    assert.equal(sanitizeFileName(long).length, 80);
    assert.ok(sanitizeFileName(long).endsWith(".html"));
});

test("an extension is added from the language when the name has none", () => {

    assert.equal(withExtension("oyun", "html"), "oyun.html");
    assert.equal(withExtension("oyun.html", "html"), "oyun.html");
    assert.equal(withExtension("Makefile", "make"), "Makefile");
    assert.equal(withExtension("", "html"), "");
});

test("a block without a name gets a sensible one", () => {

    assert.equal(guessFileName("html", "<html><title>Hesap Makinesi</title></html>"), "hesap-makinesi.html");
    assert.equal(guessFileName("html", "<h1>x</h1>"), "index.html");
    assert.equal(guessFileName("html", "<title>Çılgın Şöför</title>"), "cilgin-sofor.html");
    assert.equal(guessFileName("python", "print(1)"), "main.py");
    assert.equal(guessFileName("java", "public class Oyun { }"), "Oyun.java");
    assert.equal(guessFileName("json", "{}"), "veri.json");
    assert.equal(guessFileName("kotlin", "fun main() {}"), "lotus-dosya.kt");
    assert.equal(guessFileName("", "merhaba"), "lotus-dosya.txt");
    assert.equal(guessFileName("brainfuck", "+"), "lotus-dosya.txt");
});

test("describeFile puts it all together", () => {

    const named = describeFile('html file="oyun.html"', "<!doctype html>\n<p>a</p>");

    assert.equal(named.name, "oyun.html");
    assert.equal(named.explicit, true);
    assert.equal(named.label, "HTML");
    assert.equal(named.mime, "text/html");
    assert.equal(named.lines, 2);
    assert.equal(named.previewable, true);

    const fromComment = describeFile("python", "# file: bot.py\nprint('merhaba')");

    assert.equal(fromComment.name, "bot.py");
    assert.equal(fromComment.explicit, true);
    assert.equal(fromComment.code, "print('merhaba')");

    const unnamed = describeFile("python", "print('a')");

    assert.equal(unnamed.name, "main.py");
    assert.equal(unnamed.explicit, false);
    assert.equal(unnamed.mime, "application/octet-stream");

    // The name without an extension takes the language's.
    assert.equal(describeFile('html file="sayfa"', "<p>x</p>").name, "sayfa.html");
});

test("types the phone's Downloads folder knows keep their type; the rest are neutral", () => {

    assert.equal(mimeForName("a.html"), "text/html");
    assert.equal(mimeForName("a.CSS"), "text/css");
    assert.equal(mimeForName("a.json"), "application/json");
    assert.equal(mimeForName("a.zip"), "application/zip");
    assert.equal(mimeForName("main.py"), "application/octet-stream");
    assert.equal(mimeForName("noext"), "application/octet-stream");
    assert.equal(languageInfo("PYTHON").label, "Python");
    assert.equal(languageInfo("nope"), null);
    assert.equal(extensionOf("a.tar.gz"), "gz");
    assert.equal(isPreviewable("a.svg"), true);
    assert.equal(isPreviewable("a.py"), false);
});

test("sizes read like Turkish", () => {

    assert.equal(formatSize(0), "0 B");
    assert.equal(formatSize(812), "812 B");
    assert.equal(formatSize(4300), "4,2 KB");
    assert.equal(formatSize(2048), "2 KB");
    assert.equal(formatSize(1_400_000), "1,3 MB");
    assert.equal(formatSize(-5), "0 B");
    assert.equal(byteLength("ğ"), 2);
    assert.equal(countLines("a\nb\n"), 2);
    assert.equal(countLines(""), 0);
    assert.equal(slug("  Merhaba, Dünya!  "), "merhaba-dunya");
});

test("a one-liner is not offered as a download, a page or a long script is", () => {

    assert.equal(isWorthDownloading("pip install requests"), false);
    assert.equal(isWorthDownloading("<!DOCTYPE html><title>x</title>"), true);
    assert.equal(isWorthDownloading(Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n")), true);
    assert.equal(isWorthDownloading("x".repeat(500)), true);
});

test("messages that ask for a file are recognised", () => {

    for (const text of [
        "bana bir HTML dosyası yap",
        "hesap makinesi html yap",
        "dosya olarak ver",
        "bunu indirilebilir yap",
        "python dosyası oluştur",
        "main.py yaz",
        "bir .html sayfa hazırla",
        "zip olarak gönder",
        "css dosyası ver",
        "Make an html file for a todo list",
        "can you give me a downloadable file",
        "json dosyası hazırla"
    ]) assert.equal(isFileRequest(text), true, text);

    for (const text of [
        "merhaba nasılsın",
        "python nedir",
        "bu hatayı açıkla: TypeError",
        "bugün hava nasıl",
        "bana bir şiir yaz",
        "",
        null
    ]) assert.equal(isFileRequest(text), false, String(text));
});

test("same names in one ZIP do not overwrite each other", () => {

    assert.deepEqual(uniqueNames(["a.html", "b.css", "A.html", "a.html"]), ["a.html", "b.css", "A (2).html", "a (3).html"]);
    assert.deepEqual(uniqueNames(["noext", "noext"]), ["noext", "noext (2)"]);
});

// ---- ZIP: read it back with an independent, tiny reader ----

function readZip(bytes) {

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let end = bytes.length - 22;

    assert.equal(view.getUint32(end, true), 0x06054b50, "end of central directory");

    const count = view.getUint16(end + 10, true);
    const centralOffset = view.getUint32(end + 16, true);

    const out = [];

    let position = centralOffset;

    for (let index = 0; index < count; index++) {

        assert.equal(view.getUint32(position, true), 0x02014b50, "central entry");

        const flags = view.getUint16(position + 8, true);
        const method = view.getUint16(position + 10, true);
        const crc = view.getUint32(position + 16, true);
        const size = view.getUint32(position + 24, true);
        const nameLength = view.getUint16(position + 28, true);
        const localOffset = view.getUint32(position + 42, true);

        const name = new TextDecoder().decode(bytes.subarray(position + 46, position + 46 + nameLength));

        assert.equal(view.getUint32(localOffset, true), 0x04034b50, "local header");
        assert.equal(flags & 0x0800, 0x0800, "UTF-8 names");
        assert.equal(method, 0);

        const localNameLength = view.getUint16(localOffset + 26, true);

        const dataStart = localOffset + 30 + localNameLength;

        const data = bytes.subarray(dataStart, dataStart + size);

        assert.equal(crc32(data), crc, `crc of ${name}`);

        out.push({ name, text: new TextDecoder().decode(data) });

        position += 46 + nameLength;
    }

    return out;
}

test("ZIP: the files come back as they went in (UTF-8 names and content too)", () => {

    const zip = buildZip([
        { name: "index.html", text: "<h1>Merhaba Dünya</h1>" },
        { name: "stil/oyun.css", text: "body { color: red }" },
        { name: "Çalışma Özeti.md", text: "# Özet\nğüşiöç" },
        { name: "boş.txt", text: "" }
    ], new Date(2026, 10, 29, 14, 30, 10));

    const files = readZip(zip);

    assert.deepEqual(files.map(file => file.name), ["index.html", "oyun.css", "Çalışma Özeti.md", "boş.txt"]);
    assert.equal(files[0].text, "<h1>Merhaba Dünya</h1>");
    assert.equal(files[2].text, "# Özet\nğüşiöç");
    assert.equal(files[3].text, "");
});

test("ZIP: duplicate names are kept apart and an empty list still makes a valid archive", () => {

    const files = readZip(buildZip([{ name: "a.txt", text: "1" }, { name: "a.txt", text: "2" }]));

    assert.deepEqual(files.map(file => file.name), ["a.txt", "a (2).txt"]);
    assert.deepEqual(files.map(file => file.text), ["1", "2"]);

    assert.equal(readZip(buildZip([])).length, 0);
});

test("ZIP: the CRC matches the standard one", () => {

    const text = "Lotus AI ".repeat(1000);

    assert.equal(crc32(new TextEncoder().encode(text)), zlib.crc32(text));
    assert.equal(crc32(new Uint8Array(0)), 0);
});

test("base64 of a big byte array works and round-trips", () => {

    const bytes = new Uint8Array(200_000).map((_, index) => index % 251);

    const back = Uint8Array.from(Buffer.from(bytesToBase64(bytes), "base64"));

    assert.equal(back.length, bytes.length);
    assert.equal(Buffer.compare(Buffer.from(back), Buffer.from(bytes)), 0);
});

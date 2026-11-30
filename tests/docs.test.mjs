import { test } from "node:test";
import assert from "node:assert/strict";

import { parseMarkdown, parseInline, plainText, titleOf, xmlText, safeUrl } from "../js/docs/markdownModel.js";
import { buildDocx } from "../js/docs/docxWriter.js";
import { parseCsv, parseSheets, inferCell, normalizeFormula, isSafeFormula, sheetName, columnLetter, buildXlsx } from "../js/docs/xlsxWriter.js";
import { encodeText, widthOf, columnWidths, buildPdf } from "../js/docs/pdfWriter.js";
import { buildPptx, planSlides, fitSize } from "../js/docs/pptxWriter.js";
import { buildDocument, describeDocument, previewHtml, kindOf, DOCUMENT_MIMES } from "../js/docs/documents.js";
import { EXPORT_FORMATS, canExport, exportBaseName, exportFileName } from "../js/docs/exportPolicy.js";
import { describeFile, documentKind, mimeForName, isFileRequest, hashText } from "../js/fileDelivery.js";

// ----------------------------------------------------------
// helpers: read back a stored ZIP, check that XML is well formed
// ----------------------------------------------------------

function readZip(bytes) {

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let end = bytes.length - 22;

    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;

    assert.ok(end >= 0, "end of central directory");

    const count = view.getUint16(end + 10, true);

    let position = view.getUint32(end + 16, true);

    const files = new Map();

    for (let index = 0; index < count; index++) {

        assert.equal(view.getUint32(position, true), 0x02014b50);

        const size = view.getUint32(position + 20, true);
        const nameLength = view.getUint16(position + 28, true);
        const extra = view.getUint16(position + 30, true);
        const comment = view.getUint16(position + 32, true);
        const offset = view.getUint32(position + 42, true);

        const name = new TextDecoder().decode(bytes.subarray(position + 46, position + 46 + nameLength));

        const localName = view.getUint16(offset + 26, true);
        const localExtra = view.getUint16(offset + 28, true);

        const start = offset + 30 + localName + localExtra;

        files.set(name, new TextDecoder().decode(bytes.subarray(start, start + size)));

        position += 46 + nameLength + extra + comment;
    }

    return files;
}

/** Tags open and close in order (enough to catch a broken writer; python-docx / LibreOffice checked the rest). */
function assertWellFormed(xml, label) {

    const body = xml.replace(/<\?xml[^>]*\?>/, "").replace(/<!--[\s\S]*?-->/g, "");

    const stack = [];

    for (const match of body.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/g)) {

        const [, closing, name, , selfClosing] = match;

        if (selfClosing) continue;

        if (closing) assert.equal(stack.pop(), name, `${label}: </${name}> does not match`);
        else stack.push(name);
    }

    assert.deepEqual(stack, [], `${label}: unclosed tags`);

    // text between tags holds no raw "<" or "&"
    assert.equal(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(body.replace(/<[^>]*>/g, "")), false, `${label}: raw &`);
}

const SAMPLE = `# Aylık Rapor

Merhaba **dünya**, *eğik* ve ~~çizili~~ metin. \`kod\` ve [site](https://example.com).

## Liste

- Birinci
  - İç madde
- İkinci
1. Bir
2. İki

- [x] Bitti
- [ ] Bekliyor

| Ad | Tutar |
|:---|---:|
| Çiğdem | 1.250,50 |
| Şükrü | 99 |

> Alıntı metni

~~~js
const a = "<tag>";
~~~

---

Son satır: ığüşöç İĞÜŞÖÇ ₺ → ✓
`;

// ----------------------------------------------------------
// Markdown model
// ----------------------------------------------------------

test("markdown: headings, lists, tasks, tables, quotes, code and rules become blocks", () => {

    const blocks = parseMarkdown(SAMPLE);

    const types = blocks.map(block => block.type);

    assert.deepEqual(types, ["heading", "paragraph", "heading", "list", "list", "table", "quote", "code", "hr", "paragraph"]);

    assert.equal(blocks[0].level, 1);
    assert.equal(plainText(blocks[0].runs), "Aylık Rapor");

    // a bullet list followed by a numbered one is one block; every item knows if it is numbered
    const items = blocks[3].items;

    assert.deepEqual(items.map(item => item.depth), [0, 1, 0, 0, 0]);
    assert.deepEqual(items.map(item => item.ordered), [false, false, false, true, true]);
    assert.equal(items[4].number, 2);

    assert.deepEqual(blocks[4].items.map(item => item.checked), [true, false]);

    assert.deepEqual(blocks[5].align, ["left", "right"]);
    assert.equal(blocks[5].rows.length, 2);

    assert.equal(blocks[7].lang, "js");
    assert.match(blocks[7].text, /<tag>/);

    assert.equal(titleOf(blocks), "Aylık Rapor");
});

test("markdown: inline styles and unsafe links", () => {

    const runs = parseInline("a **b** *c* ~~d~~ `e` [f](https://x.org) [g](javascript:alert(1)) snake_case_word https://bare.example/path");

    const by = text => runs.find(run => run.text === text);

    assert.equal(by("b").b, true);
    assert.equal(by("c").i, true);
    assert.equal(by("d").s, true);
    assert.equal(by("e").code, true);
    assert.equal(by("f").href, "https://x.org");
    assert.equal(by("g")?.href, undefined);
    assert.match(plainText(runs), /snake_case_word/);
    assert.ok(runs.some(run => run.href === "https://bare.example/path"));

    assert.equal(safeUrl("javascript:alert(1)"), "");
    assert.equal(safeUrl("data:text/html,x"), "");
    assert.equal(safeUrl("mailto:a@b.co"), "mailto:a@b.co");
});

test("markdown: nothing breaks on empty, huge or odd input", () => {

    assert.deepEqual(parseMarkdown(""), []);
    assert.deepEqual(parseMarkdown(null), []);
    assert.ok(parseMarkdown("```\nunclosed").length >= 1);
    assert.ok(parseMarkdown("| a |\n").length >= 1);
    assert.ok(parseMarkdown("- ".repeat(50_000)).length <= 4000);
    assert.equal(xmlText("a\u0000b\uD800c<&>"), "abc&lt;&amp;&gt;");
});

// ----------------------------------------------------------
// Word
// ----------------------------------------------------------

test("docx: a package with the parts Word needs, well formed, Turkish text intact", () => {

    const bytes = buildDocx(parseMarkdown(SAMPLE), { title: "Aylık Rapor", now: new Date("2026-11-30T10:00:00Z") });

    assert.equal(String.fromCharCode(bytes[0], bytes[1]), "PK");

    const files = readZip(bytes);

    for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/numbering.xml", "word/_rels/document.xml.rels", "docProps/core.xml"]) {

        assert.ok(files.has(name), name);

        assertWellFormed(files.get(name), name);
    }

    const document = files.get("word/document.xml");

    assert.match(document, /Aylık Rapor/);
    assert.match(document, /Çiğdem/);
    assert.match(document, /ığüşöç İĞÜŞÖÇ/);
    assert.match(document, /&lt;tag&gt;/);
    assert.match(files.get("word/_rels/document.xml.rels"), /https:\/\/example\.com/);
    assert.match(files.get("docProps/core.xml"), /<dc:title>Aylık Rapor<\/dc:title>/);
});

// ----------------------------------------------------------
// Excel
// ----------------------------------------------------------

test("xlsx: csv, tables and JSON become sheets", () => {

    assert.deepEqual(parseCsv('a,b\n"x, y",2\n"q ""z""",3'), [["a", "b"], ["x, y", "2"], ['q "z"', "3"]]);
    assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);

    const table = parseSheets("| Ad | Adet |\n|---|---|\n| Elma | 3 |");

    assert.equal(table.length, 1);
    assert.deepEqual(table[0].rows, [["Ad", "Adet"], ["Elma", "3"]]);

    const many = parseSheets("## Ocak\nA,B\n1,2\n\n## Şubat\nA,B\n3,4");

    assert.deepEqual(many.map(sheet => sheet.name), ["Ocak", "Şubat"]);

    const json = parseSheets('[{"ad":"Ali","yas":30},{"ad":"Ayşe","yas":25}]');

    assert.deepEqual(json[0].rows, [["ad", "yas"], ["Ali", "30"], ["Ayşe", "25"]]);

    assert.equal(sheetName("a/b:c*?[x]", "Sayfa1"), "a b c x");
    assert.equal(sheetName("", "Sayfa1"), "Sayfa1");
    assert.ok(sheetName("x".repeat(80), "S").length <= 31);
    assert.equal(columnLetter(0), "A");
    assert.equal(columnLetter(26), "AA");
});

test("xlsx: cells become numbers, percents, dates, formulas — and phone numbers stay text", () => {

    assert.deepEqual(inferCell("1250.5"), { kind: "number", value: 1250.5 });
    assert.deepEqual(inferCell("1.234,56"), { kind: "number", value: 1234.56 });
    assert.deepEqual(inferCell("25,50"), { kind: "number", value: 25.5 });
    assert.equal(inferCell("%12").format, "percent");
    assert.equal(inferCell("12%").value, 0.12);
    assert.equal(inferCell("2026-11-30").format, "date");
    assert.equal(inferCell("30.11.2026").value, inferCell("2026-11-30").value);
    assert.equal(inferCell("05321234567").kind, "text");
    assert.equal(inferCell("Merhaba").kind, "text");
    assert.equal(inferCell("").kind, "empty");

    assert.deepEqual(inferCell("=SUM(B2:B3)"), { kind: "formula", formula: "SUM(B2:B3)" });
    assert.equal(normalizeFormula("=TOPLA(A1;A2)"), "SUM(A1,A2)");
});

test("xlsx: formulas that reach outside the file are never written as formulas", () => {

    for (const bad of ['=WEBSERVICE("http://x")', '=HYPERLINK("http://x","a")', "=cmd|' /C calc'!A1", '=IMPORTDATA("http://x")', '=CALL("a")']) {

        assert.equal(isSafeFormula(bad.slice(1)), false, bad);
        assert.equal(inferCell(bad).kind, "text", bad);
    }

    assert.equal(isSafeFormula("SUM(A1:A9)"), true);
    assert.equal(isSafeFormula("IF(A1>2,\"yes\",\"no\")"), true);
});

test("xlsx: the workbook has its sheets, header style, freeze pane and formulas", () => {

    const sheets = parseSheets("## Gider\nKalem,Tutar\nKira,1500\nFatura,250.5\nToplam,=SUM(B2:B3)\n\n## Notlar\nNot\nMerhaba <&> dünya");

    const files = readZip(buildXlsx(sheets, { title: "Bütçe", now: new Date("2026-11-30T10:00:00Z") }));

    for (const name of ["[Content_Types].xml", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]) {

        assert.ok(files.has(name), name);

        assertWellFormed(files.get(name), name);
    }

    assert.match(files.get("xl/workbook.xml"), /name="Gider"/);
    assert.match(files.get("xl/workbook.xml"), /name="Notlar"/);
    assert.match(files.get("xl/workbook.xml"), /fullCalcOnLoad="1"/);

    const first = files.get("xl/worksheets/sheet1.xml");

    assert.match(first, /<f>SUM\(B2:B3\)<\/f>/);
    assert.match(first, /<v>1500<\/v>/);
    assert.match(first, /state="frozen"/);
    assert.match(first, /<autoFilter/);

    assert.match(files.get("xl/worksheets/sheet2.xml"), /Merhaba &lt;&amp;&gt; dünya/);
});

// ----------------------------------------------------------
// PDF
// ----------------------------------------------------------

test("pdf: Turkish letters get their own codes, look-alikes stand in, emoji vanish", () => {

    const turkish = encodeText("ğĞıİşŞ");

    assert.equal(turkish.length, 6);
    assert.equal(new Set(turkish).size, 6);
    assert.ok(turkish.every(code => code >= 127 && code <= 255));

    assert.deepEqual(encodeText("çöü"), [0xE7, 0xF6, 0xFC]);
    assert.deepEqual(encodeText("₺"), encodeText("TL"));
    assert.deepEqual(encodeText("a→b"), encodeText("a->b"));
    assert.deepEqual(encodeText("a😀b"), encodeText("ab"));
    assert.deepEqual(encodeText("a中b"), [0x61, 0x3F, 0x62]);
    assert.deepEqual(encodeText("a​b"), encodeText("ab"));
});

test("pdf: text width comes from the font's real widths", () => {

    assert.equal(widthOf("", "F1", 12), 0);
    assert.ok(Math.abs(widthOf("i", "F1", 10) - 2.22) < 0.01);
    assert.ok(widthOf("W", "F1", 10) > widthOf("i", "F1", 10) * 3);
    assert.ok(widthOf("Merhaba", "F2", 10) > widthOf("Merhaba", "F1", 10));
    assert.equal(widthOf("aaaa", "F5", 10), 24);
});

test("pdf: table columns fit the page", () => {

    const fitted = columnWidths([40, 40, 40], [100, 300, 60], 300);

    assert.ok(Math.abs(fitted.reduce((a, b) => a + b, 0) - 300) < 0.001);
    assert.ok(fitted.every((width, index) => width >= [40, 40, 40][index] - 0.001));

    const roomy = columnWidths([10, 10], [50, 50], 400);

    assert.ok(Math.abs(roomy.reduce((a, b) => a + b, 0) - 400) < 0.001);
});

test("pdf: a real, paged PDF 1.4 file", () => {

    const { bytes, pages } = buildPdf(parseMarkdown(SAMPLE), { title: "Aylık Rapor", now: new Date("2026-11-30T10:00:00Z") });

    const head = String.fromCharCode(...bytes.subarray(0, 8));

    assert.match(head, /^%PDF-1\.4/);
    assert.match(String.fromCharCode(...bytes.subarray(bytes.length - 8)), /%%EOF\s*$/);
    assert.equal(pages, 1);

    const text = Buffer.from(bytes).toString("latin1");

    assert.match(text, /\/Type \/Catalog/);
    assert.match(text, /\/Differences/);
    assert.match(text, /\/Count 1/);
    assert.match(text, /\/URI \(https:\/\/example\.com\)/);

    const long = parseMarkdown(Array.from({ length: 160 }, (_, index) => `Paragraf ${index + 1}: ${"uzun cümle ".repeat(12)}`).join("\n\n"));

    assert.ok(buildPdf(long).pages >= 4);
});

// ----------------------------------------------------------
// PowerPoint
// ----------------------------------------------------------

test("pptx: slides are planned from headings, with a title slide and a closing slide", () => {

    const blocks = parseMarkdown("# Başlık\n\nAlt başlık\n\n## Bir\n\n- a\n- b\n\n## İki\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n## Teşekkürler");

    const plan = planSlides(blocks);

    assert.deepEqual(plan.map(slide => slide.layout), ["title", "content", "content", "title"]);
    assert.equal(plan[0].title, "Başlık");
    assert.equal(plan[1].items.length, 2);
    assert.equal(plan[2].tables.length, 1);
});

test("pptx: a long list continues on a '(devam)' slide, a long table repeats its header", () => {

    const list = parseMarkdown(`## Liste\n\n${Array.from({ length: 40 }, (_, index) => `- madde ${index + 1}`).join("\n")}`);

    const plan = planSlides(list);

    assert.ok(plan.length >= 2);
    assert.match(plan[1].title, /\(devam\)$/);
    assert.equal(plan.reduce((sum, slide) => sum + slide.items.length, 0), 40);

    const rows = Array.from({ length: 20 }, (_, index) => `| ${index} | v |`).join("\n");

    const tables = planSlides(parseMarkdown(`## T\n\n| a | b |\n|---|---|\n${rows}`));

    assert.ok(tables.length >= 3);
    assert.ok(tables.every(slide => slide.tables[0].header.length === 2));
    assert.equal(tables.reduce((sum, slide) => sum + slide.tables[0].rows.length, 0), 20);
});

test("pptx: the text size shrinks with the amount of text", () => {

    const item = text => ({ kind: "bullet", depth: 0, runs: [{ text }] });

    assert.equal(fitSize([item("a"), item("b")]), 28);
    assert.ok(fitSize(Array.from({ length: 14 }, () => item("madde"))) <= 20);
    assert.equal(fitSize(Array.from({ length: 60 }, () => item("madde"))), null);
});

test("pptx: a presentation with master, layouts, theme and one part per slide", () => {

    const result = buildPptx(parseMarkdown("# Sunum\n\nAlt\n\n## Bir\n\n- a\n  - b\n1. x\n\n## İki\n\nMerhaba [site](https://example.com) <&>"), { title: "Sunum", now: new Date("2026-11-30T10:00:00Z") });

    assert.equal(result.slides, 3);

    const files = readZip(result.bytes);

    for (const name of ["[Content_Types].xml", "ppt/presentation.xml", "ppt/slideMasters/slideMaster1.xml", "ppt/slideLayouts/slideLayout1.xml", "ppt/slideLayouts/slideLayout2.xml", "ppt/theme/theme1.xml", "ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide3.xml", "ppt/slides/_rels/slide3.xml.rels"]) {

        assert.ok(files.has(name), name);

        assertWellFormed(files.get(name), name);
    }

    assert.equal((files.get("ppt/presentation.xml").match(/<p:sldId /g) ?? []).length, 3);
    assert.match(files.get("ppt/slides/slide3.xml"), /&lt;&amp;&gt;/);
    assert.match(files.get("ppt/slides/_rels/slide3.xml.rels"), /https:\/\/example\.com/);
    assert.match(files.get("ppt/slides/_rels/slide1.xml.rels"), /slideLayout1\.xml/);
});

// ----------------------------------------------------------
// Entry point
// ----------------------------------------------------------

test("documents: every kind builds a real file with the right type", () => {

    const markdown = SAMPLE;

    const pdf = buildDocument("rapor.pdf", markdown);
    const docx = buildDocument("rapor.docx", markdown);
    const pptx = buildDocument("sunum.pptx", markdown);
    const xlsx = buildDocument("butce.xlsx", "Ad,Tutar\nElma,3");

    assert.equal(pdf.mime, DOCUMENT_MIMES.pdf);
    assert.equal(docx.mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    assert.equal(xlsx.mime, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    assert.equal(pptx.mime, "application/vnd.openxmlformats-officedocument.presentationml.presentation");

    assert.match(String.fromCharCode(...pdf.bytes.subarray(0, 5)), /^%PDF-/);

    for (const built of [docx, pptx, xlsx]) assert.equal(String.fromCharCode(built.bytes[0], built.bytes[1]), "PK");

    assert.equal(pdf.pages, 1);
    assert.ok(pptx.slides >= 1);
    assert.equal(xlsx.sheets, 1);

    assert.throws(() => buildDocument("a.txt", "x"), /desteklenm/);
    assert.throws(() => buildDocument("a.pdf", "x".repeat(500_000)), /uzun/);

    // an empty document is still a valid file
    for (const name of ["a.pdf", "a.docx", "a.pptx", "a.xlsx"]) assert.ok(buildDocument(name, "").bytes.length > 100, name);
});

test("documents: the card's summary line", () => {

    assert.match(describeDocument("rapor.pdf", SAMPLE), /^1 sayfa · \d/);
    assert.match(describeDocument("sunum.pptx", SAMPLE), /slayt · /);
    assert.match(describeDocument("a.xlsx", "a,b\n1,2"), /^1 sayfa · /);
    assert.equal(describeDocument("a.txt", "x"), "");
});

test("documents: the preview is a script-free page made from escaped text", () => {

    const hostile = '# <script>alert(1)</script>\n\n<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**';

    for (const name of ["a.pdf", "a.docx", "a.pptx"]) {

        const html = previewHtml(name, hostile);

        assert.equal(/<script/i.test(html), false, name);
        assert.equal(/<img/i.test(html), false, name);
        assert.equal(/href=/i.test(html.replace(/<style>[\s\S]*<\/style>/, "")), false, name);
        assert.match(html, /&lt;script&gt;/);
    }

    const sheet = previewHtml("a.xlsx", "a,b\n<b>x</b>,2");

    assert.match(sheet, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.match(sheet, /<table>/);
});

// ----------------------------------------------------------
// Cards and requests
// ----------------------------------------------------------

test("cards: a block named rapor.pdf is a PDF document whatever its language says", () => {

    const pdf = describeFile('markdown file="rapor.pdf"', "# Rapor");

    assert.equal(pdf.name, "rapor.pdf");
    assert.equal(pdf.document, "pdf");
    assert.equal(pdf.label, "PDF belgesi");
    assert.equal(pdf.mime, "application/pdf");
    assert.equal(pdf.previewable, true);

    assert.equal(describeFile('csv file="butce.xlsx"', "a,b").label, "Excel tablosu");
    assert.equal(describeFile('markdown file="sunum.pptx"', "# a").label, "PowerPoint sunumu");
    assert.equal(describeFile("docx", "# a").name, "belge.docx");
    assert.equal(describeFile("xlsx", "a,b").name, "tablo.xlsx");

    assert.equal(describeFile('html file="a.html"', "<p>").document, "");
    assert.equal(describeFile('python file="a.py"', "x=1").previewable, false);

    assert.equal(documentKind("A.PDF"), "pdf");
    assert.equal(documentKind("a.pdf.txt"), "");
    assert.equal(kindOf("a.docx"), "docx");
    assert.equal(mimeForName("a.xlsx"), DOCUMENT_MIMES.xlsx);
});

test("requests: asking for a PDF / Word / Excel / PowerPoint is a file request", () => {

    for (const text of [
        "Bana bir PDF yap", "pdf olarak ver", "Excel tablosu hazırla", "word belgesi oluştur", "sunum hazırla",
        "PowerPoint sunumu yap", "3 slaytlık bir sunum hazırla", "rapor.docx oluştur", "bütçe tablosunu excel olarak ver",
        "make a pdf of this", "create a PowerPoint presentation", "generate an excel spreadsheet", "özgeçmişimi word olarak hazırla"
    ]) assert.equal(isFileRequest(text), true, text);

    for (const text of ["Word nedir?", "excel nasıl çalışır", "Bu pdf'i özetle", "sunum yapmak için ipuçları ver mi", "wordpress kurulumu", "merhaba"]) {

        assert.equal(isFileRequest(text), false, text);
    }
});

test("cards: a fingerprint tells two documents apart", () => {

    assert.equal(hashText("a"), hashText("a"));
    assert.notEqual(hashText("a"), hashText("b"));
    assert.notEqual(hashText("ab"), hashText("ba"));
    assert.equal(typeof hashText(""), "string");
});

// ----------------------------------------------------------
// Export menu
// ----------------------------------------------------------

test("export: the menu offers PDF, Word and Markdown, and names the file after the answer's title", () => {

    assert.deepEqual(EXPORT_FORMATS.map(format => format.key), ["pdf", "docx", "md"]);

    assert.equal(exportFileName("# Tatil Planı: 3 Gün!\n\nİlk gün...", "pdf"), "tatil-plani-3-gun.pdf");
    assert.equal(exportFileName("# Özet\n\nmetin", "docx"), "ozet.docx");
    assert.equal(exportFileName("Tabii, işte kısa bir özet hazırladım.", "md"), "tabii-iste-kisa-bir-ozet-hazirladim.md");
    assert.equal(exportFileName("", "pdf"), "lotus-yanit.pdf");
    assert.equal(exportFileName("???", "md"), "lotus-yanit.md");
    assert.equal(exportFileName("# x", "bilinmeyen"), "x.pdf");

    assert.ok(exportBaseName("# " + "uzun başlık ".repeat(30)).length <= 40);
});

test("export: only a real answer gets the menu", () => {

    assert.equal(canExport("Merhaba!"), false);
    assert.equal(canExport(""), false);
    assert.equal(canExport(null), false);
    assert.equal(canExport("# Rapor\n\n" + "Bu bir cevap. ".repeat(10)), true);
});

/**
 * ==========================================================
 * Lotus AI - Belge motoru: PDF yazıcısı
 * ==========================================================
 * Blocks (js/docs/markdownModel.js) → a real PDF, written by hand, no library:
 * A4 pages, headings, paragraphs that wrap, bold / italic / code / links
 * (clickable), bullet and numbered lists, tables with a repeated header row,
 * code blocks, quotes, rules, and "Sayfa X / Y" in the footer.
 *
 * Fonts are the PDF core fonts (Helvetica, Courier), so a file is small and
 * opens everywhere. Turkish letters (Ğ ğ İ ı Ş ş) are not in the standard
 * WinAnsi set; they sit on six unused codes via /Differences, which the core
 * fonts honour. Letters a core font cannot show (emoji, ₺ …) are replaced by
 * a plain stand-in ("TL", "->", "[x]") or dropped — never a broken box.
 *
 * Text positions come from the real Helvetica metrics (js/docs/pdfMetrics.js).
 * ==========================================================
 */

import { HELVETICA, HELVETICA_BOLD, CP1252_HIGH } from "./pdfMetrics.js";
import { plainText, titleOf } from "./markdownModel.js";

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = { left: 56, right: 56, top: 56, bottom: 66 };
const WIDTH = PAGE.width - MARGIN.left - MARGIN.right;

const ACCENT = [0.298, 0.114, 0.584];
const INK = [0.1, 0.1, 0.14];
const MUTED = [0.35, 0.37, 0.42];
const LINK = [0.02, 0.39, 0.76];
const CODE_BG = [0.945, 0.933, 0.973];
const RULE = [0.79, 0.76, 0.87];
const HEAD_BG = [0.929, 0.906, 0.965];

// ----------------------------------------------------------
// Characters
// ----------------------------------------------------------

const TURKISH = { "Ğ": 0x7F, "ğ": 0x81, "İ": 0x8D, "ı": 0x8F, "Ş": 0x90, "ş": 0x9D };

/** What a core font cannot show, and what stands in for it. */
const STAND_IN = {
    "₺": "TL", "→": "->", "←": "<-", "↔": "<->", "⇒": "=>", "≥": ">=", "≤": "<=", "≠": "!=", "≈": "~", "−": "-", "‑": "-", "‒": "-",
    "✓": "v", "✔": "v", "✗": "x", "✘": "x", "☐": "[ ]", "☑": "[x]", "☒": "[x]", "★": "*", "☆": "*", "▪": "-", "◦": "-", "▶": ">", "►": ">",
    "\u00A0": " ", "\u2009": " ", "\u200A": " ", "\u2002": " ", "\u2003": " ", "\u202F": " ", "\u2028": " ",
    "\u200B": "", "\uFEFF": "", "\u00AD": "", "′": "'", "″": '"', "∙": "•", "∗": "*"
};

/** Text → the byte codes of our font encoding (an array of numbers 0-255). */
export function encodeText(text) {

    const codes = [];

    for (const char of String(text ?? "").normalize("NFC")) {

        const point = char.codePointAt(0);

        if (char === "\n" || char === "\t") { codes.push(0x20); continue; }

        if (point < 0x20 || point === 0x7F) continue;

        if (char in STAND_IN) {

            for (const part of STAND_IN[char]) codes.push(...encodeText(part).slice(0, 1));

            continue;
        }

        if (char in TURKISH) { codes.push(TURKISH[char]); continue; }

        if (point <= 0x7E || (point >= 0xA0 && point <= 0xFF)) { codes.push(point); continue; }

        if (char in CP1252_HIGH) { codes.push(CP1252_HIGH[char]); continue; }

        // combining marks and emoji parts vanish; any other letter becomes a question mark
        if (/[\p{M}\p{Cf}\p{Emoji_Presentation}\p{Extended_Pictographic}️]/u.test(char)) continue;

        codes.push(0x3F);
    }

    return codes;
}

const hex = codes => codes.map(code => code.toString(16).padStart(2, "0")).join("");

/** The text as the PDF will show it (what encodeText keeps), for tests and width. */
export function widthOf(text, font, size) {

    const bold = font === "F2" || font === "F4";

    const table = bold ? HELVETICA_BOLD : HELVETICA;

    let total = 0;

    for (const code of encodeText(text)) total += font === "F5" ? 600 : (table[code - 32] ?? 556);

    return (total * size) / 1000;
}

// ----------------------------------------------------------
// Page canvas
// ----------------------------------------------------------

const num = value => (Math.round(value * 100) / 100).toString();

const colour = ([r, g, b]) => `${num(r)} ${num(g)} ${num(b)}`;

class Canvas {

    constructor() {

        this.pages = [];
        this.y = MARGIN.top;

        this.newPage();
    }

    newPage() {

        this.pages.push({ ops: [], links: [] });

        this.y = MARGIN.top;
    }

    get page() { return this.pages[this.pages.length - 1]; }

    get atTop() { return this.y <= MARGIN.top + 0.01; }

    get room() { return PAGE.height - MARGIN.bottom - this.y; }

    ensure(height) {

        if (height > this.room && !this.atTop) this.newPage();
    }

    text(x, baseline, codes, font, size, rgb) {

        if (!codes.length) return;

        this.page.ops.push(`BT /${font} ${num(size)} Tf ${colour(rgb)} rg ${num(x)} ${num(PAGE.height - baseline)} Td <${hex(codes)}> Tj ET`);
    }

    rect(x, top, width, height, rgb, stroke = false) {

        this.page.ops.push(`${stroke ? "0.5 w " : ""}${colour(rgb)} ${stroke ? "RG" : "rg"} ${num(x)} ${num(PAGE.height - top - height)} ${num(width)} ${num(height)} re ${stroke ? "S" : "f"}`);
    }

    line(x1, y1, x2, y2, rgb, weight = 0.6) {

        this.page.ops.push(`${colour(rgb)} RG ${num(weight)} w ${num(x1)} ${num(PAGE.height - y1)} m ${num(x2)} ${num(PAGE.height - y2)} l S`);
    }

    link(x, top, width, height, url) {

        this.page.links.push({ x, y: PAGE.height - top - height, width, height, url });
    }
}

// ----------------------------------------------------------
// Text layout
// ----------------------------------------------------------

const fontOf = (run, boldAll = false, italicAll = false) => {

    if (run.code) return "F5";

    const bold = run.b || boldAll;
    const italic = run.i || italicAll;

    return bold && italic ? "F4" : bold ? "F2" : italic ? "F3" : "F1";
};

/**
 * Runs → wrapped lines. Each line: { items: [{ text, font, size, width, rgb, href?, strike? }], width }.
 */
export function layoutRuns(runs, maxWidth, { size = 11, boldAll = false, italicAll = false, rgb = INK } = {}) {

    const lines = [];

    let line = { items: [], width: 0 };

    const breakLine = () => {

        // trailing spaces do not count
        while (line.items.length && !line.items[line.items.length - 1].text.trim()) line.width -= line.items.pop().width;

        lines.push(line);

        line = { items: [], width: 0 };
    };

    const add = (text, run, font) => {

        const itemSize = run.code ? size * 0.92 : size;

        const width = widthOf(text, font, itemSize);

        line.items.push({ text, font, size: itemSize, width, rgb: run.href ? LINK : run.code ? [0.4, 0.1, 0.45] : rgb, href: run.href, strike: run.s });

        line.width += width;
    };

    for (const run of runs ?? []) {

        const font = fontOf(run, boldAll, italicAll);

        const itemSize = run.code ? size * 0.92 : size;

        for (const token of String(run.text).replace(/\n/g, " ").match(/\s+|\S+/g) ?? []) {

            const isSpace = /^\s/.test(token);

            if (isSpace) {

                if (line.items.length) add(" ", run, font);

                continue;
            }

            const width = widthOf(token, font, itemSize);

            if (line.width + width > maxWidth && line.items.length) breakLine();

            if (width <= maxWidth) { add(token, run, font); continue; }

            // a word longer than the line (a URL): cut it where it no longer fits
            let rest = [...token];

            while (rest.length) {

                let take = rest.length;

                while (take > 1 && line.width + widthOf(rest.slice(0, take).join(""), font, itemSize) > maxWidth) take--;

                if (line.width + widthOf(rest.slice(0, take).join(""), font, itemSize) > maxWidth && line.items.length) { breakLine(); continue; }

                add(rest.slice(0, take).join(""), run, font);

                rest = rest.slice(take);

                if (rest.length) breakLine();
            }
        }
    }

    if (line.items.length || !lines.length) breakLine();

    return lines;
}

/** Draws wrapped lines at x, breaking pages between lines. Returns nothing; moves the cursor. */
function drawLines(canvas, lines, { x, leading, align = "left", width = WIDTH }) {

    for (const line of lines) {

        canvas.ensure(leading);

        const top = canvas.y;

        let cursor = align === "center" ? x + (width - line.width) / 2 : align === "right" ? x + width - line.width : x;

        const size = Math.max(...line.items.map(item => item.size), 0);

        const baseline = top + leading * 0.5 + size * 0.34;

        for (const item of line.items) {

            canvas.text(cursor, baseline, encodeText(item.text), item.font, item.size, item.rgb);

            if (item.href) {

                canvas.line(cursor, baseline + 1.6, cursor + item.width, baseline + 1.6, item.rgb, 0.5);
                canvas.link(cursor, top, item.width, leading, item.href);
            }

            if (item.strike) canvas.line(cursor, baseline - item.size * 0.3, cursor + item.width, baseline - item.size * 0.3, item.rgb, 0.6);

            cursor += item.width;
        }

        canvas.y += leading;
    }
}

// ----------------------------------------------------------
// Blocks
// ----------------------------------------------------------

const HEADING = { 1: 22, 2: 17, 3: 14, 4: 12.5, 5: 11.5, 6: 11 };

function heading(canvas, block) {

    const size = HEADING[block.level] ?? 11;

    const leading = size * 1.3;

    const lines = layoutRuns(block.runs, WIDTH, { size, boldAll: true, rgb: block.level <= 3 ? ACCENT : INK });

    // a heading never sits alone at the bottom of a page
    canvas.ensure(leading * lines.length + 40);

    if (!canvas.atTop) canvas.y += block.level === 1 ? 16 : block.level === 2 ? 14 : 10;

    drawLines(canvas, lines, { x: MARGIN.left, leading });

    if (block.level === 1) {

        canvas.y += 2;

        canvas.line(MARGIN.left, canvas.y, MARGIN.left + WIDTH, canvas.y, ACCENT, 1.2);

        canvas.y += 7;

    } else {

        canvas.y += block.level === 2 ? 4 : 3;
    }
}

function paragraph(canvas, block) {

    drawLines(canvas, layoutRuns(block.runs, WIDTH), { x: MARGIN.left, leading: 15.4 });

    canvas.y += 6;
}

function list(canvas, block) {

    for (const item of block.items) {

        const indent = 14 + item.depth * 18;

        const textX = MARGIN.left + indent + 14;

        const lines = layoutRuns(item.runs, WIDTH - indent - 14);

        canvas.ensure(15.4);

        const top = canvas.y;

        const baseline = top + 15.4 * 0.5 + 11 * 0.34;

        let mark;

        if (item.checked !== undefined) mark = item.checked ? "[x]" : "[ ]";
        else if (item.ordered) mark = `${item.number}.`;
        else mark = item.depth === 0 ? "•" : "–";

        const font = item.checked !== undefined ? "F5" : "F1";

        const markWidth = widthOf(mark, font, item.checked !== undefined ? 9 : 11);

        canvas.text(textX - 5 - markWidth, baseline, encodeText(mark), font, item.checked !== undefined ? 9 : 11, ACCENT);

        drawLines(canvas, lines, { x: textX, leading: 15.4 });

        canvas.y += 2.5;
    }

    canvas.y += 4;
}

function codeBlock(canvas, block) {

    const size = 9;

    const charWidth = 0.6 * size;

    const inner = WIDTH - 16;

    const perLine = Math.max(10, Math.floor(inner / charWidth));

    const rows = [];

    for (const raw of String(block.text).split("\n")) {

        const text = raw.replace(/\s+$/, "");

        if (!text) { rows.push(""); continue; }

        for (let start = 0; start < text.length; start += perLine) rows.push(text.slice(start, start + perLine));
    }

    const leading = 12.2;

    canvas.y += 2;

    rows.forEach((row, index) => {

        canvas.ensure(leading + 8);

        const first = index === 0;
        const last = index === rows.length - 1;

        // one slice of the grey panel per line, so it can run over a page break
        canvas.rect(MARGIN.left, canvas.y - (first ? 0 : 0.4), WIDTH, leading + (first ? 6 : 0) + (last ? 6 : 0) + 0.4, CODE_BG);

        if (first) canvas.y += 6;

        canvas.text(MARGIN.left + 8, canvas.y + leading * 0.5 + size * 0.34, encodeText(row), "F5", size, INK);

        canvas.y += leading;

        if (last) canvas.y += 6;
    });

    canvas.y += 8;
}

function quote(canvas, block) {

    const lines = layoutRuns(block.runs, WIDTH - 16, { italicAll: true, rgb: MUTED });

    const start = canvas.y;

    const startPage = canvas.pages.length;

    drawLines(canvas, lines, { x: MARGIN.left + 14, leading: 15.4 });

    // the bar beside the text (only on the first page of a long quote)
    const barBottom = canvas.pages.length === startPage ? canvas.y : PAGE.height - MARGIN.bottom;

    canvas.pages[startPage - 1].ops.push(`${colour([0.655, 0.545, 0.98])} rg ${num(MARGIN.left)} ${num(PAGE.height - barBottom)} 3 ${num(barBottom - start)} re f`);

    canvas.y += 8;
}

function rule(canvas) {

    canvas.ensure(20);

    canvas.y += 8;

    canvas.line(MARGIN.left, canvas.y, MARGIN.left + WIDTH, canvas.y, RULE, 0.8);

    canvas.y += 10;
}

/** Column widths: as wide as the content wants, squeezed (by what can wrap) to fit the page. */
export function columnWidths(minimum, preferred, available) {

    const count = minimum.length;

    const sumMin = minimum.reduce((a, b) => a + b, 0);
    const sumPref = preferred.reduce((a, b) => a + b, 0);

    if (sumPref <= available) {

        const spare = available - sumPref;

        return preferred.map(width => width + (spare * width) / sumPref);
    }

    if (sumMin >= available) return minimum.map(width => (width * available) / sumMin);

    const room = available - sumMin;

    const want = preferred.map((width, index) => Math.max(0, width - minimum[index]));

    const wantTotal = want.reduce((a, b) => a + b, 0) || count;

    return minimum.map((width, index) => width + (room * (want[index] || 1)) / wantTotal);
}

function table(canvas, block) {

    const pad = { x: 5, y: 4 };

    const size = 9.5;

    const leading = 12.6;

    const columns = Math.max(1, block.header.length);

    const grid = [block.header, ...block.rows];

    const minimum = Array.from({ length: columns }, () => 24);
    const preferred = Array.from({ length: columns }, () => 24);

    grid.forEach((row, rowIndex) => row.forEach((runs, column) => {

        const bold = rowIndex === 0;

        const font = bold ? "F2" : "F1";

        const text = plainText(runs);

        const longestWord = Math.max(0, ...text.split(/\s+/).map(word => widthOf(word, font, size)));

        minimum[column] = Math.max(minimum[column], Math.min(longestWord + pad.x * 2 + 1, WIDTH / 2));
        preferred[column] = Math.max(preferred[column], widthOf(text, font, size) + pad.x * 2 + 1);
    }));

    const widths = columnWidths(minimum, preferred, WIDTH);

    const prepare = (row, rowIndex) => {

        const cells = row.map((runs, column) => layoutRuns(runs, widths[column] - pad.x * 2, { size, boldAll: rowIndex === 0, rgb: INK }).slice(0, 40));

        const lines = Math.max(1, ...cells.map(cell => cell.length));

        return { cells, height: lines * leading + pad.y * 2 };
    };

    const drawRow = (prepared, header) => {

        canvas.ensure(prepared.height);

        const top = canvas.y;

        let x = MARGIN.left;

        prepared.cells.forEach((lines, column) => {

            if (header) canvas.rect(x, top, widths[column], prepared.height, HEAD_BG);

            canvas.rect(x, top, widths[column], prepared.height, RULE, true);

            const align = block.align[column] ?? "left";

            let lineTop = top + pad.y;

            for (const line of lines) {

                let cursor = align === "center" ? x + (widths[column] - line.width) / 2 : align === "right" ? x + widths[column] - pad.x - line.width : x + pad.x;

                const baseline = lineTop + leading * 0.5 + size * 0.34;

                for (const item of line.items) {

                    canvas.text(cursor, baseline, encodeText(item.text), item.font, item.size, item.rgb);

                    if (item.href) canvas.link(cursor, lineTop, item.width, leading, item.href);

                    cursor += item.width;
                }

                lineTop += leading;
            }

            x += widths[column];
        });

        canvas.y += prepared.height;
    };

    const head = prepare(block.header, 0);

    canvas.ensure(head.height + 40);

    drawRow(head, true);

    for (const row of block.rows) {

        const prepared = prepare(row, 1);

        // the header row again on a new page
        if (prepared.height > canvas.room && !canvas.atTop) {

            canvas.newPage();

            drawRow(head, true);
        }

        drawRow(prepared, false);
    }

    canvas.y += 10;
}

// ----------------------------------------------------------
// The file
// ----------------------------------------------------------

const asciiEscape = text => String(text).replace(/[\\()]/g, "\\$&");

const utf16Hex = text => `FEFF${[...String(text)].map(char => {

    const point = char.codePointAt(0);

    if (point > 0xFFFF) {

        const high = Math.floor((point - 0x10000) / 0x400) + 0xD800;
        const low = ((point - 0x10000) % 0x400) + 0xDC00;

        return high.toString(16).padStart(4, "0") + low.toString(16).padStart(4, "0");
    }

    return point.toString(16).padStart(4, "0");

}).join("")}`;

/**
 * @param {object[]} blocks  from parseMarkdown
 * @param {{ title?: string, author?: string, now?: Date }} [options]
 * @returns {{ bytes: Uint8Array, pages: number }}
 */
export function buildPdf(blocks, { title = "", author = "Lotus AI", now = new Date() } = {}) {

    const canvas = new Canvas();

    for (const block of blocks) {

        if (block.type === "heading") heading(canvas, block);
        else if (block.type === "paragraph") paragraph(canvas, block);
        else if (block.type === "list") list(canvas, block);
        else if (block.type === "code") codeBlock(canvas, block);
        else if (block.type === "quote") quote(canvas, block);
        else if (block.type === "hr") rule(canvas);
        else if (block.type === "table") table(canvas, block);
    }

    const total = canvas.pages.length;

    // Footer: "Sayfa 2 / 5"
    canvas.pages.forEach((page, index) => {

        const text = `Sayfa ${index + 1} / ${total}`;

        const codes = encodeText(text);

        const width = widthOf(text, "F1", 9);

        page.ops.push(`BT /F1 9 Tf ${colour(MUTED)} rg ${num((PAGE.width - width) / 2)} ${num(34)} Td <${hex(codes)}> Tj ET`);
    });

    // ---- objects ----
    const objects = [];

    const add = body => { objects.push(body); return objects.length; };

    const catalog = add("");
    const pagesRoot = add("");

    const encoding = add("<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [127 /Gbreve 129 /gbreve 141 /Idotaccent 143 /dotlessi 144 /Scedilla 157 /scedilla] >>");

    const fonts = {};

    for (const [key, name] of [["F1", "Helvetica"], ["F2", "Helvetica-Bold"], ["F3", "Helvetica-Oblique"], ["F4", "Helvetica-BoldOblique"], ["F5", "Courier"]]) {

        fonts[key] = add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding ${encoding} 0 R >>`);
    }

    const fontDictionary = `<< ${Object.entries(fonts).map(([key, id]) => `/${key} ${id} 0 R`).join(" ")} >>`;

    const pageIds = [];

    for (const page of canvas.pages) {

        const content = page.ops.join("\n");

        const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);

        const annotations = page.links.map(link => add(
            `<< /Type /Annot /Subtype /Link /Rect [${num(link.x)} ${num(link.y)} ${num(link.x + link.width)} ${num(link.y + link.height)}] /Border [0 0 0] /A << /S /URI /URI (${asciiEscape(encodeURI(link.url).replace(/[^\x21-\x7E]/g, ""))}) >> >>`
        ));

        pageIds.push(add(
            `<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${num(PAGE.width)} ${num(PAGE.height)}] /Resources << /Font ${fontDictionary} >> /Contents ${contentId} 0 R`
            + (annotations.length ? ` /Annots [${annotations.map(id => `${id} 0 R`).join(" ")}]` : "") + " >>"
        ));
    }

    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "").replace(/^(\d{8})/, "D:$1");

    const info = add(`<< /Title <${utf16Hex(title || titleOf(blocks))}> /Author <${utf16Hex(author)}> /Producer (Lotus AI) /Creator (Lotus AI) /CreationDate (${stamp}) >>`);

    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRoot} 0 R /PageLayout /SinglePage /Lang (tr-TR) >>`;
    objects[pagesRoot - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(" ")}] >>`;

    // ---- the file: everything is ASCII, so a character is a byte ----
    let out = "%PDF-1.4\n%âãÏÓ\n";

    const offsets = [];

    objects.forEach((body, index) => {

        offsets.push(out.length);

        out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });

    const xref = out.length;

    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;

    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    // The four comment bytes after the header are Latin-1 (they only mark the file as binary).
    const bytes = new Uint8Array(out.length);

    for (let index = 0; index < out.length; index++) bytes[index] = out.charCodeAt(index) & 0xFF;

    return { bytes, pages: total };
}

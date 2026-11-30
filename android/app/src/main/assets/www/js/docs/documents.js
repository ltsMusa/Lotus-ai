/**
 * ==========================================================
 * Lotus AI - Belge motoru: tek giriş noktası
 * ==========================================================
 * The model writes TEXT: Markdown for a PDF / Word / PowerPoint file, CSV / a Markdown
 * table / JSON for an Excel file, inside a code block named "rapor.pdf", "teklif.docx",
 * "butce.xlsx", "sunum.pptx". This file turns that text into the real file, in the
 * browser — no server, no library, works offline:
 *
 *   buildDocument(name, source)  → { bytes, mime, kind, pages | slides | sheets }
 *   previewHtml(name, source)    → a self-contained page that shows what the file holds
 *   describeDocument(name, src)  → a short line for the card ("3 sayfa · 24 KB")
 *
 * Loaded on demand (dynamic import) by js/fileCards.js, so the chat starts as fast as before.
 * ==========================================================
 */

import { DOC_LIMITS, parseMarkdown, titleOf, safeUrl } from "./markdownModel.js";
import { buildDocx } from "./docxWriter.js";
import { buildPdf } from "./pdfWriter.js";
import { buildPptx, planSlides } from "./pptxWriter.js";
import { buildXlsx, parseSheets } from "./xlsxWriter.js";
import { formatSize } from "../fileDelivery.js";

export const DOCUMENT_KINDS = ["pdf", "docx", "xlsx", "pptx"];

export const DOCUMENT_MIMES = {
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
};

export const kindOf = name => {

    const ext = String(name ?? "").match(/\.([A-Za-z0-9]{1,8})$/)?.[1]?.toLowerCase() ?? "";

    return DOCUMENT_KINDS.includes(ext) ? ext : "";
};

const baseName = name => String(name ?? "").replace(/\.[A-Za-z0-9]{1,8}$/, "").replace(/[-_]+/g, " ").trim();

/**
 * Builds the file.
 * @param {string} name    "rapor.pdf" — the extension decides the format
 * @param {string} source  Markdown (pdf / docx / pptx) or CSV / table / JSON (xlsx)
 * @param {{ now?: Date, author?: string }} [options]
 * @returns {{ bytes: Uint8Array, mime: string, kind: string, title: string, pages?: number, slides?: number, sheets?: number }}
 */
export function buildDocument(name, source, { now = new Date(), author = "Lotus AI" } = {}) {

    const kind = kindOf(name);

    if (!kind) throw new Error("Bu dosya türü desteklenmiyor.");

    const text = String(source ?? "");

    if (text.length > DOC_LIMITS.chars) throw new Error("Belge çok uzun.");

    const mime = DOCUMENT_MIMES[kind];

    if (kind === "xlsx") {

        const sheets = parseSheets(text);

        const title = baseName(name) || "Tablo";

        return { bytes: buildXlsx(sheets, { title, author, now }), mime, kind, title, sheets: sheets.length };
    }

    const blocks = parseMarkdown(text);

    const title = titleOf(blocks, baseName(name) || "Belge");

    if (kind === "docx") return { bytes: buildDocx(blocks, { title, author, now }), mime, kind, title };

    if (kind === "pptx") {

        const result = buildPptx(blocks, { title, author, now });

        return { bytes: result.bytes, mime, kind, title, slides: result.slides };
    }

    const result = buildPdf(blocks, { title, author, now });

    return { bytes: result.bytes, mime, kind, title, pages: result.pages };
}

/** "3 sayfa · 24 KB" — builds the file to find out. Returns "" when the source cannot be built. */
export function describeDocument(name, source) {

    try {

        const built = buildDocument(name, source);

        const parts = [];

        if (built.pages) parts.push(`${built.pages} sayfa`);
        if (built.slides) parts.push(`${built.slides} slayt`);
        if (built.sheets) parts.push(built.sheets > 1 ? `${built.sheets} sayfa` : "1 sayfa");

        parts.push(formatSize(built.bytes.length));

        return parts.join(" · ");

    } catch {

        return "";
    }
}

// ----------------------------------------------------------
// Preview: what the file holds, as a page
// ----------------------------------------------------------

const esc = value => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function runsHtml(runs) {

    return (runs ?? []).map(run => {

        let html = esc(run.text);

        if (run.code) html = `<code>${html}</code>`;
        if (run.b) html = `<b>${html}</b>`;
        if (run.i) html = `<i>${html}</i>`;
        if (run.s) html = `<s>${html}</s>`;

        return run.href && safeUrl(run.href) ? `<span class="link" title="${esc(run.href)}">${html}</span>` : html;

    }).join("");
}

function listHtml(block) {

    let html = "";

    for (const item of block.items) {

        const mark = item.checked === undefined ? (item.ordered ? `${item.number ?? ""}.` : "•") : item.checked ? "☑" : "☐";

        html += `<div class="li" style="margin-left:${item.depth * 22}px"><span class="mark">${esc(mark)}</span><span>${runsHtml(item.runs)}</span></div>`;
    }

    return `<div class="list">${html}</div>`;
}

function tableHtml(block) {

    const cell = (runs, tag, align) => `<${tag}${align && align !== "left" ? ` style="text-align:${align}"` : ""}>${runsHtml(runs)}</${tag}>`;

    return `<div class="scroll"><table><thead><tr>${block.header.map((runs, index) => cell(runs, "th", block.align[index])).join("")}</tr></thead>`
        + `<tbody>${block.rows.map(row => `<tr>${row.map((runs, index) => cell(runs, "td", block.align[index])).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function blocksHtml(blocks) {

    return blocks.map(block => {

        if (block.type === "heading") return `<h${Math.min(block.level, 6)}>${runsHtml(block.runs)}</h${Math.min(block.level, 6)}>`;
        if (block.type === "paragraph") return `<p>${runsHtml(block.runs)}</p>`;
        if (block.type === "list") return listHtml(block);
        if (block.type === "code") return `<pre>${esc(block.text)}</pre>`;
        if (block.type === "quote") return `<blockquote>${runsHtml(block.runs)}</blockquote>`;
        if (block.type === "hr") return "<hr>";
        if (block.type === "table") return tableHtml(block);

        return "";

    }).join("\n");
}

function slidesHtml(blocks) {

    return planSlides(blocks).map((slide, index) => {

        const items = slide.items.map(item => {

            const depth = item.depth * 18;

            const mark = item.kind === "bullet" ? "•" : item.kind === "number" ? "▸" : "";

            return `<div class="si${item.kind === "code" ? " code" : ""}" style="margin-left:${depth}px">${mark ? `<span class="mark">${mark}</span>` : ""}<span>${runsHtml(item.runs)}</span></div>`;

        }).join("");

        const tables = slide.tables.map(tableHtml).join("");

        return `<section class="slide${slide.layout === "title" ? " cover" : ""}"><small>${index + 1}</small>`
            + `${slide.title ? `<h2>${esc(slide.title)}</h2>` : ""}${items}${tables}</section>`;

    }).join("\n");
}

function sheetsHtml(sheets) {

    const MAX_ROWS = 200;

    return sheets.map(sheet => {

        const rows = sheet.rows.slice(0, MAX_ROWS);

        const width = Math.max(1, ...rows.map(row => row.length));

        const body = rows.map((row, index) => {

            const cells = Array.from({ length: width }, (_, at) => `<${index === 0 ? "th" : "td"}>${esc(row[at] ?? "")}</${index === 0 ? "th" : "td"}>`).join("");

            return `<tr>${cells}</tr>`;

        }).join("");

        const more = sheet.rows.length > MAX_ROWS ? `<p class="note">İlk ${MAX_ROWS} satır gösteriliyor; indirdiğin dosyada ${sheet.rows.length} satırın tamamı var.</p>` : "";

        return `<h3>${esc(sheet.name)}</h3><div class="scroll"><table>${body}</table></div>${more}`;

    }).join("\n");
}

const PAGE_CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;padding:16px;background:#ece8f5;color:#1f1b2e;font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.paper{max-width:820px;margin:0 auto;background:#fff;padding:36px 34px;border-radius:6px;box-shadow:0 2px 16px rgba(46,16,101,.18)}
h1,h2,h3,h4,h5,h6{color:#2e1065;line-height:1.25;margin:1.2em 0 .45em}
h1{font-size:1.9em;margin-top:0;border-bottom:2px solid #a78bfa;padding-bottom:.25em}
h2{font-size:1.45em}h3{font-size:1.2em}
p{margin:.6em 0;overflow-wrap:anywhere}
.link{color:#0563c1;text-decoration:underline}
code{font-family:Consolas,ui-monospace,monospace;background:#f0ecfa;color:#5b21b6;padding:0 .25em;border-radius:3px;font-size:.92em}
pre{background:#f6f4fb;border:1px solid #ddd6fe;border-radius:6px;padding:10px 12px;overflow:auto;font:13px/1.45 Consolas,ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
blockquote{margin:.8em 0;padding:.2em 1em;border-left:4px solid #a78bfa;color:#4b4560;background:#faf8ff}
hr{border:0;border-top:1px solid #ddd6fe;margin:1.2em 0}
.li{display:flex;gap:.55em;margin:.2em 0}.mark{color:#6d28d9;flex:none;min-width:1.2em}
.scroll{overflow-x:auto;margin:.8em 0}
table{border-collapse:collapse;min-width:100%}
th,td{border:1px solid #cfc7e6;padding:6px 10px;text-align:left;vertical-align:top}
th{background:#6d28d9;color:#fff}
.slide{position:relative;max-width:820px;margin:0 auto 16px;aspect-ratio:16/9;background:#fff;border-radius:6px;box-shadow:0 2px 16px rgba(46,16,101,.18);padding:22px 28px;border-top:6px solid #6d28d9}
.slide h2{margin:0 0 .6em;font-size:1.45em}
.slide small{position:absolute;right:12px;bottom:8px;color:#9a8fc0}
.slide.cover{background:linear-gradient(135deg,#2e1065,#5b21b6);color:#fff;display:flex;flex-direction:column;justify-content:center;border-top:0}
.slide.cover h2{color:#fff;font-size:2em}.slide.cover .si{color:#ddd6fe}.slide.cover small{color:#c4b5fd}
.si{display:flex;gap:.5em;margin:.25em 0}.si.code{font-family:Consolas,ui-monospace,monospace;font-size:.85em}
.note{color:#6b6485;font-size:.9em}
.empty{max-width:820px;margin:0 auto;color:#6b6485}
`;

/**
 * The page the preview shows. Everything comes from escaped text; it holds no script and links do nothing.
 * @returns {string}
 */
export function previewHtml(name, source) {

    const kind = kindOf(name);

    const text = String(source ?? "");

    let body = "";

    if (kind === "xlsx") {

        const sheets = parseSheets(text);

        body = `<div class="paper">${sheetsHtml(sheets)}</div>`;

    } else {

        const blocks = parseMarkdown(text);

        body = kind === "pptx" ? slidesHtml(blocks) : `<div class="paper">${blocksHtml(blocks)}</div>`;
    }

    return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${PAGE_CSS}</style></head><body>${body || '<p class="empty">Belge boş.</p>'}</body></html>`;
}

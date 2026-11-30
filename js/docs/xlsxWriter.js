/**
 * ==========================================================
 * Lotus AI - Belge motoru: Excel (.xlsx) yazıcısı
 * ==========================================================
 * What Lotus writes for a spreadsheet: CSV (comma, semicolon or tab), Markdown
 * tables, or JSON (rows, objects, or { "Sayfa": rows }). A heading before a
 * table / CSV block names its sheet ("## Ocak" → sheet "Ocak"). Cells are typed:
 * numbers, "25,50", "%12", dates (2026-11-29) and formulas (=SUM(B2:B5), also
 * =TOPLA(B2:B5)). The first row is a styled, frozen header with filters;
 * columns are sized to their content; a "Toplam" row is bold.
 *
 * Pure: `parseSheets` and `inferCell` are tested with plain node.
 * ==========================================================
 */

import { buildZip } from "../fileDelivery.js";
import { parseMarkdown, plainText, xmlText, xmlAttr } from "./markdownModel.js";

export const SHEET_LIMITS = { rows: 20000, columns: 200, cellChars: 32000, sheets: 30 };

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ----------------------------------------------------------
// Reading the source
// ----------------------------------------------------------

/** "a,b;c" → the delimiter the first line uses most (outside quotes). */
function detectDelimiter(text) {

    const line = text.split("\n").find(row => row.trim()) ?? "";

    const counts = { ",": 0, ";": 0, "\t": 0, "|": 0 };

    let quoted = false;

    for (const char of line) {

        if (char === '"') quoted = !quoted;
        else if (!quoted && char in counts) counts[char]++;
    }

    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];

    return best[1] > 0 ? best[0] : ",";
}

/** CSV with quotes ("a,b", "he said ""hi""", line breaks inside quotes). */
export function parseCsv(text, delimiter = detectDelimiter(text)) {

    const rows = [];

    let row = [];
    let cell = "";
    let quoted = false;

    const source = String(text ?? "").replace(/\r\n?/g, "\n");

    for (let index = 0; index < source.length; index++) {

        const char = source[index];

        if (quoted) {

            if (char === '"' && source[index + 1] === '"') { cell += '"'; index++; }
            else if (char === '"') quoted = false;
            else cell += char;

        } else if (char === '"' && !cell.trim()) {

            quoted = true;
            cell = "";

        } else if (char === delimiter) {

            row.push(cell.trim());
            cell = "";

        } else if (char === "\n") {

            row.push(cell.trim());
            cell = "";

            if (row.some(value => value !== "")) rows.push(row);

            row = [];

        } else {

            cell += char;
        }

        if (rows.length >= SHEET_LIMITS.rows) break;
    }

    row.push(cell.trim());

    if (row.some(value => value !== "")) rows.push(row);

    return rows.map(values => values.slice(0, SHEET_LIMITS.columns));
}

const SHEET_HEADING = /^\s*(?:#{1,4}\s+|---+\s*(?:sayfa|sheet)\s*:?\s*|(?:sayfa|sheet)\s*:\s*)(.+?)\s*-*\s*$/i;

/** A name Excel accepts: no []:*?/\, at most 31 characters, not empty. */
export function sheetName(raw, fallback) {

    const clean = String(raw ?? "").replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().replace(/^'+|'+$/g, "").slice(0, 31).trim();

    return clean || fallback;
}

function uniqueSheetNames(sheets) {

    const used = new Set();

    return sheets.map((sheet, index) => {

        let name = sheetName(sheet.name, `Sayfa${index + 1}`);

        let counter = 2;

        while (used.has(name.toLowerCase())) {

            const suffix = ` (${counter++})`;

            name = `${name.slice(0, 31 - suffix.length)}${suffix}`;
        }

        used.add(name.toLowerCase());

        return { ...sheet, name };
    });
}

const cellText = value => {

    if (value === null || value === undefined) return "";

    if (typeof value === "object") return JSON.stringify(value);

    return String(value);
};

function fromJson(data) {

    const rowsOf = list => {

        if (!Array.isArray(list)) return [];

        if (list.every(item => Array.isArray(item))) return list.map(row => row.map(cellText));

        if (list.every(item => item && typeof item === "object" && !Array.isArray(item))) {

            const keys = [...new Set(list.flatMap(item => Object.keys(item)))];

            return [keys, ...list.map(item => keys.map(key => cellText(item[key])))];
        }

        return list.map(item => [cellText(item)]);
    };

    if (Array.isArray(data)) return [{ name: "", rows: rowsOf(data) }];

    if (data && typeof data === "object") {

        const entries = Object.entries(data).filter(([, value]) => Array.isArray(value));

        if (entries.length) return entries.map(([name, value]) => ({ name, rows: rowsOf(value) }));
    }

    return [];
}

/**
 * The source text → sheets [{ name, rows: string[][] }].
 */
export function parseSheets(source) {

    const text = String(source ?? "").replace(/^﻿/, "");

    const trimmed = text.trim();

    if (/^[[{]/.test(trimmed)) {

        try {

            const sheets = fromJson(JSON.parse(trimmed)).filter(sheet => sheet.rows.length);

            if (sheets.length) return uniqueSheetNames(sheets.slice(0, SHEET_LIMITS.sheets)).map(sheet => ({ name: sheet.name, rows: sheet.rows.slice(0, SHEET_LIMITS.rows).map(row => row.slice(0, SHEET_LIMITS.columns)) }));

        } catch {

            // not JSON after all: read it as CSV / table
        }
    }

    // Split into sections at the sheet headings
    const sections = [];

    let current = { name: "", lines: [] };

    for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {

        const heading = line.match(SHEET_HEADING);

        if (heading && !line.includes("|")) {

            if (current.lines.some(item => item.trim())) sections.push(current);

            current = { name: heading[1].replace(/\*+/g, "").trim(), lines: [] };

            continue;
        }

        current.lines.push(line);
    }

    if (current.lines.some(item => item.trim())) sections.push(current);

    const sheets = [];

    for (const section of sections) {

        const body = section.lines.join("\n");

        const tables = parseMarkdown(body).filter(block => block.type === "table");

        if (tables.length) {

            tables.forEach((table, index) => {

                sheets.push({
                    name: section.name ? (index ? `${section.name} ${index + 1}` : section.name) : "",
                    rows: [table.header.map(plainText), ...table.rows.map(row => row.map(plainText))]
                });
            });

            continue;
        }

        // Plain CSV: drop surrounding prose lines that have no delimiter at all
        const rows = parseCsv(body);

        if (rows.length) sheets.push({ name: section.name, rows });
    }

    return uniqueSheetNames(sheets.slice(0, SHEET_LIMITS.sheets));
}

// ----------------------------------------------------------
// Cells
// ----------------------------------------------------------

/** Turkish function names → the English names a file must carry. */
const FUNCTIONS = {
    TOPLA: "SUM", ORTALAMA: "AVERAGE", MAK: "MAX", "MİN": "MIN", MIN: "MIN", "EĞER": "IF", EGER: "IF",
    "EĞERSAY": "COUNTIF", EGERSAY: "COUNTIF", ETOPLA: "SUMIF", SAY: "COUNT", "DOLU_SAY": "COUNTA", DOLU_SAY: "COUNTA",
    YUVARLA: "ROUND", "ÇARPIM": "PRODUCT", CARPIM: "PRODUCT", "DÜŞEYARA": "VLOOKUP", DUSEYARA: "VLOOKUP",
    "BUGÜN": "TODAY", BUGUN: "TODAY", "ŞİMDİ": "NOW", SIMDI: "NOW", MUTLAK: "ABS", KAREKÖK: "SQRT", "BİRLEŞTİR": "CONCATENATE"
};

/** =TOPLA(B2;B5) → SUM(B2,B5). Strings in quotes stay as they are. */
export function normalizeFormula(text) {

    const body = String(text ?? "").trim().replace(/^=/, "");

    let out = "";
    let quoted = false;

    for (let index = 0; index < body.length; index++) {

        const char = body[index];

        if (char === '"') quoted = !quoted;

        out += !quoted && char === ";" ? "," : char;
    }

    return out.replace(/([A-Za-zÇĞİÖŞÜçğıöşü_]+)\(/g, (all, name) => `${FUNCTIONS[name.toLocaleUpperCase("tr-TR")] ?? FUNCTIONS[name.toUpperCase()] ?? name}(`);
}

/** Formulas that reach out of the file (DDE, web calls, running programs) stay plain text. */
export function isSafeFormula(formula) {

    const text = String(formula ?? "");

    if (!text || text.length > 8000) return false;

    if (/(?:^|[^A-Za-z0-9_.])(?:WEBSERVICE|DDE|DDEINITIATE|CALL|REGISTER(?:\.ID)?|EXEC|SHELL|FILTERXML|RTD|HYPERLINK|IMPORTDATA|IMPORTXML|IMPORTHTML|IMPORTRANGE)\s*\(/i.test(text)) return false;

    // 'cmd'|'/c calc'!A1  — a DDE reference
    if (/['"]?[A-Za-z0-9_.]+['"]?\s*\|\s*['"][^'"]*['"]\s*!/.test(text)) return false;

    return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text);
}

const DAY = 86400000;

/** 2026-11-29 → Excel's day number */
const excelDate = (year, month, day) => Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / DAY);

/**
 * What a cell's text means.
 * @returns {{ kind: "empty" } | { kind: "text", text: string } | { kind: "number", value: number, format?: "percent" | "date" } | { kind: "formula", formula: string }}
 */
export function inferCell(raw) {

    const text = String(raw ?? "").trim();

    if (!text) return { kind: "empty" };

    if (text.startsWith("=") && text.length > 1) {

        const formula = normalizeFormula(text);

        return isSafeFormula(formula) ? { kind: "formula", formula } : { kind: "text", text };
    }

    // 1234  -12.5  (no leading zero, so codes like 0532… stay text; at most 15 digits, Excel's own limit)
    if (/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,12})?$/.test(text) && text.replace(/\D/g, "").length <= 15) return { kind: "number", value: Number(text) };

    // 25,50   1.234,56   -3,5
    if (/^-?(?:0|[1-9]\d{0,2}(?:\.\d{3})*|[1-9]\d*),\d{1,12}$/.test(text)) return { kind: "number", value: Number(text.replace(/\./g, "").replace(",", ".")) };

    // 1.234.567  (Turkish thousands, no decimals)
    if (/^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(text)) return { kind: "number", value: Number(text.replace(/\./g, "")) };

    // %12  12%  %12,5
    const percent = text.match(/^(?:%\s*(-?\d+(?:[.,]\d+)?)|(-?\d+(?:[.,]\d+)?)\s*%)$/);

    if (percent) return { kind: "number", value: Number((percent[1] ?? percent[2]).replace(",", ".")) / 100, format: "percent" };

    // 2026-11-29  29.11.2026  29/11/2026
    const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const tr = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);

    const parts = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : tr ? [Number(tr[3]), Number(tr[2]), Number(tr[1])] : null;

    if (parts) {

        const [year, month, day] = parts;

        const date = new Date(Date.UTC(year, month - 1, day));

        if (year >= 1900 && year <= 9999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return { kind: "number", value: excelDate(year, month, day), format: "date" };
    }

    return { kind: "text", text: text.slice(0, SHEET_LIMITS.cellChars) };
}

// ----------------------------------------------------------
// Writing
// ----------------------------------------------------------

/** A, B, … Z, AA … */
export function columnLetter(index) {

    let n = index + 1;

    let out = "";

    while (n > 0) {

        const rest = (n - 1) % 26;

        out = String.fromCharCode(65 + rest) + out;

        n = Math.floor((n - 1) / 26);
    }

    return out;
}

// cellXfs: 0 normal · 1 header · 2 percent · 3 date · 4 wrapped text · 5 bold (total row) · 6 bold number
const S = { normal: 0, header: 1, percent: 2, date: 3, wrap: 4, bold: 5 };

const stylesXml = () => `${HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + '<fonts count="3"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font>'
    + '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>'
    + '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font></fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FF6D28D9"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
    + '<border><left style="thin"><color rgb="FFC9C2DD"/></left><right style="thin"><color rgb="FFC9C2DD"/></right><top style="thin"><color rgb="FFC9C2DD"/></top><bottom style="thin"><color rgb="FFC9C2DD"/></bottom><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="6">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>'
    + '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>'
    + '<xf numFmtId="14" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>'
    + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function sheetXml(rows) {

    const data = rows.slice(0, SHEET_LIMITS.rows).map(row => row.slice(0, SHEET_LIMITS.columns));

    const columns = Math.max(1, ...data.map(row => row.length));

    const widths = Array.from({ length: columns }, () => 8);

    const lastRow = data.length;

    const totalRow = lastRow > 1 && /^(?:toplam|genel toplam|total|grand total)\b/i.test(String(data[lastRow - 1][0] ?? "").trim()) ? lastRow : 0;

    const sheetRows = data.map((row, rowIndex) => {

        const number = rowIndex + 1;

        const cells = [];

        for (let column = 0; column < columns; column++) {

            const ref = `${columnLetter(column)}${number}`;

            const cell = inferCell(row[column]);

            const header = rowIndex === 0;

            if (cell.kind === "empty") {

                cells.push(`<c r="${ref}" s="${header ? S.header : number === totalRow ? S.bold : S.normal}"/>`);

                continue;
            }

            if (cell.kind === "formula") {

                cells.push(`<c r="${ref}" s="${number === totalRow ? S.bold : S.normal}"><f>${xmlText(cell.formula)}</f></c>`);

                widths[column] = Math.max(widths[column], 12);

                continue;
            }

            if (cell.kind === "number" && !header) {

                const style = cell.format === "percent" ? S.percent : cell.format === "date" ? S.date : number === totalRow ? S.bold : S.normal;

                cells.push(`<c r="${ref}" s="${style}"><v>${cell.value}</v></c>`);

                widths[column] = Math.max(widths[column], String(row[column]).length + 2);

                continue;
            }

            const text = cell.kind === "number" ? String(row[column]).trim() : cell.text;

            const longest = Math.max(...text.split("\n").map(line => [...line].length));

            widths[column] = Math.max(widths[column], Math.min(60, longest + (header ? 4 : 2)));

            const style = header ? S.header : number === totalRow ? S.bold : (text.length > 60 || text.includes("\n")) ? S.wrap : S.normal;

            cells.push(`<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`);
        }

        return `<row r="${number}"${rowIndex === 0 ? ' ht="24" customHeight="1"' : ""}>${cells.join("")}</row>`;
    });

    const last = `${columnLetter(columns - 1)}${Math.max(1, lastRow)}`;

    return `${HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
        + `<dimension ref="A1:${last}"/>`
        + `<sheetViews><sheetView workbookViewId="0" showGridLines="0">${lastRow > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>' : ""}</sheetView></sheetViews>`
        + '<sheetFormatPr defaultRowHeight="15"/>'
        + `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${Math.min(60, Math.max(8, width))}" customWidth="1"/>`).join("")}</cols>`
        + `<sheetData>${sheetRows.join("")}</sheetData>`
        + (lastRow > 1 ? `<autoFilter ref="A1:${last}"/>` : "")
        + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
        + "</worksheet>";
}

/**
 * @param {{ name: string, rows: string[][] }[]} sheets
 * @param {{ title?: string, author?: string, now?: Date }} [options]
 * @returns {Uint8Array} an .xlsx file
 */
export function buildXlsx(sheets, { title = "", author = "Lotus AI", now = new Date() } = {}) {

    const list = uniqueSheetNames((sheets?.length ? sheets : [{ name: "", rows: [[""]] }]).slice(0, SHEET_LIMITS.sheets));

    const stamp = now.toISOString().replace(/\.\d+Z$/, "Z");

    const parts = [
        { name: "[Content_Types].xml", text: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
            + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            + list.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
            + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
            + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>' },
        { name: "_rels/.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
            + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>' },
        { name: "docProps/core.xml", text: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
            + `<dc:title>${xmlText(title || list[0].name)}</dc:title><dc:creator>${xmlText(author)}</dc:creator>`
            + `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>` },
        { name: "docProps/app.xml", text: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Lotus AI</Application></Properties>` },
        { name: "xl/workbook.xml", text: `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews>`
            + `<sheets>${list.map((sheet, index) => `<sheet name="${xmlAttr(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>`
            + '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>' },
        { name: "xl/_rels/workbook.xml.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
            + list.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")
            + `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
        { name: "xl/styles.xml", text: stylesXml() },
        ...list.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, text: sheetXml(sheet.rows) }))
    ];

    return buildZip(parts, now, { paths: true });
}

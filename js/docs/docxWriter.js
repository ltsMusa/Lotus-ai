/**
 * ==========================================================
 * Lotus AI - Belge motoru: Word (.docx) yazıcısı
 * ==========================================================
 * Blocks (js/docs/markdownModel.js) → a real Word file: headings, paragraphs
 * with bold / italic / code / links, bullet and numbered lists, tables with a
 * shaded header row, code blocks, quotes, rules, and "Sayfa X / Y" in the
 * footer. A .docx is a ZIP of XML parts; the ZIP writer is js/fileDelivery.js.
 * ==========================================================
 */

import { buildZip } from "../fileDelivery.js";
import { xmlText, xmlAttr, plainText, titleOf } from "./markdownModel.js";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Text width of the page in twips: A4 minus 2.5 cm margins. */
const TEXT_WIDTH = 9072;

const ACCENT = "4C1D95";
const TINT = "EDE7F6";

// ----------------------------------------------------------
// Runs
// ----------------------------------------------------------

function runXml(run, { bold = false, size = 0, color = "" } = {}) {

    const props = [];

    if (run.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
    if (run.b || bold) props.push("<w:b/>");
    if (run.i) props.push("<w:i/>");
    if (run.s) props.push("<w:strike/>");
    if (run.href) props.push('<w:color w:val="0563C1"/><w:u w:val="single"/>');
    else if (color) props.push(`<w:color w:val="${color}"/>`);
    if (run.code) props.push('<w:sz w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F1EEF8"/>');
    else if (size) props.push(`<w:sz w:val="${size}"/>`);

    const pr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";

    // Line breaks and tabs inside the text become real Word breaks.
    const body = String(run.text).split("\n").map(line =>
        line.split("\t").map(part => `<w:t xml:space="preserve">${xmlText(part)}</w:t>`).join("<w:tab/>")
    ).join("<w:br/>");

    return `<w:r>${pr}${body}</w:r>`;
}

/** The hyperlinks of the document: one relationship each. */
function makeLinks() {

    const list = [];

    return {
        list,
        idFor(url) {

            let index = list.indexOf(url);

            if (index === -1) { list.push(url); index = list.length - 1; }

            return `rIdL${index + 1}`;
        }
    };
}

function runsXml(runs, links, options) {

    return (runs ?? []).map(run => {

        const xml = runXml(run, options);

        return run.href ? `<w:hyperlink r:id="${links.idFor(run.href)}" w:history="1">${xml}</w:hyperlink>` : xml;

    }).join("");
}

// ----------------------------------------------------------
// Blocks
// ----------------------------------------------------------

function paragraph(inner, { style = "", props = "" } = {}) {

    const pr = `${style ? `<w:pStyle w:val="${style}"/>` : ""}${props}`;

    return `<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ""}${inner}</w:p>`;
}

function tableXml(block, links) {

    const columns = Math.max(1, block.header.length);

    const width = Math.floor(TEXT_WIDTH / columns);

    const cell = (runs, { header, align }) => {

        const jc = align && align !== "left" ? `<w:jc w:val="${align === "center" ? "center" : "right"}"/>` : "";

        const shade = header ? `<w:shd w:val="clear" w:color="auto" w:fill="${TINT}"/>` : "";

        return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shade}</w:tcPr>${paragraph(runsXml(runs, links, { bold: header }), { props: `<w:spacing w:before="40" w:after="40"/>${jc}` })}</w:tc>`;
    };

    const rows = [
        `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${block.header.map((runs, column) => cell(runs, { header: true, align: block.align[column] })).join("")}</w:tr>`,
        ...block.rows.map(row => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${row.map((runs, column) => cell(runs, { header: false, align: block.align[column] })).join("")}</w:tr>`)
    ];

    return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>`
        + `<w:tblGrid>${Array.from({ length: columns }, () => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${rows.join("")}</w:tbl>`
        + paragraph("", { props: '<w:spacing w:after="0"/>' });
}

function bodyXml(blocks, links, numbering) {

    const out = [];

    for (const block of blocks) {

        if (block.type === "heading") {

            out.push(paragraph(runsXml(block.runs, links), { style: `Heading${Math.min(block.level, 6)}` }));

        } else if (block.type === "paragraph") {

            out.push(paragraph(runsXml(block.runs, links)));

        } else if (block.type === "list") {

            // every ordered list gets a counter of its own, so "1." starts again after a break
            let orderedId = 0;

            let previousOrdered = false;

            for (const item of block.items) {

                if (item.checked !== undefined) {

                    out.push(paragraph(
                        `<w:r><w:rPr><w:rFonts w:ascii="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol"/></w:rPr><w:t xml:space="preserve">${item.checked ? "☑" : "☐"} </w:t></w:r>${runsXml(item.runs, links)}`,
                        { style: "ListParagraph", props: `<w:ind w:left="${360 + item.depth * 360}"/>` }
                    ));

                    previousOrdered = false;

                    continue;
                }

                let numId = 1;

                if (item.ordered) {

                    if (!previousOrdered || !orderedId) orderedId = numbering.add(item.number || 1);

                    numId = orderedId;
                }

                previousOrdered = item.ordered;

                out.push(paragraph(runsXml(item.runs, links), { style: "ListParagraph", props: `<w:numPr><w:ilvl w:val="${item.depth}"/><w:numId w:val="${numId}"/></w:numPr>` }));
            }

            out.push(paragraph("", { props: '<w:spacing w:after="0" w:line="120" w:lineRule="exact"/>' }));

        } else if (block.type === "code") {

            const lines = String(block.text).split("\n");

            for (const line of lines) {

                out.push(paragraph(line ? `<w:r><w:t xml:space="preserve">${xmlText(line)}</w:t></w:r>` : "", { style: "Code" }));
            }

            out.push(paragraph("", { props: '<w:spacing w:after="0" w:line="120" w:lineRule="exact"/>' }));

        } else if (block.type === "quote") {

            out.push(paragraph(runsXml(block.runs, links), { style: "Quote" }));

        } else if (block.type === "hr") {

            out.push(paragraph("", { props: '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C4B5E8"/></w:pBdr><w:spacing w:before="120" w:after="160"/>' }));

        } else if (block.type === "table") {

            out.push(tableXml(block, links));
        }
    }

    // A body must not be empty and must not end on a table.
    if (!out.length || out[out.length - 1].startsWith("<w:tbl>")) out.push(paragraph(""));

    return out.join("");
}

// ----------------------------------------------------------
// Parts
// ----------------------------------------------------------

function numberingXml(starts) {

    const levels = kind => Array.from({ length: 9 }, (_, level) => {

        const indent = 720 + level * 360;

        if (kind === "bullet") {

            const mark = ["•", "◦", "▪"][level % 3];

            return `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${mark}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${indent}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/></w:rPr></w:lvl>`;
        }

        const format = ["decimal", "lowerLetter", "lowerRoman"][level % 3];

        return `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="%${level + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${indent}" w:hanging="360"/></w:pPr></w:lvl>`;
    }).join("");

    const nums = ['<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'];

    starts.forEach((start, index) => {

        nums.push(`<w:num w:numId="${index + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`);
    });

    return `${HEAD}<w:numbering ${NS}>`
        + `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels("bullet")}</w:abstractNum>`
        + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels("number")}</w:abstractNum>`
        + `${nums.join("")}</w:numbering>`;
}

function stylesXml() {

    const heading = (id, name, size, before, after, color = ACCENT) =>
        `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>`
        + `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${after}"/><w:outlineLvl w:val="${Number(id.slice(-1)) - 1}"/></w:pPr>`
        + `<w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;

    return `${HEAD}<w:styles ${NS}>`
        + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="tr-TR" w:eastAsia="tr-TR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>`
        + `<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
        + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`
        + heading("Heading1", "heading 1", 40, 360, 160)
        + heading("Heading2", "heading 2", 32, 280, 120)
        + heading("Heading3", "heading 3", 26, 220, 100)
        + heading("Heading4", "heading 4", 24, 200, 80, "374151")
        + heading("Heading5", "heading 5", 22, 160, 60, "374151")
        + heading("Heading6", "heading 6", 22, 160, 60, "6B7280")
        + `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:contextualSpacing/></w:pPr></w:style>`
        + `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F1EEF8"/><w:spacing w:after="0" w:line="252" w:lineRule="auto"/><w:ind w:left="120" w:right="120"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>`
        + `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:space="10" w:color="A78BFA"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="4B5563"/></w:rPr></w:style>`
        + `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr><w:rPr><w:color w:val="6B7280"/><w:sz w:val="18"/></w:rPr></w:style>`
        + `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
        + `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:tblPr><w:tblBorders>`
        + ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="C9C2DD"/>`).join("")
        + `</w:tblBorders></w:tblPr></w:style>`
        + `</w:styles>`;
}

const footerXml = () => `${HEAD}<w:ftr ${NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>`
    + '<w:r><w:t xml:space="preserve">Sayfa </w:t></w:r>'
    + '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    + '<w:r><w:t xml:space="preserve"> / </w:t></w:r>'
    + '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    + "</w:p></w:ftr>";

/**
 * @param {object[]} blocks  from parseMarkdown
 * @param {{ title?: string, author?: string, now?: Date }} [options]
 * @returns {Uint8Array} a .docx file
 */
export function buildDocx(blocks, { title = "", author = "Lotus AI", now = new Date() } = {}) {

    const links = makeLinks();

    const starts = [];

    const numbering = { add(start) { starts.push(Math.max(1, Math.min(9999, Number(start) || 1))); return starts.length + 1; } };

    const body = bodyXml(blocks, links, numbering);

    const documentXml = `${HEAD}<w:document ${NS}><w:body>${body}`
        + '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
        + "</w:body></w:document>";

    const relationships = [
        '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>',
        '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>',
        ...links.list.map((url, index) => `<Relationship Id="rIdL${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlAttr(url)}" TargetMode="External"/>`)
    ];

    const name = title || titleOf(blocks);

    const stamp = now.toISOString().replace(/\.\d+Z$/, "Z");

    return buildZip([
        { name: "[Content_Types].xml", text: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
            + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
            + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
            + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
            + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
            + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>' },
        { name: "_rels/.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
            + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>' },
        { name: "docProps/core.xml", text: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
            + `<dc:title>${xmlText(name)}</dc:title><dc:creator>${xmlText(author)}</dc:creator><cp:lastModifiedBy>${xmlText(author)}</cp:lastModifiedBy>`
            + `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>` },
        { name: "docProps/app.xml", text: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Lotus AI</Application></Properties>` },
        { name: "word/document.xml", text: documentXml },
        { name: "word/styles.xml", text: stylesXml() },
        { name: "word/numbering.xml", text: numberingXml(starts) },
        { name: "word/footer1.xml", text: footerXml() },
        { name: "word/_rels/document.xml.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join("")}</Relationships>` }
    ], now, { paths: true });
}

export { plainText };

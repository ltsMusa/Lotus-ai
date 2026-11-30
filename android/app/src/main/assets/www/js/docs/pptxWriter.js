/**
 * ==========================================================
 * Lotus AI - Belge motoru: PowerPoint (.pptx) yazıcısı
 * ==========================================================
 * Markdown → a presentation (16:9). Every "# " or "## " heading (or a "---" line)
 * starts a slide; under it: paragraphs, bullet / numbered lists (3 levels), a table,
 * code. The first slide becomes a dark title slide when it is only a title (+ a line
 * or two). Text that does not fit a slide at 16 pt continues on a "(devam)" slide;
 * a long table continues with its header repeated. The text size is chosen from the
 * amount of text so nothing runs off the slide.
 *
 * `planSlides` (pure) decides what goes on which slide; `buildPptx` writes the file.
 * ==========================================================
 */

import { buildZip } from "../fileDelivery.js";
import { plainText, titleOf, xmlText, xmlAttr } from "./markdownModel.js";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const EMU_PER_INCH = 914400;

const SLIDE = { width: 12192000, height: 6858000 };

const BODY = { x: 685800, y: 1554480, width: 10820400, height: 4663440 };

export const SLIDE_LIMITS = { slides: 80, tableRows: 9 };

const ACCENT = "6D28D9";
const DARK = "2E1065";

// ----------------------------------------------------------
// Planning: which blocks go on which slide, at what size
// ----------------------------------------------------------

/** Characters per line and lines per body at each text size (the body is 11.8 in × 5.1 in). */
const SIZES = [
    { pt: 28, chars: 58, lines: 9 },
    { pt: 24, chars: 68, lines: 11 },
    { pt: 20, chars: 82, lines: 14 },
    { pt: 18, chars: 92, lines: 16 },
    { pt: 16, chars: 104, lines: 18 }
];

/** Paragraph items of a slide: { kind: "text"|"bullet"|"number"|"code"|"sub", depth, runs, number? } */
function toItems(block) {

    if (block.type === "paragraph" || block.type === "quote") return [{ kind: "text", depth: 0, runs: block.runs, italic: block.type === "quote" }];

    if (block.type === "heading") return [{ kind: "text", depth: 0, runs: block.runs.map(run => ({ ...run, b: true })), small: true }];

    if (block.type === "list") return block.items.map(item => ({ kind: item.ordered ? "number" : "bullet", depth: item.depth, runs: item.runs, checked: item.checked }));

    if (block.type === "code") return String(block.text).split("\n").map(line => ({ kind: "code", depth: 0, runs: [{ text: line || " ", code: true }] }));

    return [];
}

const lengthOf = item => plainText(item.runs).length;

/** Lines an item takes at a size (a wrapped line holds fewer characters the deeper it sits). */
function linesOf(item, size) {

    const chars = Math.max(20, size.chars - item.depth * 6 - (item.kind === "bullet" || item.kind === "number" ? 4 : 0));

    return Math.max(1, Math.ceil(lengthOf(item) / (item.kind === "code" ? chars * 1.1 : chars))) + (item.kind === "code" ? 0 : 0.28);
}

/** The largest size at which the items fit; null when not even 16 pt is enough. */
export function fitSize(items, reserved = 0) {

    for (const size of SIZES) {

        const used = items.reduce((sum, item) => sum + linesOf(item, size), 0);

        if (used <= size.lines - reserved) return size.pt;
    }

    return null;
}

function splitItems(items, reserved = 0) {

    const last = SIZES[SIZES.length - 1];

    const pages = [];

    let current = [];

    let used = 0;

    for (const item of items) {

        const lines = linesOf(item, last);

        if (current.length && used + lines > last.lines - reserved) { pages.push(current); current = []; used = 0; }

        current.push(item);

        used += lines;
    }

    if (current.length) pages.push(current);

    return pages;
}

/**
 * Blocks → slides: [{ layout: "title"|"content", title, items, tables, size }].
 */
export function planSlides(blocks) {

    const groups = [];

    let current = { title: "", level: 0, blocks: [] };

    const close = () => { if (current.title || current.blocks.length) groups.push(current); };

    for (const block of blocks) {

        if (block.type === "heading" && block.level <= 2) {

            close();

            current = { title: plainText(block.runs), level: block.level, blocks: [] };

        } else if (block.type === "hr") {

            close();

            current = { title: "", level: 0, blocks: [] };

        } else {

            current.blocks.push(block);
        }
    }

    close();

    const slides = [];

    groups.forEach((group, index) => {

        const tables = group.blocks.filter(block => block.type === "table");

        const others = group.blocks.filter(block => block.type !== "table");

        const items = others.flatMap(toItems);

        // A first slide that is only a title (and a line or two) is the title slide.
        if (index === 0 && group.title && group.level === 1 && !tables.length
            && others.every(block => block.type === "paragraph" || block.type === "quote") && others.length <= 2) {

            slides.push({ layout: "title", title: group.title, items, tables: [], size: 0 });

            return;
        }

        const title = group.title || (index === 0 ? "" : "");

        if (!items.length && !tables.length) { slides.push({ layout: "content", title, items: [], tables: [], size: 24 }); return; }

        const pages = items.length ? splitItems(items, tables.length ? 7 : 0) : [[]];

        pages.forEach((pageItems, pageIndex) => {

            const pageTitle = pageIndex === 0 ? title : `${title} (devam)`;

            // tables go under the text of the first page (or alone)
            const pageTables = pageIndex === pages.length - 1 ? tables : [];

            const fitted = pageItems.length ? (fitSize(pageItems, pageTables.length ? 7 : 0) ?? 16) : 0;

            const size = pageItems.some(item => item.kind === "code") ? Math.min(fitted, 18) : fitted;

            if (!pageTables.length) { slides.push({ layout: "content", title: pageTitle, items: pageItems, tables: [], size }); return; }

            // a long table is cut into slides of 9 rows with its header repeated
            let first = true;

            for (const table of pageTables) {

                for (let start = 0; start < Math.max(1, table.rows.length); start += SLIDE_LIMITS.tableRows) {

                    slides.push({
                        layout: "content",
                        title: first ? pageTitle : `${title || "Tablo"} (devam)`,
                        items: first ? pageItems : [],
                        tables: [{ ...table, rows: table.rows.slice(start, start + SLIDE_LIMITS.tableRows) }],
                        size: first ? size : 0
                    });

                    first = false;
                }
            }
        });
    });

    const last = slides[slides.length - 1];

    if (slides.length >= 3 && last.layout === "content" && last.title && !last.items.length && !last.tables.length && !last.title.endsWith("(devam)")) last.layout = "title";

    return slides.slice(0, SLIDE_LIMITS.slides);
}

// ----------------------------------------------------------
// Slide XML
// ----------------------------------------------------------

function runXml(run, { size = 0, color = "", links, forceBold = false, forceItalic = false }) {

    const attrs = ['lang="tr-TR"'];

    if (size) attrs.push(`sz="${Math.round(size * 100)}"`);
    if (run.b || forceBold) attrs.push('b="1"');
    if (run.i || forceItalic) attrs.push('i="1"');
    if (run.s) attrs.push('strike="sngStrike"');

    attrs.push('dirty="0"');

    const children = [];

    const fill = run.href ? "0563C1" : run.code ? "5B21B6" : color;

    if (fill) children.push(`<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>`);

    if (run.code) children.push('<a:latin typeface="Consolas"/><a:cs typeface="Consolas"/>');

    if (run.href) children.push(`<a:hlinkClick r:id="${links.idFor(run.href)}"/>`);

    return `<a:r><a:rPr ${attrs.join(" ")}>${children.join("")}</a:rPr><a:t>${xmlText(run.text)}</a:t></a:r>`;
}

function paragraphXml(item, size, links) {

    const level = Math.min(item.depth, 2);

    const italic = Boolean(item.italic);

    let props;

    if (item.checked !== undefined) {

        props = `<a:pPr marL="${342900 + level * 400050}" indent="0"${level ? ` lvl="${level}"` : ""}><a:buNone/></a:pPr>`;

    } else if (item.kind === "bullet" || item.kind === "number") {

        const marker = item.kind === "number" ? '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>' : "";

        const indent = item.kind === "number" ? ` marL="${457200 + level * 400050}" indent="-457200"` : "";

        props = level || indent ? `<a:pPr${indent}${level ? ` lvl="${level}"` : ""}>${marker}</a:pPr>` : marker ? `<a:pPr>${marker}</a:pPr>` : "";

    } else {

        props = '<a:pPr marL="0" indent="0"><a:buNone/></a:pPr>';
    }

    const prefix = item.checked === undefined ? "" : `<a:r><a:rPr lang="tr-TR" sz="${size * 100}" dirty="0"><a:latin typeface="Segoe UI Symbol"/></a:rPr><a:t>${item.checked ? "☑" : "☐"} </a:t></a:r>`;

    const runs = item.runs.map(run => runXml(run, { size: item.kind === "code" ? Math.max(12, size - 4) : size, links, forceItalic: italic, color: item.kind === "code" ? "" : "" })).join("");

    return `<a:p>${props}${prefix}${runs || `<a:endParaRPr lang="tr-TR" sz="${size * 100}"/>`}</a:p>`;
}

function textShape(id, name, placeholder, paragraphs, frame) {

    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlAttr(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr>`
        + `<p:spPr>${frame ? `<a:xfrm><a:off x="${frame.x}" y="${frame.y}"/><a:ext cx="${frame.width}" cy="${frame.height}"/></a:xfrm>` : ""}</p:spPr>`
        + `<p:txBody><a:bodyPr>${frame ? "<a:normAutofit/>" : ""}</a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

function tableXml(id, table, frame, links) {

    const columns = Math.max(1, table.header.length);

    const widths = Array.from({ length: columns }, (_, index) => {

        const weight = Math.max(6, ...[table.header[index], ...table.rows.map(row => row[index])].map(runs => Math.min(40, plainText(runs).length)));

        return weight;
    });

    const total = widths.reduce((a, b) => a + b, 0);

    const columnWidths = widths.map(width => Math.floor((frame.width * width) / total));

    const rowCount = table.rows.length + 1;

    const font = rowCount > 8 || columns > 5 ? 12 : rowCount > 5 ? 14 : 16;

    const rowHeight = rowCount > 8 ? 370000 : 420000;

    const border = side => `<a:${side} w="6350"><a:solidFill><a:srgbClr val="C9C2DD"/></a:solidFill></a:${side}>`;

    const cell = (runs, header, align) => {

        const aligned = align === "center" ? ' algn="ctr"' : align === "right" ? ' algn="r"' : "";

        const text = runs.map(run => runXml(run, { size: font, links, forceBold: header, color: header ? "FFFFFF" : "1F1B2E" })).join("");

        return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr${aligned}/>${text || `<a:endParaRPr lang="tr-TR" sz="${font * 100}"/>`}</a:p></a:txBody>`
            + `<a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr">${["lnL", "lnR", "lnT", "lnB"].map(border).join("")}<a:solidFill><a:srgbClr val="${header ? ACCENT : "FFFFFF"}"/></a:solidFill></a:tcPr></a:tc>`;
    };

    const rows = [
        `<a:tr h="${rowHeight}">${table.header.map((runs, index) => cell(runs, true, table.align[index])).join("")}</a:tr>`,
        ...table.rows.map(row => `<a:tr h="${rowHeight}">${row.map((runs, index) => cell(runs, false, table.align[index])).join("")}</a:tr>`)
    ];

    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Tablo ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`
        + `<p:xfrm><a:off x="${frame.x}" y="${frame.y}"/><a:ext cx="${frame.width}" cy="${rowHeight * rowCount}"/></p:xfrm>`
        + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/>`
        + `<a:tblGrid>${columnWidths.map(width => `<a:gridCol w="${width}"/>`).join("")}</a:tblGrid>${rows.join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function slideXml(slide, links) {

    const shapes = [];

    let id = 2;

    if (slide.layout === "title") {

        shapes.push(textShape(id++, "Başlık", '<p:ph type="ctrTitle"/>', `<a:p><a:r><a:rPr lang="tr-TR" dirty="0"/><a:t>${xmlText(slide.title)}</a:t></a:r></a:p>`));

        if (slide.items.length) {

            const lines = slide.items.map(item => `<a:p>${item.runs.map(run => runXml(run, { links })).join("")}</a:p>`).join("");

            shapes.push(textShape(id++, "Alt başlık", '<p:ph type="subTitle" idx="1"/>', lines));
        }

    } else {

        if (slide.title) shapes.push(textShape(id++, "Başlık", '<p:ph type="title"/>', `<a:p><a:r><a:rPr lang="tr-TR" dirty="0"/><a:t>${xmlText(slide.title)}</a:t></a:r></a:p>`));

        const hasTable = slide.tables.length > 0;

        const textHeight = hasTable ? (slide.items.length ? 1700000 : 0) : BODY.height;

        if (slide.items.length) {

            const size = slide.size || 20;

            const paragraphs = slide.items.map(item => paragraphXml(item, item.small ? size : size, links)).join("");

            shapes.push(textShape(id++, "İçerik", '<p:ph idx="1"/>', paragraphs, { x: BODY.x, y: slide.title ? BODY.y : 640080, width: BODY.width, height: slide.title ? textHeight : BODY.height + 914400 }));
        }

        if (hasTable) {

            const top = BODY.y + (slide.items.length ? 1800000 : 0);

            for (const table of slide.tables) shapes.push(tableXml(id++, table, { x: BODY.x, y: top, width: BODY.width }, links));
        }
    }

    return `${HEAD}<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
        + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
        + `${shapes.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

// ----------------------------------------------------------
// Master, layouts, theme
// ----------------------------------------------------------

const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const frame = (x, y, cx, cy) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;

const rectangle = (id, name, x, y, cx, cy, color) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${frame(x, y, cx, cy)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="tr-TR"/></a:p></p:txBody></p:sp>`;

const placeholder = (id, name, ph, x, y, cx, cy, bodyAttrs = "") =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${frame(x, y, cx, cy)}</p:spPr><p:txBody><a:bodyPr${bodyAttrs}><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="tr-TR"/><a:t>Metin</a:t></a:r></a:p></p:txBody></p:sp>`;

function masterXml() {

    const level = (n, size, marL, bullet = "•") =>
        `<a:lvl${n}pPr marL="${marL}" indent="-285750" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buClr><a:srgbClr val="${ACCENT}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${bullet}"/><a:defRPr sz="${size}" kern="1200"><a:solidFill><a:srgbClr val="1F1B2E"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;

    return `${HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${group}`
        + rectangle(7, "Üst şerit", 0, 0, SLIDE.width, 118872, ACCENT)
        + rectangle(8, "Sol çizgi", 685800, 1334000, 914400, 36576, "A78BFA")
        + placeholder(2, "Başlık", '<p:ph type="title"/>', 685800, 338328, 10820400, 960120, ' vert="horz" lIns="0" rIns="0" anchor="b"')
        + placeholder(3, "İçerik", '<p:ph type="body" idx="1"/>', BODY.x, BODY.y, BODY.width, BODY.height, ' vert="horz" lIns="0" rIns="0"')
        + '</p:spTree></p:cSld>'
        + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
        + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>'
        + '<p:txStyles>'
        + `<p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="3600" b="1" kern="1200"><a:solidFill><a:srgbClr val="${DARK}"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle>`
        + `<p:bodyStyle>${level(1, 2400, 342900)}${level(2, 2000, 742950, "–")}${level(3, 1800, 1143000, "·")}</p:bodyStyle>`
        + '<p:otherStyle><a:defPPr><a:defRPr lang="tr-TR"/></a:defPPr></p:otherStyle></p:txStyles></p:sldMaster>';
}

function layoutXml(kind) {

    if (kind === "title") {

        return `${HEAD}<p:sldLayout ${NS} type="title" preserve="1" showMasterSp="0"><p:cSld name="Başlık Slaytı"><p:bg><p:bgPr><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="${DARK}"/></a:gs><a:gs pos="100000"><a:srgbClr val="5B21B6"/></a:gs></a:gsLst><a:lin ang="2700000" scaled="0"/></a:gradFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${group}`
            + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Başlık"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr>${frame(914400, 1965960, 10363200, 1737360)}</p:spPr><p:txBody><a:bodyPr anchor="b"><a:normAutofit/></a:bodyPr><a:lstStyle><a:lvl1pPr algn="l"><a:defRPr sz="4800" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:r><a:rPr lang="tr-TR"/><a:t>Başlık</a:t></a:r></a:p></p:txBody></p:sp>`
            + rectangle(4, "Çizgi", 914400, 3840480, 1371600, 54864, "A78BFA")
            + `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Alt başlık"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${frame(914400, 4068000, 10363200, 1300000)}</p:spPr><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="l"><a:buNone/><a:defRPr sz="2400"><a:solidFill><a:srgbClr val="DDD6FE"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:r><a:rPr lang="tr-TR"/><a:t>Alt başlık</a:t></a:r></a:p></p:txBody></p:sp>`
            + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';
    }

    return `${HEAD}<p:sldLayout ${NS} type="obj" preserve="1"><p:cSld name="Başlık ve İçerik"><p:spTree>${group}`
        + '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Başlık"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="tr-TR"/><a:t>Başlık</a:t></a:r></a:p></p:txBody></p:sp>'
        + '<p:sp><p:nvSpPr><p:cNvPr id="3" name="İçerik"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="tr-TR"/><a:t>Metin</a:t></a:r></a:p></p:txBody></p:sp>'
        + '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';
}

const themeXml = () => `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Lotus"><a:themeElements>`
    + '<a:clrScheme name="Lotus"><a:dk1><a:srgbClr val="1F1B2E"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="2E1065"/></a:dk2><a:lt2><a:srgbClr val="EDE7F6"/></a:lt2>'
    + '<a:accent1><a:srgbClr val="6D28D9"/></a:accent1><a:accent2><a:srgbClr val="A78BFA"/></a:accent2><a:accent3><a:srgbClr val="EC4899"/></a:accent3><a:accent4><a:srgbClr val="0EA5E9"/></a:accent4><a:accent5><a:srgbClr val="10B981"/></a:accent5><a:accent6><a:srgbClr val="F59E0B"/></a:accent6>'
    + '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme>'
    + '<a:fontScheme name="Lotus"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
    + '<a:fmtScheme name="Lotus"><a:fillStyleLst>' + '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) + '</a:fillStyleLst>'
    + '<a:lnStyleLst>' + [6350, 12700, 19050].map(w => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>`).join("") + '</a:lnStyleLst>'
    + '<a:effectStyleLst>' + "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3) + '</a:effectStyleLst>'
    + '<a:bgFillStyleLst>' + '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) + '</a:bgFillStyleLst></a:fmtScheme>'
    + '</a:themeElements></a:theme>';

/**
 * @param {object[]} blocks  from parseMarkdown
 * @param {{ title?: string, author?: string, now?: Date }} [options]
 * @returns {{ bytes: Uint8Array, slides: number }}
 */
export function buildPptx(blocks, { title = "", author = "Lotus AI", now = new Date() } = {}) {

    const plan = planSlides(blocks);

    if (!plan.length) plan.push({ layout: "title", title: title || titleOf(blocks, "Sunum"), items: [], tables: [], size: 0 });

    const slideParts = [];

    const slideRels = [];

    plan.forEach((slide, index) => {

        const urls = [];

        const links = { idFor(url) { let at = urls.indexOf(url); if (at === -1) { urls.push(url); at = urls.length - 1; } return `rIdL${at + 1}`; } };

        slideParts.push({ name: `ppt/slides/slide${index + 1}.xml`, text: slideXml(slide, links) });

        slideRels.push({
            name: `ppt/slides/_rels/slide${index + 1}.xml.rels`,
            text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${slide.layout === "title" ? 1 : 2}.xml"/>`
                + urls.map((url, at) => `<Relationship Id="rIdL${at + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlAttr(url)}" TargetMode="External"/>`).join("") + "</Relationships>"
        });
    });

    const name = title || titleOf(blocks, "Sunum");

    const stamp = now.toISOString().replace(/\.\d+Z$/, "Z");

    const rel = (id, type, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;

    const parts = [
        { name: "[Content_Types].xml", text: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
            + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
            + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
            + '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
            + '<Override PartName="/ppt/slideLayouts/slideLayout2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
            + '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
            + '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>'
            + '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>'
            + plan.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")
            + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
            + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>' },
        { name: "_rels/.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
            + rel("rId1", "officeDocument", "ppt/presentation.xml")
            + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            + rel("rId3", "extended-properties", "docProps/app.xml") + "</Relationships>" },
        { name: "docProps/core.xml", text: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
            + `<dc:title>${xmlText(name)}</dc:title><dc:creator>${xmlText(author)}</dc:creator>`
            + `<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>` },
        { name: "docProps/app.xml", text: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Lotus AI</Application><Slides>${plan.length}</Slides></Properties>` },
        { name: "ppt/presentation.xml", text: `${HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>`
            + `<p:sldIdLst>${plan.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("")}</p:sldIdLst>`
            + `<p:sldSz cx="${SLIDE.width}" cy="${SLIDE.height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>` },
        { name: "ppt/_rels/presentation.xml.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
            + rel("rId1", "slideMaster", "slideMasters/slideMaster1.xml")
            + plan.map((_, index) => rel(`rId${index + 2}`, "slide", `slides/slide${index + 1}.xml`)).join("")
            + rel(`rId${plan.length + 2}`, "theme", "theme/theme1.xml")
            + rel(`rId${plan.length + 3}`, "presProps", "presProps.xml")
            + rel(`rId${plan.length + 4}`, "tableStyles", "tableStyles.xml") + "</Relationships>" },
        { name: "ppt/presProps.xml", text: `${HEAD}<p:presentationPr ${NS}/>` },
        { name: "ppt/tableStyles.xml", text: `${HEAD}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>` },
        { name: "ppt/theme/theme1.xml", text: themeXml() },
        { name: "ppt/slideMasters/slideMaster1.xml", text: masterXml() },
        { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")}${rel("rId2", "slideLayout", "../slideLayouts/slideLayout2.xml")}${rel("rId3", "theme", "../theme/theme1.xml")}</Relationships>` },
        { name: "ppt/slideLayouts/slideLayout1.xml", text: layoutXml("title") },
        { name: "ppt/slideLayouts/slideLayout2.xml", text: layoutXml("content") },
        { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")}</Relationships>` },
        { name: "ppt/slideLayouts/_rels/slideLayout2.xml.rels", text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")}</Relationships>` },
        ...slideParts,
        ...slideRels
    ];

    return { bytes: buildZip(parts, now, { paths: true }), slides: plan.length };
}

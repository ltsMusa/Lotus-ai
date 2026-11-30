/**
 * ==========================================================
 * Lotus AI - Belge motoru: Markdown → belge modeli (saf)
 * ==========================================================
 * Lotus writes a document as Markdown; the writers (docx / pdf / pptx)
 * need a tidy model, not text. No DOM, no network: tested with plain
 * `node --test` (tests/docs.test.mjs).
 *
 * Blocks:
 *   { type: "heading",   level: 1-6, runs }
 *   { type: "paragraph", runs }
 *   { type: "list",      items: [{ depth, ordered, number, checked, runs }] }
 *   { type: "code",      lang, text }
 *   { type: "quote",     runs }
 *   { type: "hr" }
 *   { type: "table",     header: runs[][], rows: runs[][][], align: ("left"|"center"|"right")[] }
 *
 * A run is { text, b?, i?, code?, s?, href? }.
 * ==========================================================
 */

export const DOC_LIMITS = {
    chars: 400_000,
    blocks: 4000,
    listDepth: 3,
    tableColumns: 30,
    tableRows: 1000
};

// ----------------------------------------------------------
// Inline: **bold**, *italic*, `code`, [text](url), ~~strike~~, bare URLs
// ----------------------------------------------------------

const isWord = char => /[\p{L}\p{N}]/u.test(char || "");

const SAFE_URL = /^(?:https?:\/\/|mailto:)[^\s<>"']+$/i;

/** Only web and mail links become links; javascript:, data: and the rest stay plain text. */
export const safeUrl = url => SAFE_URL.test(String(url ?? "").trim()) ? String(url).trim() : "";

function push(runs, text, style) {

    if (!text) return;

    const last = runs[runs.length - 1];

    const same = last && !last.href === !style.href && last.href === style.href
        && Boolean(last.b) === Boolean(style.b) && Boolean(last.i) === Boolean(style.i)
        && Boolean(last.code) === Boolean(style.code) && Boolean(last.s) === Boolean(style.s);

    if (same) { last.text += text; return; }

    const run = { text };

    if (style.b) run.b = true;
    if (style.i) run.i = true;
    if (style.code) run.code = true;
    if (style.s) run.s = true;
    if (style.href) run.href = style.href;

    runs.push(run);
}

/** Closing delimiter `mark` for an opening at `from`; -1 when there is none that makes sense. */
function findClose(text, mark, from) {

    let index = from;

    while ((index = text.indexOf(mark, index)) !== -1) {

        const before = text[index - 1];
        const after = text[index + mark.length];

        const underscore = mark[0] === "_";

        const ok = index > from && !/\s/.test(before) && (!underscore || !isWord(after));

        if (ok) return index;

        index += mark.length;
    }

    return -1;
}

/**
 * Markdown inline text → runs.
 * @param {string} text
 * @returns {{ text: string, b?: boolean, i?: boolean, code?: boolean, s?: boolean, href?: string }[]}
 */
export function parseInline(text, style = {}, depth = 0) {

    const source = String(text ?? "");

    const runs = [];

    let plain = "";

    const flush = () => { push(runs, plain, style); plain = ""; };

    let index = 0;

    while (index < source.length) {

        const char = source[index];

        // \* \_ \` … : the next character is literal
        if (char === "\\" && /[\\`*_{}[\]()#+\-.!|~>]/.test(source[index + 1] || "")) {

            plain += source[index + 1];
            index += 2;

            continue;
        }

        if (char === "`") {

            const ticks = source.slice(index).match(/^`+/)[0];

            const close = source.indexOf(ticks, index + ticks.length);

            if (close > index + ticks.length) {

                flush();

                push(runs, source.slice(index + ticks.length, close).replace(/^ (.*) $/, "$1"), { ...style, code: true });

                index = close + ticks.length;

                continue;
            }
        }

        if (char === "[" && depth < 3) {

            const link = source.slice(index).match(/^\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/);

            if (link) {

                flush();

                const href = safeUrl(link[2]);

                runs.push(...parseInline(link[1], href ? { ...style, href } : style, depth + 1));

                index += link[0].length;

                continue;
            }
        }

        if ((char === "*" || char === "_" || char === "~") && depth < 4) {

            const marks = char === "~" ? ["~~"] : [char.repeat(3), char.repeat(2), char];

            const mark = marks.find(candidate => source.startsWith(candidate, index));

            const opens = mark && !/\s/.test(source[index + mark.length] || " ")
                && (char !== "_" || !isWord(source[index - 1]));

            if (opens) {

                const close = findClose(source, mark, index + mark.length);

                if (close !== -1) {

                    flush();

                    const inner = source.slice(index + mark.length, close);

                    const next = { ...style };

                    if (mark === "~~") next.s = true;
                    else if (mark.length === 3) { next.b = true; next.i = true; }
                    else if (mark.length === 2) next.b = true;
                    else next.i = true;

                    runs.push(...parseInline(inner, next, depth + 1));

                    index = close + mark.length;

                    continue;
                }
            }
        }

        if (char === "h" && !style.href && /^https?:\/\//i.test(source.slice(index, index + 8))) {

            const match = source.slice(index).match(/^https?:\/\/[^\s<>]+/i);

            const url = match[0].replace(/[.,;:!?)\]}'"]+$/, "");

            const href = safeUrl(url);

            if (href) {

                flush();

                push(runs, url, { ...style, href });

                index += url.length;

                continue;
            }
        }

        plain += char;
        index++;
    }

    flush();

    return runs;
}

export const plainText = runs => (runs ?? []).map(run => run.text).join("");

// ----------------------------------------------------------
// Blocks
// ----------------------------------------------------------

const RE = {
    fence: /^\s*(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/,
    heading: /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
    hr: /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/,
    quote: /^\s{0,3}>\s?(.*)$/,
    list: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
    tableRule: /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/
};

function splitRow(line) {

    let text = line.trim();

    if (text.startsWith("|")) text = text.slice(1);
    if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);

    const cells = [];

    let current = "";

    for (let index = 0; index < text.length; index++) {

        if (text[index] === "\\" && text[index + 1] === "|") { current += "|"; index++; continue; }

        if (text[index] === "|") { cells.push(current.trim()); current = ""; continue; }

        current += text[index];
    }

    cells.push(current.trim());

    return cells;
}

const alignOf = cell => /^:-+:$/.test(cell) ? "center" : /-:$/.test(cell) ? "right" : "left";

function isBlockStart(line) {

    return RE.heading.test(line) || RE.hr.test(line) || RE.fence.test(line) || RE.quote.test(line) || RE.list.test(line);
}

/**
 * Markdown → blocks.
 * @returns {object[]}
 */
export function parseMarkdown(source) {

    const lines = String(source ?? "").slice(0, DOC_LIMITS.chars).replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");

    const blocks = [];

    let index = 0;

    while (index < lines.length && blocks.length < DOC_LIMITS.blocks) {

        const line = lines[index];

        if (!line.trim()) { index++; continue; }

        const fence = line.match(RE.fence);

        if (fence) {

            const mark = fence[1];

            const body = [];

            index++;

            while (index < lines.length && !(lines[index].trim().startsWith(mark[0].repeat(mark.length)) && !lines[index].trim().replace(new RegExp(`^\\${mark[0]}+`), "").trim())) {

                body.push(lines[index]);
                index++;
            }

            index++;

            blocks.push({ type: "code", lang: fence[2] || "", text: body.join("\n") });

            continue;
        }

        const heading = line.match(RE.heading);

        if (heading) {

            blocks.push({ type: "heading", level: heading[1].length, runs: parseInline(heading[2]) });
            index++;

            continue;
        }

        if (RE.hr.test(line)) { blocks.push({ type: "hr" }); index++; continue; }

        // Table: a row, then the |---|---| rule
        if (line.includes("|") && index + 1 < lines.length && RE.tableRule.test(lines[index + 1]) && lines[index + 1].includes("-")) {

            const header = splitRow(line).slice(0, DOC_LIMITS.tableColumns);

            const align = splitRow(lines[index + 1]).slice(0, header.length).map(alignOf);

            const rows = [];

            index += 2;

            while (index < lines.length && lines[index].trim() && lines[index].includes("|") && rows.length < DOC_LIMITS.tableRows) {

                const cells = splitRow(lines[index]);

                rows.push(header.map((_, column) => parseInline(cells[column] ?? "")));

                index++;
            }

            blocks.push({ type: "table", header: header.map(cell => parseInline(cell)), rows, align });

            continue;
        }

        if (RE.quote.test(line)) {

            const parts = [];

            while (index < lines.length && RE.quote.test(lines[index])) {

                parts.push(lines[index].match(RE.quote)[1]);
                index++;
            }

            blocks.push({ type: "quote", runs: parseInline(parts.join(" ").trim()) });

            continue;
        }

        if (RE.list.test(line)) {

            const items = [];

            const indents = [];

            while (index < lines.length) {

                const current = lines[index];

                const match = current.match(RE.list);

                if (match && !RE.hr.test(current)) {

                    const indent = match[1].length;

                    while (indents.length && indent < indents[indents.length - 1]) indents.pop();

                    if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);

                    const ordered = /\d/.test(match[2]);

                    let text = match[3];

                    let checked;

                    const task = text.match(/^\[([ xX])\]\s+(.*)$/);

                    if (task) { checked = task[1] !== " "; text = task[2]; }

                    items.push({
                        depth: Math.min(indents.length - 1, DOC_LIMITS.listDepth - 1),
                        ordered,
                        number: ordered ? parseInt(match[2], 10) : 0,
                        checked,
                        runs: parseInline(text)
                    });

                    index++;

                    continue;
                }

                // A wrapped line belongs to the item above it.
                if (current.trim() && /^\s+\S/.test(current) && !isBlockStart(current) && items.length) {

                    items[items.length - 1].runs.push(...parseInline(` ${current.trim()}`));
                    index++;

                    continue;
                }

                break;
            }

            // 1. 2. 3. — counted per level; a lower level starts again from its own first number
            const seq = [];

            for (const item of items) {

                seq.length = item.depth + 1;

                if (item.ordered) {

                    seq[item.depth] = seq[item.depth] === undefined ? (item.number || 1) : seq[item.depth] + 1;

                    item.number = seq[item.depth];

                } else {

                    seq[item.depth] = undefined;
                }
            }

            blocks.push({ type: "list", items });

            continue;
        }

        // Paragraph: lines up to the next blank line or block start
        const parts = [];

        while (index < lines.length && lines[index].trim() && (parts.length === 0 || !isBlockStart(lines[index]))) {

            // a table starting right under a paragraph line
            if (parts.length && lines[index].includes("|") && index + 1 < lines.length && RE.tableRule.test(lines[index + 1]) && lines[index + 1].includes("-")) break;

            parts.push(lines[index].trim());
            index++;
        }

        blocks.push({ type: "paragraph", runs: parseInline(parts.join(" ")) });
    }

    return blocks;
}

/** First heading (or first line) as plain text: the document's title. */
export function titleOf(blocks, fallback = "Belge") {

    const heading = blocks.find(block => block.type === "heading");

    const text = heading ? plainText(heading.runs) : plainText(blocks.find(block => block.type === "paragraph")?.runs);

    return (text || fallback).trim().slice(0, 120);
}

// ----------------------------------------------------------
// XML helpers shared by the Office writers
// ----------------------------------------------------------

/** Escapes text for XML and drops the characters XML cannot hold (Word refuses a file with one of them). */
export function xmlText(value) {

    return String(value ?? "")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
        .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export const xmlAttr = value => xmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&apos;");

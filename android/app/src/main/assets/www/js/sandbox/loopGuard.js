/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: sonsuz döngü koruması
 * ==========================================================
 * A page a model wrote can contain `while (true) {}`. In a phone's WebView that freezes the
 * whole app, not only the preview. So the loops of the code that runs in the workshop get a
 * check at the start of every round:
 *
 *     for (…) { __lg(); …      while (…) { __lg(); …      do { __lg(); …
 *
 * `__lg()` (see bridge.js) throws a clear error when the page has not given the event loop a
 * moment for a few seconds. It adds NO line break, so error line numbers stay right.
 *
 * This is a small scanner, not a parser: it skips strings, template literals, comments and
 * regular-expression literals, so a "while (" inside any of those is left alone. A loop whose
 * body is a single statement without braces is not guarded (there is no safe place to put the
 * check); anything the scanner does not understand is left exactly as written.
 *
 * Pure: tests/sandbox.test.mjs runs transformed code in a vm.
 * ==========================================================
 */

export const GUARD_CALL = "__lg();";

/** After these a "/" starts a regular expression instead of dividing. */
const REGEX_AFTER_CHARS = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);

const REGEX_AFTER_WORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

const isWordStart = ch => /[A-Za-z_$]/.test(ch);

const isWordChar = ch => /[A-Za-z0-9_$]/.test(ch);

/** Index just past a '…' or "…" string that opens at `start`. */
function skipString(source, start) {

    const quote = source[start];

    for (let index = start + 1; index < source.length; index += 1) {

        const ch = source[index];

        if (ch === "\\") { index += 1; continue; }

        if (ch === quote) return index + 1;

        if (ch === "\n") return index; // an unterminated string ends at the line end
    }

    return source.length;
}

/** Index just past a `…` template literal that opens at `start`, with ${ } nesting. */
function skipTemplate(source, start) {

    for (let index = start + 1; index < source.length; index += 1) {

        const ch = source[index];

        if (ch === "\\") { index += 1; continue; }

        if (ch === "`") return index + 1;

        if (ch === "$" && source[index + 1] === "{") {

            index = skipBraces(source, index + 1) - 1;
        }
    }

    return source.length;
}

/** Index just past the "}" that matches the "{" at `start` (code inside: strings, templates, comments are skipped). */
function skipBraces(source, start) {

    let depth = 0;

    for (let index = start; index < source.length; index += 1) {

        const ch = source[index];

        if (ch === "'" || ch === '"') { index = skipString(source, index) - 1; continue; }

        if (ch === "`") { index = skipTemplate(source, index) - 1; continue; }

        if (ch === "/" && source[index + 1] === "/") { const end = source.indexOf("\n", index); index = end === -1 ? source.length : end; continue; }

        if (ch === "/" && source[index + 1] === "*") { const end = source.indexOf("*/", index + 2); index = end === -1 ? source.length : end + 1; continue; }

        if (ch === "{") depth += 1;

        if (ch === "}") { depth -= 1; if (depth === 0) return index + 1; }
    }

    return source.length;
}

/** Index just past a regular expression literal that starts at `start`, or -1 when it is not one. */
function skipRegex(source, start) {

    let inClass = false;

    for (let index = start + 1; index < source.length; index += 1) {

        const ch = source[index];

        if (ch === "\n") return -1;

        if (ch === "\\") { index += 1; continue; }

        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) {

            let end = index + 1;

            while (end < source.length && /[a-z]/i.test(source[end])) end += 1;

            return end;
        }
    }

    return -1;
}

/** Index just past the ")" matching the "(" at `start` (or -1). */
function skipParens(source, start) {

    let depth = 0;

    for (let index = start; index < source.length; index += 1) {

        const ch = source[index];

        if (ch === "'" || ch === '"') { index = skipString(source, index) - 1; continue; }

        if (ch === "`") { index = skipTemplate(source, index) - 1; continue; }

        if (ch === "/" && source[index + 1] === "/") { const end = source.indexOf("\n", index); index = end === -1 ? source.length : end; continue; }

        if (ch === "/" && source[index + 1] === "*") { const end = source.indexOf("*/", index + 2); index = end === -1 ? source.length : end + 1; continue; }

        if (ch === "(") depth += 1;

        if (ch === ")") { depth -= 1; if (depth === 0) return index + 1; }
    }

    return -1;
}

/** Index of the first character that is not a space or a comment. */
function skipBlank(source, start) {

    let index = start;

    for (;;) {

        while (index < source.length && /\s/.test(source[index])) index += 1;

        if (source[index] === "/" && source[index + 1] === "/") { const end = source.indexOf("\n", index); index = end === -1 ? source.length : end; continue; }

        if (source[index] === "/" && source[index + 1] === "*") { const end = source.indexOf("*/", index + 2); index = end === -1 ? source.length : end + 2; continue; }

        return index;
    }
}

/**
 * The same code with a check at the start of every braced loop body.
 * @param {string} source
 * @returns {{ code: string, guarded: number }}
 */
export function guardLoops(source) {

    const text = String(source ?? "");

    let out = "";
    let index = 0;
    let guarded = 0;

    // what came before, to tell "/" (divide) from "/…/" (regular expression)
    let prevChar = "";
    let prevWord = "";

    while (index < text.length) {

        const ch = text[index];

        if (ch === "/" && text[index + 1] === "/") {

            const end = text.indexOf("\n", index);

            const stop = end === -1 ? text.length : end;

            out += text.slice(index, stop);
            index = stop;

            continue;
        }

        if (ch === "/" && text[index + 1] === "*") {

            const end = text.indexOf("*/", index + 2);

            const stop = end === -1 ? text.length : end + 2;

            out += text.slice(index, stop);
            index = stop;

            continue;
        }

        if (ch === "'" || ch === '"') {

            const stop = skipString(text, index);

            out += text.slice(index, stop);
            index = stop;
            prevChar = "'";
            prevWord = "";

            continue;
        }

        if (ch === "`") {

            const stop = skipTemplate(text, index);

            out += text.slice(index, stop);
            index = stop;
            prevChar = "`";
            prevWord = "";

            continue;
        }

        if (ch === "/" && (REGEX_AFTER_CHARS.has(prevChar) || (prevWord && REGEX_AFTER_WORDS.has(prevWord)))) {

            const stop = skipRegex(text, index);

            if (stop !== -1) {

                out += text.slice(index, stop);
                index = stop;
                prevChar = "/";
                prevWord = "";

                continue;
            }
        }

        if (isWordStart(ch)) {

            let end = index + 1;

            while (end < text.length && isWordChar(text[end])) end += 1;

            const word = text.slice(index, end);

            const isProperty = text[index - 1] === "." || (text[index - 1] === "?" && text[index - 2] === ".");

            if (!isProperty && (word === "for" || word === "while")) {

                let open = skipBlank(text, end);

                // for await (…)
                if (word === "for" && text.startsWith("await", open) && !isWordChar(text[open + 5] ?? "")) open = skipBlank(text, open + 5);

                if (text[open] === "(") {

                    const close = skipParens(text, open);

                    if (close !== -1) {

                        const body = skipBlank(text, close);

                        if (text[body] === "{") {

                            out += text.slice(index, body + 1) + GUARD_CALL;
                            index = body + 1;
                            guarded += 1;
                            prevChar = "{";
                            prevWord = "";

                            continue;
                        }

                        // a single statement: copy the header, the body is read as ordinary code
                        out += text.slice(index, close);
                        index = close;
                        prevChar = ")";
                        prevWord = "";

                        continue;
                    }
                }

            } else if (!isProperty && word === "do") {

                const body = skipBlank(text, end);

                if (text[body] === "{") {

                    out += text.slice(index, body + 1) + GUARD_CALL;
                    index = body + 1;
                    guarded += 1;
                    prevChar = "{";
                    prevWord = "";

                    continue;
                }
            }

            out += word;
            index = end;
            prevChar = word[word.length - 1];
            prevWord = word;

            continue;
        }

        out += ch;

        index += 1;

        if (!/\s/.test(ch)) { prevChar = ch; prevWord = ""; }
    }

    return { code: out, guarded };
}

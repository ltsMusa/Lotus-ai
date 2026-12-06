/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: kod editörü
 * ==========================================================
 * A real <textarea> (so the phone's keyboard, selection, undo and paste all just work) with a
 * highlighted copy of the code painted exactly behind it and a gutter of line numbers.
 *
 *   Tab / Shift+Tab   indent / outdent (Esc, then Tab, leaves the editor — for keyboard users)
 *   Enter             keeps the indentation, adds a level after { [ (
 *   Ctrl/⌘ + Enter    runs the page
 *
 * A phone keyboard has no Tab and hides { } ( ) < >, so `insert()` is also what the symbol bar
 * above the keyboard (js/sandbox/workspace.js) calls.
 * ==========================================================
 */

import { highlightCode } from "../markdown.js";
import { escapeHtml } from "../utils.js";

const INDENT = "  ";

/** Beyond this the colours are skipped: painting 100k characters on every key would lag. */
const HIGHLIGHT_LIMIT = 60_000;

const PAIRS = { "{": "}", "[": "]", "(": ")" };

export function createEditor(host, { onInput = () => {}, onRun = () => {} } = {}) {

    host.classList.add("ws-editor");

    host.innerHTML = `
        <div class="ws-gutter" aria-hidden="true"><pre></pre></div>
        <div class="ws-text">
            <pre class="ws-hl" aria-hidden="true"><code></code></pre>
            <textarea class="ws-input" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Kod editörü"></textarea>
        </div>
    `;

    const gutter = host.querySelector(".ws-gutter pre");
    const gutterBox = host.querySelector(".ws-gutter");
    const hl = host.querySelector(".ws-hl");
    const code = host.querySelector(".ws-hl code");
    const input = host.querySelector(".ws-input");

    let lang = "html";
    let marked = 0;
    let frame = 0;
    let lines = 0;
    let leaveNext = false;

    function paint() {

        frame = 0;

        const value = input.value;

        code.innerHTML = (value.length > HIGHLIGHT_LIMIT ? escapeHtml(value) : highlightCode(value, lang)) + "\n";

        const count = value.split("\n").length;

        if (count !== lines || marked) {

            lines = count;

            let numbers = "";

            for (let i = 1; i <= count; i += 1) numbers += i === marked ? `<span class="ws-gl-err">${i}</span>\n` : `${i}\n`;

            gutter.innerHTML = numbers;
        }

        sync();
    }

    function sync() {

        hl.scrollTop = input.scrollTop;
        hl.scrollLeft = input.scrollLeft;
        gutterBox.scrollTop = input.scrollTop;
    }

    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };

    /** Types text at the cursor the way the person would (keeps the browser's own undo). */
    function insert(text) {

        input.focus();

        let done = false;

        try { done = document.execCommand("insertText", false, text); } catch { done = false; }

        if (!done) {

            input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");

            input.dispatchEvent(new Event("input", { bubbles: true }));
        }
    }

    function replaceRange(start, end, text, selectStart = start + text.length, selectEnd = selectStart) {

        input.focus();

        input.setSelectionRange(start, end);

        insert(text);

        input.setSelectionRange(selectStart, selectEnd);
    }

    const lineStart = (value, at) => value.lastIndexOf("\n", at - 1) + 1;

    function indentSelection(outdent) {

        const { value, selectionStart: from, selectionEnd: to } = input;

        const start = lineStart(value, from);

        const end = (() => { const stop = value.indexOf("\n", to > from && value[to - 1] === "\n" ? to - 1 : to); return stop === -1 ? value.length : stop; })();

        const block = value.slice(start, end).split("\n");

        let firstDelta = 0;
        let total = 0;

        const changed = block.map((line, index) => {

            if (!outdent) {

                total += INDENT.length;

                if (index === 0) firstDelta = INDENT.length;

                return INDENT + line;
            }

            const strip = line.startsWith(INDENT) ? INDENT.length : line.startsWith(" ") ? 1 : line.startsWith("\t") ? 1 : 0;

            total -= strip;

            if (index === 0) firstDelta = -strip;

            return line.slice(strip);
        });

        replaceRange(start, end, changed.join("\n"), Math.max(start, from + firstDelta), Math.max(start, to + total));
    }

    function onKeyDown(event) {

        if (event.isComposing) return;

        if (event.key === "Escape") { leaveNext = true; return; }

        const leaving = leaveNext;

        leaveNext = false;

        if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {

            if (leaving && !event.shiftKey) return;

            event.preventDefault();

            const multi = input.value.slice(input.selectionStart, input.selectionEnd).includes("\n");

            if (event.shiftKey || multi) indentSelection(event.shiftKey);
            else insert(INDENT);

            return;
        }

        if (event.key === "Enter") {

            if (event.ctrlKey || event.metaKey) { event.preventDefault(); onRun(); return; }

            if (event.shiftKey || event.altKey) return;

            const { value, selectionStart: at, selectionEnd: to } = input;

            const start = lineStart(value, at);

            const base = value.slice(start, at).match(/^[ \t]*/)[0];

            const before = value[at - 1];

            const after = value[to];

            event.preventDefault();

            if (PAIRS[before] && after === PAIRS[before]) {

                const middle = `\n${base}${INDENT}`;

                insert(`${middle}\n${base}`);

                const caret = at + middle.length;

                input.setSelectionRange(caret, caret);

            } else {

                insert(`\n${base}${PAIRS[before] ? INDENT : ""}`);
            }
        }
    }

    input.addEventListener("keydown", onKeyDown);

    input.addEventListener("input", () => { schedule(); onInput(input.value); });

    input.addEventListener("scroll", sync, { passive: true });

    return {

        element: host,

        get value() { return input.value; },

        set value(text) {

            input.value = String(text ?? "");

            input.scrollTop = 0;
            input.scrollLeft = 0;

            marked = 0;

            lines = -1;

            paint();
        },

        /** The language used for the colours: "html", "css", "js", "svg"… */
        setLang(next) {

            if (next === lang) return;

            lang = next;

            lines = -1;

            schedule();
        },

        focus() { input.focus({ preventScroll: true }); },

        insert,

        /** Puts the cursor on a line and scrolls it into view. */
        goto(line) {

            const target = Math.max(1, Math.floor(line));

            const rows = input.value.split("\n");

            let offset = 0;

            for (let i = 0; i < Math.min(target - 1, rows.length); i += 1) offset += rows[i].length + 1;

            const end = offset + (rows[target - 1]?.length ?? 0);

            input.focus({ preventScroll: true });

            input.setSelectionRange(offset, end);

            const lineHeight = parseFloat(getComputedStyle(input).lineHeight) || 20;

            input.scrollTop = Math.max(0, (target - 3) * lineHeight);

            sync();
        },

        /** Colours a line number in the gutter (the line of an error); 0 clears it. */
        mark(line) {

            marked = Math.max(0, Math.floor(line) || 0);

            lines = -1;

            schedule();
        },

        refresh: paint,

        onFocusChange(callback) {

            input.addEventListener("focus", () => callback(true));
            input.addEventListener("blur", () => callback(false));
        },

        destroy() { if (frame) cancelAnimationFrame(frame); }
    };
}

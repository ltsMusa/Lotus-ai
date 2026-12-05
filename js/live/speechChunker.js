/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: cevabı konuşulacak parçalara böler
 * ==========================================================
 * The answer arrives token by token. Waiting for all of it before
 * speaking makes a voice chat feel dead; speaking it sentence by
 * sentence, while the rest is still being written, makes it feel
 * alive. This turns the growing text into speakable pieces:
 *
 *   • only COMPLETE sentences / lines are released (a "3." followed by
 *     "5" is not a sentence end, "Dr." and "vb." are not either)
 *   • short sentences are joined so the voice does not stutter, the
 *     first piece is allowed to be shorter so speech starts early
 *   • a very long sentence is cut at a comma instead of one endless breath
 *   • code blocks and tables are never read out; one short note is
 *     spoken instead ("Kodu ekranda gösterdim.")
 *   • markdown is removed with plainSpeech()
 *
 * Pure: no DOM, no timers. tests/live.test.mjs covers it.
 * ==========================================================
 */

import { plainSpeech } from "../utils.js";

export const CODE_NOTE = "Kodu ekranda gösterdim.";
export const TABLE_NOTE = "Tabloyu ekranda gösterdim.";

const DEFAULTS = { firstMin: 14, min: 44, max: 230 };

/** Words after which a full stop does not end the sentence. */
const ABBREVIATIONS = new Set([
    "dr", "prof", "doç", "sn", "sayın", "bkz", "örn", "vb", "vs", "yy", "no", "tel", "mr", "mrs", "ms", "st", "cd", "sk", "mh", "apt", "yrd", "uzm", "op", "av", "müh", "gen", "alb", "kd"
]);

const FENCE = /^\s*```/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;

const hasWords = text => /[\p{L}\p{N}]/u.test(text);

/** Position just past a sentence end in `text` (or -1). Needs a following space/newline: "3.5" stays whole. */
function sentenceEnd(text) {

    const pattern = /[.!?…]+["'”’)\]]*(?=\s)|\n+/gu;

    let match;

    while ((match = pattern.exec(text))) {

        const end = match.index + match[0].length;

        if (match[0].startsWith("\n")) return end;

        const before = text.slice(0, match.index);
        const word = (before.match(/([\p{L}\p{N}]+)$/u) ?? [])[1] ?? "";

        // "Dr. Ayşe", "vb. şeyler"
        if (match[0] === "." && ABBREVIATIONS.has(word.toLocaleLowerCase("tr"))) continue;

        // "3. madde", "12. gün": a number, a full stop, then a lower-case word
        if (match[0] === "." && /^\d+$/.test(word) && /^\s+\p{Ll}/u.test(text.slice(end))) continue;

        // "A. Yılmaz": one capital letter before the full stop
        if (match[0] === "." && /^\p{Lu}$/u.test(word)) continue;

        return end;
    }

    return -1;
}

/** Cuts text longer than `max` at the last comma (or space) before it. */
function splitLong(text, max) {

    const pieces = [];

    let rest = text.trim();

    while (rest.length > max) {

        const window = rest.slice(0, max);

        let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": "));

        if (cut < max * 0.4) cut = window.lastIndexOf(" ");

        if (cut < max * 0.4) cut = max;

        pieces.push(rest.slice(0, cut + 1).trim());

        rest = rest.slice(cut + 1).trim();
    }

    if (rest) pieces.push(rest);

    return pieces;
}

/**
 * @param {{ firstMin?: number, min?: number, max?: number }} [options]
 */
export function createChunker(options = {}) {

    const { firstMin, min, max } = { ...DEFAULTS, ...options };

    let raw = "";          // the text seen so far
    let consumed = 0;      // how much of it is already turned into pieces
    let carry = "";        // clean sentences waiting to be joined into a piece
    let released = 0;      // pieces handed out (the first one may be short)
    let codeNoted = false; // one "kod ekranda" note per run of blocks
    let tableNoted = false;

    const threshold = () => (released === 0 ? firstMin : min);

    /** Hands out the carried sentences when they are long enough (or `force`). */
    function drain(out, force) {

        while (carry && (force || carry.length >= threshold())) {

            const [first, ...others] = splitLong(carry, max);

            out.push(first);

            released += 1;

            carry = others.join(" ");

            // an over-long carry was split: keep draining its pieces
            if (!force && carry.length < threshold()) break;
        }

        if (force && carry) {

            out.push(...splitLong(carry, max));

            released += 1;

            carry = "";
        }
    }

    function addSentence(text, out) {

        const spoken = plainSpeech(text);

        if (!hasWords(spoken)) return;

        carry = carry ? `${carry} ${spoken}` : spoken;

        codeNoted = false;
        tableNoted = false;

        drain(out, false);
    }

    function addNote(note, out) {

        // A note stands alone; whatever came before it is spoken first.
        drain(out, true);

        out.push(note);

        released += 1;
    }

    /** Works through the unprocessed text. `final` = the answer is complete, release everything. */
    function work(final) {

        const out = [];

        for (;;) {

            const rest = raw.slice(consumed);

            if (!rest.trim()) {

                consumed = raw.length;

                break;
            }

            // --- a code block
            if (FENCE.test(rest)) {

                const open = rest.search(/```/);
                const after = open + 3;
                const close = rest.indexOf("```", after);

                if (close === -1) {

                    if (!final) break; // still being written: wait for the closing fence

                    consumed = raw.length;

                } else {

                    consumed += close + 3;
                }

                if (!codeNoted) addNote(CODE_NOTE, out);

                codeNoted = true;
                tableNoted = false;

                continue;
            }

            // --- a table: its rows are one block
            const lineEnd = rest.indexOf("\n");

            const firstLine = lineEnd === -1 ? rest : rest.slice(0, lineEnd);

            if (TABLE_ROW.test(firstLine)) {

                if (lineEnd === -1 && !final) break;

                consumed += lineEnd === -1 ? rest.length : lineEnd + 1;

                if (!tableNoted) addNote(TABLE_NOTE, out);

                tableNoted = true;
                codeNoted = false;

                continue;
            }

            // --- ordinary text, up to a code block / table if one comes first
            const fenceAt = rest.indexOf("```");

            const scope = fenceAt === -1 ? rest : rest.slice(0, fenceAt);

            const end = sentenceEnd(scope);

            if (end === -1) {

                // No complete sentence yet. A fence right behind the text closes it; so does the end of the answer.
                if (fenceAt !== -1 || final) {

                    addSentence(scope, out);

                    consumed += scope.length;

                    continue;
                }

                break;
            }

            addSentence(scope.slice(0, end), out);

            consumed += end;
        }

        if (final) drain(out, true);

        return out;
    }

    return {

        /** @param {string} fullText the whole answer so far (not the new part) */
        push(fullText) {

            const text = String(fullText ?? "");

            // The text was rewritten (a thinking block was removed, say): keep what is still the same.
            if (!text.startsWith(raw.slice(0, consumed))) {

                let same = 0;

                while (same < consumed && same < text.length && text[same] === raw[same]) same += 1;

                consumed = same;
            }

            raw = text;

            return work(false);
        },

        /** The answer is complete: everything left comes out. */
        finish(fullText) {

            // Sentences that became complete only now are released by push(); they belong to this result too.
            const early = fullText === undefined ? [] : this.push(fullText);

            return [...early, ...work(true)];
        },

        /** What was handed out or is waiting, for tests and the transcript. */
        get pending() { return carry; },

        reset() {

            raw = "";
            consumed = 0;
            carry = "";
            released = 0;
            codeNoted = false;
            tableNoted = false;
        }
    };
}

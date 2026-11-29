/**
 * ==========================================================
 * Lotus AI - Seçim menüsü: kurallar (saf)
 * ==========================================================
 * js/select.js the native <select> lists of the settings are replaced
 * with Lotus' own menu. The rules that need no DOM live here so they
 * can be tested with plain `node --test` (tests/select.test.mjs):
 *
 *  • which item the arrow / Home / End / Page keys move to (skips headers and disabled items)
 *  • type-ahead: typing "d" jumps to the next item that starts with "d"
 *  • where the menu goes: below the field, flips above when there is more room there,
 *    never outside the screen
 * ==========================================================
 */

/** @typedef {{ disabled?: boolean, header?: boolean, label?: string }} MenuItem */

const selectable = item => Boolean(item) && !item.disabled && !item.header;

/** First selectable index at or after `from`, walking in `step` direction; -1 when none. */
function seek(items, from, step) {

    for (let index = from; index >= 0 && index < items.length; index += step) {

        if (selectable(items[index])) return index;
    }

    return -1;
}

/**
 * Where the highlight goes after a key. `current` may be -1 (nothing highlighted yet).
 * Returns `current` unchanged for a key that does not move, and for a list with nothing selectable.
 */
export function moveIndex(items, current, key, page = 5) {

    if (!Array.isArray(items) || !items.length) return current;

    const last = items.length - 1;

    switch (key) {

        case "Home": {

            const found = seek(items, 0, 1);

            return found === -1 ? current : found;
        }

        case "End": {

            const found = seek(items, last, -1);

            return found === -1 ? current : found;
        }

        case "ArrowDown": {

            // From nothing, ArrowDown lands on the first item; at the end the list does not wrap.
            const found = seek(items, current < 0 ? 0 : current + 1, 1);

            return found === -1 ? current : found;
        }

        case "ArrowUp": {

            if (current < 0) {

                const found = seek(items, last, -1);

                return found === -1 ? current : found;
            }

            const found = seek(items, current - 1, -1);

            return found === -1 ? current : found;
        }

        case "PageDown": {

            const target = Math.min(last, (current < 0 ? -1 : current) + page);

            const found = seek(items, target, -1);

            // Prefer the target itself; fall back to walking forward from it.
            if (found !== -1 && found > current) return found;

            const forward = seek(items, target, 1);

            return forward === -1 ? current : forward;
        }

        case "PageUp": {

            const target = Math.max(0, (current < 0 ? items.length : current) - page);

            const found = seek(items, target, 1);

            if (found !== -1 && found < current) return found;

            const back = seek(items, target, -1);

            return back === -1 ? current : back;
        }

        default:

            return current;
    }
}

const lower = value => String(value ?? "").toLocaleLowerCase("tr-TR");

/**
 * Type-ahead. `buffer` is what was typed in the last second.
 * @returns {number} the index to highlight, or -1 when nothing matches
 */
export function typeahead(items, buffer, current = -1) {

    const needle = lower(buffer).trim();

    if (!needle || !Array.isArray(items) || !items.length) return -1;

    // One letter typed again and again ("d", "dd") steps through the items that start with it;
    // a growing word ("da", "dah") stays on the current item for as long as it still matches.
    const cycling = [...needle].every(char => char === needle[0]);

    const text = cycling ? needle[0] : needle;

    const start = cycling ? current + 1 : Math.max(current, 0);

    for (let offset = 0; offset < items.length; offset++) {

        const index = (start + offset) % items.length;

        const item = items[index];

        if (selectable(item) && lower(item.label).startsWith(text)) return index;
    }

    return -1;
}

/**
 * Position of the menu.
 * @param {{ top: number, bottom: number, left: number, right: number }} anchor  the field's rectangle
 * @param {{ width: number, height: number }} viewport
 * @param {number} contentHeight  height the list would like to have
 * @returns {{ top: number, left: number, width: number, maxHeight: number, above: boolean }}
 */
export function placeMenu(anchor, viewport, contentHeight, { margin = 10, gap = 8, minWidth = 200, minHeight = 140 } = {}) {

    const wanted = Math.max(0, Number(contentHeight) || 0);

    const below = viewport.height - anchor.bottom - gap - margin;
    const above = anchor.top - gap - margin;

    // Flip only when it does not fit below AND there is more room above.
    const flip = wanted > below && above > below;

    const room = Math.max(minHeight, flip ? above : below);

    const height = Math.min(wanted || room, room);

    const width = Math.min(Math.max(anchor.right - anchor.left, minWidth), viewport.width - margin * 2);

    const left = Math.min(Math.max(anchor.left, margin), Math.max(margin, viewport.width - margin - width));

    const top = flip ? Math.max(margin, anchor.top - gap - height) : Math.min(anchor.bottom + gap, Math.max(margin, viewport.height - margin - height));

    return { top, left, width, maxHeight: room, above: flip };
}

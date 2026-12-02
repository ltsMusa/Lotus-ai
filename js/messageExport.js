/**
 * ==========================================================
 * Lotus AI - Cevabı dışa aktar menüsü
 * ==========================================================
 * The download button under a Lotus answer opens a small menu: the answer as a
 * PDF, a Word document or a Markdown file. The file is built right here in the
 * app (js/docs/documents.js), so it works offline.
 *
 * One menu is open at a time. It closes on a tap outside, Escape, scrolling the
 * page or choosing an item, and gives the focus back to the button.
 * ==========================================================
 */

import { EXPORT_FORMATS, exportFileName } from "./docs/exportPolicy.js";
import { downloadFile } from "./fileCards.js";
import { icon, escapeHtml } from "./utils.js";

let open = null;

export function closeExportMenu() {

    if (!open) return;

    const { menu, anchor, cleanup } = open;

    open = null;

    cleanup();

    menu.remove();

    anchor.setAttribute("aria-expanded", "false");
}

function place(menu, anchor) {

    const gap = 6;

    const rect = anchor.getBoundingClientRect();

    const width = menu.offsetWidth;
    const height = menu.offsetHeight;

    const below = window.innerHeight - rect.bottom - gap;

    const showAbove = below < height + 8 && rect.top > below;

    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));

    const top = showAbove ? Math.max(8, rect.top - height - gap) : rect.bottom + gap;

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    menu.classList.toggle("is-above", showAbove);
}

/**
 * Opens (or closes, when it is already open for this button) the menu under `anchor`.
 * @param {HTMLElement} anchor
 * @param {() => string} getText  the answer's text, read when an item is chosen
 */
export function toggleExportMenu(anchor, getText) {

    if (open?.anchor === anchor) { closeExportMenu(); return; }

    closeExportMenu();

    const menu = document.createElement("div");

    menu.className = "export-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Cevabı dışa aktar");

    menu.innerHTML = EXPORT_FORMATS.map(format => `
        <button class="export-menu-item" type="button" role="menuitem" data-format="${escapeHtml(format.key)}">
            <span class="export-menu-icon">${icon("download")}</span>
            <span class="export-menu-text"><b>${escapeHtml(format.label)}</b><small>${escapeHtml(format.hint)}</small></span>
        </button>`).join("");

    document.body.append(menu);

    anchor.setAttribute("aria-expanded", "true");

    place(menu, anchor);

    const items = [...menu.querySelectorAll(".export-menu-item")];

    const onPointer = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) closeExportMenu(); };

    const onKey = event => {

        if (event.key === "Escape") {

            event.preventDefault();
            event.stopPropagation();

            closeExportMenu();
            anchor.focus();

            return;
        }

        if (event.key === "ArrowDown" || event.key === "ArrowUp") {

            event.preventDefault();

            const at = items.indexOf(document.activeElement);

            const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;

            items[next]?.focus();
        }
    };

    // The menu follows its button while the chat scrolls (a streaming answer scrolls it all the time) and
    // closes only when the button is gone or has left the screen.
    const onScroll = () => {

        const rect = anchor.getBoundingClientRect();

        if (!anchor.isConnected || rect.bottom < 0 || rect.top > window.innerHeight) closeExportMenu();
        else place(menu, anchor);
    };

    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);

    const cleanup = () => {

        document.removeEventListener("pointerdown", onPointer, true);
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("resize", onScroll);
        window.removeEventListener("scroll", onScroll, true);
    };

    menu.addEventListener("click", async event => {

        const item = event.target.closest?.("[data-format]");

        if (!item) return;

        const text = getText();

        closeExportMenu();

        anchor.focus();

        await downloadFile(exportFileName(text, item.dataset.format), text);
    });

    open = { menu, anchor, cleanup };

    items[0]?.focus();
}

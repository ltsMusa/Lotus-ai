/**
 * ==========================================================
 * Lotus AI - Premium seçim menüsü
 * ==========================================================
 * Every <select> in the app (settings, memory, web tools) used to open
 * the phone's own grey list. Here each one is dressed in Lotus' glass
 * menu instead:
 *
 *   • the native <select> stays in the page (hidden) and stays the
 *     source of truth — `.value`, `change` events and form code keep
 *     working exactly as before, also when code sets `.value` itself;
 *   • a button in its place shows the chosen option and opens a menu
 *     (role="listbox") under it — or above it when there is no room;
 *   • keys: ↑ ↓ Home End PageUp PageDown, Enter / Space to choose, Esc
 *     to close, letters to jump (type-ahead); the page behind is not
 *     scrolled while it is open;
 *   • <option data-hint="…"> adds a small second line, <optgroup> a header.
 *
 * Nothing to call: js/app.js starts it, and a watcher dresses the
 * selects that settings and tools draw later.
 * The rules without DOM are in js/selectPolicy.js (tested).
 * ==========================================================
 */

import { moveIndex, typeahead, placeMenu } from "./selectPolicy.js";

const CHEVRON = '<svg class="lotus-select-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK = '<svg class="lotus-select-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

const NATIVE_VALUE = typeof HTMLSelectElement === "undefined" ? null : Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");

const enhanced = new WeakMap();

let menu = null;
let counter = 0;

const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/** The list the menu shows: options, with optgroup titles as headers. */
function itemsOf(select) {

    const items = [];

    const add = (option, group) => items.push({
        value: option.value,
        label: option.textContent.trim(),
        hint: option.dataset?.hint || "",
        disabled: option.disabled || Boolean(group?.disabled),
        selected: option.selected
    });

    for (const child of select.children) {

        if (child.tagName === "OPTGROUP") {

            items.push({ header: true, label: child.label || "" });

            for (const option of child.children) if (option.tagName === "OPTION") add(option, child);

        } else if (child.tagName === "OPTION") {

            add(child);
        }
    }

    return items;
}

function currentLabel(select) {

    const option = select.selectedOptions?.[0] ?? select.options[select.selectedIndex];

    return option ? option.textContent.trim() : "";
}

function fieldName(select) {

    const label = select.closest("label");

    const text = label?.querySelector(":scope > span")?.textContent?.trim();

    return select.getAttribute("aria-label") || text || "";
}

/** Dresses one <select>. Safe to call twice. */
export function enhanceSelect(select) {

    if (!select || select.tagName !== "SELECT" || enhanced.has(select) || select.multiple || select.size > 1) return;

    const wrap = document.createElement("span");

    wrap.className = "lotus-select";

    const button = document.createElement("button");

    button.type = "button";
    button.className = "lotus-select-trigger";
    button.setAttribute("role", "combobox");
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML = `<span class="lotus-select-value"></span>${CHEVRON}`;

    if (select.id) button.dataset.for = select.id;

    wrap.append(button);

    // Before the native select, so a click on the field's <label> reaches the button.
    select.before(wrap);

    select.classList.add("lotus-select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");

    const record = { select, wrap, button };

    const sync = () => {

        const text = currentLabel(select);

        const valueNode = button.firstElementChild;

        valueNode.textContent = text || select.getAttribute("placeholder") || "Seç";

        wrap.classList.toggle("is-empty", !text);

        button.disabled = select.disabled;

        const name = fieldName(select);

        if (name) button.setAttribute("aria-label", `${name}: ${text}`);
    };

    record.sync = sync;

    enhanced.set(select, record);

    // Code that sets `.value` itself (no event fires for that) keeps the button in step.
    if (NATIVE_VALUE) {

        Object.defineProperty(select, "value", {
            configurable: true,
            get() { return NATIVE_VALUE.get.call(this); },
            set(next) { NATIVE_VALUE.set.call(this, next); sync(); }
        });
    }

    select.addEventListener("change", sync);
    select.addEventListener("input", sync);

    new MutationObserver(sync).observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["disabled", "selected", "label"] });

    button.addEventListener("click", event => {

        event.preventDefault();

        if (menu?.select === select) closeMenu(); else openMenu(select);
    });

    button.addEventListener("keydown", event => {

        if (menu) return;

        if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {

            event.preventDefault();

            openMenu(select);
        }
    });

    sync();
}

/** Dresses every <select> under `root`. */
export function enhanceSelects(root = document) {

    if (!root?.querySelectorAll) return;

    if (root.tagName === "SELECT") enhanceSelect(root);

    root.querySelectorAll("select").forEach(enhanceSelect);
}

// ----------------------------------------------------------
// The menu
// ----------------------------------------------------------

function openMenu(select) {

    closeMenu();

    const record = enhanced.get(select);

    if (!record || select.disabled) return;

    const items = itemsOf(select);

    if (!items.some(item => !item.header)) return;

    const id = `lotus-select-${++counter}`;

    const backdrop = document.createElement("div");

    backdrop.className = "lotus-select-backdrop";

    const panel = document.createElement("div");

    panel.className = "lotus-select-menu";
    panel.id = id;
    panel.setAttribute("role", "listbox");

    const name = fieldName(select);

    if (name) panel.setAttribute("aria-label", name);

    panel.innerHTML = items.map((item, index) => {

        if (item.header) return `<div class="lotus-select-group" role="presentation">${escape(item.label)}</div>`;

        return `<div class="lotus-select-option" role="option" id="${id}-${index}" data-index="${index}"
                aria-selected="${item.selected}" ${item.disabled ? 'aria-disabled="true"' : ""}>
                <span class="lotus-select-option-text">
                    <span class="lotus-select-option-label">${escape(item.label)}</span>
                    ${item.hint ? `<span class="lotus-select-option-hint">${escape(item.hint)}</span>` : ""}
                </span>
                ${CHECK}
            </div>`;
    }).join("");

    document.body.append(backdrop, panel);

    const state = {
        select,
        record,
        items,
        panel,
        backdrop,
        active: items.findIndex(item => item.selected && !item.disabled),
        buffer: "",
        bufferTimer: 0
    };

    menu = state;

    record.button.setAttribute("aria-expanded", "true");
    record.button.setAttribute("aria-controls", id);
    record.wrap.classList.add("is-open");

    place(state);

    highlight(state, state.active, { scroll: "center" });

    backdrop.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); closeMenu(); });

    // A finger that starts on the dimmed page must not drag the page behind.
    backdrop.addEventListener("touchmove", event => event.preventDefault(), { passive: false });

    panel.addEventListener("click", event => {

        const row = event.target.closest?.(".lotus-select-option");

        if (!row || row.getAttribute("aria-disabled") === "true") return;

        choose(state, Number(row.dataset.index));
    });

    panel.addEventListener("pointermove", event => {

        const row = event.target.closest?.(".lotus-select-option");

        if (!row || row.getAttribute("aria-disabled") === "true") return;

        const index = Number(row.dataset.index);

        if (index !== state.active) highlight(state, index);
    });

    // Keys are taken before anything else (the settings window closes on Esc too).
    state.onKey = event => handleKey(state, event);

    state.onClose = event => {

        if (event.type === "scroll" && panel.contains(event.target)) return;

        closeMenu();
    };

    document.addEventListener("keydown", state.onKey, true);

    window.addEventListener("resize", state.onClose);
    window.addEventListener("orientationchange", state.onClose);
    window.addEventListener("scroll", state.onClose, true);
}

function place(state) {

    const { panel, record } = state;

    // Measure at the size it wants, then fit it to the room that is there.
    const anchor = record.button.getBoundingClientRect();

    const viewport = { width: window.innerWidth, height: window.visualViewport?.height || window.innerHeight };

    // Width first: a hint that wraps changes the height.
    panel.style.maxHeight = "";
    panel.style.visibility = "hidden";
    panel.style.width = `${Math.round(Math.min(Math.max(anchor.width, 200), viewport.width - 20))}px`;

    const spot = placeMenu(anchor, viewport, panel.scrollHeight);

    panel.style.left = `${Math.round(spot.left)}px`;
    panel.style.top = `${Math.round(spot.top)}px`;
    panel.style.width = `${Math.round(spot.width)}px`;
    panel.style.maxHeight = `${Math.floor(spot.maxHeight)}px`;
    panel.style.visibility = "";

    panel.classList.toggle("is-above", spot.above);
}

function highlight(state, index, { scroll = "nearest" } = {}) {

    const { panel, record } = state;

    state.active = index;

    panel.querySelectorAll(".lotus-select-option.is-active").forEach(row => row.classList.remove("is-active"));

    const row = index >= 0 ? panel.querySelector(`[data-index="${index}"]`) : null;

    if (row) {

        row.classList.add("is-active");

        record.button.setAttribute("aria-activedescendant", row.id);

        row.scrollIntoView({ block: scroll });

    } else {

        record.button.removeAttribute("aria-activedescendant");
    }
}

function choose(state, index) {

    const item = state.items[index];

    if (!item || item.header || item.disabled) return;

    const { select } = state;

    const changed = select.value !== item.value;

    closeMenu();

    if (!changed) return;

    select.value = item.value;

    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
}

function handleKey(state, event) {

    const { key } = event;

    if (key === "Escape") {

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        closeMenu();

        return;
    }

    if (key === "Tab") {

        closeMenu();

        return;
    }

    if (key === "Enter" || (key === " " && !state.buffer)) {

        event.preventDefault();
        event.stopPropagation();

        if (state.active >= 0) choose(state, state.active); else closeMenu();

        return;
    }

    if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(key)) {

        event.preventDefault();
        event.stopPropagation();

        const next = moveIndex(state.items, state.active, key);

        if (next !== state.active) highlight(state, next);

        return;
    }

    // Letters jump to the next item that starts with them.
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {

        event.preventDefault();
        event.stopPropagation();

        state.buffer += key;

        window.clearTimeout(state.bufferTimer);

        state.bufferTimer = window.setTimeout(() => { state.buffer = ""; }, 900);

        const found = typeahead(state.items, state.buffer, state.active);

        if (found >= 0) highlight(state, found);

        return;
    }

    // Any other key must not slip through to the page behind the menu.
    event.stopPropagation();
}

export function closeMenu() {

    const state = menu;

    if (!state) return;

    menu = null;

    window.clearTimeout(state.bufferTimer);

    document.removeEventListener("keydown", state.onKey, true);

    window.removeEventListener("resize", state.onClose);
    window.removeEventListener("orientationchange", state.onClose);
    window.removeEventListener("scroll", state.onClose, true);

    state.panel.remove();
    state.backdrop.remove();

    const { button, wrap } = state.record;

    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-controls");
    button.removeAttribute("aria-activedescendant");

    wrap.classList.remove("is-open");
}

// ----------------------------------------------------------
// Start
// ----------------------------------------------------------

let started = false;

/** Dresses the selects that are there and every one that is drawn later. */
export function initSelects() {

    if (started || typeof document === "undefined") return;

    started = true;

    enhanceSelects(document);

    new MutationObserver(records => {

        for (const record of records) {

            record.addedNodes.forEach(node => { if (node.nodeType === 1) enhanceSelects(node); });
        }

        // The window that owned the open menu was redrawn or closed.
        if (menu && !menu.select.isConnected) closeMenu();

    }).observe(document.documentElement, { childList: true, subtree: true });
}

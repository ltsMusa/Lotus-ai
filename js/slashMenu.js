/**
 * ==========================================================
 * Lotus AI - "/" şablon menüsü
 * ==========================================================
 * Mesaj kutusuna "/" yazınca (ya da hoş geldin ekranındaki "Şablonlar"a basınca)
 * hazır istek şablonlarının menüsü açılır; yazdıkça süzülür ("/öz" → /özetle).
 *
 *   ↑ ↓      gezin                 Enter / Tab / dokun   şablonu seç
 *   Esc      kapat                 Tab (seçtikten sonra) sıradaki {boş alan}a geç
 *
 * Seçilen şablon mesaj kutusuna yazılır ve ilk {boş alan} seçili kalır; doldurmadan
 * gönderilmek istenirse bir kez uyarılır. Kendi şablonlarını ekleyebilir, düzenleyebilir
 * ve silebilirsin; bu cihazda saklanır (localStorage "lotus_templates_v1").
 *
 * Kurallar (saf, testli): js/slashPolicy.js.
 * ==========================================================
 */

import {
    BUILTIN_TEMPLATES, GROUPS, filterTemplates, groupTemplates, slashQuery, applyTemplate, findPlaceholder,
    sanitizeUserTemplates, validateTemplate, serializeUserTemplates, normalizeName, TEMPLATE_LIMITS
} from "./slashPolicy.js";
import { icon, escapeHtml } from "./utils.js";
import { showToast, showConfirm } from "./toast.js";

const STORE_KEY = "lotus_templates_v1";

const $ = id => document.getElementById(id);

let userTemplates = [];

function load() {

    try { userTemplates = sanitizeUserTemplates(JSON.parse(localStorage.getItem(STORE_KEY) || "[]")); } catch { userTemplates = []; }
}

function persist() {

    try { localStorage.setItem(STORE_KEY, serializeUserTemplates(userTemplates)); return true; } catch { return false; }
}

const touchFirst = () => Boolean(window.matchMedia?.("(pointer: coarse)").matches);

let input = null;
let composer = null;

/** { menu, rows: HTMLElement[], active: number, query: string } while the menu is open. */
let state = null;

/** A template was just put into the box and still has {blanks}. */
let armed = false;

/** The text we already warned about ("fill the blank first"): a second try sends it. */
let warned = "";

let editorOpen = false;

const allTemplates = () => [...userTemplates, ...BUILTIN_TEMPLATES];

// ----------------------------------------------------------
// Menu
// ----------------------------------------------------------

function rowHtml(template) {

    const tools = template.user
        ? `<span class="slash-tools">
                <button type="button" data-slash="edit" aria-label="Düzenle" title="Düzenle">${icon("pencil")}</button>
                <button type="button" data-slash="delete" aria-label="Sil" title="Sil">${icon("trash")}</button>
           </span>`
        : "";

    return `
        <div class="slash-item" role="option" aria-selected="false" id="slash-${escapeHtml(template.id)}" data-id="${escapeHtml(template.id)}">
            <span class="slash-cmd">/${escapeHtml(template.name)}</span>
            <span class="slash-body"><b>${escapeHtml(template.title)}</b><small>${escapeHtml(template.hint ?? "")}</small></span>
            ${tools}
        </div>`;
}

function addRowHtml(query) {

    const name = normalizeName(query);

    return `
        <div class="slash-item slash-add" role="option" aria-selected="false" id="slash-new" data-action="new">
            <span class="slash-cmd">${icon("plus")}</span>
            <span class="slash-body"><b>Yeni şablon${name ? ` “/${escapeHtml(name)}”` : ""}</b><small>Sık yazdığın isteği kaydet</small></span>
        </div>`;
}

function render(query) {

    const matches = filterTemplates(allTemplates(), query);

    let body = "";

    if (!matches.length) {

        body = `<p class="slash-empty">“/${escapeHtml(query)}” ile eşleşen şablon yok.</p>`;

    } else if (!query) {

        const sections = groupTemplates(matches);

        // The user's own templates first: they are the ones typed most often.
        sections.sort((a, b) => (b.key === "benim") - (a.key === "benim"));

        body = sections.map(section => `<div class="slash-group" role="presentation">${escapeHtml(section.label)}</div>${section.items.map(rowHtml).join("")}`).join("");

    } else {

        body = matches.map(rowHtml).join("");
    }

    state.menu.innerHTML = `<div class="slash-list" role="presentation">${body}${addRowHtml(query)}</div>`;

    state.rows = [...state.menu.querySelectorAll(".slash-item")];

    state.query = query;

    setActive(0, { scroll: false });
}

function setActive(index, { scroll = true } = {}) {

    if (!state?.rows.length) return;

    state.active = (index + state.rows.length) % state.rows.length;

    state.rows.forEach((row, at) => {

        row.classList.toggle("is-active", at === state.active);
        row.setAttribute("aria-selected", String(at === state.active));
    });

    const row = state.rows[state.active];

    input.setAttribute("aria-activedescendant", row.id);

    if (scroll) row.scrollIntoView({ block: "nearest" });
}

/** Sits right above the message box, as wide as it, and never taller than the room it has. */
function place() {

    if (!state) return;

    const rect = composer.getBoundingClientRect();

    const room = Math.max(160, rect.top - 24);

    state.menu.style.left = `${Math.round(rect.left)}px`;
    state.menu.style.width = `${Math.round(rect.width)}px`;
    state.menu.style.bottom = `${Math.round(window.innerHeight - rect.top + 10)}px`;
    state.menu.style.maxHeight = `${Math.round(Math.min(room, 420))}px`;
}

function openMenu(query) {

    if (editorOpen) return;

    if (!state) {

        const menu = document.createElement("div");

        menu.className = "slash-menu";
        menu.setAttribute("role", "listbox");
        menu.setAttribute("aria-label", "Şablonlar");
        menu.id = "slash-menu";

        // Tapping the menu must not take the focus (and the phone's keyboard) away from the box.
        menu.addEventListener("pointerdown", event => event.preventDefault());
        menu.addEventListener("click", onMenuClick);
        menu.addEventListener("pointermove", event => {

            const row = event.target.closest?.(".slash-item");

            if (row && state && event.pointerType === "mouse") setActive(state.rows.indexOf(row), { scroll: false });
        });

        document.body.append(menu);

        state = { menu, rows: [], active: 0, query: "" };

        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-controls", "slash-menu");
    }

    render(query);

    place();
}

function closeMenu() {

    if (!state) return;

    state.menu.remove();

    state = null;

    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
}

function sync() {

    const query = slashQuery(input.value);

    if (query === null) { closeMenu(); return; }

    openMenu(query);
}

// ----------------------------------------------------------
// Choosing
// ----------------------------------------------------------

function choose(template) {

    const result = applyTemplate(template.text);

    closeMenu();

    input.value = result.value;

    input.focus();

    input.setSelectionRange(result.start, result.end);

    // let the box grow to the new text (js/composer.js listens for "input")
    input.dispatchEvent(new Event("input", { bubbles: true }));

    input.setSelectionRange(result.start, result.end);

    armed = Boolean(findPlaceholder(result.value));

    warned = "";

    keepSelectionVisible(result.start);
}

/** Puts the blank in view when the template is longer than the box. */
function keepSelectionVisible(position) {

    const before = input.value.slice(0, position).split("\n").length - 1;

    const line = parseFloat(getComputedStyle(input).lineHeight) || 22;

    input.scrollTop = Math.max(0, before * line - line * 2);
}

function onMenuClick(event) {

    if (!state) return;

    const tool = event.target.closest?.("[data-slash]");

    const row = event.target.closest?.(".slash-item");

    if (!row) return;

    const template = allTemplates().find(item => item.id === row.dataset.id);

    if (tool && template?.user) {

        event.stopPropagation();

        if (tool.dataset.slash === "edit") editTemplate(template);
        else deleteTemplate(template);

        return;
    }

    if (row.dataset.action === "new") { newTemplate(state.query); return; }

    if (template) choose(template);
}

// ----------------------------------------------------------
// {blanks}: Tab jumps, sending is held back once
// ----------------------------------------------------------

function selectBlank() {

    const blank = findPlaceholder(input.value, input.selectionEnd) ?? findPlaceholder(input.value, 0);

    if (!blank) { armed = false; return null; }

    input.focus();

    input.setSelectionRange(blank.start, blank.end);

    keepSelectionVisible(blank.start);

    return blank;
}

/** True when the message still has an unfilled {blank} that we have not warned about yet. */
function holdSend() {

    if (!armed) return false;

    if (!findPlaceholder(input.value, 0)) { armed = false; return false; }

    if (input.value === warned) return false;

    const blank = selectBlank();

    warned = input.value;

    if (blank) showToast(`Önce {${blank.label}} alanını doldur (yine de göndermek için bir kez daha bas).`, "info", 4200);

    return Boolean(blank);
}

function onKeydown(event) {

    if (event.target !== input || event.isComposing || event.keyCode === 229) return;

    if (state) {

        if (event.key === "ArrowDown") { event.preventDefault(); setActive(state.active + 1); return; }

        if (event.key === "ArrowUp") { event.preventDefault(); setActive(state.active - 1); return; }

        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(); return; }

        if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) {

            // "/etc/hosts", "/abc"...: nothing matches, so this is an ordinary message — let Enter send it.
            if (state.menu.querySelector(".slash-empty")) { closeMenu(); return; }

            event.preventDefault();
            event.stopImmediatePropagation();

            const row = state.rows[state.active];

            if (row?.dataset.action === "new") { newTemplate(state.query); return; }

            const template = allTemplates().find(item => item.id === row?.dataset.id);

            if (template) choose(template);

            return;
        }

        return;
    }

    if (!armed || event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === "Tab" && !event.shiftKey) {

        if (selectBlank()) event.preventDefault();

        return;
    }

    if (event.key === "Enter" && !event.shiftKey && !touchFirst() && holdSend()) {

        event.preventDefault();
        event.stopImmediatePropagation();
    }
}

// ----------------------------------------------------------
// Own templates: add / edit / delete
// ----------------------------------------------------------

function editorField(label, control) {

    const wrap = document.createElement("label");

    wrap.className = "slash-field";

    const caption = document.createElement("span");

    caption.textContent = label;

    wrap.append(caption, control);

    return wrap;
}

/** The "new / edit template" window. Resolves with the saved template, or null. */
function openEditor({ template = null, name = "" } = {}) {

    editorOpen = true;

    closeMenu();

    return new Promise(resolve => {

        const overlay = document.createElement("div");

        overlay.className = "toast-confirm-overlay slash-editor-overlay";

        const form = document.createElement("form");

        form.className = "toast-confirm-card slash-editor";
        form.setAttribute("role", "dialog");
        form.setAttribute("aria-modal", "true");
        form.setAttribute("aria-label", template ? "Şablonu düzenle" : "Yeni şablon");
        form.noValidate = true;

        const title = document.createElement("p");

        title.className = "toast-confirm-message";
        title.textContent = template ? "Şablonu düzenle" : "Yeni şablon";

        const nameWrap = document.createElement("div");

        nameWrap.className = "slash-name";

        const slash = document.createElement("i");

        slash.textContent = "/";

        const nameInput = document.createElement("input");

        nameInput.type = "text";
        nameInput.maxLength = TEMPLATE_LIMITS.name + 6;
        nameInput.autocomplete = "off";
        nameInput.autocapitalize = "none";
        nameInput.spellcheck = false;
        nameInput.placeholder = "toplantı";
        nameInput.value = template?.name ?? normalizeName(name);

        nameWrap.append(slash, nameInput);

        const textInput = document.createElement("textarea");

        textInput.rows = 6;
        textInput.maxLength = TEMPLATE_LIMITS.text;
        textInput.placeholder = "Şu toplantı notlarından yapılacaklar listesi çıkar:\n\n{notlar}";
        textInput.value = template?.text ?? "";

        const help = document.createElement("p");

        help.className = "slash-help";
        help.textContent = "Boş bırakılacak yerleri {böyle} yaz: şablonu seçince ilki seçili gelir, Tab ile sonrakine geçersin.";

        const error = document.createElement("p");

        error.className = "slash-error";
        error.setAttribute("role", "alert");
        error.hidden = true;

        const actions = document.createElement("div");

        actions.className = "toast-confirm-actions";

        const cancel = document.createElement("button");

        cancel.type = "button";
        cancel.className = "message-choice-button secondary";
        cancel.textContent = "İptal";

        const save = document.createElement("button");

        save.type = "submit";
        save.className = "message-choice-button primary";
        save.textContent = "Kaydet";

        actions.append(cancel, save);

        form.append(title, editorField("Komut", nameWrap), editorField("Metin", textInput), help, error, actions);

        overlay.append(form);

        document.body.append(overlay);

        (template || name ? textInput : nameInput).focus();

        const finish = result => {

            document.removeEventListener("keydown", onKey, true);

            overlay.classList.add("closing");

            setTimeout(() => overlay.remove(), 140);

            editorOpen = false;

            resolve(result);
        };

        const onKey = event => {

            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); }
        };

        document.addEventListener("keydown", onKey, true);

        cancel.addEventListener("click", () => finish(null));

        overlay.addEventListener("click", event => { if (event.target === overlay) finish(null); });

        form.addEventListener("submit", event => {

            event.preventDefault();

            const checked = validateTemplate({ name: nameInput.value, text: textInput.value }, userTemplates, { ignoreId: template?.id ?? "" });

            if (!checked.ok) {

                error.textContent = checked.error;
                error.hidden = false;

                return;
            }

            finish(checked.template);
        });
    });
}

function afterEditor() {

    input.focus();

    sync();
}

async function newTemplate(prefill = "") {

    const saved = await openEditor({ name: prefill });

    if (saved) {

        userTemplates = sanitizeUserTemplates([{ id: `u${Date.now().toString(36)}`, ...saved }, ...userTemplates]);

        if (!persist()) showToast("Şablon kaydedildi ama bu cihaz kalıcı saklamaya izin vermiyor; uygulamayı kapatınca kaybolabilir.", "error", 6000);
        else showToast(`/${saved.name} kaydedildi`, "success");

        // the "/xyz" the user was typing has done its job
        if (slashQuery(input.value) !== null) input.value = "";
    }

    afterEditor();
}

async function editTemplate(template) {

    const saved = await openEditor({ template });

    if (saved) {

        userTemplates = sanitizeUserTemplates(userTemplates.map(item => (item.id === template.id ? { id: item.id, ...saved } : item)));

        persist();

        showToast(`/${saved.name} güncellendi`, "success");
    }

    afterEditor();
}

async function deleteTemplate(template) {

    editorOpen = true;

    const sure = await showConfirm(`“/${template.name}” şablonu silinsin mi?`, { okLabel: "Sil", danger: true });

    editorOpen = false;

    if (sure) {

        userTemplates = userTemplates.filter(item => item.id !== template.id);

        persist();

        showToast("Şablon silindi", "success");
    }

    afterEditor();
}

// ----------------------------------------------------------
// Public
// ----------------------------------------------------------

/** Opens the menu from a button: puts "/" (or "/belge"...) in the box and shows the list. */
export function openSlashMenu(prefill = "/") {

    if (!input) return;

    input.value = prefill;

    input.focus();

    input.dispatchEvent(new Event("input", { bubbles: true }));

    input.setSelectionRange(prefill.length, prefill.length);
}

export const templateGroups = GROUPS;

export function initSlashMenu() {

    input = $("message-input");
    composer = $("composer");

    if (!input || !composer) return;

    load();

    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");

    input.addEventListener("input", () => {

        sync();

        // a cleared box, or one with every blank filled, is no longer "template mode"
        if (!input.value.trim() || !findPlaceholder(input.value, 0)) { armed = false; warned = ""; }
    });

    document.addEventListener("keydown", onKeydown, true);

    // Sending with an unfilled {blank}: the first try only selects it.
    composer.addEventListener("click", event => {

        if (event.target.closest?.("#send-button") && holdSend()) {

            event.preventDefault();
            event.stopImmediatePropagation();
        }

    }, true);

    input.addEventListener("blur", () => setTimeout(() => { if (!editorOpen && document.activeElement !== input) closeMenu(); }, 160));

    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);

    // The box grows while typing: keep the menu glued to it.
    new ResizeObserver(place).observe(composer);

    // A tap outside closes the menu (taps inside are kept in the box by pointerdown above).
    document.addEventListener("pointerdown", event => {

        if (state && !state.menu.contains(event.target) && !composer.contains(event.target)) closeMenu();

    }, true);
}

/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi
 * ==========================================================
 * A small coding workshop inside the app: write HTML / CSS / JavaScript / SVG, run it at once
 * and watch it, read the console, ask the model for suggestions or fixes.
 *
 *   Kod        file tabs + editor (js/sandbox/editor.js)
 *   Önizleme   the page, in an isolated iframe
 *   Konsol     console.log / errors with the file and line, and a line to try expressions
 *   Yapay Zekâ suggestions, fixes, "add this" (js/sandbox/assistPanel.js) — nothing changes without "Uygula"
 *
 * THE PAGE IS ISOLATED. It runs in <iframe sandbox="allow-scripts allow-forms allow-modals allow-popups">
 * WITHOUT allow-same-origin: an empty origin of its own, so it cannot read Lotus' storage, keys or
 * chats (the same rule as the chat's "Önizle"). It talks to the workshop only through postMessage; every
 * message must come from THIS iframe's window and carry the token of THIS run
 * (js/sandbox/sandboxPolicy.js parseBridgeMessage), so an older run or any other window is ignored.
 *
 * The rules (joining files into a page, line numbers, console, prompts) are pure and tested
 * (tests/sandbox.test.mjs); this file only draws and wires them. It is loaded the first time
 * "Çalıştır" or the "Kod Atölyesi" card is used (js/fileCards.js, js/tools.js).
 * ==========================================================
 */

import chatManager from "../chat.js";
import { icon, escapeHtml } from "../utils.js";
import { showToast, showPrompt } from "../toast.js";
import { openKeyWizard, isKeyWizardOpen } from "../keyWizard.js";
import { buildZip, sanitizeFileName, extensionOf, uniqueNames, mimeForName } from "../fileDelivery.js";
import { saveBytesFile, saveTextFile } from "../clipboard.js";
import { savedMessage } from "../fileCards.js";
import { LIMITS, kindOf, normalizeProject, entryOf, buildPage, mapLine, parseBridgeMessage, createConsoleModel } from "./sandboxPolicy.js";
import { applyChanges } from "./assist.js";
import { TEMPLATES, templateById } from "./templates.js";
import { createEditor } from "./editor.js";
import { createAssistPanel } from "./assistPanel.js";

const STORAGE_KEY = "lotus-workshop-v1";

const DEVICES = { full: { label: "Tam", width: "" }, tablet: { label: "Tablet", width: "768px" }, phone: { label: "Telefon", width: "390px" } };

const SYMBOLS = ["Tab", "{", "}", "(", ")", "[", "]", "<", ">", "/", '"', "'", "=", ";", ":", "`", "$"];

const PANES = [
    { key: "code", label: "Kod" },
    { key: "view", label: "Önizleme" },
    { key: "console", label: "Konsol" },
    { key: "ai", label: "Yapay Zekâ" }
];

let current = null;

export const isWorkshopOpen = () => Boolean(current);

// ----------------------------------------------------------
// Small helpers
// ----------------------------------------------------------

const clone = files => files.map(file => ({ name: file.name, code: file.code }));

function randomToken() {

    try {

        const bytes = crypto.getRandomValues(new Uint8Array(12));

        return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");

    } catch {

        return Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
}

function loadSaved() {

    try {

        const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");

        if (!data || !Array.isArray(data.files)) return null;

        const { files } = normalizeProject(data.files);

        return files.length ? { files, active: String(data.active || ""), options: data.options && typeof data.options === "object" ? data.options : {} } : null;

    } catch {

        return null;
    }
}

function langOf(name) {

    const kind = kindOf(name);

    return kind === "other" ? extensionOf(name) || "txt" : kind;
}

/** A project to start from when nothing was handed over: the last one, else the counter. */
function startingProject() {

    const saved = loadSaved();

    if (saved) return saved;

    return { files: clone(templateById("sayac").files), active: "", options: {} };
}

// ----------------------------------------------------------
// The workshop
// ----------------------------------------------------------

function build() {

    const root = document.createElement("div");

    root.id = "workshop";
    root.className = "workshop";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Kod Atölyesi");

    root.innerHTML = `
        <header class="ws-top">
            <button type="button" class="ws-icon-btn" data-ws="close" aria-label="Atölyeyi kapat" title="Kapat">${icon("x")}</button>
            <h2 class="ws-title">${icon("code")}<span>Kod Atölyesi</span></h2>
            <div class="ws-top-actions">
                <button type="button" class="ws-btn" data-ws="undo" disabled title="Son değişikliği geri al (yapay zekâ, şablon, dosya silme)">${icon("chevron-left")}<span>Geri al</span></button>
                <button type="button" class="ws-btn" data-ws="templates" title="Hazır şablonlar">${icon("file")}<span>Şablonlar</span></button>
                <button type="button" class="ws-btn" data-ws="download" title="İndir">${icon("download")}<span>İndir</span></button>
                <button type="button" class="ws-btn" data-ws="settings" title="Ayarlar" aria-label="Ayarlar">${icon("gear")}<span>Ayarlar</span></button>
                <button type="button" class="ws-btn primary" data-ws="run" title="Çalıştır (Ctrl/⌘ + Enter)">${icon("play")}<span>Çalıştır</span></button>
            </div>
        </header>

        <nav class="ws-switch" role="tablist" aria-label="Bölümler">
            ${PANES.map(pane => `<button type="button" role="tab" class="ws-switch-btn" data-pane="${pane.key}" aria-selected="false">${pane.label}${pane.key === "console" ? '<i class="ws-badge" data-ws-badge hidden></i>' : ""}</button>`).join("")}
        </nav>

        <div class="ws-body" data-pane="code">

            <section class="ws-pane ws-code" aria-label="Kod">
                <div class="ws-tabs" role="tablist" aria-label="Dosyalar" data-ws-tabs></div>
                <div data-ws-editor class="ws-editor-host"></div>
                <div class="ws-symbols" data-ws-symbols aria-label="Sembol çubuğu">
                    ${SYMBOLS.map(symbol => `<button type="button" tabindex="-1" data-ins="${escapeHtml(symbol)}">${escapeHtml(symbol)}</button>`).join("")}
                </div>
            </section>

            <section class="ws-pane ws-view" aria-label="Önizleme">
                <div class="ws-view-bar">
                    <div class="ws-devices" role="group" aria-label="Ekran boyutu">
                        ${Object.entries(DEVICES).map(([key, device]) => `<button type="button" class="ws-chip" data-device="${key}">${device.label}</button>`).join("")}
                    </div>
                    <span class="ws-entry" data-ws-entry></span>
                    <button type="button" class="ws-icon-btn" data-ws="restart" aria-label="Yeniden başlat" title="Sayfayı baştan çalıştır">${icon("refresh")}</button>
                </div>
                <div class="ws-stage"><div class="ws-frame-wrap" data-ws-frame></div></div>
            </section>

            <div class="ws-dock">

                <section class="ws-pane ws-console" aria-label="Konsol">
                    <div class="ws-console-bar">
                        <strong>Konsol</strong>
                        <span class="ws-console-counts" data-ws-counts></span>
                        <button type="button" class="ws-btn" data-ws="fix" hidden>${icon("sparkles")}<span>Yapay zekâyla düzelt</span></button>
                        <button type="button" class="ws-btn" data-ws="clear">Temizle</button>
                    </div>
                    <ul class="ws-log" role="log" aria-live="off" data-ws-log></ul>
                    <form class="ws-eval" data-ws-eval>
                        <span aria-hidden="true">›</span>
                        <input type="text" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Sayfada bir ifade dene…  örn. document.title" aria-label="Sayfada çalıştırılacak ifade">
                    </form>
                </section>

                <section class="ws-pane ws-ai" aria-label="Yapay zekâ" data-ws-ai></section>
            </div>
        </div>
    `;

    return root;
}

/** Everything about one open workshop. */
function create({ pieces, focus, onClose = null }) {

    // Who wants the files when the workshop closes (the DevCore terminal writes them back to its disk).
    let closeHandler = onClose;

    const root = build();

    const $ = selector => root.querySelector(selector);

    const saved = pieces ? null : startingProject();

    let files;

    let dropped = 0;

    if (pieces) {

        const normal = normalizeProject(pieces);

        files = normal.files;

        dropped = normal.dropped;

        if (!files.length) files = clone(templateById("bos").files);

    } else {

        files = saved.files;
    }

    const state = {
        files,
        active: "",
        options: { auto: true, guard: true, device: "full", ...(saved?.options ?? {}) },
        pane: "code",
        undo: [],
        token: "",
        segments: [],
        entry: null,
        frame: null,
        evalId: 0,
        evalLog: [],
        evalAt: 0
    };

    state.active = [focus, saved?.active, entryOf(files), files[0]?.name].find(name => name && files.some(file => file.name === name)) ?? files[0].name;

    const model = createConsoleModel();

    const activeFile = () => state.files.find(file => file.name === state.active) ?? state.files[0];

    // ---- saving the project (the last one is there next time) ----

    let saveTimer = 0;

    const persist = () => {

        try {

            const text = JSON.stringify({ v: 1, files: state.files, active: state.active, options: state.options });

            if (text.length < 1_500_000) localStorage.setItem(STORAGE_KEY, text);

        } catch { /* storage is full or blocked: the project simply is not remembered */ }
    };

    const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(persist, 500); };

    // ---- menus ----

    let menu = null;

    function closeMenu() {

        if (!menu) return;

        document.removeEventListener("pointerdown", menu.outside, true);

        menu.element.remove();

        menu = null;
    }

    function showMenu(anchor, items) {

        const same = menu?.anchor === anchor;

        closeMenu();

        if (same) return;

        const element = document.createElement("div");

        element.className = "ws-menu";
        element.setAttribute("role", "menu");

        element.innerHTML = items.map((item, index) => `
            <button type="button" role="${item.checked === undefined ? "menuitem" : "menuitemcheckbox"}" ${item.checked === undefined ? "" : `aria-checked="${item.checked}"`} data-item="${index}">
                ${item.checked === undefined ? "" : `<span class="ws-check" aria-hidden="true">${item.checked ? icon("check") : ""}</span>`}
                <span class="ws-menu-text"><strong>${escapeHtml(item.label)}</strong>${item.hint ? `<small>${escapeHtml(item.hint)}</small>` : ""}</span>
            </button>`).join("");

        root.append(element);

        const box = anchor.getBoundingClientRect();
        const host = root.getBoundingClientRect();

        element.style.top = `${Math.round(box.bottom - host.top + 6)}px`;
        element.style.right = `${Math.max(8, Math.round(host.right - box.right))}px`;

        const outside = event => { if (!element.contains(event.target) && !anchor.contains(event.target)) closeMenu(); };

        document.addEventListener("pointerdown", outside, true);

        element.addEventListener("click", event => {

            const button = event.target.closest("[data-item]");

            if (!button) return;

            const item = items[Number(button.dataset.item)];

            closeMenu();

            item.run();
        });

        menu = { element, anchor, outside };

        element.querySelector("button")?.focus({ preventScroll: true });
    }

    // ---- undo ----

    function pushUndo() {

        state.undo.push({ files: clone(state.files), active: state.active });

        if (state.undo.length > 25) state.undo.shift();

        syncUndo();
    }

    const syncUndo = () => { $('[data-ws="undo"]').disabled = state.undo.length === 0; };

    // ---- the editor and the file tabs ----

    const editor = createEditor($("[data-ws-editor]"), {

        onInput(value) {

            activeFile().code = value;

            scheduleSave();

            if (state.options.auto) scheduleRun();
        },

        onRun: () => run({ reveal: true })
    });

    function renderTabs() {

        $("[data-ws-tabs]").innerHTML = state.files.map(file => `
            <span class="ws-tab ${file.name === state.active ? "is-active" : ""}">
                <button type="button" role="tab" aria-selected="${file.name === state.active}" data-file="${escapeHtml(file.name)}">${escapeHtml(file.name)}</button>
                ${file.name === state.active && state.files.length > 1 ? `<button type="button" class="ws-tab-x" data-file-delete="${escapeHtml(file.name)}" aria-label="${escapeHtml(file.name)} dosyasını sil" title="Dosyayı sil">${icon("x")}</button>` : ""}
            </span>`).join("") + `<button type="button" class="ws-tab-add" data-file-add aria-label="Yeni dosya" title="Yeni dosya">${icon("plus")}</button>`;

        $("[data-ws-tabs]").querySelector(".is-active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }

    function openFile(name) {

        if (!state.files.some(file => file.name === name)) return;

        state.active = name;

        editor.setLang(langOf(name));

        editor.value = activeFile().code;

        renderTabs();

        scheduleSave();
    }

    async function addFile() {

        if (state.files.length >= LIMITS.files) { showToast(`En çok ${LIMITS.files} dosya olabilir.`, "info"); return; }

        const answer = await showPrompt("Yeni dosyanın adı", "stil.css  ·  oyun.js  ·  sayfa.html");

        if (!answer) return;

        let name = sanitizeFileName(answer);

        if (!name) { showToast("Geçerli bir dosya adı yaz.", "error"); return; }

        if (!extensionOf(name)) name += ".js";

        const names = uniqueNames([...state.files.map(file => file.name), name]);

        name = names.at(-1);

        pushUndo();

        state.files.push({ name, code: "" });

        openFile(name);

        editor.focus();
    }

    function deleteFile(name) {

        if (state.files.length < 2) return;

        pushUndo();

        const index = state.files.findIndex(file => file.name === name);

        state.files.splice(index, 1);

        openFile(state.files[Math.max(0, index - 1)].name);

        if (state.options.auto) scheduleRun(0);

        showToast(`${name} silindi. Geri al ile döndürebilirsin.`, "info", 3500);
    }

    /** Replaces the whole project (a template, an applied answer, undo) and runs it. */
    function setProject(files, active = "") {

        state.files = normalizeProject(files).files;

        if (!state.files.length) state.files = clone(templateById("bos").files);

        state.active = [active, state.active, entryOf(state.files), state.files[0].name].find(name => name && state.files.some(file => file.name === name));

        openFile(state.active);

        persist();

        run();
    }

    // ---- running the page ----

    let runTimer = 0;

    const scheduleRun = (delay = 800) => { clearTimeout(runTimer); runTimer = setTimeout(() => run(), delay); };

    function mountFrame(html) {

        const wrap = $("[data-ws-frame]");

        const frame = document.createElement("iframe");

        frame.className = "ws-frame";
        frame.title = "Önizleme";
        frame.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups");
        frame.setAttribute("referrerpolicy", "no-referrer");
        frame.srcdoc = html;

        wrap.replaceChildren(frame);

        state.frame = frame;
    }

    function run({ reveal = false } = {}) {

        clearTimeout(runTimer);

        const { files } = normalizeProject(state.files);

        state.token = randomToken();

        const page = buildPage(files, { token: state.token, guard: state.options.guard });

        state.segments = page.segments;
        state.entry = page.entry;

        model.clear();

        for (const note of page.notes) model.add({ level: "info", text: note });

        editor.mark(0);

        $("[data-ws-entry]").textContent = page.entry ? `${page.entry}` : "";

        mountFrame(page.html);

        paintConsole();

        if (reveal && narrow()) setPane("view");
    }

    // ---- the console ----

    let consoleFrame = 0;

    const paintConsoleSoon = () => { if (!consoleFrame) consoleFrame = requestAnimationFrame(paintConsole); };

    function paintConsole() {

        consoleFrame = 0;

        const list = $("[data-ws-log]");

        const stuck = list.scrollTop + list.clientHeight >= list.scrollHeight - 28;

        list.innerHTML = model.entries.length
            ? model.entries.map(entry => `
                <li class="ws-line is-${escapeHtml(entry.level)}">
                    <span class="ws-line-text">${escapeHtml(entry.text)}</span>
                    ${entry.count > 1 ? `<b class="ws-count">${entry.count}</b>` : ""}
                    ${entry.where ? `<button type="button" class="ws-where" data-where="${escapeHtml(entry.where)}">${escapeHtml(entry.where)}</button>` : ""}
                </li>`).join("")
            : `<li class="ws-line is-empty">Konsol boş. console.log çıktıları ve hatalar burada görünür.</li>`;

        if (stuck) list.scrollTop = list.scrollHeight;

        const { errors, warnings } = model;

        const badge = $("[data-ws-badge]");

        badge.hidden = !errors && !warnings;
        badge.textContent = String(errors || warnings);
        badge.dataset.level = errors ? "error" : "warn";

        $("[data-ws-counts]").textContent = [errors ? `${errors} hata` : "", warnings ? `${warnings} uyarı` : ""].filter(Boolean).join(" · ");

        $('[data-ws="fix"]').hidden = !errors;
    }

    function onMessage(event) {

        if (!state.frame || event.source !== state.frame.contentWindow) return;

        const message = parseBridgeMessage(event.data, state.token);

        if (!message) return;

        if (message.type === "console") {

            if (message.level === "clear") model.clear();
            else model.add({ level: message.level, text: message.text });

        } else if (message.type === "error") {

            const at = mapLine(state.segments, state.entry, message.line);

            model.add({ level: "error", text: message.message, where: at ? `${at.file}:${at.line}` : message.line ? `satır ${message.line}` : "" });

        } else if (message.type === "result") {

            model.add({ level: message.ok ? "result" : "error", text: message.text });

        } else {

            return;
        }

        paintConsoleSoon();
    }

    window.addEventListener("message", onMessage);

    function evaluate(code) {

        const text = code.trim();

        if (!text) return;

        model.add({ level: "input", text: `› ${text}` });

        if (!state.frame?.contentWindow) {

            model.add({ level: "warn", text: "Önce sayfayı çalıştır." });

            paintConsole();

            return;
        }

        state.evalLog.push(text);

        state.evalAt = state.evalLog.length;

        state.evalId += 1;

        state.frame.contentWindow.postMessage({ __lotusRun: state.token, id: state.evalId, code: text }, "*");

        paintConsole();
    }

    // ---- panes ----

    const narrowQuery = window.matchMedia("(max-width: 899px)");

    function narrow() { return narrowQuery.matches; }

    const onLayout = () => setPane(state.pane);

    narrowQuery.addEventListener?.("change", onLayout);

    function setPane(key) {

        state.pane = key;

        $(".ws-body").dataset.pane = key;

        // Side by side (wide screens) the code and the page are always there: the switch only picks what is under the page.
        const shown = narrow() ? key : key === "ai" ? "ai" : "console";

        root.querySelectorAll(".ws-switch-btn").forEach(button => button.setAttribute("aria-selected", String(button.dataset.pane === shown)));

        if (key === "console") paintConsole();
    }

    function setDevice(key) {

        if (!DEVICES[key]) key = "full";

        state.options.device = key;

        $("[data-ws-frame]").style.setProperty("--ws-frame-width", DEVICES[key].width || "100%");

        $(".ws-stage").dataset.device = key;

        root.querySelectorAll("[data-device]").forEach(button => button.classList.toggle("is-on", button.dataset.device === key));

        scheduleSave();
    }

    // ---- download ----

    async function downloadActive() {

        const file = activeFile();

        const mode = await saveTextFile(file.name, file.code, mimeForName(file.name));

        showToast(savedMessage(mode, file.name), mode === "failed" ? "error" : "success", 5000);
    }

    async function downloadZip() {

        const bytes = buildZip(state.files.map(file => ({ name: file.name, text: file.code })));

        const mode = await saveBytesFile("kod-atolyesi.zip", bytes, "application/zip");

        showToast(mode === "failed" ? "ZIP kaydedilemedi. Dosyaları tek tek indirebilirsin." : savedMessage(mode, "kod-atolyesi.zip"), mode === "failed" ? "error" : "success", 5000);
    }

    async function downloadSinglePage() {

        const { files } = normalizeProject(state.files);

        const page = buildPage(files, { token: "x", guard: false, bridge: false });

        const mode = await saveTextFile("sayfa.html", page.html, "text/html");

        showToast(savedMessage(mode, "sayfa.html"), mode === "failed" ? "error" : "success", 5000);
    }

    // ---- the assistant ----

    const assist = createAssistPanel($("[data-ws-ai]"), {

        complete: (system, user, controller, timeoutMs) => chatManager.apiManager.completeOnce(system, user, { controller, timeoutMs }),

        getFiles: () => clone(state.files),

        getFocus: () => state.active,

        getReport: () => model.report(),

        apply(changes) {

            pushUndo();

            state.files = normalizeProject(applyChanges(state.files, changes)).files;

            const first = changes.find(change => state.files.some(file => file.name === change.name));

            setProject(state.files, first?.name ?? state.active);

            showToast("Değişiklikler uygulandı.", "success", 2500);
        },

        openKeys: () => openKeyWizard()
    });

    // ---- events ----

    root.addEventListener("click", event => {

        const target = event.target;

        const action = target.closest("[data-ws]")?.dataset.ws;

        if (action) {

            const button = target.closest("[data-ws]");

            if (action === "close") close();
            else if (action === "run") run({ reveal: true });
            else if (action === "restart") run();
            else if (action === "undo") {

                const last = state.undo.pop();

                syncUndo();

                if (last) setProject(last.files, last.active);

            } else if (action === "clear") { model.clear(); paintConsole(); }
            else if (action === "fix") { setPane("ai"); assist.ask({ action: "fix" }); }
            else if (action === "templates") {

                showMenu(button, TEMPLATES.map(template => ({

                    label: template.title,
                    hint: template.hint,

                    run() {

                        pushUndo();

                        setProject(clone(template.files));

                        showToast(`"${template.title}" açıldı. Geri al ile eski çalışmana dönebilirsin.`, "info", 4000);
                    }
                })));

            } else if (action === "download") {

                showMenu(button, [
                    { label: `${state.active} dosyasını indir`, hint: "Yalnızca açık olan dosya", run: downloadActive },
                    { label: "Tüm projeyi ZIP olarak indir", hint: `${state.files.length} dosya`, run: downloadZip },
                    { label: "Tek sayfa HTML olarak indir", hint: "CSS ve JS sayfanın içine gömülür", run: downloadSinglePage }
                ]);

            } else if (action === "settings") {

                showMenu(button, [
                    {
                        label: "Yazarken otomatik çalıştır",
                        hint: "Yazmayı bıraktıktan kısa süre sonra",
                        checked: state.options.auto,
                        run() { state.options.auto = !state.options.auto; scheduleSave(); }
                    },
                    {
                        label: "Sonsuz döngü koruması",
                        hint: "Takılan bir döngü uygulamayı dondurmasın",
                        checked: state.options.guard,
                        run() { state.options.guard = !state.options.guard; scheduleSave(); run(); }
                    }
                ]);
            }

            return;
        }

        const pane = target.closest("[data-pane].ws-switch-btn");

        if (pane) { setPane(pane.dataset.pane); return; }

        const device = target.closest("[data-device]");

        if (device) { setDevice(device.dataset.device); return; }

        const tab = target.closest("[data-file]");

        if (tab) { openFile(tab.dataset.file); return; }

        const remove = target.closest("[data-file-delete]");

        if (remove) { deleteFile(remove.dataset.fileDelete); return; }

        if (target.closest("[data-file-add]")) { addFile(); return; }

        const where = target.closest("[data-where]");

        if (where) {

            const [, file, line] = where.dataset.where.match(/^(.+):(\d+)$/) ?? [];

            if (file && state.files.some(item => item.name === file)) {

                if (narrow()) setPane("code");

                openFile(file);

                editor.goto(Number(line));

                editor.mark(Number(line));
            }
        }
    });

    // The symbol bar must not take the keyboard away from the editor.
    $("[data-ws-symbols]").addEventListener("pointerdown", event => event.preventDefault());

    $("[data-ws-symbols]").addEventListener("click", event => {

        const button = event.target.closest("[data-ins]");

        if (!button) return;

        const symbol = button.dataset.ins;

        editor.insert(symbol === "Tab" ? "  " : symbol);
    });

    const evalForm = $("[data-ws-eval]");

    const evalInput = evalForm.querySelector("input");

    evalForm.addEventListener("submit", event => {

        event.preventDefault();

        evaluate(evalInput.value);

        evalInput.value = "";
    });

    evalInput.addEventListener("keydown", event => {

        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;

        if (!state.evalLog.length) return;

        event.preventDefault();

        state.evalAt = Math.min(state.evalLog.length, Math.max(0, state.evalAt + (event.key === "ArrowUp" ? -1 : 1)));

        evalInput.value = state.evalLog[state.evalAt] ?? "";
    });

    const onKey = event => {

        if (event.key !== "Escape") return;

        if (menu) { event.preventDefault(); event.stopPropagation(); closeMenu(); return; }

        // Escape inside the editor means "let Tab leave the editor"; a prompt or the key wizard on top has its own Escape.
        if (event.target?.classList?.contains("ws-input") || document.querySelector(".toast-confirm-overlay") || isKeyWizardOpen()) return;

        event.preventDefault();
        event.stopPropagation();

        close();
    };

    document.addEventListener("keydown", onKey, true);

    // ---- start ----

    const opener = document.activeElement;

    document.body.append(root);

    document.body.classList.add("workshop-open");

    setDevice(state.options.device);

    setPane("code");

    renderTabs();

    openFile(state.active);

    syncUndo();

    paintConsole();

    run();

    if (dropped) showToast(`${dropped} kod bloğu atölyeye sığmadı (en çok ${LIMITS.files} dosya).`, "info", 5000);

    $('[data-ws="run"]').focus({ preventScroll: true });

    function close() {

        if (current?.root !== root) return;

        current = null;

        clearTimeout(runTimer);
        clearTimeout(saveTimer);

        persist();

        assist.stop();

        closeMenu();

        window.removeEventListener("message", onMessage);

        narrowQuery.removeEventListener?.("change", onLayout);

        document.removeEventListener("keydown", onKey, true);

        // The page goes first: its timers, sounds and animations stop with it.
        state.frame?.remove();

        editor.destroy();

        root.remove();

        document.body.classList.remove("workshop-open");

        try { opener?.focus?.({ preventScroll: true }); } catch { /* the opener is gone */ }

        const handler = closeHandler;

        closeHandler = null;

        if (handler) {

            try { handler(state.files.map(file => ({ name: file.name, code: file.code }))); } catch { /* a failing listener must not break closing */ }
        }
    }

    return {

        root,

        close,

        /** A new set of files handed over while the workshop is open (another "Çalıştır" in the chat). */
        replace(nextPieces, nextFocus) {

            const normal = normalizeProject(nextPieces);

            if (!normal.files.length) return;

            pushUndo();

            setProject(normal.files, nextFocus);

            showToast("Kod atölyeye alındı. Geri al ile önceki çalışmana dönebilirsin.", "info", 4000);
        },

        /** Shows a file's tab. */
        show(name) { openFile(name); },

        /** Who gets the files when the workshop closes (null: nobody). */
        setOnClose(handler) { closeHandler = typeof handler === "function" ? handler : null; },

        // (for tests)
        get state() { return state; }
    };
}

// ----------------------------------------------------------
// Public
// ----------------------------------------------------------

/**
 * Opens the workshop.
 * @param {{ pieces?: { name?: string, lang?: string, code: string }[], focus?: string, onClose?: (files: { name: string, code: string }[]) => void }} [options]
 *   pieces: the code to start with (a chat message's code blocks); without it the last project (or the counter) opens.
 *   focus: the file to show first.
 *   onClose: called once, with the files as they are, when the workshop closes (the DevCore terminal saves them to its disk).
 */
export function openWorkshop({ pieces = null, focus = "", onClose = null } = {}) {

    if (current) {

        if (pieces) current.replace(pieces, focus);

        if (onClose) current.setOnClose(onClose);

        return current;
    }

    current = create({ pieces, focus, onClose });

    return current;
}

export function closeWorkshop() {

    current?.close();
}

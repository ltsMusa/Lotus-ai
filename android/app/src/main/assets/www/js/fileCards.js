/**
 * ==========================================================
 * Lotus AI - Dosya kartları: indir, önizle, kopyala, ZIP
 * ==========================================================
 * js/markdown.js draws a code block with a file name as a card (and gives a
 * long unnamed block "İndir"). This file makes their buttons work:
 *
 *   İndir     → saves the file (Android: the phone's Downloads folder; browser: a download)
 *   Önizle    → runs an HTML / SVG page in a window of its own
 *               (a PDF / Word / Excel / PowerPoint card shows what the file holds, with no script at all)
 *   Kopyala   → the code to the clipboard
 *   ZIP       → a message with 2+ files gets "Hepsini ZIP olarak indir"
 *
 * THE PREVIEW IS ISOLATED. A page a model wrote is not code we trust, and
 * the app keeps API keys and chats in its storage. The page runs in an
 * <iframe sandbox="allow-scripts …"> WITHOUT allow-same-origin: it gets an
 * empty, separate origin, so it cannot read the app's storage, cookies or
 * keys, and cannot navigate the app away. (A generated page that itself
 * needs localStorage therefore shows an error inside the preview.)
 * ==========================================================
 */

import { copyText, saveTextFile, saveBytesFile, nativeSaveLocation } from "./clipboard.js";
import { showToast } from "./toast.js";
import { buildZip, formatSize, byteLength, FILE_LIMITS, mimeForName, isPreviewable, documentKind } from "./fileDelivery.js";
import { icon, escapeHtml } from "./utils.js";
import { isRunnableLang, isRunnableName } from "./sandbox/kinds.js";

const bound = new WeakSet();

/** What the saving said, in words. */
export function savedMessage(mode, name) {

    if (mode === "native") {

        const where = nativeSaveLocation();

        return where.includes("/") ? `${name} şuraya kaydedildi: ${where}` : `${where || name} İndirilenler klasörüne kaydedildi`;
    }

    if (mode === "download") return `${name} indirildi`;

    if (mode === "share") return "Paylaşım menüsü açıldı";

    if (mode === "copied") return "Bu ortamda dosya indirilemiyor; içeriği panoya kopyaladım.";

    return "Dosya kaydedilemedi.";
}

function readHolder(holder) {

    return {
        name: holder.dataset.name || "lotus-dosya.txt",
        code: holder.querySelector("code")?.textContent ?? ""
    };
}

/**
 * The code of the message the block is in, as the Kod Atölyesi's starting files: every page, style,
 * script and drawing, with the clicked one first in view. A block with a file name keeps it; an
 * unnamed one gets a name from its language (js/sandbox/kinds.js friendlyName).
 */
export function workshopPieces(holder) {

    const content = holder.closest(".message-content") || holder.parentElement || holder;

    const pieces = [];

    let focus = "";

    for (const block of content.querySelectorAll(".code-block[data-lang], .file-card[data-state='ready']:not([data-video]):not([data-document])")) {

        const named = block.classList.contains("file-card");

        const name = named ? block.dataset.name || "" : "";

        const lang = block.dataset.lang || "";

        if (named ? !isRunnableName(name) : !isRunnableLang(lang)) continue;

        const code = block.querySelector("code")?.textContent ?? "";

        if (!code.trim()) continue;

        pieces.push({ name, lang, code });

        if (block === holder) focus = pieces.length - 1;
    }

    return { pieces, focus };
}

/** The document engine is loaded the first time a PDF / Word / Excel / PowerPoint card needs it. */
const loadDocuments = () => import("./docs/documents.js");

async function downloadDocument(name, source) {

    let built;

    try {

        const { buildDocument } = await loadDocuments();

        built = buildDocument(name, source);

    } catch (error) {

        console.warn("Document could not be built:", error);

        showToast(`${name} hazırlanamadı. Kaynağı kopyalayıp kendin kaydedebilirsin.`, "error", 6000);

        return;
    }

    const mode = await saveBytesFile(name, built.bytes, built.mime);

    showToast(savedMessage(mode, name), mode === "failed" ? "error" : "success", 5000);
}

export async function downloadFile(name, code) {

    if (documentKind(name)) return downloadDocument(name, code);

    const mode = await saveTextFile(name, code, mimeForName(name));

    showToast(savedMessage(mode, name), mode === "failed" ? "error" : "success", 5000);
}

async function downloadZip(content) {

    // (a video card holds a script, not a file)
    const cards = [...content.querySelectorAll('.file-card[data-state="ready"]:not([data-video])')].slice(0, FILE_LIMITS.files);

    const documents = cards.some(card => documentKind(card.dataset.name)) ? await loadDocuments().catch(() => null) : null;

    const files = cards.map(card => {

        const { name, code } = readHolder(card);

        if (!documents || !documentKind(name)) return { name, text: code };

        try {

            return { name, data: documents.buildDocument(name, code).bytes };

        } catch {

            return { name: `${name}.md`, text: code };
        }
    });

    const bytes = buildZip(files);

    if (bytes.length > FILE_LIMITS.zipBytes) {

        showToast(`Dosyalar çok büyük (${formatSize(bytes.length)}). Tek tek indir.`, "error", 5000);

        return;
    }

    const mode = await saveBytesFile("lotus-dosyalar.zip", bytes, "application/zip");

    showToast(mode === "failed" ? "ZIP kaydedilemedi. Dosyaları tek tek indirebilirsin." : savedMessage(mode, "lotus-dosyalar.zip"), mode === "failed" ? "error" : "success", 5000);
}

/** "Hepsini ZIP olarak indir" under a message that has two or more finished file cards. */
function syncZipBar(content) {

    const cards = content.querySelectorAll('.file-card[data-state="ready"]:not([data-video])');

    const old = content.querySelector(":scope > .file-zip-bar");

    if (cards.length < 2) { old?.remove(); return; }

    const total = [...cards].reduce((sum, card) => sum + byteLength(readHolder(card).code), 0);

    const text = `${cards.length} dosya · ${formatSize(total)}`;

    if (old) {

        old.querySelector(".file-zip-count").textContent = text;

        return;
    }

    const bar = document.createElement("div");

    bar.className = "file-zip-bar";

    bar.innerHTML = `
        <span class="file-zip-count">${escapeHtml(text)}</span>
        <button class="file-card-button primary" type="button" data-file-action="zip">${icon("download")}<span>Hepsini ZIP olarak indir</span></button>
    `;

    content.append(bar);
}

async function onClick(event) {

    const button = event.target.closest?.("[data-file-action]");

    if (!button || button.disabled) return;

    const action = button.dataset.fileAction;

    if (action === "zip") {

        button.disabled = true;

        try { await downloadZip(button.closest(".message-content") || button.parentElement); } finally { button.disabled = false; }

        return;
    }

    const holder = button.closest(".file-card, .code-block");

    if (!holder) return;

    const { name, code } = readHolder(holder);

    if (action === "download") {

        button.disabled = true;

        try { await downloadFile(name, code); } finally { button.disabled = false; }

    } else if (action === "preview") {

        openPreview(name, code);

    } else if (action === "workshop") {

        // The workshop (editor, preview, console) is loaded the first time a "Çalıştır" needs it.
        button.disabled = true;

        try {

            const { pieces, focus } = workshopPieces(holder);

            const { openWorkshop } = await import("./sandbox/workspace.js");

            const handle = openWorkshop({ pieces: pieces.length ? pieces : [{ name, code }], focus: "" });

            // Show the clicked block first, by the name the workshop gave it.
            if (Number.isInteger(focus) && handle?.state) {

                const { normalizeProject } = await import("./sandbox/sandboxPolicy.js");

                const named = normalizeProject(pieces).files[focus]?.name;

                if (named) handle.show?.(named);
            }

        } catch (error) {

            console.warn("Kod Atölyesi could not open:", error);

            showToast("Kod Atölyesi açılamadı.", "error");

        } finally {

            button.disabled = false;
        }

    } else if (action === "video") {

        // The studio (drawing, music, recording) is loaded the first time a video card needs it.
        button.disabled = true;

        try {

            const { openVideoStudio } = await import("./video/videoStudio.js");

            await openVideoStudio({ source: code, name });

        } catch (error) {

            console.warn("Video studio could not open:", error);

            showToast("Video stüdyosu açılamadı.", "error");

        } finally {

            button.disabled = false;
        }

    } else if (action === "copy") {

        const ok = await copyText(code);

        const label = button.querySelector("span");

        if (label) {

            label.textContent = ok ? "Kopyalandı" : "Kopyalanamadı";

            setTimeout(() => { label.textContent = "Kopyala"; }, 1600);
        }
    }
}

/** Wires the buttons inside `root` (a message). Safe to call again after the message is redrawn. */
export function bindFileCards(root) {

    if (!root?.querySelectorAll) return;

    if (!bound.has(root)) {

        bound.add(root);

        root.addEventListener("click", onClick);
    }

    const contents = root.matches?.(".message-content") ? [root] : [...root.querySelectorAll(".message-content")];

    contents.forEach(syncZipBar);

    contents.forEach(syncDocumentInfo);
}

// ----------------------------------------------------------
// Pages / slides / size of a document card (the real file is built once, in the background)
// ----------------------------------------------------------

const documentInfo = new Map();

const documentPending = new Set();

function showDocumentInfo(card, info) {

    const sub = card.querySelector(".file-card-sub");

    if (sub && info) sub.textContent = [card.dataset.label, info].filter(Boolean).join(" · ");
}

function syncDocumentInfo(content) {

    content.querySelectorAll('.file-card[data-state="ready"][data-document]').forEach(card => {

        const key = card.dataset.key;

        if (!key) return;

        if (documentInfo.has(key)) { showDocumentInfo(card, documentInfo.get(key)); return; }

        if (documentPending.has(key)) return;

        documentPending.add(key);

        const { name, code } = readHolder(card);

        setTimeout(async () => {

            let info = "";

            try {

                const { describeDocument } = await loadDocuments();

                info = describeDocument(name, code);

            } catch {

                info = "";
            }

            documentPending.delete(key);

            documentInfo.set(key, info);

            if (documentInfo.size > 40) documentInfo.delete(documentInfo.keys().next().value);

            // The message may have been redrawn meanwhile: update whichever cards carry this key now.
            document.querySelectorAll(".file-card[data-document]").forEach(other => { if (other.dataset.key === key) showDocumentInfo(other, info); });

        }, 60);
    });
}

// ----------------------------------------------------------
// Preview
// ----------------------------------------------------------

/** The page the preview window runs. */
export function previewDocument(name, text) {

    const source = String(text ?? "");

    if (/\.svg$/i.test(name)) {

        return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center}svg{max-width:100%;max-height:100%}</style>${source}`;
    }

    // A fragment (no <html>, no doctype) would open in quirks mode.
    if (!/<!doctype|<html[\s>]/i.test(source)) {

        return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${source}`;
    }

    return source;
}

let preview = null;

export function closePreview() {

    if (!preview) return;

    const { overlay, onKey, opener } = preview;

    preview = null;

    document.removeEventListener("keydown", onKey, true);

    overlay.remove();

    try { opener?.focus?.(); } catch { /* the opener is gone */ }
}

export function openPreview(name, text) {

    closePreview();

    const isDocument = Boolean(documentKind(name));

    if (!isDocument && !isPreviewable(name) && !/<!doctype html|<html[\s>]/i.test(text)) {

        showToast("Bu dosya önizlenemez.", "info");

        return;
    }

    if (String(text).length > FILE_LIMITS.previewChars) {

        showToast("Önizleme için dosya çok büyük. İndirip aç.", "info", 5000);

        return;
    }

    const overlay = document.createElement("div");

    overlay.className = "file-preview";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", `Önizleme: ${name}`);

    overlay.innerHTML = `
        <div class="file-preview-panel">
            <div class="file-preview-bar">
                <span class="file-preview-title">${icon(isDocument ? "file" : "globe")}<span>${escapeHtml(name)}</span></span>
                ${isDocument ? "" : `<button class="file-preview-button" type="button" data-preview="restart" aria-label="Yeniden başlat" title="Yeniden başlat">${icon("refresh")}</button>`}
                <button class="file-preview-button" type="button" data-preview="download" aria-label="İndir" title="İndir">${icon("download")}</button>
                <button class="file-preview-button" type="button" data-preview="close" aria-label="Kapat" title="Kapat">${icon("x")}</button>
            </div>
            <iframe class="file-preview-frame" title="${escapeHtml(name)}" referrerpolicy="no-referrer"
                sandbox="${isDocument ? "" : "allow-scripts allow-forms allow-modals allow-popups"}"></iframe>
            <p class="file-preview-note">${isDocument
                ? "Bu, belgenin içeriğinin önizlemesi. İndirdiğin dosyada düzen Word, Excel, PowerPoint ya da PDF okuyucunda biraz farklı görünebilir."
                : "Önizleme yalıtılmış çalışır: sayfa Lotus'un verilerine, anahtarlarına ve sohbetlerine erişemez."}</p>
        </div>
    `;

    const frame = overlay.querySelector("iframe");

    // A document's page is built by the document engine (loaded on demand); a web page is shown as written.
    const doc = isDocument
        ? loadDocuments().then(({ previewHtml }) => previewHtml(name, text))
        : Promise.resolve(previewDocument(name, text));

    const run = () => {

        doc.then(html => { if (preview?.overlay === overlay) frame.srcdoc = html; }).catch(() => {

            showToast("Önizleme hazırlanamadı.", "error");

            closePreview();
        });
    };

    overlay.addEventListener("click", async event => {

        const action = event.target.closest?.("[data-preview]")?.dataset.preview;

        if (action === "close") closePreview();
        else if (action === "restart") { frame.srcdoc = ""; setTimeout(run, 30); }
        else if (action === "download") await downloadFile(name, text);
    });

    const onKey = event => {

        if (event.key !== "Escape") return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        closePreview();
    };

    document.addEventListener("keydown", onKey, true);

    document.body.append(overlay);

    preview = { overlay, onKey, opener: document.activeElement };

    run();

    overlay.querySelector('[data-preview="close"]')?.focus();
}

/**
 * ==========================================================
 * Lotus AI - "Paylaş → Lotus" ve kısayollar
 * ==========================================================
 * Başka bir uygulamada "Paylaş → Lotus AI" deyince:
 *   • yeni bir sohbet açılır,
 *   • paylaşılan metin/bağlantı yazı kutusuna alıntı olarak konur,
 *   • kutunun üstünde "Özetle · Çevir · Açıkla · Düzelt · Cevap yaz" kısa yolları çıkar.
 * Hiçbir şey kendiliğinden gönderilmez; kısa yola dokunmak ya da gönder düğmesi gerekir.
 *
 * Gelen içerik iki yoldan gelir (kurallar js/sharePolicy.js'te):
 *   – PWA / tarayıcı: manifest.json share_target → index.html?share_text=…   (adres hemen temizlenir)
 *   – Android uygulaması: MainActivity.java paylaşımı tutar; sayfa LotusNative.takePendingShare…() ile alır
 * Aynı dosya, manifest "shortcuts" için ?action=new / ?action=image'ı da karşılar
 * (uygulama simgesine uzun basınca "Yeni sohbet", "Görsel stüdyosu").
 * ==========================================================
 */

import Storage from "./storage.js";
import chatManager from "./chat.js";
import { openTools } from "./tools.js";
import { showToast } from "./toast.js";
import { icon } from "./utils.js";
import { callNative } from "./nativeBridge.js";
import { makeShare, parseShareQuery, stripShareParams, shareDraft, sharePreview, actionsFor, runAction } from "./sharePolicy.js";

const ACTION_ICONS = { summarize: "file", translate: "languages", explain: "info", improve: "pencil", reply: "chat" };

const $ = id => document.getElementById(id);

/** What the card currently shows: { share, draft } */
let current = null;

function setComposerText(text) {

    const input = $("message-input");

    if (!input) return;

    input.value = text;

    input.dispatchEvent(new Event("input", { bubbles: true }));

    input.focus({ preventScroll: true });

    input.setSelectionRange(text.length, text.length);
}

export function hideShareCard({ clearDraft = false } = {}) {

    const card = $("share-card");

    if (card) {

        card.classList.add("hidden");

        card.replaceChildren();
    }

    const previous = current;

    current = null;

    // The quote is taken out again only while the user has not written anything of their own.
    if (clearDraft && previous) {

        const input = $("message-input");

        if (input && input.value === previous.draft) setComposerText("");
    }
}

function button(className, label, iconName, onClick) {

    const element = document.createElement("button");

    element.type = "button";

    element.className = className;

    element.innerHTML = iconName ? icon(iconName) : "";

    if (label) element.append(label);

    element.addEventListener("click", onClick);

    return element;
}

function startAction(share, actionId) {

    const plan = runAction(share, actionId);

    if (!plan) return;

    if (plan.tool) {

        hideShareCard({ clearDraft: true });

        openTools(plan.tool, plan.values, { run: true });

        return;
    }

    if (!chatManager.sendPrompt(plan.prompt)) {

        showToast("Lotus şu an bir yanıt hazırlıyor — bitince tekrar dene.", "info", 3500);

        return;
    }

    hideShareCard({ clearDraft: true });
}

function renderCard(share) {

    const card = $("share-card");

    if (!card) return;

    const title = document.createElement("span");

    title.className = "share-card-title";

    title.innerHTML = icon("sparkles");

    title.append("Paylaşılan içerik");

    const close = button("share-card-close", "", "x", () => hideShareCard({ clearDraft: true }));

    close.setAttribute("aria-label", "Kapat");

    const head = document.createElement("div");

    head.className = "share-card-head";

    head.append(title, close);

    // textContent only: what another app sent is never put in as HTML.
    const preview = document.createElement("p");

    preview.className = "share-card-preview";

    preview.textContent = sharePreview(share);

    const actions = document.createElement("div");

    actions.className = "share-card-actions";

    for (const action of actionsFor(share)) {

        const chip = button("share-chip", action.label, ACTION_ICONS[action.id], () => startAction(share, action.id));

        chip.dataset.action = action.id;

        actions.append(chip);
    }

    card.replaceChildren(head, preview, actions);

    card.classList.remove("hidden");
}

/**
 * Waits until the app has finished starting: the last chat is restored (Storage.ready) and every other module's
 * start-up code has run. That code runs in the same "page is ready" event as this file's, so one more turn of the
 * event loop is needed — otherwise a button this file clicks could still be missing its listener.
 */
async function appReady() {

    await Storage.ready;

    await new Promise(resolve => setTimeout(resolve, 0));
}

/** Shows shared content: a fresh chat, the quote in the message box, the quick actions. */
export async function presentShare(share) {

    if (!share) return;

    // Let the app finish starting (it restores the last chat) — then open a clean one for this.
    await appReady();

    await Storage.startNewConversation();

    current = { share, draft: shareDraft(share) };

    setComposerText(current.draft);

    renderCard(share);
}

// ----------------------------------------------------------
// The two doors
// ----------------------------------------------------------

/** Android app: the text another app shared with Lotus (taken once). */
export function readNativeShare() {

    const text = callNative("takePendingShareText");

    const title = callNative("takePendingShareTitle");

    return makeShare({ title: title ? String(title) : "", text: text ? String(text) : "" });
}

function pollNativeShare() {

    const share = readNativeShare();

    if (share) presentShare(share);
}

async function runUrlAction(action) {

    await appReady();

    await Storage.startNewConversation();

    // The studio and the picture that follows are the welcome screen's own button (js/quickActions.js).
    if (action === "image") $("quick-image")?.click();
}

function handleAddress() {

    const { share, action } = parseShareQuery(window.location.search);

    if (!share && !action) return;

    // Remove the shared text from the address bar and history, so a reload or a copied link cannot share it again.
    try {

        history.replaceState(history.state, "", `${window.location.pathname}${stripShareParams(window.location.search)}${window.location.hash}`);

    } catch {

        // not allowed in this context: harmless
    }

    if (share) presentShare(share);
    else runUrlAction(action);
}

export function initShareTarget() {

    handleAddress();

    pollNativeShare();

    window.addEventListener("lotus-native-share", pollNativeShare);

    document.addEventListener("visibilitychange", () => {

        if (!document.hidden) pollNativeShare();
    });

    // Another chat opened: the card belongs to the fresh one only.
    document.addEventListener("lotus:conversation-changed", event => {

        if (current && event.detail?.id) hideShareCard();
    });

    // The message box was emptied (the message went out, or it was cleared by hand): the card is done.
    $("message-input")?.addEventListener("input", event => {

        if (current && !event.target.value.trim()) hideShareCard();
    });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initShareTarget);
else initShareTarget();

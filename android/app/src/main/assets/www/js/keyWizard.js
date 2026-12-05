/**
 * ==========================================================
 * Lotus AI - Key wizard (Groq / Gemini)
 * ==========================================================
 * No provider lets an app create an API key for the user from an
 * account login, so the wizard does the part that can be done:
 *
 *   1. opens the provider's key page          (user taps "create", "copy")
 *   2. notices the key on the clipboard       (when the user comes back)
 *   3. shows it masked, the user confirms
 *   4. tries it against the provider
 *   5. saves it — optionally in the account (js/keySync.js)
 *
 * OpenRouter is the exception: it lets the app obtain the user's own
 * key after the user approves it in the browser ("OpenRouter ile
 * bağlan", OAuth PKCE — js/openrouterAuth.js). Web: OpenRouter sends
 * the user back to the page. Android app: OpenRouter shows a code,
 * the user copies it, the app picks it up and trades it for the key.
 *
 * Offered as a toast right after sign-in while the user has no key
 * of their own (never forced, not more than every few days), from
 * Settings → Yapay Zekâ, and from the chat's "no provider" message.
 * ==========================================================
 */

import config from "./config.js";
import { showToast } from "./toast.js";
import { escapeHtml, icon } from "./utils.js";
import { hasNative, callNative, nativeBridge } from "./nativeBridge.js";
import KeySync from "./keySync.js";
import {
    FREE_MODEL,
    buildAuthUrl,
    callbackUrlFor,
    challengeFor,
    clearPending,
    exchangeCode,
    looksLikeCode,
    modelAfterConnect,
    parseCallback,
    randomToken,
    readPending,
    savePending,
    stripCallbackParams
} from "./openrouterAuth.js";
import {
    KEY_PROVIDERS,
    findKey,
    freshCandidate,
    maskKey,
    testKey,
    hasAnyKey,
    hasStoredSession,
    shouldAutoOpenWizard,
    shouldOfferWizard
} from "./keyTools.js";
import { classifyKey } from "./keyPoolPolicy.js";

const OFFERED_KEY = "lotus_keywiz_offered";

/** When an automatically opened wizard was last closed without a key (it then stays away a while). */
const AUTO_DISMISSED_KEY = "lotus_keywiz_auto_dismissed";

/** "0" = the person turned the automatic opening off (Settings → Yapay Zekâ). */
const AUTO_ENABLED_KEY = "lotus_keywiz_auto";

const CLIPBOARD_POLL_MS = 1500;

const GUIDE = {
    groq: [
        "Açılan sayfada Groq hesabınla giriş yap (Google ile de olur).",
        "“Create API Key” düğmesine bas, bir ad ver ve onayla.",
        "Çıkan anahtarı “Copy” ile kopyala.",
        "Bu uygulamaya dön — anahtarı otomatik yakalarım."
    ],
    gemini: [
        "Açılan sayfada Google hesabınla giriş yap.",
        "“Create API key” düğmesine bas (gerekirse bir proje seç).",
        "Çıkan anahtarı kopyala.",
        "Bu uygulamaya dön — anahtarı otomatik yakalarım."
    ]
};

const remember = (key, value) => { try { localStorage.setItem(key, String(value)); } catch { /* storage unavailable */ } };

const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };

// ----------------------------------------------------------
// State
// ----------------------------------------------------------

let root = null;

let wiz = null; // null while closed

function freshState(options = {}) {

    return {
        // choose | wait | found | testing | error | done
        // OpenRouter: code (paste the code) | codeFound | connecting | orError
        step: "choose",
        auto: Boolean(options.auto), // opened by itself (signed out, no key), not by a tap
        provider: null,
        key: "",
        code: "",
        authUrl: "",
        orMessage: "",
        retryable: false,
        baseline: "",
        verdict: null,
        sync: false,
        account: null, // outcome of saving in the account, for the last screen
        onDone: options.onDone ?? null,
        checking: false,
        timer: null,
        onVisible: null,
        onKeydown: null
    };
}

export const isKeyWizardOpen = () => Boolean(wiz);

export const isAutoOpenEnabled = () => recall(AUTO_ENABLED_KEY) !== "0";

export function setAutoOpenEnabled(enabled) {

    remember(AUTO_ENABLED_KEY, enabled ? "1" : "0");
}

/** Signed in now, or a saved session is waiting for the library to restore it. */
function signedInNow() {

    try {

        return KeySync.isSignedIn() || hasStoredSession(localStorage);

    } catch {

        return KeySync.isSignedIn();
    }
}

const label = provider => KEY_PROVIDERS[provider]?.label ?? (provider === "openrouter" ? "OpenRouter" : "");

// ----------------------------------------------------------
// Clipboard
// ----------------------------------------------------------

async function readClipboard() {

    if (hasNative("readClipboard")) return String(callNative("readClipboard") ?? "");

    try {

        if (navigator.clipboard?.readText) return String(await navigator.clipboard.readText());

    } catch {

        // permission refused / page not focused: the paste box still works
    }

    return "";
}

// ----------------------------------------------------------
// Rendering
// ----------------------------------------------------------

function ensureRoot() {

    if (root?.isConnected) return root;

    root = document.createElement("div");

    root.id = "key-wizard";
    root.className = "modal keywiz hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "keywiz-title");

    root.innerHTML = `
        <div class="modal-content keywiz-content">
            <div class="modal-header">
                <h2 id="keywiz-title">${icon("key")}Anahtar sihirbazı</h2>
                <button type="button" class="keywiz-close" data-action="close" aria-label="Kapat">${icon("x")}</button>
            </div>
            <div class="keywiz-body" aria-live="polite"></div>
        </div>
    `;

    root.addEventListener("click", event => {

        if (event.target === root) return close();

        const button = event.target.closest("[data-action]");

        if (button && !button.disabled) {

            handleAction(button.dataset.action, button.dataset).catch(error => console.warn("Anahtar sihirbazı hatası:", error));
        }
    });

    root.addEventListener("input", event => {

        if (event.target.matches("[data-keywiz-input]")) onManualInput(event.target.value);

        if (event.target.matches("[data-keywiz-code]")) onCodeInput(event.target.value);
    });

    root.addEventListener("change", event => {

        if (event.target.matches("[data-keywiz-sync]") && wiz) wiz.sync = event.target.checked;
    });

    document.body.appendChild(root);

    return root;
}

function syncRowHtml() {

    if (!KeySync.isSignedIn() || !KeySync.syncAvailable()) return "";

    return `
        <label class="settings-field settings-field-row keywiz-sync">
            <span>Hesabımda da sakla — başka telefonda giriş yapınca otomatik gelsin</span>
            <input type="checkbox" data-keywiz-sync ${wiz.sync ? "checked" : ""}>
        </label>
        <p class="keywiz-hint">Anahtar yalnızca senin hesabına bağlı tutulur. İstediğin zaman Ayarlar → Yapay Zekâ’dan kapatıp hesaptaki kopyayı silebilirsin.</p>
    `;
}

const VIEWS = {

    choose() {

        const signedOut = !signedInNow();

        const lead = wiz.auto && signedOut
            ? "Henüz giriş yapmadın ve kendi anahtarın yok. İkisinden biri yeter: aşağıdan ücretsiz bir anahtarı bir dakikada bağla ya da hesabınla giriş yap."
            : "Lotus’u kendi ücretsiz yapay zekâ anahtarınla çalıştıralım. Yaklaşık bir dakika sürer.";

        return `
            <p class="keywiz-lead">${lead}</p>
            <div class="keywiz-choices">
                <button type="button" class="keywiz-card keywiz-card-main" data-action="openrouter">
                    <strong>OpenRouter ile bağlan</strong>
                    <span>Tek dokunuş · anahtarı kopyalamana gerek yok · ücretsiz modeller</span>
                </button>
                <button type="button" class="keywiz-card" data-action="pick" data-provider="groq">
                    <strong>Groq</strong>
                    <span>Çok hızlı · ücretsiz · anahtarı sen kopyalarsın</span>
                </button>
                <button type="button" class="keywiz-card" data-action="pick" data-provider="gemini">
                    <strong>Gemini</strong>
                    <span>Google hesabınla · ücretsiz kota</span>
                </button>
            </div>
            <p class="keywiz-hint">OpenRouter’da onay verdiğinde anahtar senin OpenRouter hesabında oluşur; istediğin zaman oradan silebilirsin.</p>
            ${signedOut ? `<button type="button" class="keywiz-link" data-action="sign-in">Hesabım var, giriş yap</button>` : ""}
            <button type="button" class="keywiz-link" data-action="manual">Anahtarım zaten var, yapıştıracağım</button>
            <div class="keywiz-linkrow">
                <button type="button" class="keywiz-link" data-action="close">Şimdi değil</button>
                ${wiz.auto ? `<button type="button" class="keywiz-link" data-action="auto-off">Bir daha açma</button>` : ""}
            </div>
        `;
    },

    code() {

        return `
            <p class="keywiz-lead">OpenRouter sayfası açıldı.</p>
            <ol class="keywiz-steps">
                <li>OpenRouter’a giriş yap (Google ile de olur).</li>
                <li>“Authorize” düğmesine bas.</li>
                <li>Ekranda çıkan kodu kopyala.</li>
                <li>Bu uygulamaya dön — kodu otomatik yakalarım.</li>
            </ol>
            <p class="keywiz-hint keywiz-live">Kodu kopyalayıp buraya dönünce kendim yakalarım.</p>
            <div class="keywiz-actions">
                <button type="button" class="message-choice-button secondary" data-action="or-paste">Panodan al</button>
                <button type="button" class="message-choice-button secondary" data-action="or-reopen">Sayfayı tekrar aç</button>
            </div>
            <label class="settings-field">
                <span>Ya da kodu buraya yapıştır</span>
                <input type="password" data-keywiz-code autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="OpenRouter kodu">
            </label>
            <p class="keywiz-hint" data-keywiz-status role="status"></p>
            <button type="button" class="keywiz-link" data-action="back">Geri</button>
        `;
    },

    codeFound() {

        return `
            <p class="keywiz-lead">OpenRouter kodunu buldum:</p>
            <div class="keywiz-key" aria-label="Bulunan kod (gizli)">${escapeHtml(maskKey(wiz.code))}</div>
            <div class="keywiz-actions">
                <button type="button" class="message-choice-button primary" data-action="or-connect">Bağla</button>
                <button type="button" class="message-choice-button secondary" data-action="or-other">Başka kod</button>
            </div>
        `;
    },

    connecting() {

        return `
            <p class="keywiz-lead keywiz-busy"><span class="keywiz-spinner" aria-hidden="true"></span>OpenRouter’dan anahtar alınıyor…</p>
        `;
    },

    orError() {

        return `
            <p class="keywiz-lead keywiz-problem">${icon("alert")}${escapeHtml(wiz.orMessage || "OpenRouter bağlantısı kurulamadı.")}</p>
            <div class="keywiz-actions">
                ${wiz.retryable ? `<button type="button" class="message-choice-button primary" data-action="or-connect">Tekrar dene</button>` : ""}
                <button type="button" class="message-choice-button ${wiz.retryable ? "secondary" : "primary"}" data-action="openrouter">Baştan başla</button>
                <button type="button" class="message-choice-button secondary" data-action="back">Geri</button>
            </div>
        `;
    },

    wait() {

        const provider = wiz.provider;

        const steps = provider
            ? `
                <p class="keywiz-lead">${escapeHtml(label(provider))} sayfası açıldı.</p>
                <ol class="keywiz-steps">${GUIDE[provider].map(text => `<li>${escapeHtml(text)}</li>`).join("")}</ol>
                <p class="keywiz-hint keywiz-live">Kopyalayıp buraya dönünce anahtarı kendim yakalarım.</p>
                <div class="keywiz-actions">
                    <button type="button" class="message-choice-button secondary" data-action="paste">Panodan al</button>
                    <button type="button" class="message-choice-button secondary" data-action="reopen">Sayfayı tekrar aç</button>
                </div>`
            : `<p class="keywiz-lead">Anahtarını yapıştır; hangi sağlayıcıya ait olduğunu kendim anlarım.</p>`;

        return `
            ${steps}
            <label class="settings-field">
                <span>${provider ? "Ya da anahtarı buraya yapıştır" : "Anahtar"}</span>
                <input type="password" data-keywiz-input autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="gsk_…  /  AIza…">
            </label>
            <p class="keywiz-hint" data-keywiz-status role="status"></p>
            <button type="button" class="keywiz-link" data-action="back">Geri</button>
        `;
    },

    found() {

        return `
            <p class="keywiz-lead">${escapeHtml(label(wiz.provider))} anahtarı buldum:</p>
            <div class="keywiz-key" aria-label="Bulunan anahtar (gizli)">${escapeHtml(maskKey(wiz.key))}</div>
            ${syncRowHtml()}
            <div class="keywiz-actions">
                <button type="button" class="message-choice-button primary" data-action="use">Bu anahtarı kullan</button>
                <button type="button" class="message-choice-button secondary" data-action="other">Başka anahtar</button>
            </div>
        `;
    },

    testing() {

        return `
            <p class="keywiz-lead keywiz-busy"><span class="keywiz-spinner" aria-hidden="true"></span>${escapeHtml(label(wiz.provider))} anahtarı deneniyor…</p>
            <div class="keywiz-key">${escapeHtml(maskKey(wiz.key))}</div>
        `;
    },

    error() {

        const verdict = wiz.verdict ?? {};

        // A wrong key is wrong; anything else may be the network or the provider's bad moment.
        const canForce = verdict.reason !== "invalid";

        return `
            <p class="keywiz-lead keywiz-problem">${icon("alert")}${escapeHtml(verdict.message ?? "Anahtar denenemedi.")}</p>
            <div class="keywiz-key">${escapeHtml(maskKey(wiz.key))}</div>
            <div class="keywiz-actions">
                ${canForce ? `<button type="button" class="message-choice-button primary" data-action="retry">Tekrar dene</button>` : ""}
                ${canForce ? `<button type="button" class="message-choice-button secondary" data-action="force">Yine de kullan</button>` : ""}
                <button type="button" class="message-choice-button ${canForce ? "secondary" : "primary"}" data-action="other">Başka anahtar</button>
            </div>
        `;
    },

    done() {

        const notes = [];

        if (wiz.verdict?.reason === "limited") notes.push(wiz.verdict.message);

        const account = wiz.account;

        if (account === "saved") notes.push("Hesabına da kaydedildi; başka cihazda giriş yapınca otomatik gelir.");
        else if (account === "failed") notes.push("Hesaba kaydedilemedi, ama anahtar bu cihazda çalışıyor.");
        else notes.push("Anahtar bu cihazda saklanıyor.");

        if (wiz.provider === "openrouter") {

            notes.push("Ücretsiz modellerle çalışır; ücretsiz kullanımın sınırı düşüktür, yoğun saatlerde yavaşlayabilir. Anahtarı istersen openrouter.ai/keys sayfasından silebilirsin.");
        }

        return `
            <div class="keywiz-done">
                <span class="keywiz-done-icon">${icon("check-circle")}</span>
                <p class="keywiz-lead">${escapeHtml(label(wiz.provider))} anahtarın hazır.</p>
            </div>
            ${notes.map(text => `<p class="keywiz-hint">${escapeHtml(text)}</p>`).join("")}
            <button type="button" class="message-choice-button primary" data-action="done">Tamam</button>
        `;
    }
};

function render() {

    if (!wiz || !root) return;

    root.querySelector(".keywiz-body").innerHTML = VIEWS[wiz.step]();

    root.dataset.step = wiz.step;

    // Focus a button, never the paste box — on a phone that would pop the keyboard up over the instructions.
    // (Only when there are no instructions, i.e. "I already have a key", the box is the point.)
    const focusTarget = root.querySelector(".message-choice-button.primary, .keywiz-card")
        ?? (wiz.step === "wait" && !wiz.provider ? root.querySelector("[data-keywiz-input]") : null);

    focusTarget?.focus?.({ preventScroll: true });
}

function setStatus(text) {

    const node = root?.querySelector("[data-keywiz-status]");

    if (node) node.textContent = text;
}

// ----------------------------------------------------------
// Watching the clipboard while the user is on the key page
// ----------------------------------------------------------

function startWatching() {

    stopWatching();

    const check = async () => {

        if (!wiz || (wiz.step !== "wait" && wiz.step !== "code") || wiz.checking) return;

        wiz.checking = true;

        try {

            const text = await readClipboard();

            if (wiz?.step === "code") considerCode(text, { manual: false });
            else consider(text, { manual: false });

        } finally {

            if (wiz) wiz.checking = false;
        }
    };

    wiz.onVisible = () => {

        if (document.visibilityState !== "visible") return;

        check();

        // The WebView needs a moment after resuming before the clipboard is readable.
        setTimeout(check, 500);
    };

    document.addEventListener("visibilitychange", wiz.onVisible);
    window.addEventListener("focus", wiz.onVisible);

    // Only the Android bridge can read quietly; the browser would show a permission prompt each time.
    if (hasNative("readClipboard")) wiz.timer = setInterval(check, CLIPBOARD_POLL_MS);
}

function stopWatching() {

    if (!wiz) return;

    if (wiz.onVisible) {

        document.removeEventListener("visibilitychange", wiz.onVisible);
        window.removeEventListener("focus", wiz.onVisible);
    }

    clearInterval(wiz.timer);

    wiz.onVisible = null;
    wiz.timer = null;
}

/** Text from the clipboard or the paste box → "found" screen when it holds a key. */
function consider(text, { manual }) {

    if (!wiz || wiz.step !== "wait") return false;

    const candidate = manual
        ? findKey(text, wiz.provider)
        : freshCandidate(text, wiz.baseline, wiz.provider);

    if (!candidate) return false;

    wiz.provider = candidate.provider;
    wiz.key = candidate.key;
    wiz.step = "found";

    stopWatching();

    render();

    return true;
}

function onManualInput(value) {

    if (!value) return setStatus("");

    if (!consider(value, { manual: true })) setStatus("Bu bir Groq (gsk_…) ya da Gemini (AIza…) anahtarına benzemiyor.");
}

/** Text from the clipboard or the code box → "codeFound" screen when it could be OpenRouter's code. */
function considerCode(text, { manual }) {

    if (!wiz || wiz.step !== "code") return false;

    const value = String(text ?? "").trim();

    if (!looksLikeCode(value)) return false;

    // What was on the clipboard before the user went to OpenRouter is not the code.
    if (!manual && value === String(wiz.baseline ?? "").trim()) return false;

    wiz.code = value;
    wiz.step = "codeFound";

    stopWatching();

    render();

    return true;
}

function onCodeInput(value) {

    if (!value) return setStatus("");

    if (considerCode(value, { manual: true })) return;

    setStatus(classifyKey(value.trim()) === "openrouter"
        ? "Bu zaten bir anahtar. Burada OpenRouter’ın ekranda gösterdiği kod gerekiyor."
        : "Bu OpenRouter kodu gibi görünmüyor. Ekrandaki kodu olduğu gibi kopyala.");
}

// ----------------------------------------------------------
// Actions
// ----------------------------------------------------------

function openProviderPage(provider) {

    // Must stay synchronous inside the tap, or browsers block the new tab.
    window.open(KEY_PROVIDERS[provider].pageUrl, "_blank", "noopener,noreferrer");
}

async function startFlow(provider) {

    openProviderPage(provider);

    wiz.provider = provider;
    wiz.step = "wait";

    // What is on the clipboard now is old news (native only: reading is silent there).
    wiz.baseline = hasNative("readClipboard") ? await readClipboard() : "";

    if (!wiz || wiz.step !== "wait") return;

    render();

    startWatching();
}

async function useKey({ skipTest = false } = {}) {

    wiz.step = "testing";

    render();

    const verdict = skipTest ? { ok: true, reason: "skipped", message: "" } : await testKey(wiz.provider, wiz.key);

    if (!wiz) return;

    wiz.verdict = verdict;

    if (!verdict.ok) {

        wiz.step = "error";

        return render();
    }

    config.setProviderKey(wiz.provider, wiz.key);
    config.setProvider(wiz.provider);

    wiz.account = null;

    if (KeySync.isSignedIn() && KeySync.syncAvailable()) {

        const result = await KeySync.setSyncEnabled(wiz.sync);

        if (!wiz) return;

        wiz.account = wiz.sync ? (result.ok ? "saved" : "failed") : null;
    }

    wiz.step = "done";

    render();
}

// ----------------------------------------------------------
// OpenRouter: "bağlan" (OAuth PKCE, see js/openrouterAuth.js)
// ----------------------------------------------------------

function failOpenRouter(message, retryable = false) {

    if (!wiz) return;

    stopWatching();

    wiz.orMessage = message;
    wiz.retryable = retryable;
    wiz.step = "orError";

    render();
}

/** Opens OpenRouter's page. Inside the Android app a navigation is handed to the phone's browser (MainActivity). */
function openAuthPage(url) {

    if (nativeBridge()) return window.location.assign(url);

    window.open(url, "_blank", "noopener,noreferrer");
}

async function startOpenRouter() {

    if (!wiz) return;

    stopWatching();

    const callbackUrl = callbackUrlFor(window.location, { native: Boolean(nativeBridge()) });
    const mode = callbackUrl ? "redirect" : "code";

    let verifier;
    let state;
    let challenge;

    try {

        verifier = randomToken(48);
        state = randomToken(16);
        challenge = await challengeFor(verifier);

    } catch {

        return failOpenRouter("Bu tarayıcı güvenli bağlantı için gereken şifreleme özelliğini sunmuyor. Groq ya da Gemini ile devam edebilirsin.");
    }

    if (!wiz) return;

    if (!savePending({ verifier, state, mode })) {

        return failOpenRouter("Tarayıcı depolaması kapalı, bağlantı bilgisi saklanamıyor. Depolamayı açıp tekrar dene.");
    }

    wiz.authUrl = buildAuthUrl({ challenge, state, callbackUrl });
    wiz.code = "";

    if (mode === "redirect") {

        // The page is left for OpenRouter and comes back with ?code=… (handleReturn below).
        wiz.step = "connecting";

        render();

        return window.location.assign(wiz.authUrl);
    }

    wiz.step = "code";
    wiz.baseline = hasNative("readClipboard") ? await readClipboard() : "";

    if (!wiz || wiz.step !== "code") return;

    render();

    startWatching();

    openAuthPage(wiz.authUrl);
}

/** Trades the code for the key and puts it to work. */
async function connectWithCode(code, verifier) {

    if (!wiz) return;

    wiz.step = "connecting";

    render();

    const result = await exchangeCode({ code, verifier });

    if (!wiz) return;

    if (!result.ok) {

        const retryable = result.reason === "network" || result.reason === "busy";

        // A used or refused code is of no further use; only a network hiccup may try the same one again.
        if (!retryable) clearPending();

        return failOpenRouter(result.message || "OpenRouter bağlantısı kurulamadı.", retryable && Boolean(wiz.code));
    }

    clearPending();

    const existing = config.getProviderKeys("openrouter").filter(key => key !== result.key);

    config.setProviderKeys("openrouter", [result.key, ...existing]);
    config.setProviderModel("openrouter", modelAfterConnect(config.providers.openrouter?.model));
    config.setProvider("openrouter");

    wiz.provider = "openrouter";
    wiz.key = result.key;
    wiz.account = null;
    wiz.verdict = null;
    wiz.step = "done";

    render();
}

/**
 * The page was opened by OpenRouter's redirect (?code=…&state=…).
 * Runs once on start; ignores any "code" that is not ours.
 */
function handleReturn() {

    if (typeof window === "undefined" || !/[?&]code=/.test(window.location.search)) return;

    const pending = readPending();

    const callback = parseCallback(window.location.search, pending);

    if (!callback.present) return;

    // The code must not stay in the address bar (history, reload, sharing the link).
    try {

        history.replaceState(history.state, "", `${window.location.pathname}${stripCallbackParams(window.location.search)}${window.location.hash}`);

    } catch {

        // some WebViews refuse; harmless
    }

    if (!callback.ok) {

        clearPending();

        showToast("OpenRouter bağlantısı doğrulanamadı. Tekrar dene.", "error", 6000);

        return;
    }

    if (wiz) close();

    openKeyWizard();

    connectWithCode(callback.code, pending.verifier);
}

async function handleAction(action, data) {

    if (!wiz) return;

    switch (action) {

        case "close":
            return close();

        case "sign-in": {

            close();

            const { Auth } = await import("./auth.js");

            return Auth.openAuthModal("login");
        }

        case "auto-off":
            setAutoOpenEnabled(false);

            close();

            return showToast("Tamam, kendiliğinden açmayacağım. İstersen Ayarlar → Yapay Zekâ’dan tekrar açarsın.", "info", 6000);

        case "pick":
            return startFlow(data.provider);

        case "openrouter":
            return startOpenRouter();

        case "or-reopen":
            return wiz.authUrl && openAuthPage(wiz.authUrl);

        case "or-paste": {

            setStatus(hasNative("readClipboard") ? "" : "Panoya bakıyorum — tarayıcı izin sorarsa “İzin ver”e dokun.");

            const text = await readClipboard();

            if (!considerCode(text, { manual: true })) setStatus("Panoda bir kod bulamadım. Kodu kopyaladığından emin ol ya da aşağıdaki kutuya yapıştır.");

            return;
        }

        case "or-connect": {

            const pending = readPending();

            if (!pending) return failOpenRouter("Bağlantının süresi dolmuş. Baştan başlayalım.");

            if (!wiz.code) return failOpenRouter("Kod bulunamadı. Baştan başlayalım.");

            return connectWithCode(wiz.code, pending.verifier);
        }

        case "or-other": {

            const baseline = await readClipboard();

            if (!wiz) return;

            wiz.baseline = baseline;
            wiz.code = "";
            wiz.step = "code";

            render();

            return startWatching();
        }

        case "manual":
            wiz.provider = null;
            wiz.step = "wait";
            wiz.baseline = "";
            render();
            return;

        case "back":
            stopWatching();
            wiz.step = "choose";
            wiz.provider = null;
            return render();

        case "reopen":
            return wiz.provider && openProviderPage(wiz.provider);

        case "paste": {

            // A browser may ask permission first and waits for the answer: say what is going on.
            setStatus(hasNative("readClipboard") ? "" : "Panoya bakıyorum — tarayıcı izin sorarsa “İzin ver”e dokun.");

            const text = await readClipboard();

            if (!consider(text, { manual: true })) setStatus("Panoda bir anahtar bulamadım. Anahtarı kopyaladığından emin ol ya da aşağıdaki kutuya yapıştır.");

            return;
        }

        case "use":
            return useKey();

        case "retry":
            return useKey();

        case "force":
            return useKey({ skipTest: true });

        case "other": {

            // The key that was just rejected must not be picked up again from the clipboard.
            const baseline = await readClipboard();

            if (!wiz) return;

            wiz.baseline = baseline;
            wiz.key = "";
            wiz.step = "wait";

            render();

            return startWatching();
        }

        case "done": {

            const { onDone, provider } = wiz;

            close();

            try { onDone?.({ provider }); } catch (error) { console.warn("Sihirbaz geri çağrısı hata verdi:", error); }
        }
    }
}

// ----------------------------------------------------------
// Open / close
// ----------------------------------------------------------

/**
 * @param {{ provider?: "groq"|"gemini", onDone?: Function }} [options]
 *   `provider` skips the first screen and opens that provider's key page
 *   straight away (call it from a tap, or the browser blocks the page).
 */
export function openKeyWizard(options = {}) {

    if (wiz) return;

    ensureRoot();

    wiz = freshState(options);

    // Uploading a secret is the user's call: the box starts empty unless they turned sync on before.
    wiz.sync = KeySync.syncPreference() === "on";

    wiz.onKeydown = event => { if (event.key === "Escape") close(); };

    document.addEventListener("keydown", wiz.onKeydown);

    root.classList.remove("hidden");

    // The user is acting on the wizard now, so the sign-in offer has done its job.
    remember(OFFERED_KEY, Date.now());

    if (options.provider && KEY_PROVIDERS[options.provider]) {

        startFlow(options.provider);

    } else {

        render();
    }
}

export function close() {

    if (!wiz) return;

    // Closed without a key: don't come back by itself for a while.
    if (wiz.auto && wiz.step !== "done") remember(AUTO_DISMISSED_KEY, Date.now());

    stopWatching();

    document.removeEventListener("keydown", wiz.onKeydown);

    wiz = null;

    root?.classList.add("hidden");
}

// ----------------------------------------------------------
// Offer after sign-in
// ----------------------------------------------------------

function offerAfterSignIn() {

    const decision = shouldOfferWizard({
        signedIn: true,
        hasKey: hasAnyKey(config.providers),
        lastOfferAt: Number(recall(OFFERED_KEY))
    });

    if (!decision || wiz) return;

    remember(OFFERED_KEY, Date.now());

    showToast(
        "Hesabın hazır. OpenRouter ile tek dokunuşta (ya da kendi Groq/Gemini anahtarınla) ücretsiz yapay zekâyı bir dakikada bağlayabilirsin.",
        "info",
        15000,
        { actionLabel: "Anahtar al", onAction: () => openKeyWizard() }
    );
}

// ----------------------------------------------------------
// Opening by itself: signed out and no key (shouldAutoOpenWizard)
// ----------------------------------------------------------

const AUTO_SETTLE_MS = 700;
const AUTO_GIVE_UP_MS = 12000;

function autoOpenDecision() {

    return shouldAutoOpenWizard({
        signedIn: signedInNow(),
        hasKey: hasAnyKey(config.providers),
        routeMode: config.routeMode,
        enabled: isAutoOpenEnabled(),
        lastDismissAt: Number(recall(AUTO_DISMISSED_KEY)),
        // Never on top of anything else: the splash, another window, this wizard, a connection under way.
        busy: Boolean(wiz)
            || Boolean(document.getElementById("splash-screen"))
            || Boolean(document.querySelector(".modal:not(.hidden)"))
            || Boolean(readPending())
    });
}

/** Waits for the splash screen to be gone and the page to settle, then decides once. */
function scheduleAutoOpen() {

    const startedAt = Date.now();

    const attempt = () => {

        const decision = autoOpenDecision();

        // "busy" may pass (the splash leaves in a moment); everything else is final for this start.
        if (decision.reason === "busy" && Date.now() - startedAt < AUTO_GIVE_UP_MS) return window.setTimeout(attempt, 500);

        if (decision.open) openKeyWizard({ auto: true });
    };

    window.setTimeout(attempt, AUTO_SETTLE_MS);
}

export function initKeyWizard() {

    if (initKeyWizard.done) return;

    initKeyWizard.done = true;

    // Back from OpenRouter's page (web): finish the connection.
    handleReturn();

    // Signed out with no key: open the wizard by itself (after the splash, never over another window).
    scheduleAutoOpen();

    // "Back" from OpenRouter restores the page as it was left (spinner and all).
    window.addEventListener("pageshow", event => {

        if (event.persisted && wiz?.step === "connecting") {

            wiz.step = "choose";

            render();
        }
    });

    KeySync.watchSignIn(({ adopted = [] }) => {

        if (adopted.length) {

            showToast(`Hesabındaki ${adopted.map(label).join(" ve ")} anahtarı bu cihaza eklendi.`, "success", 5000);

            return;
        }

        offerAfterSignIn();
    });
}

if (typeof document !== "undefined") {

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initKeyWizard, { once: true });
    else initKeyWizard();
}

export default { open: openKeyWizard, close, isOpen: isKeyWizardOpen };

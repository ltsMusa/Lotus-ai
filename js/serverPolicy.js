/**
 * ==========================================================
 * Lotus AI - "Kendi sunucum" (policy, no network)
 * ==========================================================
 * Everything about the person's OWN AI server that can be decided without
 * a network call — kept apart from js/providers/server.js so it is easy to
 * test:
 *
 *   • which addresses are accepted (https for anything on the internet;
 *     plain http only for this device or the home network)
 *   • the "bağlantı kodu": ONE string that holds the address and the key,
 *     so a long random tunnel address is never typed on a phone
 *   • the request headers
 *   • plain-Turkish reasons for the failures people actually meet
 *     (a Colab session that ended, a tunnel address that changed, a wrong key)
 *
 * The server itself is colab/lotus_server.py (run by colab/lotus_sunucu.ipynb).
 * ==========================================================
 */

export const CODE_PREFIX = "lotus1.";

/** A pasted connection code, found even inside other text. */
const CODE_PATTERN = /lotus1\.[A-Za-z0-9_-]{8,4000}/;

const MAX_KEY_LENGTH = 200;
const MIN_KEY_LENGTH = 8;
const MAX_MODEL_LENGTH = 100;

/** Plain http is only accepted for this device and the home network. */
const PRIVATE_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[^.]+\.local)$/i;

const isPrivateHost = host => PRIVATE_HOST.test(String(host ?? ""));

/**
 * @returns {{ ok: boolean, url: string, error: string }}
 *   url: the address without a trailing slash and without /v1 (the app adds the paths)
 */
export function normalizeServerUrl(input) {

    let text = String(input ?? "").trim();

    if (!text) return { ok: false, url: "", error: "Sunucu adresi boş." };

    if (CODE_PATTERN.test(text)) return { ok: false, url: "", error: "Bu bir bağlantı kodu; adres alanına değil “Kodu uygula” alanına yapıştır." };

    if (/\s/.test(text)) return { ok: false, url: "", error: "Adreste boşluk olamaz." };

    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {

        const host = text.split(/[/:?#]/)[0];

        text = `${isPrivateHost(host) ? "http" : "https"}://${text}`;
    }

    let parsed;

    try {

        parsed = new URL(text);

    } catch {

        return { ok: false, url: "", error: "Bu bir web adresine benzemiyor." };
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, url: "", error: "Adres https:// ile başlamalı." };

    if (parsed.username || parsed.password) return { ok: false, url: "", error: "Adrese kullanıcı adı ya da parola yazma; anahtar ayrı alana girilir." };

    if (parsed.protocol === "http:" && !isPrivateHost(parsed.hostname)) {

        return { ok: false, url: "", error: "İnternetteki bir sunucu için güvenli (https) adres gerekir. Tünel adresin https ile başlar." };
    }

    // /v1 and what follows it are paths the app adds itself.
    const path = parsed.pathname.replace(/\/+$/, "").replace(/\/v1(\/.*)?$/i, "");

    return { ok: true, url: `${parsed.origin}${path}`, error: "" };
}

/** A key as the server's own notebook makes it: printable characters, no spaces. */
export function isPlausibleKey(key) {

    const text = String(key ?? "");

    return text.length >= MIN_KEY_LENGTH && text.length <= MAX_KEY_LENGTH && /^[\x21-\x7e]+$/.test(text);
}

// ----------------------------------------------------------
// The connection code
// ----------------------------------------------------------

function toBase64Url(text) {

    const bytes = new TextEncoder().encode(text);

    let binary = "";

    for (const byte of bytes) binary += String.fromCharCode(byte);

    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {

    const base = text.replace(/-/g, "+").replace(/_/g, "/");

    const binary = atob(base + "=".repeat((4 - (base.length % 4)) % 4));

    return new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
}

/** The string the Colab notebook prints (colab/lotus_server.py makes the same one). */
export function encodeConnectionCode({ url, key, model = "", images = false } = {}) {

    return CODE_PREFIX + toBase64Url(JSON.stringify({ v: 1, u: url, k: key, m: model, i: images ? 1 : 0 }));
}

/**
 * @param {string} text  a code, or any text that contains one
 * @returns {{ url: string, key: string, model: string, images: boolean } | null}  null when no valid code is in it
 */
export function parseConnectionCode(text) {

    const found = CODE_PATTERN.exec(String(text ?? ""));

    if (!found) return null;

    let data;

    try {

        data = JSON.parse(fromBase64Url(found[0].slice(CODE_PREFIX.length)));

    } catch {

        return null;
    }

    if (!data || typeof data !== "object" || data.v !== 1) return null;

    const address = normalizeServerUrl(data.u);

    if (!address.ok || !isPlausibleKey(data.k)) return null;

    return {
        url: address.url,
        key: data.k,
        model: String(data.m ?? "").trim().slice(0, MAX_MODEL_LENGTH),
        images: data.i === 1 || data.i === true
    };
}

// ----------------------------------------------------------
// Requests
// ----------------------------------------------------------

/**
 * `ngrok-skip-browser-warning` is read by ngrok's free plan (it otherwise answers a browser with a
 * warning page instead of the API); every other tunnel ignores it.
 */
export function serverHeaders(key, { json = true } = {}) {

    return {
        ...(json ? { "Content-Type": "application/json" } : {}),
        "Authorization": `Bearer ${String(key ?? "")}`,
        "ngrok-skip-browser-warning": "1"
    };
}

/** True when the saved settings are enough to try the server. */
export function isServerConfigured(entry) {

    return Boolean(entry) && normalizeServerUrl(entry.baseUrl).ok && isPlausibleKey(entry.apiKey);
}

/** The size the server is asked for: about 0.3 megapixels (what a free T4 makes in a second or two), multiples of 8. */
export function serverImageSize(aspect) {

    const sizes = {
        square: [512, 512],
        wide: [704, 400],
        tall: [400, 704],
        photo: [576, 432],
        portrait: [432, 576]
    };

    const [width, height] = sizes[aspect] ?? sizes.square;

    return { width, height };
}

// ----------------------------------------------------------
// Words for people
// ----------------------------------------------------------

const COLAB_HINT = "Colab oturumu kapanmış ya da tünel adresi değişmiş olabilir: not defterini yeniden çalıştırıp yeni bağlantı kodunu yapıştır.";

/**
 * @param {{ code?: string, status?: number }} failure  a ProviderError code and/or an HTTP status
 * @returns {string} one or two plain sentences
 */
export function describeServerFailure({ code = "", status = 0 } = {}) {

    if (code === "NO_KEY") return "Kendi sunucun henüz ayarlı değil (adres ve anahtar gerekli).";

    if (code === "AUTH" || status === 401 || status === 403) return "Sunucu anahtarı kabul etmedi. Not defterinin yazdığı güncel bağlantı kodunu yapıştır.";

    if (code === "NOT_FOUND" || status === 404) return `Adrese ulaşıldı ama Lotus sunucusu yanıt vermiyor. ${COLAB_HINT}`;

    if (code === "RATE_LIMIT" || status === 429) return "Sunucu şu an çok meşgul (aynı anda en çok birkaç istek alır). Biraz sonra yeniden dene.";

    if (code === "TIMEOUT") return "Sunucu zamanında yanıt vermedi (model ilk kez yükleniyor olabilir, bir dakika sonra yeniden dene).";

    if (code === "NETWORK" || status === 0 || (status >= 500 && status !== 507)) return `Sunucuya ulaşılamadı. ${COLAB_HINT}`;

    if (status === 507) return "Sunucunun GPU belleği doldu. Not defterinde daha küçük bir model seç ya da görsel üretimini kapat.";

    return "Sunucu beklenmedik bir yanıt verdi.";
}

/**
 * Turns the server's /v1/status answer into short lines for the settings page.
 * Defensive: a hand-made or older server may leave anything out.
 */
export function summarizeStatus(status) {

    const data = status && typeof status === "object" ? status : {};

    const gpu = data.gpu && typeof data.gpu === "object" ? data.gpu : {};

    const lines = [];

    if (typeof gpu.name === "string" && gpu.name) {

        const total = Number(gpu.vram_total_mb);

        const used = Number(gpu.vram_used_mb);

        lines.push(Number.isFinite(total) && total > 0
            ? `${gpu.name} · ${(total / 1024).toFixed(1)} GB bellek${Number.isFinite(used) && used >= 0 ? ` (${(used / 1024).toFixed(1)} GB dolu)` : ""}`
            : gpu.name);
    }

    if (typeof data.model === "string" && data.model) lines.push(`Model: ${data.model}`);

    lines.push(data.images && data.images.enabled ? "Görsel üretimi açık" : "Görsel üretimi kapalı");

    return lines;
}

/** The model to select after a connection test: the saved one if the server has it, else the server's own default. */
export function chooseModel(saved, available, serverDefault = "") {

    const names = (Array.isArray(available) ? available : []).map(item => (typeof item === "string" ? item : item?.id)).filter(Boolean);

    const wanted = String(saved ?? "").trim();

    if (wanted && names.includes(wanted)) return wanted;

    if (serverDefault && (names.length === 0 || names.includes(serverDefault))) return serverDefault;

    return names[0] ?? wanted;
}

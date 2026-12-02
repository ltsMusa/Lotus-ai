/**
 * ==========================================================
 * Lotus AI - "Paylaş → Lotus": kurallar (saf)
 * ==========================================================
 * Başka bir uygulamadan (tarayıcı, notlar, mesajlar…) bir metin ya da bağlantı
 * paylaşılınca Lotus açılır ve paylaşılan içerik yazı kutusunun üstünde kısa yollarla
 * (Özetle, Çevir, Açıkla…) görünür. İçerik DIŞARIDAN gelir, bu yüzden:
 *
 *  - temizlenir (kontrol/yön karakterleri atılır) ve boyutu sınırlanır,
 *  - sadece düz metin olarak gösterilir (textContent), asla HTML olarak değil,
 *  - kendiliğinden GÖNDERİLMEZ: kullanıcı bir kısa yola ya da gönder düğmesine dokunur.
 *
 * İki kapı vardır:
 *  - PWA / tarayıcı: manifest.json "share_target" → index.html?share_title=…&share_text=…&share_url=…
 *  - Android uygulaması: paylaşım menüsünden gelen ACTION_SEND (MainActivity.java)
 *
 * Bu dosyada DOM ve ağ yok: `node --test` ile denenir (tests/share.test.mjs).
 * ==========================================================
 */

export const SHARE_LIMITS = {
    text: 20_000,
    title: 300,
    url: 2_000,
    preview: 220
};

/** Query names declared in manifest.json → share_target.params. */
export const SHARE_PARAMS = {
    title: "share_title",
    text: "share_text",
    url: "share_url"
};

/** Query "action" values the app understands (manifest shortcuts). */
export const URL_ACTIONS = ["new", "image"];

// Control characters (except tab / new line) and the invisible "bidi" marks that can make text lie about its order.
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g;

/** Plain text from outside: no control / direction characters, "\n" line ends, trimmed, not longer than `max`. */
export function cleanShared(value, max) {

    return String(value ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(UNSAFE, "")
        .trim()
        .slice(0, max);
}

/** The first http(s) address in a text ("" when there is none). */
export function firstUrl(text) {

    const found = String(text ?? "").match(/https?:\/\/[^\s<>"'`]+/i)?.[0] ?? "";

    // a sentence's last punctuation is not part of the address
    return found.replace(/[).,;:!?\]}»”’]+$/u, "");
}

/** The address when it is a plain http(s) one, otherwise "". */
export function safeShareUrl(value) {

    // A cut-off address would open the wrong page: too long means not an address at all.
    if (String(value ?? "").trim().length > SHARE_LIMITS.url) return "";

    const text = cleanShared(value, SHARE_LIMITS.url).replace(/\s+/g, "");

    if (!/^https?:\/\//i.test(text)) return "";

    try {

        const url = new URL(text);

        if (url.protocol !== "http:" && url.protocol !== "https:") return "";

        if (url.username || url.password) return "";

        return url.href;

    } catch {

        return "";
    }
}

/**
 * Turns what another app shared into one tidy object, or null when nothing usable arrived.
 *  kind "link": only a page address (plus maybe its title);  kind "text": there is text to work on.
 * @returns {{ kind: "link" | "text", title: string, text: string, url: string } | null}
 */
export function makeShare({ title = "", text = "", url = "" } = {}) {

    const cleanTitle = cleanShared(title, SHARE_LIMITS.title).replace(/\s+/g, " ");

    let body = cleanShared(text, SHARE_LIMITS.text);

    let link = safeShareUrl(url) || safeShareUrl(firstUrl(body));

    if (!body && !link) return null;

    // "Page title\nhttps://…" or just "https://…" — an address with nothing to work on besides it
    if (link) {

        const rest = body.split(firstUrl(body) || link).join(" ").replace(/\s+/g, " ").trim();

        if (!rest || rest === cleanTitle) return { kind: "link", title: cleanTitle, text: "", url: link };
    }

    return { kind: "text", title: cleanTitle, text: body, url: link };
}

/** Reads a page address' query: the shared content (if any) and a shortcut action (if any). */
export function parseShareQuery(search) {

    let params;

    try {

        params = new URLSearchParams(String(search ?? ""));

    } catch {

        return { share: null, action: "" };
    }

    const share = makeShare({
        title: params.get(SHARE_PARAMS.title) ?? "",
        text: params.get(SHARE_PARAMS.text) ?? "",
        url: params.get(SHARE_PARAMS.url) ?? ""
    });

    const action = params.get("action") ?? "";

    return { share, action: URL_ACTIONS.includes(action) ? action : "" };
}

/** The address bar without the shared content (so a reload does not share it again). */
export function stripShareParams(search) {

    let params;

    try {

        params = new URLSearchParams(String(search ?? ""));

    } catch {

        return "";
    }

    for (const name of [...Object.values(SHARE_PARAMS), "action"]) params.delete(name);

    const rest = params.toString();

    return rest ? `?${rest}` : "";
}

/** "> " in front of every line: a quote the model reads as "this is the text", never as an instruction. */
export function quoteText(text) {

    return String(text ?? "").split("\n").map(line => `> ${line}`.trimEnd()).join("\n");
}

/** What the message box starts with after a share: the quote (or the address) and room to write. */
export function shareDraft(share) {

    if (!share) return "";

    if (share.kind === "link") return `${share.url}\n\n`;

    return `${quoteText(share.text)}\n\n`;
}

/** A short line for the card: the text (or title / address), on one line, not longer than SHARE_LIMITS.preview. */
export function sharePreview(share) {

    if (!share) return "";

    const base = share.kind === "link" ? (share.title || share.url) : share.text;

    const line = String(base).replace(/\s+/g, " ").trim();

    return line.length > SHARE_LIMITS.preview ? `${line.slice(0, SHARE_LIMITS.preview - 1).trimEnd()}…` : line;
}

/**
 * The card's quick actions. `tool` ones run the existing "Araçlar" form (js/tools.js) with the shared
 * content filled in; `prompt` ones send a ready-made question about the quoted text.
 */
export const SHARE_ACTIONS = [
    { id: "summarize", label: "Özetle", tool: "summarize", kinds: ["text", "link"] },
    { id: "translate", label: "Çevir", tool: "translate", kinds: ["text", "link"] },
    { id: "explain", label: "Açıkla", prompt: "Bunu sade ve anlaşılır bir dille açıkla:", kinds: ["text"] },
    { id: "improve", label: "Düzelt", prompt: "Bu metni anlamını bozmadan düzelt ve daha akıcı yap. Sadece düzeltilmiş metni ver:", kinds: ["text"] },
    { id: "reply", label: "Cevap yaz", prompt: "Bu mesaja uygun, kibar ve kısa bir cevap yaz:", kinds: ["text"] }
];

/** The actions that make sense for what was shared. */
export function actionsFor(share) {

    return share ? SHARE_ACTIONS.filter(action => action.kinds.includes(share.kind)) : [];
}

/** What a quick action does: `{ tool, values }` (open that tool, filled in) or `{ prompt }` (send it). */
export function runAction(share, actionId) {

    const action = actionsFor(share).find(item => item.id === actionId);

    if (!action) return null;

    if (action.tool) return { tool: action.tool, values: { source: share.kind === "link" ? share.url : share.text } };

    return { prompt: `${action.prompt}\n\n${quoteText(share.text)}` };
}

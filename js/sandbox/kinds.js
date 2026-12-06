/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: dosya türleri (küçük, hemen yüklenir)
 * ==========================================================
 * The chat's code blocks need to know "can the workshop run this?" before the workshop
 * itself is loaded, so these two small pieces live apart from js/sandbox/sandboxPolicy.js.
 * ==========================================================
 */

import { extensionOf, languageInfo, guessFileName } from "../fileDelivery.js";

const KIND_BY_EXTENSION = { html: "html", htm: "html", css: "css", js: "js", mjs: "js", svg: "svg", json: "json", md: "md", markdown: "md", txt: "txt" };

/** "html" | "css" | "js" | "svg" | "json" | "md" | "txt" | "other" */
export const kindOf = name => KIND_BY_EXTENSION[extensionOf(name)] ?? "other";

/** Code-fence languages the workshop can run (a block in another language is not offered "Çalıştır"). */
export function isRunnableLang(lang) {

    const key = languageInfo(lang)?.key;

    return key === "html" || key === "css" || key === "js" || key === "svg";
}

/** A file the workshop can run, by its name. */
export const isRunnableName = name => ["html", "css", "js", "svg"].includes(kindOf(name));

/**
 * A name for a piece that came without one. The names a model writes into its own page are almost
 * always style.css and script.js, so the pieces get those and the page finds them.
 */
export function friendlyName(lang, code = "") {

    const key = languageInfo(lang)?.key;

    if (key === "css") return "style.css";

    if (key === "js") return "script.js";

    return guessFileName(lang, code);
}

/**
 * ==========================================================
 * Lotus AI - Cevabı dışa aktar: kurallar (saf)
 * ==========================================================
 * "Bu cevabı PDF / Word / Markdown olarak indir" menüsünün bilgileri.
 * No DOM — tested with plain `node --test` (tests/docs.test.mjs).
 * js/messageExport.js draws the menu and saves the file.
 * ==========================================================
 */

import { slug } from "../fileDelivery.js";
import { parseMarkdown, titleOf } from "./markdownModel.js";

export const EXPORT_FORMATS = [
    { key: "pdf", ext: "pdf", label: "PDF olarak indir", hint: "Her yerde aynı görünür" },
    { key: "docx", ext: "docx", label: "Word olarak indir", hint: "Düzenlenebilir belge" },
    { key: "md", ext: "md", label: "Markdown olarak indir", hint: "Düz metin, biçimli" }
];

/** A short answer ("Merhaba!") does not need an export menu. */
export const MIN_EXPORT_CHARS = 60;

export const canExport = text => String(text ?? "").trim().length >= MIN_EXPORT_CHARS;

/** "Tatil Planı: 3 Gün!" → "tatil-plani-3-gun". The first heading (or first line) names the file. */
export function exportBaseName(text) {

    const title = titleOf(parseMarkdown(String(text ?? "").slice(0, 4000)), "");

    return slug(title, 40) || "lotus-yanit";
}

export function exportFileName(text, format) {

    const info = EXPORT_FORMATS.find(item => item.key === format) ?? EXPORT_FORMATS[0];

    return `${exportBaseName(text)}.${info.ext}`;
}

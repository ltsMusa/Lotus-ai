/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: yapay zekâ yardımcısı (saf mantık)
 * ==========================================================
 * The workshop can ask the model three kinds of thing:
 *
 *   öneri    "what could I add?" → a short list of ideas (title + one sentence), each with "Uygula"
 *   değiştir "fix the errors", "make it prettier", "add a score board"… → an explanation and the
 *            files that change, each COMPLETE, in code blocks named after the file
 *   açıkla   an explanation, no code
 *
 * Nothing the model writes is applied by itself: the answer is turned into a list of changes
 * (what changes in which file, how many lines) the user looks at and applies — or not. The
 * workshop keeps the old files, so "Geri al" brings them back.
 *
 * No DOM, no network: tests/sandbox.test.mjs covers it.
 * ==========================================================
 */

import { parseFenceInfo, fileNameFromCode, sanitizeFileName, extensionOf, languageInfo } from "../fileDelivery.js";
import { extractJson } from "../research/researchPolicy.js";
import { kindOf } from "./sandboxPolicy.js";

export const ACTIONS = {
    suggest: { label: "Öneri al", hint: "Neler eklenebilir?" },
    fix: { label: "Hataları düzelt", hint: "Konsoldaki hataları giderir" },
    improve: { label: "Daha güzel yap", hint: "Görünüm ve kullanım" },
    mobile: { label: "Telefona uydur", hint: "Küçük ekranda düzgün çalışsın" },
    explain: { label: "Açıkla", hint: "Kod ne yapıyor?" }
};

const FILE_BUDGET = 22_000;

/** The files as text for the model; when they are too big the one in focus is whole and the others are shortened. */
export function filesForPrompt(files, focus = "", budget = FILE_BUDGET) {

    const total = files.reduce((sum, file) => sum + file.code.length, 0);

    let room = budget;

    const ordered = [...files].sort((a, b) => (a.name === focus ? -1 : 0) - (b.name === focus ? -1 : 0));

    return ordered.map(file => {

        const fits = total <= budget || file.name === focus;

        const text = fits ? file.code : file.code.slice(0, Math.max(400, Math.floor(room / Math.max(1, files.length - 1))));

        room -= text.length;

        const cut = text.length < file.code.length ? "\n/* … kısaltıldı … */" : "";

        return `### ${file.name}\n\`\`\`${languageInfo(extensionOf(file.name))?.key ?? ""} file=${file.name}\n${text}${cut}\n\`\`\``;

    }).join("\n\n");
}

const SYSTEM = "Sen Lotus Kod Atölyesi'nin yardımcısısın. Kullanıcının küçük bir web projesi (HTML, CSS, JavaScript, SVG) var; " +
    "tarayıcıda yalıtılmış bir sayfada çalışıyor. Sayfa dış sunucu kullanmadan, tek başına çalışmalı: harici kütüphane, CDN, " +
    "API anahtarı, localStorage ve sunucu isteği kullanma (yalıtılmış sayfada çalışmazlar). Türkçe yaz.";

/**
 * @param {"suggest"|"fix"|"improve"|"mobile"|"explain"|"custom"} action
 * @returns {{ system: string, user: string }}
 */
export function assistPrompt({ action, files, focus = "", report = "", request = "" }) {

    const project = filesForPrompt(files, focus);

    const log = report ? `\n\nKONSOLDAKİ HATA VE UYARILAR:\n${report}` : "\n\nKonsolda hata ya da uyarı yok.";

    const rules =
        "Değişen dosyaların HER BİRİNİ, ```html file=index.html gibi dosya adı yazılı kod bloğunda TAM içeriğiyle ver (parça değil, bütün dosya). " +
        "Değişmeyen dosyayı yazma. Önce 1-3 cümleyle ne yaptığını söyle, kodu sonra ver. Yeni dosya gerekiyorsa adını yaz.";

    let task;

    switch (action) {

        case "suggest":

            return {
                system: SYSTEM + ' Yalnızca JSON döndür: {"suggestions":[{"title":"…","detail":"…"}]}',
                user: `Bu projeye eklenebilecek 5 somut, birbirinden farklı özellik ya da iyileştirme öner. Her biri için kısa bir başlık (en çok 6 kelime) ve ` +
                    `ne işe yarayacağını anlatan tek cümle yaz. Kod yazma.\n\nPROJE:\n${project}${log}`
            };

        case "fix":

            task = `Konsoldaki hataları bul ve düzelt. Hata yoksa kodu gözden geçirip gerçek bir hata ya da bozuk davranış varsa düzelt; yoksa bunu söyle ve dosya verme.`;

            break;

        case "improve":

            task = "Görünümü ve kullanımı belirgin biçimde daha güzel yap (boşluklar, renkler, okunabilirlik, küçük animasyonlar). İşlevi bozma.";

            break;

        case "mobile":

            task = "Projeyi telefon ekranına uydur: viewport, esnek yerleşim, dokunmaya uygun büyüklükte düğmeler. İşlevi bozma.";

            break;

        case "explain":

            return { system: SYSTEM, user: `Bu kodun ne yaptığını, başlayan birine anlatır gibi kısaca açıkla (en çok 8 madde). Kod bloğu verme.\n\nPROJE:\n${project}${log}` };

        default:

            task = String(request || "").trim() || "Kodu iyileştir.";
    }

    return {
        system: SYSTEM,
        user: `${task}\n${request && action !== "custom" ? `Kullanıcının notu: ${request}\n` : ""}\n${rules}\n\nPROJE:\n${project}${log}`
    };
}

/** [{ title, detail }] from a suggestions answer; a bulleted list is understood too. */
export function parseSuggestions(text, max = 6) {

    const data = extractJson(text);

    const list = Array.isArray(data) ? data : data?.suggestions ?? data?.oneriler ?? [];

    const clean = value => String(value ?? "").replace(/\s+/g, " ").trim();

    const items = list
        .map(item => typeof item === "string" ? { title: clean(item).slice(0, 60), detail: clean(item) } : { title: clean(item?.title ?? item?.baslik), detail: clean(item?.detail ?? item?.aciklama ?? item?.description) })
        .filter(item => item.title.length >= 3);

    if (items.length) return items.slice(0, max).map(item => ({ title: item.title.slice(0, 80), detail: item.detail.slice(0, 240) }));

    // "- **Başlık**: açıklama" lines
    const lines = String(text ?? "").split("\n").map(line => line.match(/^\s*(?:[-*•]|\d+[.)])\s+(?:\*\*)?([^:*]{3,70}?)(?:\*\*)?\s*[:–—-]\s*(.+)$/)).filter(Boolean);

    return lines.slice(0, max).map(match => ({ title: clean(match[1]), detail: clean(match[2]).slice(0, 240) }));
}

/** Added and removed lines between two versions (a simple line comparison, enough for "+12 −3"). */
export function diffStats(before, after) {

    const a = String(before ?? "").split("\n");
    const b = String(after ?? "").split("\n");

    if (a.length * b.length > 4_000_000) return { added: Math.max(0, b.length - a.length), removed: Math.max(0, a.length - b.length) };

    // longest common subsequence of lines
    const rows = a.length + 1;
    const cols = b.length + 1;

    const table = new Uint16Array(rows * cols);

    for (let i = a.length - 1; i >= 0; i -= 1) {

        for (let j = b.length - 1; j >= 0; j -= 1) {

            table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
        }
    }

    const common = table[0];

    return { added: b.length - common, removed: a.length - common };
}

/**
 * What the model's answer changes.
 * @param {string} text
 * @param {{ name: string, code: string }[]} files the current project
 * @returns {{ message: string, changes: { name: string, code: string, status: "new"|"changed", added: number, removed: number }[] }}
 */
export function parseAssistReply(text, files) {

    const parts = String(text ?? "").split(/```/g);

    const blocks = [];

    let message = "";

    parts.forEach((part, index) => {

        if (index % 2 === 0) { message += part; return; }

        // the first line is the info string: "html file=index.html"
        const newline = part.indexOf("\n");

        const info = newline === -1 ? part : part.slice(0, newline);

        const body = newline === -1 ? "" : part.slice(newline + 1);

        const fromInfo = parseFenceInfo(info);

        const fromCode = fileNameFromCode(body);

        blocks.push({ lang: fromInfo.lang, name: fromInfo.name || fromCode.name, code: (fromInfo.name ? body : fromCode.code).replace(/\n$/, "") });
    });

    const byName = new Map(files.map(file => [file.name.toLowerCase(), file]));

    const changes = [];

    const seen = new Set();

    for (const block of blocks) {

        if (!block.code.trim()) continue;

        let name = sanitizeFileName(block.name);

        // no usable name: the only project file of that kind
        if (!name) {

            const kind = kindOf(`x.${languageInfo(block.lang)?.ext ?? block.lang}`);

            const same = kind === "other" ? [] : files.filter(file => kindOf(file.name) === kind);

            if (same.length === 1) name = same[0].name;
        }

        if (!name || seen.has(name.toLowerCase())) continue;

        seen.add(name.toLowerCase());

        const old = byName.get(name.toLowerCase());

        if (old && old.code.trim() === block.code.trim()) continue;

        // A file ends with one newline when it did before (or when it is new); the diff then counts only real lines.
        const code = !old || old.code.endsWith("\n") ? `${block.code.replace(/\s+$/, "")}\n` : block.code;

        const stats = diffStats(old?.code ?? "", code);

        changes.push({ name: old?.name ?? name, code, status: old ? "changed" : "new", ...stats });
    }

    return { message: message.replace(/\n{3,}/g, "\n\n").trim(), changes };
}

/** The project with the changes put in (new files appended); the originals are not touched. */
export function applyChanges(files, changes) {

    const next = files.map(file => ({ ...file }));

    for (const change of changes) {

        const at = next.findIndex(file => file.name.toLowerCase() === change.name.toLowerCase());

        if (at === -1) next.push({ name: change.name, code: change.code });
        else next[at] = { name: next[at].name, code: change.code };
    }

    return next;
}

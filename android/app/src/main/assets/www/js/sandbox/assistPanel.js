/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: yapay zekâ paneli
 * ==========================================================
 * "Öneri al", "Hataları düzelt", "Daha güzel yap", "Telefona uydur", "Açıkla" and a free
 * request. The project and the console's errors go to the model; what comes back is
 *
 *   • suggestions  — cards, each with "Bunu ekle" (asks for exactly that)
 *   • changes      — a card per answer listing the files with +/− lines, "Uygula" / "Yok say"
 *   • a plain note — an explanation
 *
 * NOTHING is changed without "Uygula", and every applied answer can be taken back with the
 * workshop's "Geri al". The prompts and the parsing are pure (js/sandbox/assist.js).
 * ==========================================================
 */

import { escapeHtml, icon } from "../utils.js";
import { renderMarkdown } from "../markdown.js";
import { ACTIONS, assistPrompt, parseSuggestions, parseAssistReply } from "./assist.js";

const TIMEOUT_MS = 90_000;

const statusLabel = { changed: "Değişti", new: "Yeni dosya" };

/**
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {(system: string, user: string, controller: AbortController) => Promise<string|null>} deps.complete
 * @param {() => {name: string, code: string}[]} deps.getFiles
 * @param {() => string} deps.getFocus     name of the open file
 * @param {() => string} deps.getReport    console errors and warnings as text
 * @param {(changes: object[]) => void} deps.apply
 * @param {() => void} [deps.openKeys]     opens the key wizard (no model connected)
 */
export function createAssistPanel(host, { complete, getFiles, getFocus, getReport, apply, openKeys = () => {} }) {

    host.innerHTML = `
        <div class="ws-ai-chips" role="group" aria-label="Hazır istekler">
            ${Object.entries(ACTIONS).map(([key, action]) => `<button type="button" class="ws-chip" data-ai="${key}" title="${escapeHtml(action.hint)}">${escapeHtml(action.label)}</button>`).join("")}
        </div>
        <div class="ws-ai-log" role="log" aria-live="polite" data-ai-log>
            <p class="ws-ai-empty">${icon("sparkles")}<span>Kodunu ve konsoldaki hataları okuyup öneri verebilirim, hataları düzeltebilirim ya da istediğini ekleyebilirim. Hiçbir değişiklik sen "Uygula" demeden yapılmaz.</span></p>
        </div>
        <form class="ws-ai-form" data-ai-form>
            <textarea rows="2" placeholder="Ne eklemek ya da değiştirmek istiyorsun? (örn. bir skor tablosu ekle)" aria-label="Yapay zekâya isteğin" data-ai-input></textarea>
            <button type="submit" class="ws-btn primary" data-ai-send>${icon("arrow-up")}<span>Gönder</span></button>
        </form>
    `;

    const log = host.querySelector("[data-ai-log]");
    const field = host.querySelector("[data-ai-input]");

    let controller = null;

    const busy = () => Boolean(controller);

    function setBusy(on) {

        host.classList.toggle("is-busy", on);

        host.querySelectorAll(".ws-chip, [data-ai-send]").forEach(button => { button.disabled = on; });
    }

    function add(html, cls = "") {

        host.querySelector(".ws-ai-empty")?.remove();

        const item = document.createElement("div");

        item.className = `ws-ai-item ${cls}`.trim();

        item.innerHTML = html;

        log.append(item);

        // An answer is read from its top; a question or the "thinking" line goes to the bottom.
        if (cls.includes("assistant") && !cls.includes("is-waiting")) log.scrollTop = Math.max(0, item.offsetTop - log.offsetTop - 8);
        else log.scrollTop = log.scrollHeight;

        return item;
    }

    function showSuggestions(items) {

        const node = add(`
            <p class="ws-ai-note">Projene eklenebilecek şeyler:</p>
            <ul class="ws-suggest">
                ${items.map((item, index) => `
                    <li>
                        <div><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)}</span></div>
                        <button type="button" class="ws-btn" data-ai-add="${index}">${icon("plus")}<span>Bunu ekle</span></button>
                    </li>`).join("")}
            </ul>
        `, "assistant");

        node.addEventListener("click", event => {

            const button = event.target.closest("[data-ai-add]");

            if (!button || busy()) return;

            const item = items[Number(button.dataset.aiAdd)];

            ask({ action: "custom", request: `Şunu ekle: ${item.title}. ${item.detail}`, label: `Ekle: ${item.title}` });
        });
    }

    function showChanges(message, changes) {

        const node = add(`
            ${message ? `<div class="ws-ai-text">${renderMarkdown(message)}</div>` : ""}
            ${changes.length ? `
                <div class="ws-changes" data-state="pending">
                    <ul>
                        ${changes.map(change => `
                            <li>
                                <span class="ws-change-name">${escapeHtml(change.name)}</span>
                                <span class="ws-change-tag">${statusLabel[change.status]}</span>
                                <span class="ws-change-diff"><b class="plus">+${change.added}</b> <b class="minus">−${change.removed}</b></span>
                            </li>`).join("")}
                    </ul>
                    <div class="ws-changes-actions">
                        <button type="button" class="ws-btn primary" data-ai-apply>${icon("check")}<span>Uygula</span></button>
                        <button type="button" class="ws-btn" data-ai-skip>Yok say</button>
                    </div>
                </div>` : ""}
        `, "assistant");

        const box = node.querySelector(".ws-changes");

        if (!box) return;

        const done = text => {

            box.dataset.state = "done";

            box.querySelector(".ws-changes-actions").innerHTML = `<span class="ws-changes-done">${icon("check-circle")}<span>${escapeHtml(text)}</span></span>`;
        };

        box.addEventListener("click", event => {

            if (box.dataset.state !== "pending") return;

            if (event.target.closest("[data-ai-apply]")) {

                apply(changes);

                done("Uygulandı. Beğenmezsen üstteki Geri al ile eski haline dönebilirsin.");

            } else if (event.target.closest("[data-ai-skip]")) {

                done("Yok sayıldı.");
            }
        });
    }

    function showFailure() {

        const node = add(`
            <p class="ws-ai-note">Yanıt alınamadı. Bağlı bir yapay zekâ anahtarı olmayabilir, ya da bağlantı kesildi.</p>
            <div class="ws-changes-actions"><button type="button" class="ws-btn" data-ai-keys>${icon("key")}<span>Anahtar ekle</span></button></div>
        `, "assistant is-error");

        node.querySelector("[data-ai-keys]").addEventListener("click", openKeys);
    }

    async function ask({ action, request = "", label = "" }) {

        if (busy()) return;

        const files = getFiles();

        const prompt = assistPrompt({ action, files, focus: getFocus(), report: getReport(), request });

        add(`<p>${escapeHtml(label || request || ACTIONS[action]?.label || "")}</p>`, "user");

        const waiting = add(`<span class="ws-spinner" aria-hidden="true"></span><span>Düşünüyor…</span><button type="button" class="ws-btn" data-ai-stop>Durdur</button>`, "assistant is-waiting");

        controller = new AbortController();

        setBusy(true);

        waiting.querySelector("[data-ai-stop]").addEventListener("click", () => controller?.abort());

        let text = null;

        let stopped = false;

        try {

            text = await complete(prompt.system, prompt.user, controller, TIMEOUT_MS);

        } catch (error) {

            stopped = error?.code === "ABORTED" || controller?.signal.aborted;

            text = null;
        }

        stopped = stopped || controller?.signal.aborted;

        controller = null;

        waiting.remove();

        setBusy(false);

        if (stopped) { add(`<p class="ws-ai-note">Durduruldu.</p>`, "assistant"); return; }

        if (!text) { showFailure(); return; }

        if (action === "suggest") {

            const items = parseSuggestions(text);

            if (items.length) showSuggestions(items);
            else showChanges(text.slice(0, 1500), []);

            return;
        }

        const reply = parseAssistReply(text, files);

        showChanges(reply.message || (reply.changes.length ? "" : "Değiştirilecek bir şey bulamadım."), reply.changes);
    }

    host.querySelector(".ws-ai-chips").addEventListener("click", event => {

        const button = event.target.closest("[data-ai]");

        if (button) ask({ action: button.dataset.ai });
    });

    host.querySelector("[data-ai-form]").addEventListener("submit", event => {

        event.preventDefault();

        const request = field.value.trim();

        if (!request || busy()) return;

        field.value = "";

        ask({ action: "custom", request });
    });

    field.addEventListener("keydown", event => {

        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {

            event.preventDefault();

            host.querySelector("[data-ai-form]").requestSubmit();
        }
    });

    return {

        ask,

        /** Stops a running request (the workshop is closing). */
        stop() { controller?.abort(); },

        get busy() { return busy(); },

        /** Fill the free-text box (e.g. from "Yapay zekâyla düzelt"). */
        setRequest(text) { field.value = text; }
    };
}


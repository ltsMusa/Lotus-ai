/**
 * ==========================================================
 * Lotus AI - DevCore: etkileşimli kartlar
 * ==========================================================
 * What the AI commands hand to the terminal as `out.card(type, data)` (js/devcore/aiCommands.js):
 *
 *   answer     markdown text from the model
 *   proposal   commands the model suggests — each one is run by a CLICK (a deleting one asks again)
 *   changes    code changes with +/− lines and a diff — written to the disk only by "Uygula"
 *   notice     why AI Mode is off, with a button to the key wizard
 *
 * The card never touches the disk or the shell itself: it calls the small `api` the terminal gives it.
 * ==========================================================
 */

import { escapeHtml, icon } from "../utils.js";
import { renderMarkdown } from "../markdown.js";
import { unifiedDiff } from "./textTools.js";
import { quoteWord } from "./textTools.js";

const RISK_TEXT = { safe: "yalnızca bakar", change: "değiştirir", danger: "siler / sıfırlar" };

const STATUS_TEXT = { changed: "değişti", new: "yeni" };

const WEB_FILE = /\.(html?|css|js|svg)$/i;

/**
 * @param {string} type
 * @param {object} data
 * @param {{ run: (line: string) => Promise<{code: number}>, fill: (line: string) => void,
 *           apply: (dir: string, changes: object[]) => string[], readOld: (dir: string, name: string) => string,
 *           openKeys: () => void, confirm: (message: string, options?: object) => Promise<boolean> }} api
 * @returns {HTMLElement|null}
 */
export function renderCard(type, data, api) {

    switch (type) {

        case "answer": return answerCard(data);

        case "proposal": return proposalCard(data, api);

        case "changes": return changesCard(data, api);

        case "notice": return noticeCard(data, api);

        default: return null;
    }
}

const card = (cls, html) => {

    const node = document.createElement("div");

    node.className = `dc-card ${cls}`;

    node.innerHTML = html;

    return node;
};

function answerCard({ text }) {

    return card("dc-answer", `<div class="dc-card-text">${renderMarkdown(String(text ?? ""))}</div>`);
}

function noticeCard({ reason, canOpenKeys }, api) {

    const node = card("dc-notice", `
        <p class="dc-card-title">${icon("sparkles")}<span>AI Mod şu an kapalı</span></p>
        <p class="dc-card-text">${escapeHtml(reason ?? "")}. Standart Mod'da komutlar, Tab tamamlama, etiketler, öneriler ve kontrol çalışmaya devam eder.</p>
        ${canOpenKeys ? `<div class="dc-card-actions"><button type="button" class="dc-btn primary" data-act="keys">${icon("key")}<span>Anahtar ekle</span></button></div>` : ""}
    `);

    node.querySelector("[data-act='keys']")?.addEventListener("click", () => api.openKeys());

    return node;
}

function proposalCard({ explanation = "", steps = [], suggest = false, dropped = [] }, api) {

    const node = card("dc-proposal", `
        <p class="dc-card-title">${icon("sparkles")}<span>${suggest ? "Yapabileceklerin" : "Önerilen komutlar"}</span></p>
        ${explanation ? `<p class="dc-card-text">${escapeHtml(explanation)}</p>` : ""}
        <ol class="dc-steps">
            ${steps.map((step, index) => `
                <li data-risk="${escapeHtml(step.risk)}" data-i="${index}">
                    <code class="dc-cmd">${escapeHtml(step.command)}</code>
                    <span class="dc-step-meta">
                        ${step.label ? `<b class="dc-label">${escapeHtml(step.label)}</b>` : ""}
                        <i class="dc-risk" data-risk="${escapeHtml(step.risk)}">${RISK_TEXT[step.risk] ?? ""}</i>
                    </span>
                    ${step.why ? `<span class="dc-step-why">${escapeHtml(step.why)}</span>` : ""}
                    <span class="dc-step-actions">
                        <button type="button" class="dc-btn ${step.risk === "danger" ? "danger" : ""}" data-act="run">${icon("play")}<span>Çalıştır</span></button>
                        <button type="button" class="dc-btn" data-act="edit">Düzenle</button>
                    </span>
                </li>`).join("")}
        </ol>
        ${dropped.length ? `<p class="dc-card-note">${dropped.length} öneri bu terminalde çalışmayacağı için gösterilmedi.</p>` : ""}
        <div class="dc-card-actions">
            ${!suggest && steps.length > 1 ? `<button type="button" class="dc-btn primary" data-act="all">${icon("play")}<span>Hepsini çalıştır</span></button>` : ""}
            <button type="button" class="dc-btn" data-act="skip">Yok say</button>
        </div>
    `);

    const rows = [...node.querySelectorAll(".dc-steps li")];

    let busy = false;

    const lock = on => { busy = on; node.classList.toggle("is-busy", on); node.querySelectorAll("button").forEach(button => { button.disabled = on; }); };

    const mark = (row, code) => { row.dataset.done = code === 0 ? "ok" : "fail"; };

    const ask = async list => {

        const danger = list.filter(step => step.risk === "danger");

        if (!danger.length) return true;

        return api.confirm(`${danger.map(step => `• ${step.command}`).join("\n")}\n\nBu komut dosya siler ya da diski sıfırlar. (Sonrasında undo ile geri alabilirsin.) Çalıştırılsın mı?`, { okLabel: "Evet, çalıştır", danger: true });
    };

    async function runOne(index) {

        if (busy) return;

        const step = steps[index];

        if (!(await ask([step]))) return;

        lock(true);

        try { mark(rows[index], (await api.run(step.command)).code); } finally { lock(false); }
    }

    async function runAll() {

        if (busy || !(await ask(steps))) return;

        lock(true);

        try {

            for (let index = 0; index < steps.length; index += 1) {

                const { code } = await api.run(steps[index].command);

                mark(rows[index], code);

                if (code !== 0) break;
            }

        } finally { lock(false); }
    }

    node.addEventListener("click", event => {

        const button = event.target.closest("button[data-act]");

        if (!button || busy) return;

        const row = button.closest("li");

        const index = row ? Number(row.dataset.i) : -1;

        if (button.dataset.act === "run") runOne(index);
        else if (button.dataset.act === "edit") api.fill(steps[index].command);
        else if (button.dataset.act === "all") runAll();
        else if (button.dataset.act === "skip") { node.dataset.state = "skipped"; node.querySelector(".dc-card-actions").innerHTML = `<span class="dc-card-done">Yok sayıldı.</span>`; node.querySelectorAll(".dc-step-actions").forEach(box => box.remove()); }
    });

    return node;
}

function changesCard({ message = "", changes = [], dir }, api) {

    const node = card("dc-changes", `
        <p class="dc-card-title">${icon("code")}<span>Kod değişikliği önerisi</span></p>
        ${message ? `<div class="dc-card-text">${renderMarkdown(message)}</div>` : ""}
        ${changes.length ? `
            <ul class="dc-files">
                ${changes.map((change, index) => `
                    <li data-i="${index}">
                        <span class="dc-file-name">${escapeHtml(change.name)}</span>
                        <span class="dc-file-tag" data-status="${escapeHtml(change.status)}">${STATUS_TEXT[change.status] ?? ""}</span>
                        <span class="dc-file-stat"><b class="plus">+${change.added}</b> <b class="minus">−${change.removed}</b></span>
                        <button type="button" class="dc-btn" data-act="diff">Farkı gör</button>
                        <pre class="dc-diff" hidden></pre>
                    </li>`).join("")}
            </ul>
            <div class="dc-card-actions">
                <button type="button" class="dc-btn primary" data-act="apply">${icon("check")}<span>Uygula</span></button>
                <button type="button" class="dc-btn" data-act="skip">Yok say</button>
            </div>` : ""}
    `);

    const finish = html => { node.dataset.state = "done"; const actions = node.querySelector(".dc-card-actions"); if (actions) actions.innerHTML = html; node.querySelectorAll("[data-act='diff']").forEach(button => button.remove()); };

    function showDiff(index, button) {

        const pre = node.querySelector(`li[data-i="${index}"] .dc-diff`);

        if (!pre.hidden) { pre.hidden = true; button.textContent = "Farkı gör"; return; }

        const change = changes[index];

        const before = api.readOld(dir, change.name);

        const rows = unifiedDiff(before, change.code, 2).slice(0, 160);

        pre.innerHTML = rows.map(row => `<span class="d-${row.op === "+" ? "add" : row.op === "-" ? "del" : row.op === "@" ? "hunk" : "ctx"}">${escapeHtml(`${row.op === "@" ? "" : row.op}${row.text}`)}</span>`).join("\n") || "(fark yok)";

        pre.hidden = false;

        button.textContent = "Gizle";
    }

    node.addEventListener("click", event => {

        const button = event.target.closest("button[data-act]");

        if (!button || node.dataset.state === "done") return;

        if (button.dataset.act === "diff") showDiff(Number(button.closest("li").dataset.i), button);

        else if (button.dataset.act === "apply") {

            const written = api.apply(dir, changes);

            const web = written.some(name => WEB_FILE.test(name));

            finish(`
                <span class="dc-card-done">${icon("check-circle")}<span>${written.length} dosya yazıldı: ${escapeHtml(written.join(", "))}. Beğenmezsen <code>undo</code> yaz.</span></span>
                ${web ? `<button type="button" class="dc-btn" data-act="open">Kod Atölyesi'nde aç</button>` : ""}
            `);

            node.querySelector("[data-act='open']")?.addEventListener("click", () => api.run(`open ${quoteWord(dir)}`));

        } else if (button.dataset.act === "skip") finish(`<span class="dc-card-done">Yok sayıldı. Dosyalar değişmedi.</span>`);
    });

    return node;
}

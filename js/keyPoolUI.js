/**
 * ==========================================================
 * Lotus AI - Settings → Yapay Zekâ → "Anahtar havuzu"
 * ==========================================================
 * Paste any number of keys at once (any mix of providers): they are sorted
 * by their shape, added to each provider's pool, and the ones that can be
 * checked for free (Groq, Gemini, OpenAI, OpenRouter) are tested right away
 * so a pile of random keys is sorted into working and not working before
 * the first message. The list shows, per key, whether it is next in line,
 * resting (quota) or rejected, and how much THIS device used it.
 * The rules are in js/keyPoolPolicy.js, the runner in js/keyPool.js.
 * ==========================================================
 */

import config from "./config.js";
import { KeyPool, poolKeys } from "./keyPool.js";
import { POOL_PROVIDERS, extractKeys, waitText, CHAT_PROVIDERS } from "./keyPoolPolicy.js";
import { testKey } from "./keyTools.js";
import { showToast, showConfirm } from "./toast.js";

/** Providers whose key can be checked for free with a request that spends no quota. */
const TESTABLE = ["groq", "gemini", "openai", "openrouter"];

const WINDOW_TEXT = { day: "bugün", month: "bu ay" };

const STATUS_TEXT = {
    next: "Sıradaki",
    ready: "Hazır",
    resting: "Dinleniyor",
    rejected: "Reddedildi"
};

const AUTO_TEST_LIMIT = 40;
const TEST_PARALLEL = 3;

const esc = value => String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

function groupsNow() {

    return Object.keys(POOL_PROVIDERS)
        .map(provider => ({ provider, lines: KeyPool.describe(provider) }))
        .filter(group => group.lines.length);
}

function lineHtml(provider, line, index) {

    const wait = line.status === "resting" ? ` (${waitText(line.until - Date.now())})` : "";

    return `
        <li class="pool-key" data-status="${line.status}">
            <code class="pool-key-text">${esc(line.masked)}</code>
            ${index === 0 ? `<span class="pool-main" title="Ana anahtar: yukarıdaki kutuda görünen, hesapta saklanan">ana</span>` : ""}
            <span class="pool-chip pool-chip-${line.status}">${STATUS_TEXT[line.status]}${wait}</span>
            <button type="button" class="pool-remove" data-pool-remove="${provider}" data-index="${index}" aria-label="Bu anahtarı sil">✕</button>
            <small class="pool-used">${line.used} istek ${WINDOW_TEXT[POOL_PROVIDERS[provider].window]}</small>
        </li>
    `;
}

function groupHtml({ provider, lines }) {

    const rejected = lines.filter(line => line.status === "rejected").length;
    const waiting = lines.filter(line => line.status === "resting" || line.status === "rejected").length;
    const working = lines.length - rejected;

    return `
        <div class="pool-group" data-pool-provider="${provider}">
            <div class="pool-head">
                <strong>${POOL_PROVIDERS[provider].label}</strong>
                <span class="pool-count">${lines.length} anahtar${rejected ? ` · ${working} çalışır görünüyor` : ""}</span>
            </div>
            <ul class="pool-keys">${lines.map((line, index) => lineHtml(provider, line, index)).join("")}</ul>
            <div class="pool-actions">
                ${TESTABLE.includes(provider) ? `<button type="button" class="pool-action" data-pool-test="${provider}">Anahtarları dene</button>` : ""}
                ${waiting ? `<button type="button" class="pool-action" data-pool-retry="${provider}">Yeniden dene</button>` : ""}
                ${rejected ? `<button type="button" class="pool-action danger" data-pool-clean="${provider}">Reddedilenleri sil (${rejected})</button>` : ""}
            </div>
        </div>
    `;
}

export function renderPoolList() {

    const groups = groupsNow();

    if (!groups.length) {

        return `<p class="settings-note">Henüz anahtar yok. Yukarıya yapıştır ya da sağlayıcı kutularına tek tek yaz.</p>`;
    }

    return groups.map(groupHtml).join("");
}

export function renderPoolSection() {

    return `
        <div class="settings-section">
            <span class="settings-section-title">Anahtar havuzu</span>
            <span class="settings-section-hint">İstediğin kadar anahtar ekle; Lotus her seferinde kotası en az kullanılmış, çalışan anahtarı seçer.</span>
        </div>

        <p class="settings-note">
            Groq, Gemini, OpenAI, OpenRouter ve arama anahtarları (Tavily, Jina) için geçerli.
            Kotası dolan anahtar bir süre dinlendirilir, kabul edilmeyen anahtar işaretlenir ve atlanır;
            hepsi bitince sıradaki sağlayıcıya geçilir. “Kullanım”, bu cihazın o anahtarla yaptığı istek sayısıdır
            (sağlayıcının gerçek kotası tarayıcıdan okunamaz). Ekstra anahtarlar yalnızca bu cihazda durur.
        </p>

        <label class="settings-field">
            <span>Anahtarları yapıştır</span>
            <textarea id="settings-pool-paste" rows="4" spellcheck="false" autocomplete="off" autocapitalize="off"
                placeholder="Alt alta ya da karışık yapıştır; hangi sağlayıcıya ait olduklarını kendim bulurum (gsk_…  AIza…  tvly-…  jina_…  sk-or-…  sk-…)"></textarea>
        </label>

        <button id="settings-pool-add" class="settings-inline-button" type="button">Havuza ekle</button>

        <p class="settings-note" id="settings-pool-status" role="status" aria-live="polite"></p>

        <div id="settings-pool-list">${renderPoolList()}</div>
    `;
}

// ----------------------------------------------------------
// Testing keys
// ----------------------------------------------------------

/**
 * Checks keys with the provider's free "list models" call, a few at a time.
 * A refused key is marked rejected; a working one clears old penalties; a key that is
 * only rate-limited, or any answer that is not clear (network, server), is left as it is.
 * @returns {Promise<{ tested: number, working: number, rejected: number, unclear: number }>}
 */
export async function testKeys(provider, keys, onProgress, tester = testKey) {

    const result = { tested: 0, working: 0, rejected: 0, unclear: 0 };

    let next = 0;

    const worker = async () => {

        while (next < keys.length) {

            const key = keys[next++];

            const verdict = await tester(provider, key);

            result.tested++;

            if (verdict.ok && verdict.reason === "ok") { result.working++; KeyPool.clear(provider, key); }

            else if (!verdict.ok && (verdict.reason === "invalid" || verdict.reason === "denied")) { result.rejected++; KeyPool.reject(provider, key); }

            else result.unclear++;

            onProgress?.(result.tested, keys.length);
        }
    };

    await Promise.all(Array.from({ length: Math.min(TEST_PARALLEL, keys.length) }, worker));

    return result;
}

function summaryOfTest(label, result) {

    const parts = [`${result.working} çalışıyor`];

    if (result.rejected) parts.push(`${result.rejected} kabul edilmedi`);

    if (result.unclear) parts.push(`${result.unclear} belirsiz (sınır ya da bağlantı)`);

    return `${label}: ${result.tested} anahtar denendi — ${parts.join(", ")}.`;
}

// ----------------------------------------------------------
// Events
// ----------------------------------------------------------

function removeKey(provider, key) {

    if (provider === "tavily" || provider === "jina") config.removeSearchKey(key);

    else config.removeProviderKey(provider, key);
}

export function bindPoolSection(container) {

    const list = container.querySelector("#settings-pool-list");
    const status = container.querySelector("#settings-pool-status");
    const paste = container.querySelector("#settings-pool-paste");
    const addButton = container.querySelector("#settings-pool-add");

    if (!list || !paste || !addButton) return;

    const say = text => { if (status) status.textContent = text; };

    const refresh = () => {

        if (!container.isConnected) {

            window.removeEventListener("lotus:key-pool-changed", refresh);
            window.removeEventListener("lotus:provider-key-changed", refresh);

            return;
        }

        list.innerHTML = renderPoolList();

        // The single boxes show the main key.
        container.querySelectorAll("[data-provider-key]").forEach(input => {

            if (document.activeElement !== input) input.value = config.providers[input.dataset.providerKey]?.apiKey ?? "";
        });

        const search = container.querySelector("#settings-search-key");

        if (search && document.activeElement !== search) search.value = config.searchApiKey;
    };

    window.addEventListener("lotus:key-pool-changed", refresh);
    window.addEventListener("lotus:provider-key-changed", refresh);

    let busy = false;

    const guard = async work => {

        if (busy) return;

        busy = true;

        try { await work(); } finally { busy = false; refresh(); }
    };

    addButton.addEventListener("click", () => guard(async () => {

        const found = extractKeys(paste.value);

        if (!found.found.length) {

            say("Anahtar bulamadım. Tanınan biçimler: gsk_… (Groq), AIza… (Gemini), sk-or-… (OpenRouter), sk-… (OpenAI), tvly-… (Tavily), jina_… (Jina).");

            return;
        }

        addButton.disabled = true;

        try { await addPasted(found); } finally { addButton.disabled = false; }
    }));

    const addPasted = async found => {

        const added = {};
        const fresh = {};

        for (const provider of Object.keys(POOL_PROVIDERS)) {

            const keys = found.found.filter(item => item.provider === provider).map(item => item.key);

            if (!keys.length) continue;

            const before = new Set(poolKeys(provider));

            if (provider === "tavily" || provider === "jina") config.addSearchKeys(keys);

            else config.addProviderKeys(provider, keys);

            const now = poolKeys(provider);

            fresh[provider] = now.filter(key => !before.has(key));

            added[provider] = fresh[provider].length;
        }

        const total = Object.values(added).reduce((sum, count) => sum + count, 0);

        paste.value = "";

        const notes = [];

        if (found.duplicates) notes.push(`${found.duplicates} tanesi yapıştırdığın metinde tekrar ediyordu`);

        const alreadyThere = found.found.length - total;

        if (alreadyThere > 0) notes.push(`${alreadyThere} tanesi zaten havuzdaydı ya da sınıra takıldı`);

        if (found.unknown) notes.push(`${found.unknown} parça anahtar gibi görünüyor ama hiçbir sağlayıcıya uymadı`);

        if (found.truncated) notes.push("metin çok uzundu, baştaki kısım alındı");

        const names = Object.keys(added).filter(provider => added[provider]).map(provider => `${POOL_PROVIDERS[provider].label} ${added[provider]}`);

        // What was added stays on screen; the test progress and result are added after it.
        const head = `${total ? `${total} anahtar eklendi (${names.join(", ")}).` : "Yeni anahtar eklenmedi."}${notes.length ? " " + notes.join("; ") + "." : ""}`;

        const sayAfter = tail => say([head, tail].filter(Boolean).join(" "));

        sayAfter("");

        refresh();

        // A pile of random keys is sorted now, not at the first message.
        const checks = CHAT_PROVIDERS.filter(provider => TESTABLE.includes(provider) && fresh[provider]?.length);

        let budget = AUTO_TEST_LIMIT;

        const summaries = [];

        for (const provider of checks) {

            const keys = fresh[provider].slice(0, budget);

            if (!keys.length) break;

            budget -= keys.length;

            const result = await testKeys(provider, keys, (done, all) => sayAfter(`${POOL_PROVIDERS[provider].label} anahtarları deneniyor… ${done}/${all}`));

            summaries.push(summaryOfTest(POOL_PROVIDERS[provider].label, result));

            refresh();
        }

        const lazy = ["tavily", "jina"].filter(provider => fresh[provider]?.length);

        if (summaries.length || lazy.length) {

            sayAfter([...summaries, lazy.length ? `${lazy.map(provider => POOL_PROVIDERS[provider].label).join(" ve ")} anahtarları ilk aramada denenir.` : ""].filter(Boolean).join(" "));
        }

        if (total) showToast(`${total} anahtar havuza eklendi`, "success", 3500);
    };

    list.addEventListener("click", event => {

        const target = event.target.closest("button");

        if (!target) return;

        guard(async () => {

            if (target.dataset.poolRemove) {

                const provider = target.dataset.poolRemove;

                const key = poolKeys(provider)[Number(target.dataset.index)];

                if (key) { removeKey(provider, key); KeyPool.tidy(); }

                return;
            }

            if (target.dataset.poolRetry) {

                KeyPool.retryAll(target.dataset.poolRetry);

                say("Bekleyen ve reddedilen anahtarlara yeniden izin verildi; ilk kullanımda tekrar denenecek.");

                return;
            }

            if (target.dataset.poolTest) {

                const provider = target.dataset.poolTest;

                const keys = poolKeys(provider);

                target.disabled = true;

                // A manual test is a fresh start for the keys it checks.
                const result = await testKeys(provider, keys, (done, all) => say(`${POOL_PROVIDERS[provider].label} anahtarları deneniyor… ${done}/${all}`));

                say(summaryOfTest(POOL_PROVIDERS[provider].label, result));

                return;
            }

            if (target.dataset.poolClean) {

                const provider = target.dataset.poolClean;

                const bad = KeyPool.describe(provider).filter(line => line.status === "rejected");

                if (!bad.length) return;

                if (!(await showConfirm(`${bad.length} reddedilen ${POOL_PROVIDERS[provider].label} anahtarı havuzdan silinsin mi?`, { okLabel: "Sil", danger: true }))) return;

                for (const line of bad) removeKey(provider, line.key);

                KeyPool.tidy();

                say(`${bad.length} anahtar silindi.`);
            }
        });
    });
}

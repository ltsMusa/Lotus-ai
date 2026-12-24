/**
 * ==========================================================
 * Lotus AI - Settings: "Kendi sunucum"
 * ==========================================================
 * The part of Ayarlar → Yapay Zekâ for the person's own AI server (a Colab GPU
 * running colab/lotus_sunucu.ipynb, or any OpenAI-compatible server):
 *
 *   1. paste the connection code the notebook prints → address, key and model are filled
 *   2. "Bağlantıyı dene" → shows the GPU, the model and whether pictures work
 *   3. "Ana sağlayıcı yap" → chat goes there first; when it is down the next provider answers
 *
 * renderServerSettings() returns the markup, bindServerSettings() wires it.
 * ==========================================================
 */

import config from "./config.js";
import ServerProvider from "./providers/server.js";
import { escapeHtml } from "./utils.js";
import { showToast, showConfirm } from "./toast.js";
import {
    normalizeServerUrl,
    parseConnectionCode,
    isServerConfigured,
    isPlausibleKey,
    summarizeStatus,
    chooseModel
} from "./serverPolicy.js";

const provider = new ServerProvider();

function escapeAttr(value) {

    return escapeHtml(value).replace(/"/g, "&quot;");
}

function toggleRow(id, label, checked) {

    return `
        <label class="settings-field settings-field-row">
            <span>${label}</span>
            <input type="checkbox" id="${id}" ${checked ? "checked" : ""}>
        </label>
    `;
}

export function renderServerSettings() {

    const entry = config.providers.server;

    const configured = isServerConfigured(entry);

    const active = config.provider === "server";

    return `
        <div class="settings-section">
            <span class="settings-section-title">Kendi sunucum</span>
            <span class="settings-section-hint">Colab’daki GPU’n ya da kendi bilgisayarın yapay zekâ sunucun olsun.</span>
        </div>

        <div class="settings-provider-card" id="settings-server-card">

            <p class="settings-note">
                <code>colab/lotus_sunucu.ipynb</code> not defterini Colab’da çalıştırınca ekrana bir <strong>bağlantı kodu</strong> yazar.
                Onu buraya yapıştır; adres ve anahtar kendiliğinden dolar. Colab her yeniden başladığında adres değişir, yeni kodu yapıştırman yeter.
                Sunucu kapalıyken sohbet kesilmez: sıradaki sağlayıcı yanıtlar.
            </p>

            <label class="settings-field">
                <span>Bağlantı kodu</span>
                <input type="text" id="settings-server-code" placeholder="lotus1.…" autocomplete="off" autocapitalize="off" spellcheck="false">
            </label>

            <button id="settings-server-apply" class="settings-inline-button" type="button">Kodu uygula</button>

            <label class="settings-field">
                <span>Sunucu adresi</span>
                <input type="text" id="settings-server-url" value="${escapeAttr(entry.baseUrl)}" placeholder="https://….trycloudflare.com" autocomplete="off" autocapitalize="off" spellcheck="false">
            </label>

            <label class="settings-field">
                <span>Sunucu anahtarı</span>
                <input type="password" id="settings-server-key" value="${escapeAttr(entry.apiKey)}" placeholder="not defterinin yazdığı anahtar" autocomplete="off">
            </label>

            <label class="settings-field">
                <span>Model</span>
                <input type="text" id="settings-server-model" list="settings-server-models" value="${escapeAttr(entry.model)}" placeholder="boş = sunucunun varsayılanı" autocomplete="off" autocapitalize="off" spellcheck="false">
                <datalist id="settings-server-models"></datalist>
            </label>

            ${toggleRow("settings-server-images", "Görselleri bu sunucuda oluştur (not defterinde görsel modülü açıksa)", entry.images === true)}

            <button id="settings-server-test" class="settings-inline-button" type="button">Bağlantıyı dene</button>

            <p class="settings-note" id="settings-server-status" role="status" aria-live="polite">${configured
                ? (active ? "Ana sağlayıcı: kendi sunucun." : "Kayıtlı. Ana sağlayıcı yapmak için “Bağlantıyı dene”den sonra aşağıdaki düğmeyi kullan.")
                : "Henüz ayarlı değil."}</p>

            <button id="settings-server-primary" class="settings-inline-button" type="button" ${configured ? "" : "hidden"}>${active ? "Ana sağlayıcı: açık ✓" : "Ana sağlayıcı yap"}</button>

            <button id="settings-server-remove" class="settings-inline-button danger" type="button" ${configured || entry.baseUrl || entry.apiKey ? "" : "hidden"}>Sunucuyu kaldır</button>

            <p class="settings-note">
                Gizlilik: mesajların Google Colab’daki makineye ve tünel hizmetinin (örn. Cloudflare) sunucularından geçer.
                Anahtar yalnızca bu cihazda saklanır, hesabına eşitlenmez.
            </p>
        </div>
    `;
}

export function bindServerSettings(container) {

    const $ = selector => container.querySelector(selector);

    const status = $("#settings-server-status");

    if (!status) return;

    const say = text => { status.textContent = text; };

    const refreshButtons = () => {

        const configured = isServerConfigured(config.providers.server);

        const primary = $("#settings-server-primary");

        primary.hidden = !configured;
        primary.textContent = config.provider === "server" ? "Ana sağlayıcı: açık ✓" : "Ana sağlayıcı yap";

        $("#settings-server-remove").hidden = !(configured || config.providers.server.baseUrl || config.providers.server.apiKey);

        // the provider list at the top of the page
        const select = container.querySelector("#settings-provider-select");

        if (select) {

            const has = [...select.options].some(option => option.value === "server");

            if (configured && !has) select.add(new Option("Kendi sunucum", "server"));
            if (!configured && has) select.querySelector('option[value="server"]').remove();

            select.value = config.provider;
        }
    };

    const fillFields = () => {

        const entry = config.providers.server;

        $("#settings-server-url").value = entry.baseUrl;
        $("#settings-server-key").value = entry.apiKey;
        $("#settings-server-model").value = entry.model;
        $("#settings-server-images").checked = entry.images === true;
    };

    // ---- 1. the code ----
    const applyCode = text => {

        const code = parseConnectionCode(text);

        if (!code) {

            say("Bu geçerli bir bağlantı kodu değil. Not defterinin yazdığı “lotus1.…” satırını olduğu gibi yapıştır.");

            return null;
        }

        config.setServer({ baseUrl: code.url, apiKey: code.key, model: code.model, images: code.images });

        fillFields();

        refreshButtons();

        return code;
    };

    $("#settings-server-apply").addEventListener("click", async () => {

        const code = applyCode($("#settings-server-code").value);

        if (!code) return;

        $("#settings-server-code").value = "";

        await test({ makePrimary: true });
    });

    // A code pasted into the box applies itself — one less tap on a phone.
    $("#settings-server-code").addEventListener("paste", () => {

        setTimeout(() => { if (parseConnectionCode($("#settings-server-code").value)) $("#settings-server-apply").click(); }, 0);
    });

    // ---- 2. the fields ----
    $("#settings-server-url").addEventListener("change", event => {

        const text = event.target.value.trim();

        if (!text) { config.setServer({ baseUrl: "" }); refreshButtons(); return; }

        // a code pasted into the address box is still a code
        if (parseConnectionCode(text)) { applyCode(text); return; }

        const address = normalizeServerUrl(text);

        if (!address.ok) { say(address.error); return; }

        config.setServer({ baseUrl: address.url });

        event.target.value = address.url;

        refreshButtons();
    });

    $("#settings-server-key").addEventListener("change", event => {

        const key = event.target.value.trim();

        if (key && !isPlausibleKey(key)) { say("Anahtar 8–200 karakter olmalı ve boşluk içermemeli."); return; }

        config.setServer({ apiKey: key });

        refreshButtons();
    });

    $("#settings-server-model").addEventListener("change", event => { config.setServer({ model: event.target.value }); });

    $("#settings-server-images").addEventListener("change", event => { config.setServer({ images: event.target.checked }); });

    // ---- 3. the test ----
    async function test({ makePrimary = false } = {}) {

        if (!isServerConfigured(config.providers.server)) { say("Önce adresi ve anahtarı gir (ya da bağlantı kodunu yapıştır)."); return; }

        const button = $("#settings-server-test");

        button.disabled = true;

        say("Sunucuya bağlanılıyor…");

        const result = await provider.testConnection();

        button.disabled = false;

        if (!container.isConnected) return;

        if (!result.ok) { say(result.error); return; }

        const model = chooseModel(config.providers.server.model, result.models, result.status?.model);

        const imagesAvailable = Boolean(result.status?.images?.enabled);

        // The picture switch follows what the server really has.
        config.setServer({ model, images: imagesAvailable ? config.providers.server.images || makePrimary : false });

        fillFields();

        const list = $("#settings-server-models");

        list.innerHTML = result.models.map(name => `<option value="${escapeAttr(name)}"></option>`).join("");

        if (makePrimary && config.provider !== "server") config.setProvider("server");

        refreshButtons();

        say(`Bağlandı ✓ ${summarizeStatus(result.status).join(" · ")}`);

        if (makePrimary) showToast("Kendi sunucun bağlandı ve ana sağlayıcı oldu.", "success");
    }

    $("#settings-server-test").addEventListener("click", () => test());

    // ---- 4. primary / remove ----
    $("#settings-server-primary").addEventListener("click", () => {

        config.setProvider(config.provider === "server" ? "groq" : "server");

        refreshButtons();

        say(config.provider === "server" ? "Ana sağlayıcı: kendi sunucun." : "Ana sağlayıcı: Groq. Sunucun yedek olarak kaldı.");
    });

    $("#settings-server-remove").addEventListener("click", async () => {

        const ok = await showConfirm("Kendi sunucun ayarları (adres ve anahtar) bu cihazdan silinsin mi?", { okLabel: "Sil", danger: true });

        if (!ok) return;

        config.setServer({ baseUrl: "", apiKey: "", model: "", images: false });

        if (config.provider === "server") config.setProvider("groq");

        fillFields();

        refreshButtons();

        say("Sunucu kaldırıldı.");
    });
}

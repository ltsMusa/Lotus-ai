console.log("server.js yüklendi");

import config from "../config.js";
import { fetchWithTimeout } from "../utils.js";
import { streamSSE, extractOpenAIDelta } from "../streaming.js";
import { ProviderError, classifyHttpStatus, retryAfterMs } from "./providerError.js";
import { normalizeServerUrl, isPlausibleKey, serverHeaders, describeServerFailure } from "../serverPolicy.js";

/**
 * The person's OWN AI server (for example a Colab GPU running colab/lotus_sunucu.ipynb).
 * It speaks the OpenAI chat format, so this is the same kind of provider as OpenAI — except
 * that the address is the person's own and the key is the server's own access key.
 *
 *   POST {url}/v1/chat/completions   chat (SSE stream)          — also with pictures, when the model sees
 *   GET  {url}/v1/models             what the server can run
 *   GET  {url}/v1/status             GPU, model, picture module (needs the key)
 *   POST {url}/v1/images/generations a picture (base64)         — when the notebook's picture module is on
 *
 * A server that is down (the Colab session ended) is not an error to keep fighting: js/router.js
 * parks it for a minute and the next provider answers, so chat never stops.
 */

/** The first answer of a model that has to be loaded into the GPU can take a while; a whole long answer more. */
const CHAT_TIMEOUT_MS = 240000;
const QUICK_TIMEOUT_MS = 12000;
const IMAGE_TIMEOUT_MS = 90000;

function target() {

    const entry = config.providers.server || {};

    const address = normalizeServerUrl(entry.baseUrl);

    if (!address.ok || !isPlausibleKey(entry.apiKey)) {

        throw new ProviderError(describeServerFailure({ code: "NO_KEY" }), "NO_KEY");
    }

    return { base: address.url, key: entry.apiKey, model: String(entry.model || "").trim() || "auto" };
}

/** A failed request, as a ProviderError whose message is the plain-Turkish reason. */
async function failure(response) {

    let detail = "";

    try {

        const body = await response.json();

        detail = typeof body?.error === "string" ? body.error : (typeof body?.error?.message === "string" ? body.error.message : "");

    } catch { /* not JSON — a tunnel's own error page */ }

    const code = classifyHttpStatus(response.status);

    return new ProviderError(
        detail || describeServerFailure({ code, status: response.status }),
        code,
        { retryAfterMs: retryAfterMs(response.headers) }
    );
}

function networkFailure(error) {

    if (error?.code === "TIMEOUT") return new ProviderError(describeServerFailure({ code: "TIMEOUT" }), "TIMEOUT");

    return new ProviderError(describeServerFailure({ code: "NETWORK" }), "NETWORK");
}

/** The server may answer 200 and still say { error } — it keeps a tunnel alive before it knows how things end. */
function errorText(data) {

    const error = data?.error;

    return typeof error === "string" ? error : (typeof error?.message === "string" ? error.message : "");
}

function answerText(data) {

    const text = data?.choices?.[0]?.message?.content;

    if (!text) throw new ProviderError(errorText(data) || "Sunucu boş yanıt döndürdü.", "SERVER");

    return text;
}

function chatBody({ model, history, systemPrompt, stream }) {

    return JSON.stringify({
        model,
        stream,
        messages: [{ role: "system", content: systemPrompt }, ...history]
    });
}

export default class ServerProvider {

    async sendMessage({ history = [], systemPrompt = "" } = {}) {

        const { base, key, model } = target();

        let response;

        try {

            response = await fetchWithTimeout(`${base}/v1/chat/completions`, {
                method: "POST",
                headers: serverHeaders(key),
                body: chatBody({ model, history, systemPrompt, stream: false })
            }, 60000);

        } catch (error) {

            throw networkFailure(error);
        }

        if (!response.ok) throw await failure(response);

        const text = answerText(await response.json());

        return text;
    }

    async sendMessageStream({ history = [], systemPrompt = "" } = {}, onToken, controller = null) {

        const { base, key, model } = target();

        let fullText = "";

        // The server starts the stream at once (so a tunnel never times out while the model loads);
        // a failure after that arrives as an event: { error: { message } }.
        let streamError = "";

        await streamSSE(
            `${base}/v1/chat/completions`,
            { method: "POST", headers: serverHeaders(key), body: chatBody({ model, history, systemPrompt, stream: true }) },
            json => {

                if (json?.error) streamError = typeof json.error === "string" ? json.error : String(json.error.message ?? "");

                const delta = extractOpenAIDelta(json);

                if (delta) {

                    fullText += delta;

                    onToken?.(delta, fullText);
                }
            },
            "Kendi sunucun",
            CHAT_TIMEOUT_MS,
            controller
        );

        if (!fullText) throw new ProviderError(streamError || "Sunucu boş yanıt döndürdü.", "SERVER");

        return fullText;
    }

    /** Pictures the person attached, for a server model that can see (Gemma 3, Llama 3.2 Vision, Qwen-VL …). */
    async sendMessageWithImages({ history = [], systemPrompt = "", message = "", images = [] } = {}) {

        const { base, key, model } = target();

        const content = [
            { type: "text", text: message },
            ...images.map(image => ({ type: "image_url", image_url: { url: image.dataUrl } }))
        ];

        let response;

        try {

            response = await fetchWithTimeout(`${base}/v1/chat/completions`, {
                method: "POST",
                headers: serverHeaders(key),
                body: JSON.stringify({ model, stream: false, messages: [{ role: "system", content: systemPrompt }, ...history, { role: "user", content }] })
            }, 120000);

        } catch (error) {

            throw networkFailure(error);
        }

        if (!response.ok) throw await failure(response);

        return answerText(await response.json());
    }

    /**
     * One picture from the server's picture module.
     * @returns {Promise<{ mime: string, base64: string }>}
     */
    async generateImage({ prompt, width = 512, height = 512, signal = null } = {}) {

        const { base, key } = target();

        // Stopped before it began: nothing to send.
        if (signal?.aborted) throw new ProviderError("Görsel durduruldu.", "ABORTED");

        // fetchWithTimeout has its own controller; the Stop button's signal needs to reach this request too.
        const controller = new AbortController();

        const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);

        const relay = () => controller.abort();

        signal?.addEventListener("abort", relay, { once: true });

        let response;

        try {

            response = await fetch(`${base}/v1/images/generations`, {
                method: "POST",
                headers: serverHeaders(key),
                body: JSON.stringify({ prompt, n: 1, size: `${width}x${height}`, response_format: "b64_json" }),
                signal: controller.signal
            });

        } catch (error) {

            if (error?.name === "AbortError") {

                throw signal?.aborted
                    ? new ProviderError("Görsel durduruldu.", "ABORTED")
                    : new ProviderError(describeServerFailure({ code: "TIMEOUT" }), "TIMEOUT");
            }

            throw networkFailure(error);

        } finally {

            clearTimeout(timer);

            signal?.removeEventListener("abort", relay);
        }

        if (!response.ok) throw await failure(response);

        const data = await response.json();

        const item = data?.data?.[0];

        if (!item?.b64_json) throw new ProviderError(errorText(data) || "Sunucu görsel döndürmedi.", "SERVER");

        return { mime: item.mime || "image/jpeg", base64: item.b64_json };
    }

    /**
     * The "Bağlantıyı dene" button: asks the server who it is.
     * Never throws.
     * @returns {Promise<{ ok: boolean, status?: object, models?: string[], error?: string, code?: string }>}
     */
    async testConnection({ url = config.providers.server?.baseUrl, key = config.providers.server?.apiKey } = {}) {

        const address = normalizeServerUrl(url);

        if (!address.ok) return { ok: false, error: address.error, code: "NO_KEY" };

        if (!isPlausibleKey(key)) return { ok: false, error: "Sunucu anahtarı eksik ya da geçersiz.", code: "NO_KEY" };

        const get = async path => {

            const response = await fetchWithTimeout(`${address.url}${path}`, { headers: serverHeaders(key, { json: false }) }, QUICK_TIMEOUT_MS);

            if (!response.ok) throw await failure(response);

            return response.json();
        };

        try {

            const status = await get("/v1/status");

            let models = [];

            try {

                models = ((await get("/v1/models"))?.data ?? []).map(item => item?.id).filter(Boolean);

            } catch { /* the status answer is enough to connect */ }

            return { ok: true, status, models };

        } catch (error) {

            if (error instanceof ProviderError) return { ok: false, error: error.message, code: error.code };

            const mapped = networkFailure(error);

            return { ok: false, error: mapped.message, code: mapped.code };
        }
    }
}

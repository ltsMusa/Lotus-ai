console.log("groq.js yüklendi");

import config from "../config.js";
import { fetchWithTimeout } from "../utils.js";
import { streamSSE, extractOpenAIDelta } from "../streaming.js";
import { ProviderError, errorFromResponse } from "./providerError.js";
import { withKeyPool } from "../keyPool.js";

export default class GroqProvider {

    async sendMessage({ history = [], systemPrompt = "" } = {}) {

        return withKeyPool("groq", async apiKey => {

            let response;

            try {

                response = await fetchWithTimeout(
                    "https://api.groq.com/openai/v1/chat/completions",
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            "Authorization": `Bearer ${apiKey}`
                        },
                        body: JSON.stringify({
                            model: config.providers.groq.model || "openai/gpt-oss-120b",
                            messages: [
                                { role: "system", content: systemPrompt },
                                ...history
                            ]
                        })
                    },
                    15000
                );

            } catch (error) {

                if (error.code === "TIMEOUT") throw new ProviderError("Groq zaman aşımına uğradı.", "TIMEOUT");

                throw new ProviderError("Groq bağlantısı başarısız.", "NETWORK");
            }

            if (!response.ok) throw await errorFromResponse(response, "Groq");

            const data = await response.json();

            const text = data?.choices?.[0]?.message?.content;

            if (!text) throw new ProviderError("Groq boş yanıt döndürdü.", "SERVER");

            return text;
        });
    }

    /**
     * Streaming variant — calls onToken(deltaText, fullTextSoFar) as
     * chunks arrive and resolves with the full text at the end.
     */
    async sendMessageStream({ history = [], systemPrompt = "" } = {}, onToken, controller = null) {

        return withKeyPool("groq", async apiKey => {

            let fullText = "";

            await streamSSE(
                "https://api.groq.com/openai/v1/chat/completions",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": `Bearer ${apiKey}`
                    },
                    body: JSON.stringify({
                        model: config.providers.groq.model || "openai/gpt-oss-120b",
                        stream: true,
                        messages: [
                            { role: "system", content: systemPrompt },
                            ...history
                        ]
                    })
                },
                json => {

                    const delta = extractOpenAIDelta(json);

                    if (delta) {

                        fullText += delta;

                        onToken?.(delta, fullText);
                    }
                },
                "Groq",
                60000,
                controller
            );

            if (!fullText) throw new ProviderError("Groq boş yanıt döndürdü.", "SERVER");

            return fullText;
        });
    }

    /**
     * Real image analysis via Groq. IMPORTANT: Groq's default text
     * model does NOT support vision — this always uses
     * config.providers.groq.visionModel instead. Groq's vision model
     * lineup has changed over time; if this starts failing with a
     * "model not found"-style error, update visionModel in Settings →
     * Yapay Zekâ (or config.js's default) to whatever Groq currently
     * offers.
     */
    async sendMessageWithImages({ history = [], systemPrompt = "", message = "", images = [] } = {}) {

        return withKeyPool("groq", async apiKey => {

            const visionModel = config.providers.groq.visionModel || "qwen/qwen3.8-27b";

            const userContent = [
                { type: "text", text: message },
                // Groq's vision models accept at most 3 images per request.
                ...images.slice(0, 3).map(image => ({ type: "image_url", image_url: { url: image.dataUrl } }))
            ];

            let response;

            try {

                response = await fetchWithTimeout(
                    "https://api.groq.com/openai/v1/chat/completions",
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            "Authorization": `Bearer ${apiKey}`
                        },
                        body: JSON.stringify({
                            model: visionModel,
                            messages: [
                                { role: "system", content: systemPrompt },
                                ...history,
                                { role: "user", content: userContent }
                            ]
                        })
                    },
                    30000
                );

            } catch (error) {

                if (error.code === "TIMEOUT") throw new ProviderError("Groq zaman aşımına uğradı.", "TIMEOUT");

                throw new ProviderError("Groq bağlantısı başarısız.", "NETWORK");
            }

            if (!response.ok) {

                const failure = await errorFromResponse(response, "Groq");

                failure.message += ` — visionModel (${visionModel}) artık geçerli olmayabilir.`;

                throw failure;
            }

            const data = await response.json();

            const text = data?.choices?.[0]?.message?.content;

            if (!text) throw new ProviderError("Groq boş yanıt döndürdü.", "SERVER");

            return text;
        });
    }
}

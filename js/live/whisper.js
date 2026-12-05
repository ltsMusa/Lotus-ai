/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: Groq Whisper ile sesi yazıya çevirir
 * ==========================================================
 * Used where the browser has no speech recognizer of its own (Android's
 * WebView, Firefox). The recording (a small 16 kHz WAV, js/live/pcm.js)
 * goes to Groq's OpenAI-compatible transcription endpoint with one of
 * the user's own Groq keys, picked and rested by the key pool like every
 * other Groq request. Nothing is kept: the audio is sent once and dropped.
 * ==========================================================
 */

import { withKeyPool } from "../keyPool.js";
import { fetchWithTimeout } from "../utils.js";
import { ProviderError, errorFromResponse } from "../providers/providerError.js";
import { WHISPER_MODEL, cleanTranscript } from "./transcript.js";

export const TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

/**
 * @param {Uint8Array} wavBytes
 * @param {{ language?: string, timeoutMs?: number }} [options]  language: "tr-TR" or "tr"
 * @returns {Promise<string>} the text ("" when nothing real was said)
 */
export async function transcribeWav(wavBytes, { language = "tr", timeoutMs = 20000 } = {}) {

    const code = String(language).split("-")[0].toLowerCase();

    return withKeyPool("groq", async apiKey => {

        const form = new FormData();

        form.append("file", new Blob([wavBytes], { type: "audio/wav" }), "ses.wav");
        form.append("model", WHISPER_MODEL);
        form.append("response_format", "verbose_json");
        form.append("temperature", "0");

        if (code) form.append("language", code);

        let response;

        try {

            response = await fetchWithTimeout(TRANSCRIBE_URL, {
                method: "POST",
                headers: { Authorization: `Bearer ${apiKey}` },
                body: form
            }, timeoutMs);

        } catch (error) {

            if (error?.code === "TIMEOUT") throw new ProviderError("Groq zaman aşımına uğradı.", "TIMEOUT");

            throw new ProviderError("Groq bağlantısı başarısız.", "NETWORK");
        }

        if (!response.ok) throw await errorFromResponse(response, "Groq");

        return cleanTranscript(await response.json());
    });
}

/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: yazıya çevirme kuralları
 * ==========================================================
 * Pure decisions around speech-to-text:
 *
 *   • chooseEngine(): which listener to use on this device
 *   • cleanTranscript(): Whisper writes things like "Altyazı M.K." when
 *     it is given silence or noise; those must never reach the chat as if
 *     the person had said them
 *   • whisperError(): a friendly Turkish line for each way it can fail
 *
 * tests/live.test.mjs covers it.
 * ==========================================================
 */

export const WHISPER_MODEL = "whisper-large-v3-turbo";

/** Needs at least this much real signal in a recording to be worth sending. */
export const MIN_PEAK = 0.03;

/**
 * @param {{ recognizer: boolean, recorder: boolean, groqKey: boolean, native: boolean, preferred?: "auto"|"browser"|"whisper" }} env
 * @returns {{ engine: "browser"|"whisper"|"none", reason: string }}
 */
export function chooseEngine({ recognizer, recorder, groqKey, native, preferred = "auto" }) {

    const whisperOk = Boolean(recorder && groqKey);

    if (preferred === "whisper" && whisperOk) return { engine: "whisper", reason: "chosen" };

    if (preferred === "browser" && recognizer) return { engine: "browser", reason: "chosen" };

    // Android's WebView does not ship a dependable recognizer: prefer Whisper when a key exists.
    if (native && whisperOk) return { engine: "whisper", reason: "native" };

    if (recognizer) return { engine: "browser", reason: "recognizer" };

    if (whisperOk) return { engine: "whisper", reason: "no-recognizer" };

    if (recorder && !groqKey) return { engine: "none", reason: "need-key" };

    return { engine: "none", reason: "unsupported" };
}

/** Phrases Whisper makes up from silence (credits of subtitle files and channels). Never a real request. */
const INVENTED = [
    /altyaz[ıi]/,
    /amara\.org/,
    /abone ol/,
    /izlediğiniz için/,
    /izlediğin için/,
    /thanks? for watching/,
    /subscribe/,
    /subtitles? by/,
    /www\.\S+/
];

/**
 * @param {{ text?: string, segments?: Array<{ text?: string, no_speech_prob?: number, avg_logprob?: number }> }} result
 *   Groq's verbose_json answer (or just { text })
 * @returns {string} the cleaned text, "" when nothing real was said
 */
export function cleanTranscript(result) {

    const segments = Array.isArray(result?.segments) ? result.segments : [];

    let text;

    if (segments.length) {

        // Whisper's own rule of thumb: a segment it thinks is silence AND is unsure about is invented.
        text = segments
            .filter(segment => !(Number(segment.no_speech_prob) > 0.6 || Number(segment.avg_logprob) < -1.2))
            .map(segment => String(segment.text ?? ""))
            .join(" ");

    } else {

        text = String(result?.text ?? "");
    }

    text = text.replace(/\s+/g, " ").trim();

    if (!/[\p{L}\p{N}]{2,}/u.test(text)) return "";

    // (Turkish lower-casing: "İzlediğiniz" must become "izlediğiniz")
    const lower = text.toLocaleLowerCase("tr");

    if (INVENTED.some(pattern => pattern.test(lower))) return "";

    // The same short phrase over and over ("Evet. Evet. Evet. Evet.") is a loop, not speech.
    const words = text.toLocaleLowerCase("tr").replace(/[^\p{L}\p{N}\s]/gu, "").split(/\s+/).filter(Boolean);

    if (words.length >= 6 && new Set(words).size <= 2) return "";

    return text;
}

/**
 * @param {{ code?: string, message?: string }} error  a ProviderError
 */
export function whisperError(error) {

    switch (error?.code) {

        case "NO_KEY": return "Sesi yazıya çevirmek için bir Groq anahtarı gerekiyor.";
        case "AUTH": return "Groq anahtarın ses tanımayı kabul etmedi. Anahtarını kontrol et.";
        case "RATE_LIMIT": return "Groq’un ses tanıma limiti şu an doldu. Biraz sonra tekrar dene.";
        case "TIMEOUT": return "Ses yazıya çevrilirken zaman aşımı oldu.";
        case "NETWORK": return "İnternet bağlantısı yok gibi görünüyor.";
        default: return "Ses yazıya çevrilemedi.";
    }
}

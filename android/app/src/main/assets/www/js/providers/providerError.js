/**
 * Shared error type for all providers, so APIManager can decide
 * whether to fall back to the next provider (rate limit, auth,
 * network, timeout, server error) without parsing message strings.
 */
export class ProviderError extends Error {

    /**
     * @param {string} message
     * @param {string} [code]
     * @param {{ retryAfterMs?: number }} [extra]  how long the provider asked us to wait, when it said
     */
    constructor(message, code, extra = {}) {

        super(message);

        this.name = "ProviderError";

        // "RATE_LIMIT" | "AUTH" | "TIMEOUT" | "NETWORK" | "NO_KEY" | "SERVER" | "UNKNOWN"
        this.code = code || "UNKNOWN";

        const wait = Number(extra?.retryAfterMs);

        this.retryAfterMs = Number.isFinite(wait) && wait > 0 ? wait : 0;
    }
}

/** What an error body says when the key itself is the problem (Gemini answers a bad key with 400). */
const BAD_KEY_TEXT = /API_KEY_INVALID|API key not valid|invalid api key|incorrect api key|invalid_api_key/i;

/**
 * @param {number} status
 * @param {string} [bodyText]  the raw error body, when it was read (only needed to tell a 400 "bad key" from other 400s)
 */
export function classifyHttpStatus(status, bodyText = "") {

    if (status === 401 || status === 403) return "AUTH";

    if (status === 400 && BAD_KEY_TEXT.test(String(bodyText ?? ""))) return "AUTH";

    if (status === 404) return "NOT_FOUND";

    // 402: out of credit (OpenRouter, Jina) · 432/433: Tavily's plan limit — all of them "quota"
    if (status === 429 || status === 402 || status === 432 || status === 433) return "RATE_LIMIT";

    if (status >= 500) return "SERVER";

    return "UNKNOWN";
}

/** The provider's "Retry-After" (seconds, or a date) in milliseconds — 0 when absent or unreadable. */
export function retryAfterMs(headers, now = Date.now()) {

    let value = "";

    try { value = String(headers?.get?.("retry-after") ?? "").trim(); } catch { return 0; }

    if (!value) return 0;

    if (/^\d+(\.\d+)?$/.test(value)) return Math.round(Number(value) * 1000);

    const date = Date.parse(value);

    return Number.isFinite(date) && date > now ? date - now : 0;
}

/**
 * Builds the error for a non-OK provider response ("Groq hatası (429)").
 * Reads the body only to recognise a rejected key; the message stays short.
 * Usage: `if (!response.ok) throw await errorFromResponse(response, "Groq");`
 */
export async function errorFromResponse(response, label) {

    let bodyText = "";

    if (response.status === 400) {

        try { bodyText = await response.text(); } catch { /* unreadable body is fine */ }
    }

    return new ProviderError(
        `${label} hatası (${response.status})`,
        classifyHttpStatus(response.status, bodyText),
        { retryAfterMs: retryAfterMs(response.headers) }
    );
}

/**
 * ==========================================================
 * Lotus AI - Derin araştırma: sohbete bağlantı
 * ==========================================================
 * Joins the engine (js/research/researchEngine.js) to the real world: the model for planning and
 * reflecting, the web search layer, the page reader, and the progress card in the chat.
 * chat.js calls `researchForChat()` for a message that starts with "🔬 Derin araştırma" and gets back
 * the dossier to hand to the model plus the sources to list under its report.
 * ==========================================================
 */

import { searchStructured } from "../webSearch.js";
import { fetchPageText } from "../webAnalyze.js";
import { todayText } from "../prompts/systemPrompt.js";
import { runResearch } from "./researchEngine.js";
import { createResearchCard } from "./researchCard.js";

/** Pages are read whole (the passages that matter are picked later); more than this is only noise. */
const PAGE_CHARS = 40_000;

/**
 * @param {object} options
 * @param {string} options.topic
 * @param {string} options.depth
 * @param {{ completeOnce: Function }} options.apiManager
 * @param {AbortController} options.controller   the chat's Stop button
 * @param {HTMLElement} options.container        where the card goes (the chat)
 * @param {() => boolean} options.isStale        the user left this conversation
 * @returns {Promise<{ text: string, used: object[], stats: object, card: object }>}
 *   throws an error with code "ABORTED" when Stop was pressed (the card is already removed then)
 */
export async function researchForChat({ topic, depth, apiManager, controller, container, isStale = () => false }) {

    const card = createResearchCard(container, { depth, topic });

    const deps = {

        complete: (system, user) => apiManager.completeOnce(system, user, { controller, timeoutMs: 25_000 }),

        search: query => searchStructured(query, controller),

        read: async (url, signal, timeoutMs) => (await fetchPageText(url, { signal: signal ?? controller.signal, maxChars: PAGE_CHARS, timeoutMs })).text
    };

    try {

        const outcome = await runResearch({
            topic,
            depth,
            deps,
            signal: controller.signal,
            today: todayText(),
            onEvent: event => { if (!isStale()) card.update(event); }
        });

        if (isStale()) {

            card.remove();

            throw Object.assign(new Error("stale"), { code: "STALE" });
        }

        if (!outcome.used.length) card.remove();

        return { ...outcome, card };

    } catch (error) {

        card.remove();

        // Stop pressed: searchStructured reports it as userAborted, the engine as ABORTED
        if (error?.userAborted) throw Object.assign(new Error("stopped"), { code: "ABORTED" });

        throw error;
    }
}

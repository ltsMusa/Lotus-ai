/**
 * ==========================================================
 * Lotus AI - Derin araştırma: motor
 * ==========================================================
 * Runs the plan → search → read → reflect cycle of js/research/researchPolicy.js.
 *
 * Everything outside is handed in (`deps`), so tests/research.test.mjs runs the whole
 * thing with fakes — no network, no model:
 *
 *   deps.complete(system, user)  → Promise<string|null>   one quick model answer
 *   deps.search(query)           → Promise<{ provider, results[] }>
 *   deps.read(url, signal)       → Promise<string>        the page as text
 *
 * `onEvent` hears what happens, for the progress card:
 *   { type: "plan", queries }               { type: "round", round, rounds }
 *   { type: "search", query, found, ok }    { type: "read", url, host, title, ok }
 *   { type: "reflect", enough, queries }    { type: "done", stats, sources }
 *
 * A dead search or a page that does not open never stops a research: it is skipped. Only
 * the user's Stop (signal) ends it early with an `ABORTED` error.
 * ==========================================================
 */

import {
    depthOf, planPrompt, reflectPrompt, parsePlan, parseReflection, fallbackQueries, uniqueQueries,
    createSourceBook, keywords, excerpt, pageTitle, digestOf, buildDossier
} from "./researchPolicy.js";

const SEARCH_PARALLEL = 3;
const READ_PARALLEL = 3;
const READ_TIMEOUT_MS = 14_000;
const MIN_READABLE = 200; // a "page" shorter than this is an error message or an empty shell

const aborted = () => Object.assign(new Error("stopped"), { code: "ABORTED" });

/** Runs `worker` over `items`, at most `limit` at a time; a failed item is reported as { error }. */
async function mapLimited(items, limit, worker) {

    const results = new Array(items.length);

    let next = 0;

    const lane = async () => {

        while (next < items.length) {

            const index = next++;

            try { results[index] = { value: await worker(items[index], index) }; } catch (error) { results[index] = { error }; }
        }
    };

    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));

    return results;
}

/**
 * @param {object} options
 * @param {string} options.topic
 * @param {string} [options.depth]           "quick" | "standard" | "deep"
 * @param {object} options.deps
 * @param {(event: object) => void} [options.onEvent]
 * @param {AbortSignal} [options.signal]
 * @param {() => number} [options.now]
 * @param {string} [options.today]           the date as text, for the prompts
 */
export async function runResearch({ topic, depth: depthKey, deps, onEvent = () => {}, signal = null, now = Date.now, today = "" }) {

    const depth = depthOf(depthKey);

    const startedAt = now();

    const overtime = () => now() - startedAt > depth.timeMs;

    const check = () => { if (signal?.aborted) throw aborted(); };

    const book = createSourceBook();

    const searched = [];   // every query that was run, in order
    const stats = { queries: 0, pages: 0, failedPages: 0, rounds: 0 };

    // ---- 1. plan
    check();

    let queries = [];

    try {

        const prompt = planPrompt(topic, depth, today);

        queries = parsePlan(await deps.complete(prompt.system, prompt.user), depth.queries);

    } catch (error) {

        if (error?.code === "ABORTED") throw error;
    }

    if (!queries.length) queries = fallbackQueries(topic, depth.queries);

    onEvent({ type: "plan", queries: [...queries] });

    // ---- rounds
    for (let round = 1; round <= depth.rounds && queries.length; round += 1) {

        check();

        stats.rounds = round;

        onEvent({ type: "round", round, rounds: depth.rounds });

        // ---- 2. search
        // (each result is taken in the moment it arrives, so the card can show it live)
        const outcomes = await mapLimited(queries, SEARCH_PARALLEL, async query => {

            check();

            let found;

            try {

                found = await deps.search(query);

            } catch (error) {

                if (error?.code === "ABORTED" || error?.userAborted) throw aborted();

                onEvent({ type: "search", query, found: 0, fresh: 0, ok: false, provider: "" });

                return null;
            }

            const results = found?.results ?? [];

            const fresh = book.add(results, query);

            onEvent({ type: "search", query, found: results.length, fresh, ok: true, provider: found?.provider ?? "" });

            return found;
        });

        check();

        outcomes.forEach((outcome, index) => {

            const query = queries[index];

            searched.push(query);

            stats.queries += 1;

            if (outcome.error?.code === "ABORTED" || outcome.error?.userAborted) throw aborted();
        });

        // ---- 3. read
        if (!overtime()) {

            const quota = Math.max(0, Math.min(Math.ceil(depth.pages / depth.rounds), depth.pages - stats.pages - stats.failedPages));

            const picks = book.pick(quota);

            if (picks.length) onEvent({ type: "reading", pages: picks.map(source => ({ url: source.url, host: source.host, title: source.title })) });

            const readings = await mapLimited(picks, READ_PARALLEL, async source => {

                check();

                let text = "";

                let reason = "";

                try {

                    const raw = await deps.read(source.url, signal, READ_TIMEOUT_MS);

                    text = typeof raw === "string" ? raw : "";

                } catch (error) {

                    if (error?.code === "ABORTED") throw aborted();

                    reason = error?.message ?? "";
                }

                // the terms of the topic and of the queries that found this page
                const terms = keywords(`${topic} ${source.queries.join(" ")}`);

                const kept = text.length >= MIN_READABLE ? excerpt(text, terms, depth.perPage) : "";

                if (!kept) {

                    source.failed = true;

                    stats.failedPages += 1;

                    onEvent({ type: "read", url: source.url, host: source.host, title: source.title, ok: false, reason: reason || "Sayfada okunabilir metin yok." });

                    return;
                }

                source.read = true;
                source.excerpt = kept;

                const title = pageTitle(text);

                if (title && (!source.title || source.title === source.host)) source.title = title;

                stats.pages += 1;

                onEvent({ type: "read", url: source.url, host: source.host, title: source.title, ok: true, reason: "" });
            });

            readings.forEach(reading => { if (reading.error?.code === "ABORTED") throw aborted(); });

            check();
        }

        // ---- 4. reflect
        if (round >= depth.rounds || overtime() || stats.pages + stats.failedPages >= depth.pages) break;

        check();

        let next = { enough: true, queries: [] };

        try {

            const digest = digestOf(book.all);

            if (digest) {

                const prompt = reflectPrompt(topic, digest, depth, today, searched);

                next = parseReflection(await deps.complete(prompt.system, prompt.user), { max: depth.followups, seen: searched });
            }

        } catch (error) {

            if (error?.code === "ABORTED") throw error;
        }

        onEvent({ type: "reflect", enough: next.enough, queries: [...next.queries] });

        queries = uniqueQueries(next.queries, { max: depth.followups, seen: searched });
    }

    // ---- 5. what the writer gets
    const sources = book.all;

    const dossier = buildDossier({ topic, sources, depth, today, stats });

    onEvent({ type: "done", stats: { ...stats }, used: dossier.used.length });

    return {
        text: dossier.used.length ? dossier.text : "",
        used: dossier.used,
        stats: { ...stats },
        sourcesFound: sources.length
    };
}

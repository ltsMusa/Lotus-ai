/**
 * ==========================================================
 * Lotus AI - Derin araştırma: ilerleme kartı
 * ==========================================================
 * While the research runs the chat shows a card that fills up live:
 * the queries, the pages being opened (with a tick or a cross), a
 * progress bar and a clock. When the report starts the card folds
 * into a one-line "Araştırma izi" that can be opened again.
 *
 * `reduceCard()` is the pure part (events → what the card shows) and is
 * covered by tests/research.test.mjs; the rest only paints it.
 * ==========================================================
 */

import { escapeHtml, icon } from "../utils.js";
import { depthOf } from "./researchPolicy.js";

/** The state a card starts from. */
export function initialCard(depthKey) {

    const depth = depthOf(depthKey);

    return { depth: depth.key, rounds: depth.rounds, round: 0, stage: "plan", lines: [], searchesDone: 0, searchesTotal: 0, readsDone: 0, readsTotal: 0, progress: 0.03, summary: null };
}

const MAX_LINES = 40;

/** Pure: one engine event in, the next card state out. Never changes its input. */
export function reduceCard(state, event) {

    const next = { ...state, lines: state.lines.map(line => ({ ...line })) };

    const add = line => { next.lines.push(line); if (next.lines.length > MAX_LINES) next.lines.shift(); };

    const find = (kind, key) => next.lines.find(line => line.kind === kind && line.key === key);

    switch (event.type) {

        case "plan":

            next.stage = "search";
            next.searchesTotal += event.queries.length;

            for (const query of event.queries) add({ kind: "search", key: query, text: query, status: "run", note: "" });

            break;

        case "round":

            next.round = event.round;
            next.rounds = event.rounds;
            next.stage = "search";

            break;

        case "search": {

            const line = find("search", event.query) ?? (add({ kind: "search", key: event.query, text: event.query, status: "run", note: "" }), find("search", event.query));

            line.status = event.ok && event.found > 0 ? "done" : "fail";
            line.note = !event.ok ? "arama yapılamadı" : event.found ? `${event.found} sonuç` : "sonuç yok";

            next.searchesDone += 1;

            break;
        }

        case "reading":

            next.stage = "read";
            next.readsTotal += event.pages.length;

            for (const page of event.pages) add({ kind: "read", key: page.url, text: page.title || page.host, host: page.host, status: "run", note: page.host });

            break;

        case "read": {

            const line = find("read", event.url);

            if (line) {

                line.status = event.ok ? "done" : "fail";
                line.note = event.ok ? event.host : "açılamadı";

                if (event.ok && event.title) line.text = event.title;
            }

            next.readsDone += 1;

            break;
        }

        case "reflect":

            next.stage = "reflect";

            add({
                kind: "reflect",
                key: `reflect-${next.round}`,
                text: event.enough ? "Eksik görünmüyor, rapora geçiliyor" : `Eksik yönler için ${event.queries.length} yeni arama`,
                status: "done",
                note: ""
            });

            if (!event.enough) {

                next.searchesTotal += event.queries.length;

                for (const query of event.queries) add({ kind: "search", key: query, text: query, status: "run", note: "" });
            }

            break;

        case "done":

            next.stage = "write";
            next.summary = event.stats;
            next.progress = 0.94;

            return next;

        default:

            return next;
    }

    // Rough progress: the rounds share the work, inside one the search counts a third and the reading two thirds.
    const share = 1 / Math.max(1, next.rounds);

    const inRound = Math.min(1, (next.searchesTotal ? (next.searchesDone / next.searchesTotal) * 0.35 : 0) + (next.readsTotal ? (next.readsDone / next.readsTotal) * 0.65 : 0));

    const raw = 0.04 + 0.88 * Math.min(1, (Math.max(0, next.round - 1) + inRound) * share);

    next.progress = Math.max(state.progress, Math.min(0.92, raw));

    return next;
}

const STAGE_LABEL = {
    plan: "Konu araştırma sorgularına bölünüyor…",
    search: "Web'de aranıyor…",
    read: "Sayfalar okunuyor…",
    reflect: "Eksik yönler değerlendiriliyor…",
    write: "Rapor yazılıyor…"
};

const clock = ms => {

    const seconds = Math.max(0, Math.round(ms / 1000));

    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * Appends the card to `container` and returns a handle.
 *   update(event)   feed it an engine event
 *   finish(note)    fold it into the "Araştırma izi" line (the report is on its way)
 *   remove()        take it away (stopped / nothing found)
 */
export function createResearchCard(container, { depth = "standard", topic = "" } = {}) {

    const label = depthOf(depth).label;

    const element = document.createElement("div");

    element.className = "message ai-message research-message";

    element.setAttribute("role", "status");

    element.innerHTML = `
        <div class="message-content">
            <details class="research-card" open>
                <summary>
                    <span class="rc-icon">${icon("flask")}</span>
                    <span class="rc-title"><strong>Derin araştırma</strong><small>${escapeHtml(label)} · <span data-rc="stage"></span></small></span>
                    <span class="rc-clock" data-rc="clock">0:00</span>
                </summary>
                <div class="rc-bar" aria-hidden="true"><i data-rc="bar"></i></div>
                <ul class="rc-lines" data-rc="lines"></ul>
            </details>
        </div>
    `;

    container.appendChild(element);

    const $ = name => element.querySelector(`[data-rc="${name}"]`);

    const started = Date.now();

    let state = initialCard(depth);

    let timer = null;

    let closed = false;

    const paint = () => {

        $("stage").textContent = closed ? "tamamlandı" : STAGE_LABEL[state.stage];

        $("bar").style.width = `${Math.round(state.progress * 100)}%`;

        const list = $("lines");

        list.innerHTML = state.lines.map(line => `
            <li class="rc-line is-${line.status}" data-kind="${line.kind}">
                <span class="rc-mark" aria-hidden="true"></span>
                <span class="rc-text">${escapeHtml(line.text)}</span>
                ${line.note ? `<span class="rc-note">${escapeHtml(line.note)}</span>` : ""}
            </li>`).join("");

        list.scrollTop = list.scrollHeight;
    };

    const tick = () => { $("clock").textContent = clock(Date.now() - started); };

    timer = setInterval(tick, 1000);

    paint();

    return {

        element,

        get state() { return state; },

        update(event) {

            if (closed) return;

            state = reduceCard(state, event);

            paint();
        },

        /** The report starts: stop the clock, fold the card. */
        finish() {

            if (closed) return;

            closed = true;

            clearInterval(timer);

            tick();

            state = { ...state, progress: 1 };

            paint();

            element.classList.add("is-done");

            const details = element.querySelector("details");

            details.open = false;

            const stats = state.summary ?? {};

            $("stage").textContent = `${stats.queries ?? state.searchesDone} arama · ${stats.pages ?? state.readsDone} sayfa`;
        },

        remove() {

            clearInterval(timer);

            closed = true;

            element.remove();
        }
    };
}

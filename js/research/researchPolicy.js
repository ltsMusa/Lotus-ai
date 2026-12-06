/**
 * ==========================================================
 * Lotus AI - Derin araştırma: kurallar (saf mantık)
 * ==========================================================
 * No DOM, no network: tests/research.test.mjs covers everything here.
 * js/research/researchEngine.js does the talking, this file decides.
 *
 * A normal answer with web search reads ONE round of search snippets.
 * A deep research works like a person does:
 *
 *   1. PLAN     the question is split into a few short search queries
 *   2. SEARCH   every query is searched, results are merged (the same
 *               page found by several queries counts for more)
 *   3. READ     the best pages are opened and the passages that matter
 *               are picked (not the whole page: a model has limited room)
 *   4. REFLECT  "what is still missing?" → a second, targeted round
 *   5. WRITE    one report with numbered sources [1] [2]; the source
 *               list at the end is built HERE from what was really read,
 *               so a link is never invented by the model
 * ==========================================================
 */

import { foldForSearch } from "../searchPolicy.js";

// ----------------------------------------------------------
// Depth
// ----------------------------------------------------------

/**
 * How much work one research does.
 *   rounds     search → read → reflect cycles at most
 *   queries    queries in the first round
 *   followups  extra queries per later round
 *   pages      pages opened in all
 *   perPage    characters kept from one page
 *   budget     characters of source material handed to the model in all
 *   timeMs     after this the research stops reading and writes with what it has
 */
export const DEPTHS = {
    quick: { key: "quick", label: "Hızlı", hint: "Tek tur, 4 sayfa", rounds: 1, queries: 3, followups: 0, pages: 4, perPage: 2200, budget: 9000, timeMs: 45_000 },
    standard: { key: "standard", label: "Standart", hint: "İki tur, 8 sayfa", rounds: 2, queries: 4, followups: 2, pages: 8, perPage: 1800, budget: 14_000, timeMs: 90_000 },
    deep: { key: "deep", label: "Kapsamlı", hint: "Üç tur, 12 sayfa", rounds: 3, queries: 5, followups: 3, pages: 12, perPage: 1600, budget: 20_000, timeMs: 150_000 }
};

export const DEFAULT_DEPTH = "standard";

export function depthOf(key) {

    return DEPTHS[key] ?? DEPTHS[DEFAULT_DEPTH];
}

// ----------------------------------------------------------
// The chat message that starts a research
// ----------------------------------------------------------

const MESSAGE_PATTERN = /^🔬\s*Derin araştırma(?:\s*\((Hızlı|Standart|Kapsamlı)\))?\s*:\s*([\s\S]+)$/u;

/** "🔬 Derin araştırma (Hızlı): konu" — what the user sees in the chat. */
export function researchMessage(topic, depthKey = DEFAULT_DEPTH) {

    const clean = String(topic ?? "").replace(/\s+/g, " ").trim();

    const depth = depthOf(depthKey);

    return depth.key === DEFAULT_DEPTH ? `🔬 Derin araştırma: ${clean}` : `🔬 Derin araştırma (${depth.label}): ${clean}`;
}

/** { topic, depth } when the message is a research request, otherwise null. */
export function parseResearchMessage(content) {

    if (typeof content !== "string") return null;

    const match = content.trim().match(MESSAGE_PATTERN);

    if (!match) return null;

    // A template left unfilled ("{konu}") is not a topic.
    const topic = match[2].replace(/\s+/g, " ").trim();

    if (topic.length < 3 || /^\{[^}]*\}$/.test(topic)) return null;

    const depth = Object.values(DEPTHS).find(item => item.label === match[1]) ?? DEPTHS[DEFAULT_DEPTH];

    return { topic: topic.slice(0, 600), depth: depth.key };
}

// ----------------------------------------------------------
// Model answers that are JSON (or nearly)
// ----------------------------------------------------------

/** The first JSON value in a model answer, even inside a code fence or with chatter around it. */
export function extractJson(text) {

    const raw = String(text ?? "").replace(/```(?:json)?/gi, " ");

    // Whichever opens first goes first: `[{"a":1},{"a":2}]` is a list, not its first object.
    const pairs = [["{", "}"], ["[", "]"]].sort((a, b) => (raw.indexOf(a[0]) + 1 || Infinity) - (raw.indexOf(b[0]) + 1 || Infinity));

    for (const [open, close] of pairs) {

        const start = raw.indexOf(open);

        if (start === -1) continue;

        // The longest slice that parses: walk the closing brackets from the end.
        for (let end = raw.lastIndexOf(close); end > start; end = raw.lastIndexOf(close, end - 1)) {

            try {

                return JSON.parse(raw.slice(start, end + 1));

            } catch { /* try a shorter slice */ }
        }
    }

    return null;
}

/** One clean search query, or "" (too short, a sentence of chatter, a URL). */
export function cleanQuery(value) {

    const text = String(typeof value === "object" && value ? (value.q ?? value.query ?? "") : value ?? "")
        .replace(/^[\s\-–•*\d.)]+/, "")
        .replace(/["“”„«»]/g, "")
        .replace(/\s+/g, " ")
        .trim();

    if (text.length < 3 || /^https?:\/\//i.test(text)) return "";

    return text.slice(0, 120);
}

/** Queries without repeats (case and accents ignored), without any already `seen`. */
export function uniqueQueries(list, { max = 5, seen = [] } = {}) {

    const known = new Set(seen.map(foldForSearch));

    const out = [];

    for (const item of Array.isArray(list) ? list : []) {

        const query = cleanQuery(item);

        if (!query) continue;

        const key = foldForSearch(query);

        if (known.has(key)) continue;

        known.add(key);

        out.push(query);

        if (out.length >= max) break;
    }

    return out;
}

/** The queries of a plan answer ({"queries":[…]} or a plain array); [] when it makes no sense. */
export function parsePlan(text, max = 5) {

    const data = extractJson(text);

    const list = Array.isArray(data) ? data : data?.queries ?? data?.sorgular ?? [];

    return uniqueQueries(list, { max });
}

/** Used when the model gave no usable plan: the topic itself plus a few angles. */
export function fallbackQueries(topic, max = 4) {

    const base = cleanQuery(topic).slice(0, 100);

    if (!base) return [];

    return uniqueQueries([base, `${base} nedir son gelişmeler`, `${base} analiz inceleme`, `${base} karşılaştırma artıları eksileri`, `${base} explained`], { max });
}

/** { enough, queries } from a reflection answer; unusable answers count as "enough" (never loop on garbage). */
export function parseReflection(text, { max = 3, seen = [] } = {}) {

    const data = extractJson(text);

    if (!data || Array.isArray(data)) return { enough: true, queries: [] };

    const said = data.enough ?? data.yeterli;

    // An explicit "enough" ends it, whatever else was written.
    if (said === true || said === "true" || said === "evet") return { enough: true, queries: [] };

    const queries = uniqueQueries(data.queries ?? data.sorgular ?? [], { max, seen });

    // "Not enough" without a usable new query leaves nothing to do.
    return { enough: !queries.length, queries };
}

// ----------------------------------------------------------
// Prompts
// ----------------------------------------------------------

export function planPrompt(topic, depth, today) {

    return {
        system:
            "Sen bir araştırma asistanısın. Kullanıcının konusunu web'de araştırmak için kısa arama sorguları üretirsin. " +
            "Yalnızca JSON döndür, başka hiçbir şey yazma.",
        user:
            `Bugün: ${today}\nKonu: ${topic}\n\n` +
            `Bu konuyu farklı yönlerden araştırmak için en fazla ${depth.queries} arama sorgusu yaz. Kurallar:\n` +
            "- Her sorgu 3-8 kelimelik anahtar kelime olsun; tırnak, soru cümlesi, açıklama yok.\n" +
            "- Sorgular birbirinden farklı yönleri kapsasın (tanım, güncel durum, sayılar, karşıt görüş, uzman değerlendirmesi gibi).\n" +
            "- Konu Türkiye'ye özgü değilse en az bir sorguyu İngilizce yaz; kaynaklar çok daha zengindir.\n" +
            '- Biçim: {"queries":["…","…"]}'
    };
}

export function reflectPrompt(topic, digest, depth, today, seen) {

    return {
        system:
            "Sen titiz bir araştırma editörüsün. Toplanan notlara bakıp konunun yeterince aydınlanıp aydınlanmadığına karar verirsin. " +
            "Yalnızca JSON döndür, başka hiçbir şey yazma.",
        user:
            `Bugün: ${today}\nKonu: ${topic}\n\nŞimdiye kadar okunanlar:\n${digest}\n\n` +
            `Daha önce aranan sorgular: ${seen.join(" | ")}\n\n` +
            "Önemli bir yön, sayı, karşıt görüş ya da güncel gelişme eksik mi? Eksikse BU sorgulardan farklı, " +
            `en fazla ${depth.followups} yeni arama sorgusu yaz (3-8 kelime). Yeterliyse boş liste ver.\n` +
            'Biçim: {"enough":true,"queries":[]} ya da {"enough":false,"queries":["…"]}'
    };
}

// ----------------------------------------------------------
// Addresses and sources
// ----------------------------------------------------------

const TRACKING = /^(utm_|fbclid|gclid|mc_|ref$|ref_|igshid|yclid|_ga|spm)/i;

/** The same page under any of its addresses gets the same key; null for something that is not a web page. */
export function urlKey(url) {

    let parsed;

    try { parsed = new URL(String(url ?? "").trim()); } catch { return null; }

    if (!/^https?:$/.test(parsed.protocol)) return null;

    const host = parsed.hostname.toLowerCase().replace(/^(www|m|amp)\./, "");

    const params = [...parsed.searchParams.entries()].filter(([name]) => !TRACKING.test(name)).sort(([a], [b]) => a.localeCompare(b));

    const query = params.map(([name, value]) => `${name}=${value}`).join("&");

    const path = parsed.pathname.replace(/\/+$/, "") || "";

    return `${host}${path}${query ? `?${query}` : ""}`;
}

export function hostOf(url) {

    try { return new URL(url).hostname.replace(/^www\./i, ""); } catch { return ""; }
}

/** Sites that need a login or only return scripts: reading them gets nothing. */
const UNREADABLE_HOSTS = /(^|\.)(facebook|instagram|twitter|x|tiktok|linkedin|pinterest|reddit|youtube|youtu|t)\.(com|be|co)$/i;

const UNREADABLE_FILES = /\.(zip|rar|7z|exe|apk|dmg|mp3|mp4|avi|mkv|mov|jpe?g|png|gif|webp|svg|xlsx?|pptx?|docx?)(\?|$)/i;

export function isReadable(url) {

    if (!urlKey(url)) return false;

    if (UNREADABLE_HOSTS.test(hostOf(url))) return false;

    return !UNREADABLE_FILES.test(String(url));
}

/**
 * All the pages found so far. The same page from several queries is ONE entry
 * that is worth more; the order of first sight is kept.
 */
export function createSourceBook() {

    const byKey = new Map();

    return {

        /**
         * @param {{ title?: string, url?: string, snippet?: string, date?: string }[]} results in the search engine's order
         * @returns {number} how many were new
         */
        add(results, query = "") {

            let fresh = 0;

            (Array.isArray(results) ? results : []).forEach((item, rank) => {

                const key = urlKey(item?.url);

                if (!key) return;

                const known = byKey.get(key);

                if (known) {

                    known.hits += 1;
                    known.bestRank = Math.min(known.bestRank, rank);

                    if (!known.snippet && item.snippet) known.snippet = String(item.snippet);

                    if (query && !known.queries.includes(query)) known.queries.push(query);

                    return;
                }

                fresh += 1;

                byKey.set(key, {
                    key,
                    url: String(item.url).trim(),
                    title: String(item.title || hostOf(item.url) || "Kaynak").replace(/\s+/g, " ").trim(),
                    snippet: String(item.snippet ?? "").replace(/\s+/g, " ").trim(),
                    date: String(item.date ?? "").trim(),
                    host: hostOf(item.url),
                    hits: 1,
                    bestRank: rank,
                    queries: query ? [query] : [],
                    excerpt: "",
                    read: false,
                    failed: false
                });
            });

            return fresh;
        },

        /** The next pages worth opening: not yet tried, readable, at most two per site, best first. */
        pick(count) {

            const perHost = new Map();

            for (const source of byKey.values()) if (source.read) perHost.set(source.host, (perHost.get(source.host) ?? 0) + 1);

            const score = source => source.hits * 3 + 2 / (1 + source.bestRank) + (source.snippet ? 0.5 : 0);

            const picked = [];

            const candidates = [...byKey.values()].filter(source => !source.read && !source.failed && isReadable(source.url)).sort((a, b) => score(b) - score(a));

            for (const source of candidates) {

                if (picked.length >= count) break;

                if ((perHost.get(source.host) ?? 0) >= 2) continue;

                perHost.set(source.host, (perHost.get(source.host) ?? 0) + 1);

                picked.push(source);
            }

            return picked;
        },

        get(url) { return byKey.get(urlKey(url)) ?? null; },

        get all() { return [...byKey.values()]; },

        get size() { return byKey.size; }
    };
}

// ----------------------------------------------------------
// Pulling the useful passages out of a page
// ----------------------------------------------------------

const STOPWORDS = new Set((
    "ve veya ile için gibi daha çok kadar bir bu şu o ne nasıl neden nedir mi mı mu mü ama fakat ancak ise de da " +
    "the and for with what how why are was were that this from about into over under between").split(" ").map(foldForSearch));

/** The words that tell a useful passage from filler, folded and without the little words. */
export function keywords(text, max = 16) {

    const words = foldForSearch(text).split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3 && !STOPWORDS.has(word));

    return [...new Set(words)].slice(0, max);
}

const BOILERPLATE = /çerez|cookie|gizlilik politikası|privacy policy|abone ol|subscribe|newsletter|©|all rights reserved|tüm hakları|kullanım koşulları|terms of (use|service)|reklam|advertisement|paylaş:|share on|giriş yap|sign in|log in|menü|skip to/i;

/** The article text of a page without the header lines, links, images and menus. */
export function cleanPage(raw) {

    let text = String(raw ?? "");

    // r.jina.ai starts with "Title: …\nURL Source: …\nMarkdown Content:"
    text = text.replace(/^(?:\s*(?:Title|URL Source|Published Time|Warning|Markdown Content):[^\n]*\n)+/i, "");

    return text
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)\]\((?:https?:)?[^)]*\)/g, "$1")
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/\n[ \t]+/g, "\n")
        .trim();
}

/** The title r.jina.ai put on top of the page, or "". */
export function pageTitle(raw) {

    return (String(raw ?? "").match(/^\s*Title:\s*([^\n]+)/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
}

/** Paragraph-sized pieces of a cleaned page: long ones are cut at sentence ends, menu-like lines dropped. */
export function passages(clean) {

    const out = [];

    for (const block of String(clean ?? "").split(/\n{2,}|\n(?=[#*\-•]|\d+\.)/)) {

        const text = block.replace(/\s+/g, " ").replace(/^[#*\-•\s]+/, "").trim();

        if (text.length < 45) continue;

        // a row of short items is a menu or a tag list, not prose
        if ((text.match(/[.!?…]/g) ?? []).length === 0 && text.length < 160) continue;

        if (BOILERPLATE.test(text) && text.length < 220) continue;

        if (text.length <= 650) { out.push(text); continue; }

        let piece = "";

        for (const sentence of text.split(/(?<=[.!?…])\s+/)) {

            if (piece && (piece + " " + sentence).length > 600) { out.push(piece); piece = sentence; } else piece = piece ? `${piece} ${sentence}` : sentence;
        }

        if (piece.length >= 45) out.push(piece);
    }

    return out;
}

/**
 * The passages of a page that matter for `terms`, in their original order, up to `maxChars`.
 * A page that says nothing about the terms still gives its opening (the lead is usually the summary).
 */
export function excerpt(raw, terms, maxChars) {

    const all = passages(cleanPage(raw));

    if (!all.length) return "";

    const stems = (terms ?? []).map(term => term.slice(0, Math.max(4, Math.min(term.length, 6))));

    const scored = all.map((text, index) => {

        const folded = foldForSearch(text);

        const hits = stems.reduce((sum, stem) => sum + (folded.includes(stem) ? 1 : 0), 0);

        const digits = /\d/.test(text) ? 0.4 : 0;

        const lead = index < 2 ? 1 : 0;

        return { text, index, hits, score: hits * 2 + digits + lead };
    });

    // A page with several passages about the topic does not need the ones that are not (a sports result in a sidebar).
    const onTopic = scored.filter(item => item.hits > 0);

    const pool = onTopic.length >= 2 ? onTopic : scored;

    const chosen = [];

    let used = 0;

    for (const item of [...pool].sort((a, b) => b.score - a.score || a.index - b.index)) {

        if (used >= maxChars) break;

        const room = maxChars - used;

        const text = item.text.length > room ? item.text.slice(0, Math.max(0, room)).replace(/\s+\S*$/, "") + "…" : item.text;

        if (text.length < 45) continue;

        chosen.push({ ...item, text });

        used += text.length + 1;
    }

    return chosen.sort((a, b) => a.index - b.index).map(item => item.text).join(" … ");
}

// ----------------------------------------------------------
// The dossier handed to the model, and the answer that comes back
// ----------------------------------------------------------

const clip = (text, max) => {

    const clean = String(text ?? "").replace(/\s+/g, " ").trim();

    return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean;
};

/**
 * The sources that go into the report, numbered from 1: pages that were read first (the best first),
 * then search snippets while there is room. Returns the numbered sources and the text for the model.
 */
export function buildDossier({ topic, sources, depth, today, stats = {} }) {

    const used = [];

    let size = 0;

    const entry = (source, number) => {

        const body = source.excerpt || source.snippet;

        const head = `[${number}] ${clip(source.title, 140)} — ${source.host}${source.date ? ` (${source.date})` : ""}`;

        return { head, body };
    };

    const rank = source => source.hits * 3 + 2 / (1 + source.bestRank);

    const ordered = [
        ...sources.filter(source => source.excerpt).sort((a, b) => rank(b) - rank(a)),
        ...sources.filter(source => !source.excerpt && source.snippet).sort((a, b) => rank(b) - rank(a))
    ];

    const lines = [];

    for (const source of ordered) {

        const number = used.length + 1;

        const { head, body } = entry(source, number);

        const room = depth.budget - size - head.length - 8;

        if (room < 250) break;

        const text = body.length > room ? `${body.slice(0, room).replace(/\s+\S*$/, "")}…` : body;

        lines.push(`${head}\n${text}`);

        size += head.length + text.length + 2;

        used.push({ ...source, number });

        if (used.length >= depth.pages + 6) break;
    }

    const read = used.filter(source => source.excerpt).length;

    const header =
        `DERİN ARAŞTIRMA DOSYASI\n\n` +
        `Bugün: ${today}\nAraştırılan konu: ${topic}\n` +
        `Çalışma: ${stats.queries ?? "?"} arama yapıldı, ${read} sayfa okundu; aşağıda ${used.length} numaralı kaynak var.\n\n` +
        "RAPOR KURALLARI\n" +
        "- Türkçe, düzenli bir araştırma raporu yaz: en üstte 2-3 cümlelik özet; sonra konuya uygun başlıklar altında bulgular; " +
        "sonra “Belirsizlikler ve çelişkiler”; en sonda kısa bir sonuç.\n" +
        "- Her önemli iddianın sonuna dayandığı kaynağın numarasını köşeli parantezle yaz: [1] ya da [2][4]. YALNIZCA aşağıdaki numaraları kullan.\n" +
        "- Rakamı, tarihi ve özel adı kaynakta geçtiği gibi aktar. Kaynaklar birbiriyle çelişiyorsa ikisini de yaz ve çelişkiyi açıkça söyle.\n" +
        "- Kaynaklarda olmayan bir bilgiyi kendi bilginden eklersen “(kaynaklarda yok, genel bilgi)” diye işaretle. Uydurma.\n" +
        "- Kaynaklar konuyu yeterince karşılamıyorsa bunu açıkça söyle; eksik bilgiyi tahminle doldurma.\n" +
        "- Kaynak listesi yazma, link verme: liste uygulama tarafından rapora eklenecek.\n\n" +
        "KAYNAKLAR\n\n";

    return { text: header + lines.join("\n\n"), used };
}

function mapOutsideCode(text, transform) {

    // fenced blocks and `inline code` stay exactly as written
    return String(text).split(/(```[\s\S]*?```|`[^`\n]*`)/g).map((part, index) => (index % 2 ? part : transform(part))).join("");
}

const CITATION = /\[(\d{1,2}(?:\s*[,;–-]\s*\d{1,2})*)\](?!\()/g;

function numbersOf(group) {

    const out = [];

    for (const part of group.split(/\s*[,;]\s*/)) {

        const range = part.match(/^(\d{1,2})\s*[–-]\s*(\d{1,2})$/);

        if (range && Number(range[2]) >= Number(range[1]) && Number(range[2]) - Number(range[1]) < 12) {

            for (let n = Number(range[1]); n <= Number(range[2]); n += 1) out.push(n);

        } else if (/^\d{1,2}$/.test(part)) {

            out.push(Number(part));
        }
    }

    return out;
}

/** The source numbers the report cites, in order of first use, and the ones that do not exist. */
export function citationsIn(text, used) {

    const have = new Set(used.map(source => source.number));

    const cited = [];
    const missing = [];

    mapOutsideCode(text, part => {

        for (const match of part.matchAll(CITATION)) {

            for (const number of numbersOf(match[1])) {

                const list = have.has(number) ? cited : missing;

                if (!list.includes(number)) list.push(number);
            }
        }

        return part;
    });

    return { cited, missing };
}

/** "[1]" → "[[1]](https://…)" so a number opens its source; numbers that do not exist stay as they are. */
export function linkCitations(text, used) {

    const byNumber = new Map(used.map(source => [source.number, source]));

    return mapOutsideCode(text, part => part.replace(CITATION, (whole, group) => {

        const numbers = numbersOf(group);

        if (!numbers.length || !numbers.every(number => byNumber.has(number))) return whole;

        return numbers.map(number => `[[${number}]](${byNumber.get(number).url})`).join("");
    }));
}

/** A model that wrote its own "Kaynaklar" list at the end gets it replaced by ours (its links may be made up). */
export function stripModelSources(text) {

    const body = String(text ?? "");

    const match = body.match(/\n+(?:#{1,4}\s*|\*\*\s*)(?:Kaynaklar|Kaynakça|Referanslar|Sources|References)\b[^\n]*(?:\n[\s\S]*)?$/i);

    if (!match || match.index < 200) return body;

    return body.slice(0, match.index).trimEnd();
}

const mdSafe = text => String(text ?? "").replace(/[\[\]]/g, " ").replace(/\s+/g, " ").trim();

/**
 * The finished answer: citations linked, the model's own list swapped for the real one, and a line
 * saying how much work stands behind it.
 */
export function withSources(text, used, stats = {}) {

    const body = stripModelSources(text);

    const { cited, missing } = citationsIn(body, used);

    const linked = linkCitations(body, used);

    // Nothing cited at all: list what was read, so the reader can still check.
    const shown = cited.length ? used.filter(source => cited.includes(source.number)) : used.filter(source => source.excerpt);

    const list = shown.map(source => `${source.number}. [${clip(mdSafe(source.title), 110)}](${source.url}) — ${source.host}`).join("\n");

    const read = used.filter(source => source.excerpt).length;

    const facts = [
        stats.queries ? `${stats.queries} arama` : "",
        `${read} sayfa okundu`,
        `${shown.length} kaynak ${cited.length ? "kullanıldı" : "tarandı"}`
    ].filter(Boolean).join(" · ");

    const warning = missing.length ? `\n\n_Not: Metindeki ${missing.map(n => `[${n}]`).join(", ")} numaralı atıflar kaynak listesinde yok; bu ifadeleri doğrulamadan kullanma._` : "";

    return `${linked.trimEnd()}${warning}\n\n---\n\n**Kaynaklar**\n\n${list || "_Okunabilir kaynak bulunamadı._"}\n\n_${facts}_`;
}

/** The few lines the "reflect" step reads: what each page said, shortened. */
export function digestOf(sources, perSource = 220, max = 14) {

    return sources
        .filter(source => source.excerpt)
        .slice(0, max)
        .map(source => `- ${clip(source.title, 90)} (${source.host}): ${clip(source.excerpt, perSource)}`)
        .join("\n");
}

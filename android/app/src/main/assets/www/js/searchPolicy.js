/**
 * ==========================================================
 * Lotus AI - Sohbet araması: kurallar (saf)
 * ==========================================================
 * Kenar çubuğundaki arama kutusunun nasıl eşleştirdiği:
 *
 *  - Büyük/küçük harf ve aksan fark etmez, Türkçe dahil: "ISIK", "ışık", "Işık"
 *    ve "isik" birbirini bulur; "istanbul" → "İstanbul". (Eskiden `toLowerCase()`
 *    kullanılıyordu: "I" → "i" olduğu için "Işık" araması "ışık"ı bulamıyordu.)
 *  - Birden çok kelime yazarsan hepsi (başlıkta ya da mesajlarda, sırası önemsiz) geçmeli.
 *  - Hesaptaki sohbetlerin listesinde mesaj metni yoktur; giriş yapılmışken arama için
 *    mesajlar bir kez indirilip burada katlanıp (fold) bellekte tutulur.
 *
 * Bu dosyada DOM ya da ağ yok: `node --test` ile denenir (tests/search.test.mjs).
 * ==========================================================
 */

export const SEARCH_LIMITS = {
    terms: 8,
    /** Messages read from the account for the in-memory index (newest first). */
    rows: 4000,
    /** Folded text kept in memory for the whole index. */
    chars: 6_000_000,
    /** ...and for one conversation. */
    perChat: 200_000,
    /** One message is read up to here (a long answer rarely has what you look for beyond it). */
    perMessage: 20_000,
    page: 500
};

/** "İstanbul'da IŞIK" → "istanbul'da isik": lower case (Turkish rules), no accents, one space between words. */
export function foldForSearch(text) {

    return String(text ?? "")
        .toLocaleLowerCase("tr-TR")
        .replace(/[ıİ]/g, "i")
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * What of a message is searched: its text — not pictures (a generated image sits inside the
 * message as a huge "data:image/...;base64,..." string) — and not more than SEARCH_LIMITS.perMessage.
 */
export function messageText(content) {

    if (typeof content !== "string") return "";

    return content.replace(/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]*/g, " ").slice(0, SEARCH_LIMITS.perMessage * 4);
}

/** The words a query is made of, folded and without repeats. An empty query has none. */
export function searchTerms(query) {

    const terms = foldForSearch(query).split(" ").filter(Boolean);

    return [...new Set(terms)].slice(0, SEARCH_LIMITS.terms);
}

/** True when every term is somewhere in the (already folded) text. */
export function matchesTerms(folded, terms) {

    return terms.every(term => folded.includes(term));
}

/** Newest first by `updated_at`; chats with a missing or broken date go last. Does not change the input. */
export function sortNewest(conversations) {

    const time = conversation => {

        const value = Date.parse(conversation?.updated_at ?? conversation?.created_at ?? "");

        return Number.isFinite(value) ? value : -Infinity;
    };

    return [...(conversations ?? [])]
        .map((conversation, index) => ({ conversation, index, at: time(conversation) }))
        .sort((a, b) => (b.at === a.at ? a.index - b.index : b.at > a.at ? 1 : -1))
        .map(item => item.conversation);
}

/**
 * The folded message text of one local conversation.
 * @param {{ messages?: { content?: unknown }[] }} conversation
 */
export function foldedBody(conversation) {

    let text = "";

    for (const message of conversation?.messages ?? []) {

        if (text.length >= SEARCH_LIMITS.perChat) break;

        text += `${foldForSearch(messageText(message?.content).slice(0, SEARCH_LIMITS.perMessage))}\n`;
    }

    return text.slice(0, SEARCH_LIMITS.perChat);
}

/**
 * Filters conversations by a query: every term must be in the title or the messages.
 * @param {{ id: string, title?: string }[]} conversations
 * @param {string[]} terms           from searchTerms()
 * @param {(conversation: object) => string} bodyOf  folded message text of a conversation ("" when unknown)
 */
export function filterConversations(conversations, terms, bodyOf) {

    if (!terms.length) return [...conversations];

    return conversations.filter(conversation => {

        const title = foldForSearch(conversation.title);

        // most chats are settled by the title alone: only then look at the messages
        if (matchesTerms(title, terms)) return true;

        return matchesTerms(`${title}\n${bodyOf(conversation) ?? ""}`, terms);
    });
}

/**
 * Collects message rows (newest first) into { id → folded text }, within the limits.
 * @param {Map<string, string>} bodies   filled in place
 * @param {{ conversation_id: string, content: string }[]} rows
 * @param {{ rows: number, chars: number }} used  running totals, updated in place
 * @returns {boolean} true while there is room for more
 */
export function addRows(bodies, rows, used) {

    for (const row of rows) {

        if (used.rows >= SEARCH_LIMITS.rows || used.chars >= SEARCH_LIMITS.chars) return false;

        used.rows++;

        const folded = foldForSearch(messageText(row?.content).slice(0, SEARCH_LIMITS.perMessage));

        const before = bodies.get(row.conversation_id) ?? "";

        if (before.length >= SEARCH_LIMITS.perChat) continue;

        const next = `${before}${folded}\n`.slice(0, SEARCH_LIMITS.perChat);

        used.chars += next.length - before.length;

        bodies.set(row.conversation_id, next);
    }

    return used.rows < SEARCH_LIMITS.rows && used.chars < SEARCH_LIMITS.chars;
}

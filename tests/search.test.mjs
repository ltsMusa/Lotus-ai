import { test } from "node:test";
import assert from "node:assert/strict";

import {
    SEARCH_LIMITS, foldForSearch, searchTerms, matchesTerms, sortNewest, foldedBody, filterConversations, addRows, messageText
} from "../js/searchPolicy.js";

test("fold: Turkish letters, case and accents all meet in the middle", () => {

    assert.equal(foldForSearch("İstanbul"), "istanbul");
    assert.equal(foldForSearch("ISIK"), "isik");
    assert.equal(foldForSearch("Işık"), "isik");
    assert.equal(foldForSearch("ışık"), "isik");
    assert.equal(foldForSearch("ÇİĞDEM Şükrü Öğün"), "cigdem sukru ogun");
    assert.equal(foldForSearch("Café  naïve"), "cafe naive");
    assert.equal(foldForSearch("  a \n\t b  "), "a b");
    assert.equal(foldForSearch(null), "");
    assert.equal(foldForSearch(undefined), "");
    assert.equal(foldForSearch(42), "42");
    assert.equal(foldForSearch("c++ ve C#"), "c++ ve c#");
});

test("terms: unique, folded, limited", () => {

    assert.deepEqual(searchTerms("Işık  ISIK isik"), ["isik"]);
    assert.deepEqual(searchTerms("toplantı notu"), ["toplanti", "notu"]);
    assert.deepEqual(searchTerms("   "), []);
    assert.deepEqual(searchTerms(""), []);
    assert.equal(searchTerms("a b c d e f g h i j k").length, SEARCH_LIMITS.terms);
});

test("terms: every word has to be there, in any order", () => {

    const text = foldForSearch("Pazartesi günü toplantı notlarını gönder");

    assert.equal(matchesTerms(text, searchTerms("TOPLANTI notlari")), true);
    assert.equal(matchesTerms(text, searchTerms("notlari toplanti")), true);
    assert.equal(matchesTerms(text, searchTerms("toplanti cuma")), false);
    assert.equal(matchesTerms(text, []), true);
});

test("sort: newest first, broken dates last, input untouched", () => {

    const input = [
        { id: "a", updated_at: "2026-01-01T10:00:00Z" },
        { id: "b" },
        { id: "c", updated_at: "2026-03-01T10:00:00Z" },
        { id: "d", updated_at: "not a date" },
        { id: "e", created_at: "2026-02-01T10:00:00Z" },
        { id: "f", updated_at: "2026-03-01T10:00:00Z" }
    ];

    const before = input.map(item => item.id).join("");

    assert.deepEqual(sortNewest(input).map(item => item.id), ["c", "f", "e", "a", "b", "d"]);
    assert.equal(input.map(item => item.id).join(""), before);
    assert.deepEqual(sortNewest(null), []);
    assert.deepEqual(sortNewest([]), []);
});

test("local chats: the query is found in the title or in any message", () => {

    const chats = [
        { id: "1", title: "Tatil planı", messages: [{ content: "İstanbul'da üç gün" }, { content: "Boğaz turu" }] },
        { id: "2", title: "Kod", messages: [{ content: "Işık hızı hesabı" }] },
        { id: "3", title: "Boş", messages: [] },
        { id: "4", title: "Resim", messages: [{ content: "bak: data:image/png;base64,AAAA/+BBBB== tamam" }] },
        { id: "5", title: "Bozuk" }
    ];

    const find = query => filterConversations(chats, searchTerms(query), foldedBody).map(chat => chat.id);

    assert.deepEqual(find(""), ["1", "2", "3", "4", "5"]);
    assert.deepEqual(find("istanbul"), ["1"]);
    assert.deepEqual(find("ISTANBUL"), ["1"]);
    assert.deepEqual(find("ışık"), ["2"]);
    assert.deepEqual(find("IŞIK"), ["2"]);
    assert.deepEqual(find("isik hizi"), ["2"]);
    assert.deepEqual(find("tatil"), ["1"]);
    assert.deepEqual(find("boğaz"), ["1"]);
    assert.deepEqual(find("tatil boğaz"), ["1"]);
    assert.deepEqual(find("tatil hesabı"), []);
    assert.deepEqual(find("yokböyle"), []);

    // a picture's data is not text: it is neither matched nor slows the search
    assert.deepEqual(find("AAAA"), []);
    assert.deepEqual(find("tamam"), ["4"]);
});

test("account chats: the title matches without any messages, the messages match once they are known", () => {

    const list = [{ id: "a", title: "Haftalık rapor" }, { id: "b", title: "Sohbet" }];

    const none = () => "";

    assert.deepEqual(filterConversations(list, searchTerms("rapor"), none).map(chat => chat.id), ["a"]);
    assert.deepEqual(filterConversations(list, searchTerms("bütçe"), none), []);

    const bodies = new Map([["b", foldForSearch("Bütçe tablosu hazır")]]);

    assert.deepEqual(filterConversations(list, searchTerms("BÜTÇE"), chat => bodies.get(chat.id)).map(chat => chat.id), ["b"]);

    // words may be split between the title and the messages
    assert.deepEqual(filterConversations(list, searchTerms("sohbet tablosu"), chat => bodies.get(chat.id)).map(chat => chat.id), ["b"]);
});

test("index: rows are folded per chat, within the limits", () => {

    const bodies = new Map();

    const used = { rows: 0, chars: 0 };

    const room = addRows(bodies, [
        { conversation_id: "a", content: "Merhaba İstanbul" },
        { conversation_id: "a", content: "Işık" },
        { conversation_id: "b", content: "başka" },
        { conversation_id: "c", content: null }
    ], used);

    assert.equal(room, true);
    assert.equal(used.rows, 4);
    assert.equal(bodies.get("a"), "merhaba istanbul\nisik\n");
    assert.equal(bodies.get("b"), "baska\n");

    // one chat cannot take over the memory
    const big = new Map();

    addRows(big, Array.from({ length: 40 }, () => ({ conversation_id: "x", content: "a".repeat(SEARCH_LIMITS.perMessage) })), { rows: 0, chars: 0 });

    assert.ok(big.get("x").length <= SEARCH_LIMITS.perChat);

    // the row limit stops the read
    const tight = { rows: SEARCH_LIMITS.rows - 1, chars: 0 };

    assert.equal(addRows(new Map(), [{ conversation_id: "a", content: "x" }, { conversation_id: "a", content: "y" }], tight), false);
    assert.equal(tight.rows, SEARCH_LIMITS.rows);
    assert.equal(addRows(new Map(), [{ conversation_id: "a", content: "x" }], { rows: SEARCH_LIMITS.rows, chars: 0 }), false);
});

test("messageText: pictures and non-text content are not searched", () => {

    assert.equal(messageText(null), "");
    assert.equal(messageText([{ type: "text" }]), "");
    assert.equal(messageText("a data:image/png;base64,AAAA+/== b").replace(/\s+/g, " "), "a b");
    assert.ok(messageText("x".repeat(1_000_000)).length <= SEARCH_LIMITS.perMessage * 4);
});

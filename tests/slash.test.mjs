import { test } from "node:test";
import assert from "node:assert/strict";

import {
    BUILTIN_TEMPLATES, GROUPS, TEMPLATE_LIMITS, foldText, slashQuery, filterTemplates, groupTemplates,
    findPlaceholder, applyTemplate, normalizeName, sanitizeUserTemplates, validateTemplate, serializeUserTemplates
} from "../js/slashPolicy.js";

test("templates: every built-in is well formed", () => {

    const names = new Set();

    for (const template of BUILTIN_TEMPLATES) {

        assert.match(template.name, /^[\p{L}\p{N}_-]+$/u, template.id);
        assert.equal(names.has(template.name), false, `duplicate /${template.name}`);
        names.add(template.name);

        assert.ok(GROUPS.some(group => group.key === template.group), template.id);
        assert.ok(template.title && template.text.length > 20, template.id);
        assert.ok(template.text.length <= TEMPLATE_LIMITS.text, template.id);
        assert.ok(findPlaceholder(template.text), `${template.id} has a blank to fill`);
    }

    assert.ok(BUILTIN_TEMPLATES.length >= 15);

    // the four document kinds each have a template
    for (const name of ["pdf", "word", "excel", "sunum"]) assert.ok(names.has(name), name);
});

test("slashQuery: only a lone /word opens the menu", () => {

    assert.equal(slashQuery("/"), "");
    assert.equal(slashQuery("/öz"), "öz");
    assert.equal(slashQuery("/kodaçıkla"), "kodaçıkla");
    assert.equal(slashQuery(""), null);
    assert.equal(slashQuery("merhaba"), null);
    assert.equal(slashQuery("/özetle şunu"), null);
    assert.equal(slashQuery("/a\nb"), null);
    assert.equal(slashQuery("/etc/hosts"), null);
    assert.equal(slashQuery("//"), null);
    assert.equal(slashQuery(" /özetle"), null);
    assert.equal(slashQuery("/" + "x".repeat(30)), null);
    assert.equal(slashQuery(null), null);
});

test("foldText: Turkish letters and case fold together", () => {

    assert.equal(foldText("Özgeçmiş"), "ozgecmis");
    assert.equal(foldText("DİLEKÇE"), "dilekce");
    assert.equal(foldText("ışık"), "isik");
    assert.equal(foldText("  /Bütçe-1 "), "butce1");
});

test("filter: typing narrows the list, accents optional, best match first", () => {

    const names = query => filterTemplates(BUILTIN_TEMPLATES, query).map(template => template.name);

    assert.equal(names("").length, BUILTIN_TEMPLATES.length);
    assert.deepEqual(names("öz").slice(0, 2), ["özetle", "özgeçmiş"]);
    assert.equal(names("ozet")[0], "özetle");
    assert.equal(names("EXC")[0], "excel");
    assert.equal(names("karsi")[0], "karşılaştır");

    // by group: "/belge" lists the document templates
    const documents = filterTemplates(BUILTIN_TEMPLATES, "belge");

    assert.ok(documents.length >= 5);
    assert.ok(documents.every(template => template.group === "belge" || /belge/i.test(foldText(template.title + template.hint + template.text))));
    assert.equal(documents[0].group, "belge");

    // a name match beats a text match
    assert.equal(names("html")[0], "html");

    assert.deepEqual(names("zzzzqq"), []);
});

test("groups: sections follow the menu order and skip empty ones", () => {

    const sections = groupTemplates(BUILTIN_TEMPLATES);

    assert.deepEqual(sections.map(section => section.key), ["yazi", "belge", "video", "kod", "ogren"]);
    assert.equal(sections.reduce((sum, section) => sum + section.items.length, 0), BUILTIN_TEMPLATES.length);
});

test("blanks: the first {blank} is selected, Tab finds the next", () => {

    const text = "Şu konuda {konu} yaz, alıcı {alıcı}.";

    const first = findPlaceholder(text);

    assert.deepEqual([first.start, first.end, first.label], [10, 16, "konu"]);

    const next = findPlaceholder(text, first.end);

    assert.equal(next.label, "alıcı");
    assert.equal(findPlaceholder(text, next.end), null);

    assert.equal(findPlaceholder("{}"), null);
    assert.equal(findPlaceholder("{ }\n{x}")?.label, " ");
    assert.equal(findPlaceholder("{" + "x".repeat(41) + "}"), null);
    assert.equal(findPlaceholder("{a\nb}"), null);
    assert.equal(findPlaceholder(null), null);

    assert.deepEqual(applyTemplate("Çevir: {metin}"), { value: "Çevir: {metin}", start: 7, end: 14 });
    assert.deepEqual(applyTemplate("Merhaba"), { value: "Merhaba", start: 7, end: 7 });
});

test("names: a command is lower case letters, digits, _ and -", () => {

    assert.equal(normalizeName("/Toplantı Notu"), "toplantı-notu");
    assert.equal(normalizeName("  IŞIK  "), "ışık");
    assert.equal(normalizeName("a/b?c"), "abc");
    assert.equal(normalizeName("--x--y--"), "x-y");
    assert.equal(normalizeName("😀"), "");
    assert.equal(normalizeName("x".repeat(60)).length, TEMPLATE_LIMITS.name);
    assert.equal(normalizeName(null), "");
});

test("own templates: validation says what is wrong", () => {

    const mine = [{ id: "u1", name: "toplantı", text: "x" }];

    const ok = validateTemplate({ name: "/Rapor Özeti", text: "Özetle: {metin}" }, mine);

    assert.deepEqual(ok, { ok: true, template: { name: "rapor-özeti", text: "Özetle: {metin}" } });

    assert.match(validateTemplate({ name: "", text: "x" }, mine).error, /ad ver/);
    assert.match(validateTemplate({ name: "😀", text: "x" }, mine).error, /ad ver/);
    assert.match(validateTemplate({ name: "a", text: "   " }, mine).error, /boş/);
    assert.match(validateTemplate({ name: "a", text: "x".repeat(TEMPLATE_LIMITS.text + 1) }, mine).error, /en fazla/);
    assert.match(validateTemplate({ name: "pdf", text: "x" }, mine).error, /hazır şablonlarda/);
    assert.match(validateTemplate({ name: "Toplantı", text: "y" }, mine).error, /zaten var/);

    // editing keeps its own name
    assert.equal(validateTemplate({ name: "toplantı", text: "yeni" }, mine, { ignoreId: "u1" }).ok, true);

    const full = Array.from({ length: TEMPLATE_LIMITS.count }, (_, index) => ({ id: `u${index}`, name: `n${index}`, text: "x" }));

    assert.match(validateTemplate({ name: "yeni", text: "x" }, full).error, /En fazla/);
});

test("own templates: storage content is cleaned before use", () => {

    const list = sanitizeUserTemplates([
        { id: "a1", name: "Rapor", text: "  Özetle {x}  " },
        { id: "a2", name: "rapor", text: "çift ad" },
        { id: "a3", name: "pdf", text: "hazır ad ile çakışır" },
        { id: "bad id!", name: "yeni", text: "kimlik düzelir" },
        { name: "", text: "adsız" },
        { name: "boş", text: "   " },
        "metin", null, 5,
        { name: "x", text: "<img src=x onerror=alert(1)>" }
    ]);

    assert.deepEqual(list.map(item => item.name), ["rapor", "yeni", "x"]);
    assert.equal(list[0].text, "Özetle {x}");
    assert.equal(list[0].group, "benim");
    assert.equal(list[0].user, true);
    assert.match(list[1].id, /^[\w-]{1,40}$/);

    assert.deepEqual(sanitizeUserTemplates("nope"), []);
    assert.deepEqual(sanitizeUserTemplates(undefined), []);

    const many = Array.from({ length: 80 }, (_, index) => ({ name: `n${index}`, text: "x" }));

    assert.equal(sanitizeUserTemplates(many).length, TEMPLATE_LIMITS.count);

    // what is saved reads back the same
    const saved = JSON.parse(serializeUserTemplates(list));

    assert.deepEqual(sanitizeUserTemplates(saved).map(item => [item.id, item.name, item.text]), list.map(item => [item.id, item.name, item.text]));
});

test("own templates: they take part in filtering like built-ins", () => {

    const mine = sanitizeUserTemplates([{ id: "u1", name: "toplantı", text: "Toplantı notlarından yapılacaklar çıkar: {notlar}" }]);

    const found = filterTemplates([...mine, ...BUILTIN_TEMPLATES], "top");

    assert.equal(found[0].name, "toplantı");
    assert.equal(groupTemplates(mine)[0].label, "Şablonlarım");
});

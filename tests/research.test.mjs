import { test } from "node:test";
import assert from "node:assert/strict";

import {
    DEPTHS, DEFAULT_DEPTH, depthOf, researchMessage, parseResearchMessage, extractJson, cleanQuery, uniqueQueries, parsePlan,
    fallbackQueries, parseReflection, urlKey, isReadable, createSourceBook, keywords, cleanPage, pageTitle, passages, excerpt,
    buildDossier, citationsIn, linkCitations, stripModelSources, withSources, digestOf, planPrompt, reflectPrompt
} from "../js/research/researchPolicy.js";
import { runResearch } from "../js/research/researchEngine.js";
import { renderInline } from "../js/markdown.js";

// ---------------------------------------------------------- the message

test("message: a research request round-trips with its depth", () => {

    assert.equal(researchMessage("Elektrikli araç pazarı", "standard"), "🔬 Derin araştırma: Elektrikli araç pazarı");
    assert.equal(researchMessage("  X   Y ", "quick"), "🔬 Derin araştırma (Hızlı): X Y");

    assert.deepEqual(parseResearchMessage("🔬 Derin araştırma: Elektrikli araç pazarı"), { topic: "Elektrikli araç pazarı", depth: "standard" });
    assert.deepEqual(parseResearchMessage("🔬 Derin araştırma (Kapsamlı): küresel ısınma"), { topic: "küresel ısınma", depth: "deep" });
    assert.deepEqual(parseResearchMessage("🔬 Derin araştırma (Hızlı): a\nb"), { topic: "a b", depth: "quick" });

    for (const key of Object.keys(DEPTHS)) assert.equal(parseResearchMessage(researchMessage("kuantum bilgisayarlar", key)).depth, key);
});

test("message: ordinary text, an empty topic and an unfilled template are not research", () => {

    assert.equal(parseResearchMessage("derin araştırma yapar mısın"), null);
    assert.equal(parseResearchMessage("🔬 Derin araştırma:"), null);
    assert.equal(parseResearchMessage("🔬 Derin araştırma: {konu}"), null);
    assert.equal(parseResearchMessage("🔬 Derin araştırma: ab"), null);
    assert.equal(parseResearchMessage(null), null);
    assert.equal(parseResearchMessage([1]), null);
    assert.equal(parseResearchMessage("🎨 Görsel oluştur: kedi"), null);
});

test("depth: unknown keys fall back to the default, levels grow", () => {

    assert.equal(depthOf("nope").key, DEFAULT_DEPTH);
    assert.equal(depthOf(undefined).key, DEFAULT_DEPTH);
    assert.ok(DEPTHS.quick.pages < DEPTHS.standard.pages && DEPTHS.standard.pages < DEPTHS.deep.pages);
    assert.ok(DEPTHS.quick.budget < DEPTHS.standard.budget && DEPTHS.standard.budget < DEPTHS.deep.budget);
});

// ---------------------------------------------------------- JSON from a model

test("json: plain, fenced, with chatter, arrays and garbage", () => {

    assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
    assert.deepEqual(extractJson('```json\n{"a":[1,2]}\n```'), { a: [1, 2] });
    assert.deepEqual(extractJson('Tabii! İşte plan: {"queries":["x y z"]} umarım yardımcı olur.'), { queries: ["x y z"] });
    assert.deepEqual(extractJson('["a b c", "d e f"]'), ["a b c", "d e f"]);
    assert.equal(extractJson("hiç json yok"), null);
    assert.equal(extractJson('{"a":'), null);
    assert.equal(extractJson(""), null);
    assert.equal(extractJson(null), null);
});

test("queries: cleaned, unique, limited, URLs and chatter dropped", () => {

    assert.equal(cleanQuery('  "Elektrikli  araç" '), "Elektrikli araç");
    assert.equal(cleanQuery("1) batarya maliyetleri"), "batarya maliyetleri");
    assert.equal(cleanQuery("https://x.com/a"), "");
    assert.equal(cleanQuery("ab"), "");
    assert.equal(cleanQuery({ q: "yapay zeka düzenlemesi" }), "yapay zeka düzenlemesi");
    assert.equal(cleanQuery("a".repeat(400)).length, 120);

    assert.deepEqual(uniqueQueries(["Işık hızı", "ISIK HIZI", "ışık  hızı", "boş mu", ""], { max: 5 }), ["Işık hızı", "boş mu"]);
    assert.deepEqual(uniqueQueries(["bir iki", "üç dört", "beş altı"], { max: 2 }), ["bir iki", "üç dört"]);
    assert.deepEqual(uniqueQueries(["bir iki", "yeni sorgu"], { seen: ["BİR İKİ"] }), ["yeni sorgu"]);
    assert.deepEqual(uniqueQueries("not a list"), []);
});

test("plan: queries come from {queries}, an array, or fall back to the topic", () => {

    assert.deepEqual(parsePlan('{"queries":["a b c","d e f"]}', 5), ["a b c", "d e f"]);
    assert.deepEqual(parsePlan('["a b c"]', 5), ["a b c"]);
    assert.deepEqual(parsePlan('{"queries":[{"q":"x y z"}]}'), ["x y z"]);
    assert.deepEqual(parsePlan("saçma", 5), []);
    assert.equal(parsePlan('{"queries":["a b c","d e f","g h i"]}', 2).length, 2);

    const fallback = fallbackQueries("Elektrikli araç pazarı", 4);

    assert.equal(fallback.length, 4);
    assert.equal(fallback[0], "Elektrikli araç pazarı");
    assert.deepEqual(fallbackQueries("", 4), []);
});

test("reflection: explicit enough stops, new queries continue, garbage never loops", () => {

    assert.deepEqual(parseReflection('{"enough":true,"queries":["a b c"]}'), { enough: true, queries: [] });
    assert.deepEqual(parseReflection('{"enough":false,"queries":["maliyet analizi 2026"]}'), { enough: false, queries: ["maliyet analizi 2026"] });
    assert.deepEqual(parseReflection('{"enough":false,"queries":[]}'), { enough: true, queries: [] });
    assert.deepEqual(parseReflection("???"), { enough: true, queries: [] });
    assert.deepEqual(parseReflection('["a b c"]'), { enough: true, queries: [] });
    assert.deepEqual(parseReflection('{"enough":false,"queries":["eski sorgu","yeni sorgu"]}', { seen: ["Eski Sorgu"] }), { enough: false, queries: ["yeni sorgu"] });
    assert.equal(parseReflection('{"queries":["a b c","d e f","g h i","j k l"]}', { max: 2 }).queries.length, 2);
});

test("prompts: carry the topic, the date and the limits", () => {

    const plan = planPrompt("kuantum", DEPTHS.deep, "5 Aralık 2026");

    assert.match(plan.user, /kuantum/);
    assert.match(plan.user, /5 Aralık 2026/);
    assert.match(plan.user, /en fazla 5/);
    assert.match(plan.system, /JSON/);

    const reflect = reflectPrompt("kuantum", "- a", DEPTHS.standard, "bugün", ["q1", "q2"]);

    assert.match(reflect.user, /q1 \| q2/);
    assert.match(reflect.user, /en fazla 2/);
});

// ---------------------------------------------------------- addresses

test("url key: tracking, www, fragments and trailing slashes do not make a new page", () => {

    const base = urlKey("https://example.com/haber/1");

    assert.equal(urlKey("https://www.example.com/haber/1/"), base);
    assert.equal(urlKey("HTTPS://Example.com/haber/1?utm_source=x&fbclid=y#bolum"), base);
    assert.equal(urlKey("https://m.example.com/haber/1"), base);
    assert.notEqual(urlKey("https://example.com/haber/2"), base);
    assert.notEqual(urlKey("https://example.com/haber/1?id=5"), base);
    assert.equal(urlKey("https://example.com/a?b=1&c=2"), urlKey("https://example.com/a?c=2&b=1"));
    assert.equal(urlKey("ftp://example.com/a"), null);
    assert.equal(urlKey("not a url"), null);
    assert.equal(urlKey(undefined), null);
});

test("readable: login walls and files are skipped", () => {

    assert.equal(isReadable("https://www.bbc.com/news/x"), true);
    assert.equal(isReadable("https://tr.wikipedia.org/wiki/A"), true);
    assert.equal(isReadable("https://www.facebook.com/x"), false);
    assert.equal(isReadable("https://x.com/user/status/1"), false);
    assert.equal(isReadable("https://www.youtube.com/watch?v=1"), false);
    assert.equal(isReadable("https://youtu.be/1"), false);
    assert.equal(isReadable("https://example.com/file.zip"), false);
    assert.equal(isReadable("https://example.com/video.mp4?x=1"), false);
    assert.equal(isReadable("javascript:alert(1)"), false);
});

// ---------------------------------------------------------- the pool of pages

const hit = (n, extra = {}) => ({ title: `Başlık ${n}`, url: `https://site${n}.com/a`, snippet: `özet ${n}`, date: "", ...extra });

test("book: a page found twice is one entry worth more; new ones are counted", () => {

    const book = createSourceBook();

    assert.equal(book.add([hit(1), hit(2), hit(3)], "q1"), 3);
    assert.equal(book.add([hit(3, { url: "https://www.site3.com/a/?utm_x=1" }), hit(4)], "q2"), 1);
    assert.equal(book.size, 4);

    const three = book.get("https://site3.com/a");

    assert.equal(three.hits, 2);
    assert.deepEqual(three.queries, ["q1", "q2"]);

    // the page both queries found comes first
    assert.equal(book.pick(1)[0].url, "https://site3.com/a");
});

test("book: junk entries are ignored", () => {

    const book = createSourceBook();

    assert.equal(book.add([{ title: "x" }, { url: "nope" }, null, undefined, hit(1)], "q"), 1);
    assert.equal(book.add("not a list"), 0);
    assert.equal(book.add(null), 0);
});

test("book: at most two pages per site, unreadable ones and tried ones are not picked again", () => {

    const book = createSourceBook();

    book.add([
        { title: "a", url: "https://news.com/1", snippet: "" },
        { title: "b", url: "https://news.com/2", snippet: "" },
        { title: "c", url: "https://news.com/3", snippet: "" },
        { title: "d", url: "https://facebook.com/p", snippet: "" },
        { title: "e", url: "https://other.org/x", snippet: "" }
    ], "q");

    const first = book.pick(10);

    assert.deepEqual(first.map(source => source.url), ["https://news.com/1", "https://news.com/2", "https://other.org/x"]);

    first.forEach(source => { source.read = true; });
    book.get("https://news.com/3").failed = true;

    assert.deepEqual(book.pick(10), []);
});

// ---------------------------------------------------------- pulling text out of a page

const PAGE = `Title: Elektrikli Araçlarda Batarya Maliyeti Düşüyor
URL Source: https://example.com/batarya
Markdown Content:
# Elektrikli Araçlarda Batarya Maliyeti Düşüyor

![reklam](https://cdn.example.com/a.png)

Menü | Haberler | Spor | Ekonomi

Batarya paketlerinin kilovat saat başına maliyeti son beş yılda yüzde kırk düştü ve üreticiler fiyat indirimlerini sürdürmeyi planlıyor. Analistlere göre bu eğilim 2027'ye kadar devam edecek. [Rapor](https://example.com/rapor) bu görüşü destekliyor.

Çerezleri kabul etmek için tıklayın. Gizlilik politikası ve kullanım koşulları geçerlidir.

Futbol liginde dün oynanan karşılaşmada ev sahibi takım üç golle kazandı; taraftarlar stadyumu doldurdu ve maç sonrası kutlamalar sabaha kadar sürdü.

Şarj altyapısı ise ayrı bir sorun: Türkiye'de 2026 sonu itibarıyla yaklaşık 30 bin soket bulunuyor ve hızlı şarj noktalarının oranı artıyor. Elektrikli araç satışları da buna paralel büyüyor.

© 2026 Tüm hakları saklıdır.`;

test("page: header, images, links and menus are removed", () => {

    const clean = cleanPage(PAGE);

    assert.ok(!/URL Source|Markdown Content/.test(clean));
    assert.ok(!/!\[|cdn\.example/.test(clean));
    assert.ok(clean.includes("Rapor bu görüşü destekliyor"), "a link keeps its text");
    assert.ok(!clean.includes("https://example.com/rapor"));
    assert.equal(pageTitle(PAGE), "Elektrikli Araçlarda Batarya Maliyeti Düşüyor");
    assert.equal(pageTitle("yok"), "");
});

test("page: only real paragraphs are passages (menus, cookie notices, copyright out)", () => {

    const list = passages(cleanPage(PAGE));

    assert.ok(list.some(text => text.startsWith("Batarya paketlerinin")));
    assert.ok(list.some(text => text.startsWith("Şarj altyapısı")));
    assert.ok(!list.some(text => /Çerezleri kabul|©|Menü \|/.test(text)));
});

test("page: long paragraphs are cut at sentence ends", () => {

    const long = Array.from({ length: 30 }, (_, i) => `Bu ${i + 1}. cümle konuyla ilgili bilgi veriyor ve oldukça uzun yazılmış.`).join(" ");

    const list = passages(long);

    assert.ok(list.length >= 3);
    assert.ok(list.every(text => text.length <= 700));
    assert.ok(list.every(text => /[.!?]$/.test(text)));
});

test("excerpt: the passages about the topic win over the football match, in page order", () => {

    const terms = keywords("elektrikli araç batarya maliyeti");

    const got = excerpt(PAGE, terms, 420);

    assert.ok(got.includes("Batarya paketlerinin"), got);
    assert.ok(!got.includes("Futbol"), got);
    assert.ok(got.length <= 430, got.length);
    assert.ok(got.indexOf("Batarya") < (got.indexOf("Şarj") === -1 ? Infinity : got.indexOf("Şarj")));
});

test("excerpt: with enough passages on the topic, an off-topic one is left out even when there is room", () => {

    const got = excerpt(PAGE, keywords("elektrikli araç batarya maliyeti şarj"), 5000);

    assert.ok(got.includes("Batarya paketlerinin") && got.includes("Şarj altyapısı"), got);
    assert.ok(!got.includes("Futbol"), got);
});

test("excerpt: a page that says nothing about the terms still gives its opening", () => {

    const got = excerpt(PAGE, keywords("kuantum bilgisayar"), 300);

    assert.ok(got.startsWith("Batarya paketlerinin"), got);
});

test("excerpt: empty or tiny input gives nothing, and the budget is respected", () => {

    assert.equal(excerpt("", ["x"], 500), "");
    assert.equal(excerpt("kısa", ["x"], 500), "");
    assert.equal(excerpt(null, [], 500), "");
    assert.ok(excerpt(PAGE, keywords("batarya"), 120).length <= 125);
});

test("keywords: folded, unique, no little words, limited", () => {

    assert.deepEqual(keywords("Işık ve ISIK için nasıl"), ["isik"]);
    assert.ok(keywords("a b c d e f g h i j k l m n o p q r s t u v w x y z elektrikli araba", 3).length <= 3);
    assert.deepEqual(keywords(""), []);
});

// ---------------------------------------------------------- the dossier and the answer

const used = n => Array.from({ length: n }, (_, i) => ({
    number: i + 1, title: `Kaynak ${i + 1}`, url: `https://s${i + 1}.com/x`, host: `s${i + 1}.com`, excerpt: `metin ${i + 1}`, snippet: "", date: "", hits: 1, bestRank: i
}));

test("dossier: numbered from 1, read pages first, rules included, budget kept", () => {

    const sources = [
        { title: "Sadece özet", url: "https://a.com/1", host: "a.com", excerpt: "", snippet: "kısa bir özet metni burada duruyor ".repeat(8), date: "", hits: 3, bestRank: 0 },
        { title: "Okunmuş sayfa", url: "https://b.com/1", host: "b.com", excerpt: "uzun okunmuş metin ".repeat(40), snippet: "", date: "2026-11-01", hits: 1, bestRank: 4 }
    ];

    const dossier = buildDossier({ topic: "konu", sources, depth: DEPTHS.quick, today: "5 Aralık 2026", stats: { queries: 3 } });

    assert.deepEqual(dossier.used.map(source => [source.number, source.host]), [[1, "b.com"], [2, "a.com"]]);
    assert.ok(dossier.text.startsWith("DERİN ARAŞTIRMA DOSYASI"));
    assert.match(dossier.text, /3 arama yapıldı, 1 sayfa okundu; aşağıda 2 numaralı kaynak/);
    assert.match(dossier.text, /\[1\] Okunmuş sayfa — b\.com \(2026-11-01\)/);
    assert.match(dossier.text, /YALNIZCA aşağıdaki numaraları/);
    assert.match(dossier.text, /link verme/);
});

test("dossier: never more than the budget of source text", () => {

    const sources = Array.from({ length: 30 }, (_, i) => ({
        title: `T${i}`, url: `https://s${i}.com/`, host: `s${i}.com`, excerpt: "x".repeat(1500) + " son", snippet: "", date: "", hits: 1, bestRank: i
    }));

    const dossier = buildDossier({ topic: "k", sources, depth: DEPTHS.quick, today: "d" });

    const sourcesPart = dossier.text.split("KAYNAKLAR\n\n")[1];

    assert.ok(sourcesPart.length <= DEPTHS.quick.budget + 200, sourcesPart.length);
    assert.ok(dossier.used.length < 30);
});

test("dossier: nothing to read gives nothing", () => {

    assert.deepEqual(buildDossier({ topic: "k", sources: [], depth: DEPTHS.quick, today: "d" }).used, []);
});

test("citations: found, linked, and the invented ones named", () => {

    const list = used(3);

    const text = "Bir iddia [1]. Başka [2][3]. Üçlü [1, 3]. Yok [7]. Kod `a[1]` ve\n```\nb[2]\n```\nSon.";

    assert.deepEqual(citationsIn(text, list), { cited: [1, 2, 3], missing: [7] });

    const linked = linkCitations(text, list);

    assert.ok(linked.includes("iddia [[1]](https://s1.com/x)."));
    assert.ok(linked.includes("[[2]](https://s2.com/x)[[3]](https://s3.com/x)"));
    assert.ok(linked.includes("[[1]](https://s1.com/x)[[3]](https://s3.com/x)"));
    assert.ok(linked.includes("Yok [7]."), "an invented number is left alone");
    assert.ok(linked.includes("`a[1]`") && linked.includes("b[2]\n```"), "code is untouched");
    assert.deepEqual(citationsIn("[1-3]", list), { cited: [1, 2, 3], missing: [] });
    assert.equal(linkCitations("zaten [1](https://x.com) bağlantı", list), "zaten [1](https://x.com) bağlantı");
});

test("a model's own source list is replaced, a short answer is left alone", () => {

    const answer = "Giriş metni ".repeat(30) + "[1].\n\n## Kaynaklar\n1. https://uydurma.example/x\n2. https://baska.example/y";

    const stripped = stripModelSources(answer);

    assert.ok(!/uydurma|Kaynaklar/.test(stripped));
    assert.ok(stripped.endsWith("[1]."));
    assert.equal(stripModelSources("Kısa\n\n## Kaynaklar\n1. x"), "Kısa\n\n## Kaynaklar\n1. x");
    assert.equal(stripModelSources("Kaynaklar hakkında konuşalım. ".repeat(20)), "Kaynaklar hakkında konuşalım. ".repeat(20));
});

test("final answer: linked citations, only the cited sources listed, a line of facts", () => {

    const list = used(4);

    const body = "Bulgular ".repeat(30) + "birincisi [1]; ikincisi [3]. Uydurma [9].";

    const out = withSources(body, list, { queries: 5 });

    assert.ok(out.includes("[[1]](https://s1.com/x)"));
    assert.ok(out.includes("**Kaynaklar**"));
    assert.ok(out.includes("1. [Kaynak 1](https://s1.com/x) — s1.com"));
    assert.ok(out.includes("3. [Kaynak 3](https://s3.com/x) — s3.com"));
    assert.ok(!out.includes("2. [Kaynak 2]") && !out.includes("4. [Kaynak 4]"));
    assert.match(out, /\[9\] numaralı atıflar kaynak listesinde yok/);
    assert.match(out, /_5 arama · 4 sayfa okundu · 2 kaynak kullanıldı_/);
});

test("final answer: when nothing is cited, what was read is listed; titles cannot break the link", () => {

    const list = used(2);

    list[0].title = "Başlık [köşeli] parantez";

    const out = withSources("Hiç atıf yok. ".repeat(20), list, {});

    assert.ok(out.includes("1. [Başlık köşeli parantez](https://s1.com/x)"));
    assert.ok(out.includes("2. [Kaynak 2]"));
    assert.match(out, /2 kaynak tarandı/);
    assert.match(withSources("x", [], {}), /Okunabilir kaynak bulunamadı/);
});

test("final answer: the chat's markdown turns [[1]](url) into a link that shows [1]", () => {

    const html = renderInline("Bir bulgu [[1]](https://s1.com/x)[[2]](https://s2.com/x) var; ve [düz](https://a.com) bağlantı, [köşeli] metin.");

    assert.match(html, /<a href="https:\/\/s1\.com\/x"[^>]*>\[1\]<\/a><a href="https:\/\/s2\.com\/x"[^>]*>\[2\]<\/a>/);
    assert.match(html, /<a href="https:\/\/a\.com"[^>]*>düz<\/a>/);
    assert.ok(html.includes("[köşeli] metin"), "plain brackets stay");
});

test("digest: only pages that were read, shortened", () => {

    const list = [{ title: "A", host: "a.com", excerpt: "x".repeat(900) }, { title: "B", host: "b.com", excerpt: "" }];

    const digest = digestOf(list, 100);

    assert.ok(digest.includes("A (a.com)"));
    assert.ok(!digest.includes("B (b.com)"));
    assert.ok(digest.length < 200);
});

// ---------------------------------------------------------- the engine, with fakes

const longPage = (word, n = 8) => `Title: Sayfa ${word}\nURL Source: x\nMarkdown Content:\n\n` +
    Array.from({ length: n }, (_, i) => `${word} hakkında ${i + 1}. paragraf: ${word} konusunda önemli ve ayrıntılı bilgiler burada yer alıyor, rakamlar ve tarihler de var (2026).`).join("\n\n");

function fakeDeps({ plan = '{"queries":["birinci sorgu","ikinci sorgu"]}', reflect = '{"enough":true,"queries":[]}', searches = {}, pages = {}, calls = {} } = {}) {

    calls.complete = [];
    calls.search = [];
    calls.read = [];

    return {
        async complete(system, user) {

            calls.complete.push(user);

            return /Daha önce aranan/.test(user) ? reflect : plan;
        },
        async search(query) {

            calls.search.push(query);

            const results = searches[query];

            if (results instanceof Error) throw results;

            return { provider: "Sahte", results: results ?? [] };
        },
        async read(url) {

            calls.read.push(url);

            const page = pages[url];

            if (page instanceof Error) throw page;

            return page ?? "";
        }
    };
}

test("engine: plan → search → read → write, with events in order", async () => {

    const calls = {};

    const deps = fakeDeps({
        calls,
        searches: {
            "birinci sorgu": [hit(1), hit(2)],
            "ikinci sorgu": [hit(2), hit(3)]
        },
        pages: { "https://site1.com/a": longPage("alfa"), "https://site2.com/a": longPage("beta"), "https://site3.com/a": longPage("gama") }
    });

    const events = [];

    const result = await runResearch({ topic: "alfa beta konusu", depth: "quick", deps, onEvent: event => events.push(event), today: "bugün" });

    assert.deepEqual(events.map(event => event.type), ["plan", "round", "search", "search", "reading", "read", "read", "read", "done"]);
    assert.deepEqual(calls.search, ["birinci sorgu", "ikinci sorgu"]);
    assert.equal(calls.read.length, 3);
    assert.equal(result.stats.pages, 3);
    assert.equal(result.stats.queries, 2);
    assert.equal(result.used.length, 3);
    assert.equal(result.used[0].number, 1);
    assert.ok(result.text.includes("DERİN ARAŞTIRMA DOSYASI"));
    assert.equal(result.used[0].host, "site2.com", "the page both queries found is first");
    assert.equal(events.find(event => event.type === "plan").queries.length, 2);
});

test("engine: a second round runs on what the reflection found missing, once", async () => {

    const calls = {};

    const deps = fakeDeps({
        calls,
        reflect: '{"enough":false,"queries":["eksik yön araması","birinci sorgu"]}',
        searches: {
            "birinci sorgu": [hit(1), hit(2)],
            "ikinci sorgu": [hit(3)],
            "eksik yön araması": [hit(4), hit(5)]
        },
        pages: Object.fromEntries([1, 2, 3, 4, 5].map(n => [`https://site${n}.com/a`, longPage(`kelime${n}`)]))
    });

    const events = [];

    const result = await runResearch({ topic: "konu", depth: "standard", deps, onEvent: event => events.push(event), today: "bugün" });

    assert.deepEqual(calls.search, ["birinci sorgu", "ikinci sorgu", "eksik yön araması"], "an old query is not repeated");
    assert.equal(events.filter(event => event.type === "round").length, 2);
    assert.equal(events.find(event => event.type === "reflect").enough, false);
    assert.ok(result.stats.pages >= 5 && result.stats.pages <= DEPTHS.standard.pages);
    assert.equal(result.stats.rounds, 2);
});

test("engine: 'enough' ends after one round; quick never reflects", async () => {

    const enough = fakeDeps({ calls: {}, searches: { "birinci sorgu": [hit(1)], "ikinci sorgu": [hit(2)] }, pages: { "https://site1.com/a": longPage("a"), "https://site2.com/a": longPage("b") } });

    const events = [];

    await runResearch({ topic: "konu", depth: "deep", deps: enough, onEvent: event => events.push(event), today: "" });

    assert.equal(events.filter(event => event.type === "round").length, 1);
    assert.equal(events.find(event => event.type === "reflect").enough, true);

    const quickCalls = {};

    const quick = fakeDeps({ calls: quickCalls, searches: { "birinci sorgu": [hit(1)], "ikinci sorgu": [hit(2)] }, pages: { "https://site1.com/a": longPage("a") } });

    await runResearch({ topic: "konu", depth: "quick", deps: quick, today: "" });

    assert.equal(quickCalls.complete.length, 1, "only the plan");
});

test("engine: the rounds and pages never go past the depth", async () => {

    let counter = 0;

    const calls = {};

    const deps = fakeDeps({ calls });

    deps.complete = async (system, user) => /Daha önce aranan/.test(user) ? `{"enough":false,"queries":["yeni ${++counter} sorgu","başka ${counter} sorgu"]}` : '{"queries":["a b c"]}';
    deps.search = async query => ({ provider: "s", results: Array.from({ length: 6 }, (_, i) => hit(`${query.replace(/\W/g, "")}${i}`)) });
    deps.read = async url => { calls.read.push(url); return longPage(url.length); };

    const result = await runResearch({ topic: "konu", depth: "deep", deps, today: "" });

    assert.ok(calls.read.length <= DEPTHS.deep.pages, calls.read.length);
    assert.ok(result.stats.rounds <= DEPTHS.deep.rounds);
});

test("engine: a dead search, a page that fails and an empty page are skipped, the rest still counts", async () => {

    const deps = fakeDeps({
        searches: { "birinci sorgu": new Error("503"), "ikinci sorgu": [hit(1), hit(2), hit(3)] },
        pages: { "https://site1.com/a": new Error("zaman aşımı"), "https://site2.com/a": "kısa", "https://site3.com/a": longPage("üç") }
    });

    const events = [];

    const result = await runResearch({ topic: "konu", depth: "quick", deps, onEvent: event => events.push(event), today: "" });

    assert.equal(events.filter(event => event.type === "search" && !event.ok).length, 1);
    assert.deepEqual(events.filter(event => event.type === "read").map(event => event.ok), [false, false, true]);
    assert.equal(result.stats.pages, 1);
    assert.equal(result.stats.failedPages, 2);
    assert.equal(result.used.length >= 1, true);
});

test("engine: pages that cannot be read still give their search snippets", async () => {

    const deps = fakeDeps({
        searches: { "birinci sorgu": [hit(1, { snippet: "Arama özeti: önemli bir bilgi burada yazıyor ve yeterince uzun bir cümle." })], "ikinci sorgu": [] },
        pages: { "https://site1.com/a": new Error("engellendi") }
    });

    const result = await runResearch({ topic: "konu", depth: "quick", deps, today: "" });

    assert.equal(result.used.length, 1);
    assert.equal(result.used[0].excerpt, "");
    assert.ok(result.text.includes("Arama özeti"));
});

test("engine: nothing found at all gives an empty result, not an error", async () => {

    const result = await runResearch({ topic: "konu", depth: "quick", deps: fakeDeps(), today: "" });

    assert.equal(result.text, "");
    assert.deepEqual(result.used, []);
    assert.equal(result.sourcesFound, 0);
});

test("engine: a model that cannot plan falls back to the topic itself", async () => {

    const calls = {};

    const deps = fakeDeps({ calls, plan: "plan yok, üzgünüm" });

    deps.complete = async () => null;

    await runResearch({ topic: "Elektrikli araç pazarı", depth: "quick", deps, today: "" });

    assert.ok(calls.search.length >= 2);
    assert.equal(calls.search[0], "Elektrikli araç pazarı");

    const throwing = fakeDeps({ calls: {} });

    throwing.complete = async () => { throw new Error("ağ yok"); };

    const result = await runResearch({ topic: "konu başlığı", depth: "quick", deps: throwing, today: "" });

    assert.ok(result.stats.queries >= 2, "the research still ran");
});

test("engine: Stop ends it at once with ABORTED, whenever it comes", async () => {

    for (const stopAt of ["complete", "search", "read"]) {

        const controller = new AbortController();

        const deps = fakeDeps({ searches: { "birinci sorgu": [hit(1)], "ikinci sorgu": [hit(2)] }, pages: { "https://site1.com/a": longPage("a"), "https://site2.com/a": longPage("b") } });

        const original = deps[stopAt];

        deps[stopAt] = async (...args) => { controller.abort(); return original(...args); };

        await assert.rejects(runResearch({ topic: "konu", depth: "standard", deps, signal: controller.signal, today: "" }), error => error.code === "ABORTED", stopAt);
    }

    const already = new AbortController();

    already.abort();

    await assert.rejects(runResearch({ topic: "konu", depth: "quick", deps: fakeDeps(), signal: already.signal, today: "" }), { code: "ABORTED" });
});

test("engine: when the time is up it stops reading and writes with what it has", async () => {

    let clock = 0;

    const calls = {};

    const deps = fakeDeps({ calls, reflect: '{"enough":false,"queries":["yeni arama konusu"]}', searches: { "birinci sorgu": [hit(1)], "ikinci sorgu": [hit(2)], "yeni arama konusu": [hit(3)] }, pages: { "https://site1.com/a": longPage("a"), "https://site2.com/a": longPage("b"), "https://site3.com/a": longPage("c") } });

    const search = deps.search;

    deps.search = async query => { clock += 100_000; return search(query); };

    const result = await runResearch({ topic: "konu", depth: "standard", deps, now: () => clock, today: "" });

    assert.equal(calls.read.length, 0, "no time left to read");
    assert.ok(result.used.length >= 1, "the snippets are still used");
    assert.equal(result.stats.rounds, 1);
});

test("extractJson: a list of objects is a list, not its first object", async () => {

    const { extractJson } = await import("../js/research/researchPolicy.js");

    assert.deepEqual(extractJson('```json\n[{"a":1},{"a":2}]\n```'), [{ a: 1 }, { a: 2 }]);
    assert.deepEqual(extractJson('Tamam: {"queries":["x"]}'), { queries: ["x"] });
    assert.deepEqual(extractJson('Liste: ["a","b"] ve {"x":1}'), ["a", "b"]);
    assert.equal(extractJson("hiç json yok"), null);
});

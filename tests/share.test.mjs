import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
    SHARE_LIMITS, SHARE_PARAMS, cleanShared, firstUrl, safeShareUrl, makeShare, parseShareQuery, stripShareParams,
    quoteText, shareDraft, sharePreview, actionsFor, runAction
} from "../js/sharePolicy.js";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("cleanShared: no control or direction characters, normal line ends, limited", () => {

    assert.equal(cleanShared("  a\r\nb\rc\u0000d‮e​f  ", 100), "a\nb\ncdef");
    assert.equal(cleanShared(null, 10), "");
    assert.equal(cleanShared(undefined, 10), "");
    assert.equal(cleanShared("x".repeat(50), 10).length, 10);
    assert.equal(cleanShared("tab\tkalır", 50), "tab\tkalır");
});

test("addresses: the first http(s) one, without the sentence's punctuation", () => {

    assert.equal(firstUrl("bak https://ornek.com/a?b=1, güzel"), "https://ornek.com/a?b=1");
    assert.equal(firstUrl("(https://ornek.com/x)"), "https://ornek.com/x");
    assert.equal(firstUrl("adres yok"), "");

    assert.equal(safeShareUrl("https://ornek.com/a b"), "https://ornek.com/ab");
    assert.equal(safeShareUrl("javascript:alert(1)"), "");
    assert.equal(safeShareUrl("data:text/html,<b>x"), "");
    assert.equal(safeShareUrl("file:///etc/passwd"), "");
    assert.equal(safeShareUrl("https://kullanici:parola@ornek.com/"), "");
    assert.equal(safeShareUrl("ftp://ornek.com"), "");
    assert.equal(safeShareUrl(""), "");
    assert.equal(safeShareUrl("https://" + "a".repeat(3000) + ".com"), "");
});

test("makeShare: nothing usable → null", () => {

    assert.equal(makeShare(), null);
    assert.equal(makeShare({}), null);
    assert.equal(makeShare({ title: "yalnız başlık" }), null);
    assert.equal(makeShare({ text: "   \n  " }), null);
    assert.equal(makeShare({ url: "javascript:alert(1)" }), null);
});

test("makeShare: a page shared from a browser is a link, text is text", () => {

    assert.deepEqual(makeShare({ title: "Güzel yazı", url: "https://ornek.com/yazi" }),
        { kind: "link", title: "Güzel yazı", text: "", url: "https://ornek.com/yazi" });

    // Chrome puts the address in "text"
    assert.deepEqual(makeShare({ title: "Güzel yazı", text: "https://ornek.com/yazi" }),
        { kind: "link", title: "Güzel yazı", text: "", url: "https://ornek.com/yazi" });

    // "title + address" in text
    assert.equal(makeShare({ title: "Güzel yazı", text: "Güzel yazı\nhttps://ornek.com/yazi" }).kind, "link");

    const text = makeShare({ text: "Yarın saat 10'da toplantı var, hazır ol. https://ornek.com/davet" });

    assert.equal(text.kind, "text");
    assert.equal(text.url, "https://ornek.com/davet");
    assert.ok(text.text.startsWith("Yarın saat 10"));

    assert.equal(makeShare({ text: "Düz bir not" }).kind, "text");
    assert.equal(makeShare({ text: "Düz bir not" }).url, "");
});

test("makeShare: size limits and cleaning apply", () => {

    const big = makeShare({ text: "a".repeat(SHARE_LIMITS.text + 500) });

    assert.equal(big.text.length, SHARE_LIMITS.text);

    const title = makeShare({ title: "t\n".repeat(400), text: "x" });

    assert.ok(title.title.length <= SHARE_LIMITS.title);
    assert.ok(!title.title.includes("\n"));

    assert.equal(makeShare({ text: "gizli‮yazı" }).text, "gizliyazı");
});

test("address query: shared content and shortcut actions", () => {

    const query = `?${SHARE_PARAMS.title}=Ba%C5%9Fl%C4%B1k&${SHARE_PARAMS.text}=Merhaba%20d%C3%BCnya&${SHARE_PARAMS.url}=https%3A%2F%2Fornek.com%2F`;

    const parsed = parseShareQuery(query);

    assert.equal(parsed.share.kind, "text");
    assert.equal(parsed.share.text, "Merhaba dünya");
    assert.equal(parsed.share.title, "Başlık");
    assert.equal(parsed.share.url, "https://ornek.com/");
    assert.equal(parsed.action, "");

    assert.deepEqual(parseShareQuery(""), { share: null, action: "" });
    assert.deepEqual(parseShareQuery("?v=3"), { share: null, action: "" });
    assert.deepEqual(parseShareQuery("?action=new"), { share: null, action: "new" });
    assert.deepEqual(parseShareQuery("?action=image"), { share: null, action: "image" });
    assert.deepEqual(parseShareQuery("?action=hepsini-sil"), { share: null, action: "" });
    assert.deepEqual(parseShareQuery(null), { share: null, action: "" });

    // the plain names other apps might use are NOT taken: only the ones the manifest maps
    assert.equal(parseShareQuery("?text=merhaba&url=https://a.com").share, null);
});

test("address bar: the shared content is removed, the rest stays", () => {

    assert.equal(stripShareParams(`?${SHARE_PARAMS.text}=x&${SHARE_PARAMS.title}=y&${SHARE_PARAMS.url}=z`), "");
    assert.equal(stripShareParams(`?v=3&${SHARE_PARAMS.text}=x&action=new`), "?v=3");
    assert.equal(stripShareParams("?v=3"), "?v=3");
    assert.equal(stripShareParams(""), "");
});

test("quote, draft and preview", () => {

    assert.equal(quoteText("bir\niki\n\nüç"), "> bir\n> iki\n>\n> üç");

    const text = makeShare({ text: "Selam\nnasılsın" });

    assert.equal(shareDraft(text), "> Selam\n> nasılsın\n\n");
    assert.equal(shareDraft(makeShare({ url: "https://ornek.com/a" })), "https://ornek.com/a\n\n");
    assert.equal(shareDraft(null), "");

    assert.equal(sharePreview(text), "Selam nasılsın");
    assert.equal(sharePreview(makeShare({ title: "Başlık", url: "https://ornek.com/a" })), "Başlık");
    assert.equal(sharePreview(makeShare({ url: "https://ornek.com/a" })), "https://ornek.com/a");

    const long = sharePreview(makeShare({ text: "kelime ".repeat(200) }));

    assert.ok(long.length <= SHARE_LIMITS.preview && long.endsWith("…"));
    assert.equal(sharePreview(null), "");
});

test("quick actions: links get the web tools, text gets the writing helpers", () => {

    const link = makeShare({ url: "https://ornek.com/a" });

    const text = makeShare({ text: "Toplantı yarın 10'da." });

    assert.deepEqual(actionsFor(link).map(action => action.id), ["summarize", "translate"]);
    assert.deepEqual(actionsFor(text).map(action => action.id), ["summarize", "translate", "explain", "improve", "reply"]);
    assert.deepEqual(actionsFor(null), []);

    assert.deepEqual(runAction(link, "summarize"), { tool: "summarize", values: { source: "https://ornek.com/a" } });
    assert.deepEqual(runAction(text, "translate"), { tool: "translate", values: { source: "Toplantı yarın 10'da." } });

    const prompt = runAction(text, "explain");

    assert.ok(prompt.prompt.startsWith("Bunu sade"));
    assert.ok(prompt.prompt.endsWith("> Toplantı yarın 10'da."));

    // an action that does not suit what was shared does nothing
    assert.equal(runAction(link, "explain"), null);
    assert.equal(runAction(text, "yok"), null);
    assert.equal(runAction(null, "summarize"), null);
});

test("every tool a quick action opens exists in the tools panel", () => {

    const tools = read("js/tools.js");

    for (const action of actionsFor(makeShare({ text: "x" }))) {

        if (action.tool) assert.match(tools, new RegExp(`\\n    ${action.tool}: \\{`), action.tool);
    }
});

test("manifest: the share target maps exactly the names the page reads", () => {

    const manifest = JSON.parse(read("manifest.json"));

    assert.equal(manifest.share_target.method, "GET");
    assert.equal(manifest.share_target.action, "./index.html");
    assert.deepEqual(manifest.share_target.params, SHARE_PARAMS);

    const urls = manifest.shortcuts.map(shortcut => shortcut.url);

    assert.deepEqual(urls, ["./index.html?action=new", "./index.html?action=image"]);

    for (const shortcut of manifest.shortcuts) {

        assert.ok(shortcut.name && shortcut.icons?.length, shortcut.name);
    }
});

test("Android: the share filter, the capture and the two bridge methods the page calls", () => {

    const manifest = read("android/app/src/main/AndroidManifest.xml");

    assert.match(manifest, /<action android:name="android\.intent\.action\.SEND"\s*\/>/);
    assert.match(manifest, /<data android:mimeType="text\/plain"\s*\/>/);

    const java = read("android/app/src/main/java/com/lotusai/app/MainActivity.java");

    for (const name of ["takePendingShareText", "takePendingShareTitle"]) {

        assert.match(java, new RegExp(`@JavascriptInterface\\s+public String ${name}\\(\\)`), name);
        assert.ok(read("js/shareTarget.js").includes(`"${name}"`), name);
    }

    assert.match(java, /if \(savedInstanceState == null\) captureShare\(getIntent\(\)\)/);
    assert.match(java, /captureShare\(intent\)\) dispatchWebEvent\("lotus-native-share"\)/);
    assert.ok(read("js/shareTarget.js").includes('"lotus-native-share"'));
});

test("service worker: a page opened with a query is never cached under it", () => {

    const sw = read("sw.js");

    assert.match(sw, /function cacheKeyFor\(request\)/);
    assert.match(sw, /cache\.put\(cacheKeyFor\(request\), copy\)/);
    assert.ok(!/cache\.put\(request, copy\)/.test(sw.slice(sw.indexOf("async function networkFirst"), sw.indexOf("async function staleWhileRevalidate"))));
});

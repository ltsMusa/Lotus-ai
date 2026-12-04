// Video stüdyosu: senaryo okuyucu, zaman çizelgesi, istek tanıma, müzik notaları, WebM süre düzeltmesi,
// biçim seçimi ve sohbet kartı kuralları. DOM / ses / ağ yok: `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
    parseScenes, planTimeline, sceneAt, describeScenes, isVideoRequest, withOptions, videoName, autoSeconds,
    VIDEO_LIMITS, ASPECTS, THEME_KEYS, MUSIC_KEYS
} from "../js/video/sceneModel.js";
import { buildScore, STYLES, midiToFreq } from "../js/video/musicSynth.js";
import { patchWebmDuration, readWebmDuration } from "../js/video/webmFix.js";
import { pickFormat, bitrateFor } from "../js/video/recorder.js";
import { THEMES, rgba, sceneColors, shade } from "../js/video/themes.js";
import { mulberry32, hashSeed, easeOutCubic, easeInOutCubic, clamp } from "../js/video/animation.js";
import { describeFile, isVideoName, mimeForName } from "../js/fileDelivery.js";
import { buildSystemPrompt, buildCompactSystemPrompt } from "../js/prompts/systemPrompt.js";

const SCRIPT = `başlık: Lotus Tanıtım
tema: okyanus
müzik: enerjik
oran: dikey
---
# Merhaba Lotus
## Yapay zekâ ile video
süre: 4
---
## Neler var?
- Sohbet
- **Belge** hazırlar
- \`Video\` üretir
geçiş: kaydır
efekt: süzül
arka plan: dalga
---
> Basit olan güzeldir.
— Lotus
renk: #f06 #0033ff
---
## Teşekkürler
Görüşürüz`;

// ----------------------------------------------------------
// Script reader
// ----------------------------------------------------------

test("script: settings before the first scene, scenes split by ---", () => {

    const model = parseScenes(SCRIPT);

    assert.equal(model.title, "Lotus Tanıtım");
    assert.equal(model.theme, "ocean");
    assert.equal(model.music, "upbeat");
    assert.equal(model.aspect, "9:16");
    assert.equal(model.scenes.length, 4);
    assert.deepEqual(model.warnings, []);
});

test("script: what a scene holds and how it is laid out", () => {

    const [title, bullets, quote, text] = parseScenes(SCRIPT).scenes;

    assert.equal(title.title, "Merhaba Lotus");
    assert.equal(title.headline, "Yapay zekâ ile video");
    assert.equal(title.kind, "title");
    assert.equal(title.seconds, 4);

    assert.deepEqual(bullets.bullets, ["Sohbet", "Belge hazırlar", "Video üretir"], "emphasis marks are removed");
    assert.equal(bullets.kind, "bullets");
    assert.equal(bullets.transition, "slide");
    assert.equal(bullets.motion, "float");
    assert.equal(bullets.background, "waves");

    assert.equal(quote.quote, "Basit olan güzeldir.");
    assert.deepEqual(quote.lines, ["— Lotus"]);
    assert.equal(quote.kind, "quote");
    assert.deepEqual(quote.colors, ["#ff0066", "#0033ff"], "a #rgb colour is widened");

    assert.equal(text.kind, "text");
    assert.deepEqual(text.lines, ["Görüşürüz"]);
});

test("script: words people (and small models) write are understood", () => {

    const check = (line, key, value) => assert.equal(parseScenes(`${line}\n---\n# A`)[key], value, line);

    check("tema: Gün Batımı", "theme", "sunset");
    check("tema: GECE", "theme", "night");
    check("tema: kâğıt", "theme", "paper");
    check("tema: sunset", "theme", "sunset");
    check("tema: Gün batımı teması", "theme", "sunset");
    check("müzik: Sakin", "music", "calm");
    check("müzik: yok", "music", "none");
    check("müzik: müziksiz", "music", "none");
    check("müzik: epik", "music", "epic");
    check("oran: 9:16", "aspect", "9:16");
    check("oran: kare", "aspect", "1:1");
    check("oran: Yatay (16:9)", "aspect", "16:9");
    check("oran: Reels", "aspect", "9:16");
    check("**Tema:** neon", "theme", "neon");
    check("- müzik: epik", "music", "epic");
    check("Tema = orman", "theme", "forest");
    check("tema: bilinmeyen", "theme", "neon");
});

test("script: İ / ı and accents do not matter", () => {

    assert.equal(parseScenes("TEMA: GÜN BATIMI\n---\n# A").theme, "sunset");
    assert.equal(parseScenes("MÜZİK: SAKİN\n---\n# A").music, "calm");
    assert.equal(parseScenes("muzik: sakin\n---\n# A").music, "calm");
});

test("script: scene settings are limited to sensible values", () => {

    const scenes = parseScenes("# A\nsüre: 99\n---\n# B\nsüre: 0.2\n---\n# C\nsüre: abc\n---\n# D\nsüre: 2,5").scenes;

    assert.equal(scenes[0].seconds, VIDEO_LIMITS.sceneMax);
    assert.equal(scenes[1].seconds, VIDEO_LIMITS.sceneMin);
    assert.equal(scenes[2].seconds, autoSeconds(scenes[2]), "an unreadable number falls back to the automatic length");
    assert.equal(scenes[3].seconds, 2.5, "a decimal comma works");
});

test("script: nothing is lost when the model wraps it in a code fence or forgets the ---", () => {

    const fenced = parseScenes("```sahne\n# Bir\n---\n# İki\n```");

    assert.equal(fenced.scenes.length, 2);

    const noRules = parseScenes("# Bir\nmetin\n# İki\nmetin\n## Üç");

    assert.equal(noRules.scenes.length, 2, "a second big heading starts a new scene; a ## after it stays in that scene");
    assert.equal(noRules.scenes[1].headline, "Üç");

    const pair = parseScenes("# Başlık\n## Alt başlık\nmetin");

    assert.equal(pair.scenes.length, 1, "a title with its subtitle is one scene");

    const onlySmall = parseScenes("## Bir\n- a\n## İki\n- b\n## Üç\n- c");

    assert.equal(onlySmall.scenes.length, 3, "with no big heading at all, each ## starts a scene");
});

test("script: empty, junk and hostile input", () => {

    assert.equal(parseScenes("").scenes.length, 0);
    assert.equal(parseScenes(null).scenes.length, 0);
    assert.equal(parseScenes("---\n---\n---").scenes.length, 0);
    assert.equal(parseScenes("tema: neon").scenes.length, 0, "settings alone are not a video");

    const html = parseScenes("# <img src=x onerror=alert(1)>\n![a](http://x/y.png)\n[bağlantı](http://x)").scenes[0];

    assert.equal(html.title, "<img src=x onerror=alert(1)>", "kept as plain text (it is only drawn on a canvas, never inserted as HTML)");
    assert.ok(!html.lines.join(" ").includes("http"), "images and link addresses are dropped");
    assert.equal(html.lines[0], "bağlantı");
});

test("script: limits on scenes, bullets, length and size", () => {

    const many = parseScenes(Array.from({ length: 30 }, (_, i) => `# Sahne ${i}\nsüre: 6`).join("\n---\n"));

    assert.equal(many.scenes.length, VIDEO_LIMITS.scenes);
    assert.ok(many.seconds <= VIDEO_LIMITS.seconds + 0.5, `total ${many.seconds}`);
    assert.ok(many.warnings.length >= 1);

    const bullets = parseScenes(`## Liste\n${Array.from({ length: 12 }, (_, i) => `- madde ${i}`).join("\n")}`).scenes[0];

    assert.equal(bullets.bullets.length, VIDEO_LIMITS.bullets);

    const long = parseScenes(`# ${"a ".repeat(500)}`).scenes[0];

    assert.ok(long.title.length <= 90);

    const huge = parseScenes(`# x\n---\n${"# y\n---\n".repeat(20_000)}`);

    assert.ok(huge.scenes.length <= VIDEO_LIMITS.scenes);
    assert.ok(huge.warnings.length >= 1);
});

test("script: every scene gets a transition and a camera move; the first one fades in", () => {

    const model = parseScenes("# A\n---\n# B\n---\n# C\n---\n# D\n---\n# E");

    assert.equal(model.scenes[0].transition, "fade");
    assert.ok(model.scenes.every(scene => ["fade", "slide", "zoom", "wipe"].includes(scene.transition)));
    assert.ok(model.scenes.every(scene => ["zoom-in", "zoom-out", "pan", "float", "none"].includes(scene.motion)));
    assert.ok(new Set(model.scenes.map(scene => scene.transition)).size > 1, "not the same transition every time");
});

test("script: automatic length follows the amount of text", () => {

    const short = parseScenes("# Selam").scenes[0].seconds;
    const long = parseScenes("## Başlık\n- bir iki üç dört beş\n- altı yedi sekiz dokuz on\n- on bir on iki on üç\n- on dört on beş").scenes[0].seconds;

    assert.ok(short >= 2.5 && short <= 4, short);
    assert.ok(long > short, `${long} > ${short}`);
    assert.ok(long <= 9);
});

test("script: studio choices replace settings without touching the scenes", () => {

    const model = parseScenes(SCRIPT);

    const changed = withOptions(model, { aspect: "1:1", theme: "paper", music: "none" });

    assert.deepEqual([changed.aspect, changed.theme, changed.music], ["1:1", "paper", "none"]);
    assert.equal(changed.scenes, model.scenes);

    const same = withOptions(model, { aspect: "4:3", theme: "x", music: "y" });

    assert.deepEqual([same.aspect, same.theme, same.music], ["9:16", "ocean", "upbeat"], "unknown values are ignored");
});

test("script: every aspect, theme and music key is defined", () => {

    for (const aspect of Object.values(ASPECTS)) assert.ok(aspect.width > 0 && aspect.height > 0 && aspect.width % 2 === 0 && aspect.height % 2 === 0);

    for (const key of THEME_KEYS) assert.ok(THEMES[key], key);

    for (const key of MUSIC_KEYS) assert.ok(key === "none" || STYLES[key], key);
});

test("script: the video's file name follows the real container", () => {

    assert.equal(videoName("tanitim.mp4", "webm"), "tanitim.webm");
    assert.equal(videoName("tanitim", "mp4"), "tanitim.mp4");
    assert.equal(videoName("", "mp4"), "video.mp4");
    assert.equal(videoName("a.b.mp4", "webm"), "a.b.webm");
});

// ----------------------------------------------------------
// Timeline
// ----------------------------------------------------------

test("timeline: scenes overlap while they change, total is the sum minus the overlaps", () => {

    const model = parseScenes("# A\nsüre: 4\n---\n# B\nsüre: 4\n---\n# C\nsüre: 4");

    const timeline = planTimeline(model);

    assert.equal(timeline.items.length, 3);
    assert.equal(timeline.items[0].start, 0);
    assert.ok(timeline.items[1].start < timeline.items[0].end, "B starts before A ends");
    assert.ok(timeline.items[1].start > timeline.items[0].start);
    assert.equal(timeline.items[2].overlapNext, 0, "the last scene has nothing after it");

    const overlaps = timeline.items.reduce((sum, item) => sum + item.overlapNext, 0);

    assert.ok(Math.abs(timeline.total - (12 - overlaps)) < 1e-9);
    assert.equal(model.seconds, timeline.total);
});

test("timeline: the overlap is never more than a third of a short scene", () => {

    const model = parseScenes("# A\nsüre: 1.5\n---\n# B\nsüre: 1.5");

    const [first] = planTimeline(model).items;

    assert.ok(first.overlapNext <= 1.5 * 0.35 + 1e-9);
});

test("timeline: sceneAt finds one scene, or two while changing, at every moment", () => {

    const model = parseScenes("# A\nsüre: 4\n---\n# B\nsüre: 4\n---\n# C\nsüre: 4");

    const timeline = planTimeline(model);

    assert.deepEqual(sceneAt(timeline, 0), { a: 0, b: -1, progress: 0 });

    const middle = sceneAt(timeline, (timeline.items[1].start + timeline.items[0].end) / 2);

    assert.equal(middle.a, 0);
    assert.equal(middle.b, 1);
    assert.ok(middle.progress > 0.3 && middle.progress < 0.7, middle.progress);

    assert.equal(sceneAt(timeline, timeline.items[1].start + 1.5).a, 1);
    assert.equal(sceneAt(timeline, timeline.total).a, 2);
    assert.equal(sceneAt(timeline, timeline.total + 50).a, 2, "after the end: the last scene");
    assert.equal(sceneAt(timeline, -3).a, 0, "before the start: the first scene");

    // a sweep across the whole video never gives a bad scene number, and progress only rises inside a change
    let last = 0;

    for (let t = 0; t <= timeline.total; t += 0.04) {

        const at = sceneAt(timeline, t);

        assert.ok(at.a >= 0 && at.a < 3, `t=${t}`);
        assert.ok(at.b === -1 || at.b === at.a + 1);
        assert.ok(at.progress >= 0 && at.progress <= 1);
        assert.ok(at.a >= last, "scenes never go backwards");

        last = at.a;
    }

    assert.deepEqual(sceneAt({ items: [], total: 0 }, 1), { a: -1, b: -1, progress: 0 });
});

test("describe: the card's line before anything is built", () => {

    assert.match(describeScenes(SCRIPT), /^4 sahne · 0:\d\d$/);
    assert.equal(describeScenes(""), "");
    assert.equal(describeScenes("tema: neon"), "");
});

// ----------------------------------------------------------
// Does the message ask for a video?
// ----------------------------------------------------------

test("request: asks for a video", () => {

    for (const text of [
        "Lotus için tanıtım videosu yap", "bana bir video hazırla", "kısa bir reels videosu oluştur", "make a video about cats",
        "animasyon yapar mısın", "video yapsana", "Şu konuda 30 saniyelik video üret", "video için senaryo yaz",
        "dikey bir tiktok videosu tasarla", "Bana doğum günü videosu çek", "Create a short video about space"
    ]) assert.equal(isVideoRequest(text), true, text);
});

test("request: other things that mention video are not video requests", () => {

    for (const text of [
        "bu videoyu özetle", "youtube videosu indir", "videodan metin çıkar", "video nasıl izlenir", "selam", "video formatları nelerdir",
        "PDF yap", "video oynatıcı kodu yaz", "video editörü uygulaması yap", "sunum yap", "", "   "
    ]) assert.equal(isVideoRequest(text), false, text);

    assert.equal(isVideoRequest(null), false);
    assert.equal(isVideoRequest(undefined), false);
});

test("request: the system prompt teaches the scene format only when asked", () => {

    assert.match(buildSystemPrompt({ userMessage: "bana tanıtım videosu yap" }), /VİDEO YAPMA/);
    assert.doesNotMatch(buildSystemPrompt({ userMessage: "selam" }), /VİDEO YAPMA/);
    assert.match(buildCompactSystemPrompt({ userMessage: "video yap" }), /sahne/);
    assert.doesNotMatch(buildCompactSystemPrompt({ userMessage: "selam" }), /sahne/);
});

test("request: the example in the prompt is a valid script", () => {

    const prompt = buildSystemPrompt({ userMessage: "video yap" });

    const example = prompt.match(/```sahne[^\n]*\n([\s\S]*?)```/)?.[1];

    assert.ok(example, "the prompt has an example block");

    const model = parseScenes(example);

    assert.equal(model.scenes.length, 4);
    assert.deepEqual(model.warnings, []);
    assert.equal(model.theme, "neon");
    assert.equal(model.music, "upbeat");
    assert.deepEqual(model.scenes.map(scene => scene.kind), ["title", "bullets", "quote", "text"]);
});

// ----------------------------------------------------------
// Chat card: which blocks are videos
// ----------------------------------------------------------

test("card: a ```sahne block is always a video script", () => {

    for (const info of ['sahne file="tanitim.mp4"', "sahne", "video tanitim.webm", 'markdown file="a.mp4"', 'sahne file="x.txt"', 'sahne file="tan"']) {

        const file = describeFile(info, "# A");

        assert.equal(file.video, true, info);
        assert.equal(file.explicit, true, info);
        assert.equal(file.previewable, false, info);
        assert.equal(file.label, "Video senaryosu", info);
        assert.ok(isVideoName(file.name), `${info} → ${file.name}`);
    }

    assert.equal(describeFile('sahne file="tanitim.mp4"', "# A").name, "tanitim.mp4");
    assert.equal(describeFile("sahne", "# A").name, "video.mp4");
    assert.equal(describeFile('sahne file="x.txt"', "# A").name, "x.mp4");
    assert.equal(describeFile("video tanitim.webm", "# A").name, "tanitim.webm");
});

test("card: other blocks are not touched", () => {

    assert.equal(describeFile('html file="index.html"', "<p>x</p>").video, false);
    assert.equal(describeFile("python", "print(1)").video, false);
    assert.equal(describeFile('pdf file="rapor.pdf"', "# A").video, false);
    assert.equal(describeFile('pdf file="rapor.pdf"', "# A").previewable, true);
});

test("card: video file types have a type", () => {

    assert.equal(mimeForName("a.mp4"), "video/mp4");
    assert.equal(mimeForName("a.webm"), "video/webm");
    assert.equal(isVideoName("a.MP4"), true);
    assert.equal(isVideoName("a.mp3"), false);
    assert.equal(isVideoName(""), false);
});

test("android: the app may save mp4 and webm files under their own names", () => {

    const java = readFileSync(new URL("../android/app/src/main/java/com/lotusai/app/MainActivity.java", import.meta.url), "utf8");

    assert.match(java, /"video\/mp4"\.equals\(mime\)/);
    assert.match(java, /"video\/webm"\.equals\(mime\)/);
});

// ----------------------------------------------------------
// Music notes
// ----------------------------------------------------------

test("music: no style, no notes", () => {

    assert.deepEqual(buildScore("none", 30, 1), []);
    assert.deepEqual(buildScore("bilinmeyen", 30, 1), []);
    assert.deepEqual(buildScore("calm", 0, 1), []);
    assert.deepEqual(buildScore("calm", -5, 1), []);
    assert.deepEqual(buildScore("calm", NaN, 1), []);
});

test("music: the same seed gives the same piece, another seed another key", () => {

    for (const style of ["calm", "upbeat", "epic"]) {

        assert.deepEqual(buildScore(style, 20, 7), buildScore(style, 20, 7), style);
    }

    const keys = new Set(Array.from({ length: 12 }, (_, seed) => buildScore("calm", 20, seed)[0].freq));

    assert.ok(keys.size > 1, "different seeds do not all sound the same");
});

test("music: notes are in order, inside the video, and sound sensible", () => {

    for (const style of ["calm", "upbeat", "epic"]) for (const seconds of [3, 20, 90]) {

        const score = buildScore(style, seconds, 3);

        assert.ok(score.length > 5, `${style} ${seconds}`);
        assert.ok(score.length < 4000, `${style} ${seconds}: ${score.length} notes`);

        let last = -1;

        for (const note of score) {

            assert.ok(note.t >= last, "sorted by time");
            assert.ok(note.t >= 0 && note.t < seconds + 0.25, `${style}: note at ${note.t}`);
            assert.ok(note.dur > 0 && note.dur < 12);
            assert.ok(note.vel > 0 && note.vel <= 1);
            assert.ok(note.freq === 0 || (note.freq >= 28 && note.freq <= 4200), `${style}: ${note.kind} at ${note.freq} Hz`);

            last = note.t;
        }
    }
});

test("music: each style plays its own instruments", () => {

    const kinds = style => new Set(buildScore(style, 40, 1).map(note => note.kind));

    for (const kind of ["pad", "bass", "arp"]) assert.ok(kinds("calm").has(kind), `calm ${kind}`);

    assert.ok(!kinds("calm").has("kick"), "calm has no drums");

    for (const kind of ["pad", "bass", "kick", "snare", "hat", "stab"]) assert.ok(kinds("upbeat").has(kind), `upbeat ${kind}`);

    for (const kind of ["pad", "bass", "taiko", "swell", "crash"]) assert.ok(kinds("epic").has(kind), `epic ${kind}`);
});

test("music: a drum note carries no pitch; a pitched one does", () => {

    const score = buildScore("upbeat", 20, 1);

    for (const note of score) {

        if (["kick", "snare", "hat", "taiko", "swell", "crash"].includes(note.kind)) assert.equal(note.freq, 0, note.kind);
        else assert.ok(note.freq > 0, note.kind);
    }
});

test("music: pitch helper", () => {

    assert.ok(Math.abs(midiToFreq(69) - 440) < 1e-9);
    assert.ok(Math.abs(midiToFreq(81) - 880) < 1e-9);
    assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 1e-3);
});

test("music: it starts quietly (a short intro) and ends inside the video", () => {

    const upbeat = buildScore("upbeat", 30, 1);

    assert.ok(!upbeat.some(note => note.kind === "kick" && note.t < 1.5), "the drums come in after the first bar");
    assert.ok(Math.max(...upbeat.map(note => note.t)) < 30.25);
});

// ----------------------------------------------------------
// WebM duration
// ----------------------------------------------------------

const bytesOf = (...parts) => Uint8Array.from(parts.flat());

/** An EBML element with a 1-byte size. */
function element(id, payload, sizeLength = 1) {

    const size = [];

    let rest = payload.length;

    for (let index = 0; index < sizeLength; index++) { size.unshift(rest % 256); rest = Math.floor(rest / 256); }

    size[0] |= 0x80 >> (sizeLength - 1);

    return [...id, ...size, ...payload];
}

/** A tiny but structurally valid WebM, shaped like MediaRecorder's: header, Segment (unknown size), Info, Tracks, Cluster. */
function fakeWebm({ withDuration = false, segmentSize = null, infoSizeLength = 1 } = {}) {

    const header = element([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);

    const scale = element([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]);

    const app = element([0x4d, 0x80], [...Buffer.from("Chrome")]);

    const duration = withDuration ? element([0x44, 0x89], [0x40, 0x59, 0, 0, 0, 0, 0, 0]) : [];

    const info = element([0x15, 0x49, 0xa9, 0x66], [...scale, ...app, ...duration], infoSizeLength);

    const tracks = element([0x16, 0x54, 0xae, 0x6b], [0xae, 0x83, 0xd7, 0x81, 0x01]);

    const cluster = [0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xe7, 0x81, 0x00, 0xa3, 0x84, 0x81, 0x00, 0x80, 0x11];

    const body = [...info, ...tracks, ...cluster];

    const size = segmentSize === null
        ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]
        : [0x01, 0, 0, 0, 0, 0, 0, 0].map((value, index) => index === 0 ? value : (segmentSize >> (8 * (7 - index))) & 255);

    if (segmentSize !== null) {

        const full = body.length;

        for (let index = 7; index >= 1; index--) size[index] = (full >> (8 * (7 - index))) & 255;
    }

    return bytesOf(header, [0x18, 0x53, 0x80, 0x67], size, body);
}

test("webm: a recording without a length gets one", () => {

    const raw = fakeWebm();

    assert.equal(readWebmDuration(raw), null);

    const patched = patchWebmDuration(raw, 12.5);

    assert.notEqual(patched, raw);
    assert.equal(patched.length, raw.length + 11);
    assert.ok(Math.abs(readWebmDuration(patched) - 12.5) < 1e-6, String(readWebmDuration(patched)));
});

test("webm: nothing but the Info part changes", () => {

    const raw = fakeWebm();

    const patched = patchWebmDuration(raw, 3);

    const infoAt = raw.findIndex((value, index) => value === 0x15 && raw[index + 1] === 0x49 && raw[index + 2] === 0xa9 && raw[index + 3] === 0x66);

    // everything before the Info size byte is identical…
    assert.deepEqual(patched.subarray(0, infoAt + 4), raw.subarray(0, infoAt + 4));

    // …and the Tracks and the Cluster after it are byte for byte the same
    const tracksAt = raw.findIndex((value, index) => value === 0x16 && raw[index + 1] === 0x54 && raw[index + 2] === 0xae && raw[index + 3] === 0x6b);

    assert.deepEqual(patched.subarray(tracksAt + 11), raw.subarray(tracksAt));
});

test("webm: a known Segment size grows with the new element; wider size fields work too", () => {

    const raw = fakeWebm({ segmentSize: 0 });

    const patched = patchWebmDuration(raw, 9);

    assert.ok(Math.abs(readWebmDuration(patched) - 9) < 1e-6);

    const segmentAt = raw.findIndex((value, index) => value === 0x18 && raw[index + 1] === 0x53 && raw[index + 2] === 0x80 && raw[index + 3] === 0x67);

    const sizeOf = array => array.subarray(segmentAt + 5, segmentAt + 12).reduce((sum, value) => sum * 256 + value, 0);

    assert.equal(sizeOf(patched), sizeOf(raw) + 11);

    const wide = patchWebmDuration(fakeWebm({ infoSizeLength: 4 }), 5);

    assert.ok(Math.abs(readWebmDuration(wide) - 5) < 1e-6);
});

test("webm: a file that already has a length, or is not a WebM, comes back as it was", () => {

    const has = fakeWebm({ withDuration: true });

    assert.equal(patchWebmDuration(has, 20), has);
    assert.ok(Math.abs(readWebmDuration(has) - 0.1) < 1e-9, "100 ticks of 1 ms");

    const text = new TextEncoder().encode("this is not a video at all, just some text here");

    assert.equal(patchWebmDuration(text, 5), text);
    assert.equal(patchWebmDuration(new Uint8Array(0), 5).length, 0);
    assert.equal(patchWebmDuration(new Uint8Array(100), 5).length, 100);

    const raw = fakeWebm();

    assert.equal(patchWebmDuration(raw, 0), raw);
    assert.equal(patchWebmDuration(raw, -4), raw);
    assert.equal(patchWebmDuration(raw, NaN), raw);
    assert.equal(patchWebmDuration(raw, Infinity), raw);
    assert.equal(readWebmDuration(text), null);
});

test("webm: truncated or damaged files do not crash it", () => {

    const raw = fakeWebm();

    for (let cut = 0; cut < raw.length; cut += 3) {

        assert.doesNotThrow(() => patchWebmDuration(raw.subarray(0, cut), 5), `cut at ${cut}`);
        assert.doesNotThrow(() => readWebmDuration(raw.subarray(0, cut)));
    }

    const random = mulberry32(5);

    for (let round = 0; round < 200; round++) {

        const noisy = raw.slice();

        for (let hit = 0; hit < 3; hit++) noisy[Math.floor(random() * noisy.length)] = Math.floor(random() * 256);

        assert.doesNotThrow(() => patchWebmDuration(noisy, 7), `round ${round}`);
    }
});

// ----------------------------------------------------------
// Recorder: choosing a format
// ----------------------------------------------------------

test("format: phones that can record H.264 get MP4; others get WebM", () => {

    const all = () => true;

    assert.deepEqual(pickFormat(all, true), { mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" });

    const webmOnly = type => type.startsWith("video/webm");

    assert.deepEqual(pickFormat(webmOnly, true), { mime: "video/webm;codecs=vp9,opus", ext: "webm" });

    const vp8Only = type => type === "video/webm;codecs=vp8,opus" || type === "video/webm";

    assert.deepEqual(pickFormat(vp8Only, true), { mime: "video/webm;codecs=vp8,opus", ext: "webm" });

    assert.deepEqual(pickFormat(type => type === "video/webm", true), { mime: "video/webm", ext: "webm" });
});

test("format: a plain video/mp4 is never chosen (some browsers put VP9 in it)", () => {

    const onlyPlainMp4 = type => type === "video/mp4";

    assert.equal(pickFormat(onlyPlainMp4, true), null);
    assert.equal(pickFormat(onlyPlainMp4, false), null);
});

test("format: without music the list has no audio codec; nothing supported means null; a throwing check is survived", () => {

    assert.deepEqual(pickFormat(() => true, false), { mime: "video/mp4;codecs=avc1.42E01E", ext: "mp4" });
    assert.deepEqual(pickFormat(type => type.startsWith("video/webm"), false), { mime: "video/webm;codecs=vp9", ext: "webm" });
    assert.equal(pickFormat(() => false, true), null);

    assert.deepEqual(pickFormat(type => { if (type.includes("mp4")) throw new Error("boom"); return true; }, true), { mime: "video/webm;codecs=vp9,opus", ext: "webm" });
});

test("format: bitrate grows with the picture but stays in bounds", () => {

    const landscape = bitrateFor(1280, 720);

    assert.ok(landscape >= 1_500_000 && landscape <= 4_000_000, String(landscape));
    assert.equal(bitrateFor(1280, 720), bitrateFor(720, 1280));
    assert.ok(bitrateFor(960, 960) > bitrateFor(320, 240));
    assert.equal(bitrateFor(100, 100), 1_500_000);
    assert.equal(bitrateFor(4000, 4000), 4_000_000);
});

// ----------------------------------------------------------
// Colours and motion helpers
// ----------------------------------------------------------

test("themes: every theme is complete and readable", () => {

    for (const key of THEME_KEYS) {

        const theme = THEMES[key];

        assert.equal(theme.bg.length, 3, key);
        assert.ok([theme.accent, theme.accent2, theme.text, theme.muted, ...theme.bg].every(color => /^#[0-9a-f]{6}$/i.test(color)), key);
        assert.equal(theme.patterns.length, 2, key);
        assert.ok(theme.patterns.every(pattern => ["waves", "stars", "grid", "bokeh", "aurora", "stripes"].includes(pattern)), key);

        // text must stand out from the darkest background colour
        const luminance = color => { const n = parseInt(color.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };

        assert.ok(Math.abs(luminance(theme.text) - luminance(theme.bg[0])) > 0.6, `${key} contrast`);
    }
});

test("themes: colour helpers", () => {

    assert.equal(rgba("#ff0000", 0.5), "rgba(255, 0, 0, 0.5)");
    assert.equal(rgba("#f00", 2), "rgba(255, 0, 0, 1)");
    assert.equal(shade("#808080", -0.5), "#404040");
    assert.equal(shade("#000000", 1), "#ffffff");

    const own = sceneColors(THEMES.neon, { colors: ["#ff0066", "#0033ff"] });

    assert.equal(own.bg.length, 3);
    assert.notEqual(own.bg[0], THEMES.neon.bg[0]);

    assert.deepEqual(sceneColors(THEMES.neon, { colors: [] }), { bg: THEMES.neon.bg, accent: THEMES.neon.accent, accent2: THEMES.neon.accent2 });
    assert.equal(sceneColors(THEMES.neon, { colors: ["#ff0066"] }).bg.length, 3, "one colour is enough");
});

test("animation: easing and the seeded random generator", () => {

    assert.equal(easeOutCubic(0), 0);
    assert.equal(easeOutCubic(1), 1);
    assert.equal(easeOutCubic(-5), 0);
    assert.equal(easeOutCubic(9), 1);
    assert.ok(easeInOutCubic(0.25) < 0.25 && easeInOutCubic(0.75) > 0.75);
    assert.equal(clamp(5, 0, 1), 1);

    const a = mulberry32(42);
    const b = mulberry32(42);

    const first = Array.from({ length: 5 }, a);

    assert.deepEqual(first, Array.from({ length: 5 }, b));
    assert.ok(first.every(value => value >= 0 && value < 1));
    assert.notDeepEqual(first, Array.from({ length: 5 }, mulberry32(43)));

    assert.equal(hashSeed("abc"), hashSeed("abc"));
    assert.notEqual(hashSeed("abc"), hashSeed("abd"));
    assert.ok(Number.isInteger(hashSeed("")));
});

test("offline: every video module is in the service worker's file list", () => {

    const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");

    for (const name of ["animation", "frameRenderer", "musicSynth", "recorder", "sceneModel", "themes", "videoStudio", "webmFix"]) {

        assert.ok(worker.includes(`"./js/video/${name}.js"`), name);
    }
});

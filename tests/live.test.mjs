// Tests for the live voice chat (js/live/*): sentence chunker, voice-activity detector,
// WAV encoding, transcript rules, turn-taking, voice choice. Run:  node --test tests/live.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createChunker, CODE_NOTE, TABLE_NOTE } from "../js/live/speechChunker.js";
import { createVad, rms, VAD_DEFAULTS } from "../js/live/vad.js";
import { concatFloat32, downsample, encodeWav, peak, TARGET_RATE } from "../js/live/pcm.js";
import { chooseEngine, cleanTranscript, whisperError, MIN_PEAK } from "../js/live/transcript.js";
import { initialState, reduce, statusText } from "../js/live/liveFlow.js";
import { pickVoice, voiceScore, watchdogMs, createSpeaker } from "../js/live/speaker.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------- chunker

/** Feeds `text` to a chunker the way a stream does (a few characters at a time). */
function streamed(text, step = 7, options) {

    const chunker = createChunker(options);
    const pieces = [];

    for (let end = step; end < text.length + step; end += step) pieces.push(...chunker.push(text.slice(0, end)));

    pieces.push(...chunker.finish(text));

    return pieces;
}

test("chunker: complete sentences come out while the rest is still being written", () => {

    const chunker = createChunker();

    assert.deepEqual(chunker.push("Merhaba, ben Lotus. Sana bugün nasıl yardımcı olabilirim? Ba"), ["Merhaba, ben Lotus."], "short first piece releases early");

    const more = chunker.push("Merhaba, ben Lotus. Sana bugün nasıl yardımcı olabilirim? Bana bir konu söyle, birlikte bakalım. Bir sonraki");

    assert.ok(more.length >= 1 && more.join(" ").includes("Sana bugün nasıl yardımcı olabilirim?"), more);
    assert.ok(!more.join(" ").includes("Bir sonraki"), "an unfinished sentence is held back");

    assert.deepEqual(chunker.finish("Merhaba, ben Lotus. Sana bugün nasıl yardımcı olabilirim? Bana bir konu söyle, birlikte bakalım. Bir sonraki adım budur."), ["Bir sonraki adım budur."]);
});

test("chunker: nothing is lost or repeated, however the text is cut", () => {

    const text = "Önce şunu söyleyeyim: bu bir deneme. İkincisi, biraz daha uzun bir cümle olsun ki parçalar birleşsin! Üçüncü? Evet, üçüncü. Son cümle de burada biter.";

    const spoken = value => value.join(" ");

    const whole = spoken(createChunker().finish(text));

    for (const step of [1, 3, 7, 19, 64]) assert.equal(spoken(streamed(text, step)), whole, `step ${step}`);

    assert.match(whole, /Önce şunu söyleyeyim: bu bir deneme\./);
    assert.match(whole, /Son cümle de burada biter\.$/);
});

test("chunker: abbreviations, ordinals and numbers do not end a sentence", () => {

    const text = "Dr. Ayşe Yılmaz 3.5 saat sonra geldi, 2. gün ise gelmedi. Fiyat 12.50 lira, vb. şeyler de var. Bitti.";

    const out = createChunker({ firstMin: 5, min: 5 }).finish(text);

    assert.ok(out.some(piece => piece.includes("Dr. Ayşe Yılmaz 3.5 saat sonra geldi, 2. gün ise gelmedi.")), out);
    assert.ok(out.some(piece => piece.includes("Fiyat 12.50 lira, vb. şeyler de var.")), out);
});

test("chunker: short sentences are joined, the first piece may be shorter", () => {

    const chunker = createChunker({ firstMin: 14, min: 44 });

    const first = chunker.push("Tamam. Hemen bakıyorum, bir saniye. ");

    assert.deepEqual(first, ["Tamam. Hemen bakıyorum, bir saniye."], "the first piece is released as soon as it passes firstMin");

    const rest = chunker.finish("Tamam. Hemen bakıyorum, bir saniye. Evet. Peki. Olur. Hadi bakalım.");

    assert.deepEqual(rest, ["Evet. Peki. Olur. Hadi bakalım."], "later short sentences wait and travel together");
});

test("chunker: an over-long sentence is cut at a comma, not in the middle of a word", () => {

    const long = `${"Bu çok uzun bir cümle, ".repeat(24)}ve burada bitiyor.`;

    const out = createChunker({ max: 100 }).finish(long);

    assert.ok(out.length > 3);

    for (const piece of out) {

        assert.ok(piece.length <= 101, piece.length);
        assert.ok(!/\s$/.test(piece));
    }

    assert.equal(out.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " ").replace(/,\s/g, ", "));
});

test("chunker: code blocks and tables are not read, one note is spoken instead", () => {

    const text = "Şöyle yapabilirsin:\n```js\nconsole.log('merhaba');\n```\nBu kod bir satır yazar.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nTablo bu.";

    const out = createChunker({ firstMin: 5, min: 5 }).finish(text);

    const all = out.join(" | ");

    assert.ok(!all.includes("console"), all);
    assert.ok(!all.includes("|---"), all);
    assert.ok(out.includes(CODE_NOTE), out);
    assert.ok(out.includes(TABLE_NOTE), out);
    assert.equal(out.filter(piece => piece === CODE_NOTE).length, 1);
    assert.ok(out.indexOf("Şöyle yapabilirsin:") < out.indexOf(CODE_NOTE), "what comes before the code is spoken before the note");
});

test("chunker: an unfinished code block is held until it closes (and is never read)", () => {

    const chunker = createChunker({ firstMin: 5, min: 5 });

    assert.deepEqual(chunker.push("Bak: bu iş görür.\n```python\nprint(1)\nprint("), ["Bak: bu iş görür."]);
    assert.deepEqual(chunker.push("Bak: bu iş görür.\n```python\nprint(1)\nprint(2)\n```\nHazır."), [CODE_NOTE]);
    assert.deepEqual(chunker.finish("Bak: bu iş görür.\n```python\nprint(1)\nprint(2)\n```\nHazır."), ["Hazır."]);
});

test("chunker: markdown is cleaned and empty pieces are dropped", () => {

    const out = createChunker({ firstMin: 3, min: 3 }).finish("## Başlık\n\n- **Birinci** madde\n- [Bağlantı](https://example.com) var\n\n---\n\n😀");

    const all = out.join(" ");

    assert.ok(!/[#*\[\]()]|https?:/.test(all), all);
    assert.ok(all.includes("Birinci madde"));
    assert.ok(all.includes("Bağlantı var"));
});

test("chunker: a rewritten text (a thinking block removed) does not repeat what was said", () => {

    const chunker = createChunker({ firstMin: 5, min: 5 });

    const said = chunker.push("Birinci cümle burada. İkinci cümle de burada. Üçün");

    assert.ok(said.length >= 1);

    const again = chunker.push("Birinci cümle burada. İkinci cümle de burada. Üçüncü cümle yeni. Dör");

    assert.ok(!again.join(" ").includes("Birinci"), again);
});

// ---------------------------------------------------------------- VAD

/** Runs levels at 50 ms steps, returns the events with their time. */
function runVad(vad, levels, step = 50) {

    const events = [];

    levels.forEach((level, index) => {

        const event = vad.feed(level, index * step);

        if (event) events.push([event, index * step]);
    });

    return events;
}

const loud = (count, value = 0.2) => Array(count).fill(value);
const quiet = (count, value = 0.003) => Array(count).fill(value);

test("vad: a sentence starts after a short sustained rise and ends after a pause", () => {

    const events = runVad(createVad(), [...quiet(10), ...loud(20), ...quiet(30)]);

    assert.deepEqual(events.map(event => event[0]), ["start", "end"]);

    // started ~120 ms after the first loud block (index 10 → 500 ms); ended ≥ 950 ms after the quiet began (index 30 → 1500 ms)
    assert.ok(events[0][1] >= 500 + VAD_DEFAULTS.startMs - 50 && events[0][1] <= 700, events[0]);
    assert.ok(events[1][1] >= 1500 + VAD_DEFAULTS.endMs - 50, events[1]);
});

test("vad: a breath between words does not cut the sentence", () => {

    const events = runVad(createVad(), [...quiet(10), ...loud(10), ...quiet(8), ...loud(10), ...quiet(30)]);

    assert.deepEqual(events.map(event => event[0]), ["start", "end"], "one utterance, not two");
});

test("vad: a cough or knock shorter than the minimum is a 'cancel', not a sentence", () => {

    const events = runVad(createVad(), [...quiet(10), ...loud(4), ...quiet(40)]);

    assert.deepEqual(events.map(event => event[0]), ["start", "cancel"]);
});

test("vad: a steady noisy room is learned and not mistaken for speech", () => {

    const levels = [...quiet(40, 0.02), ...Array(60).fill(0.022)];

    assert.deepEqual(runVad(createVad(), levels), [], "the fan is the floor");

    // …but real speech on top of that noise still starts it
    const vad = createVad();

    const events = runVad(vad, [...quiet(60, 0.02), ...loud(20, 0.25), ...quiet(30, 0.02)]);

    assert.deepEqual(events.map(event => event[0]), ["start", "end"]);
});

test("vad: nothing below the minimum level ever starts, and silence stays silent", () => {

    assert.deepEqual(runVad(createVad(), quiet(200, 0.004)), []);
    assert.deepEqual(runVad(createVad(), [NaN, undefined, -1, Infinity].concat(quiet(5))), ["start"].slice(0, 0));
});

test("vad: a speech that never stops is ended at the maximum length", () => {

    const vad = createVad({ maxSpeechMs: 2000 });

    const events = runVad(vad, [...quiet(5), ...loud(80)]);

    assert.deepEqual(events.map(event => event[0]).slice(0, 2), ["start", "toolong"]);
});

test("vad: a short dip between syllables does not restart the start timer, a long one does", () => {

    // 380 ms to start (the interrupting setting), speech with a 100 ms dip every 300 ms
    const wobble = [];

    for (let index = 0; index < 8; index += 1) wobble.push(...loud(5, 0.2), ...quiet(2, 0.004));

    const events = runVad(createVad({ margin: 4.5, minLevel: 0.05, startMs: 380 }), [...quiet(10), ...wobble, ...quiet(30)]);

    assert.deepEqual(events.map(event => event[0]), ["start", "end"], "the wobbling voice still counts");

    // the same loud/quiet rhythm, but with 300 ms pauses: separate bursts, never 380 ms in a row
    const bursts = [];

    for (let index = 0; index < 6; index += 1) bursts.push(...loud(5, 0.2), ...quiet(6, 0.004));

    assert.deepEqual(runVad(createVad({ margin: 4.5, minLevel: 0.05, startMs: 380 }), [...quiet(10), ...bursts, ...quiet(30)]), [], "knocks with real pauses are not a voice");
});

test("vad: configure() changes the thresholds without forgetting a sentence in progress", () => {

    const vad = createVad({ margin: 4.5, minLevel: 0.05, startMs: 380 });

    const events = runVad(vad, [...quiet(10), ...loud(12, 0.2)]);

    assert.deepEqual(events.map(event => event[0]), ["start"]);

    vad.configure({ minLevel: VAD_DEFAULTS.minLevel, margin: VAD_DEFAULTS.margin, startMs: VAD_DEFAULTS.startMs });

    assert.ok(vad.speaking, "still inside the sentence");

    const rest = [];

    [...loud(5, 0.2), ...quiet(30)].forEach((level, index) => {

        const event = vad.feed(level, 10000 + index * 50);

        if (event) rest.push(event);
    });

    assert.deepEqual(rest, ["end"]);
});

test("vad: rms of a block", () => {

    assert.equal(rms([]), 0);
    assert.equal(rms(undefined), 0);
    assert.ok(Math.abs(rms([0.5, -0.5, 0.5, -0.5]) - 0.5) < 1e-9);
});

// ---------------------------------------------------------------- PCM / WAV

test("pcm: downsample keeps the duration, wav has a valid header and size", () => {

    const rate = 48000;
    const samples = new Float32Array(rate); // 1 second

    for (let index = 0; index < samples.length; index += 1) samples[index] = Math.sin((index / rate) * 2 * Math.PI * 440) * 0.5;

    const small = downsample(samples, rate, TARGET_RATE);

    assert.equal(small.length, TARGET_RATE);
    assert.ok(Math.abs(peak(small) - 0.5) < 0.05, "the 440 Hz tone survives");
    assert.equal(downsample(small, TARGET_RATE, TARGET_RATE), small, "nothing to do at the target rate");

    const wav = encodeWav(small, TARGET_RATE);

    assert.equal(wav.length, 44 + TARGET_RATE * 2);
    assert.equal(new TextDecoder().decode(wav.slice(0, 4)), "RIFF");
    assert.equal(new TextDecoder().decode(wav.slice(8, 12)), "WAVE");
    assert.equal(new TextDecoder().decode(wav.slice(36, 40)), "data");

    const view = new DataView(wav.buffer);

    assert.equal(view.getUint32(4, true), 36 + TARGET_RATE * 2);
    assert.equal(view.getUint32(24, true), TARGET_RATE);
    assert.equal(view.getUint16(22, true), 1, "mono");
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(view.getUint32(40, true), TARGET_RATE * 2);
});

test("pcm: samples are clipped and scaled, blocks are joined", () => {

    const wav = encodeWav(new Float32Array([0, 1, -1, 2, -2, 0.5]), 16000);
    const view = new DataView(wav.buffer);

    assert.equal(view.getInt16(44, true), 0);
    assert.equal(view.getInt16(46, true), 32767);
    assert.equal(view.getInt16(48, true), -32768);
    assert.equal(view.getInt16(50, true), 32767, "clipped");
    assert.equal(view.getInt16(52, true), -32768, "clipped");

    const joined = concatFloat32([new Float32Array([1, 2]), new Float32Array([3])]);

    assert.deepEqual(Array.from(joined), [1, 2, 3]);
    assert.ok(Math.abs(peak(new Float32Array([0.1, -0.7, 0.3])) - 0.7) < 1e-6);
    assert.ok(MIN_PEAK > 0 && MIN_PEAK < 0.1);
});

// ---------------------------------------------------------------- transcripts

test("transcript: what Whisper makes up from silence is dropped", () => {

    assert.equal(cleanTranscript({ text: "Altyazı M.K." }), "");
    assert.equal(cleanTranscript({ text: "İzlediğiniz için teşekkürler." }), "");
    assert.equal(cleanTranscript({ text: "Thanks for watching!" }), "");
    assert.equal(cleanTranscript({ text: "www.example.com" }), "");
    assert.equal(cleanTranscript({ text: "" }), "");
    assert.equal(cleanTranscript({ text: " . " }), "");
    assert.equal(cleanTranscript({ text: "Evet evet evet evet evet evet evet" }), "", "a loop");
    assert.equal(cleanTranscript(null), "");
});

test("transcript: real speech passes, even a short thanks", () => {

    assert.equal(cleanTranscript({ text: "  Bugün hava nasıl olacak?  " }), "Bugün hava nasıl olacak?");
    assert.equal(cleanTranscript({ text: "Teşekkürler." }), "Teşekkürler.");
    assert.equal(cleanTranscript({ text: "Evet, tamam, anladım." }), "Evet, tamam, anladım.");
});

test("transcript: segments Whisper itself doubts are dropped, the rest kept", () => {

    const result = {
        text: "ignored when there are segments",
        segments: [
            { text: " Bana bir fikir ver.", no_speech_prob: 0.02, avg_logprob: -0.2 },
            { text: " Abone olmayı unutmayın.", no_speech_prob: 0.9, avg_logprob: -1.6 },
            { text: " Kısa olsun.", no_speech_prob: 0.1, avg_logprob: -0.4 }
        ]
    };

    assert.equal(cleanTranscript(result), "Bana bir fikir ver. Kısa olsun.");

    assert.equal(cleanTranscript({ segments: [{ text: "Hmm", no_speech_prob: 0.95, avg_logprob: -0.3 }] }), "");
});

test("transcript: the engine choice per device", () => {

    const base = { recognizer: true, recorder: true, groqKey: true, native: false };

    assert.deepEqual(chooseEngine(base), { engine: "browser", reason: "recognizer" });
    assert.deepEqual(chooseEngine({ ...base, recognizer: false }), { engine: "whisper", reason: "no-recognizer" });
    assert.deepEqual(chooseEngine({ ...base, native: true }), { engine: "whisper", reason: "native" }, "the Android WebView prefers Whisper");
    assert.deepEqual(chooseEngine({ ...base, native: true, groqKey: false }), { engine: "browser", reason: "recognizer" });
    assert.deepEqual(chooseEngine({ ...base, recognizer: false, groqKey: false }), { engine: "none", reason: "need-key" });
    assert.deepEqual(chooseEngine({ recognizer: false, recorder: false, groqKey: true, native: false }), { engine: "none", reason: "unsupported" });

    assert.equal(chooseEngine({ ...base, preferred: "whisper" }).engine, "whisper");
    assert.equal(chooseEngine({ ...base, preferred: "browser", native: true }).engine, "browser");
    assert.equal(chooseEngine({ ...base, preferred: "whisper", groqKey: false }).engine, "browser", "a choice that cannot work is ignored");
});

test("transcript: every failure has a Turkish line", () => {

    for (const code of ["NO_KEY", "AUTH", "RATE_LIMIT", "TIMEOUT", "NETWORK", "SERVER", undefined]) {

        assert.match(whisperError({ code }), /[a-zçğıöşü]/i);
    }

    assert.match(whisperError({ code: "RATE_LIMIT" }), /limit/i);
});

// ---------------------------------------------------------------- turn-taking

/** Plays events through the reducer, returns the final state and every effect asked for. */
function play(events, options = {}) {

    let state = initialState(options);

    const effects = [];

    for (const event of events) {

        const result = reduce(state, event);

        state = result.state;

        effects.push(...result.effects);
    }

    return { state, effects };
}

test("flow: a normal turn — listen, hear, think, speak, listen again", () => {

    const { state, effects } = play([
        { type: "start" }, { type: "ready" },
        { type: "speech-start" }, { type: "utterance" },
        { type: "transcript", text: "Merhaba" },
        { type: "reply-chunk" }, { type: "reply-done", speaking: true }, { type: "speech-idle" }
    ]);

    assert.equal(state.phase, "listening");
    assert.deepEqual(effects, ["open", "listen", "transcribe", "send", "listen"]);
});

test("flow: the turn does not end while Lotus is still speaking", () => {

    const midway = play([
        { type: "start" }, { type: "ready" }, { type: "speech-start" },
        { type: "transcript", text: "Selam" },
        { type: "reply-chunk" }, { type: "speech-idle" }  // between two chunks: the queue was empty for a moment
    ]);

    assert.equal(midway.state.phase, "speaking", "the answer is not complete yet");

    const done = play([{ type: "reply-done", speaking: true }], {});

    assert.equal(done.state.phase, "idle", "nothing happens before a start");
});

test("flow: an empty or invented transcript goes straight back to listening", () => {

    const { state, effects } = play([
        { type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "utterance" }, { type: "transcript", text: "  " }
    ]);

    assert.equal(state.phase, "listening");
    assert.ok(!effects.includes("send"));
});

test("flow: a cough (blip) returns to listening", () => {

    const { state } = play([{ type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "blip" }]);

    assert.equal(state.phase, "listening");
});

test("flow: tapping while Lotus speaks silences it and stops the answer", () => {

    const { state, effects } = play([
        { type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "transcript", text: "Anlat" },
        { type: "reply-chunk" }, { type: "tap" }
    ]);

    assert.equal(state.phase, "listening");
    assert.deepEqual(effects.slice(-3), ["cancel-speech", "stop-generation", "listen"]);
});

test("flow: tapping while thinking stops the answer; tapping while hearing drops the sentence", () => {

    const thinking = play([{ type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "transcript", text: "x" }, { type: "tap" }]);

    assert.equal(thinking.state.phase, "listening");
    assert.deepEqual(thinking.effects.slice(-2), ["stop-generation", "listen"]);

    const hearing = play([{ type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "tap" }]);

    assert.equal(hearing.state.phase, "listening");
    assert.deepEqual(hearing.effects.slice(-2), ["discard", "listen"]);
});

test("flow: speaking over Lotus interrupts it only when araya girme is on", () => {

    const events = [{ type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "transcript", text: "x" }, { type: "reply-chunk" }, { type: "speech-start" }];

    const off = play(events, { bargeIn: false });

    assert.equal(off.state.phase, "speaking");
    assert.ok(!off.effects.includes("cancel-speech"));

    const on = play(events, { bargeIn: true });

    assert.equal(on.state.phase, "hearing");
    assert.deepEqual(on.effects.slice(-2), ["cancel-speech", "stop-generation"]);
});

test("flow: an answer that ended without anything to say gives the turn back", () => {

    const { state } = play([{ type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "transcript", text: "bir resim çiz" }, { type: "reply-failed" }]);

    assert.equal(state.phase, "listening");
});

test("flow: muting during a sentence drops it; unmuting while listening listens again", () => {

    const muted = play([{ type: "start" }, { type: "ready" }, { type: "speech-start" }, { type: "mute" }]);

    assert.equal(muted.state.muted, true);
    assert.deepEqual(muted.effects.slice(-2), ["discard", "mic-off"]);
    assert.equal(statusText({ ...muted.state, phase: "listening" }), "Mikrofon kapalı");

    const back = reduce({ ...muted.state, phase: "listening" }, { type: "unmute" });

    assert.deepEqual(back.effects, ["listen"]);
    assert.equal(back.state.muted, false);
});

test("flow: stop and failures end everything; events in the wrong phase change nothing", () => {

    assert.equal(play([{ type: "start" }, { type: "ready" }, { type: "stop" }]).state.phase, "idle");

    const failed = play([{ type: "start" }, { type: "fail", message: "Mikrofon bulunamadı." }]);

    assert.equal(failed.state.phase, "error");
    assert.equal(statusText(failed.state), "Mikrofon bulunamadı.");
    assert.deepEqual(failed.effects, ["open", "teardown"]);

    const idle = initialState();

    for (const type of ["speech-start", "utterance", "transcript", "reply-chunk", "reply-done", "speech-idle", "tap", "blip", "ready"]) {

        assert.equal(reduce(idle, { type, text: "x" }).state.phase, "idle", type);
    }

    // a second start while running does nothing
    const running = play([{ type: "start" }, { type: "ready" }]);

    assert.equal(reduce(running.state, { type: "start" }).state, running.state);
});

test("flow: a status line exists for every phase", () => {

    for (const phase of ["starting", "listening", "hearing", "transcribing", "thinking", "speaking"]) {

        assert.ok(statusText({ phase, muted: false, bargeIn: false }).length > 3, phase);
    }
});

// ---------------------------------------------------------------- the speaker

test("speaker: the best voice for the language wins", () => {

    const voices = [
        { name: "English Default", lang: "en-US", localService: true },
        { name: "Turkish Basic", lang: "tr-TR", localService: true },
        { name: "Google Türkçe", lang: "tr-TR", localService: false },
        { name: "Microsoft Emel Online (Natural) - Turkish (Turkey)", lang: "tr-TR", localService: false },
        { name: "Turkish Android", lang: "tr_TR", localService: true }
    ];

    assert.equal(pickVoice(voices, "tr-TR").name, "Microsoft Emel Online (Natural) - Turkish (Turkey)");
    assert.equal(pickVoice(voices.slice(0, 2), "tr-TR").name, "Turkish Basic");
    assert.equal(pickVoice(voices.slice(0, 1), "tr-TR"), null, "no Turkish voice: the engine's default is used");
    assert.equal(pickVoice([], "tr-TR"), null);
    assert.equal(pickVoice(undefined, "tr-TR"), null);
    assert.equal(voiceScore({ name: "x", lang: "tr_TR" }, "tr-TR"), 10, "an underscore is read as a hyphen");
    assert.ok(watchdogMs("a".repeat(100)) > watchdogMs("a"));
});

test("speaker: pieces are spoken one after another, cancel cuts everything, late events are ignored", () => {

    const spoken = [];
    const utterances = [];

    globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };

    const synth = {
        getVoices: () => [{ name: "Google Türkçe", lang: "tr-TR" }],
        speak(utterance) { spoken.push(utterance.text); utterances.push(utterance); },
        cancel() { /* a real engine fires onend/onerror for the cut utterance */ utterances.at(-1)?.onend?.(); }
    };

    let idle = 0;

    const speaker = createSpeaker({ synth, language: "tr-TR", onIdle: () => { idle += 1; } });

    speaker.enqueue("Birinci.");
    speaker.enqueue("İkinci.");
    speaker.enqueue("   ");

    assert.deepEqual(spoken, ["Birinci."], "one at a time");
    assert.equal(speaker.speaking, true);
    assert.equal(speaker.queued, 1);
    assert.equal(utterances[0].voice.name, "Google Türkçe");

    utterances[0].onend();

    assert.deepEqual(spoken, ["Birinci.", "İkinci."]);

    utterances[1].onend();

    assert.equal(idle, 1);
    assert.equal(speaker.speaking, false);

    speaker.enqueue("Üçüncü.");
    speaker.enqueue("Dördüncü.");

    assert.equal(speaker.cancel(), true);
    assert.equal(speaker.queued, 0);
    assert.equal(idle, 1, "cancel does not announce idleness: the caller decides what comes next");

    speaker.enqueue("Yeni.");

    assert.equal(spoken.at(-1), "Yeni.");

    delete globalThis.SpeechSynthesisUtterance;
});

// ---------------------------------------------------------------- wiring

test("wiring: the page, the worker and the answers are connected", async () => {

    const [html, worker, chat, speech, settings, live] = await Promise.all([
        readFile(join(root, "index.html"), "utf8"),
        readFile(join(root, "sw.js"), "utf8"),
        readFile(join(root, "js/chat.js"), "utf8"),
        readFile(join(root, "js/speech.js"), "utf8"),
        readFile(join(root, "js/settings.js"), "utf8"),
        readFile(join(root, "js/live/liveVoice.js"), "utf8")
    ]);

    assert.match(html, /id="live-button"/);
    assert.match(html, /css\/live\.css/);
    assert.match(html, /js\/live\/liveVoice\.js/);
    assert.match(html, /id="i-waves"/);

    for (const file of ["liveVoice", "liveFlow", "speechChunker", "vad", "mic", "pcm", "speaker", "transcript", "whisper", "browserListener"]) {

        assert.match(worker, new RegExp(`"\\./js/live/${file}\\.js"`), file);
    }

    assert.match(worker, /"\.\/css\/live\.css"/);

    for (const name of ["lotus:reply-stream", "lotus:reply-final", "lotus:generating"]) {

        assert.match(chat, new RegExp(name), name);
        assert.match(live, new RegExp(name), name);
    }

    assert.match(speech, /this\.suspended \|\|/, "the usual read-aloud is silent while the live chat runs");
    assert.match(settings, /settings-live-engine/);
    assert.match(settings, /settings-live-barge/);

    // The sound system is created before the first await: browsers only allow it inside the tap that starts the chat.
    const mic = await readFile(join(root, "js/live/mic.js"), "utf8");

    assert.ok(mic.indexOf("new Context()") > 0 && mic.indexOf("new Context()") < mic.indexOf("await navigator.mediaDevices.getUserMedia"));
});

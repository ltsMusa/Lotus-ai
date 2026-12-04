/**
 * ==========================================================
 * Lotus AI - Video Stüdyosu: arka plan müziği (sentezlenir)
 * ==========================================================
 * Hazır müzik dosyası YOK (telif yok, internet yok, indirme yok): müzik burada notalardan üretilir.
 *
 *   buildScore("calm", 30, seed)     → notalar listesi (saf, node ile denenir: tests/video.test.mjs)
 *   renderMusic("calm", 30, seed)    → OfflineAudioContext ile ses dosyası (AudioBuffer)
 *
 * Müzik videodan ÖNCE, gerçek zamandan hızlı hazırlanır; kayıt sırasında sadece çalınır. Böylece
 * kayıt anında zamanlama kayması olmaz.
 * Stiller: calm (sakin), upbeat (enerjik), epic (epik). "none" sessiz.
 * ==========================================================
 */

import { mulberry32 } from "./animation.js";

/** Chord shapes: semitones above the root. */
const SHAPES = {
    maj: [0, 4, 7],
    min: [0, 3, 7],
    maj7: [0, 4, 7, 11],
    min7: [0, 3, 7, 10],
    six: [0, 4, 7, 9],
    sus2: [0, 2, 7, 12]
};

const PENTATONIC = { major: [0, 2, 4, 7, 9], minor: [0, 3, 5, 7, 10] };

/** Per style: tempo, chord loop (root semitone + shape), which instruments play. */
export const STYLES = {
    calm: {
        bpm: 70,
        mode: "major",
        chords: [[0, "maj7"], [9, "min7"], [5, "maj7"], [7, "six"]],
        parts: ["pad", "bass", "arp", "bell"]
    },
    upbeat: {
        bpm: 118,
        mode: "major",
        chords: [[0, "maj"], [7, "maj"], [9, "min"], [5, "maj"]],
        parts: ["pad", "bass", "kick", "snare", "hat", "stab", "bell"]
    },
    epic: {
        bpm: 84,
        mode: "minor",
        chords: [[0, "min"], [8, "maj"], [3, "maj"], [10, "maj"]],
        parts: ["pad", "bass", "taiko", "swell", "arp", "bell"]
    }
};

/** Keys the seed may choose from (semitones above C): all are comfortable for the chosen registers. */
const KEYS = [0, 2, 3, 5, 7, 9];

export const MUSIC_TAIL = 1.6;

export const midiToFreq = midi => 440 * Math.pow(2, (midi - 69) / 12);

function chordNotes(root, shape, base) {

    // lowest note ≥ base, then the others stacked above it
    let start = base + ((root - base) % 12 + 12) % 12;

    return SHAPES[shape].map(interval => start + interval);
}

/**
 * The notes of a piece: [{ t, dur, kind, freq, vel }] sorted by time. Same arguments → same notes.
 * @param {"calm"|"upbeat"|"epic"|"none"} style
 * @param {number} seconds  length of the video
 * @param {number} [seed]
 */
export function buildScore(style, seconds, seed = 1) {

    const def = STYLES[style];

    if (!def || !(seconds > 0)) return [];

    const random = mulberry32((seed >>> 0) + 17);

    const key = KEYS[Math.floor(random() * KEYS.length)];

    const beat = 60 / def.bpm;

    const bar = beat * 4;

    const end = seconds + 0.2;

    const events = [];

    const has = part => def.parts.includes(part);

    const add = (t, dur, kind, midi, vel) => {

        if (t >= end) return;

        events.push({ t: Math.round(t * 1000) / 1000, dur, kind, freq: midi === null ? 0 : Math.round(midiToFreq(midi) * 100) / 100, vel });
    };

    const bars = Math.ceil(end / bar);

    const scale = PENTATONIC[def.mode];

    let melodyStep = Math.floor(random() * scale.length);

    for (let index = 0; index < bars; index++) {

        const [root, shape] = def.chords[index % def.chords.length];

        const t0 = index * bar;

        const pad = chordNotes(root + key, shape, 52);

        const low = chordNotes(root + key, "maj", 33)[0];

        const phraseStart = index % 4 === 0;

        // ----- harmony
        if (has("pad")) {

            for (const midi of pad) add(t0, bar * 1.04, "pad", midi, style === "epic" ? 0.2 : 0.16);

            if (style === "epic") add(t0, bar * 1.04, "pad", pad[0] - 12, 0.2);
        }

        // ----- bass
        if (has("bass")) {

            if (style === "calm") {

                add(t0, bar * 0.98, "bass", low + 12, 0.34);

            } else if (style === "upbeat") {

                for (let step = 0; step < 8; step++) {

                    if (index === 0 && step < 4) continue;

                    add(t0 + step * beat / 2, beat * 0.45, "bass", low + 12 + (step % 4 === 3 ? 12 : 0), 0.3);
                }

            } else {

                for (let step = 0; step < 4; step++) add(t0 + step * beat, beat * 0.9, "bass", low + 12, step === 0 ? 0.42 : 0.3);
            }
        }

        // ----- drums
        if (has("kick") && index >= 1) {

            for (let step = 0; step < 4; step++) add(t0 + step * beat, 0.3, "kick", null, 0.9);
        }

        if (has("snare") && index >= 2) {

            add(t0 + beat, 0.2, "snare", null, 0.5);

            add(t0 + beat * 3, 0.2, "snare", null, 0.5);
        }

        if (has("hat")) {

            for (let step = 0; step < 8; step++) {

                if (index === 0 && step < 2) continue;

                add(t0 + step * beat / 2, 0.06, "hat", null, step % 2 ? 0.32 : 0.16);
            }
        }

        if (has("taiko") && index >= 1) {

            add(t0, 0.7, "taiko", null, phraseStart ? 1 : 0.7);

            add(t0 + beat * 2, 0.6, "taiko", null, 0.6);

            if (index % 2 === 1) add(t0 + beat * 3.5, 0.4, "taiko", null, 0.45);
        }

        if (has("swell") && index % 4 === 3) add(t0, bar, "swell", null, 0.42);

        if (has("swell") && phraseStart && index > 0) add(t0, 1.8, "crash", null, 0.4);

        // ----- chord stabs on the off-beats
        if (has("stab") && index >= 1) {

            for (const step of [1.5, 3.5]) for (const midi of pad) add(t0 + step * beat, beat * 0.4, "stab", midi + 12, 0.1);
        }

        // ----- arpeggio through the chord (8th notes), a little sparse so it breathes
        if (has("arp") && (style !== "epic" || index >= 2)) {

            const tones = [...pad, ...pad.map(midi => midi + 12)];

            for (let step = 0; step < 8; step++) {

                if (random() < (style === "epic" ? 0.12 : 0.22)) continue;

                const tone = tones[(step * (style === "epic" ? 1 : 2) + (step >> 1)) % tones.length];

                add(t0 + step * beat / 2, beat * 0.6, "arp", tone + (style === "epic" ? 0 : 12), style === "epic" ? 0.1 : 0.12);
            }
        }

        // ----- a bell melody that wanders on the pentatonic scale
        if (has("bell") && index >= (style === "calm" ? 1 : 2)) {

            const notes = style === "calm" ? 3 : 4;

            for (let n = 0; n < notes; n++) {

                if (random() < 0.34) continue;

                melodyStep = Math.min(scale.length * 2 - 1, Math.max(0, melodyStep + Math.floor(random() * 5) - 2));

                const degree = scale[melodyStep % scale.length] + 12 * Math.floor(melodyStep / scale.length);

                add(t0 + (n * 2 + (random() < 0.4 ? 1 : 0)) * beat / 2 * (style === "calm" ? 1.3 : 1), beat * 1.6, "bell", 72 + key + degree, 0.17);
            }
        }
    }

    events.sort((a, b) => a.t - b.t);

    return events;
}

// ----------------------------------------------------------
// Sound (browser only)
// ----------------------------------------------------------

function noiseBuffer(ctx, seconds, seed) {

    const random = mulberry32(seed);

    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);

    const data = buffer.getChannelData(0);

    for (let index = 0; index < data.length; index++) data[index] = random() * 2 - 1;

    return buffer;
}

function impulse(ctx, seconds, seed) {

    const random = mulberry32(seed);

    const length = Math.ceil(ctx.sampleRate * seconds);

    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

    for (let channel = 0; channel < 2; channel++) {

        const data = buffer.getChannelData(channel);

        for (let index = 0; index < length; index++) data[index] = (random() * 2 - 1) * Math.pow(1 - index / length, 2.6);
    }

    return buffer;
}

function osc(ctx, type, freq, when, until, detune = 0) {

    const node = ctx.createOscillator();

    node.type = type;

    node.frequency.value = freq;

    node.detune.value = detune;

    node.start(when);

    node.stop(until);

    return node;
}

function burst(ctx, buffer, when, length, offset = 0) {

    const node = ctx.createBufferSource();

    node.buffer = buffer;

    node.start(when, offset % Math.max(0.1, buffer.duration - length - 0.05), length);

    return node;
}

/** Plays one note. `out` is the dry bus, `wet` the reverb send. */
function play(ctx, event, { out, wet, noise, hatFilter, snareFilter }) {

    const { t, dur, kind, freq, vel } = event;

    const gain = ctx.createGain();

    // The envelope comes first, the shared filter after it (a filter is linear: the sound is the same).
    gain.connect(kind === "hat" ? hatFilter : kind === "snare" ? snareFilter : out);

    const send = (amount) => {

        const node = ctx.createGain();

        node.gain.value = amount;

        gain.connect(node);

        node.connect(wet);
    };

    const g = gain.gain;

    if (kind === "pad") {

        const epic = vel >= 0.2;

        const attack = Math.min(epic ? 1.1 : 0.9, dur * 0.4);

        const filter = ctx.createBiquadFilter();

        filter.type = "lowpass";

        filter.frequency.value = epic ? 1300 : 1700;

        filter.connect(gain);

        const stop = t + dur + 0.8;

        const types = epic ? ["sawtooth", "sawtooth", "triangle"] : ["triangle", "sine", "triangle"];

        [-8, 7, 0].forEach((detune, index) => osc(ctx, types[index], freq, t, stop, detune).connect(filter));

        g.setValueAtTime(0, t);

        g.linearRampToValueAtTime(vel * (epic ? 0.55 : 0.8), t + attack);

        g.setValueAtTime(vel * (epic ? 0.55 : 0.8), t + Math.max(attack, dur - 0.1));

        g.linearRampToValueAtTime(0, stop);

        send(0.55);

    } else if (kind === "bass") {

        const stop = t + dur + 0.1;

        osc(ctx, "sine", freq, t, stop).connect(gain);

        const harmonic = ctx.createGain();

        harmonic.gain.value = 0.35;

        osc(ctx, "triangle", freq, t, stop).connect(harmonic).connect(gain);

        g.setValueAtTime(0, t);

        g.linearRampToValueAtTime(vel, t + 0.02);

        g.exponentialRampToValueAtTime(vel * 0.55, t + Math.min(dur, 0.5));

        g.linearRampToValueAtTime(0, stop);

    } else if (kind === "arp") {

        const stop = t + dur + 0.5;

        osc(ctx, "triangle", freq, t, stop).connect(gain);

        g.setValueAtTime(0, t);

        g.linearRampToValueAtTime(vel, t + 0.008);

        g.exponentialRampToValueAtTime(0.0008, t + dur + 0.4);

        send(0.6);

    } else if (kind === "bell") {

        const stop = t + dur + 1.2;

        osc(ctx, "sine", freq, t, stop).connect(gain);

        const overtone = ctx.createGain();

        overtone.gain.value = 0.28;

        osc(ctx, "sine", freq * 2.005, t, stop).connect(overtone).connect(gain);

        g.setValueAtTime(0, t);

        g.linearRampToValueAtTime(vel, t + 0.006);

        g.exponentialRampToValueAtTime(0.0008, t + dur + 1);

        send(0.9);

    } else if (kind === "kick") {

        const node = osc(ctx, "sine", 150, t, t + 0.4);

        node.frequency.setValueAtTime(150, t);

        node.frequency.exponentialRampToValueAtTime(44, t + 0.14);

        node.connect(gain);

        g.setValueAtTime(vel, t);

        g.exponentialRampToValueAtTime(0.001, t + 0.34);

    } else if (kind === "snare") {

        burst(ctx, noise, t, 0.22, t * 3.1).connect(gain);

        // the "body" of the snare skips the high-pass filter
        const body = ctx.createGain();

        body.gain.setValueAtTime(vel * 0.5, t);

        body.gain.exponentialRampToValueAtTime(0.001, t + 0.12);

        osc(ctx, "triangle", 190, t, t + 0.14).connect(body).connect(out);

        g.setValueAtTime(vel, t);

        g.exponentialRampToValueAtTime(0.001, t + 0.2);

        send(0.35);

    } else if (kind === "hat") {

        burst(ctx, noise, t, 0.07, t * 7.7).connect(gain);

        g.setValueAtTime(vel, t);

        g.exponentialRampToValueAtTime(0.001, t + 0.055);

    } else if (kind === "stab") {

        const filter = ctx.createBiquadFilter();

        filter.type = "lowpass";

        filter.frequency.value = 2400;

        filter.connect(gain);

        osc(ctx, "sawtooth", freq, t, t + dur + 0.2, 4).connect(filter);

        g.setValueAtTime(0, t);

        g.linearRampToValueAtTime(vel, t + 0.01);

        g.exponentialRampToValueAtTime(0.001, t + dur);

        send(0.4);

    } else if (kind === "taiko") {

        const node = osc(ctx, "sine", 110, t, t + 0.9);

        node.frequency.setValueAtTime(110, t);

        node.frequency.exponentialRampToValueAtTime(46, t + 0.3);

        node.connect(gain);

        const thump = ctx.createBiquadFilter();

        thump.type = "lowpass";

        thump.frequency.value = 260;

        burst(ctx, noise, t, 0.18, t * 2.3).connect(thump).connect(gain);

        g.setValueAtTime(vel * 0.95, t);

        g.exponentialRampToValueAtTime(0.001, t + 0.75);

        send(0.5);

    } else if (kind === "swell") {

        const filter = ctx.createBiquadFilter();

        filter.type = "bandpass";

        filter.Q.value = 0.8;

        filter.frequency.setValueAtTime(300, t);

        filter.frequency.exponentialRampToValueAtTime(5200, t + dur);

        burst(ctx, noise, t, Math.min(dur, noise.duration - 0.2), 0).connect(filter).connect(gain);

        g.setValueAtTime(0.0001, t);

        g.exponentialRampToValueAtTime(vel * 0.5, t + dur * 0.96);

        g.linearRampToValueAtTime(0, t + dur + 0.04);

        send(0.5);

    } else if (kind === "crash") {

        const filter = ctx.createBiquadFilter();

        filter.type = "highpass";

        filter.frequency.value = 4200;

        burst(ctx, noise, t, Math.min(dur, noise.duration - 0.2), t * 1.9).connect(filter).connect(gain);

        g.setValueAtTime(vel * 0.5, t);

        g.exponentialRampToValueAtTime(0.001, t + dur);

        send(0.7);
    }
}

/** Scales the buffer so its loudest sample is `target` (a quiet synth and a loud one come out equally loud). */
export function normalizeBuffer(buffer, target = 0.8) {

    let peak = 0;

    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {

        const data = buffer.getChannelData(channel);

        for (let index = 0; index < data.length; index++) {

            const value = Math.abs(data[index]);

            if (value > peak) peak = value;
        }
    }

    if (peak < 1e-5) return 0;

    const factor = target / peak;

    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {

        const data = buffer.getChannelData(channel);

        for (let index = 0; index < data.length; index++) data[index] *= factor;
    }

    return peak;
}

/**
 * Renders the music of a video as an audio buffer (faster than real time).
 * @returns {Promise<AudioBuffer|null>}  null for "none" or when this browser cannot render audio
 */
export async function renderMusic(style, seconds, seed = 1, { sampleRate = 24000, reverb: withReverb = true } = {}) {

    const score = buildScore(style, seconds, seed);

    const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;

    if (!score.length || !Offline) return null;

    const length = Math.ceil(sampleRate * (seconds + MUSIC_TAIL));

    const ctx = new Offline(2, length, sampleRate);

    const compressor = ctx.createDynamicsCompressor();

    compressor.threshold.value = -20;

    compressor.knee.value = 18;

    compressor.ratio.value = 3.5;

    compressor.attack.value = 0.008;

    compressor.release.value = 0.25;

    const master = ctx.createGain();

    // fade in / out
    master.gain.setValueAtTime(0, 0);

    master.gain.linearRampToValueAtTime(1, 0.6);

    master.gain.setValueAtTime(1, Math.max(0.7, seconds - 1.6));

    master.gain.linearRampToValueAtTime(0, seconds + 0.15);

    const out = ctx.createGain();

    out.gain.value = 0.9;

    const wet = ctx.createGain();

    wet.gain.value = 0.6;

    const reverb = ctx.createConvolver();

    reverb.buffer = impulse(ctx, 2.3, seed + 5);

    if (withReverb) {

        wet.connect(reverb);

        reverb.connect(compressor);
    }

    out.connect(compressor);

    compressor.connect(master);

    master.connect(ctx.destination);

    const noise = noiseBuffer(ctx, 4, seed + 9);

    // One filter for all the hi-hats and one for all the snares (a filter per hit would make long pieces slow to render).
    const hatFilter = ctx.createBiquadFilter();

    hatFilter.type = "highpass";

    hatFilter.frequency.value = 7000;

    hatFilter.connect(out);

    const snareFilter = ctx.createBiquadFilter();

    snareFilter.type = "highpass";

    snareFilter.frequency.value = 1600;

    snareFilter.connect(out);

    for (const event of score) play(ctx, event, { out, wet, noise, hatFilter, snareFilter });

    const buffer = await ctx.startRendering();

    normalizeBuffer(buffer, 0.55);

    return buffer;
}

/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: mikrofon, ses seviyesi ve konuşma kaydı
 * ==========================================================
 * Opens the microphone ONCE for the whole live chat and turns it into
 *   • a loudness value for the animated orb, and
 *   • one recorded utterance at a time: js/live/vad.js decides when the
 *     person starts and stops talking; the short run-up before it is
 *     kept, so the first syllable is not cut off.
 *
 * Audio is only ever held in memory; an utterance is handed over as raw
 * samples (js/live/pcm.js turns it into a small WAV) and then dropped.
 * Uses ScriptProcessorNode on purpose: it works in every WebView an
 * AudioWorklet cannot be relied on in.
 * ==========================================================
 */

import { createVad, rms, VAD_DEFAULTS } from "./vad.js";
import { concatFloat32 } from "./pcm.js";

const BLOCK = 2048;

/** What to tell the person for each way opening the microphone fails. */
export function micErrorMessage(error) {

    switch (error?.name) {

        case "NotAllowedError":
        case "SecurityError":
            return "Mikrofon izni verilmedi. Tarayıcı ya da telefon ayarlarından Lotus’a mikrofon izni ver.";

        case "NotFoundError":
        case "OverconstrainedError":
            return "Mikrofon bulunamadı.";

        case "NotReadableError":
        case "AbortError":
            return "Mikrofon başka bir uygulama tarafından kullanılıyor olabilir.";

        default:
            return "Mikrofon açılamadı.";
    }
}

export const micSupported = () => Boolean(
    navigator.mediaDevices?.getUserMedia && (window.AudioContext || window.webkitAudioContext)
);

/**
 * @param {{
 *   onLevel?: (level: number) => void,
 *   onEvent?: (event: { type: "start" } | { type: "cancel" } | { type: "end", samples: Float32Array, sampleRate: number }) => void
 * }} handlers
 */
export async function openMic({ onLevel, onEvent } = {}) {

    const Context = window.AudioContext || window.webkitAudioContext;

    // Created first, inside the tap that started the chat: browsers only allow audio after a gesture.
    const context = new Context();

    let stream;

    try {

        stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
        });

    } catch (error) {

        try { context.close(); } catch { /* already closed */ }

        throw error;
    }

    try { await context.resume(); } catch { /* resumes with the first sound anyway */ }

    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(BLOCK, 1, 1);
    const silence = context.createGain();

    silence.gain.value = 0; // the processor only runs while it is connected to the output; make that output silent

    source.connect(processor);
    processor.connect(silence);
    silence.connect(context.destination);

    const preRollBlocks = Math.ceil((context.sampleRate * 0.6) / BLOCK);

    let mode = "listen"; // listen | barge | off
    const vad = createVad();
    let ring = [];
    let utterance = null;
    let closed = false;

    // While Lotus is speaking its own voice leaks into the microphone: ask for a clearly louder, longer sound.
    const BARGE = { margin: 4.5, minLevel: 0.05, startMs: 380, endMs: 900 };
    const LISTEN = { margin: VAD_DEFAULTS.margin, minLevel: VAD_DEFAULTS.minLevel, startMs: VAD_DEFAULTS.startMs, endMs: VAD_DEFAULTS.endMs };

    processor.onaudioprocess = event => {

        if (closed) return;

        const block = new Float32Array(event.inputBuffer.getChannelData(0));
        const level = rms(block);

        onLevel?.(level);

        if (mode === "off") {

            ring = [];
            utterance = null;

            return;
        }

        const verdict = vad.feed(level, performance.now());

        if (!utterance) {

            // Not talking yet: keep the last moments, the first syllable is already in them when speech is noticed.
            ring.push(block);

            if (ring.length > preRollBlocks) ring.shift();

            if (verdict === "start") {

                utterance = ring;
                ring = [];

                onEvent?.({ type: "start" });
            }

            return;
        }

        utterance.push(block);

        if (verdict === "cancel") {

            utterance = null;

            onEvent?.({ type: "cancel" });

        } else if (verdict === "end" || verdict === "toolong") {

            const samples = concatFloat32(utterance);

            utterance = null;

            onEvent?.({ type: "end", samples, sampleRate: context.sampleRate });
        }
    };

    return {

        sampleRate: context.sampleRate,

        /** listen: normal · barge: only a clear, sustained voice counts (Lotus is talking) · off: ignore everything */
        setMode(next) {

            if (next === mode) return;

            const wasOff = mode === "off";

            mode = next;

            if (next === "off") {

                ring = [];
                utterance = null;

                vad.reset();

                return;
            }

            // listen ⇄ barge keeps a sentence that is already being recorded (it is the one that interrupted).
            vad.configure(next === "barge" ? BARGE : LISTEN);

            if (wasOff) {

                ring = [];
                utterance = null;

                vad.reset();
            }
        },

        /** Drops a half-recorded sentence (the person tapped to stop it). */
        discard() {

            utterance = null;
            ring = [];

            vad.reset();
        },

        close() {

            if (closed) return;

            closed = true;

            try { processor.onaudioprocess = null; } catch { /* gone */ }

            try { source.disconnect(); processor.disconnect(); silence.disconnect(); } catch { /* gone */ }

            try { stream.getTracks().forEach(track => track.stop()); } catch { /* gone */ }

            try { context.close(); } catch { /* gone */ }
        }
    };
}

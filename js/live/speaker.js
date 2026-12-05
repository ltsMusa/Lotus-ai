/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: cevabı sesli okuyan sıra
 * ==========================================================
 * Speaks the pieces from js/live/speechChunker.js one after another with
 * the device's own voice (speechSynthesis). It
 *
 *   • picks the best voice for the language (a neural/"Google" one over a
 *     robotic default) — pickVoice() is pure and tested
 *   • never lets a stuck utterance block the conversation (a watchdog moves
 *     on when the engine forgets to say it finished, which some WebViews do)
 *   • can be cut off at once (the person starts talking or taps)
 * ==========================================================
 */

/** Higher = better. Neural and online voices sound far more natural than the default one. */
export function voiceScore(voice, language) {

    const lang = String(voice?.lang ?? "").replace("_", "-").toLowerCase();
    const want = String(language ?? "tr-TR").toLowerCase();
    const base = want.split("-")[0];

    if (!lang.startsWith(base)) return -1;

    let score = lang === want ? 10 : 5;

    const name = String(voice?.name ?? "");

    if (/natural|neural|online|enhanced|premium/i.test(name)) score += 6;

    if (/google/i.test(name)) score += 4;

    if (/microsoft/i.test(name)) score += 3;

    // A voice that works offline never stalls on a weak connection.
    if (voice?.localService) score += 1;

    return score;
}

/** The best voice for `language`, or null (then the engine's default is used). */
export function pickVoice(voices, language = "tr-TR") {

    let best = null;
    let bestScore = -1;

    for (const voice of voices ?? []) {

        const score = voiceScore(voice, language);

        if (score > bestScore) {

            best = voice;
            bestScore = score;
        }
    }

    return best;
}

/** How long to wait for an utterance to finish before moving on without it. */
export const watchdogMs = text => 4000 + String(text ?? "").length * 140;

/**
 * @param {{ synth?: SpeechSynthesis, language?: string, rate?: number, onStart?: Function, onIdle?: Function }} [options]
 */
export function createSpeaker({ synth = globalThis.speechSynthesis, language = "tr-TR", rate = 1, onStart, onIdle } = {}) {

    const queue = [];

    let playing = false;
    let watchdog = null;
    let generation = 0; // bumped by cancel(): late events of an old utterance are ignored

    const supported = Boolean(synth && globalThis.SpeechSynthesisUtterance);

    function voice() {

        try { return pickVoice(synth.getVoices(), language); } catch { return null; }
    }

    function next() {

        clearTimeout(watchdog);

        if (!queue.length) {

            if (playing) {

                playing = false;

                onIdle?.();
            }

            return;
        }

        const text = queue.shift();
        const mine = generation;

        const utterance = new globalThis.SpeechSynthesisUtterance(text);

        utterance.lang = language;
        utterance.rate = rate;

        const chosen = voice();

        if (chosen) utterance.voice = chosen;

        let done = false;

        const finish = () => {

            if (done || mine !== generation) return;

            done = true;

            next();
        };

        utterance.onstart = () => { if (mine === generation) onStart?.(text); };
        utterance.onend = finish;
        utterance.onerror = finish;

        playing = true;

        watchdog = setTimeout(finish, watchdogMs(text));

        try {

            synth.speak(utterance);

        } catch {

            finish();
        }
    }

    return {

        supported,

        /** Adds a piece; speaking starts at once when nothing is playing. */
        enqueue(text) {

            const clean = String(text ?? "").trim();

            if (!supported || !clean) return;

            queue.push(clean);

            if (!playing) next();
        },

        /** Stops now and forgets everything queued. Does not call onIdle (the caller decides what comes next). */
        cancel() {

            generation += 1;

            queue.length = 0;

            clearTimeout(watchdog);

            const wasPlaying = playing;

            playing = false;

            try { synth?.cancel(); } catch { /* nothing to stop */ }

            return wasPlaying;
        },

        /** Some browsers only speak after a tap: say nothing, once, from inside the tap. */
        unlock() {

            if (!supported) return;

            try {

                const silent = new globalThis.SpeechSynthesisUtterance(" ");

                silent.volume = 0;

                synth.speak(silent);

            } catch { /* not needed everywhere */ }
        },

        get speaking() { return playing; },

        get queued() { return queue.length; }
    };
}

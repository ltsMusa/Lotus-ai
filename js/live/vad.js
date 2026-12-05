/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: konuşma başladı mı, bitti mi?
 * ==========================================================
 * A small voice-activity detector working on loudness only (no model):
 *
 *   • it learns the room's background level (the "floor") while nobody
 *     speaks, so a fan or a street is not taken for a voice
 *   • speech STARTS when the level stays above floor × margin for
 *     `startMs`, and ENDS when it stays below (with a little slack so a
 *     breath between words does not cut the sentence) for `endMs`
 *   • a blip shorter than `minSpeechMs` is reported as "cancel", not as
 *     an utterance (a cough, a knock on the table)
 *   • an utterance never runs longer than `maxSpeechMs`
 *
 * Feed it one loudness value (0–1, RMS of a short audio block) and the
 * time of that block; it answers with an event name or null.
 * Pure: no audio, no timers. tests/live.test.mjs covers it.
 * ==========================================================
 */

export const VAD_DEFAULTS = {
    /** Never trigger below this level, however quiet the room is. */
    minLevel: 0.012,
    /** Speech has to be this many times louder than the room. */
    margin: 2.6,
    startMs: 120,
    /** A dip this short between two syllables does not restart the start timer (speech is never an even level). */
    startGapMs: 160,
    endMs: 950,
    minSpeechMs: 320,
    maxSpeechMs: 30000,
    /** How fast the floor follows the room (0–1 per block). */
    floorRate: 0.04,
    /** The floor can never learn a level above this (a long loud speech must not become "the room"). */
    maxFloor: 0.05,
    /** The end threshold is this fraction of the start threshold. */
    hysteresis: 0.7,
    /** The first moments only listen to the room (nobody is expected to speak yet). */
    calibrateMs: 400
};

/**
 * @param {Partial<typeof VAD_DEFAULTS>} [options]
 */
export function createVad(options = {}) {

    const settings = { ...VAD_DEFAULTS, ...options };

    let floor = settings.minLevel / 2;
    let speaking = false;
    let aboveSince = null;   // when the level first rose above the start threshold
    let gapSince = null;     // when it first dipped below it again (a syllable gap, not yet the end of the noise)
    let belowSince = null;   // when it first fell below the end threshold
    let speechStart = 0;
    let last = 0;
    let firstAt = null;      // when the first level arrived (calibration runs from there)
    let sum = 0;             // loudness added up during the current speech (to tell a steady noise from a voice)
    let blocks = 0;

    const startThreshold = () => Math.max(settings.minLevel, floor * settings.margin);

    return {

        /**
         * @param {number} level  loudness 0–1
         * @param {number} now    milliseconds (any clock, only differences matter)
         * @returns {"start"|"end"|"cancel"|"toolong"|null}
         */
        feed(level, now) {

            const value = Number.isFinite(level) ? Math.max(0, level) : 0;

            last = now;

            // Calibration: the room as it is right now becomes the floor, so a fan or a street never counts as a voice.
            firstAt ??= now;

            if (now - firstAt < settings.calibrateMs) {

                floor = Math.min(settings.maxFloor, floor + (value - floor) * 0.3);

                return null;
            }

            const start = startThreshold();
            const end = start * settings.hysteresis;

            if (!speaking) {

                // The room: follow it while it is quiet.
                if (value < start) {

                    // Inside a rise that has not lasted long enough yet: a short dip is a gap between syllables.
                    if (aboveSince !== null) {

                        gapSince ??= now;

                        if (now - gapSince <= settings.startGapMs) return null;
                    }

                    floor = Math.min(settings.maxFloor, floor + (value - floor) * settings.floorRate);

                    aboveSince = null;
                    gapSince = null;

                    return null;
                }

                gapSince = null;
                aboveSince ??= now;

                if (now - aboveSince < settings.startMs) return null;

                speaking = true;
                gapSince = null;
                speechStart = aboveSince;
                belowSince = null;
                sum = value;
                blocks = 1;

                return "start";
            }

            sum += value;
            blocks += 1;

            if (now - speechStart >= settings.maxSpeechMs) {

                speaking = false;
                aboveSince = null;
                belowSince = null;

                // Half a minute without a pause is more likely a noise that started than a speech:
                // from now on treat a level like that as the room.
                floor = Math.min(settings.maxFloor, Math.max(floor, (sum / blocks) * 0.5));

                return "toolong";
            }

            if (value >= end) {

                belowSince = null;

                return null;
            }

            belowSince ??= now;

            if (now - belowSince < settings.endMs) return null;

            speaking = false;
            aboveSince = null;
            gapSince = null;

            const spoke = belowSince - speechStart;

            belowSince = null;

            return spoke < settings.minSpeechMs ? "cancel" : "end";
        },

        /** Changes the thresholds on the fly, without forgetting a sentence in progress. */
        configure(changes) {

            Object.assign(settings, changes);
        },

        /** Back to "nobody is speaking" (keeps what it learned about the room). */
        reset() {

            speaking = false;
            aboveSince = null;
            gapSince = null;
            belowSince = null;
        },

        get speaking() { return speaking; },

        get floor() { return floor; },

        get threshold() { return startThreshold(); },

        /** How long the current speech has lasted so far. */
        get speechMs() { return speaking ? last - speechStart : 0; }
    };
}

/** Loudness (RMS) of a block of samples in -1…1. */
export function rms(samples) {

    const count = samples?.length ?? 0;

    if (!count) return 0;

    let sum = 0;

    for (let index = 0; index < count; index += 1) sum += samples[index] * samples[index];

    return Math.sqrt(sum / count);
}

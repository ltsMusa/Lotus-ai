/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: kimin sırası?
 * ==========================================================
 * The turn-taking of a live chat as a small pure state machine, so the
 * rules are written (and tested) once instead of being scattered over
 * event handlers:
 *
 *   idle → starting → listening → hearing → (transcribing) → thinking
 *                          ↑                                    ↓
 *                          └──────────── speaking ←─────────────┘
 *
 *   • the person speaks only when it is their turn — except to interrupt
 *     (tap, or their voice when "araya girme" is on) while Lotus talks
 *   • an empty or invented transcript simply goes back to listening
 *   • "reply done" does not end the turn while the voice is still
 *     speaking; the turn ends when both are finished
 *
 * reduce(state, event) → { state, effects }. The controller (liveVoice.js)
 * performs the effects; nothing here touches the page. tests/live.test.mjs
 * covers it.
 * ==========================================================
 */

export const PHASES = ["idle", "starting", "listening", "hearing", "transcribing", "thinking", "speaking", "error"];

export const initialState = (options = {}) => ({
    phase: "idle",
    muted: false,
    bargeIn: Boolean(options.bargeIn),
    replyDone: false,
    message: ""
});

const go = (state, changes, effects = []) => ({ state: { ...state, ...changes }, effects });

const stay = state => ({ state, effects: [] });

/**
 * @param {ReturnType<typeof initialState>} state
 * @param {{ type: string, text?: string, message?: string, bargeIn?: boolean }} event
 * @returns {{ state: ReturnType<typeof initialState>, effects: string[] }}
 */
export function reduce(state, event) {

    const { phase } = state;

    switch (event.type) {

        case "start":

            if (phase !== "idle" && phase !== "error") return stay(state);

            return go(state, { phase: "starting", muted: false, replyDone: false, message: "", bargeIn: event.bargeIn ?? state.bargeIn }, ["open"]);

        case "ready":

            if (phase !== "starting") return stay(state);

            return go(state, { phase: "listening" }, ["listen"]);

        case "fail":

            return go(state, { phase: "error", message: event.message ?? "" }, ["teardown"]);

        case "stop":

            return go(state, { phase: "idle", replyDone: false, message: "" }, ["teardown"]);

        // ---- the person starts talking
        case "speech-start":

            if (phase === "listening") return go(state, { phase: "hearing" }, []);

            // Interrupting: only with "araya girme" on; the answer being written is dropped with the voice.
            if (phase === "speaking" && state.bargeIn) return go(state, { phase: "hearing", replyDone: false }, ["cancel-speech", "stop-generation"]);

            return stay(state);

        case "blip":

            // A cough, not a sentence.
            return phase === "hearing" ? go(state, { phase: "listening" }, ["listen"]) : stay(state);

        case "utterance":

            // The recording of a finished sentence is ready to be turned into text (Whisper engine).
            return phase === "hearing" ? go(state, { phase: "transcribing" }, ["transcribe"]) : stay(state);

        case "transcript": {

            if (phase !== "hearing" && phase !== "transcribing" && phase !== "listening") return stay(state);

            const text = String(event.text ?? "").trim();

            if (!text) return go(state, { phase: "listening" }, ["listen"]);

            return go(state, { phase: "thinking", replyDone: false }, ["send"]);
        }

        // ---- the answer
        case "reply-chunk":

            return phase === "thinking" || phase === "speaking" ? go(state, { phase: "speaking" }, []) : stay(state);

        case "reply-done":

            if (phase !== "thinking" && phase !== "speaking") return stay(state);

            // The voice may still be reading: the turn ends when it falls silent (speech-idle).
            return event.speaking
                ? go(state, { replyDone: true, phase: "speaking" }, [])
                : go(state, { replyDone: true, phase: "listening" }, ["listen"]);

        case "speech-idle":

            // Everything queued has been said. If the answer is complete the turn is over.
            return phase === "speaking" && state.replyDone ? go(state, { phase: "listening" }, ["listen"]) : stay(state);

        case "reply-failed":

            // The answer ended without anything to say (stopped, error already shown on screen).
            return phase === "thinking" ? go(state, { phase: "listening" }, ["listen"]) : stay(state);

        // ---- taps
        case "tap":

            if (phase === "speaking") return go(state, { phase: "listening", replyDone: false }, ["cancel-speech", "stop-generation", "listen"]);

            if (phase === "thinking") return go(state, { phase: "listening", replyDone: false }, ["stop-generation", "listen"]);

            if (phase === "hearing" || phase === "transcribing") return go(state, { phase: "listening" }, ["discard", "listen"]);

            return stay(state);

        case "mute":

            if (state.muted) return stay(state);

            return go(state, { muted: true }, phase === "hearing" ? ["discard", "mic-off"] : ["mic-off"]);

        case "unmute":

            if (!state.muted) return stay(state);

            return go(state, { muted: false }, phase === "listening" ? ["listen"] : []);

        case "barge-in":

            return go(state, { bargeIn: Boolean(event.bargeIn) }, []);

        default:

            return stay(state);
    }
}

/** The short line under the orb. */
export function statusText(state, engine = "browser") {

    if (state.phase === "listening" && state.muted) return "Mikrofon kapalı";

    switch (state.phase) {

        case "starting": return "Mikrofon açılıyor…";
        case "listening": return "Seni dinliyorum…";
        case "hearing": return "Seni duyuyorum…";
        case "transcribing": return "Yazıya çeviriyorum…";
        case "thinking": return "Düşünüyorum…";
        case "speaking": return state.bargeIn ? "Konuşuyorum · araya girebilirsin" : "Konuşuyorum · durdurmak için küreye dokun";
        case "error": return state.message || "Bir sorun oldu";
        default: return engine === "whisper" ? "Whisper ile dinler" : "";
    }
}

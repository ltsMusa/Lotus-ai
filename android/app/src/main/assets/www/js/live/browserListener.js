/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: tarayıcının kendi ses tanıması
 * ==========================================================
 * Wraps the Web Speech API's recognizer for the live chat: one sentence
 * at a time (the browser decides when the person stopped talking), and
 * it starts again by itself, because the browser ends a session after
 * every pause. Needs no key. Chrome, Edge and Safari have it; Android's
 * WebView and Firefox do not (js/live/transcript.js chooseEngine()).
 * ==========================================================
 */

const FATAL = new Set(["not-allowed", "service-not-allowed", "language-not-supported", "audio-capture"]);

export const recognizerSupported = () => Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

/**
 * @param {{
 *   language?: string,
 *   onSpeech?: () => void,
 *   onInterim?: (text: string) => void,
 *   onFinal?: (text: string) => void,
 *   onError?: (error: string, fatal: boolean) => void
 * }} handlers
 */
export function createBrowserListener({ language = "tr-TR", onSpeech, onInterim, onFinal, onError } = {}) {

    const Recognizer = window.SpeechRecognition || window.webkitSpeechRecognition;

    let recognition = null;
    let wanted = false;
    let restart = null;
    let quietRounds = 0; // sessions in a row that ended without a word (the browser keeps them short)

    function begin() {

        if (!wanted || recognition || !Recognizer) return;

        const session = new Recognizer();

        recognition = session;

        session.lang = language;
        session.interimResults = true;
        session.continuous = false;
        session.maxAlternatives = 1;

        let spoke = false;
        let announced = false;

        const announce = () => {

            if (announced) return;

            announced = true;

            onSpeech?.();
        };

        session.onspeechstart = announce;

        session.onresult = event => {

            if (recognition !== session) return;

            const last = event.results[event.results.length - 1];

            const text = Array.from(event.results).map(result => result[0]?.transcript ?? "").join(" ").trim();

            if (!text) return;

            spoke = true;

            announce();

            if (last.isFinal) onFinal?.(text);
            else onInterim?.(text);
        };

        session.onerror = event => {

            if (recognition !== session) return;

            // "no-speech" (nobody said anything) and "aborted" (we stopped it) are normal.
            if (event.error === "no-speech" || event.error === "aborted") return;

            const fatal = FATAL.has(event.error);

            if (fatal) wanted = false;

            onError?.(event.error, fatal);
        };

        session.onend = () => {

            if (recognition === session) recognition = null;

            if (!wanted) return;

            quietRounds = spoke ? 0 : quietRounds + 1;

            // Never a tight loop: wait a little longer after each empty session.
            restart = setTimeout(begin, Math.min(2000, 150 + quietRounds * 250));
        };

        try {

            session.start();

        } catch {

            recognition = null;

            restart = setTimeout(begin, 600);
        }
    }

    return {

        start() {

            wanted = true;

            clearTimeout(restart);

            begin();
        },

        stop() {

            wanted = false;

            clearTimeout(restart);

            const session = recognition;

            recognition = null;

            try { session?.abort(); } catch { /* already over */ }
        },

        get active() { return wanted; }
    };
}

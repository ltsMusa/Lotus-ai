/**
 * ==========================================================
 * Lotus AI - Canlı sesli sohbet
 * ==========================================================
 * Hands-free conversation: Lotus listens, the person's sentence goes
 * into the chat like any typed message, the answer is spoken sentence by
 * sentence while it is still being written, then Lotus listens again.
 *
 *   listening → hearing → (transcribing) → thinking → speaking → listening …
 *
 * Two listeners, chosen per device (js/live/transcript.js chooseEngine):
 *   • browser: the Web Speech recognizer (no key; Chrome, Edge, Safari)
 *   • whisper: the microphone is recorded and Groq Whisper writes it out
 *     (a Groq key; works in Android's WebView, where there is no recognizer)
 *
 * The rules of turn-taking live in js/live/liveFlow.js (pure, tested);
 * this file performs what they ask for and draws the screen.
 * ==========================================================
 */

import config from "../config.js";
import chatManager from "../chat.js";
import Speech from "../speech.js";
import { showToast } from "../toast.js";
import { icon } from "../utils.js";
import { hasNative } from "../nativeBridge.js";
import { openKeyWizard } from "../keyWizard.js";
import { createChunker } from "./speechChunker.js";
import { createSpeaker } from "./speaker.js";
import { initialState, reduce, statusText } from "./liveFlow.js";
import { openMic, micSupported, micErrorMessage } from "./mic.js";
import { createBrowserListener, recognizerSupported } from "./browserListener.js";
import { downsample, encodeWav, peak, TARGET_RATE } from "./pcm.js";
import { transcribeWav } from "./whisper.js";
import { chooseEngine, MIN_PEAK, whisperError } from "./transcript.js";

const ENGINE_NAMES = { browser: "Tarayıcı ses tanıma", whisper: "Groq Whisper" };

/** What the person is told when no listener is possible. */
const UNAVAILABLE = {
    "need-key": "Canlı sohbet bu cihazda sesi Groq Whisper ile yazıya çevirir; bunun için bir Groq anahtarı gerekiyor. Anahtar sihirbazını açıyorum.",
    unsupported: "Bu tarayıcı canlı sohbet için gereken mikrofon özelliklerini sunmuyor."
};

let session = null;
let root = null;

export const isLiveVoiceOpen = () => Boolean(session);

export function liveVoiceSupported() {

    return micSupported() || recognizerSupported();
}

// ----------------------------------------------------------
// The screen
// ----------------------------------------------------------

function ensureRoot() {

    if (root) return root;

    root = document.createElement("div");

    root.id = "live-voice";
    root.className = "live-voice hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Canlı sohbet");
    root.dataset.phase = "idle";

    root.innerHTML = `
        <div class="live-top">
            <span class="live-engine" data-live-engine></span>
            <button type="button" class="live-icon-button" data-live="close" aria-label="Canlı sohbeti bitir">${icon("x")}</button>
        </div>

        <button type="button" class="live-orb" data-live="orb" aria-label="Küre — dokununca Lotus susar ya da dinlemeye geçer">
            <span class="live-orb-ring"></span>
            <span class="live-orb-ring live-orb-ring-2"></span>
            <span class="live-orb-core"></span>
        </button>

        <p class="live-status" data-live-status role="status" aria-live="polite"></p>

        <div class="live-lines" aria-live="polite">
            <p class="live-you" data-live-you></p>
            <p class="live-lotus" data-live-lotus></p>
        </div>

        <div class="live-actions">
            <button type="button" class="live-pill" data-live="mute" aria-pressed="false">${icon("mic")}<span data-live-mute-label>Sustur</span></button>
            <button type="button" class="live-pill live-pill-end" data-live="close">Bitir</button>
        </div>

        <p class="live-hint" data-live-hint></p>
    `;

    root.addEventListener("click", event => {

        const control = event.target.closest("[data-live]");

        if (!control) return;

        const action = control.dataset.live;

        if (action === "close") return stopLiveVoice();

        if (action === "orb") return dispatch({ type: "tap" });

        if (action === "mute") return dispatch({ type: session?.state.muted ? "unmute" : "mute" });

        if (action === "key") {

            stopLiveVoice();

            openKeyWizard({ provider: "groq" });
        }
    });

    document.body.appendChild(root);

    return root;
}

const part = name => root?.querySelector(`[${name}]`);

function setText(name, text) {

    const element = part(name);

    if (element && element.textContent !== text) element.textContent = text;
}

function render() {

    if (!root || !session) return;

    const { state, engine } = session;

    root.dataset.phase = state.phase;
    root.classList.toggle("is-muted", state.muted);

    setText("data-live-status", statusText(state, engine));
    setText("data-live-engine", ENGINE_NAMES[engine] ?? "");

    const muteButton = root.querySelector('[data-live="mute"]');

    muteButton.setAttribute("aria-pressed", String(state.muted));

    setText("data-live-mute-label", state.muted ? "Sesi aç" : "Sustur");

    const hint = part("data-live-hint");

    if (hint) {

        hint.innerHTML = state.phase === "error"
            ? (session.needsKey ? `<button type="button" class="live-link" data-live="key">Groq anahtarı ekle</button>` : "")
            : (engine === "whisper" && state.bargeIn ? "Konuşurken araya girebilirsin." : "");
    }
}

/** Shows the last thing said by each side, short enough to read at a glance. */
function showLines({ you, lotus } = {}) {

    const tail = text => {

        const clean = String(text ?? "").replace(/\s+/g, " ").trim();

        return clean.length > 240 ? `…${clean.slice(-240)}` : clean;
    };

    if (you !== undefined) setText("data-live-you", tail(you));

    if (lotus !== undefined) setText("data-live-lotus", tail(lotus));
}

// ----------------------------------------------------------
// Turn-taking
// ----------------------------------------------------------

function dispatch(event) {

    if (!session) return;

    const { state, effects } = reduce(session.state, event);

    session.state = state;

    render();

    for (const effect of effects) perform(effect);

    syncMic();
}

/** The microphone follows the phase: listening when it is the person's turn, quiet otherwise. */
function syncMic() {

    if (!session || session.state.phase === "idle" || session.state.phase === "error") return;

    const { phase, muted, bargeIn } = session.state;

    const turn = phase === "listening" || phase === "hearing";

    if (session.engine === "whisper") {

        if (!session.mic) return;

        if (muted) session.mic.setMode("off");
        else if (turn) session.mic.setMode("listen");
        else if (phase === "speaking" && bargeIn) session.mic.setMode("barge");
        else session.mic.setMode("off");

        return;
    }

    if (!session.listener) return;

    if (turn && !muted) {

        if (!session.listener.active) session.listener.start();

    } else if (session.listener.active) {

        session.listener.stop();
    }
}

function perform(effect) {

    switch (effect) {

        case "discard":
            session.mic?.discard();
            return;

        case "cancel-speech":
            session.speaker.cancel();
            return;

        case "stop-generation":
            if (chatManager.isGenerating) chatManager.stopGenerating();
            return;

        case "transcribe":
            return transcribe();

        case "send":
            return sendSpoken();

        case "teardown":
            return teardown();

        default:
            // "open" and "listen" need nothing more than syncMic()
            return;
    }
}

function sendSpoken() {

    const text = session.heard;

    session.chunker.reset();
    session.sawReply = false;

    showLines({ you: text, lotus: "" });

    if (!chatManager.sendPrompt(text)) {

        // A typed question is still being answered: don't talk over it.
        showToast("Lotus şu an bir yanıt hazırlıyor. Bitince tekrar konuş.", "info");

        dispatch({ type: "reply-failed" });
    }
}

async function transcribe() {

    const mine = session;
    const recording = session.recording;

    session.recording = null;

    const finish = text => {

        if (session !== mine) return;

        session.heard = text;

        dispatch({ type: "transcript", text });
    };

    if (!recording || peak(recording.samples) < MIN_PEAK) return finish("");

    try {

        const samples = downsample(recording.samples, recording.sampleRate, TARGET_RATE);

        const text = await transcribeWav(encodeWav(samples, TARGET_RATE), { language: config.voice.language });

        finish(text);

    } catch (error) {

        if (session !== mine) return;

        if (error?.code === "NO_KEY" || error?.code === "AUTH") {

            session.needsKey = true;

            return dispatch({ type: "fail", message: whisperError(error) });
        }

        showToast(whisperError(error), "error");

        finish("");
    }
}

// ----------------------------------------------------------
// The answer
// ----------------------------------------------------------

function speakChunks(chunks) {

    if (!chunks.length) return;

    for (const chunk of chunks) session.speaker.enqueue(chunk);

    session.sawReply = true;

    dispatch({ type: "reply-chunk" });
}

function onReplyStream(event) {

    if (!session || (session.state.phase !== "thinking" && session.state.phase !== "speaking")) return;

    const text = event.detail?.text ?? "";

    showLines({ lotus: text });

    speakChunks(session.chunker.push(text));
}

function onReplyFinal(event) {

    if (!session || (session.state.phase !== "thinking" && session.state.phase !== "speaking")) return;

    const { text = "", error = false } = event.detail ?? {};

    if (error) {

        // An error text can be long and technical: say the first sentence, the rest is on the screen.
        const spoken = text.length < 170 ? text : "Bir sorun oldu. Ekrandaki mesaja bak ya da tekrar dene.";

        showLines({ lotus: text });

        speakChunks(session.chunker.finish(spoken));

    } else {

        showLines({ lotus: text });

        speakChunks(session.chunker.finish(text));
    }

    session.sawReply = true;

    dispatch({ type: "reply-done", speaking: session.speaker.speaking || session.speaker.queued > 0 });
}

function onGenerating(event) {

    if (!session || event.detail?.generating) return;

    // The answer ended; if nothing was ever said (stopped, a picture, an error shown on screen) the turn is over.
    if (session.state.phase === "thinking" && !session.sawReply) {

        // Give a reply-final that follows setGenerating(false) a moment to arrive first.
        const mine = session;

        setTimeout(() => {

            if (session === mine && session.state.phase === "thinking" && !session.sawReply) dispatch({ type: "reply-failed" });

        }, 350);
    }
}

// ----------------------------------------------------------
// Start / stop
// ----------------------------------------------------------

function engineChoice() {

    return chooseEngine({
        recognizer: recognizerSupported(),
        recorder: micSupported(),
        groqKey: config.getProviderKeys("groq").length > 0,
        native: Boolean(window.LotusNative) || hasNative("openAuthUrl"),
        preferred: config.voice.liveEngine ?? "auto"
    });
}

async function holdScreenAwake() {

    try {

        if (!navigator.wakeLock) return null;

        const lock = await navigator.wakeLock.request("screen");

        return lock;

    } catch {

        return null;
    }
}

/**
 * Starts the live chat. Call it from a tap: the browser only allows the microphone and sound after one.
 */
export async function startLiveVoice() {

    if (session) return;

    const choice = engineChoice();

    if (choice.engine === "none") {

        showToast(UNAVAILABLE[choice.reason] ?? UNAVAILABLE.unsupported, "info", 6000);

        if (choice.reason === "need-key") openKeyWizard({ provider: "groq" });

        return;
    }

    ensureRoot();

    const speaker = createSpeaker({
        language: config.voice.language || "tr-TR",
        rate: config.voice.rate || 1,
        onIdle: () => dispatch({ type: "speech-idle" })
    });

    session = {
        engine: choice.engine,
        // Interrupting by voice needs the recorded microphone (echo cancellation + level); the browser's
        // recognizer would hear Lotus itself, so there a tap is the way to interrupt.
        state: initialState({ bargeIn: choice.engine === "whisper" && config.voice.bargeIn === true }),
        speaker,
        chunker: createChunker(),
        mic: null,
        listener: null,
        recording: null,
        heard: "",
        sawReply: false,
        needsKey: false,
        wakeLock: null,
        listeners: []
    };

    // Everything the chat says aloud by itself stays quiet: the live chat reads the answers.
    Speech.suspended = true;

    Speech.stopSpeaking();

    speaker.unlock();

    root.classList.remove("hidden");

    document.body.classList.add("live-voice-open");

    showLines({ you: "", lotus: "" });

    const on = (target, name, handler) => {

        target.addEventListener(name, handler);

        session.listeners.push(() => target.removeEventListener(name, handler));
    };

    on(document, "lotus:reply-stream", onReplyStream);
    on(document, "lotus:reply-final", onReplyFinal);
    on(document, "lotus:generating", onGenerating);

    on(document, "keydown", event => {

        if (event.key === "Escape") stopLiveVoice();
    });

    on(document, "visibilitychange", async () => {

        if (!document.hidden && session && !session.wakeLock) session.wakeLock = await holdScreenAwake();
    });

    dispatch({ type: "start" });

    try {

        if (choice.engine === "whisper") await openWhisperMic();
        else openBrowserListener();

    } catch (error) {

        if (!session) return;

        return dispatch({ type: "fail", message: micErrorMessage(error) });
    }

    if (!session) return;

    session.wakeLock = await holdScreenAwake();

    dispatch({ type: "ready" });
}

async function openWhisperMic() {

    session.mic = await openMic({
        onLevel: level => { if (session) session.level = level; },
        onEvent: event => {

            if (!session) return;

            if (event.type === "start") dispatch({ type: "speech-start" });
            else if (event.type === "cancel") dispatch({ type: "blip" });
            else if (event.type === "end") {

                session.recording = { samples: event.samples, sampleRate: event.sampleRate };

                dispatch({ type: "utterance" });
            }
        }
    });

    animateOrb();
}

function openBrowserListener() {

    session.listener = createBrowserListener({
        language: config.voice.language || "tr-TR",
        onSpeech: () => dispatch({ type: "speech-start" }),
        onInterim: text => showLines({ you: text }),
        onFinal: text => {

            session.heard = text;

            showLines({ you: text });

            dispatch({ type: "transcript", text });
        },
        onError: (error, fatal) => onListenerError(error, fatal)
    });

    animateOrb();
}

async function onListenerError(error, fatal) {

    if (!session) return;

    if (!fatal) {

        if (error === "network") showToast("Ses tanıma servisine ulaşılamıyor. İnternetini kontrol et.", "error");

        return;
    }

    // The browser's recognizer refused (an app WebView often does): carry on with Whisper when a key exists.
    if (error !== "not-allowed" && session.engine === "browser" && config.getProviderKeys("groq").length > 0 && micSupported()) {

        session.listener?.stop();

        session.listener = null;
        session.engine = "whisper";

        try {

            await openWhisperMic();

            render();

            syncMic();

            showToast("Tarayıcının ses tanıması çalışmadı, Whisper ile devam ediyorum.", "info");

            return;

        } catch (micError) {

            return dispatch({ type: "fail", message: micErrorMessage(micError) });
        }
    }

    const message = error === "not-allowed"
        ? "Mikrofon izni verilmedi. Tarayıcı ya da telefon ayarlarından Lotus’a mikrofon izni ver."
        : "Bu cihazın ses tanıma servisi çalışmıyor.";

    session.needsKey = config.getProviderKeys("groq").length === 0 && error !== "not-allowed";

    dispatch({ type: "fail", message });
}

/** The orb breathes with the microphone level (Whisper) or by itself (browser). */
function animateOrb() {

    if (!session || session.frame) return;

    const mine = session;

    let smooth = 0;

    const tick = () => {

        if (session !== mine) return;

        const target = Math.min(1, (mine.level ?? 0) * 9);

        smooth += (target - smooth) * 0.25;

        root.style.setProperty("--live-level", smooth.toFixed(3));

        mine.frame = requestAnimationFrame(tick);
    };

    mine.frame = requestAnimationFrame(tick);
}

function teardown() {

    const ended = session;

    if (!ended) return;

    // Keep the error on the screen: the person closes it. A normal stop removes the window.
    const failed = ended.state.phase === "error";

    try { ended.mic?.close(); } catch { /* gone */ }
    try { ended.listener?.stop(); } catch { /* gone */ }
    try { ended.speaker.cancel(); } catch { /* gone */ }
    try { ended.wakeLock?.release(); } catch { /* gone */ }

    if (ended.frame) cancelAnimationFrame(ended.frame);

    ended.listeners.forEach(remove => remove());

    ended.mic = null;
    ended.listener = null;

    Speech.suspended = false;

    document.body.classList.remove("live-voice-open");

    if (!failed) {

        root?.classList.add("hidden");

        session = null;

        return;
    }

    // An error screen stays up (its Bitir / key buttons close it); the session object only lives to draw it.
    ended.listeners = [];

    ended.frame = null;
}

/** Ends the live chat (the Bitir button, Escape, or leaving). */
export function stopLiveVoice() {

    if (!session) return;

    // A screen that is only showing an error has nothing left to stop.
    if (session.state.phase === "error") {

        root.classList.add("hidden");

        session = null;

        return;
    }

    if (chatManager.isGenerating) chatManager.stopGenerating();

    dispatch({ type: "stop" });

    session = null;
}

// ----------------------------------------------------------
// The button in the message bar
// ----------------------------------------------------------

function init() {

    const button = document.getElementById("live-button");

    if (!button) return;

    if (!liveVoiceSupported()) {

        button.classList.add("hidden");

        return;
    }

    button.addEventListener("click", event => {

        event.preventDefault();

        if (session) return stopLiveVoice();

        startLiveVoice();
    });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

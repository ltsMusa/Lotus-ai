/**
 * ==========================================================
 * Lotus AI - Video Stüdyosu: kayıt
 * ==========================================================
 * Çizilen kareleri + müziği tarayıcının kendi kaydedicisiyle (MediaRecorder) gerçek bir
 * video dosyasına çevirir. Sunucu yok, hesap yok, ücret yok: her şey cihazda olur.
 *
 * Kayıt GERÇEK ZAMANLIDIR: 30 saniyelik video ≈ 30 saniyede hazır olur. Bu sırada
 * ekranın açık kalması ve uygulamanın önde olması gerekir.
 *
 * Biçim: telefonlarda (Chrome/WebView H.264 destekliyorsa) MP4; destek yoksa WebM (VP9/VP8).
 * Dosya uzantısı HER ZAMAN gerçek biçime uyar.
 * ==========================================================
 */

import { VIDEO_LIMITS, ASPECTS } from "./sceneModel.js";
import { createRenderer, loadVideoFonts } from "./frameRenderer.js";
import { renderMusic } from "./musicSynth.js";
import { patchWebmDuration } from "./webmFix.js";
import { hashSeed } from "./animation.js";

/** Formats, best first. The audio-less list is used when the music is off. */
const WITH_AUDIO = [
    ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "mp4"],
    ["video/mp4;codecs=avc1.4D401F,mp4a.40.2", "mp4"],
    ["video/mp4;codecs=avc1,mp4a.40.2", "mp4"],
    ["video/webm;codecs=vp9,opus", "webm"],
    ["video/webm;codecs=vp8,opus", "webm"],
    ["video/webm", "webm"]
];

const SILENT = [
    ["video/mp4;codecs=avc1.42E01E", "mp4"],
    ["video/mp4;codecs=avc1.4D401F", "mp4"],
    ["video/mp4;codecs=avc1", "mp4"],
    ["video/webm;codecs=vp9", "webm"],
    ["video/webm;codecs=vp8", "webm"],
    ["video/webm", "webm"]
];

/**
 * The best format this browser can record.
 * A plain "video/mp4" is never chosen on purpose: some browsers then put VP9 inside an MP4 that many phones cannot play.
 * @param {(type: string) => boolean} isSupported
 * @returns {{ mime: string, ext: "mp4" | "webm" } | null}
 */
export function pickFormat(isSupported, withAudio = true) {

    for (const [mime, ext] of withAudio ? WITH_AUDIO : SILENT) {

        let ok = false;

        try { ok = Boolean(isSupported(mime)); } catch { ok = false; }

        if (ok) return { mime, ext };
    }

    return null;
}

/** Can this browser make a video at all? */
export function canRecordVideo() {

    return typeof MediaRecorder !== "undefined"
        && typeof HTMLCanvasElement !== "undefined"
        && typeof HTMLCanvasElement.prototype.captureStream === "function"
        && Boolean(pickFormat(type => MediaRecorder.isTypeSupported(type), false));
}

/** Bits per second that look clean for flat, animated graphics without making the file huge. */
export function bitrateFor(width, height, fps = VIDEO_LIMITS.fps) {

    return Math.round(Math.min(4_000_000, Math.max(1_500_000, width * height * fps * 0.085)));
}

const abortError = () => new DOMException("Video oluşturma durduruldu.", "AbortError");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Makes the video.
 * @param {object} model  parseScenes() result with the studio's choices applied
 * @param {{ canvas?: HTMLCanvasElement, signal?: AbortSignal, onProgress?: (info: { phase: string, fraction: number, time: number, total: number }) => void }} [options]
 * @returns {Promise<{ bytes: Uint8Array, mime: string, ext: string, seconds: number, width: number, height: number }>}
 */
export async function recordVideo(model, { canvas = null, signal = null, onProgress = () => {} } = {}) {

    if (!canRecordVideo()) throw new Error("Bu cihaz video kaydını desteklemiyor.");

    if (!model?.scenes?.length) throw new Error("Videoda sahne yok.");

    const size = ASPECTS[model.aspect] ?? ASPECTS["16:9"];

    const renderer = createRenderer(model, size);

    const total = renderer.total;

    const seed = hashSeed(`${model.title}|${model.scenes.length}|${model.music}`);

    // The sound engine is created NOW, still inside the tap that started this: some browsers only let a page make sound
    // (and a recording of it) when the engine starts in a tap. Making the music takes a few seconds, which would be too late.
    let audioContext = null;

    if (model.music !== "none") {

        try {

            const Context = window.AudioContext || window.webkitAudioContext;

            audioContext = new Context();

            audioContext.resume?.().catch?.(() => {});

        } catch {

            audioContext = null;
        }
    }

    const closeAudio = () => { try { audioContext?.close?.(); } catch { /* closed already */ } };

    // ----- 1. the music is made first (faster than real time)
    onProgress({ phase: "music", fraction: 0, time: 0, total });

    let music = null;

    if (model.music !== "none") {

        try {

            music = await renderMusic(model.music, total + 0.3, seed);

        } catch (error) {

            console.warn("Music could not be made:", error);

            music = null;
        }
    }

    if (signal?.aborted) { closeAudio(); throw abortError(); }

    // ----- 2. fonts and the first frame
    await loadVideoFonts();

    renderer.reset();

    const target = canvas ?? document.createElement("canvas");

    target.width = size.width;

    target.height = size.height;

    const ctx = target.getContext("2d", { alpha: false });

    renderer.draw(ctx, 0);

    const stream = target.captureStream(VIDEO_LIMITS.fps);

    let source = null;

    if (music && audioContext) {

        try {

            await audioContext.resume();

            const destination = audioContext.createMediaStreamDestination();

            source = audioContext.createBufferSource();

            source.buffer = music;

            source.connect(destination);

            destination.stream.getAudioTracks().forEach(track => stream.addTrack(track));

        } catch (error) {

            console.warn("Audio could not be attached:", error);

            music = null;

            source = null;
        }

    } else {

        music = null;
    }

    const format = pickFormat(type => MediaRecorder.isTypeSupported(type), Boolean(music));

    if (!format) {

        stream.getTracks().forEach(track => track.stop());

        closeAudio();

        throw new Error("Bu cihaz video kaydını desteklemiyor.");
    }

    let recorder;

    try {

        recorder = new MediaRecorder(stream, { mimeType: format.mime, videoBitsPerSecond: bitrateFor(size.width, size.height), audioBitsPerSecond: 128_000 });

    } catch (error) {

        stream.getTracks().forEach(track => track.stop());

        closeAudio();

        throw new Error(`Video kaydedici başlatılamadı: ${error?.message || error}`);
    }

    const chunks = [];

    recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };

    const stopped = new Promise((resolve, reject) => {

        recorder.onstop = resolve;

        recorder.onerror = event => reject(event?.error ?? new Error("Kayıt hatası"));
    });

    // Keep the screen awake while it records.
    let wake = null;

    try { wake = await navigator.wakeLock?.request?.("screen"); } catch { wake = null; }

    const cleanup = () => {

        try { wake?.release?.(); } catch { /* already released */ }

        stream.getTracks().forEach(track => { try { track.stop(); } catch { /* stopped */ } });

        closeAudio();
    };

    // ----- 3. record in real time
    let started = 0;

    let finished = false;

    try {

        recorder.start(1000);

        source?.start();

        started = performance.now();

        await new Promise((resolve, reject) => {

            let last = -1e9;

            const tick = () => {

                if (signal?.aborted) return reject(abortError());

                const now = performance.now();

                const time = (now - started) / 1000;

                if (now - last >= 1000 / VIDEO_LIMITS.fps - 3) {

                    last = now;

                    renderer.draw(ctx, Math.min(time, total));

                    onProgress({ phase: "record", fraction: Math.min(1, time / total), time: Math.min(time, total), total });
                }

                if (time >= total + 0.2) return resolve();

                // A hidden page gets no animation frames: keep going with a timer (slower, but the clock keeps true time).
                if (document.hidden) setTimeout(tick, 33);
                else requestAnimationFrame(tick);
            };

            tick();
        });

        renderer.draw(ctx, total);

        await sleep(160);

        const seconds = (performance.now() - started) / 1000;

        recorder.stop();

        await stopped;

        finished = true;

        let bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());

        // What the file really is (the browser may have chosen another container than asked).
        const actual = String(recorder.mimeType || format.mime).toLowerCase();

        const ext = actual.includes("mp4") ? "mp4" : "webm";

        if (ext === "webm") bytes = patchWebmDuration(bytes, seconds);

        onProgress({ phase: "done", fraction: 1, time: total, total });

        return { bytes, mime: ext === "mp4" ? "video/mp4" : "video/webm", ext, seconds, width: size.width, height: size.height };

    } finally {

        if (!finished) {

            try { if (recorder.state !== "inactive") recorder.stop(); } catch { /* stopped already */ }
        }

        cleanup();
    }
}

/**
 * ==========================================================
 * Lotus AI - Video Stüdyosu (pencere)
 * ==========================================================
 * Bir video kartındaki "Videoyu oluştur" düğmesinin açtığı pencere:
 *   • sahnelerin küçük resimleri (birine dokununca büyük önizleme),
 *   • şekil (yatay / dikey / kare), tema ve müzik seçimi,
 *   • "Önizle" (sessiz, hızlı bakış) ve "Videoyu oluştur" (gerçek video dosyası),
 *   • bitince oynatıcı + "İndir".
 *
 * Video cihazda, gerçek zamanlı kaydedilir (js/video/recorder.js). Hiçbir şey sunucuya gitmez
 * ve sohbete kaydedilmez: sadece senaryo metni sohbette durur, video bu pencerede yaşar.
 * ==========================================================
 */

import { parseScenes, withOptions, describeScenes, videoName, ASPECTS, THEME_KEYS, THEME_LABELS, MUSIC_KEYS, MUSIC_LABELS } from "./sceneModel.js";
import { THEMES } from "./themes.js";
import { createRenderer, loadVideoFonts } from "./frameRenderer.js";
import { canRecordVideo, recordVideo } from "./recorder.js";
import { saveBytesFile } from "../clipboard.js";
import { savedMessage } from "../fileCards.js";
import { formatSize, hashText } from "../fileDelivery.js";
import { showToast } from "../toast.js";
import { icon, escapeHtml } from "../utils.js";

let root = null;

let session = null;

/** Finished videos of this page visit (so closing and reopening does not record again). */
const finished = new Map();

const FINISHED_LIMIT = 3;

const THUMB_WIDTH = 176;

function minutes(seconds) {

    const whole = Math.round(seconds);

    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function ensureRoot() {

    if (root?.isConnected) return root;

    root = document.createElement("div");

    root.id = "video-studio";
    root.className = "modal imgstudio vidstudio hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "vidstudio-title");

    root.innerHTML = `
        <div class="modal-content vidstudio-content">
            <div class="modal-header">
                <h2 id="vidstudio-title">${icon("video")}Video stüdyosu</h2>
                <button type="button" class="imgstudio-close" data-action="close" aria-label="Kapat">${icon("x")}</button>
            </div>

            <div class="imgstudio-body">
                <div class="vid-stage" id="vid-stage">
                    <canvas id="vid-canvas" aria-label="Video önizlemesi"></canvas>
                    <video id="vid-player" controls playsinline hidden></video>
                </div>

                <p class="vid-meta" id="vid-meta"></p>

                <div class="vid-strip" id="vid-strip" role="listbox" aria-label="Sahneler"></div>

                <div class="imgstudio-group" role="radiogroup" aria-label="Video şekli">
                    <span class="imgstudio-label">Şekil</span>
                    <div class="imgstudio-chips" id="vid-aspects"></div>
                </div>

                <div class="imgstudio-group" role="radiogroup" aria-label="Renk teması">
                    <span class="imgstudio-label">Tema</span>
                    <div class="imgstudio-chips" id="vid-themes"></div>
                </div>

                <div class="imgstudio-group" role="radiogroup" aria-label="Müzik">
                    <span class="imgstudio-label">Müzik</span>
                    <div class="imgstudio-chips" id="vid-music"></div>
                </div>

                <div class="vid-progress hidden" id="vid-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
                    <span class="vid-progress-bar" id="vid-progress-bar"></span>
                </div>

                <p class="imgstudio-hint" id="vid-hint" role="status" aria-live="polite"></p>

                <div class="imgstudio-actions vid-actions">
                    <button type="button" class="message-choice-button secondary" data-action="preview" id="vid-preview">${icon("play")}<span>Önizle</span></button>
                    <button type="button" class="message-choice-button primary" data-action="create" id="vid-create">${icon("video")}<span>Videoyu oluştur</span></button>
                    <button type="button" class="message-choice-button primary hidden" data-action="download" id="vid-download">${icon("download")}<span>İndir</span></button>
                </div>
            </div>
        </div>
    `;

    root.addEventListener("click", event => {

        // The window stays open while a video is being recorded (an accidental tap must not lose it).
        if (event.target === root) return session?.busy ? undefined : finish();

        const chip = event.target.closest("[data-chip]");

        if (chip && session) return choose(chip.dataset.chip, chip.dataset.value);

        const thumb = event.target.closest("[data-scene]");

        if (thumb && session) return showScene(Number(thumb.dataset.scene));

        const button = event.target.closest("[data-action]");

        if (!button) return;

        const action = button.dataset.action;

        if (action === "close") finish();
        else if (action === "preview") togglePreview();
        else if (action === "create") create();
        else if (action === "stop") stopRecording();
        else if (action === "download") download();
    });

    document.body.appendChild(root);

    return root;
}

const $ = id => root?.querySelector(`#${id}`);

// ----------------------------------------------------------
// Choices
// ----------------------------------------------------------

function chip(kind, value, label, selected, extra = "") {

    return `<button type="button" class="imgstudio-chip${selected ? " is-selected" : ""}" role="radio" aria-checked="${selected}" data-chip="${kind}" data-value="${escapeHtml(value)}"${session?.busy ? " disabled" : ""}>${extra}${escapeHtml(label)}</button>`;
}

function renderChips() {

    if (!session) return;

    const { aspect, theme, music } = session.options;

    $("vid-aspects").innerHTML = Object.entries(ASPECTS).map(([key, item]) => chip("aspect", key, item.label, key === aspect)).join("");

    $("vid-themes").innerHTML = THEME_KEYS.map(key => {

        const colors = THEMES[key].bg;

        return chip("theme", key, THEME_LABELS[key], key === theme, `<span class="vid-swatch" style="background:linear-gradient(135deg, ${colors[1]}, ${colors[2]})"></span>`);

    }).join("");

    $("vid-music").innerHTML = MUSIC_KEYS.map(key => chip("music", key, MUSIC_LABELS[key], key === music)).join("");
}

function currentModel() {

    return withOptions(session.model, session.options);
}

/** A short key for "this script with these choices" (the finished-videos cache). */
function resultKey() {

    const { aspect, theme, music } = session.options;

    return `${hashText(session.source)}|${aspect}|${theme}|${music}`;
}

function choose(kind, value) {

    if (!session || session.busy) return;

    stopPreview();

    session.options[kind] = value;

    renderChips();

    // New look: the thumbnails are drawn again, and a finished video of these choices is shown if there is one.
    rebuildRenderer();

    drawThumbs();

    showScene(session.scene);

    showResult(finished.get(resultKey()) ?? null);
}

function setHint(text) {

    const hint = $("vid-hint");

    if (hint) hint.textContent = text;
}

function setProgress(fraction, text) {

    const bar = $("vid-progress");

    bar.classList.toggle("hidden", fraction === null);

    if (fraction !== null) {

        $("vid-progress-bar").style.width = `${Math.round(fraction * 100)}%`;

        bar.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
    }

    if (text !== undefined) setHint(text);
}

function ratioOf(aspect) {

    const { width, height } = ASPECTS[aspect];

    return width / height;
}

function updateMeta() {

    const model = currentModel();

    const parts = [`${model.scenes.length} sahne`, minutes(model.seconds), ASPECTS[model.aspect].label];

    $("vid-meta").textContent = parts.join(" · ");

    $("vid-stage").style.setProperty("--vid-ratio", String(ratioOf(model.aspect)));
}

// ----------------------------------------------------------
// Pictures: stage and thumbnails
// ----------------------------------------------------------

function rebuildRenderer() {

    session.renderer = createRenderer(currentModel());

    const canvas = $("vid-canvas");

    canvas.width = session.renderer.width;

    canvas.height = session.renderer.height;

    updateMeta();
}

function showScene(index) {

    if (!session) return;

    session.scene = Math.max(0, Math.min(session.model.scenes.length - 1, index));

    const canvas = $("vid-canvas");

    if (!canvas.hidden && !session.busy && !session.previewing) {

        session.renderer.draw(canvas.getContext("2d"), session.renderer.thumbTime(session.scene));
    }

    root.querySelectorAll("[data-scene]").forEach(button => {

        const active = Number(button.dataset.scene) === session.scene;

        button.classList.toggle("is-active", active);

        button.setAttribute("aria-selected", String(active));
    });
}

function drawThumbs() {

    const strip = $("vid-strip");

    const model = currentModel();

    const ratio = ratioOf(model.aspect);

    const height = Math.round(THUMB_WIDTH / ratio);

    strip.innerHTML = model.scenes.map((scene, index) => `
        <button type="button" class="vid-thumb" role="option" data-scene="${index}" aria-label="Sahne ${index + 1}">
            <canvas width="${THUMB_WIDTH}" height="${height}"></canvas>
            <small>${index + 1} · ${scene.seconds.toFixed(1).replace(".0", "")} sn</small>
        </button>
    `).join("");

    const token = ++session.thumbToken;

    const renderer = session.renderer;

    const canvases = [...strip.querySelectorAll("canvas")];

    // A few at a time, so a long script does not freeze the window while it opens.
    const step = (from) => {

        if (!session || token !== session.thumbToken) return;

        for (let index = from; index < Math.min(from + 3, canvases.length); index++) {

            const ctx = canvases[index].getContext("2d");

            ctx.save();

            ctx.scale(THUMB_WIDTH / renderer.width, height / renderer.height);

            renderer.draw(ctx, renderer.thumbTime(index));

            ctx.restore();
        }

        if (from + 3 < canvases.length) setTimeout(() => step(from + 3), 0);
    };

    step(0);
}

// ----------------------------------------------------------
// Preview (silent, no recording)
// ----------------------------------------------------------

function setPreviewButton(playing) {

    const button = $("vid-preview");

    button.querySelector("span").textContent = playing ? "Durdur" : "Önizle";

    button.querySelector("use")?.setAttribute("href", playing ? "#i-stop" : "#i-play");
}

function stopPreview() {

    if (!session?.previewing) return;

    session.previewing = false;

    cancelAnimationFrame(session.previewFrame);

    setPreviewButton(false);

    setProgress(null, "");

    showScene(session.scene);
}

function togglePreview() {

    if (!session || session.busy) return;

    if (session.previewing) return stopPreview();

    showResult(null);

    session.previewing = true;

    setPreviewButton(true);

    const canvas = $("vid-canvas");

    const ctx = canvas.getContext("2d");

    const renderer = session.renderer;

    const started = performance.now();

    const tick = now => {

        if (!session?.previewing) return;

        const time = (now - started) / 1000;

        renderer.draw(ctx, time);

        setProgress(Math.min(1, time / renderer.total), `Önizleme (sessiz) · ${minutes(time)} / ${minutes(renderer.total)}`);

        if (time >= renderer.total) return stopPreview();

        session.previewFrame = requestAnimationFrame(tick);
    };

    session.previewFrame = requestAnimationFrame(tick);
}

// ----------------------------------------------------------
// Recording
// ----------------------------------------------------------

function setBusy(busy) {

    session.busy = busy;

    const create = $("vid-create");

    create.dataset.action = busy ? "stop" : "create";

    create.querySelector("span").textContent = busy ? "Durdur" : session.result ? "Yeniden oluştur" : "Videoyu oluştur";

    create.querySelector("use")?.setAttribute("href", busy ? "#i-stop" : "#i-video");

    $("vid-preview").disabled = busy;

    root.querySelectorAll("[data-chip]").forEach(button => { button.disabled = busy; });
}

function stopRecording() {

    session?.abort?.abort();
}

const PHASE_TEXT = {
    music: "Müzik hazırlanıyor…"
};

async function create() {

    if (!session || session.busy) return;

    if (!canRecordVideo()) {

        setHint("Bu cihazın tarayıcısı video kaydını desteklemiyor. Önizleme çalışır; videoyu başka bir tarayıcıda (Chrome) oluşturabilirsin.");

        return;
    }

    stopPreview();

    showResult(null);

    const model = currentModel();

    const abort = new AbortController();

    session.abort = abort;

    setBusy(true);

    setProgress(0, "Müzik hazırlanıyor…");

    const stage = $("vid-canvas");

    const mySession = session;

    // The choices are locked while recording, so this key is also the key of the finished video.
    const key = resultKey();

    try {

        const result = await recordVideo(model, {

            canvas: stage,

            signal: abort.signal,

            onProgress: ({ phase, fraction, time, total }) => {

                if (session !== mySession) return;

                if (phase === "record") setProgress(fraction, `Kaydediliyor · ${minutes(time)} / ${minutes(total)} — bu pencereyi ve ekranı açık tut`);
                else if (phase === "done") setProgress(1, "Video hazırlanıyor…");
                else setProgress(0, PHASE_TEXT[phase] ?? "");
            }
        });

        const entry = {
            ...result,
            name: videoName(mySession.name, result.ext),
            url: URL.createObjectURL(new Blob([result.bytes], { type: result.mime }))
        };

        // Kept for the next time the window opens with these choices.
        remember(key, entry);

        if (session === mySession) showResult(entry);

    } catch (error) {

        if (session === mySession) {

            if (error?.name === "AbortError") setProgress(null, "Video oluşturma durduruldu.");
            else setProgress(null, error?.message || "Video oluşturulamadı.");

            showScene(session.scene);
        }

        if (error?.name !== "AbortError") console.warn("Video failed:", error);

    } finally {

        if (session === mySession) {

            setBusy(false);

            setProgress(null);
        }
    }
}

function remember(key, entry) {

    if (!key) return;

    const old = finished.get(key);

    if (old && old !== entry) URL.revokeObjectURL(old.url);

    finished.delete(key);

    finished.set(key, entry);

    while (finished.size > FINISHED_LIMIT) {

        const [oldestKey, oldest] = finished.entries().next().value;

        URL.revokeObjectURL(oldest.url);

        finished.delete(oldestKey);
    }
}

function showResult(entry) {

    if (!session) return;

    const player = $("vid-player");

    const canvas = $("vid-canvas");

    const download = $("vid-download");

    session.result = entry;

    if (!entry) {

        player.pause?.();

        player.removeAttribute("src");

        player.load?.();

        player.hidden = true;

        canvas.hidden = false;

        download.classList.add("hidden");

        if (!session.busy) $("vid-create").querySelector("span").textContent = "Videoyu oluştur";

        if (!session.busy && !session.previewing) {

            session.renderer.draw(canvas.getContext("2d"), session.renderer.thumbTime(session.scene));
        }

        return;
    }

    player.src = entry.url;

    player.hidden = false;

    canvas.hidden = true;

    download.classList.remove("hidden");

    download.querySelector("span").textContent = `İndir · ${entry.ext.toUpperCase()} · ${formatSize(entry.bytes.length)}`;

    $("vid-create").querySelector("span").textContent = "Yeniden oluştur";

    setHint(entry.ext === "webm"
        ? "Hazır. Bu cihaz WebM üretiyor: bilgisayarda ve çoğu uygulamada oynar; bir uygulama açmazsa Chrome ile aç ya da MP4'e çevir."
        : "Hazır. Videoyu indirip paylaşabilirsin.");
}

async function download() {

    const entry = session?.result;

    if (!entry) return;

    const button = $("vid-download");

    button.disabled = true;

    try {

        const mode = await saveBytesFile(entry.name, entry.bytes, entry.mime);

        showToast(savedMessage(mode, entry.name), mode === "failed" ? "error" : "success", 5000);

    } finally {

        button.disabled = false;
    }
}

// ----------------------------------------------------------
// Open / close
// ----------------------------------------------------------

function finish() {

    if (!session) return;

    stopRecording();

    stopPreview();

    session.thumbToken++;

    document.removeEventListener("keydown", session.onKeydown);

    const { resolve, opener } = session;

    session = null;

    const player = root?.querySelector("#vid-player");

    try { player?.pause?.(); } catch { /* no player */ }

    root?.classList.add("hidden");

    try { opener?.focus?.(); } catch { /* element gone */ }

    resolve();
}

/**
 * @param {{ source: string, name?: string }} options  the scenario text and the file name the model gave
 */
export async function openVideoStudio({ source, name = "lotus-video" } = {}) {

    if (session) return;

    const model = parseScenes(source);

    if (!model.scenes.length) {

        showToast("Bu senaryoda sahne bulunamadı.", "error");

        return;
    }

    ensureRoot();

    await new Promise(resolve => {

        session = {
            source: String(source ?? ""),
            name,
            model,
            options: { aspect: model.aspect, theme: model.theme, music: model.music },
            renderer: null,
            scene: 0,
            busy: false,
            previewing: false,
            previewFrame: 0,
            thumbToken: 0,
            abort: null,
            result: null,
            key: "",
            resolve,
            opener: document.activeElement,
            onKeydown: event => {

                if (event.key === "Escape") finish();
            }
        };

        document.addEventListener("keydown", session.onKeydown);

        $("vid-preview").disabled = false;

        setBusy(false);

        setProgress(null, model.warnings.join(" "));

        renderChips();

        rebuildRenderer();

        root.classList.remove("hidden");

        $("vid-create").focus({ preventScroll: true });

        // Fonts first, then the pictures (otherwise the first thumbnails would use a fallback font).
        loadVideoFonts().then(() => {

            if (!session) return;

            session.renderer.reset();

            drawThumbs();

            showScene(0);

            const cached = finished.get(resultKey());

            if (cached) {

                session.key = resultKey();

                showResult(cached);
            }
        });
    });
}

export const isVideoStudioOpen = () => Boolean(session);

export { describeScenes };

export default { open: openVideoStudio, isOpen: isVideoStudioOpen };

/**
 * ==========================================================
 * Lotus AI - Video Stüdyosu: sahne senaryosu (saf)
 * ==========================================================
 * "Şunun tanıtım videosunu yap" dendiğinde model bir SENARYO yazar (düz metin, JSON değil —
 * küçük modeller de bozmadan yazabilsin diye); tarayıcı bunu gerçek bir video dosyasına çevirir.
 *
 *   tema: neon              ← bütün video için (tema, müzik, oran, başlık)
 *   müzik: sakin
 *   oran: 16:9
 *   ---
 *   # Lotus AI               ← büyük başlık
 *   ## Düşün. Üret. Geliş.   ← alt başlık
 *   süre: 4                  ← bu sahne için (süre, geçiş, efekt, zemin)
 *   ---
 *   ## Neler yapar?
 *   - Sohbet eder           ← maddeler tek tek belirir
 *   - Belge hazırlar
 *   > Kısa bir alıntı        ← alıntı
 *   Düz satır = açıklama
 *
 * Sahneler `---` ile ayrılır. Burada DOM, ses ve ağ yok: `node --test` ile denenir
 * (tests/video.test.mjs). Çizim js/video/frameRenderer.js'te, kayıt js/video/recorder.js'te.
 * ==========================================================
 */

import { foldForSearch } from "../searchPolicy.js";

export const VIDEO_LIMITS = {
    chars: 14_000,
    scenes: 20,
    /** The whole video, in seconds (it is recorded in real time). */
    seconds: 90,
    sceneMin: 1.5,
    sceneMax: 12,
    lineChars: 160,
    bullets: 6,
    bulletChars: 80,
    fps: 30,
    /** How long two scenes overlap while one changes into the next. */
    transition: 0.7
};

export const ASPECTS = {
    "16:9": { width: 1280, height: 720, label: "Yatay 16:9" },
    "9:16": { width: 720, height: 1280, label: "Dikey 9:16" },
    "1:1": { width: 960, height: 960, label: "Kare 1:1" }
};

export const THEME_KEYS = ["neon", "sunset", "ocean", "forest", "aurora", "night", "paper"];
export const MUSIC_KEYS = ["calm", "upbeat", "epic", "none"];
export const TRANSITION_KEYS = ["fade", "slide", "zoom", "wipe"];
export const MOTION_KEYS = ["zoom-in", "zoom-out", "pan", "float", "none"];
export const BACKGROUND_KEYS = ["gradient", "waves", "stars", "grid", "bokeh", "aurora", "stripes"];

export const MUSIC_LABELS = { calm: "Sakin", upbeat: "Enerjik", epic: "Epik", none: "Müziksiz" };
export const THEME_LABELS = { neon: "Neon", sunset: "Gün batımı", ocean: "Okyanus", forest: "Orman", aurora: "Aurora", night: "Gece", paper: "Kâğıt" };

// What a person (or a model) may write → the key used inside the engine. All compared folded (no accents, lower case).
const ALIASES = {
    theme: { neon: ["neon", "mor", "lotus"], sunset: ["gun batimi", "gunbatimi", "sunset", "turuncu"], ocean: ["okyanus", "deniz", "ocean", "mavi"], forest: ["orman", "forest", "yesil"], aurora: ["aurora", "kutup"], night: ["gece", "night", "siyah", "koyu"], paper: ["kagit", "paper", "acik", "beyaz", "gunduz"] },
    music: { calm: ["sakin", "calm", "huzurlu", "rahat", "yumusak"], upbeat: ["enerjik", "hareketli", "upbeat", "tempolu", "neseli", "dinamik"], epic: ["epik", "epic", "dramatik", "sinematik", "guclu"], none: ["yok", "sessiz", "none", "muziksiz", "muzik yok", "kapali", "hayir"] },
    aspect: { "16:9": ["16:9", "yatay", "landscape", "genis", "youtube"], "9:16": ["9:16", "dikey", "portrait", "reels", "shorts", "hikaye", "tiktok", "story"], "1:1": ["1:1", "kare", "square", "instagram"] },
    transition: { fade: ["solma", "gecis", "fade", "yumusak", "karisim", "erime"], slide: ["kaydir", "slide", "kayma"], zoom: ["yakinlas", "zoom", "buyut"], wipe: ["perde", "silme", "wipe", "sil"] },
    motion: { "zoom-in": ["yakinlas", "zoom", "buyut", "zoom in"], "zoom-out": ["uzaklas", "zoom out", "kucult"], pan: ["kaydir", "pan", "yatay"], float: ["suzul", "float", "salin", "yuzdur"], none: ["yok", "sabit", "none", "durgun"] },
    background: { gradient: ["gradyan", "renk", "duz", "gradient", "sade"], waves: ["dalga", "dalgalar", "waves", "deniz"], stars: ["yildiz", "yildizlar", "uzay", "stars", "gokyuzu"], grid: ["izgara", "grid", "synthwave", "retro", "sinthwave"], bokeh: ["isik", "isiklar", "bokeh", "baloncuk", "parcacik", "parcaciklar", "balon"], aurora: ["aurora", "kutup isiklari", "perde isik"], stripes: ["cizgi", "cizgiler", "seritler", "stripes", "serit"] }
};

function pick(kind, value) {

    const folded = foldForSearch(value).replace(/[.!]+$/g, "");

    if (!folded) return "";

    for (const [key, names] of Object.entries(ALIASES[kind])) {

        if (key === folded || names.includes(folded)) return key;
    }

    // "gün batımı teması", "dikey (9:16)", "sakin müzik" — a known word inside the value
    for (const [key, names] of Object.entries(ALIASES[kind])) {

        if (names.some(name => name.length > 3 && folded.includes(name))) return key;
    }

    return "";
}

// Directive names (folded) → what they set. `global` ones count wherever they are written.
const DIRECTIVES = {
    baslik: ["title", true], title: ["title", true], video: ["title", true],
    tema: ["theme", true], theme: ["theme", true], renk: ["colors", false], color: ["colors", false],
    muzik: ["music", true], music: ["music", true], ses: ["music", true],
    oran: ["aspect", true], format: ["aspect", true], aspect: ["aspect", true], yonlendirme: ["aspect", true],
    sure: ["seconds", false], duration: ["seconds", false], sn: ["seconds", false], saniye: ["seconds", false],
    gecis: ["transition", false], transition: ["transition", false],
    efekt: ["motion", false], hareket: ["motion", false], motion: ["motion", false], kamera: ["motion", false],
    zemin: ["background", false], "arka plan": ["background", false], arkaplan: ["background", false], background: ["background", false], bg: ["background", false]
};

/** Plain text from a line: no emphasis marks, no stray markdown, one space between words, not too long. */
function plain(text, max = VIDEO_LIMITS.lineChars) {

    return String(text ?? "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/(\*\*|__|~~)/g, "")
        .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,!?:;])/g, "$1$2")
        .replace(/`/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}

const HR = /^\s*(?:-{3,}|\*{3,}|_{3,}|={3,})\s*$/;

const DIRECTIVE_LINE = /^\s*(?:[-*•]\s+)?[*_]*([A-Za-zÇĞİÖŞÜçğıöşü][A-Za-zÇĞİÖŞÜçğıöşü ]{0,18}?)[*_]*\s*[:=]\s*(.+?)\s*$/;

function directive(line) {

    const match = line.match(DIRECTIVE_LINE);

    if (!match) return null;

    const key = foldForSearch(match[1]);

    const known = DIRECTIVES[key];

    if (!known) return null;

    return { name: known[0], global: known[1], value: plain(match[2].replace(/^[*_]+|[*_]+$/g, "")) };
}

function seconds(value) {

    const number = Number(String(value).replace(",", ".").match(/\d+(?:\.\d+)?/)?.[0]);

    return Number.isFinite(number) ? number : NaN;
}

function hexColors(value) {

    return (String(value).match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) ?? []).slice(0, 3).map(color => (color.length === 4 ? `#${[...color.slice(1)].map(c => c + c).join("")}` : color).toLowerCase());
}

function newScene() {

    return { title: "", headline: "", lines: [], bullets: [], quote: "", seconds: 0, transition: "", motion: "", background: "", colors: [] };
}

const hasContent = scene => Boolean(scene.title || scene.headline || scene.lines.length || scene.bullets.length || scene.quote);

/** How long a scene needs to be read comfortably, in seconds. */
export function autoSeconds(scene) {

    const text = (scene.title.length + scene.headline.length) * 0.05 + scene.lines.reduce((sum, line) => sum + line.length, 0) * 0.05 + (scene.quote ? scene.quote.length * 0.05 : 0);

    const bullets = scene.bullets.reduce((sum, bullet) => sum + 0.85 + bullet.length * 0.03, 0);

    return Math.round(Math.min(9, Math.max(2.5, 2.1 + text + bullets)) * 10) / 10;
}

/**
 * Splits the script into scenes.
 * @param {string} source
 * @returns {{ title: string, aspect: string, theme: string, music: string, scenes: object[], seconds: number, warnings: string[] }}
 */
export function parseScenes(source) {

    const warnings = [];

    let text = String(source ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");

    if (text.length > VIDEO_LIMITS.chars) {

        text = text.slice(0, VIDEO_LIMITS.chars);

        warnings.push("Senaryo çok uzundu; fazlası kesildi.");
    }

    // A model sometimes wraps the script in its own code fence.
    const lines = text.split("\n").filter(line => !/^\s*(?:```|~~~)/.test(line));

    const settings = { title: "", aspect: "", theme: "", music: "" };

    let blocks = [[]];

    for (const line of lines) {

        if (HR.test(line)) { blocks.push([]); continue; }

        blocks[blocks.length - 1].push(line);
    }

    // No "---" anywhere but several "# " headings (or, with no "# " at all, several "## " ones): every one starts a scene.
    if (blocks.length === 1) {

        const count = level => blocks[0].filter(line => new RegExp(`^\\s*#{${level}}\\s+\\S`).test(line)).length;

        const level = count(1) > 1 ? 1 : count(1) === 0 && count(2) > 1 ? 2 : 0;

        if (level) {

            const start = new RegExp(`^\\s*#{${level}}\\s+\\S`);

            const split = [[]];

            for (const line of blocks[0]) {

                if (start.test(line) && split[split.length - 1].some(entry => start.test(entry))) split.push([]);

                split[split.length - 1].push(line);
            }

            blocks = split;
        }
    }

    const scenes = [];

    for (const block of blocks) {

        const scene = newScene();

        for (const raw of block) {

            const line = raw.trim();

            if (!line) continue;

            const found = directive(line);

            if (found) {

                if (found.global) {

                    if (found.name === "title") settings.title = plain(found.value, 80);
                    else if (found.name === "theme") settings.theme = pick("theme", found.value) || settings.theme;
                    else if (found.name === "music") settings.music = pick("music", found.value) || settings.music;
                    else if (found.name === "aspect") settings.aspect = pick("aspect", found.value) || settings.aspect;

                } else if (found.name === "seconds") {

                    const value = seconds(found.value);

                    if (Number.isFinite(value)) scene.seconds = Math.min(VIDEO_LIMITS.sceneMax, Math.max(VIDEO_LIMITS.sceneMin, value));

                } else if (found.name === "colors") {

                    scene.colors = hexColors(found.value);

                } else {

                    scene[found.name] = pick(found.name, found.value) || scene[found.name];
                }

                continue;
            }

            const heading = line.match(/^(#{1,6})\s+(.+)$/);

            if (heading) {

                const value = plain(heading[2], 90);

                if (!value) continue;

                if (heading[1].length === 1 && !scene.title) scene.title = value;
                else if (!scene.headline) scene.headline = value;
                else scene.lines.push(value);

                continue;
            }

            const bullet = line.match(/^(?:[-*•]|\d{1,2}[.)])\s+(.+)$/);

            if (bullet) {

                const value = plain(bullet[1], VIDEO_LIMITS.bulletChars);

                if (value && scene.bullets.length < VIDEO_LIMITS.bullets) scene.bullets.push(value);

                continue;
            }

            const quote = line.match(/^>\s*(.+)$/);

            if (quote) {

                const value = plain(quote[1]);

                if (value) scene.quote = scene.quote ? `${scene.quote} ${value}`.slice(0, 220) : value;

                continue;
            }

            const value = plain(line);

            if (value && scene.lines.length < 4) scene.lines.push(value);
        }

        if (hasContent(scene)) scenes.push(scene);
    }

    if (scenes.length > VIDEO_LIMITS.scenes) {

        scenes.length = VIDEO_LIMITS.scenes;

        warnings.push(`En fazla ${VIDEO_LIMITS.scenes} sahne alınır; fazlası atıldı.`);
    }

    for (const scene of scenes) if (!scene.seconds) scene.seconds = autoSeconds(scene);

    // The whole video is limited (it is recorded in real time): shorten every scene alike.
    const total = () => scenes.reduce((sum, scene) => sum + scene.seconds, 0) - Math.max(0, scenes.length - 1) * VIDEO_LIMITS.transition * 0.8;

    if (scenes.length && total() > VIDEO_LIMITS.seconds) {

        const factor = VIDEO_LIMITS.seconds / total();

        for (const scene of scenes) scene.seconds = Math.max(VIDEO_LIMITS.sceneMin, Math.round(scene.seconds * factor * 10) / 10);

        warnings.push(`Video en fazla ${VIDEO_LIMITS.seconds} saniye olabilir; sahneler kısaltıldı.`);
    }

    const model = {
        title: settings.title,
        aspect: settings.aspect || "16:9",
        theme: settings.theme || "neon",
        music: settings.music || "calm",
        scenes,
        seconds: 0,
        warnings
    };

    model.scenes.forEach((scene, index) => {

        scene.kind = sceneKind(scene);
        scene.transition ||= index === 0 ? "fade" : TRANSITION_KEYS[index % TRANSITION_KEYS.length];
        scene.motion ||= MOTION_KEYS[index % 4];
    });

    model.seconds = planTimeline(model).total;

    return model;
}

/** How a scene is laid out: "title" | "bullets" | "quote" | "text". */
export function sceneKind(scene) {

    if (scene.bullets.length) return "bullets";

    if (scene.quote && !scene.title) return "quote";

    if (scene.title && scene.lines.length <= 1) return "title";

    return "text";
}

/**
 * When every scene starts and ends. A scene's last seconds overlap the next one's first seconds (the transition).
 * @returns {{ items: { start: number, end: number, overlapNext: number }[], total: number }}
 */
export function planTimeline(model) {

    const items = [];

    let cursor = 0;

    model.scenes.forEach((scene, index) => {

        const next = model.scenes[index + 1];

        const overlapNext = next ? Math.min(VIDEO_LIMITS.transition, scene.seconds * 0.35, next.seconds * 0.35) : 0;

        items.push({ start: cursor, end: cursor + scene.seconds, overlapNext });

        cursor += scene.seconds - overlapNext;
    });

    return { items, total: items.length ? items[items.length - 1].end : 0 };
}

/**
 * What is on screen at time `t`: one scene, or two while one changes into the next (progress 0 → 1).
 * @returns {{ a: number, b: number, progress: number }}  `b` is -1 when no transition is running.
 */
export function sceneAt(timeline, t) {

    const { items } = timeline;

    if (!items.length) return { a: -1, b: -1, progress: 0 };

    for (let index = 0; index < items.length; index++) {

        const item = items[index];

        const next = items[index + 1];

        if (next && item.overlapNext > 0 && t >= next.start && t < item.end) {

            return { a: index, b: index + 1, progress: Math.min(1, Math.max(0, (t - next.start) / item.overlapNext)) };
        }

        if (t < (next ? next.start : item.end) || !next) return { a: index, b: -1, progress: 0 };
    }

    return { a: items.length - 1, b: -1, progress: 0 };
}

/** What the card says before anything is built: "6 sahne · 0:28". */
export function describeScenes(source) {

    const model = parseScenes(source);

    if (!model.scenes.length) return "";

    const seconds = Math.round(model.seconds);

    return `${model.scenes.length} sahne · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The extension the real video will have, for the name the model wrote ("tanitim.mp4" → depends on the phone). */
export function videoName(name, ext) {

    const base = String(name ?? "video").replace(/\.[A-Za-z0-9]{1,8}$/, "").trim() || "video";

    return `${base}.${ext}`;
}

/** Replaces a few settings of a parsed model (the studio's choices) without parsing again. */
export function withOptions(model, { aspect, theme, music } = {}) {

    return {
        ...model,
        aspect: ASPECTS[aspect] ? aspect : model.aspect,
        theme: THEME_KEYS.includes(theme) ? theme : model.theme,
        music: MUSIC_KEYS.includes(music) ? music : model.music
    };
}

// ----------------------------------------------------------
// Does the message ask for a video?
// ----------------------------------------------------------

// \b only knows ASCII letters ("üret", "çek" would never match), so the word edges are spelled out.
const START = "(?<![\\p{L}\\p{N}])";

const END = "(?![\\p{L}\\p{N}])";

const NOUN = `${START}(?:video\\p{L}*|animasyon\\p{L}*|reels?\\p{L}*|shorts?\\p{L}*|tiktok\\p{L}*|k[ıi]sa\\s+film\\p{L}*|slayt\\s*show\\p{L}*|tan[ıi]t[ıi]m\\s+film\\p{L}*)`;

// "yaz" is in: "bir tanıtım videosu için senaryo yaz" is the same job. "çıkar" / "ver" are not: "videodan metin çıkar" is not a video request.
const MAKE = `${START}(?:yap\\p{L}*|olu[sş]tur\\p{L}*|haz[ıi]rla\\p{L}*|[uü]ret\\p{L}*|[cç]ek\\p{L}*|tasarla\\p{L}*|kur\\p{L}*|yaz\\p{L}*|render\\p{L}*|olsun|istiyorum)${END}`;

const VIDEO_ASKS = [
    new RegExp(`${NOUN}[^.?!\\n]{0,36}${MAKE}`, "iu"),
    new RegExp(`${MAKE}[^.?!\\n]{0,36}${NOUN}`, "iu"),
    /\b(?:make|create|generate|produce|build|render)\b[^.?!\n]{0,30}\b(?:video|animation|reel|short film|slideshow)\b/i
];

// A video that already exists ("bu videoyu özetle", "youtube videosu indir") is not a request to make one,
// and neither is code about videos ("video oynatıcı yaz", "video editörü uygulaması").
const VIDEO_NOT = [
    /\b(?:youtube|vimeo|instagram|tiktok)\b[^.?!\n]{0,30}\bvideo\w*\s+(?:özetle|çevir|izle|indir|anlat|açıkla|transkript)/i,
    /video\w*\s+(?:oynat\w*|player|edit[öo]r\w*|kod\w*|codec|uygulama\w*|sitesi\w*|api\b|format\w*)/i
];

/** True when the message looks like a request to make a video (decides whether Lotus is told the scene format). */
export function isVideoRequest(text) {

    const value = String(text ?? "").slice(0, 2000);

    if (!value.trim() || VIDEO_NOT.some(pattern => pattern.test(value))) return false;

    return VIDEO_ASKS.some(pattern => pattern.test(value));
}

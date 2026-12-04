/**
 * ==========================================================
 * Lotus AI - Video Stüdyosu: kare çizici
 * ==========================================================
 * Senaryodaki bir ANI bir canvas'a çizer (hiçbir dosya/video bilgisi yok):
 *
 *   const renderer = createRenderer(model);      // ölçüleri ve düzeni hazırlar
 *   renderer.draw(ctx, 4.2);                     // 4.2. saniyedeki kare
 *
 * Aynı kare hem canlı önizlemede, hem sahne küçük resimlerinde, hem de kayıtta kullanılır.
 * Her şey kodla çizilir (dış görsel yok): bu yüzden canvas "kirlenmez" ve kayıt hiç bozulmaz.
 * Rastgelelik tohumludur: aynı senaryo her seferinde aynı videoyu verir.
 * ==========================================================
 */

import { ASPECTS, planTimeline, sceneAt } from "./sceneModel.js";
import { themeOf, rgba, sceneColors } from "./themes.js";
import { clamp, window01, easeOutCubic, easeInOutCubic, mulberry32, hashSeed } from "./animation.js";

export const FONT_BODY = '"DM Sans", "LotusText", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif';

export const FONT_TITLE = '"Cormorant Garamond", "LotusTitle", Georgia, "Times New Roman", serif';

/** The fonts the frames use — load them before the first frame (they are tiny and mostly cached). */
export async function loadVideoFonts() {

    if (!document?.fonts?.load) return;

    // The local fallbacks (LotusTitle / LotusText) are what the offline phone app really has: load them too.
    const faces = ['700 64px "Cormorant Garamond"', '600 64px "Cormorant Garamond"', '400 32px "DM Sans"', '500 32px "DM Sans"', '700 32px "DM Sans"', '700 64px "LotusTitle"', '400 32px "LotusText"'];

    await Promise.race([
        Promise.all(faces.map(face => document.fonts.load(face, "Lotus Ağıçş").catch(() => null))),
        new Promise(resolve => setTimeout(resolve, 2500))
    ]);
}

// ----------------------------------------------------------
// Text: wrapping and fitting
// ----------------------------------------------------------

function wrap(ctx, text, maxWidth) {

    const space = ctx.measureText(" ").width;

    const lines = [];

    let current = { words: [], width: 0 };

    for (const word of String(text).split(" ").filter(Boolean)) {

        const width = ctx.measureText(word).width;

        if (current.words.length && current.width + space + width > maxWidth) {

            lines.push(current);

            current = { words: [], width: 0 };
        }

        current.width += (current.words.length ? space : 0) + width;

        current.words.push({ text: word, width });
    }

    if (current.words.length) lines.push(current);

    return { lines, space };
}

/** The biggest size (≤ max, ≥ min) at which the text fits `maxWidth` in at most `maxLines` lines. */
function fit(ctx, text, { family, weight = 400, max, min, maxWidth, maxLines, lineHeight = 1.14 }) {

    let size = max;

    for (;;) {

        ctx.font = `${weight} ${size}px ${family}`;

        const { lines, space } = wrap(ctx, text, maxWidth);

        const widest = lines.reduce((value, line) => Math.max(value, line.width), 0);

        if ((lines.length <= maxLines && widest <= maxWidth * 1.001) || size <= min + 0.01) {

            return { font: ctx.font, size, lines, space, width: widest, lineHeight: size * lineHeight, height: lines.length * size * lineHeight };
        }

        size = Math.max(min, size * 0.94);
    }
}

// ----------------------------------------------------------
// Layout: what is on a scene, where, and when it appears
// ----------------------------------------------------------

function layoutScene(ctx, scene, { W, H, u }, theme, colors, shrink) {

    const portrait = W < H;

    const maxWidth = W * (portrait ? 0.84 : 0.78);

    const blocks = [];

    const text = (value, options) => {

        if (!value) return null;

        const fitted = fit(ctx, value, { maxWidth, ...options, max: options.max * shrink, min: Math.min(options.max * shrink, options.min) });

        const block = { type: "text", ...fitted, color: options.color, align: options.align ?? "center", appear: options.appear, stagger: options.stagger ?? 0.07, glow: Boolean(options.glow), alpha: options.alpha ?? 1, gap: options.gap ?? 0 };

        blocks.push(block);

        return block;
    };

    const rule = (appear, gap = 0) => blocks.push({ type: "rule", width: 150 * u * shrink, height: Math.max(3, 5 * u), appear, gap, innerHeight: Math.max(3, 5 * u) });

    const kind = scene.kind;

    const titleSize = (portrait ? 108 : 124) * u;

    const body = colors.text ?? theme.text;

    if (kind === "title") {

        text(scene.title, { family: FONT_TITLE, weight: 700, max: titleSize, min: 40 * u, maxLines: 3, color: body, appear: 0.25, stagger: 0.13, glow: theme.glow, lineHeight: 1.04 });

        rule(0.85);

        text(scene.headline || scene.lines[0], { family: FONT_BODY, weight: 400, max: 40 * u, min: 22 * u, maxLines: 3, color: theme.muted, appear: 1.0, stagger: 0.05, gap: 0, lineHeight: 1.3 });

        for (const line of scene.headline ? scene.lines.slice(0, 2) : scene.lines.slice(1, 3)) {

            text(line, { family: FONT_BODY, weight: 400, max: 30 * u, min: 20 * u, maxLines: 2, color: theme.muted, appear: 1.5, stagger: 0.04, alpha: 0.85, lineHeight: 1.3 });
        }

    } else if (kind === "bullets") {

        text(scene.title, { family: FONT_TITLE, weight: 700, max: 84 * u, min: 38 * u, maxLines: 2, color: body, appear: 0.15, stagger: 0.09, glow: theme.glow });

        text(scene.headline, { family: FONT_TITLE, weight: 700, max: (scene.title ? 52 : 74) * u, min: 34 * u, maxLines: 2, color: scene.title ? theme.muted : body, appear: scene.title ? 0.35 : 0.15, stagger: 0.07, glow: theme.glow && !scene.title });

        rule(0.5);

        const indent = 50 * u;

        const innerWidth = maxWidth - indent;

        // One size for every bullet (the smallest that fits them all), so the list looks even.
        let size = (portrait ? 38 : 40) * u * shrink;

        for (const bullet of scene.bullets) size = Math.min(size, fit(ctx, bullet, { family: FONT_BODY, weight: 500, max: size, min: 22 * u, maxWidth: innerWidth, maxLines: 2 }).size);

        const fitted = scene.bullets.map(bullet => fit(ctx, bullet, { family: FONT_BODY, weight: 500, max: size, min: size, maxWidth: innerWidth, maxLines: 3 }));

        const widest = fitted.reduce((value, item) => Math.max(value, item.width), 0);

        const listWidth = indent + widest;

        const step = clamp((scene.seconds - 1.9) / Math.max(1, scene.bullets.length), 0.45, 1.05);

        fitted.forEach((item, index) => {

            blocks.push({ type: "bullet", ...item, x: (W - listWidth) / 2, indent, color: body, appear: 0.95 + index * step, gap: index === 0 ? 0 : 20 * u, accent: colors.accent, accent2: colors.accent2 });
        });

    } else if (kind === "quote") {

        blocks.push({ type: "glyph", size: 190 * u * shrink, height: 70 * u * shrink, appear: 0.1, color: colors.accent, gap: 0 });

        text(scene.quote, { family: FONT_TITLE, weight: 600, max: (portrait ? 68 : 74) * u, min: 30 * u, maxLines: portrait ? 8 : 5, color: body, appear: 0.35, stagger: 0.08, glow: false, lineHeight: 1.16 });

        rule(1.0, 8 * u);

        text(scene.lines[0], { family: FONT_BODY, weight: 400, max: 30 * u, min: 20 * u, maxLines: 2, color: theme.muted, appear: 1.2, stagger: 0.05 });

    } else {

        text(scene.title, { family: FONT_TITLE, weight: 700, max: 96 * u, min: 40 * u, maxLines: 2, color: body, appear: 0.15, stagger: 0.1, glow: theme.glow });

        text(scene.headline, { family: FONT_TITLE, weight: 700, max: (scene.title ? 54 : 84) * u, min: 34 * u, maxLines: 3, color: scene.title ? theme.muted : body, appear: scene.title ? 0.4 : 0.15, stagger: 0.08, glow: theme.glow && !scene.title });

        rule(0.6);

        scene.lines.forEach((line, index) => {

            text(line, { family: FONT_BODY, weight: 400, max: 38 * u, min: 22 * u, maxLines: 4, color: index === 0 ? body : theme.muted, appear: 0.9 + index * 0.45, stagger: 0.035, lineHeight: 1.32, gap: index === 0 ? 0 : 10 * u });
        });

        if (scene.quote) text(scene.quote, { family: FONT_TITLE, weight: 600, max: 48 * u, min: 26 * u, maxLines: 4, color: theme.muted, appear: 1.4, stagger: 0.06, gap: 14 * u });
    }

    // Vertical stack: blocks one under another with the gaps between them, centred (a little above the middle).
    const gapDefault = (previous, block) => {

        if (block.gap) return block.gap;

        if (block.type === "rule" || previous.type === "rule") return 26 * u * shrink;

        return 18 * u * shrink;
    };

    let total = 0;

    blocks.forEach((block, index) => {

        block.height ??= block.innerHeight ?? 0;

        block.space2 = index === 0 ? 0 : gapDefault(blocks[index - 1], block);

        total += block.space2 + block.height;
    });

    let y = (H - total) / 2 - H * 0.015;

    for (const block of blocks) {

        y += block.space2;

        block.y = y;

        y += block.height;
    }

    return { blocks, total, fits: total <= H * 0.86 };
}

// ----------------------------------------------------------
// Drawing the blocks
// ----------------------------------------------------------

function drawWords(ctx, block, lt, W, u, theme, colors) {

    ctx.font = block.font;

    ctx.textBaseline = "middle";

    ctx.textAlign = "left";

    ctx.fillStyle = block.color;

    if (block.glow) {

        ctx.shadowColor = rgba(colors.accent, 0.6);

        ctx.shadowBlur = 26 * u;

    } else if (theme.dark) {

        // a soft dark halo: the text stays readable on a bright wave or curtain
        ctx.shadowColor = "rgba(0, 0, 0, 0.38)";

        ctx.shadowBlur = 14 * u;
    }

    let index = 0;

    block.lines.forEach((line, row) => {

        let x = block.align === "left" ? block.x : (W - line.width) / 2;

        const y = block.y + row * block.lineHeight + block.lineHeight / 2;

        for (const word of line.words) {

            const progress = easeOutCubic((lt - (block.appear + index * block.stagger)) / 0.7);

            if (progress > 0.001) {

                ctx.globalAlpha = block.alpha * progress;

                ctx.fillText(word.text, x, y + (1 - progress) * block.size * 0.45);
            }

            x += word.width + block.space;

            index++;
        }
    });

    ctx.globalAlpha = 1;

    ctx.shadowBlur = 0;
}

function drawRule(ctx, block, lt, W, colors) {

    const progress = easeOutCubic((lt - block.appear) / 0.7);

    if (progress <= 0) return;

    const width = block.width * progress;

    const x = (W - width) / 2;

    const gradient = ctx.createLinearGradient(x, 0, x + Math.max(1, width), 0);

    gradient.addColorStop(0, colors.accent);

    gradient.addColorStop(1, colors.accent2);

    ctx.fillStyle = gradient;

    ctx.beginPath();

    ctx.roundRect ? ctx.roundRect(x, block.y, width, block.height, block.height / 2) : ctx.rect(x, block.y, width, block.height);

    ctx.fill();
}

function drawBullet(ctx, block, lt, u) {

    const progress = easeOutCubic((lt - block.appear) / 0.6);

    if (progress <= 0.001) return;

    ctx.globalAlpha = progress;

    const dx = (1 - progress) * -46 * u;

    const marker = block.size * 0.34;

    const midY = block.y + block.lineHeight / 2;

    const gradient = ctx.createLinearGradient(block.x, midY - marker, block.x + marker * 2, midY + marker);

    gradient.addColorStop(0, block.accent);

    gradient.addColorStop(1, block.accent2);

    ctx.fillStyle = gradient;

    ctx.save();

    ctx.translate(block.x + marker + dx, midY);

    ctx.scale(0.4 + 0.6 * progress, 0.4 + 0.6 * progress);

    ctx.beginPath();

    ctx.roundRect ? ctx.roundRect(-marker, -marker, marker * 2, marker * 2, marker * 0.55) : ctx.rect(-marker, -marker, marker * 2, marker * 2);

    ctx.fill();

    ctx.restore();

    ctx.font = block.font;

    ctx.textBaseline = "middle";

    ctx.textAlign = "left";

    ctx.fillStyle = block.color;

    block.lines.forEach((line, row) => {

        ctx.fillText(line.words.map(word => word.text).join(" "), block.x + block.indent + dx, block.y + row * block.lineHeight + block.lineHeight / 2);
    });

    ctx.globalAlpha = 1;
}

function drawGlyph(ctx, block, lt, W) {

    const progress = easeOutCubic((lt - block.appear) / 0.8);

    if (progress <= 0) return;

    ctx.globalAlpha = 0.6 * progress;

    ctx.font = `700 ${block.size}px ${FONT_TITLE}`;

    ctx.textAlign = "center";

    ctx.textBaseline = "alphabetic";

    ctx.fillStyle = block.color;

    ctx.fillText("“", W / 2, block.y + block.size * 0.62 + (1 - progress) * 20);

    ctx.globalAlpha = 1;
}

// ----------------------------------------------------------
// Backgrounds (all made of shapes)
// ----------------------------------------------------------

function makeField(seed) {

    const random = mulberry32(seed);

    return {
        stars: Array.from({ length: 120 }, () => ({ x: random(), y: random(), r: 0.4 + random() * 1.6, speed: 0.004 + random() * 0.02, twinkle: 0.8 + random() * 2.6, phase: random() * 6.28 })),
        bokeh: Array.from({ length: 26 }, () => ({ x: random(), y: random(), r: 0.025 + random() * 0.07, speed: 0.012 + random() * 0.035, sway: 0.01 + random() * 0.03, phase: random() * 6.28, tone: random() })),
        blobs: Array.from({ length: 3 }, (_, index) => ({ phase: random() * 6.28, speed: 0.12 + random() * 0.16, radius: 0.42 + random() * 0.22, orbit: 0.22 + random() * 0.2, tone: index % 2 }))
    };
}

function drawBase(ctx, W, H, u, theme, colors, field, tt) {

    const angle = 0.9 + Math.sin(tt * 0.08) * 0.25;

    const x = Math.cos(angle) * W * 0.5;

    const y = Math.sin(angle) * H * 0.5;

    const gradient = ctx.createLinearGradient(W / 2 - x, H / 2 - y, W / 2 + x, H / 2 + y);

    gradient.addColorStop(0, colors.bg[0]);

    gradient.addColorStop(0.55, colors.bg[1]);

    gradient.addColorStop(1, colors.bg[2]);

    ctx.fillStyle = gradient;

    ctx.fillRect(-4, -4, W + 8, H + 8);

    const reach = Math.max(W, H);

    for (const blob of field.blobs) {

        const cx = W * 0.5 + Math.cos(blob.phase + tt * blob.speed) * W * blob.orbit;

        const cy = H * 0.5 + Math.sin(blob.phase * 1.3 + tt * blob.speed * 0.8) * H * blob.orbit;

        const radius = reach * blob.radius;

        const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);

        const tone = blob.tone ? colors.accent2 : colors.accent;

        glow.addColorStop(0, rgba(tone, theme.dark ? 0.3 : 0.2));

        glow.addColorStop(1, rgba(tone, 0));

        ctx.fillStyle = glow;

        ctx.fillRect(0, 0, W, H);
    }
}

function drawWaves(ctx, W, H, u, colors, tt) {

    const step = Math.max(8, 12 * u);

    for (let layer = 0; layer < 4; layer++) {

        const amplitude = (20 + layer * 11) * u;

        const baseline = H * (0.7 + layer * 0.07);

        const frequency = ((1.5 + layer * 0.6) / W) * Math.PI * 2;

        const speed = 0.5 + layer * 0.17;

        ctx.beginPath();

        ctx.moveTo(0, H);

        for (let x = 0; x <= W + step; x += step) {

            ctx.lineTo(x, baseline + Math.sin(x * frequency + tt * speed + layer * 1.7) * amplitude + Math.sin(x * frequency * 0.43 - tt * speed * 0.7) * amplitude * 0.5);
        }

        ctx.lineTo(W, H);

        ctx.closePath();

        ctx.fillStyle = rgba(layer % 2 ? colors.accent : colors.accent2, 0.1 + layer * 0.05);

        ctx.fill();
    }
}

function drawStars(ctx, W, H, u, theme, field, tt) {

    ctx.fillStyle = theme.dark ? "#ffffff" : "#6b5a40";

    for (const star of field.stars) {

        const x = ((star.x + tt * star.speed) % 1) * W;

        const alpha = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(tt * star.twinkle + star.phase));

        ctx.globalAlpha = alpha * 0.9;

        ctx.beginPath();

        ctx.arc(x, star.y * H, star.r * u * 1.1, 0, Math.PI * 2);

        ctx.fill();
    }

    ctx.globalAlpha = 1;
}

function drawGrid(ctx, W, H, u, colors, tt) {

    const horizon = H * 0.64;

    const sun = ctx.createRadialGradient(W / 2, horizon, 0, W / 2, horizon, Math.min(W, H) * 0.34);

    sun.addColorStop(0, rgba(colors.accent, 0.55));

    sun.addColorStop(0.55, rgba(colors.accent2, 0.2));

    sun.addColorStop(1, rgba(colors.accent2, 0));

    ctx.fillStyle = sun;

    ctx.fillRect(0, 0, W, H);

    ctx.save();

    ctx.beginPath();

    ctx.rect(0, horizon, W, H - horizon);

    ctx.clip();

    ctx.strokeStyle = rgba(colors.accent2, 0.5);

    ctx.lineWidth = Math.max(1, 1.8 * u);

    for (let line = -14; line <= 14; line++) {

        ctx.beginPath();

        ctx.moveTo(W / 2 + line * W * 0.02, horizon);

        ctx.lineTo(W / 2 + line * W * 0.19, H);

        ctx.stroke();
    }

    const rows = 12;

    for (let row = 0; row < rows; row++) {

        const depth = ((row + (tt * 0.45) % 1) / rows);

        const y = horizon + (H - horizon) * depth * depth;

        ctx.globalAlpha = clamp(depth * 1.6);

        ctx.beginPath();

        ctx.moveTo(0, y);

        ctx.lineTo(W, y);

        ctx.stroke();
    }

    ctx.restore();

    ctx.globalAlpha = 1;
}

function drawBokeh(ctx, W, H, u, theme, colors, field, tt) {

    const reach = Math.max(W, H);

    for (const dot of field.bokeh) {

        const y = H * (1.12 - ((dot.y + tt * dot.speed) % 1.24));

        const x = (dot.x + Math.sin(tt * 0.5 + dot.phase) * dot.sway) * W;

        const radius = dot.r * reach * 0.8;

        const tone = dot.tone > 0.5 ? colors.accent : colors.accent2;

        const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);

        glow.addColorStop(0, rgba(tone, theme.dark ? 0.32 : 0.22));

        glow.addColorStop(0.75, rgba(tone, theme.dark ? 0.14 : 0.1));

        glow.addColorStop(1, rgba(tone, 0));

        ctx.fillStyle = glow;

        ctx.beginPath();

        ctx.arc(x, y, radius, 0, Math.PI * 2);

        ctx.fill();
    }
}

function drawAurora(ctx, W, H, u, colors, tt) {

    ctx.save();

    ctx.globalCompositeOperation = "lighter";

    const step = Math.max(10, 14 * u);

    for (let band = 0; band < 3; band++) {

        const top = (x) => H * (0.22 + band * 0.1) + Math.sin(x / W * 5.2 + tt * (0.4 + band * 0.13) + band * 1.9) * 55 * u + Math.sin(x / W * 11 - tt * 0.5) * 18 * u;

        const height = (x) => H * (0.3 + 0.08 * Math.sin(x / W * 3 + tt * 0.3 + band));

        ctx.beginPath();

        for (let x = 0; x <= W + step; x += step) ctx.lineTo(x, top(x));

        for (let x = W + step; x >= 0; x -= step) ctx.lineTo(x, top(x) + height(x));

        ctx.closePath();

        const gradient = ctx.createLinearGradient(0, H * 0.1, 0, H * 0.85);

        const tone = band % 2 ? colors.accent2 : colors.accent;

        gradient.addColorStop(0, rgba(tone, 0));

        gradient.addColorStop(0.45, rgba(tone, 0.26));

        gradient.addColorStop(1, rgba(tone, 0));

        ctx.fillStyle = gradient;

        ctx.fill();
    }

    ctx.restore();
}

function drawStripes(ctx, W, H, u, colors, tt) {

    ctx.save();

    ctx.translate(W / 2, H / 2);

    ctx.rotate(-0.35);

    const spacing = 170 * u;

    const reach = Math.hypot(W, H);

    const shift = (tt * 26 * u) % spacing;

    for (let x = -reach - spacing; x < reach; x += spacing) {

        ctx.fillStyle = rgba(colors.accent, 0.07);

        ctx.fillRect(x + shift, -reach, 62 * u, reach * 2);

        ctx.fillStyle = rgba(colors.accent2, 0.05);

        ctx.fillRect(x + shift + 84 * u, -reach, 26 * u, reach * 2);
    }

    ctx.restore();
}

function drawPattern(ctx, style, W, H, u, theme, colors, field, tt) {

    ctx.save();

    if (style === "waves") drawWaves(ctx, W, H, u, colors, tt);
    else if (style === "stars") drawStars(ctx, W, H, u, theme, field, tt);
    else if (style === "grid") drawGrid(ctx, W, H, u, colors, tt);
    else if (style === "bokeh") drawBokeh(ctx, W, H, u, theme, colors, field, tt);
    else if (style === "aurora") drawAurora(ctx, W, H, u, colors, tt);
    else if (style === "stripes") drawStripes(ctx, W, H, u, colors, tt);

    ctx.restore();
}

// ----------------------------------------------------------
// Camera motion
// ----------------------------------------------------------

function motionTransform(motion, progress, W, H, u, strength) {

    const eased = easeInOutCubic(progress);

    if (motion === "zoom-in") return { scale: 1 + 0.07 * strength * eased, x: 0, y: 0 };

    if (motion === "zoom-out") return { scale: 1 + 0.07 * strength * (1 - eased), x: 0, y: 0 };

    if (motion === "pan") return { scale: 1 + 0.05 * strength, x: (0.5 - eased) * W * 0.045 * strength, y: 0 };

    if (motion === "float") return { scale: 1 + 0.02 * strength, x: 0, y: Math.sin(progress * Math.PI * 2) * 9 * u * strength };

    return { scale: 1, x: 0, y: 0 };
}

function withMotion(ctx, W, H, motion, progress, u, strength, draw) {

    const { scale, x, y } = motionTransform(motion, progress, W, H, u, strength);

    ctx.save();

    ctx.translate(W / 2 + x, H / 2 + y);

    ctx.scale(scale, scale);

    ctx.translate(-W / 2, -H / 2);

    draw();

    ctx.restore();
}

// ----------------------------------------------------------
// The renderer
// ----------------------------------------------------------

/**
 * @param {object} model  parseScenes() result (optionally with withOptions() applied)
 * @param {{ width: number, height: number }} [size]
 */
export function createRenderer(model, size = ASPECTS[model.aspect] ?? ASPECTS["16:9"]) {

    const { width: W, height: H } = size;

    const u = Math.min(W, H) / 720;

    const theme = themeOf(model.theme);

    const timeline = planTimeline(model);

    const seed = hashSeed(`${model.title}|${model.theme}|${model.scenes.length}`);

    const fields = new Map();

    const layouts = new Map();

    const fieldFor = index => {

        if (!fields.has(index)) fields.set(index, makeField(seed + index * 7919));

        return fields.get(index);
    };

    const colorsFor = scene => ({ ...sceneColors(theme, scene), text: theme.text });

    const layoutFor = (ctx, index) => {

        if (!layouts.has(index)) {

            const scene = model.scenes[index];

            const colors = colorsFor(scene);

            // Too tall for the picture: try again a little smaller.
            let result;

            for (const shrink of [1, 0.88, 0.76, 0.66]) {

                result = layoutScene(ctx, scene, { W, H, u }, theme, colors, shrink);

                if (result.fits) break;
            }

            layouts.set(index, result);
        }

        return layouts.get(index);
    };

    function drawScene(ctx, index, localTime) {

        const scene = model.scenes[index];

        const item = timeline.items[index];

        const duration = item.end - item.start;

        const progress = clamp(localTime / duration);

        const colors = colorsFor(scene);

        const style = scene.background && scene.background !== "gradient" ? scene.background : (scene.background === "gradient" ? "" : theme.patterns[index % theme.patterns.length]);

        const field = fieldFor(index);

        // The background and the text move differently (a little parallax).
        withMotion(ctx, W, H, scene.motion, progress, u, 1, () => {

            drawBase(ctx, W, H, u, theme, colors, field, localTime + index * 3.1);

            if (style) drawPattern(ctx, style, W, H, u, theme, colors, field, localTime + index * 3.1);
        });

        // Small label of the whole video on top of the scenes that are not a title page.
        if (model.title && scene.kind !== "title") {

            ctx.save();

            ctx.globalAlpha = 0.6 * easeOutCubic(localTime / 0.8);

            ctx.fillStyle = theme.muted;

            ctx.font = `500 ${Math.round(20 * u)}px ${FONT_BODY}`;

            ctx.textAlign = "center";

            ctx.textBaseline = "middle";

            if ("letterSpacing" in ctx) ctx.letterSpacing = `${Math.round(3 * u)}px`;

            ctx.fillText(model.title.toUpperCase(), W / 2, H * 0.075);

            ctx.restore();
        }

        const layout = layoutFor(ctx, index);

        withMotion(ctx, W, H, scene.motion, progress, u, 0.45, () => {

            for (const block of layout.blocks) {

                if (block.type === "text") drawWords(ctx, block, localTime, W, u, theme, colors);
                else if (block.type === "rule") drawRule(ctx, block, localTime, W, colors);
                else if (block.type === "bullet") drawBullet(ctx, block, localTime, u);
                else if (block.type === "glyph") drawGlyph(ctx, block, localTime, W);
            }
        });

        // A soft darkening toward the corners keeps the text readable.
        const vignette = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.62);

        vignette.addColorStop(0, "rgba(0,0,0,0)");

        vignette.addColorStop(1, theme.dark ? "rgba(0,0,0,0.38)" : "rgba(80,60,30,0.16)");

        ctx.fillStyle = vignette;

        ctx.fillRect(0, 0, W, H);
    }

    function draw(ctx, time) {

        const t = clamp(time, 0, timeline.total);

        ctx.save();

        ctx.globalAlpha = 1;

        ctx.globalCompositeOperation = "source-over";

        ctx.shadowBlur = 0;

        ctx.fillStyle = theme.bg[0];

        ctx.fillRect(0, 0, W, H);

        const { a, b, progress } = sceneAt(timeline, t);

        if (a >= 0) {

            const eased = easeInOutCubic(progress);

            const kind = b >= 0 ? model.scenes[b].transition : "fade";

            ctx.save();

            if (b >= 0 && kind === "slide") ctx.translate(-W * 0.26 * eased, 0);

            if (b >= 0 && kind === "zoom") {

                ctx.translate(W / 2, H / 2);

                ctx.scale(1 + 0.16 * eased, 1 + 0.16 * eased);

                ctx.translate(-W / 2, -H / 2);
            }

            drawScene(ctx, a, t - timeline.items[a].start);

            if (b >= 0 && (kind === "slide" || kind === "zoom" || kind === "wipe")) {

                ctx.fillStyle = `rgba(0, 0, 0, ${(0.4 * eased).toFixed(3)})`;

                ctx.fillRect(0, 0, W, H);
            }

            ctx.restore();

            if (b >= 0) {

                ctx.save();

                if (kind === "slide") {

                    ctx.translate(W * (1 - eased), 0);

                } else if (kind === "zoom") {

                    ctx.globalAlpha = eased;

                    ctx.translate(W / 2, H / 2);

                    ctx.scale(0.88 + 0.12 * eased, 0.88 + 0.12 * eased);

                    ctx.translate(-W / 2, -H / 2);

                } else if (kind === "wipe") {

                    ctx.beginPath();

                    ctx.rect(0, 0, W * eased, H);

                    ctx.clip();

                } else {

                    ctx.globalAlpha = eased;
                }

                drawScene(ctx, b, t - timeline.items[b].start);

                ctx.restore();

                if (kind === "wipe" && eased < 1) {

                    const x = W * eased;

                    const edge = ctx.createLinearGradient(x - 26 * u, 0, x + 4 * u, 0);

                    edge.addColorStop(0, "rgba(255,255,255,0)");

                    edge.addColorStop(1, rgba(theme.accent, 0.85));

                    ctx.fillStyle = edge;

                    ctx.fillRect(x - 26 * u, 0, 30 * u, H);
                }
            }
        }

        // Fade in at the very start and out at the very end.
        const fadeIn = 1 - window01(t, 0, 0.5);

        const fadeOut = window01(t, timeline.total - 0.9, 0.9);

        const cover = Math.max(fadeIn, fadeOut);

        if (cover > 0) {

            ctx.fillStyle = theme.bg[0];

            ctx.globalAlpha = cover;

            ctx.fillRect(0, 0, W, H);

            ctx.globalAlpha = 1;
        }

        // A thin progress line at the bottom.
        if (timeline.total > 0) {

            ctx.fillStyle = rgba(theme.dark ? "#ffffff" : "#000000", 0.1);

            ctx.fillRect(0, H - 5 * u, W, 5 * u);

            const line = ctx.createLinearGradient(0, 0, W, 0);

            line.addColorStop(0, theme.accent);

            line.addColorStop(1, theme.accent2);

            ctx.fillStyle = line;

            ctx.fillRect(0, H - 5 * u, W * (t / timeline.total), 5 * u);
        }

        ctx.restore();
    }

    return {
        width: W,
        height: H,
        total: timeline.total,
        timeline,
        /** A good moment to show a scene as a small picture: when everything has appeared. */
        thumbTime: index => {

            const item = timeline.items[index];

            if (!item) return 0;

            const length = item.end - item.start;

            // Before the next scene starts to take over (and before the last scene fades out).
            const room = length - Math.max(item.overlapNext, index === timeline.items.length - 1 ? 0.95 : 0) - 0.1;

            return item.start + Math.max(0.2, Math.min(length * 0.85, 4.5, room));
        },
        draw,
        reset: () => layouts.clear()
    };
}

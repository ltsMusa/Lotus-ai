/**
 * ==========================================================
 * Lotus AI - Canlı sohbet: ham ses → küçük WAV dosyası
 * ==========================================================
 * The microphone gives 44.1/48 kHz float samples. Speech recognition
 * needs 16 kHz mono; this turns a recording into exactly that, as a
 * standard 16-bit WAV file any speech service accepts (about 32 KB per
 * second). Pure (typed arrays only): tests/live.test.mjs covers it.
 * ==========================================================
 */

export const TARGET_RATE = 16000;

/** Joins blocks of samples into one array. */
export function concatFloat32(blocks) {

    let total = 0;

    for (const block of blocks) total += block.length;

    const out = new Float32Array(total);

    let offset = 0;

    for (const block of blocks) {

        out.set(block, offset);

        offset += block.length;
    }

    return out;
}

/** Lowers the sample rate by averaging (a cheap low-pass, enough for speech). */
export function downsample(samples, fromRate, toRate = TARGET_RATE) {

    if (!samples.length || !fromRate || fromRate <= toRate) return samples;

    const ratio = fromRate / toRate;
    const length = Math.floor(samples.length / ratio);
    const out = new Float32Array(length);

    for (let index = 0; index < length; index += 1) {

        const from = Math.floor(index * ratio);
        const to = Math.min(samples.length, Math.floor((index + 1) * ratio));

        let sum = 0;

        for (let at = from; at < to; at += 1) sum += samples[at];

        out[index] = to > from ? sum / (to - from) : 0;
    }

    return out;
}

/** 16-bit PCM WAV (mono) as bytes. */
export function encodeWav(samples, sampleRate = TARGET_RATE) {

    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);

    const text = (offset, value) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };

    text(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, "WAVE");
    text(12, "fmt ");
    view.setUint32(16, 16, true);          // fmt chunk size
    view.setUint16(20, 1, true);           // PCM
    view.setUint16(22, 1, true);           // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);           // block align
    view.setUint16(34, 16, true);          // bits per sample
    text(36, "data");
    view.setUint32(40, samples.length * 2, true);

    for (let index = 0; index < samples.length; index += 1) {

        const clipped = Math.max(-1, Math.min(1, samples[index]));

        view.setInt16(44 + index * 2, clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff, true);
    }

    return bytes;
}

/** Peak level of a recording (0–1): near zero means nothing was really said. */
export function peak(samples) {

    let max = 0;

    for (let index = 0; index < samples.length; index += 1) {

        const value = Math.abs(samples[index]);

        if (value > max) max = value;
    }

    return max;
}

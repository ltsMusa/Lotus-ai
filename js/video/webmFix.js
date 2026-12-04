/**
 * ==========================================================
 * Lotus AI - Video Stüdyosu: WebM süre düzeltmesi (saf)
 * ==========================================================
 * Tarayıcının MediaRecorder'ı WebM'i "canlı yayın" gibi yazar: dosyanın başında SÜRE yoktur.
 * Oynatıcılar uzunluğu "?" gösterir, ilerleme çubuğu sürüklenmez. Burada "Info" bölümüne
 * Duration (0x4489) eklenir. Başka hiçbir bayta dokunulmaz; dosya tanınmazsa ya da zaten
 * süresi varsa AYNEN geri verilir (bozma riski yok).
 * Bu dosyada DOM yok: `node --test` ile denenir (tests/video.test.mjs).
 * ==========================================================
 */

const ID = { ebml: 0x1a45dfa3, segment: 0x18538067, info: 0x1549a966, cluster: 0x1f43b675, duration: 0x4489, timecodeScale: 0x2ad7b1 };

/** Reads an element header at `at`: { id, size (null = unknown), idLength, sizeLength, body } or null. */
function readHeader(bytes, at) {

    if (at >= bytes.length) return null;

    // id: 1–4 bytes, the marker bits are part of it
    const first = bytes[at];

    let idLength = 1;

    while (idLength <= 4 && !(first & (0x80 >> (idLength - 1)))) idLength++;

    if (idLength > 4 || at + idLength >= bytes.length) return null;

    let id = 0;

    for (let index = 0; index < idLength; index++) id = id * 256 + bytes[at + index];

    // size: 1–8 bytes, marker removed
    const sizeAt = at + idLength;

    const sizeFirst = bytes[sizeAt];

    let sizeLength = 1;

    while (sizeLength <= 8 && !(sizeFirst & (0x80 >> (sizeLength - 1)))) sizeLength++;

    if (sizeLength > 8 || sizeAt + sizeLength > bytes.length) return null;

    let size = sizeFirst & ((0x80 >> (sizeLength - 1)) - 1);

    let allOnes = size === (0x80 >> (sizeLength - 1)) - 1;

    for (let index = 1; index < sizeLength; index++) {

        const value = bytes[sizeAt + index];

        if (value !== 0xff) allOnes = false;

        size = size * 256 + value;
    }

    return { id, size: allOnes ? null : size, idLength, sizeLength, sizeAt, body: sizeAt + sizeLength };
}

/** `value` as an EBML size of exactly `length` bytes, or null when it does not fit. */
function encodeSize(value, length) {

    if (value >= Math.pow(2, 7 * length) - 1) return null;

    const out = new Uint8Array(length);

    let rest = value;

    for (let index = length - 1; index >= 0; index--) {

        out[index] = rest % 256;

        rest = Math.floor(rest / 256);
    }

    out[0] |= 0x80 >> (length - 1);

    return out;
}

function readUnsigned(bytes, at, length) {

    let value = 0;

    for (let index = 0; index < length; index++) value = value * 256 + bytes[at + index];

    return value;
}

/** Where things are in a WebM file: the Segment, the Info and what Info holds. Null when the file is not what is expected. */
function locate(bytes) {

    if (!bytes || bytes.length < 32) return null;

    const head = readHeader(bytes, 0);

    if (!head || head.id !== ID.ebml || head.size === null) return null;

    const segment = readHeader(bytes, head.body + head.size);

    if (!segment || segment.id !== ID.segment) return null;

    const segmentEnd = segment.size === null ? bytes.length : Math.min(bytes.length, segment.body + segment.size);

    let at = segment.body;

    while (at < segmentEnd) {

        const child = readHeader(bytes, at);

        if (!child || child.size === null) return null;

        if (child.id === ID.cluster) return null;

        if (child.id === ID.info) {

            const end = child.body + child.size;

            if (end > bytes.length) return null;

            let scale = 1_000_000;

            let hasDuration = false;

            for (let inner = child.body; inner < end;) {

                const item = readHeader(bytes, inner);

                if (!item || item.size === null || item.body + item.size > end) return null;

                if (item.id === ID.duration) hasDuration = true;

                if (item.id === ID.timecodeScale && item.size > 0 && item.size <= 6) scale = readUnsigned(bytes, item.body, item.size) || scale;

                inner = item.body + item.size;
            }

            return { segment, info: child, infoEnd: end, scale, hasDuration };
        }

        at = child.body + child.size;
    }

    return null;
}

/** The length the file says it has, in seconds (null when it says nothing). */
export function readWebmDuration(bytes) {

    try {

        const found = locate(bytes);

        if (!found || !found.hasDuration) return null;

        for (let inner = found.info.body; inner < found.infoEnd;) {

            const item = readHeader(bytes, inner);

            if (item.id === ID.duration) {

                if (item.size !== 4 && item.size !== 8) return null;

                const view = new DataView(bytes.buffer, bytes.byteOffset + item.body, item.size);

                const ticks = item.size === 8 ? view.getFloat64(0) : view.getFloat32(0);

                return Number.isFinite(ticks) ? (ticks * found.scale) / 1e9 : null;
            }

            inner = item.body + item.size;
        }

        return null;

    } catch {

        return null;
    }
}

/**
 * Adds the length to a recorded WebM.
 * @param {Uint8Array} bytes
 * @param {number} seconds
 * @returns {Uint8Array}  a new array — or `bytes` itself when nothing could / needed to be done
 */
export function patchWebmDuration(bytes, seconds) {

    try {

        return patch(bytes, seconds);

    } catch {

        // a damaged file is better left exactly as it is
        return bytes;
    }
}

function patch(bytes, seconds) {

    if (!(seconds > 0) || !Number.isFinite(seconds)) return bytes;

    const found = locate(bytes);

    if (!found || found.hasDuration) return bytes;

    const { segment, info, infoEnd, scale } = found;

    // Duration element: id 0x4489, size 8, a 64-bit float counted in "timecode scale" ticks.
    const element = new Uint8Array(11);

    element[0] = 0x44;

    element[1] = 0x89;

    element[2] = 0x88;

    new DataView(element.buffer).setFloat64(3, (seconds * 1e9) / scale);

    const newInfoSize = encodeSize(info.size + element.length, info.sizeLength);

    if (!newInfoSize) return bytes;

    let newSegmentSize = null;

    if (segment.size !== null) {

        newSegmentSize = encodeSize(segment.size + element.length, segment.sizeLength);

        if (!newSegmentSize) return bytes;
    }

    const out = new Uint8Array(bytes.length + element.length);

    out.set(bytes.subarray(0, infoEnd), 0);

    out.set(element, infoEnd);

    out.set(bytes.subarray(infoEnd), infoEnd + element.length);

    out.set(newInfoSize, info.sizeAt);

    if (newSegmentSize) out.set(newSegmentSize, segment.sizeAt);

    return out;
}

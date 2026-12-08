/**
 * ==========================================================
 * Lotus AI - DevCore: küçük metin araçları (saf)
 * ==========================================================
 * Sizes, dates, a line diff, an option parser and a Turkish-friendly lowercase — shared by the
 * commands, the hints and the AI cards. No DOM.
 * ==========================================================
 */

/** 1536 → "1.5K" */
export function humanSize(bytes) {

    const n = Number(bytes) || 0;

    if (n < 1024) return `${n}`;

    const units = ["K", "M", "G"];

    let value = n / 1024;

    let unit = 0;

    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }

    return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10}${units[unit]}`;
}

const pad = (n, width = 2) => String(n).padStart(width, "0");

/** strftime for the few letters people use: %Y %m %d %H %M %S %y %F %T %A %a %B %b %Z */
export function formatDate(date, pattern = "%a %d %b %Y %H:%M:%S") {

    const days = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];

    const daysLong = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];

    const months = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

    const monthsLong = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];

    const map = {
        Y: date.getFullYear(),
        y: pad(date.getFullYear() % 100),
        m: pad(date.getMonth() + 1),
        d: pad(date.getDate()),
        H: pad(date.getHours()),
        M: pad(date.getMinutes()),
        S: pad(date.getSeconds()),
        F: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
        T: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
        a: days[date.getDay()],
        A: daysLong[date.getDay()],
        b: months[date.getMonth()],
        B: monthsLong[date.getMonth()],
        s: Math.floor(date.getTime() / 1000),
        "%": "%"
    };

    return pattern.replace(/%([a-zA-Z%])/g, (match, key) => (key in map ? String(map[key]) : match));
}

/** ls -l style short time: "06 Ara 20:10" */
export const shortTime = time => formatDate(new Date(time), "%d %b %H:%M");

/** Lowercase that keeps Turkish dotted/dotless i right, and no accents (for matching words). */
export function plain(text) {

    return String(text ?? "")
        .replace(/İ/g, "i")
        .replace(/I/g, "ı")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/ı/g, "i")
        .replace(/ş/g, "s")
        .replace(/ğ/g, "g")
        .replace(/ü/g, "u")
        .replace(/ö/g, "o")
        .replace(/ç/g, "c");
}

/** Edit distance (Levenshtein), stops early beyond `limit`. */
export function distance(a, b, limit = 3) {

    if (Math.abs(a.length - b.length) > limit) return limit + 1;

    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

    for (let i = 1; i <= a.length; i += 1) {

        const row = [i];

        let best = i;

        for (let j = 1; j <= b.length; j += 1) {

            row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));

            best = Math.min(best, row[j]);
        }

        if (best > limit) return limit + 1;

        previous = row;
    }

    return previous[b.length];
}

// ----------------------------------------------------------
// Options:  -la  -n 5  -n5  -5  --recursive  --lines=5  --  files
// ----------------------------------------------------------

/**
 * @param {string[]} args
 * @param {{ bool?: string, value?: string, numeric?: string, long?: Record<string, string> }} spec
 *   bool: letters that are switches · value: letters that take a value · numeric: the letter `-5` means (head/tail)
 *   long: "recursive" → "r" (the value is taken with "=" or the next word when the letter takes one)
 * @returns {{ flags: Set<string>, values: Record<string,string>, rest: string[], error: string|null }}
 */
export function parseOptions(args, { bool = "", value = "", numeric = "", long = {} } = {}) {

    const flags = new Set();

    const values = {};

    const rest = [];

    let error = null;

    for (let i = 0; i < args.length; i += 1) {

        const arg = args[i];

        if (arg === "--") { rest.push(...args.slice(i + 1)); break; }

        if (arg.startsWith("--") && arg.length > 2) {

            const [rawName, inline] = arg.slice(2).split(/=(.*)/s);

            const letter = long[rawName];

            if (!letter) { error = `geçersiz seçenek: --${rawName}`; continue; }

            if (value.includes(letter)) {

                if (inline === undefined && i + 1 >= args.length) { error = `--${rawName} bir değer ister`; continue; }

                values[letter] = inline ?? args[(i += 1)];

            } else flags.add(letter);

            continue;
        }

        if (arg.startsWith("-") && arg.length > 1) {

            if (numeric && /^-\d+$/.test(arg)) { values[numeric] = arg.slice(1); continue; }

            for (let k = 1; k < arg.length; k += 1) {

                const letter = arg[k];

                if (value.includes(letter)) {

                    const tail = arg.slice(k + 1);

                    if (!tail && i + 1 >= args.length) { error = `-${letter} seçeneği bir değer ister`; break; }

                    values[letter] = tail || args[(i += 1)];

                    break;
                }

                if (bool.includes(letter)) flags.add(letter);
                else error = `geçersiz seçenek -- '${letter}'`;
            }

            continue;
        }

        rest.push(arg);
    }

    return { flags, values, rest, error };
}

// ----------------------------------------------------------
// Line diff (for `diff` and the AI "farkı göster")
// ----------------------------------------------------------

/** Longest-common-subsequence line diff → [{ op: " " | "-" | "+", text }] */
export function diffLines(before, after) {

    const a = String(before ?? "").split("\n");

    const b = String(after ?? "").split("\n");

    // trim the common ends: the table below is then only as large as the part that changed
    let start = 0;

    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;

    let endA = a.length;

    let endB = b.length;

    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }

    const middleA = a.slice(start, endA);

    const middleB = b.slice(start, endB);

    const ops = a.slice(0, start).map(text => ({ op: " ", text }));

    if (middleA.length * middleB.length > 4_000_000) {

        // too large for a table: show the middle as replaced
        middleA.forEach(text => ops.push({ op: "-", text }));
        middleB.forEach(text => ops.push({ op: "+", text }));

    } else {

        const table = Array.from({ length: middleA.length + 1 }, () => new Uint32Array(middleB.length + 1));

        for (let i = middleA.length - 1; i >= 0; i -= 1) {

            for (let j = middleB.length - 1; j >= 0; j -= 1) {

                table[i][j] = middleA[i] === middleB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
            }
        }

        let i = 0;

        let j = 0;

        while (i < middleA.length && j < middleB.length) {

            if (middleA[i] === middleB[j]) { ops.push({ op: " ", text: middleA[i] }); i += 1; j += 1; }
            else if (table[i + 1][j] >= table[i][j + 1]) { ops.push({ op: "-", text: middleA[i] }); i += 1; }
            else { ops.push({ op: "+", text: middleB[j] }); j += 1; }
        }

        while (i < middleA.length) { ops.push({ op: "-", text: middleA[i] }); i += 1; }

        while (j < middleB.length) { ops.push({ op: "+", text: middleB[j] }); j += 1; }
    }

    a.slice(endA).forEach(text => ops.push({ op: " ", text }));

    return ops;
}

/** The changed lines with a little context around them, as lines of text: "@@ -3 +3 @@", "-old", "+new". */
export function unifiedDiff(before, after, context = 2) {

    const ops = diffLines(before, after);

    const lines = [];

    const keep = new Array(ops.length).fill(false);

    ops.forEach((item, index) => {

        if (item.op === " ") return;

        for (let k = Math.max(0, index - context); k <= Math.min(ops.length - 1, index + context); k += 1) keep[k] = true;
    });

    let oldLine = 1;

    let newLine = 1;

    let open = false;

    ops.forEach((item, index) => {

        if (keep[index]) {

            if (!open) { lines.push({ op: "@", text: `@@ -${oldLine} +${newLine} @@` }); open = true; }

            lines.push(item);

        } else open = false;

        if (item.op !== "+") oldLine += 1;

        if (item.op !== "-") newLine += 1;
    });

    return lines;
}

/** Plain counts of added/removed lines. */
export function changeStats(before, after) {

    let added = 0;
    let removed = 0;

    for (const item of diffLines(before, after)) { if (item.op === "+") added += 1; if (item.op === "-") removed += 1; }

    return { added, removed };
}

/** Text as ONE shell word, whatever it holds (quotes, $, *, ;): 'it'\''s' */
export const quoteWord = text => `'${String(text).replace(/'/g, "'\\''")}'`;

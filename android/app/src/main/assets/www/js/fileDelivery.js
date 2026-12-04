/**
 * ==========================================================
 * Lotus AI - Dosya teslimi: kurallar (saf)
 * ==========================================================
 * "HTML dosyası yap" deyince Lotus yalnızca kod göstermesin, indirilebilir
 * bir dosya versin. No DOM, no network, no storage — tested with plain
 * `node --test` (tests/files.test.mjs):
 *
 *  • which code blocks are files: ```html file="index.html" (and the other
 *    spellings models use), or a first-line comment `<!-- file: x.html -->`
 *  • a safe, readable file name (no paths, no odd characters, never empty)
 *  • name / type / size of a block that came without a name
 *  • a ZIP writer (stored, no compression) for "download all"
 *  • does a message ask for a file? (decides whether Lotus is told how to deliver one)
 *
 * js/markdown.js draws the cards, js/fileCards.js saves / previews them.
 * The model only writes text, so a file is always a text block. HTML, CSS, JS,
 * Python, JSON, CSV, SVG, Markdown… are saved as they are. PDF / Word / Excel /
 * PowerPoint are real binary files: their block holds Markdown (or a table) and
 * js/docs/documents.js turns it into the file when the user taps "İndir".
 * ==========================================================
 */

export const FILE_LIMITS = {
    name: 80,
    files: 30,
    fileBytes: 3_000_000,
    zipBytes: 24_000_000,
    previewChars: 600_000
};

/** [key, aliases, label, ext]. The key is also the default extension. */
const TYPES = [
    ["html", ["html", "htm", "xhtml"], "HTML", "html"],
    ["css", ["css", "scss", "less"], "CSS", "css"],
    ["js", ["js", "javascript", "mjs", "cjs", "node", "nodejs"], "JavaScript", "js"],
    ["ts", ["ts", "typescript"], "TypeScript", "ts"],
    ["jsx", ["jsx"], "JSX", "jsx"],
    ["tsx", ["tsx"], "TSX", "tsx"],
    ["json", ["json", "jsonc", "json5"], "JSON", "json"],
    ["py", ["py", "python", "python3", "py3"], "Python", "py"],
    ["java", ["java"], "Java", "java"],
    ["kt", ["kt", "kotlin", "kts"], "Kotlin", "kt"],
    ["c", ["c"], "C", "c"],
    ["cpp", ["cpp", "c++", "cc", "cxx"], "C++", "cpp"],
    ["h", ["h", "hpp"], "Header", "h"],
    ["cs", ["cs", "csharp", "c#"], "C#", "cs"],
    ["go", ["go", "golang"], "Go", "go"],
    ["rs", ["rs", "rust"], "Rust", "rs"],
    ["php", ["php"], "PHP", "php"],
    ["rb", ["rb", "ruby"], "Ruby", "rb"],
    ["swift", ["swift"], "Swift", "swift"],
    ["dart", ["dart"], "Dart", "dart"],
    ["lua", ["lua"], "Lua", "lua"],
    ["r", ["r"], "R", "r"],
    ["sh", ["sh", "bash", "shell", "zsh", "console"], "Shell", "sh"],
    ["bat", ["bat", "cmd", "batch"], "Batch", "bat"],
    ["ps1", ["ps1", "powershell"], "PowerShell", "ps1"],
    ["sql", ["sql", "mysql", "postgresql", "sqlite"], "SQL", "sql"],
    ["xml", ["xml", "xsl", "plist"], "XML", "xml"],
    ["svg", ["svg"], "SVG", "svg"],
    ["md", ["md", "markdown"], "Markdown", "md"],
    ["txt", ["txt", "text", "plaintext", "plain"], "Metin", "txt"],
    ["csv", ["csv", "tsv"], "CSV", "csv"],
    ["yml", ["yml", "yaml"], "YAML", "yml"],
    ["toml", ["toml"], "TOML", "toml"],
    ["ini", ["ini", "cfg", "conf", "properties"], "Ayar", "ini"],
    ["gradle", ["gradle"], "Gradle", "gradle"],
    ["vue", ["vue"], "Vue", "vue"],
    ["svelte", ["svelte"], "Svelte", "svelte"],
    // Documents: the block holds Markdown / a table; the file is built when it is saved (js/docs/documents.js).
    ["pdf", ["pdf"], "PDF belgesi", "pdf"],
    ["docx", ["docx", "doc", "word"], "Word belgesi", "docx"],
    ["xlsx", ["xlsx", "xls", "excel"], "Excel tablosu", "xlsx"],
    ["pptx", ["pptx", "ppt", "powerpoint"], "PowerPoint sunumu", "pptx"],
    // Video: the block holds a scene script ("```sahne file=tanitim.mp4"); js/video/videoStudio.js records the real video.
    ["sahne", ["sahne", "sahneler", "video", "videosahne", "lotus-video"], "Video senaryosu", "mp4"],
    ["webm", ["mp4", "webm"], "Video senaryosu", "mp4"]
];

const BY_ALIAS = new Map();

for (const [key, aliases, label, ext] of TYPES) for (const alias of aliases) BY_ALIAS.set(alias, { key, label, ext });

/** @returns {{ key: string, label: string, ext: string } | null} */
export function languageInfo(lang) {

    return BY_ALIAS.get(String(lang ?? "").trim().toLowerCase()) ?? null;
}

/**
 * The file types the phone's Downloads folder knows by their exact type. Anything else is saved
 * as "application/octet-stream": Android would otherwise tack ".txt" onto "main.py".
 */
const EXACT_MIME = {
    html: "text/html",
    htm: "text/html",
    css: "text/css",
    json: "application/json",
    csv: "text/csv",
    svg: "image/svg+xml",
    md: "text/markdown",
    txt: "text/plain",
    zip: "application/zip",
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    mp4: "video/mp4",
    webm: "video/webm"
};

/** The four file types that are built from a text block rather than saved as written. */
export const DOCUMENT_EXTENSIONS = ["pdf", "docx", "xlsx", "pptx"];

/** "pdf" | "docx" | "xlsx" | "pptx" when the name is one of them, else "". */
export function documentKind(name) {

    const ext = extensionOf(name);

    return DOCUMENT_EXTENSIONS.includes(ext) ? ext : "";
}

/** The two file types a video script is named after (the real file is MP4 or WebM, whichever this device can record). */
export const VIDEO_EXTENSIONS = ["mp4", "webm"];

/** true when the name is a video ("tanitim.mp4"): the block holds a scene script, not the video itself. */
export const isVideoName = name => VIDEO_EXTENSIONS.includes(extensionOf(name));

export function extensionOf(name) {

    const match = String(name ?? "").match(/\.([A-Za-z0-9]{1,8})$/);

    return match ? match[1].toLowerCase() : "";
}

export function mimeForName(name) {

    return EXACT_MIME[extensionOf(name)] ?? "application/octet-stream";
}

// ----------------------------------------------------------
// File names
// ----------------------------------------------------------

/** Turkish letters to plain ones, for a name made from a page title. */
const plain = text => String(text ?? "")
    .replace(/ı/g, "i").replace(/İ/g, "I").replace(/ğ/g, "g").replace(/Ğ/g, "G")
    .replace(/ü/g, "u").replace(/Ü/g, "U").replace(/ş/g, "s").replace(/Ş/g, "S")
    .replace(/ö/g, "o").replace(/Ö/g, "O").replace(/ç/g, "c").replace(/Ç/g, "C");

/**
 * A name that is safe on every phone and computer: last path piece only, letters / digits / . _ - ( ) and spaces,
 * no leading dot, at most 80 characters (the extension is kept). Returns "" when nothing usable is left.
 */
export function sanitizeFileName(name) {

    let text = String(name ?? "").normalize("NFC");

    // eslint-disable-next-line no-control-regex
    text = text.replace(/[\u0000-\u001F\u007F]/g, "");

    text = text.split(/[\\/]/).pop() ?? "";

    text = text.replace(/[^\p{L}\p{N}._() -]/gu, "_").replace(/_{2,}/g, "_").replace(/\s{2,}/g, " ").trim();

    text = text.replace(/^[.\s_-]+/, "").replace(/[.\s]+$/, "");

    if (!/[\p{L}\p{N}]/u.test(text)) return "";

    if (text.length > FILE_LIMITS.name) {

        const ext = extensionOf(text);

        const keep = ext ? FILE_LIMITS.name - ext.length - 1 : FILE_LIMITS.name;

        text = ext ? `${text.slice(0, text.length - ext.length - 1).slice(0, keep)}.${ext}` : text.slice(0, keep);
    }

    return text;
}

/** "Sayfa Başlığı!" → "sayfa-basligi" */
export function slug(text, max = 40) {

    return plain(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
}

/** Adds the extension of the language when the name has none ("oyun" + html → "oyun.html"). */
export function withExtension(name, lang) {

    const clean = sanitizeFileName(name);

    if (!clean || extensionOf(clean)) return clean;

    const info = languageInfo(lang);

    return info ? `${clean}.${info.ext}` : clean;
}

/** A name for a block that came without one. */
export function guessFileName(lang, code = "") {

    const info = languageInfo(lang);

    if (info && DOCUMENT_EXTENSIONS.includes(info.key)) return `${{ pdf: "belge", docx: "belge", xlsx: "tablo", pptx: "sunum" }[info.key]}.${info.key}`;

    if (info?.key === "sahne" || info?.key === "webm") return "video.mp4";

    const text = String(code ?? "");

    if (info?.key === "html") {

        const title = text.match(/<title[^>]*>([^<]{1,80})<\/title>/i)?.[1];

        const fromTitle = title ? slug(title) : "";

        return `${fromTitle || "index"}.html`;
    }

    if (info?.key === "java") {

        const klass = text.match(/\bpublic\s+(?:final\s+|abstract\s+)?(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/)?.[1];

        if (klass) return `${klass}.java`;
    }

    if (info?.key === "py") return "main.py";
    if (info?.key === "md") return "notlar.md";
    if (info?.key === "json") return "veri.json";
    if (info?.key === "csv") return "tablo.csv";
    if (info?.key === "svg") return "resim.svg";
    if (info?.key === "sql") return "sorgu.sql";

    return `lotus-dosya.${info?.ext || "txt"}`;
}

// ----------------------------------------------------------
// Reading a code block
// ----------------------------------------------------------

const ATTRIBUTE = /(?:^|[\s,;{])(?:file(?:name)?|dosya(?:[_ -]?ad[ıi])?|title|name|path)\s*[=:]\s*(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([^\s"',;}]+))/i;

/**
 * What the line after the opening fence says: the language and, when the model named one, the file.
 * Understands  html file="index.html" · html filename=index.html · html title='a.html' ·
 * html:index.html · index.html · html index.html
 * @returns {{ lang: string, name: string }}
 */
export function parseFenceInfo(info) {

    const text = String(info ?? "").trim();

    if (!text) return { lang: "", name: "" };

    const tokens = text.split(/\s+/);

    const first = tokens[0];

    let name = "";
    let lang = "";

    const attribute = text.match(ATTRIBUTE);

    const pair = first.match(/^([\w+#-]+):([^\s"']+\.[A-Za-z0-9]{1,8})$/);

    const looksLikeFile = value => /^[^\s/\\]+\.[A-Za-z0-9]{1,8}$/.test(value) && Boolean(languageInfo(extensionOf(value)));

    if (attribute) {

        name = attribute[1] || attribute[2] || attribute[3] || attribute[4] || "";

        lang = first.match(/^[\w+#-]+/)?.[0] ?? "";

        // "file=index.html" alone: the language is the extension.
        if (/^(?:file|filename|dosya|title|name|path)\b/i.test(lang) && attribute.index === 0) lang = "";

    } else if (pair) {

        lang = pair[1];
        name = pair[2];

    } else if (looksLikeFile(first)) {

        name = first;

    } else if (tokens[1] && looksLikeFile(tokens[1].replace(/^[{("'`]+|[})"'`]+$/g, ""))) {

        lang = first.match(/^[\w+#-]+/)?.[0] ?? "";
        name = tokens[1].replace(/^[{("'`]+|[})"'`]+$/g, "");

    } else {

        lang = first.match(/^[\w+#-]+/)?.[0] ?? "";
    }

    name = sanitizeFileName(name);

    if (!lang && name) lang = extensionOf(name);

    return { lang, name };
}

const NAME_COMMENT = /^\s*(?:<!--|\/\/|\/\*|#|--|;|%)\s*(?:file(?:name)?|dosya(?:[_ -]?ad[ıi])?|path)\s*[:=]\s*([^\s*>]+\.[A-Za-z0-9]{1,8})\s*(?:-->|\*\/)?\s*$/i;

/**
 * Some models put the name in the first line instead:  <!-- file: index.html -->  /  # file: main.py
 * @returns {{ name: string, code: string }} the name (or "") and the code without that line
 */
export function fileNameFromCode(code) {

    const text = String(code ?? "");

    const lineEnd = text.indexOf("\n");

    const first = lineEnd === -1 ? text : text.slice(0, lineEnd);

    const match = first.match(NAME_COMMENT);

    const name = match ? sanitizeFileName(match[1]) : "";

    if (!name) return { name: "", code: text };

    return { name, code: lineEnd === -1 ? "" : text.slice(lineEnd + 1) };
}

export function utf8Bytes(text) {

    return new TextEncoder().encode(String(text ?? ""));
}

export function byteLength(text) {

    return utf8Bytes(text).length;
}

/** 812 B · 4,2 KB · 1,3 MB (Turkish decimal comma) */
export function formatSize(bytes) {

    const value = Math.max(0, Number(bytes) || 0);

    const fixed = number => number.toFixed(1).replace(".", ",").replace(/,0$/, "");

    if (value < 1024) return `${value} B`;

    if (value < 1024 * 1024) return `${fixed(value / 1024)} KB`;

    return `${fixed(value / (1024 * 1024))} MB`;
}

/** A short fingerprint of a text (FNV-1a, base 36): tells two file cards apart without keeping the text. */
export function hashText(text) {

    const value = String(text ?? "");

    let hash = 0x811c9dc5;

    for (let index = 0; index < value.length; index++) {

        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    return `${hash.toString(36)}${value.length.toString(36)}`;
}

export const countLines = text => (String(text ?? "") ? String(text).replace(/\n$/, "").split("\n").length : 0);

export const isPreviewable = name => ["html", "htm", "svg"].includes(extensionOf(name));

/** A block without a name still gets a download button when it is a real piece of work, not a one-liner. */
export function isWorthDownloading(code, lang = "") {

    const text = String(code ?? "");

    if (/<!doctype html|<html[\s>]/i.test(text)) return true;

    return countLines(text) >= 8 || text.length >= 400;
}

/**
 * Everything the card needs to know about one code block.
 * @param {string} info  what follows the opening fence
 * @param {string} body  the code
 */
export function describeFile(info, body) {

    const parsed = parseFenceInfo(info);

    const fromCode = fileNameFromCode(body);

    const explicit = parsed.name || fromCode.name;

    const code = parsed.name ? String(body ?? "") : fromCode.code;

    const lang = parsed.lang || extensionOf(explicit);

    const named = explicit ? withExtension(explicit, lang) : "";

    let name = named || guessFileName(lang, code);

    // "```sahne" is always a video script, whatever it is named ("tanitim.txt" becomes "tanitim.mp4").
    const video = isVideoName(name) || languageInfo(lang)?.key === "sahne";

    if (video && !isVideoName(name)) name = `${name.replace(/\.[A-Za-z0-9]{1,8}$/, "")}.mp4`;

    // "```markdown file=rapor.pdf": the name's extension says what the file is, not the code's language.
    const kind = documentKind(name);

    const type = video ? languageInfo("sahne") : kind ? languageInfo(kind) : (languageInfo(lang) ?? languageInfo(extensionOf(name)));

    return {
        name,
        explicit: Boolean(explicit) || video,
        lang,
        label: type?.label || (lang ? lang : "Metin"),
        mime: mimeForName(name),
        code,
        bytes: byteLength(code),
        lines: countLines(code),
        previewable: !video && (isPreviewable(name) || Boolean(kind)),
        document: kind,
        video
    };
}

/** Two files with one name must not overwrite each other in the ZIP: "a.html", "a (2).html". */
export function uniqueNames(names) {

    const seen = new Map();

    return names.map(name => {

        const key = name.toLowerCase();

        const count = (seen.get(key) ?? 0) + 1;

        seen.set(key, count);

        if (count === 1) return name;

        const ext = extensionOf(name);

        const base = ext ? name.slice(0, -(ext.length + 1)) : name;

        return `${base} (${count})${ext ? `.${ext}` : ""}`;
    });
}

// ----------------------------------------------------------
// Does the message ask for a file?
// ----------------------------------------------------------

const FILE_EXTENSIONS = "html|htm|css|js|json|csv|txt|md|py|java|kt|xml|sql|svg|zip|yml|yaml|sh|bat|php|cs|cpp|go|rs|ts|pdf|docx|doc|xlsx|xls|pptx|ppt";

const MAKE = "(?:yap\\w*|olu[sş]tur\\w*|haz[ıi]rla\\w*|ver\\w*|[cç][ıi]kar\\w*|yaz\\w*|[uü]ret\\w*|kaydet\\w*|g[oö]nder\\w*|olsun|olarak|indir\\w*|d[oö]n[uü][sş]t[uü]r\\w*|[cç]evir\\w*)";

const ASKS = [
    // "dosya", "indirilebilir", "zip" with something to make or give
    /\b(?:dosya\w*|indirilebilir\w*|zip\w*)\b[^.?!\n]{0,40}\b(?:yap|yapar|yapsana|yapabilir|olu[sş]tur\w*|haz[ıi]rla\w*|ver\w*|[cç][ıi]kar\w*|yaz\w*|[uü]ret\w*|kaydet\w*|g[oö]nder\w*|olsun)\b/i,
    /\b(?:yap|olu[sş]tur\w*|haz[ıi]rla\w*|ver|[cç][ıi]kar\w*|yaz|[uü]ret\w*|kaydet|g[oö]nder)\b[^.?!\n]{0,40}\b(?:dosya\w*|indirilebilir\w*|zip\w*)\b/i,
    // "html yap", "python dosyası", ".py yaz"
    new RegExp(`\\b(?:${FILE_EXTENSIONS})\\b\\s*(?:dosya\\w*|sayfa\\w*|belge\\w*)?\\s*(?:yap\\w*|olu[sş]tur\\w*|haz[ıi]rla\\w*|ver\\w*|yaz\\w*|[uü]ret\\w*|olarak)`, "i"),
    new RegExp(`\\.(?:${FILE_EXTENSIONS})\\b`, "i"),
    // documents: "pdf yap", "excel tablosu hazırla", "word belgesi", "sunum hazırla", "pdf olarak ver"
    new RegExp(`\\b(?:pdf|word|excel|powerpoint|power point|docx|xlsx|pptx)\\b[^.?!\\n]{0,40}\\b${MAKE}\\b`, "i"),
    new RegExp(`\\b(?:sunum|slayt|slide|rapor|dilek[cç]e|[öo]zge[cç]mi[sş]|cv|fatura|teklif|s[öo]zle[sş]me|b[uü]t[cç]e\\s+tablosu|tablo)\\w*\\b[^.?!\\n]{0,30}\\b(?:pdf|word|excel|powerpoint|docx|xlsx|pptx)\\b`, "i"),
    new RegExp(`\\b(?:bir\\s+)?(?:sunum|slayt\\w*|powerpoint|excel\\s+tablo\\w*|word\\s+belge\\w*|pdf\\s+belge\\w*)\\s*(?:yap(?:ar|sana|abilir)?|olu[sş]tur\\w*|haz[ıi]rla\\w*|ver\\w*|[uü]ret\\w*|olsun)\\b`, "i"),
    // English
    /\b(?:download\w*|downloadable|make|create|generate|give me|write)\b[^.?!\n]{0,30}\b(?:file|\.?html|zip|pdf|docx?|xlsx?|pptx?|word|excel|powerpoint|spreadsheet|slides?|presentation)\b/i,
    /\b(?:html|css|json|csv|svg)\s+file\b/i
];

/** True when the message looks like a request for a file (decides whether Lotus is told how to deliver one). */
export function isFileRequest(text) {

    const value = String(text ?? "").slice(0, 2000);

    if (!value.trim()) return false;

    return ASKS.some(pattern => pattern.test(value));
}

// ----------------------------------------------------------
// ZIP (stored, no compression — text files are small)
// ----------------------------------------------------------

let CRC_TABLE = null;

export function crc32(bytes) {

    if (!CRC_TABLE) {

        CRC_TABLE = new Uint32Array(256);

        for (let n = 0; n < 256; n++) {

            let c = n;

            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;

            CRC_TABLE[n] = c >>> 0;
        }
    }

    let crc = 0xffffffff;

    for (let index = 0; index < bytes.length; index++) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);

    return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {

    const year = Math.max(1980, date.getFullYear());

    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
}

/**
 * A .zip made of text files.
 * @param {{ name: string, text?: string, data?: Uint8Array }[]} files
 * @param {Date} [now]
 * @param {{ paths?: boolean }} [options]  paths: keep the names as they are (folders included), for Office files
 * @returns {Uint8Array}
 */
export function buildZip(files, now = new Date(), { paths = false } = {}) {

    const stamp = dosDateTime(now);

    // `paths`: the names are parts of a document (word/document.xml) and are kept exactly as given.
    const names = paths ? files.map(file => String(file.name)) : uniqueNames(files.map(file => sanitizeFileName(file.name) || "dosya.txt"));

    const encoder = new TextEncoder();

    const locals = [];
    const centrals = [];

    let offset = 0;

    files.forEach((file, index) => {

        const name = encoder.encode(names[index]);

        const data = file.data ?? utf8Bytes(file.text ?? "");

        const crc = crc32(data);

        const local = new DataView(new ArrayBuffer(30));

        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, 0x0800, true); // names are UTF-8
        local.setUint16(8, 0, true); // stored
        local.setUint16(10, stamp.time, true);
        local.setUint16(12, stamp.date, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, data.length, true);
        local.setUint32(22, data.length, true);
        local.setUint16(26, name.length, true);
        local.setUint16(28, 0, true);

        const central = new DataView(new ArrayBuffer(46));

        central.setUint32(0, 0x02014b50, true);
        central.setUint16(4, 20, true);
        central.setUint16(6, 20, true);
        central.setUint16(8, 0x0800, true);
        central.setUint16(10, 0, true);
        central.setUint16(12, stamp.time, true);
        central.setUint16(14, stamp.date, true);
        central.setUint32(16, crc, true);
        central.setUint32(20, data.length, true);
        central.setUint32(24, data.length, true);
        central.setUint16(28, name.length, true);
        central.setUint16(30, 0, true);
        central.setUint16(32, 0, true);
        central.setUint16(34, 0, true);
        central.setUint16(36, 0, true);
        central.setUint32(38, 0, true);
        central.setUint32(42, offset, true);

        locals.push(new Uint8Array(local.buffer), name, data);
        centrals.push(new Uint8Array(central.buffer), name);

        offset += 30 + name.length + data.length;
    });

    const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);

    const end = new DataView(new ArrayBuffer(22));

    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);

    const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];

    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));

    let position = 0;

    for (const part of parts) { out.set(part, position); position += part.length; }

    return out;
}

/** base64 of bytes, in pieces (a single String.fromCharCode(...big) overflows the stack). */
export function bytesToBase64(bytes) {

    let binary = "";

    const step = 0x8000;

    for (let index = 0; index < bytes.length; index += step) {

        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + step));
    }

    return btoa(binary);
}

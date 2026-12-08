/**
 * ==========================================================
 * Lotus AI - DevCore: sanal dosya sistemi
 * ==========================================================
 * The terminal is not the phone's real shell: it works on a small virtual disk that lives in
 * the app (saved on this device, see js/devcore/store.js). Everything here is pure — no DOM,
 * no storage — so it is covered by tests/devcore.test.mjs.
 *
 * A node is  { t: "d", c: { name: node }, m: mtime }       directory
 *            { t: "f", d: "text", m: mtime, b?: 1 }         file (b: data is base64, a binary file)
 *
 * Paths are always absolute and normalised ("/home/lotus/a.txt"); `normalizePath()` turns what a
 * person types (relative, "..", "~") into one. Mistakes throw a VFSError with a code
 * (ENOENT, EEXIST…) and a Turkish message that the commands print as "ls: x: …".
 * ==========================================================
 */

export const HOME = "/home/lotus";

export const LIMITS = {
    totalChars: 12_000_000,
    fileChars: 2_000_000,
    nodes: 3000,
    depth: 24,
    nameChars: 120
};

const MESSAGES = {
    ENOENT: "Böyle bir dosya ya da dizin yok",
    EEXIST: "Zaten var",
    ENOTDIR: "Bir dizin değil",
    EISDIR: "Bir dizin",
    ENOTEMPTY: "Dizin boş değil",
    EINVAL: "Geçersiz işlem",
    ENOSPC: "Depolama sınırı doldu",
    ENAME: "Geçersiz ad"
};

export class VFSError extends Error {

    constructor(code, path = "") {

        super(path ? `${path}: ${MESSAGES[code] ?? code}` : MESSAGES[code] ?? code);

        this.name = "VFSError";
        this.code = code;
        this.path = path;
    }
}

// ----------------------------------------------------------
// Paths
// ----------------------------------------------------------

/** What a person typed (relative, "..", "~") → an absolute normalised path. */
export function normalizePath(path, cwd = "/") {

    let text = String(path ?? "");

    if (text === "~" || text.startsWith("~/")) text = HOME + text.slice(1);

    if (!text.startsWith("/")) text = `${cwd}/${text}`;

    const out = [];

    for (const part of text.split("/")) {

        if (!part || part === ".") continue;

        if (part === "..") out.pop();
        else out.push(part);
    }

    return `/${out.join("/")}`;
}

export const baseName = path => normalizePath(path).split("/").filter(Boolean).pop() ?? "/";

export function dirName(path) {

    const parts = normalizePath(path).split("/").filter(Boolean);

    parts.pop();

    return `/${parts.join("/")}`;
}

export const joinPath = (dir, name) => normalizePath(`${dir}/${name}`);

/** The path as it is nicest to read: "~/ornek" inside home, else absolute. */
export function prettyPath(path) {

    const full = normalizePath(path);

    if (full === HOME) return "~";

    return full.startsWith(`${HOME}/`) ? `~${full.slice(HOME.length)}` : full;
}

export const extOf = name => {

    const base = baseName(name);

    const dot = base.lastIndexOf(".");

    return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
};

const validName = name => Boolean(name) && name !== "." && name !== ".." && name.length <= LIMITS.nameChars && !/[/\0]/.test(name);

// ----------------------------------------------------------
// Globbing: * ? [a-z] [!x] — per path segment
// ----------------------------------------------------------

export const hasGlob = text => /[*?[]/.test(text);

/** One path segment's pattern → a regular expression (anchored). */
export function segmentRegExp(pattern) {

    let source = "";

    for (let i = 0; i < pattern.length; i += 1) {

        const char = pattern[i];

        if (char === "*") source += "[^/]*";
        else if (char === "?") source += "[^/]";
        else if (char === "[") {

            const end = pattern.indexOf("]", i + 2);

            if (end === -1) { source += "\\["; continue; }

            let set = pattern.slice(i + 1, end);

            if (set[0] === "!") set = `^${set.slice(1)}`;

            source += `[${set.replace(/\\/g, "\\\\")}]`;

            i = end;

        } else source += char.replace(/[.+^${}()|\\]/g, "\\$&");
    }

    return new RegExp(`^${source}$`);
}

// ----------------------------------------------------------
// The disk
// ----------------------------------------------------------

const newDir = time => ({ t: "d", c: Object.create(null), m: time });

const isDir = node => node?.t === "d";

function clone(node) {

    if (node.t === "f") return { ...node };

    const copy = { t: "d", c: Object.create(null), m: node.m };

    for (const name of Object.keys(node.c)) copy.c[name] = clone(node.c[name]);

    return copy;
}

/** A node from stored data, keeping only what it should have (a corrupt save cannot break the disk). */
function revive(raw, depth = 0) {

    if (!raw || typeof raw !== "object" || depth > LIMITS.depth + 2) return null;

    const time = Number.isFinite(raw.m) ? raw.m : Date.now();

    if (raw.t === "f") {

        const node = { t: "f", d: typeof raw.d === "string" ? raw.d : "", m: time };

        if (raw.b) node.b = 1;

        return node;
    }

    if (raw.t !== "d") return null;

    const dir = { t: "d", c: Object.create(null), m: time };

    for (const name of Object.keys(raw.c ?? {})) {

        if (!validName(name)) continue;

        const child = revive(raw.c[name], depth + 1);

        if (child) dir.c[name] = child;
    }

    return dir;
}

export class VFS {

    constructor({ now = () => Date.now(), root = null } = {}) {

        this.now = now;
        this.root = root ?? newDir(now());
        this.version = 0;
    }

    // ---- reading ----

    /** The node at a path (absolute, normalised) or null. */
    node(path) {

        let node = this.root;

        for (const part of normalizePath(path).split("/").filter(Boolean)) {

            if (!isDir(node)) return null;

            node = node.c[part];

            if (!node) return null;
        }

        return node;
    }

    exists(path) { return Boolean(this.node(path)); }

    isDir(path) { return isDir(this.node(path)); }

    isFile(path) { return this.node(path)?.t === "f"; }

    stat(path) {

        const node = this.node(path);

        if (!node) return null;

        const full = normalizePath(path);

        return {
            path: full,
            name: baseName(full),
            type: node.t === "d" ? "dir" : "file",
            size: node.t === "f" ? node.d.length : Object.keys(node.c).length,
            mtime: node.m,
            binary: Boolean(node.b)
        };
    }

    /** The entries of a directory, by name. */
    list(path) {

        const full = normalizePath(path);

        const node = this.node(full);

        if (!node) throw new VFSError("ENOENT", full);

        if (!isDir(node)) throw new VFSError("ENOTDIR", full);

        return Object.keys(node.c)
            .sort((a, b) => a.localeCompare(b, "tr"))
            .map(name => this.stat(joinPath(full, name)));
    }

    /** Text of a file (binary files come back as their base64 text and `binary: true`). */
    read(path) {

        const full = normalizePath(path);

        const node = this.node(full);

        if (!node) throw new VFSError("ENOENT", full);

        if (isDir(node)) throw new VFSError("EISDIR", full);

        return { data: node.d, binary: Boolean(node.b) };
    }

    readText(path) { return this.read(path).data; }

    /** Every file below a path (the path itself when it is a file), sorted. */
    files(path = "/") {

        const full = normalizePath(path);

        const node = this.node(full);

        if (!node) throw new VFSError("ENOENT", full);

        const out = [];

        const walk = (current, at) => {

            if (current.t === "f") { out.push(at); return; }

            for (const name of Object.keys(current.c).sort((a, b) => a.localeCompare(b, "tr"))) walk(current.c[name], joinPath(at, name));
        };

        walk(node, full);

        return out;
    }

    /** Every node below a path with its depth — dirs and files — for `tree`, `find`, `du`. */
    walk(path = "/") {

        const full = normalizePath(path);

        const node = this.node(full);

        if (!node) throw new VFSError("ENOENT", full);

        const out = [];

        const visit = (current, at, depth) => {

            out.push({ path: at, depth, type: current.t === "d" ? "dir" : "file", size: current.t === "f" ? current.d.length : 0, name: baseName(at) });

            if (current.t === "d") {

                for (const name of Object.keys(current.c).sort((a, b) => a.localeCompare(b, "tr"))) visit(current.c[name], joinPath(at, name), depth + 1);
            }
        };

        visit(node, full, 0);

        return out;
    }

    usage() {

        let files = 0;
        let dirs = 0;
        let chars = 0;

        const visit = node => {

            if (node.t === "f") { files += 1; chars += node.d.length; return; }

            dirs += 1;

            for (const name of Object.keys(node.c)) visit(node.c[name]);
        };

        visit(this.root);

        return { files, dirs, chars, nodes: files + dirs - 1 };
    }

    /** Pattern (as typed, possibly relative) → matching paths written the same way, sorted. */
    glob(pattern, cwd = "/") {

        const absolute = pattern.startsWith("/");

        const segments = pattern.split("/");

        let current = [{ shown: absolute ? "/" : "", abs: absolute ? "/" : normalizePath(cwd) }];

        segments.forEach((segment, index) => {

            if (index === 0 && absolute) return;

            const last = index === segments.length - 1;

            if (!segment) return; // "a//b" and a trailing slash

            const next = [];

            for (const item of current) {

                const join = name => ({ shown: item.shown === "/" ? `/${name}` : item.shown ? `${item.shown}/${name}` : name, abs: joinPath(item.abs, name) });

                if (!hasGlob(segment)) {

                    const target = join(segment);

                    if (this.exists(target.abs)) next.push(target);

                    continue;
                }

                const node = this.node(item.abs);

                if (!isDir(node)) continue;

                const matcher = segmentRegExp(segment);

                for (const name of Object.keys(node.c)) {

                    if (name.startsWith(".") && !segment.startsWith(".")) continue;

                    if (!matcher.test(name)) continue;

                    const target = join(name);

                    if (!last && !isDir(node.c[name])) continue;

                    next.push(target);
                }
            }

            current = next;
        });

        return current.map(item => item.shown).sort((a, b) => a.localeCompare(b, "tr"));
    }

    // ---- changing ----

    #touch() { this.version += 1; }

    #parentOf(full) {

        if (full === "/") throw new VFSError("EINVAL", full);

        const parent = this.node(dirName(full));

        if (!parent) throw new VFSError("ENOENT", dirName(full));

        if (!isDir(parent)) throw new VFSError("ENOTDIR", dirName(full));

        return parent;
    }

    #checkName(full) {

        const name = baseName(full);

        if (!validName(name)) throw new VFSError("ENAME", full);

        if (full.split("/").length - 1 > LIMITS.depth) throw new VFSError("ENAME", full);
    }

    mkdir(path, { parents = false } = {}) {

        const full = normalizePath(path);

        if (full === "/") { if (parents) return; throw new VFSError("EEXIST", full); }

        const existing = this.node(full);

        if (existing) {

            if (parents && isDir(existing)) return;

            throw new VFSError("EEXIST", full);
        }

        if (parents) {

            let at = "/";

            for (const part of full.split("/").filter(Boolean)) {

                at = joinPath(at, part);

                if (!this.exists(at)) this.mkdir(at);
                else if (!this.isDir(at)) throw new VFSError("ENOTDIR", at);
            }

            return;
        }

        this.#checkName(full);

        const parent = this.#parentOf(full);

        if (this.usage().nodes >= LIMITS.nodes) throw new VFSError("ENOSPC", full);

        parent.c[baseName(full)] = newDir(this.now());

        parent.m = this.now();

        this.#touch();
    }

    write(path, data, { append = false, binary = false } = {}) {

        const full = normalizePath(path);

        this.#checkName(full);

        const parent = this.#parentOf(full);

        const name = baseName(full);

        const existing = parent.c[name];

        if (isDir(existing)) throw new VFSError("EISDIR", full);

        const text = String(data ?? "");

        const next = append && existing ? existing.d + text : text;

        if (next.length > LIMITS.fileChars) throw new VFSError("ENOSPC", full);

        const { chars, nodes } = this.usage();

        if (chars - (existing?.d.length ?? 0) + next.length > LIMITS.totalChars) throw new VFSError("ENOSPC", full);

        if (!existing && nodes >= LIMITS.nodes) throw new VFSError("ENOSPC", full);

        const node = { t: "f", d: next, m: this.now() };

        if (binary || existing?.b) node.b = 1;

        parent.c[name] = node;

        parent.m = this.now();

        this.#touch();
    }

    /** Makes an empty file, or only refreshes the time of an existing one. */
    touch(path) {

        const full = normalizePath(path);

        const node = this.node(full);

        if (node) { node.m = this.now(); this.#touch(); return; }

        this.write(full, "");
    }

    remove(path, { recursive = false } = {}) {

        const full = normalizePath(path);

        if (full === "/") throw new VFSError("EINVAL", full);

        const node = this.node(full);

        if (!node) throw new VFSError("ENOENT", full);

        if (isDir(node) && !recursive && Object.keys(node.c).length) throw new VFSError("ENOTEMPTY", full);

        const parent = this.node(dirName(full));

        delete parent.c[baseName(full)];

        parent.m = this.now();

        this.#touch();
    }

    /** Moves/renames to exactly `to` (which must not exist). */
    rename(from, to) {

        const source = normalizePath(from);

        const target = normalizePath(to);

        if (source === "/") throw new VFSError("EINVAL", source);

        const node = this.node(source);

        if (!node) throw new VFSError("ENOENT", source);

        if (target === source) return;

        if (target.startsWith(`${source}/`)) throw new VFSError("EINVAL", target);

        if (this.exists(target)) throw new VFSError("EEXIST", target);

        this.#checkName(target);

        const parent = this.#parentOf(target);

        parent.c[baseName(target)] = node;

        delete this.node(dirName(source)).c[baseName(source)];

        parent.m = this.now();

        this.#touch();
    }

    /** Copies to exactly `to` (which must not exist). */
    copy(from, to, { recursive = false } = {}) {

        const source = normalizePath(from);

        const target = normalizePath(to);

        const node = this.node(source);

        if (!node) throw new VFSError("ENOENT", source);

        if (isDir(node) && !recursive) throw new VFSError("EISDIR", source);

        if (target === source || target.startsWith(`${source}/`)) throw new VFSError("EINVAL", target);

        if (this.exists(target)) throw new VFSError("EEXIST", target);

        this.#checkName(target);

        const parent = this.#parentOf(target);

        const copy = clone(node);

        copy.m = this.now();

        const size = (function measure(item) { return item.t === "f" ? item.d.length : Object.keys(item.c).reduce((sum, key) => sum + measure(item.c[key]), 0); })(copy);

        if (this.usage().chars + size > LIMITS.totalChars) throw new VFSError("ENOSPC", target);

        parent.c[baseName(target)] = copy;

        parent.m = this.now();

        this.#touch();
    }

    // ---- saving ----

    toJSON() { return { v: 1, root: this.root }; }

    /** A restorable copy as text (for "undo"). */
    snapshot() { return JSON.stringify(this.toJSON()); }

    restore(snapshot) {

        const data = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;

        const root = revive(data?.root);

        if (!isDir(root)) throw new VFSError("EINVAL", "snapshot");

        this.root = root;

        this.#touch();
    }

    static fromJSON(data, options = {}) {

        const root = revive(data?.root);

        return new VFS({ ...options, root: isDir(root) ? root : null });
    }
}

// ----------------------------------------------------------
// The first disk: a small example project so there is something to try
// ----------------------------------------------------------

const SAMPLE = {

    "README.txt": `Lotus DevCore'a hoş geldin!

Bu, uygulamanın içinde çalışan bir terminal: telefonunun gerçek kabuğu değil,
bu cihazda saklanan küçük bir sanal diskte çalışır. Dosyaların burada kalır.

Başlamak için dene:
  ls            dosyaları listele
  cd ornek      "ornek" dizinine gir
  cat merhaba.js
  node merhaba.js
  open index.html    sayfayı Kod Atölyesi'nde aç

Takılırsan yardım yaz. Anahtarın ve internetin varsa  ? yaz ve ne yapmak
istediğini kendi cümlenle anlat (örn.  ? tüm js dosyalarını bul).
`,

    "ornek/merhaba.js": `// Bir terminalde çalışan küçük bir JavaScript örneği.
const isimler = ["Lotus", "DevCore", "Dünya"];

for (const isim of isimler) {
  console.log("Merhaba, " + isim + "!");
}

const toplam = [1, 2, 3, 4, 5].reduce((a, b) => a + b, 0);
console.log("1'den 5'e toplam:", toplam);
`,

    "ornek/index.html": `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Örnek sayfa</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <h1 id="baslik">Merhaba DevCore</h1>
  <button id="dugme">Tıkla</button>
  <script src="script.js"></script>
</body>
</html>
`,

    "ornek/style.css": `body { font-family: sans-serif; text-align: center; padding: 3rem; background: #faf5ff; }
h1 { color: #7c3aed; }
button { padding: .6rem 1.2rem; border: 0; border-radius: 999px; background: #7c3aed; color: #fff; font-size: 1rem; }
`,

    "ornek/script.js": `let sayi = 0;

document.getElementById("dugme").addEventListener("click", () => {
  sayi += 1;
  document.getElementById("baslik").textContent = "Tıklama: " + sayi;
});
`
};

/** Puts the example files on an empty disk. */
export function seedDisk(fs) {

    fs.mkdir(HOME, { parents: true });

    for (const [name, text] of Object.entries(SAMPLE)) {

        const full = joinPath(HOME, name);

        fs.mkdir(dirName(full), { parents: true });

        fs.write(full, text);
    }

    return fs;
}

/**
 * ==========================================================
 * Lotus AI - DevCore: saklama
 * ==========================================================
 * The virtual disk lives in IndexedDB (it can be large; localStorage is 5 MB and synchronous),
 * with localStorage as a fallback where IndexedDB is missing (some private modes). The small
 * state — settings, history, the current folder, the person's own variables and shortcuts —
 * goes to localStorage. Both are on THIS device only; nothing here is sent anywhere.
 *
 * Everything that comes back from storage is treated as untrusted data: it is checked and
 * trimmed (sanitizeState, VFS.fromJSON) so a damaged or edited save cannot break the terminal.
 * ==========================================================
 */

import { VFS, seedDisk, HOME, normalizePath } from "./vfs.js";

export const DISK_KEY = "lotus-devcore-disk-v1";

export const STATE_KEY = "lotus-devcore-v1";

const DB_NAME = "lotus-devcore";

const STORE = "kv";

export const HISTORY_LIMIT = 200;

const DEFAULT_ENV_KEYS = new Set(["HOME", "USER", "SHELL", "HOSTNAME", "LANG", "TERM", "PATH", "PWD", "OLDPWD"]);

export const DEFAULT_STATE = Object.freeze({
    preference: "auto",   // "auto" | "standard"   (AI Mode can be switched off, never forced on)
    labels: true,         // the 1–2 word label while typing
    suggestions: true,    // the suggestion chips
    autoRunSafe: true,    // AI proposals that only read run by themselves
    fontSize: 14,
    cwd: HOME,
    history: [],
    env: {},
    aliases: {}
});

const isText = value => typeof value === "string";

/** A saved state from anywhere → a clean, bounded state. */
export function sanitizeState(raw) {

    const state = { ...DEFAULT_STATE, history: [], env: {}, aliases: {} };

    if (!raw || typeof raw !== "object") return state;

    if (raw.preference === "standard" || raw.preference === "auto") state.preference = raw.preference;

    for (const key of ["labels", "suggestions", "autoRunSafe"]) if (typeof raw[key] === "boolean") state[key] = raw[key];

    if (Number.isFinite(raw.fontSize)) state.fontSize = Math.min(20, Math.max(11, Math.round(raw.fontSize)));

    if (isText(raw.cwd) && raw.cwd.length < 400) { try { state.cwd = normalizePath(raw.cwd); } catch { /* keep HOME */ } }

    if (Array.isArray(raw.history)) state.history = raw.history.filter(line => isText(line) && line.trim() && line.length <= 2000).slice(-HISTORY_LIMIT);

    for (const [key, value] of Object.entries(raw.env && typeof raw.env === "object" ? raw.env : {})) {

        if (/^[A-Za-z_]\w{0,40}$/.test(key) && isText(value) && value.length <= 500 && !DEFAULT_ENV_KEYS.has(key) && Object.keys(state.env).length < 60) state.env[key] = value;
    }

    for (const [key, value] of Object.entries(raw.aliases && typeof raw.aliases === "object" ? raw.aliases : {})) {

        if (/^[\w.-]{1,40}$/.test(key) && isText(value) && value.length <= 500 && Object.keys(state.aliases).length < 60) state.aliases[key] = value;
    }

    // names that would shadow Object.prototype are never valid keys
    for (const bad of ["__proto__", "constructor", "prototype"]) { delete state.env[bad]; delete state.aliases[bad]; }

    return state;
}

/** The part of the shell worth keeping between sessions. */
export function stateFromShell(shell, settings, history) {

    const env = {};

    for (const [key, value] of Object.entries(shell.env)) if (!DEFAULT_ENV_KEYS.has(key)) env[key] = value;

    return sanitizeState({ ...settings, cwd: shell.cwd, history, env, aliases: shell.aliases });
}

export function loadState(storage = globalThis.localStorage) {

    try { return sanitizeState(JSON.parse(storage.getItem(STATE_KEY))); } catch { return sanitizeState(null); }
}

export function saveState(state, storage = globalThis.localStorage) {

    try { storage.setItem(STATE_KEY, JSON.stringify(state)); return true; } catch { return false; }
}

// ----------------------------------------------------------
// The disk
// ----------------------------------------------------------

function openDb(idb) {

    return new Promise((resolve, reject) => {

        const request = idb.open(DB_NAME, 1);

        request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB açılamadı"));
        request.onblocked = () => reject(new Error("IndexedDB engellendi"));
    });
}

const requestResult = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

/**
 * @param {{ idb?: IDBFactory|null, local?: Storage|null }} [backends]  injectable for tests
 */
export function createDiskStore({ idb = globalThis.indexedDB ?? null, local = globalThis.localStorage ?? null } = {}) {

    let dbPromise = null;

    const db = () => (dbPromise ??= idb ? openDb(idb).catch(() => null) : Promise.resolve(null));

    return {

        /** The saved text, or null. */
        async read() {

            const database = await db();

            if (database) {

                try {

                    const value = await requestResult(database.transaction(STORE, "readonly").objectStore(STORE).get(DISK_KEY));

                    if (isText(value)) return value;

                } catch { /* fall through to localStorage */ }
            }

            try { return local?.getItem(DISK_KEY) ?? null; } catch { return null; }
        },

        /** @returns {Promise<"idb"|"local"|"failed">} */
        async write(text) {

            const database = await db();

            if (database) {

                try {

                    await new Promise((resolve, reject) => {

                        const tx = database.transaction(STORE, "readwrite");

                        tx.objectStore(STORE).put(text, DISK_KEY);
                        tx.oncomplete = resolve;
                        tx.onerror = () => reject(tx.error);
                        tx.onabort = () => reject(tx.error ?? new Error("abort"));
                    });

                    return "idb";

                } catch { /* try localStorage */ }
            }

            try { local?.setItem(DISK_KEY, text); return local ? "local" : "failed"; } catch { return "failed"; }
        }
    };
}

/** The saved disk, or a new one with the example files. Never throws. */
export async function loadDisk(store = createDiskStore()) {

    let text = null;

    try { text = await store.read(); } catch { /* a new disk */ }

    if (text) {

        try {

            const fs = VFS.fromJSON(JSON.parse(text));

            if (fs.isDir(HOME)) return { fs, fresh: false };

            fs.mkdir(HOME, { parents: true });

            return { fs, fresh: false };

        } catch { /* a damaged save: start again (the old text is left in place until the next save) */ }
    }

    return { fs: seedDisk(new VFS()), fresh: true };
}

/**
 * Saves the disk a moment after it last changed (many commands in a row are one save).
 * `onStatus("failed")` is called when nothing could be written (storage full or blocked).
 */
export function createSaver(fs, store = createDiskStore(), { delay = 700, onStatus = () => {} } = {}) {

    let timer = 0;

    let savedVersion = fs.version;

    let writing = Promise.resolve();

    const save = () => {

        if (fs.version === savedVersion) return writing;

        const version = fs.version;

        const text = fs.snapshot();

        writing = writing.then(async () => {

            const where = await store.write(text);

            if (where === "failed") onStatus("failed");
            else savedVersion = version;
        });

        return writing;
    };

    return {

        schedule() { clearTimeout(timer); timer = setTimeout(save, delay); },

        /** Right now (closing, hiding the page). */
        flush() { clearTimeout(timer); return save(); },

        get dirty() { return fs.version !== savedVersion; }
    };
}

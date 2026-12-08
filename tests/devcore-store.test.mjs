import test from "node:test";
import assert from "node:assert/strict";

import { VFS, seedDisk, HOME } from "../js/devcore/vfs.js";
import { Shell } from "../js/devcore/shell.js";
import { createCommands } from "../js/devcore/commands.js";
import { sanitizeState, stateFromShell, loadState, saveState, createDiskStore, loadDisk, createSaver, DEFAULT_STATE, HISTORY_LIMIT, DISK_KEY, STATE_KEY } from "../js/devcore/store.js";

const memory = () => {

    const map = new Map();

    return { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => { map.set(key, String(value)); }, map };
};

test("sanitizeState: defaults, bounds and types", () => {

    assert.deepEqual(sanitizeState(null), DEFAULT_STATE);
    assert.deepEqual(sanitizeState("x"), DEFAULT_STATE);

    const state = sanitizeState({ preference: "ai", labels: "yes", fontSize: 99, cwd: "/a/../b/./c", history: ["ls", "", 5, "x".repeat(3000), "pwd"], env: { A: "1", "bad key": "x", HOME: "/evil", N: 5 }, aliases: { ll: "ls -l", "a b": "x", ok: 3 } });

    assert.equal(state.preference, "auto", "AI cannot be forced on from storage");
    assert.equal(state.labels, true);
    assert.equal(state.fontSize, 20);
    assert.equal(state.cwd, "/b/c");
    assert.deepEqual(state.history, ["ls", "pwd"]);
    assert.deepEqual(state.env, { A: "1" });
    assert.deepEqual(state.aliases, { ll: "ls -l" });
    assert.equal(sanitizeState({ preference: "standard" }).preference, "standard");
});

test("sanitizeState: prototype keys and sizes", () => {

    const evil = JSON.parse('{"env":{"__proto__":"x","constructor":"y","OK":"1"},"aliases":{"__proto__":"x","fine":"ls"},"history":[]}');

    const state = sanitizeState(evil);

    assert.deepEqual(Object.keys(state.env), ["OK"]);
    assert.deepEqual(Object.keys(state.aliases), ["fine"]);
    assert.equal(sanitizeState({ history: Array.from({ length: 500 }, (_, i) => `cmd ${i}`) }).history.length, HISTORY_LIMIT);
    assert.equal(sanitizeState({ history: Array.from({ length: 500 }, (_, i) => `cmd ${i}`) }).history.at(-1), "cmd 499", "the newest are kept");
    assert.equal(Object.keys(sanitizeState({ env: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`V${i}`, "x"])) }).env).length, 60);
});

test("state round trip through storage, and a broken save falls back to defaults", () => {

    const storage = memory();

    assert.deepEqual(loadState(storage), DEFAULT_STATE);

    saveState({ ...DEFAULT_STATE, labels: false, history: ["ls"] }, storage);

    assert.equal(loadState(storage).labels, false);
    assert.deepEqual(loadState(storage).history, ["ls"]);

    storage.setItem(STATE_KEY, "{kırık json");

    assert.deepEqual(loadState(storage), DEFAULT_STATE);
    assert.equal(saveState({}, { setItem() { throw new Error("dolu"); } }), false);
    assert.deepEqual(loadState({ getItem() { throw new Error("yasak"); } }), DEFAULT_STATE);
});

test("stateFromShell keeps the person's variables and shortcuts, not the built-in ones", async () => {

    const fs = seedDisk(new VFS());

    const shell = new Shell({ fs, commands: createCommands() });

    const io = { out: { write() {} }, err: { write() {} } };

    await shell.run("export RENK=mavi", io);
    await shell.run("alias k='ls -l'", io);
    await shell.run("cd ornek", io);

    const state = stateFromShell(shell, DEFAULT_STATE, ["ls"]);

    assert.deepEqual(state.env, { RENK: "mavi" });
    assert.deepEqual(state.aliases, { k: "ls -l" });
    assert.equal(state.cwd, `${HOME}/ornek`);
});

test("loadDisk: a new disk has the examples; a saved one comes back; a damaged one starts over", async () => {

    const local = memory();

    const store = createDiskStore({ idb: null, local });

    const first = await loadDisk(store);

    assert.equal(first.fresh, true);
    assert.ok(first.fs.exists(`${HOME}/ornek/index.html`));

    first.fs.write(`${HOME}/benim.txt`, "kalıcı");

    assert.equal(await store.write(first.fs.snapshot()), "local");

    const again = await loadDisk(createDiskStore({ idb: null, local }));

    assert.equal(again.fresh, false);
    assert.equal(again.fs.readText(`${HOME}/benim.txt`), "kalıcı");

    local.setItem(DISK_KEY, "{bozuk");

    assert.equal((await loadDisk(createDiskStore({ idb: null, local }))).fresh, true);

    local.setItem(DISK_KEY, JSON.stringify({ v: 1, root: { t: "d", c: {} } }));

    const empty = await loadDisk(createDiskStore({ idb: null, local }));

    assert.ok(empty.fs.isDir(HOME), "a disk without the home folder gets one");
});

test("the disk store reports a failed write instead of throwing", async () => {

    const store = createDiskStore({ idb: null, local: { getItem: () => null, setItem() { throw new Error("quota"); } } });

    assert.equal(await store.write("x"), "failed");
    assert.equal(await store.read(), null);
    assert.equal(await createDiskStore({ idb: null, local: null }).write("x"), "failed");
});

test("the saver writes once for many changes, only when something changed, and reports failure", async () => {

    const fs = seedDisk(new VFS());

    const writes = [];

    const statuses = [];

    const saver = createSaver(fs, { write: async text => { writes.push(text); return "idb"; } }, { delay: 20, onStatus: status => statuses.push(status) });

    assert.equal(saver.dirty, false);

    await saver.flush();

    assert.equal(writes.length, 0, "nothing changed: nothing written");

    fs.write(`${HOME}/a`, "1");
    fs.write(`${HOME}/b`, "2");

    assert.equal(saver.dirty, true);

    saver.schedule();
    saver.schedule();

    await new Promise(resolve => setTimeout(resolve, 80));

    assert.equal(writes.length, 1);
    assert.equal(saver.dirty, false);
    assert.match(writes[0], /"a"/);

    fs.write(`${HOME}/c`, "3");

    await saver.flush();

    assert.equal(writes.length, 2);

    const broken = createSaver(fs, { write: async () => "failed" }, { delay: 5, onStatus: status => statuses.push(status) });

    fs.write(`${HOME}/d`, "4");

    await broken.flush();

    assert.deepEqual(statuses, ["failed"]);
    assert.equal(broken.dirty, true, "still dirty: it will try again");
});

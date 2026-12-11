import test from "node:test";
import assert from "node:assert/strict";

import { VFS, VFSError, HOME, LIMITS, normalizePath, seedDisk, segmentRegExp } from "../js/devcore/vfs.js";
import { Shell, tokenize, parseLine, describe, expandBraces, expandVariables, mayChangeDisk, Stream } from "../js/devcore/shell.js";
import { createCommands, searchCommands } from "../js/devcore/commands.js";
import { INFO, COMMAND_INFO, SYNONYMS, UNSUPPORTED } from "../js/devcore/commandInfo.js";
import { parseOptions, humanSize, formatDate, distance, plain, unifiedDiff, changeStats } from "../js/devcore/textTools.js";

// ----------------------------------------------------------
// helpers
// ----------------------------------------------------------

function setup({ seed = true, host = {} } = {}) {

    const fs = new VFS();

    if (seed) seedDisk(fs);

    const commands = createCommands();

    const shell = new Shell({ fs, commands, host });

    const run = async line => {

        let out = "";
        let err = "";

        const result = await shell.run(line, { out: { write: text => { out += text; } }, err: { write: text => { err += text; } } });

        return { ...result, out, err };
    };

    return { fs, shell, run, commands };
}

// ----------------------------------------------------------
// VFS
// ----------------------------------------------------------

test("normalizePath resolves ., .., ~-less paths and trailing slashes", () => {

    assert.equal(normalizePath("/a/b/../c/./d/"), "/a/c/d");
    assert.equal(normalizePath("x/y", "/home"), "/home/x/y");
    assert.equal(normalizePath("../..", "/a/b"), "/");
    assert.equal(normalizePath("/../../x"), "/x");
});

test("vfs: mkdir, write, read, append, list, remove", () => {

    const fs = new VFS();

    fs.mkdir("/a/b", { parents: true });
    fs.write("/a/b/f.txt", "bir");
    fs.write("/a/b/f.txt", "\niki", { append: true });

    assert.equal(fs.readText("/a/b/f.txt"), "bir\niki");
    assert.deepEqual(fs.list("/a/b").map(entry => entry.name), ["f.txt"]);
    assert.ok(fs.isDir("/a") && fs.isFile("/a/b/f.txt"));

    assert.throws(() => fs.remove("/a"), error => error instanceof VFSError && error.code === "ENOTEMPTY");

    fs.remove("/a", { recursive: true });

    assert.equal(fs.exists("/a"), false);
});

test("vfs: errors carry codes", () => {

    const fs = new VFS();

    fs.mkdir("/d");
    fs.write("/f", "x");

    assert.throws(() => fs.readText("/yok"), { code: "ENOENT" });
    assert.throws(() => fs.readText("/d"), { code: "EISDIR" });
    assert.throws(() => fs.mkdir("/d"), { code: "EEXIST" });
    assert.throws(() => fs.write("/f/x", "y"), error => ["ENOTDIR", "ENOENT"].includes(error.code));
    assert.throws(() => fs.write("/d", "y"), { code: "EISDIR" });
    assert.throws(() => fs.mkdir("/a/b/c"), { code: "ENOENT" });
});

test("vfs: rename and copy (files and directories), no moving into itself", () => {

    const fs = new VFS();

    fs.mkdir("/a");
    fs.write("/a/x.txt", "1");
    fs.copy("/a", "/b", { recursive: true });

    assert.equal(fs.readText("/b/x.txt"), "1");

    fs.rename("/a", "/c");

    assert.equal(fs.exists("/a"), false);
    assert.equal(fs.readText("/c/x.txt"), "1");
    assert.throws(() => fs.rename("/c", "/c/içeri"), { code: "EINVAL" });
    assert.throws(() => fs.copy("/c", "/d"), { code: "EISDIR" });
});

test("vfs: limits keep the disk bounded", () => {

    const fs = new VFS();

    assert.throws(() => fs.write("/big", "x".repeat(LIMITS.fileChars + 1)), { code: "ENOSPC" });
    assert.throws(() => fs.write(`/${"a".repeat(LIMITS.nameChars + 1)}`, "x"), { code: "ENAME" });
});

test("vfs: snapshot/restore and JSON round trip", () => {

    const fs = seedDisk(new VFS());

    const snap = fs.snapshot();

    fs.remove(`${HOME}/ornek`, { recursive: true });

    assert.equal(fs.exists(`${HOME}/ornek`), false);

    fs.restore(snap);

    assert.ok(fs.exists(`${HOME}/ornek/merhaba.js`));

    const copy = VFS.fromJSON(JSON.parse(fs.snapshot()));

    assert.equal(copy.readText(`${HOME}/README.txt`), fs.readText(`${HOME}/README.txt`));
});

test("vfs: loading a damaged save never throws and drops bad names", () => {

    const fs = VFS.fromJSON({ v: 1, root: { t: "d", c: { "../x": { t: "f", d: "a" }, ok: { t: "f", d: "b" }, "__proto__": { t: "f", d: "z" } } } });

    assert.equal(fs.readText("/ok"), "b");
    assert.equal(fs.exists("/x"), false);
    assert.equal(Object.getPrototypeOf(fs.root.c), null);
    assert.doesNotThrow(() => VFS.fromJSON(null));
    assert.doesNotThrow(() => VFS.fromJSON({ v: 1, root: 5 }));
});

test("vfs: glob patterns", () => {

    const fs = new VFS();

    fs.mkdir("/p/sub", { parents: true });
    for (const name of ["a.js", "b.js", "c.css", ".gizli.js"]) fs.write(`/p/${name}`, "");
    fs.write("/p/sub/d.js", "");

    assert.deepEqual(fs.glob("*.js", "/p"), ["a.js", "b.js"]);
    assert.deepEqual(fs.glob("/p/[ab].js"), ["/p/a.js", "/p/b.js"]);
    assert.deepEqual(fs.glob("*/d.js", "/p"), ["sub/d.js"]);
    assert.deepEqual(fs.glob("?.css", "/p"), ["c.css"]);
    assert.deepEqual(fs.glob(".*.js", "/p"), [".gizli.js"]);
    assert.ok(segmentRegExp("[!a].js").test("b.js") && !segmentRegExp("[!a].js").test("a.js"));
});

test("seedDisk puts a README and a sample project in HOME", () => {

    const fs = seedDisk(new VFS());

    assert.ok(fs.exists(`${HOME}/README.txt`));
    assert.ok(fs.exists(`${HOME}/ornek/index.html`));
});

// ----------------------------------------------------------
// Tokenizer / parser / expansion
// ----------------------------------------------------------

test("tokenize: quotes, escapes and operators", () => {

    const words = line => tokenize(line).filter(token => token.type === "word").map(token => token.parts.map(part => part.text ?? `$(${part.cmd})`).join(""));

    assert.deepEqual(words("echo 'a b' \"c d\" e\\ f"), ["echo", "a b", "c d", "e f"]);
    assert.deepEqual(words("ls -la"), ["ls", "-la"]);
});

test("parseLine: pipes, lists and redirects", () => {

    const info = describe("cat a.txt | grep x > out.txt && echo ok; ls");

    assert.deepEqual(info.commands.map(cmd => cmd.name), ["cat", "grep", "echo", "ls"]);
    assert.ok(!info.error);
    assert.ok(info.commands[1].redirs.some(redir => redir.op === ">"));
    assert.ok(info.commands[1].piped);
});

test("parse errors are reported, not thrown, by describe()", () => {

    assert.ok(describe("echo 'abc").error);
    assert.ok(describe("ls |").error);
    assert.ok(describe("echo hi >").error);
});

test("expandBraces and expandVariables", () => {

    assert.deepEqual(expandBraces("a{1,2}b"), ["a1b", "a2b"]);
    assert.deepEqual(expandBraces("{1..3}"), ["1", "2", "3"]);
    assert.deepEqual(expandBraces("{a,b}{x,y}"), ["ax", "ay", "bx", "by"]);
    assert.deepEqual(expandBraces("plain"), ["plain"]);
    assert.deepEqual(expandBraces("{solo}"), ["{solo}"]);
    assert.equal(expandVariables("$A-${B:-yedek}-$?", { A: "1" }, 3), "1-yedek-3");
    assert.equal(expandVariables("$A $YOK|", {}, 0), " |");
});

test("mayChangeDisk knows mutating commands and redirects", () => {

    assert.equal(mayChangeDisk("rm a"), true);
    assert.equal(mayChangeDisk("echo x > f"), true);
    assert.equal(mayChangeDisk("cat f | sed -i s/a/b/ g"), true);
    assert.equal(mayChangeDisk("ls -la"), false);
    assert.equal(mayChangeDisk("cat f | grep x"), false);
});

// ----------------------------------------------------------
// Shell behaviour
// ----------------------------------------------------------

test("shell: echo, variables, command substitution, quoting", async () => {

    const { run } = setup();

    assert.equal((await run("echo merhaba   dünya")).out, "merhaba dünya\n");
    assert.equal((await run("echo 'tek   tırnak'")).out, "tek   tırnak\n");
    assert.equal((await run("X=5; echo $X ${X}0")).out, "5 50\n");
    assert.equal((await run("echo $(echo içeri)")).out, "içeri\n");
    assert.equal((await run("echo `echo ters`")).out, "ters\n");
    assert.equal((await run("echo \"dizin: $(pwd)\"")).out, `dizin: ${HOME}\n`);
    assert.equal((await run("echo ~")).out, `${HOME}\n`);
});

test("shell: && || ; and exit codes", async () => {

    const { run } = setup();

    assert.equal((await run("true && echo evet")).out, "evet\n");
    assert.equal((await run("false && echo evet")).out, "");
    assert.equal((await run("false || echo yedek")).out, "yedek\n");
    assert.equal((await run("false; echo $?")).out, "1\n");
    assert.equal((await run("yokkomut")).code, 127);
    assert.equal((await run("yokkomut")).notFound, "yokkomut");
});

test("shell: pipes and redirects", async () => {

    const { run, fs } = setup();

    await run("printf 'b\\na\\nc\\na\\n' > liste.txt");

    assert.equal(fs.readText(`${HOME}/liste.txt`), "b\na\nc\na\n");
    assert.equal((await run("cat liste.txt | sort | uniq")).out, "a\nb\nc\n");
    assert.equal((await run("cat liste.txt | sort | uniq -c")).out.split("\n")[0].trim(), "2 a");
    assert.equal((await run("sort < liste.txt | head -n 1")).out, "a\n");

    await run("echo ek >> liste.txt");

    assert.ok(fs.readText(`${HOME}/liste.txt`).endsWith("ek\n"));

    const failing = await run("cat yok.txt 2> hata.txt");

    assert.equal(failing.err, "");
    assert.match(fs.readText(`${HOME}/hata.txt`), /yok\.txt/);

    const merged = await run("cat yok.txt 2>&1 | wc -l");

    assert.equal(merged.out.trim(), "1");
});

test("shell: globs and braces", async () => {

    const { run } = setup();

    await run("mkdir -p proje/{src,test}");
    await run("touch proje/src/{a,b}.js proje/test/a.test.js");

    assert.equal((await run("ls -1 proje/src/*.js")).out, "proje/src/a.js\nproje/src/b.js\n");
    assert.equal((await run("echo proje/*/a*.js")).out, "proje/src/a.js proje/test/a.test.js\n");
    assert.equal((await run("echo *.yok")).out, "*.yok\n");
});

test("shell: cd and cwd, OLDPWD, cd -", async () => {

    const { run, shell } = setup();

    await run("cd ornek");

    assert.equal(shell.cwd, `${HOME}/ornek`);

    await run("cd ..");
    await run("cd -");

    assert.equal(shell.cwd, `${HOME}/ornek`);
    assert.equal((await run("cd yok")).code, 1);
    assert.equal((await run("cd merhaba.js")).code, 1);

    await run("cd /");

    assert.equal(shell.cwd, "/");
});

test("shell: a $(cd x) does not move the real directory", async () => {

    const { run, shell } = setup();

    await run("echo $(cd ornek; pwd)");

    assert.equal(shell.cwd, HOME);
});

test("shell: aliases and VAR=value command", async () => {

    const { run } = setup();

    await run("alias lk='ls -l'");

    assert.match((await run("lk")).out, /^-rw-r--r--/m);
    assert.equal((await run("MESAJ=selam env | grep MESAJ")).out, "MESAJ=selam\n");
    assert.equal((await run("echo $MESAJ")).out, "\n");
    assert.ok((await run("alias")).out.includes("alias lk='ls -l'"));

    await run("unalias lk");

    assert.equal((await run("lk")).code, 127);
});

test("shell: syntax errors are reported with exit code 2", async () => {

    const { run } = setup();

    const result = await run("echo 'acik");

    assert.equal(result.code, 2);
    assert.ok(result.syntax);
    assert.match(result.err, /devcore:/);
});

test("shell: abort stops a running command", async () => {

    const { shell } = setup();

    const controller = new AbortController();

    let err = "";

    const promise = shell.run("sleep 5", { out: { write() {} }, err: { write: text => { err += text; } }, signal: controller.signal });

    setTimeout(() => controller.abort(), 20);

    const result = await promise;

    assert.equal(result.code, 130);
    assert.match(err, /\^C/);
});

// ----------------------------------------------------------
// Undo
// ----------------------------------------------------------

test("undo: restores what rm / redirects / sed -i changed, and only for commands that changed something", async () => {

    const { run, fs } = setup();

    await run("rm -r ornek");

    assert.equal(fs.exists(`${HOME}/ornek`), false);

    assert.equal((await run("undo")).code, 0);
    assert.ok(fs.exists(`${HOME}/ornek/merhaba.js`));

    await run("echo yeni > ornek/merhaba.js");
    await run("sed -i s/yeni/eski/ ornek/merhaba.js");

    assert.equal(fs.readText(`${HOME}/ornek/merhaba.js`), "eski\n");

    await run("undo");

    assert.equal(fs.readText(`${HOME}/ornek/merhaba.js`), "yeni\n");

    await run("ls > /dev/yok/x");
    await run("rm yok-dosya");

    // the failed ones did not push undo points: this undo reverts the "echo yeni" change
    await run("undo");

    assert.notEqual(fs.readText(`${HOME}/ornek/merhaba.js`), "yeni\n");
    assert.equal((await run("undo")).code, 1, "nothing left to undo");
});

test("undo: bounded to 8 points", async () => {

    const { run, shell } = setup();

    for (let i = 0; i < 12; i += 1) await run(`touch f${i}`);

    assert.equal(shell.undoStack.length, 8);
});

// ----------------------------------------------------------
// Commands
// ----------------------------------------------------------

test("every command with info has a runner, and every real runner has info", () => {

    const registry = createCommands();

    for (const item of COMMAND_INFO) {

        // commands that need the app (node, open, ai …) are registered by their own modules
        if (["node", "open", "edit", "download", "upload", "kontrol", "analiz", "curl", "oku", "gercek", "sanal", "ai", "acikla", "duzelt", "yaz", "oner"].includes(item.name)) continue;

        assert.ok(registry.has(item.name), `${item.name} has no runner`);
    }

    for (const [name, entry] of registry) {

        if (entry.hidden) continue;

        const base = SYNONYMS[name] ?? name;

        assert.ok(INFO.has(base), `${name} has no info`);
    }
});

test("command info is complete: label ≤ 2 words, summary, usage, examples, related names exist", () => {

    const known = new Set(COMMAND_INFO.map(item => item.name));

    for (const item of COMMAND_INFO) {

        assert.ok(item.label.split(/\s+/).length <= 2, `${item.name} label "${item.label}" is longer than 2 words`);
        assert.ok(item.summary && item.usage && Array.isArray(item.examples), `${item.name} is incomplete`);

        for (const other of item.related) assert.ok(known.has(other) || UNSUPPORTED[other], `${item.name}.related has unknown ${other}`);
    }
});

test("ls: formats", async () => {

    const { run } = setup();

    assert.equal((await run("ls -1")).out, "ornek\nREADME.txt\n");
    assert.equal((await run("ls -1F")).out, "ornek/\nREADME.txt\n");
    assert.equal((await run("ls -1a")).out.split("\n").includes("README.txt"), true);
    assert.match((await run("ls -l ornek")).out, /^-rw-r--r-- +\d+ .+ merhaba\.js$/m);
    assert.match((await run("ls -lh")).out, /^drw/m);
    assert.equal((await run("ls yok")).code, 1);
    assert.match((await run("ls -R")).out, /\.\/ornek:|ornek:/);
    assert.equal((await run("ls -z")).code, 2);
});

test("ls hides dot files unless -a", async () => {

    const { run } = setup();

    await run("touch .gizli");

    assert.ok(!(await run("ls")).out.includes(".gizli"));
    assert.ok((await run("ls -a")).out.includes(".gizli"));
});

test("tree, find and du", async () => {

    const { run } = setup();

    const tree = (await run("tree ornek")).out;

    assert.match(tree, /├── .*\n/);
    assert.match(tree, /└── /);
    assert.match(tree, /\d+ dizin, \d+ dosya/);
    assert.equal((await run("find . -name '*.js'")).out, "./ornek/merhaba.js\n./ornek/script.js\n");
    assert.equal((await run("find ornek -type d")).out, "ornek\n");
    assert.equal((await run("find . -maxdepth 1 -type f")).out, "./README.txt\n");
    assert.equal((await run("find . -iname 'READ*'")).out, "./README.txt\n");
    assert.equal((await run("find . -type x")).code, 2);
    assert.match((await run("du -sh ornek")).out, /ornek/);
});

test("cat, head, tail, wc", async () => {

    const { run } = setup();

    await run("seq 1 20 > s.txt");

    assert.equal((await run("head -n 3 s.txt")).out, "1\n2\n3\n");
    assert.equal((await run("head -2 s.txt")).out, "1\n2\n");
    assert.equal((await run("tail -n 2 s.txt")).out, "19\n20\n");
    assert.equal((await run("wc -l s.txt")).out.trim().split(/\s+/)[0], "20");
    assert.equal((await run("cat -n s.txt | head -n 1")).out.trim(), "1  1");
    assert.equal((await run("cat s.txt | wc -l")).out.trim(), "20");
    assert.equal((await run("cat yok.txt")).code, 1);
    assert.equal((await run("cat")).code, 2);
});

test("grep: flags, recursion, pipes", async () => {

    const { run } = setup();

    await run("printf 'Elma\\narmut\\nELMA\\nkiraz\\n' > m.txt");

    assert.equal((await run("grep armut m.txt")).out, "armut\n");
    assert.equal((await run("grep -i elma m.txt")).out, "Elma\nELMA\n");
    assert.equal((await run("grep -in elma m.txt")).out, "1:Elma\n3:ELMA\n");
    assert.equal((await run("grep -v -i elma m.txt")).out, "armut\nkiraz\n");
    assert.equal((await run("grep -c a m.txt")).out, "3\n");
    assert.equal((await run("grep yok m.txt")).code, 1);
    assert.equal((await run("grep -F 'a.' m.txt")).code, 1);
    assert.equal((await run("cat m.txt | grep kiraz")).out, "kiraz\n");

    const recursive = (await run("grep -rn getElementById ornek")).out;

    assert.match(recursive, /ornek\/script\.js:\d+:/);
    assert.equal((await run("grep -rl getElementById ornek")).out, "ornek/script.js\n");
    assert.equal((await run("grep -r x")).code, 0, "no path with -r searches the current dir");
    assert.equal((await run("grep '[' m.txt")).code, 2, "bad pattern");
    assert.match((await run("grep a ornek")).err, /-r/);
});

test("grep marks matches (kind hl) when attached to the terminal", async () => {

    const { shell, fs } = setup();

    fs.write(`${HOME}/g.txt`, "bir elma daha\n");

    const parts = [];

    await shell.run("grep elma g.txt", { out: { write: (text, kind) => parts.push([text, kind]) }, err: { write() {} } });

    assert.ok(parts.some(([text, kind]) => text === "elma" && kind === "hl"));
});

test("sort, uniq, cut, sed, seq, tee", async () => {

    const { run, fs } = setup();

    assert.equal((await run("seq 3")).out, "1\n2\n3\n");
    assert.equal((await run("seq 5 -2 1")).out, "5\n3\n1\n");
    assert.equal((await run("seq 1 10 | sort -n -r | head -n 1")).out, "10\n");
    assert.equal((await run("seq 1 10 | sort | head -n 2")).out, "1\n10\n");
    assert.equal((await run("echo 'a:b:c' | cut -d: -f2")).out, "b\n");
    assert.equal((await run("echo 'a:b:c' | cut -d: -f1,3")).out, "a:c\n");
    assert.equal((await run("echo merhaba | sed 's/a/o/g'")).out, "merhobo\n");
    assert.equal((await run("echo Merhaba | sed 's/M/m/;'")).code, 0);
    assert.equal((await run("echo abc | sed 's|b|/|'")).out, "a/c\n");
    assert.equal((await run("echo abc | sed 's/b/[&]/'")).out, "a[b]c\n");
    assert.equal((await run("echo abc | sed 'y/a/b/'")).code, 2);
    assert.equal((await run("echo selam | tee t.txt")).out, "selam\n");
    assert.equal(fs.readText(`${HOME}/t.txt`), "selam\n");
});

test("diff shows added and removed lines", async () => {

    const { run } = setup();

    await run("printf 'a\\nb\\nc\\n' > x1");
    await run("printf 'a\\nB\\nc\\n' > x2");

    const result = await run("diff x1 x2");

    assert.equal(result.code, 1);
    assert.match(result.out, /^-b$/m);
    assert.match(result.out, /^\+B$/m);
    assert.equal((await run("diff x1 x1")).code, 0);
});

test("cp, mv, rm, mkdir, touch, rmdir", async () => {

    const { run, fs, shell } = setup();

    await run("mkdir -p a/b/c");
    await run("touch a/f.txt");
    await run("cp a/f.txt a/g.txt");
    await run("cp -r a z");

    assert.ok(fs.exists(`${HOME}/z/b/c`));
    assert.equal((await run("cp a z2")).code, 1, "directory without -r");

    await run("mv a/g.txt a/b");

    assert.ok(fs.exists(`${HOME}/a/b/g.txt`));

    await run("mv a/f.txt a/h.txt");

    assert.ok(fs.exists(`${HOME}/a/h.txt`));
    assert.equal((await run("rm a")).code, 1, "directory without -r");
    assert.equal((await run("rmdir a")).code, 1, "not empty");
    assert.equal((await run("mkdir a")).code, 1, "exists");
    assert.equal((await run("mkdir -p a")).code, 0);
    assert.equal((await run("rm -f yok")).code, 0);
    assert.equal((await run("rm yok")).code, 1);

    await run("rm -r z");

    assert.equal(fs.exists(`${HOME}/z`), false);

    // refuses to delete the directory it is standing in, "/" and HOME
    await run("cd a");

    assert.equal((await run("rm -r ../a")).code, 1);
    assert.equal((await run("rm -r .")).code, 1);

    await run("cd /");

    assert.equal((await run("rm -rf /")).code, 1);
    assert.equal((await run(`rm -rf ${HOME}`)).code, 1);
    assert.ok(fs.exists(`${HOME}/a`));

    void shell;
});

test("mv/cp into an existing directory and to a new name", async () => {

    const { run, fs } = setup();

    await run("mkdir kutu");
    await run("echo 1 > bir");
    await run("echo 2 > iki");
    await run("mv bir iki kutu");

    assert.ok(fs.exists(`${HOME}/kutu/bir`) && fs.exists(`${HOME}/kutu/iki`));
    assert.equal((await run("mv kutu/bir kutu/iki yok")).code, 1, "several sources need a directory");
});

test("echo -n / -e, printf", async () => {

    const { run } = setup();

    assert.equal((await run("echo -n a")).out, "a");
    assert.equal((await run("echo -e 'a\\tb'")).out, "a\tb\n");
    assert.equal((await run("printf '%s-%d\\n' x 7")).out, "x-7\n");
    assert.equal((await run("printf '%s\\n' a b c")).out, "a\nb\nc\n");
});

test("basename, dirname, which, history, date, whoami, uname", async () => {

    const { run } = setup({ host: { getHistory: () => ["ls", "pwd"] } });

    assert.equal((await run("basename /a/b/c.txt")).out, "c.txt\n");
    assert.equal((await run("basename /a/b/c.txt .txt")).out, "c\n");
    assert.equal((await run("dirname /a/b/c.txt")).out, "/a/b\n");
    assert.match((await run("which ls")).out, /yerleşik/);
    assert.equal((await run("which yokkk")).code, 1);
    assert.match((await run("history")).out, /\s1\s+ls\n\s+2\s+pwd/);
    assert.match((await run("date +%Y")).out, /^\d{4}\n$/);
    assert.equal((await run("whoami")).out, "lotus\n");
    assert.match((await run("uname")).out, /DevCore/);
});

test("export, unset, env", async () => {

    const { run } = setup();

    await run("export RENK=mavi");

    assert.equal((await run("echo $RENK")).out, "mavi\n");
    assert.match((await run("env")).out, /^RENK=mavi$/m);

    await run("unset RENK");

    assert.equal((await run("echo $RENK")).out, "\n");
    assert.equal((await run("export 1x=2")).code, 1);
});

test("help and apropos", async () => {

    const { run } = setup();

    const all = (await run("help")).out;

    for (const name of ["ls", "grep", "cd"]) assert.ok(all.includes(name));

    const one = (await run("help grep")).out;

    assert.match(one, /Kullanım/);
    assert.match(one, /Örnekler/);
    assert.match((await run("help sudo")).out, /yetki|sudo|gerek/i);
    assert.match((await run("apropos boyut")).out, /du|wc|stat/);
    assert.ok(searchCommands("dosya sil").some(item => item.name === "rm"));
    assert.ok(searchCommands("klasör oluştur").some(item => item.name === "mkdir"));
    assert.deepEqual(searchCommands("zzzzqqq"), []);
});

test("synonyms and unsupported commands answer in Turkish, not 'not found'", async () => {

    const { run } = setup();

    assert.match((await run("yardim")).out, /Lotus DevCore komutları/);
    assert.match((await run("temizle")).out, /^$/);

    const sudo = await run("sudo ls");

    assert.equal(sudo.code, 127);
    assert.ok(sudo.out.length > 10);
    assert.match((await run("git status")).out, /git/i);
    assert.match((await run("npm install")).out, /npm|paket/i);
});

test("devcore durum / mod / sifirla", async () => {

    let preference = "auto";

    const { run, fs, shell } = setup({ host: { getMode: () => ({ mode: "standard", reason: "internet yok", preference }), setPreference: value => { preference = value; } } });

    assert.match((await run("devcore")).out, /Standart Mod/);

    await run("devcore mod ai");

    assert.equal(preference, "ai");
    assert.equal((await run("devcore mod saçma")).code, 2);

    await run("echo x > önemli");

    assert.equal((await run("devcore sifirla")).code, 1);
    assert.ok(fs.exists(`${HOME}/önemli`));

    await run("devcore sifirla --evet");

    assert.equal(fs.exists(`${HOME}/önemli`), false);
    assert.ok(fs.exists(`${HOME}/README.txt`));
    assert.equal(shell.cwd, HOME);

    await run("undo");

    assert.ok(fs.exists(`${HOME}/önemli`));
});

test("stat and df", async () => {

    const { run } = setup();

    assert.match((await run("stat ornek/merhaba.js")).out, /Boyut/);
    assert.equal((await run("stat yok")).code, 1);
    assert.match((await run("df")).out, /Kullanılan/);
});

// ----------------------------------------------------------
// text tools
// ----------------------------------------------------------

test("parseOptions: combined flags, values, numbers, --, unknown", () => {

    const result = parseOptions(["-la", "dosya", "-n", "5"], { bool: "la", value: "n" });

    assert.deepEqual([...result.flags].sort(), ["a", "l"]);
    assert.equal(result.values.n, "5");
    assert.deepEqual(result.rest, ["dosya"]);

    assert.equal(parseOptions(["-5"], { numeric: "n", value: "n" }).values.n, "5");
    assert.deepEqual(parseOptions(["--", "-x"], { bool: "x" }).rest, ["-x"]);
    assert.ok(parseOptions(["-z"], { bool: "a" }).error);
    assert.ok(parseOptions(["-n"], { value: "n" }).error, "missing value");
});

test("humanSize, formatDate, distance, plain", () => {

    assert.equal(humanSize(512), "512");
    assert.equal(humanSize(2048), "2K");
    assert.equal(humanSize(1536), "1.5K");
    assert.equal(formatDate(new Date(2026, 11, 7, 9, 5, 3), "%Y-%m-%d %H:%M:%S"), "2026-12-07 09:05:03");
    assert.equal(distance("ls", "sl", 3), 2);
    assert.equal(distance("kitten", "sitting", 5), 3);
    assert.equal(plain("ÇAĞRI Şİşli"), plain("cagri sisli"));
});

test("unifiedDiff and changeStats", () => {

    const items = unifiedDiff("a\nb\nc\n", "a\nB\nc\n", 1);

    assert.ok(items.some(item => item.op === "-" && item.text === "b"));
    assert.ok(items.some(item => item.op === "+" && item.text === "B"));
    assert.deepEqual(changeStats("a\nb\n", "a\nc\nd\n"), { added: 2, removed: 1 });
});

test("Stream: buffered and attached", () => {

    const buffered = new Stream();

    buffered.line("a");
    buffered.write("b", "err");

    assert.equal(buffered.text(), "a\nb");

    const seen = [];

    const attached = new Stream({ write: (text, kind) => seen.push([text, kind]) });

    attached.line("x", "ok");

    assert.deepEqual(seen, [["x\n", "ok"]]);
    assert.equal(attached.text(), "");
    assert.doesNotThrow(() => attached.card("diff", {}));
});

test("tokenize/parse never throw on odd input (fuzz)", () => {

    const alphabet = ["'", "\"", "\\", "$", "(", ")", "|", "&", ";", ">", "<", "`", "{", "}", " ", "a", "*", "2", "~", "\n"];

    let seed = 7;

    const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

    for (let i = 0; i < 400; i += 1) {

        let line = "";

        const length = 1 + Math.floor(random() * 14);

        for (let j = 0; j < length; j += 1) line += alphabet[Math.floor(random() * alphabet.length)];

        assert.doesNotThrow(() => describe(line), JSON.stringify(line));

        assert.doesNotThrow(() => { try { parseLine(line); } catch (error) { if (error.name !== "ShellError" && !/Shell/.test(error.constructor.name)) throw error; } }, JSON.stringify(line));
    }
});

test("running odd lines never throws out of shell.run()", async () => {

    const { run } = setup();

    for (const line of ["", "   ", ";", "&&", "| ls", "ls ||", "echo $(", "echo ${", "cat <", "ls > ", "echo $(echo $(echo $(echo $(echo $(echo hi)))))", "rm -rf", "cd ''", "echo {1..100000}"]) {

        const result = await run(line);

        assert.ok(Number.isInteger(result.code), line);
    }
});

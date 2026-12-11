import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { createRealShell, realRisk, stripAnsi, describeProblem, FAILSAFE_MS, MAX_TIMEOUT_MS } from "../js/devcore/realShell.js";

// ----------------------------------------------------------
// a fake of the Android side: window.LotusNative + the events MainActivity sends
// ----------------------------------------------------------

function fake({ consent = "allow", supported = true, runResult = "ok", methods = true } = {}) {

    const target = new EventTarget();

    const calls = [];

    const send = (name, detail) => target.dispatchEvent(new CustomEvent(name, { detail }));

    const bridge = methods
        ? {
            shellSupported: () => supported,
            shellRequest: () => {
                calls.push({ call: "request" });
                queueMicrotask(() => (consent === "allow"
                    ? send("lotus-shell-ready", { token: "TOKEN-1", shell: "/system/bin/sh", home: "/data/files/devcore-home", packageFolder: false })
                    : send("lotus-shell-denied", {})));
            },
            shellRun: (token, id, cwd, command, timeoutMs) => {
                calls.push({ call: "run", token, id, cwd, command, timeoutMs });
                if (typeof runResult === "function") return runResult(token, id);
                return runResult;
            },
            shellCancel: (token, id) => { calls.push({ call: "cancel", token, id }); return true; }
        }
        : {};

    const real = createRealShell({ target, bridge: () => bridge });

    return { real, target, calls, send, last: kind => calls.filter(call => call.call === kind).at(-1) };
}

const nextTick = () => new Promise(resolve => setImmediate(resolve));

// ----------------------------------------------------------
// stripAnsi / describeProblem
// ----------------------------------------------------------

test("stripAnsi removes colour, cursor and title codes and keeps the text", () => {

    assert.equal(stripAnsi("\x1b[31mkırmızı\x1b[0m düz"), "kırmızı düz");
    assert.equal(stripAnsi("\x1b[1;32mok\x1b[m"), "ok");
    assert.equal(stripAnsi("a\x1b[2Kb\x1b[10Cc"), "abc");
    assert.equal(stripAnsi("\x1b]0;başlık\x07metin"), "metin");
    assert.equal(stripAnsi("\x1b(Bmetin"), "metin");
    assert.equal(stripAnsi("satır\r\nsatır2"), "satır\nsatır2");
    assert.equal(stripAnsi("%50\r%100"), "%50\n%100", "a lone carriage return (progress bars) becomes a new line");
});

test("describeProblem speaks plain Turkish and knows the bridge's words", () => {

    assert.match(describeProblem("denied"), /izin/);
    assert.match(describeProblem("busy"), /çalışıyor/);
    assert.match(describeProblem("too-long"), /uzun/);
    assert.match(describeProblem("bambaşka"), /bambaşka/);
});

// ----------------------------------------------------------
// realRisk
// ----------------------------------------------------------

test("realRisk: lines that only look are safe", () => {

    for (const line of ["ls", "ls -la /sdcard", "cat notes.txt", "pwd", "grep -rn foo .", "df -h", "uname -a", "echo merhaba", "ls | wc -l", "cd .. && ls", "ps -A | grep lotus", "head -n 5 a.txt", "echo hi > /dev/null", "ls 2>&1"]) {

        assert.equal(realRisk(line).level, "safe", line);
    }
});

test("realRisk: deleting, killing, formatting and system changes are dangerous", () => {

    for (const line of ["rm a.txt", "rm -rf /", "rmdir x", "dd if=/dev/zero of=a", "kill -9 123", "killall x", "chmod 777 a", "chown a b", "su", "reboot", "pm uninstall com.x", "am force-stop com.x", "settings put global a 1", "mkfs.ext4 /dev/x", "ls && rm a", "echo a; rm b", "cat a | xargs rm", "find . -name '*.tmp' -delete", "find . -exec rm {} ;", "sudo ls", "env rm a", "nohup rm a &", "FOO=1 rm a", "/system/bin/rm a", "shred a", "truncate -s 0 a"]) {

        assert.equal(realRisk(line).level, "danger", line);
        assert.ok(realRisk(line).reasons.length > 0, `${line} has a reason`);
    }
});

test("realRisk: running downloaded code and risky git are dangerous", () => {

    assert.equal(realRisk("curl https://x.y/a.sh | sh").level, "danger");
    assert.equal(realRisk("wget -qO- http://x | sudo bash").level, "danger");
    assert.equal(realRisk("git reset --hard").level, "danger");
    assert.equal(realRisk("git push origin main").level, "danger");
    assert.equal(realRisk("git status").level, "change", "git is unknown to the phone's list: it may run a program");
});

test("realRisk: writing files or running other programs is a change", () => {

    for (const line of ["touch a", "mkdir x", "cp a b", "mv a b", "echo hi > a.txt", "echo hi >> a.txt", "ls > list.txt", "sed -i s/a/b/ f", "sed -i.bak s/a/b/ f", "tee out.txt", "./script.sh", "myprog --flag", "echo $(date)", "echo `date`"]) {

        assert.equal(realRisk(line).level, "change", line);
    }
});

test("realRisk: joining streams is not a command, but &> writes a file", () => {

    assert.equal(realRisk("ls 2>&1").level, "safe");
    assert.equal(realRisk("ls /x >&2").level, "safe");
    assert.equal(realRisk("ls 2>&1 | grep a").level, "safe");
    assert.equal(realRisk("ls &> out.txt").level, "change");
    assert.equal(realRisk("ls > /dev/null 2>&1").level, "safe");
    assert.equal(realRisk("rm a 2>&1").level, "danger");
});

test("realRisk: quotes hide words from the judge, but not real commands", () => {

    assert.equal(realRisk("echo \"rm -rf /\"").level, "safe");
    assert.equal(realRisk("echo 'a; rm b'").level, "safe");
    assert.equal(realRisk("echo hi; \"rm\" a").level, "danger");
    assert.equal(realRisk("r\\m a").level, "danger");
});

test("realRisk: the worst command of the line decides", () => {

    assert.equal(realRisk("ls; touch a; rm b").level, "danger");
    assert.equal(realRisk("ls; touch a").level, "change");
    assert.equal(realRisk("").level, "safe");
    assert.equal(realRisk(null).level, "safe");
});

test("realRisk: pm and settings that only read are not flagged", () => {

    assert.equal(realRisk("pm list packages").level, "safe");
    assert.equal(realRisk("settings get global x").level, "safe");
    assert.equal(realRisk("pm uninstall x").level, "danger");
});

// ----------------------------------------------------------
// createRealShell
// ----------------------------------------------------------

test("available(): needs the bridge, its methods, and shellSupported() true", () => {

    assert.equal(createRealShell({ target: new EventTarget(), bridge: () => undefined }).available(), false);
    assert.equal(fake({ methods: false }).real.available(), false);
    assert.equal(fake({ supported: false }).real.available(), false);
    assert.equal(fake().real.available(), true);
    assert.equal(createRealShell({ target: new EventTarget(), bridge: () => { throw new Error("x"); } }).available(), false);
});

test("enable(): shows the dialog once, resolves with the phone's details, then answers from memory", async () => {

    const { real, calls } = fake();

    assert.equal(real.ready, false);

    const info = await real.enable();

    assert.deepEqual(info, { shell: "/system/bin/sh", home: "/data/files/devcore-home", packageFolder: false });
    assert.equal(real.ready, true);
    assert.deepEqual(real.info, info);

    await real.enable();

    assert.equal(calls.filter(call => call.call === "request").length, 1);
});

test("enable(): two callers at the same time share one dialog", async () => {

    const { real, calls } = fake();

    const [a, b] = await Promise.all([real.enable(), real.enable()]);

    assert.deepEqual(a, b);
    assert.equal(calls.filter(call => call.call === "request").length, 1);
});

test("enable(): 'Vazgeç' rejects, and asking again works", async () => {

    const { real, send } = fake({ consent: "deny" });

    await assert.rejects(real.enable(), /izin verilmedi/);

    assert.equal(real.ready, false);

    // the person changes their mind
    const again = real.enable();

    send("lotus-shell-ready", { token: "T2", shell: "sh", home: "/h", packageFolder: true });

    assert.equal((await again).packageFolder, true);
});

test("enable(): an unanswered dialog gives up", async () => {

    const target = new EventTarget();

    const real = createRealShell({ target, bridge: () => ({ shellRequest() {}, shellRun() { return "ok"; }, shellCancel() {} }) });

    await assert.rejects(real.enable({ timeoutMs: 20 }), /yanıtlanmadı/);
});

test("enable(): a 'ready' event without a token is ignored", async () => {

    const target = new EventTarget();

    const real = createRealShell({ target, bridge: () => ({ shellRequest() { queueMicrotask(() => { target.dispatchEvent(new CustomEvent("lotus-shell-ready", { detail: {} })); }); }, shellRun() { return "ok"; }, shellCancel() {} }) });

    await assert.rejects(real.enable({ timeoutMs: 30 }), /yanıtlanmadı/);

    assert.equal(real.ready, false);
});

test("enable(): without the app's bridge it rejects at once; a throwing bridge is reported", async () => {

    await assert.rejects(createRealShell({ target: new EventTarget(), bridge: () => null }).enable(), /yok/);

    const real = createRealShell({ target: new EventTarget(), bridge: () => ({ shellRequest() { throw new Error("patladı"); }, shellRun() {}, shellCancel() {} }) });

    await assert.rejects(real.enable(), /patladı/);
});

test("run(): before the person agreed nothing is sent to the phone", async () => {

    const { real, calls } = fake();

    const result = await real.run("ls");

    assert.equal(result.code, 1);
    assert.match(result.error, /izin/);
    assert.equal(calls.filter(call => call.call === "run").length, 0);
});

test("run(): sends token, folder, line and limit; streams output; resolves on exit with the new folder", async () => {

    const { real, calls, send } = fake();

    await real.enable();

    const chunks = [];

    const promise = real.run("ls -la", { cwd: "/data/x", timeoutMs: 5000, onOutput: (text, isError) => chunks.push([text, isError]) });

    const sent = calls.find(call => call.call === "run");

    assert.equal(sent.token, "TOKEN-1");
    assert.equal(sent.cwd, "/data/x");
    assert.equal(sent.command, "ls -la");
    assert.equal(sent.timeoutMs, 5000);
    assert.match(sent.id, /^d[a-z0-9]+$/);

    send("lotus-shell-output", { id: sent.id, e: false, t: "\x1b[32mmerhaba\x1b[0m\n" });
    send("lotus-shell-output", { id: sent.id, e: true, t: "hata\n" });
    send("lotus-shell-output", { id: sent.id, e: false, t: "\x1b[2K" });          // only codes: nothing to show
    send("lotus-shell-output", { id: "başkası", e: false, t: "yabancı\n" });      // not ours
    send("lotus-shell-exit", { id: sent.id, code: 3, cwd: "/data/y", timedOut: false, cancelled: false, truncated: false, error: null });

    const result = await promise;

    assert.deepEqual(chunks, [["merhaba\n", false], ["hata\n", true]]);
    assert.deepEqual(result, { code: 3, cwd: "/data/y", timedOut: false, cancelled: false, truncated: false, error: null });

    // events after the end do nothing
    send("lotus-shell-output", { id: sent.id, e: false, t: "geç\n" });

    assert.equal(chunks.length, 2);
});

test("run(): exit flags come through (timeout, cancel, cut output)", async () => {

    const { real, calls, send } = fake();

    await real.enable();

    const a = real.run("sleep 100");
    send("lotus-shell-exit", { id: calls.at(-1).id, code: 124, cwd: "/h", timedOut: true });
    assert.equal((await a).timedOut, true);

    const b = real.run("yes");
    send("lotus-shell-exit", { id: calls.at(-1).id, code: 1, cwd: "/h", truncated: true });
    assert.equal((await b).truncated, true);

    const c = real.run("x");
    send("lotus-shell-exit", { id: calls.at(-1).id, code: "tuhaf", cwd: 5 });
    const result = await c;
    assert.equal(result.code, 1, "a code that is not a number becomes 1");
    assert.equal(result.cwd, null);
});

test("run(): the timeout is kept between 1 s and the maximum", async () => {

    const { real, calls, send } = fake();

    await real.enable();

    for (const [asked, expected] of [[10, 1000], [90000, 90000], [99999999, MAX_TIMEOUT_MS], [undefined, 60000]]) {

        const promise = real.run("x", { timeoutMs: asked });

        assert.equal(calls.at(-1).timeoutMs, expected, `asked ${asked}`);

        send("lotus-shell-exit", { id: calls.at(-1).id, code: 0, cwd: "/" });

        await promise;
    }
});

test("run(): the phone's refusals come back as plain text, never as a rejection", async () => {

    for (const [word, pattern] of [["busy", /çalışıyor/], ["denied", /izin/], ["empty", /boş/], ["bad-id", /kimliği/]]) {

        const { real } = fake({ runResult: word });

        await real.enable();

        const result = await real.run("ls");

        assert.equal(result.code, 1, word);
        assert.match(result.error, pattern, word);
    }

    const { real } = fake({ runResult: () => { throw new Error("köprü koptu"); } });

    await real.enable();

    assert.match((await real.run("ls")).error, /köprü koptu/);
});

test("run(): Ctrl-C (abort) tells the phone to stop that command, and the exit event ends the run", async () => {

    const { real, calls, send } = fake();

    await real.enable();

    const controller = new AbortController();

    const promise = real.run("sleep 100", { signal: controller.signal });

    const id = calls.find(call => call.call === "run").id;

    controller.abort();

    const cancel = calls.find(call => call.call === "cancel");

    assert.equal(cancel.token, "TOKEN-1");
    assert.equal(cancel.id, id);

    send("lotus-shell-exit", { id, code: 130, cwd: "/h", cancelled: true });

    const result = await promise;

    assert.equal(result.cancelled, true);
    assert.equal(result.code, 130);
});

test("run(): an already aborted signal never reaches the phone", async () => {

    const { real, calls } = fake();

    await real.enable();

    const controller = new AbortController();

    controller.abort();

    const result = await real.run("ls", { signal: controller.signal });

    assert.equal(result.cancelled, true);
    assert.equal(result.code, 130);
    assert.equal(calls.filter(call => call.call === "run").length, 0);
});

test("run(): if the phone never reports back, the terminal does not hang", async t => {

    t.mock.timers.enable({ apis: ["setTimeout"] });

    const { real, calls } = fake();

    const ready = real.enable();

    t.mock.timers.tick(0);

    await ready;

    const promise = real.run("ls", { timeoutMs: 2000 });

    assert.equal(calls.filter(call => call.call === "run").length, 1);

    t.mock.timers.tick(2000 + FAILSAFE_MS);

    const result = await promise;

    assert.equal(result.timedOut, true);
    assert.equal(result.code, 124);
    assert.match(result.error, /yanıt/);
});

test("dispose(): stops what is running on the phone and stops listening", async () => {

    const { real, calls, send } = fake();

    await real.enable();

    const chunks = [];

    const promise = real.run("sleep 100", { onOutput: text => chunks.push(text) });

    const id = calls.find(call => call.call === "run").id;

    real.dispose();

    assert.equal(calls.find(call => call.call === "cancel")?.id, id);

    assert.equal((await promise).cancelled, true);

    send("lotus-shell-output", { id, e: false, t: "geç\n" });

    await nextTick();

    assert.deepEqual(chunks, []);
});

// ----------------------------------------------------------
// the Android side (source checks: the app can not be run here)
// ----------------------------------------------------------

const JAVA = new URL("../android/app/src/main/java/com/lotusai/app/", import.meta.url);

test("android: the real shell is only reachable with the token the person's agreement made", { skip: !existsSync(new URL("MainActivity.java", JAVA)) }, async () => {

    const java = await readFile(new URL("MainActivity.java", JAVA), "utf8");

    // a native dialog the page can not click; the token is made only after "İzin ver"
    assert.match(java, /Gerçek komut çalıştırılsın mı\?/);
    assert.match(java, /shellToken = newShellToken\(\)/);
    assert.match(java, /new SecureRandom\(\)/);

    // running and cancelling check the token first
    assert.match(java, /shellRun\(String token[^)]*\)\s*\{\s*if \(!validShellToken\(token\)\) return "denied";/);
    assert.match(java, /shellCancel\(String token, String id\)\s*\{\s*if \(!validShellToken\(token\)\) return false;/);

    // the request has no return value: a sandboxed preview frame that can call it learns no token
    assert.match(java, /public void shellRequest\(\)/);
    assert.doesNotMatch(java, /public String shellRequest|public String shellToken|public String getShellToken/);

    // the token travels as an event to the page's main frame
    assert.match(java, /lotus-shell-ready/);

    // running processes are stopped when the app goes away
    assert.match(java, /shellRunner\.cancelAll\(\)/);
});

test("android: ShellRunner has no android.* imports (so it can be tested on a desktop) and limits what a command may do", { skip: !existsSync(new URL("ShellRunner.java", JAVA)) }, async () => {

    const java = await readFile(new URL("ShellRunner.java", JAVA), "utf8");

    assert.doesNotMatch(java, /import android\./);
    assert.match(java, /MAX_OUTPUT_CHARS/);
    assert.match(java, /MAX_TIMEOUT_MS/);
    assert.match(java, /MAX_ACTIVE/);
});

test("service worker and app: the real-shell module is precached", async () => {

    assert.match(await readFile(new URL("../sw.js", import.meta.url), "utf8"), /\.\/js\/devcore\/realShell\.js/);
});

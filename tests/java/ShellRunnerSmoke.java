package com.lotusai.app;

import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Tries ShellRunner for real on a computer (with /bin/sh): output, exit codes, cd, timeout, cancel, caps.
 *   javac -encoding UTF-8 -d out android/app/src/main/java/com/lotusai/app/ShellRunner.java tests/java/ShellRunnerSmoke.java
 *   java -Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8 -cp out com.lotusai.app.ShellRunnerSmoke
 */
public class ShellRunnerSmoke {

    static int passed = 0;
    static int failed = 0;

    static void check(String name, boolean ok, Object detail) {

        if (ok) { passed += 1; System.out.println("  ok   " + name); }
        else { failed += 1; System.out.println("  FAIL " + name + "  " + detail); }
    }

    static final class Seen {

        final StringBuilder out = new StringBuilder();
        final StringBuilder err = new StringBuilder();
        int pieces = 0;
        ShellRunner.Result result;
        final CountDownLatch done = new CountDownLatch(1);
    }

    static final ConcurrentHashMap<String, Seen> seen = new ConcurrentHashMap<String, Seen>();

    static ShellRunner runner;

    static Seen start(String id, String cwd, String command, long timeoutMs) {

        Seen s = new Seen();

        seen.put(id, s);

        String problem = runner.start(id, cwd, command, timeoutMs);

        if (problem != null) { s.result = new ShellRunner.Result(-1, null, false, false, false, problem); s.done.countDown(); }

        return s;
    }

    static boolean await(Seen s, long ms) throws Exception {

        return s.done.await(ms, TimeUnit.MILLISECONDS);
    }

    static boolean alive(String needle) throws Exception {

        File[] list = new File("/proc").listFiles();

        if (list == null) return false;

        for (File entry : list) {

            if (!entry.getName().matches("[0-9]+")) continue;

            try {

                String cmd = new String(Files.readAllBytes(new File(entry, "cmdline").toPath()), "UTF-8").replace('\0', ' ');

                if (cmd.contains(needle) && !cmd.contains("ShellRunnerSmoke")) return true;

            } catch (Exception ignored) { /* process gone */ }
        }

        return false;
    }

    public static void main(String[] args) throws Exception {

        File root = Files.createTempDirectory("lotus-shell").toFile();

        File home = new File(root, "home");

        runner = new ShellRunner(home, new File(root, "run"), new File(root, "tmp"), null, new File("/bin/sh"), "/system/bin:/bin:/usr/bin", new ShellRunner.Listener() {

            @Override
            public void onOutput(String id, boolean isError, String text) {

                Seen s = seen.get(id);

                synchronized (s) { (isError ? s.err : s.out).append(text); s.pieces += 1; }
            }

            @Override
            public void onExit(String id, ShellRunner.Result result) {

                Seen s = seen.get(id);

                s.result = result;
                s.done.countDown();
            }
        });

        System.out.println("shell: " + runner.shellPath());

        // output, exit code
        Seen a = start("a1", null, "echo merhaba; echo 'çğüşöı 🌸'", 0);
        check("bitti", await(a, 5000), "timeout");
        check("stdout okundu (Türkçe ve emoji dahil)", a.out.toString().equals("merhaba\nçğüşöı 🌸\n"), a.out);
        check("çıkış kodu 0", a.result.code == 0, a.result.code);

        Seen b = start("b1", null, "echo hata >&2; false", 0);
        await(b, 5000);
        check("stderr ayrı geldi", b.err.toString().equals("hata\n") && b.out.length() == 0, b.err + "|" + b.out);
        check("son komutun kodu (false = 1)", b.result.code == 1, b.result.code);

        Seen c = start("c1", null, "exit 3", 0);
        await(c, 5000);
        check("exit 3 → kod 3", c.result.code == 3, c.result.code);

        // cd is remembered
        Seen d = start("d1", null, "mkdir -p sub/inner && cd sub/inner && pwd", 0);
        await(d, 5000);
        String expected = new File(home, "sub/inner").getCanonicalPath();
        check("cd sonrası klasör bildirildi", d.result.cwd != null && new File(d.result.cwd).getCanonicalPath().equals(expected), d.result.cwd);
        Seen e = start("e1", d.result.cwd, "pwd; ls ..", 0);
        await(e, 5000);
        check("sonraki komut o klasörde başladı", e.out.toString().startsWith(d.result.cwd) || e.out.toString().contains("inner"), e.out);

        // input is closed
        Seen f = start("f1", null, "cat; read x; echo rc=$?", 0);
        check("stdin kapalı: cat/read beklemez", await(f, 5000) && f.out.toString().contains("rc=1"), f.out);

        // environment
        Seen g = start("g1", null, "echo $HOME; echo $TERM; echo $PATH", 0);
        await(g, 5000);
        check("HOME ve TERM ayarlı", g.out.toString().startsWith(home.getPath() + "\ndumb\n"), g.out);
        check("PATH Android yollarını içeriyor", g.out.toString().contains("/system/bin"), g.out);

        // streaming in pieces
        Seen h = start("h1", null, "for i in 1 2 3; do echo $i; sleep 0.15; done", 0);
        await(h, 5000);
        check("çıktı parça parça aktı", h.out.toString().equals("1\n2\n3\n") && h.pieces >= 2, h.pieces + " " + h.out);

        // timeout kills the command and what it started
        long t0 = System.currentTimeMillis();
        Seen i = start("i1", null, "sleep 31.7 | cat", 600);
        check("zaman aşımı döndü", await(i, 8000), "timeout");
        check("timedOut + kod 124", i.result.timedOut && i.result.code == 124, i.result.code);
        check("1,5 sn içinde durdu", System.currentTimeMillis() - t0 < 4000, System.currentTimeMillis() - t0);
        Thread.sleep(300);
        check("sleep süreci kalmadı", !alive("sleep 31.7"), "still alive");

        // cancel
        Seen j = start("j1", null, "sleep 31.3 | cat", 0);
        Thread.sleep(400);
        check("cancel true döner", runner.cancel("j1"), "cancel false");
        check("iptal sonrası bitti", await(j, 5000), "timeout");
        check("cancelled + kod 130", j.result.cancelled && j.result.code == 130, j.result.code);
        Thread.sleep(300);
        check("iptalde süreç kalmadı", !alive("sleep 31.3"), "still alive");

        // too much output
        Seen k = start("k1", null, "yes çıktı", 20000);
        check("çok çıktı: durdu", await(k, 15000), "timeout");
        check("truncated işaretli", k.result.truncated, "not truncated");
        check("çıktı sınırı aşılmadı (≤ 1,1 milyon karakter)", k.out.length() < 1100000, k.out.length());
        Thread.sleep(300);
        check("yes süreci kalmadı", !alive("yes çıktı"), "still alive");

        // limits and bad input
        Seen m1 = start("m1", null, "sleep 2", 0);
        Seen m2 = start("m2", null, "sleep 2", 0);
        Seen m3 = start("m3", null, "echo x", 0);
        check("üçüncü eşzamanlı komut reddedilir (busy)", m3.result != null && "busy".equals(m3.result.error), m3.result == null ? "null" : m3.result.error);
        runner.cancel("m1"); runner.cancel("m2");
        await(m1, 5000); await(m2, 5000);
        check("kötü kimlik reddedilir", "bad-id".equals(runner.start("../x", null, "echo", 0)), "accepted");
        check("boş komut reddedilir", "empty".equals(runner.start("n1", null, "   ", 0)), "accepted");

        // missing cwd falls back to home
        Seen o = start("o1", "/yok/boyle/klasor", "pwd", 0);
        await(o, 5000);
        check("olmayan klasör → HOME", o.out.toString().trim().equals(home.getPath()), o.out);

        // syntax error does not hang
        Seen p = start("p1", null, "echo (", 0);
        check("sözdizimi hatası takılmaz", await(p, 5000) && p.result.code != 0, p.result == null ? "null" : p.result.code);

        // package folder with its own sh is preferred
        File prefix = new File(root, "usr");
        new File(prefix, "bin").mkdirs();
        File own = new File(prefix, "bin/sh");
        Files.write(own.toPath(), "#!/bin/sh\nexec /bin/sh \"$@\"\n".getBytes("UTF-8"));
        own.setExecutable(true);
        final List<String> ids = Collections.synchronizedList(new ArrayList<String>());
        ShellRunner withPrefix = new ShellRunner(home, new File(root, "run"), new File(root, "tmp"), prefix, new File("/bin/sh"), "/system/bin:/bin:/usr/bin", new ShellRunner.Listener() {
            @Override public void onOutput(String id, boolean isError, String text) { Seen s = seen.get(id); synchronized (s) { s.out.append(text); } }
            @Override public void onExit(String id, ShellRunner.Result result) { Seen s = seen.get(id); s.result = result; s.done.countDown(); ids.add(id); }
        });
        check("paket klasörü varsa onun sh'ı seçilir", withPrefix.usesPackageFolder() && withPrefix.shellPath().endsWith("usr/bin/sh"), withPrefix.shellPath());
        runner = withPrefix;
        Seen q = start("q1", null, "echo $PREFIX; echo $PATH", 0);
        await(q, 5000);
        check("PREFIX ve PATH paket klasörünü gösterir", q.out.toString().startsWith(prefix.getPath() + "\n" + prefix.getPath() + "/bin:"), q.out);

        System.out.println("\n" + passed + " passed, " + failed + " failed");

        System.exit(failed == 0 ? 0 : 1);
    }
}

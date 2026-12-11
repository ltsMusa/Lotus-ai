package com.lotusai.app;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * Lotus DevCore "Gerçek Mod": runs one shell command for real, as this app, and streams what it prints.
 *
 * Plain Java on purpose (no android.* classes) so it can be tried on a computer
 * (tests/java/ShellRunnerSmoke.java). MainActivity wraps it: it checks the page's token,
 * asks the person for consent and passes the output on to the page.
 *
 * What it is — and is not:
 *  - Each command is its own `sh -c` (no terminal, no keyboard input: stdin is closed at once, so
 *    vim / top / ssh prompts do not work). `cd` is remembered between commands, variables are not.
 *  - It is the phone's own shell (/system/bin/sh + toybox), unless a Termux-style package folder
 *    (usr/bin/sh) was put in the app's files folder — then that is used.
 *  - It can touch what this app can touch, nothing more (no root, no other apps' data).
 */
final class ShellRunner {

    interface Listener {

        /** Some of what the command printed (already merged into larger pieces). */
        void onOutput(String id, boolean isError, String text);

        /** The command is over (or could not start). */
        void onExit(String id, Result result);
    }

    static final class Result {

        final int code;
        final String cwd;          // where the shell ended up (after cd); null when unknown
        final boolean timedOut;
        final boolean cancelled;
        final boolean truncated;   // too much output: the command was stopped
        final String error;        // could not start: the reason, else null

        Result(int code, String cwd, boolean timedOut, boolean cancelled, boolean truncated, String error) {

            this.code = code;
            this.cwd = cwd;
            this.timedOut = timedOut;
            this.cancelled = cancelled;
            this.truncated = truncated;
            this.error = error;
        }
    }

    static final int MAX_OUTPUT_CHARS = 1000000;
    static final long DEFAULT_TIMEOUT_MS = 60000L;
    static final long MAX_TIMEOUT_MS = 600000L;
    static final int MAX_ACTIVE = 2;
    private static final long FLUSH_EVERY_MS = 40L;
    private static final int FLUSH_AT_CHARS = 8192;
    private static final Pattern SAFE_ID = Pattern.compile("[A-Za-z0-9_-]{1,40}");

    private final File shell;
    private final File home;
    private final File runDir;
    private final File tmpDir;
    private final File prefix;          // null, or a Termux-style folder that has bin/sh
    private final String systemPath;
    private final Listener listener;

    private final Map<String, Run> active = new ConcurrentHashMap<String, Run>();

    private final ExecutorService pool = Executors.newCachedThreadPool(new ThreadFactory() {

        @Override
        public Thread newThread(Runnable runnable) {

            Thread thread = new Thread(runnable, "lotus-shell");

            thread.setDaemon(true);

            return thread;
        }
    });

    private final ScheduledExecutorService timer = Executors.newScheduledThreadPool(1, new ThreadFactory() {

        @Override
        public Thread newThread(Runnable runnable) {

            Thread thread = new Thread(runnable, "lotus-shell-timer");

            thread.setDaemon(true);

            return thread;
        }
    });

    /**
     * @param systemShell the phone's shell (/system/bin/sh)
     * @param systemPath  where its programs are (null = Android's /system/bin:/system/xbin)
     */
    ShellRunner(File home, File runDir, File tmpDir, File prefix, File systemShell, String systemPath, Listener listener) {

        this.systemPath = systemPath == null ? "/system/bin:/system/xbin" : systemPath;
        this.home = home;
        this.runDir = runDir;
        this.tmpDir = tmpDir;
        this.listener = listener;

        File own = prefix == null ? null : new File(prefix, "bin/sh");

        if (own != null && own.isFile() && own.canExecute()) {

            this.prefix = prefix;
            this.shell = own;

        } else {

            this.prefix = null;
            this.shell = systemShell;
        }

        home.mkdirs();
        runDir.mkdirs();
        tmpDir.mkdirs();
    }

    /** What the person is talking to ("/system/bin/sh" or the package folder's sh). */
    String shellPath() {

        return shell.getPath();
    }

    boolean usesPackageFolder() {

        return prefix != null;
    }

    File home() {

        return home;
    }

    boolean isRunning(String id) {

        return active.containsKey(id);
    }

    /**
     * Starts a command. Returns null when it started, or why it did not (the listener is not called then).
     * The result always arrives through Listener.onExit afterwards.
     */
    String start(final String id, String cwd, final String command, long timeoutMs) {

        if (id == null || !SAFE_ID.matcher(id).matches()) return "bad-id";

        if (command == null || command.trim().length() == 0) return "empty";

        if (command.length() > 100000) return "too-long";

        if (active.size() >= MAX_ACTIVE) return "busy";

        if (active.containsKey(id)) return "busy";

        File dir = cwd == null || cwd.length() == 0 ? home : new File(cwd);

        if (!dir.isDirectory()) dir = home;

        long limit = timeoutMs <= 0 ? DEFAULT_TIMEOUT_MS : Math.min(timeoutMs, MAX_TIMEOUT_MS);

        final Run run = new Run(id, dir, command, limit);

        active.put(id, run);

        pool.execute(new Runnable() {

            @Override
            public void run() {

                execute(run);
            }
        });

        return null;
    }

    /** Stops a command (and what it started). The result says cancelled. */
    boolean cancel(String id) {

        Run run = active.get(id);

        if (run == null) return false;

        run.cancelled = true;

        kill(run);

        return true;
    }

    void cancelAll() {

        for (Run run : new ArrayList<Run>(active.values())) {

            run.cancelled = true;

            kill(run);
        }
    }

    // ------------------------------------------------------

    private static final class Run {

        final String id;
        final File cwd;
        final String command;
        final long timeoutMs;

        volatile Process process;
        volatile boolean cancelled;
        volatile boolean timedOut;
        volatile boolean truncated;

        final StringBuilder out = new StringBuilder();
        final StringBuilder err = new StringBuilder();
        long lastFlush = System.currentTimeMillis();
        int total = 0;

        Run(String id, File cwd, String command, long timeoutMs) {

            this.id = id;
            this.cwd = cwd;
            this.command = command;
            this.timeoutMs = timeoutMs;
        }
    }

    private void execute(final Run run) {

        final String base = new File(runDir, run.id).getPath();

        ScheduledFuture<?> watchdog = null;
        ScheduledFuture<?> flusher = null;

        int code = -1;
        String error = null;
        String endCwd = null;

        try {

            // The script remembers its own process id (to stop the whole tree) and, when the command
            // reaches the end, its exit code and the folder it ended in.
            String script =
                "echo $$ > \"$LOTUS_RUN.pid\"\n"
                + "cd \"$LOTUS_CWD\" 2>/dev/null || cd \"$HOME\"\n"
                + run.command + "\n"
                + "__lotus_rc=$?\n"
                + "echo \"$__lotus_rc\" > \"$LOTUS_RUN.rc\"\n"
                + "pwd > \"$LOTUS_RUN.cwd\"\n";

            ProcessBuilder builder = new ProcessBuilder(shell.getPath(), "-c", script);

            builder.directory(home);

            Map<String, String> env = builder.environment();

            env.put("HOME", home.getPath());
            env.put("TMPDIR", tmpDir.getPath());
            env.put("TERM", "dumb");
            env.put("LANG", "C.UTF-8");
            env.put("LOTUS_CWD", run.cwd.getPath());
            env.put("LOTUS_RUN", base);

            String path = systemPath;

            if (prefix != null) {

                env.put("PREFIX", prefix.getPath());
                env.put("LD_LIBRARY_PATH", new File(prefix, "lib").getPath());

                path = new File(prefix, "bin").getPath() + ":" + path;
            }

            env.put("PATH", path);

            final Process process = builder.start();

            run.process = process;

            try {

                process.getOutputStream().close();   // nothing to type: reading input ends at once

            } catch (IOException ignored) {
                // already closed
            }

            Thread outReader = reader(run, process.getInputStream(), false);
            Thread errReader = reader(run, process.getErrorStream(), true);

            outReader.start();
            errReader.start();

            watchdog = timer.schedule(new Runnable() {

                @Override
                public void run() {

                    run.timedOut = true;

                    kill(run);
                }
            }, run.timeoutMs, TimeUnit.MILLISECONDS);

            flusher = timer.scheduleWithFixedDelay(new Runnable() {

                @Override
                public void run() {

                    flush(run, false);
                }
            }, FLUSH_EVERY_MS, FLUSH_EVERY_MS, TimeUnit.MILLISECONDS);

            code = process.waitFor();

            // A background job may keep the pipes open; do not wait for it for long.
            outReader.join(1500);
            errReader.join(1500);

            if (run.cancelled || run.timedOut || run.truncated) {

                // killed: the exit code of the shell says "killed", not what the command meant
                code = run.timedOut ? 124 : (run.cancelled ? 130 : code);
            }

            String rc = readFirstLine(new File(base + ".rc"));

            if (rc != null && !run.cancelled && !run.timedOut) {

                try {

                    code = Integer.parseInt(rc.trim());

                } catch (NumberFormatException ignored) {
                    // keep the process exit code
                }
            }

            String reported = readFirstLine(new File(base + ".cwd"));

            if (reported != null && new File(reported.trim()).isDirectory()) endCwd = reported.trim();

        } catch (Throwable problem) {

            error = String.valueOf(problem.getMessage() == null ? problem.getClass().getSimpleName() : problem.getMessage());

        } finally {

            if (watchdog != null) watchdog.cancel(false);
            if (flusher != null) flusher.cancel(false);

            // A command that was stopped must not leave anything behind. (One that ended by itself
            // is left alone: its process id may already belong to somebody else.)
            if (run.process != null && (run.cancelled || run.timedOut || run.truncated)) kill(run);

            flush(run, true);

            new File(base + ".pid").delete();
            new File(base + ".rc").delete();
            new File(base + ".cwd").delete();

            active.remove(run.id);

            listener.onExit(run.id, new Result(code, endCwd, run.timedOut, run.cancelled, run.truncated, error));
        }
    }

    private Thread reader(final Run run, final InputStream stream, final boolean isError) {

        Thread thread = new Thread(new Runnable() {

            @Override
            public void run() {

                char[] buffer = new char[4096];

                try {

                    BufferedReader in = new BufferedReader(new InputStreamReader(stream, "UTF-8"));

                    int read;

                    while ((read = in.read(buffer)) != -1) {

                        boolean full;

                        synchronized (run) {

                            run.total += read;

                            if (run.total > MAX_OUTPUT_CHARS) {

                                if (!run.truncated) {

                                    run.truncated = true;

                                    (isError ? run.err : run.out).append("\n[çıktı çok uzun: komut durduruldu]\n");
                                }

                                full = true;

                            } else {

                                (isError ? run.err : run.out).append(buffer, 0, read);

                                full = false;
                            }
                        }

                        if (full) {

                            kill(run);

                            break;
                        }

                        boolean big;

                        synchronized (run) {

                            big = run.out.length() + run.err.length() >= FLUSH_AT_CHARS;
                        }

                        if (big) flush(run, false);
                    }

                } catch (IOException ignored) {
                    // the pipe closed (the command was stopped)
                }
            }
        }, "lotus-shell-read");

        thread.setDaemon(true);

        return thread;
    }

    private void flush(Run run, boolean last) {

        String out;
        String err;

        synchronized (run) {

            if (run.out.length() == 0 && run.err.length() == 0) return;

            out = run.out.toString();
            err = run.err.toString();

            run.out.setLength(0);
            run.err.setLength(0);

            run.lastFlush = System.currentTimeMillis();
        }

        if (out.length() > 0) listener.onOutput(run.id, false, out);
        if (err.length() > 0) listener.onOutput(run.id, true, err);
    }

    // ---------- stopping a command and everything it started ----------

    private void kill(Run run) {

        Process process = run.process;

        String pidText = readFirstLine(new File(new File(runDir, run.id).getPath() + ".pid"));

        List<Integer> pids = new ArrayList<Integer>();

        if (pidText != null) {

            try {

                int root = Integer.parseInt(pidText.trim());

                pids.addAll(descendants(root));
                pids.add(Integer.valueOf(root));

            } catch (NumberFormatException ignored) {
                // no usable id
            }
        }

        if (!pids.isEmpty()) signal(pids);

        if (process != null) process.destroy();
    }

    /** All processes below `root` (children, their children…), found through /proc. */
    static List<Integer> descendants(int root) {

        Map<Integer, List<Integer>> children = new HashMap<Integer, List<Integer>>();

        File[] entries = new File("/proc").listFiles();

        if (entries != null) {

            for (File entry : entries) {

                String name = entry.getName();

                if (!name.matches("[0-9]+")) continue;

                String stat = readFirstLine(new File(entry, "stat"));

                if (stat == null) continue;

                // "pid (name with spaces) S ppid ..." — the name may contain ')' and spaces
                int close = stat.lastIndexOf(')');

                if (close < 0) continue;

                String[] fields = stat.substring(close + 1).trim().split("\\s+");

                if (fields.length < 2) continue;

                try {

                    int pid = Integer.parseInt(name);
                    int parent = Integer.parseInt(fields[1]);

                    List<Integer> list = children.get(Integer.valueOf(parent));

                    if (list == null) {

                        list = new ArrayList<Integer>();

                        children.put(Integer.valueOf(parent), list);
                    }

                    list.add(Integer.valueOf(pid));

                } catch (NumberFormatException ignored) {
                    // not a process line
                }
            }
        }

        List<Integer> found = new ArrayList<Integer>();
        List<Integer> queue = new ArrayList<Integer>();

        queue.add(Integer.valueOf(root));

        for (int i = 0; i < queue.size() && found.size() < 500; i += 1) {

            List<Integer> below = children.get(queue.get(i));

            if (below == null) continue;

            for (Integer pid : below) {

                if (!found.contains(pid)) {

                    found.add(pid);
                    queue.add(pid);
                }
            }
        }

        return found;
    }

    private void signal(List<Integer> pids) {

        StringBuilder command = new StringBuilder("kill -9");

        for (Integer pid : pids) command.append(' ').append(pid.intValue());

        command.append(" 2>/dev/null");

        try {

            new ProcessBuilder(shell.getPath(), "-c", command.toString()).start().waitFor();

        } catch (Throwable ignored) {
            // the processes may be gone already
        }
    }

    static String readFirstLine(File file) {

        if (!file.isFile()) return null;

        BufferedReader in = null;

        try {

            in = new BufferedReader(new FileReader(file));

            return in.readLine();

        } catch (IOException ignored) {

            return null;

        } finally {

            if (in != null) {

                try {

                    in.close();

                } catch (IOException ignored) {
                    // nothing to do
                }
            }
        }
    }
}

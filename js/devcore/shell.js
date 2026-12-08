/**
 * ==========================================================
 * Lotus AI - DevCore: kabuk (shell)
 * ==========================================================
 * Reads a line the way a person expects a shell to:
 *
 *   quotes  'a b'  "a $VAR"  \\ escapes        variables  $HOME ${X:-yok} $?
 *   $(cmd)  and `cmd`  command substitution    ~ and *.js ?.txt [a-c]* {a,b} {1..3}
 *   |  >  >>  <  2>  2>&1     pipes and redirects
 *   ;  &&  ||                                   several commands on one line
 *   NAME=value  and  alias                      variables and short names
 *
 * `tokenize` → `parse` → `Shell.run`. Everything but the commands themselves lives here, and it
 * is pure (no DOM): the commands (js/devcore/commands.js) are handed in, the terminal (UI) only
 * receives output through the `out` / `err` sinks.
 *
 * What it does NOT do on purpose: `for`/`while`/`if`, functions, background jobs (&), here-docs.
 * ==========================================================
 */

import { VFSError, normalizePath, HOME, hasGlob } from "./vfs.js";

export class ShellError extends Error {

    constructor(message) {

        super(message);

        this.name = "ShellError";
    }
}

// ----------------------------------------------------------
// 1) Tokens
// ----------------------------------------------------------

const OPERATORS = ["2>&1", "2>>", "&&", "||", ">>", "2>", "|", ";", ">", "<", "&"];

const STOPS = new Set([" ", "\t", "\n", "|", ";", "&", "<", ">"]);

/** Reads `$( … )` starting after the "(" and returns [command, indexAfter]. */
function readSubstitution(line, start) {

    let depth = 1;

    let i = start;

    while (i < line.length) {

        const char = line[i];

        if (char === "'") {

            const end = line.indexOf("'", i + 1);

            if (end === -1) break;

            i = end + 1;

            continue;
        }

        if (char === '"') {

            i += 1;

            while (i < line.length && line[i] !== '"') i += line[i] === "\\" ? 2 : 1;

            i += 1;

            continue;
        }

        if (char === "\\") { i += 2; continue; }

        if (char === "(") depth += 1;

        if (char === ")") {

            depth -= 1;

            if (depth === 0) return [line.slice(start, i), i + 1];
        }

        i += 1;
    }

    throw new ShellError("Kapanmamış $( … ) ifadesi");
}

function readBacktick(line, start) {

    let i = start;

    while (i < line.length && line[i] !== "`") i += line[i] === "\\" ? 2 : 1;

    if (i >= line.length) throw new ShellError("Kapanmamış ` işareti");

    return [line.slice(start, i).replace(/\\`/g, "`"), i + 1];
}

/**
 * line → [{type:"word", parts:[{k:"lit"|"exp"|"sub", text|cmd, q}]} | {type:"op", op}]
 *   lit  text that is taken as it is (single quotes, escaped characters)
 *   exp  text in which $VARIABLES are expanded (q 0: unquoted → also ~ globs and splitting; q 2: in "double quotes")
 *   sub  a command substitution (its output)
 */
export function tokenize(line) {

    const tokens = [];

    const text = String(line ?? "");

    let i = 0;

    while (i < text.length) {

        const char = text[i];

        if (char === " " || char === "\t" || char === "\n") { i += 1; continue; }

        if (char === "#") break;

        const op = OPERATORS.find(candidate => text.startsWith(candidate, i));

        if (op) { tokens.push({ type: "op", op }); i += op.length; continue; }

        const parts = [];

        let buffer = "";

        const flush = () => { if (buffer) { parts.push({ k: "exp", text: buffer, q: 0 }); buffer = ""; } };

        while (i < text.length && !STOPS.has(text[i])) {

            const current = text[i];

            if (current === "'") {

                flush();

                const end = text.indexOf("'", i + 1);

                if (end === -1) throw new ShellError("Kapanmamış tek tırnak (')");

                parts.push({ k: "lit", text: text.slice(i + 1, end), q: 1 });

                i = end + 1;

            } else if (current === '"') {

                flush();

                i += 1;

                let chunk = "";

                const flushDouble = () => { if (chunk) { parts.push({ k: "exp", text: chunk, q: 2 }); chunk = ""; } };

                let closed = false;

                while (i < text.length) {

                    const inner = text[i];

                    if (inner === '"') { closed = true; i += 1; break; }

                    if (inner === "\\" && '"\\$`'.includes(text[i + 1] ?? "")) {

                        flushDouble();

                        parts.push({ k: "lit", text: text[i + 1], q: 2 });

                        i += 2;

                    } else if (inner === "$" && text[i + 1] === "(") {

                        flushDouble();

                        const [cmd, next] = readSubstitution(text, i + 2);

                        parts.push({ k: "sub", cmd, q: 2 });

                        i = next;

                    } else if (inner === "`") {

                        flushDouble();

                        const [cmd, next] = readBacktick(text, i + 1);

                        parts.push({ k: "sub", cmd, q: 2 });

                        i = next;

                    } else { chunk += inner; i += 1; }
                }

                if (!closed) throw new ShellError('Kapanmamış çift tırnak (")');

                flushDouble();

                // "" must still be an (empty) argument
                if (!parts.length || parts.at(-1).q !== 2) parts.push({ k: "lit", text: "", q: 2 });

            } else if (current === "\\") {

                flush();

                if (i + 1 < text.length) parts.push({ k: "lit", text: text[i + 1], q: 1 });

                else parts.push({ k: "lit", text: "\\", q: 1 });

                i += 2;

            } else if (current === "$" && text[i + 1] === "(") {

                flush();

                const [cmd, next] = readSubstitution(text, i + 2);

                parts.push({ k: "sub", cmd, q: 0 });

                i = next;

            } else if (current === "`") {

                flush();

                const [cmd, next] = readBacktick(text, i + 1);

                parts.push({ k: "sub", cmd, q: 0 });

                i = next;

            } else { buffer += current; i += 1; }
        }

        flush();

        tokens.push({ type: "word", parts });
    }

    return tokens;
}

// ----------------------------------------------------------
// 2) Tree
// ----------------------------------------------------------

const REDIRECTS = new Set([">", ">>", "<", "2>", "2>>", "2>&1"]);

/**
 * tokens → { items: [{ chain: { first, rest: [{op, pipeline}] } }] }
 * pipeline = { cmds: [{ words, redirs: [{op, target}] }] }
 */
export function parse(tokens) {

    let at = 0;

    const peek = () => tokens[at];

    const isOp = (token, ...ops) => token?.type === "op" && ops.includes(token.op);

    function parseCommand() {

        const words = [];

        const redirs = [];

        while (at < tokens.length) {

            const token = peek();

            if (token.type === "word") { words.push(token); at += 1; continue; }

            if (!REDIRECTS.has(token.op)) break;

            at += 1;

            if (token.op === "2>&1") { redirs.push({ op: "2>&1", target: null }); continue; }

            const target = peek();

            if (target?.type !== "word") throw new ShellError(`'${token.op}' işaretinden sonra bir dosya adı gerek`);

            at += 1;

            redirs.push({ op: token.op, target });
        }

        if (!words.length && !redirs.length) throw new ShellError("Komut eksik");

        return { words, redirs };
    }

    function parsePipeline() {

        const cmds = [parseCommand()];

        while (isOp(peek(), "|")) { at += 1; cmds.push(parseCommand()); }

        return { cmds };
    }

    function parseChain() {

        const first = parsePipeline();

        const rest = [];

        while (isOp(peek(), "&&", "||")) {

            const op = peek().op;

            at += 1;

            rest.push({ op, pipeline: parsePipeline() });
        }

        return { first, rest };
    }

    const items = [];

    while (at < tokens.length) {

        if (isOp(peek(), ";")) { at += 1; continue; }

        items.push({ chain: parseChain() });

        const next = peek();

        if (!next) break;

        if (isOp(next, ";")) { at += 1; continue; }

        if (isOp(next, "&")) throw new ShellError("Arka planda çalıştırma (&) yok; komutu tek tek çalıştır");

        throw new ShellError(`Beklenmeyen '${next.op ?? "?"}'`);
    }

    return { items };
}

export const parseLine = line => parse(tokenize(line));

const partText = part => (part.k === "sub" ? `$(${part.cmd})` : part.text);

const wordText = word => word.parts.map(partText).join("");

/**
 * A look at a line WITHOUT running it: the commands, their words as typed and the redirects.
 * Used for labels, risk and "does this change anything". `error` holds a syntax error's message.
 */
export function describe(line) {

    try {

        const tree = parseLine(line);

        const commands = [];

        for (const { chain } of tree.items) {

            for (const pipeline of [chain.first, ...chain.rest.map(item => item.pipeline)]) {

                for (const cmd of pipeline.cmds) {

                    const words = cmd.words.map(wordText);

                    const assigns = [];

                    while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) assigns.push(words.shift());

                    commands.push({
                        name: words[0] ?? "",
                        args: words.slice(1),
                        assigns,
                        redirs: cmd.redirs.map(redir => ({ op: redir.op, target: redir.target ? wordText(redir.target) : "" })),
                        piped: pipeline.cmds.length > 1
                    });
                }
            }
        }

        return { commands, error: null, operators: chainOperators(tree) };

    } catch (error) {

        if (error instanceof ShellError) return { commands: [], error: error.message, operators: [] };

        throw error;
    }
}

function chainOperators(tree) {

    const ops = [];

    for (const { chain } of tree.items) {

        if (chain.first.cmds.length > 1) ops.push("|");

        for (const item of chain.rest) { ops.push(item.op); if (item.pipeline.cmds.length > 1) ops.push("|"); }
    }

    return ops;
}

// ----------------------------------------------------------
// 3) Expansion
// ----------------------------------------------------------

/** $NAME ${NAME} ${NAME:-fallback} $? */
export function expandVariables(text, env, status = 0) {

    return text.replace(/\$(\?|\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|[A-Za-z_][A-Za-z0-9_]*)/g, (match, name, braced, fallback) => {

        if (name === "?") return String(status);

        const key = braced ?? name;

        const value = env[key];

        if (value === undefined || value === "") return fallback ?? "";

        return String(value);
    });
}

/** {a,b,c} and {1..5} / {a..e} → several strings (not nested inside each other). */
export function expandBraces(text) {

    const open = text.indexOf("{");

    if (open === -1) return [text];

    let depth = 0;

    let close = -1;

    for (let i = open; i < text.length; i += 1) {

        if (text[i] === "{") depth += 1;

        if (text[i] === "}") { depth -= 1; if (depth === 0) { close = i; break; } }
    }

    if (close === -1) return [text];

    const inner = text.slice(open + 1, close);

    const head = text.slice(0, open);

    const tail = text.slice(close + 1);

    let options = null;

    const range = inner.match(/^(-?\d+)\.\.(-?\d+)$/) ?? inner.match(/^([a-zA-Z])\.\.([a-zA-Z])$/);

    if (range) {

        const numeric = /\d/.test(range[1]);

        const a = numeric ? Number(range[1]) : range[1].charCodeAt(0);

        const b = numeric ? Number(range[2]) : range[2].charCodeAt(0);

        options = [];

        for (let n = a; a <= b ? n <= b : n >= b; n += a <= b ? 1 : -1) {

            options.push(numeric ? String(n) : String.fromCharCode(n));

            if (options.length > 500) break;
        }

    } else {

        // split on top-level commas
        const pieces = [];

        let level = 0;

        let last = 0;

        for (let i = 0; i < inner.length; i += 1) {

            if (inner[i] === "{") level += 1;
            else if (inner[i] === "}") level -= 1;
            else if (inner[i] === "," && level === 0) { pieces.push(inner.slice(last, i)); last = i + 1; }
        }

        pieces.push(inner.slice(last));

        if (pieces.length > 1) options = pieces;
    }

    if (!options) {

        // not a brace list: keep the "{...}" and look for another one after it
        return expandBraces(tail).map(rest => `${head}{${inner}}${rest}`);
    }

    const out = [];

    for (const option of options) for (const expanded of expandBraces(`${head}${option}${tail}`)) out.push(expanded);

    return out.slice(0, 500);
}

// ----------------------------------------------------------
// 4) Streams
// ----------------------------------------------------------

/**
 * Where a command writes. Attached to the terminal it passes everything on at once; a pipe or a
 * capture keeps it (`text()`), and a redirect writes `text()` to a file.
 * `card()` is for results that need buttons (AI answers): only the terminal shows them.
 */
export class Stream {

    constructor(sink = null) {

        this.sink = sink;
        this.parts = [];
    }

    write(text, kind = "out") {

        if (text === "" || text === undefined || text === null) return;

        const value = String(text);

        if (this.sink) this.sink.write(value, kind);
        else this.parts.push(value);
    }

    line(text = "", kind = "out") { this.write(`${text}\n`, kind); }

    card(type, data) { if (this.sink?.card) this.sink.card(type, data); }

    text() { return this.parts.join(""); }
}

// ----------------------------------------------------------
// 5) The shell
// ----------------------------------------------------------

const MUTATING = new Set(["rm", "rmdir", "mv", "cp", "mkdir", "touch", "tee", "sed", "upload", "yukle", "yükle", "yaz", "duzelt", "düzelt", "write"]);

/** True when running this line may change the disk (so an undo point is taken first). */
export function mayChangeDisk(line) {

    const info = describe(line);

    return info.commands.some(cmd => MUTATING.has(cmd.name) || cmd.redirs.some(redir => redir.op === ">" || redir.op === ">>"));
}

const SNAPSHOT_LIMIT_CHARS = 4_000_000;

export class Shell {

    /**
     * @param {object} options
     * @param {import("./vfs.js").VFS} options.fs
     * @param {Map<string, {run: Function}>} options.commands
     * @param {object} [options.host]   what only the app can do (open the workshop, download…); commands use it
     */
    constructor({ fs, commands, host = {}, env = {}, cwd = HOME, aliases = {} }) {

        this.fs = fs;
        this.commands = commands;
        this.host = host;
        this.cwd = cwd;
        this.aliases = { ...aliases };
        this.env = { HOME, USER: "lotus", SHELL: "devcore", HOSTNAME: "devcore", LANG: "tr_TR.UTF-8", TERM: "devcore", PATH: "/bin", ...env };
        this.env.PWD = cwd;
        this.status = 0;
        this.undoStack = [];
        this.depth = 0;
    }

    setCwd(path) {

        this.env.OLDPWD = this.cwd;

        this.cwd = normalizePath(path);

        this.env.PWD = this.cwd;
    }

    /** Takes an undo point now (before something the terminal changes by itself, like "Uygula"). */
    checkpoint() {

        if (this.fs.usage().chars > SNAPSHOT_LIMIT_CHARS) return false;

        this.undoStack.push(this.fs.snapshot());

        if (this.undoStack.length > 8) this.undoStack.shift();

        return true;
    }

    undo() {

        const snapshot = this.undoStack.pop();

        if (!snapshot) return false;

        this.fs.restore(snapshot);

        if (!this.fs.isDir(this.cwd)) this.setCwd(HOME);

        return true;
    }

    // ---- expansion ----

    async expandWord(word, { split = true } = {}) {

        const forms = word.parts.length === 1 && word.parts[0].k === "exp" && word.parts[0].q === 0
            ? expandBraces(word.parts[0].text).map(text => [{ ...word.parts[0], text }])
            : [word.parts];

        const out = [];

        for (const parts of forms) out.push(...await this.#expandParts(parts, split));

        return out;
    }

    async #expandParts(parts, split) {

        const fields = [[]];

        const add = (text, glob) => fields.at(-1).push({ text, glob });

        const addSplit = text => {

            if (!split || !/\s/.test(text)) { add(text, true); return; }

            const pieces = text.split(/\s+/).filter(Boolean);

            if (/^\s/.test(text) && fields.at(-1).length) fields.push([]);

            pieces.forEach((piece, index) => { if (index > 0) fields.push([]); add(piece, true); });

            if (/\s$/.test(text)) fields.push([]);
        };

        let quoted = false;

        for (let index = 0; index < parts.length; index += 1) {

            const part = parts[index];

            if (part.q !== 0) quoted = true;

            if (part.k === "lit") { add(part.text, false); continue; }

            if (part.k === "sub") {

                const output = await this.capture(part.cmd);

                if (part.q === 2) add(output, false);
                else addSplit(output);

                continue;
            }

            let text = part.text;

            if (index === 0 && part.q === 0 && (text === "~" || text.startsWith("~/"))) text = this.env.HOME + text.slice(1);

            text = expandVariables(text, this.env, this.status);

            if (part.q === 2) add(text, false);
            else addSplit(text);
        }

        const words = [];

        for (const field of fields) {

            if (!field.length) continue;

            const text = field.map(piece => piece.text).join("");

            const globbable = field.some(piece => piece.glob && hasGlob(piece.text)) && !field.some(piece => !piece.glob && hasGlob(piece.text));

            if (globbable) {

                const matches = this.fs.glob(text, this.cwd);

                if (matches.length) { words.push(...matches); continue; }
            }

            words.push(text);
        }

        if (!words.length && quoted) return [""];

        return words;
    }

    /** Runs a command line and returns its output text (for $( … )). The cwd and variables come back unchanged. */
    async capture(line) {

        if (this.depth >= 4) throw new ShellError("$( … ) çok iç içe");

        const saved = { cwd: this.cwd, env: { ...this.env }, status: this.status };

        const out = new Stream();

        this.depth += 1;

        try {

            await this.#runTree(parseLine(line), { out, err: new Stream(), signal: null }, { sub: true });

        } finally {

            this.depth -= 1;

            this.cwd = saved.cwd;

            this.env = saved.env;

            this.status = saved.status;
        }

        return out.text().replace(/\n+$/, "");
    }

    // ---- running ----

    /**
     * @param {string} line
     * @param {{ out: {write(text, kind), card?}, err: {write(text, kind)}, signal?: AbortSignal }} io
     * @returns {Promise<{ code: number, notFound?: string, aborted?: boolean, syntax?: string }>}
     */
    async run(line, io) {

        let tree;

        try {

            tree = parseLine(line);

        } catch (error) {

            if (!(error instanceof ShellError)) throw error;

            io.err.write(`devcore: ${error.message}\n`, "err");

            this.status = 2;

            return { code: 2, syntax: error.message };
        }

        const before = this.fs.version;

        const snapshot = mayChangeDisk(line) && this.fs.usage().chars <= SNAPSHOT_LIMIT_CHARS ? this.fs.snapshot() : null;

        const result = await this.#runTree(tree, { out: new Stream(io.out), err: new Stream(io.err), signal: io.signal ?? null }, {});

        if (snapshot && this.fs.version !== before && !/^\s*undo\b/.test(line)) {

            this.undoStack.push(snapshot);

            if (this.undoStack.length > 8) this.undoStack.shift();
        }

        return result;
    }

    async #runTree(tree, io, { sub = false } = {}) {

        let last = { code: this.status };

        for (const { chain } of tree.items) {

            if (io.signal?.aborted) return { code: 130, aborted: true };

            last = await this.#runPipeline(chain.first, io, sub);

            this.status = last.code;

            for (const { op, pipeline } of chain.rest) {

                if (io.signal?.aborted) return { code: 130, aborted: true };

                if ((op === "&&" && last.code !== 0) || (op === "||" && last.code === 0)) continue;

                last = await this.#runPipeline(pipeline, io, sub);

                this.status = last.code;
            }
        }

        return last;
    }

    async #runPipeline(pipeline, io, sub) {

        let stdin = null;

        let result = { code: 0 };

        for (let index = 0; index < pipeline.cmds.length; index += 1) {

            if (io.signal?.aborted) return { code: 130, aborted: true };

            const lastStage = index === pipeline.cmds.length - 1;

            const stage = await this.#runSimple(pipeline.cmds[index], { stdin, out: lastStage ? io.out : new Stream(), err: io.err, signal: io.signal, sub });

            stdin = stage.text ?? "";

            result = stage;
        }

        return result;
    }

    async #runSimple(cmd, { stdin, out, err, signal }) {

        let argv;

        const redirects = { out: null, err: null, errToOut: false };

        try {

            argv = [];

            for (const word of cmd.words) argv.push(...await this.expandWord(word));

            for (const redir of cmd.redirs) {

                if (redir.op === "2>&1") { redirects.errToOut = true; continue; }

                const targets = await this.expandWord(redir.target, { split: false });

                if (targets.length !== 1) throw new ShellError("Belirsiz yönlendirme");

                const path = normalizePath(targets[0], this.cwd);

                if (redir.op === "<") {

                    try { stdin = this.fs.readText(path); } catch (error) { throw new ShellError(error instanceof VFSError ? error.message : String(error)); }

                } else if (redir.op === ">" || redir.op === ">>") redirects.out = { path, append: redir.op === ">>" };

                else redirects.err = { path, append: redir.op === "2>>" };
            }

        } catch (error) {

            if (!(error instanceof ShellError)) throw error;

            err.write(`devcore: ${error.message}\n`, "err");

            return { code: 2 };
        }

        // NAME=value cmd …  /  NAME=value alone
        const assigns = [];

        while (argv.length && /^[A-Za-z_]\w*=/.test(argv[0])) assigns.push(argv.shift());

        if (!argv.length) {

            for (const item of assigns) { const eq = item.indexOf("="); this.env[item.slice(0, eq)] = item.slice(eq + 1); }

            return { code: 0, text: "" };
        }

        // alias (once)
        if (Object.hasOwn(this.aliases, argv[0])) {

            const words = [];

            for (const token of tokenize(this.aliases[argv[0]])) if (token.type === "word") words.push(...await this.expandWord(token));

            argv = [...words, ...argv.slice(1)];
        }

        const name = argv[0];

        const args = argv.slice(1);

        const command = this.commands.get(name);

        const bufferedOut = redirects.out ? new Stream() : out;

        const errStream = redirects.err ? new Stream() : redirects.errToOut ? bufferedOut : err;

        let code = 0;

        let notFound;

        if (!command) {

            errStream.write(`${name}: komut bulunamadı\n`, "err");

            code = 127;

            notFound = name;

        } else {

            const saved = assigns.length ? { ...this.env } : null;

            for (const item of assigns) { const eq = item.indexOf("="); this.env[item.slice(0, eq)] = item.slice(eq + 1); }

            try {

                const result = await command.run({
                    name,
                    args,
                    stdin,
                    out: bufferedOut,
                    err: errStream,
                    fs: this.fs,
                    cwd: this.cwd,
                    env: this.env,
                    shell: this,
                    host: this.host,
                    signal,
                    piped: stdin !== null
                });

                code = Number.isInteger(result) ? result : 0;

            } catch (error) {

                if (error?.code === "ABORTED" || signal?.aborted) {

                    errStream.write("^C\n", "err");

                    code = 130;

                } else if (error instanceof VFSError) {

                    errStream.write(`${name}: ${error.message}\n`, "err");

                    code = 1;

                } else {

                    errStream.write(`${name}: ${error?.message ?? error}\n`, "err");

                    code = 1;
                }

            } finally {

                if (saved) this.env = saved;
            }
        }

        const writeTo = (target, stream, label) => {

            try { this.fs.write(target.path, stream.text(), { append: target.append }); } catch (error) {

                err.write(`${name}: ${error instanceof VFSError ? error.message : error?.message ?? label}\n`, "err");

                code = code || 1;
            }
        };

        if (redirects.out) writeTo(redirects.out, bufferedOut, "yazılamadı");

        if (redirects.err) writeTo(redirects.err, errStream, "yazılamadı");

        return { code, notFound, text: redirects.out ? "" : bufferedOut.text() };
    }
}

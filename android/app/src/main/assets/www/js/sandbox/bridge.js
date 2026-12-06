/**
 * ==========================================================
 * Lotus AI - Kod Atölyesi: sayfanın içindeki köprü
 * ==========================================================
 * This script is put at the top of every page the workshop runs. Inside the isolated
 * <iframe> it
 *
 *   • forwards console.log / info / warn / error / table / assert / clear to the workshop
 *   • reports errors the page does not catch (window.onerror, unhandled promise rejections,
 *     a script or image that fails to load) with the line number
 *   • answers the workshop's "run this expression" (the little console input)
 *   • provides __lg(), the check the loops are given (js/sandbox/loopGuard.js)
 *
 * Messages go to the parent as { __lotus: token, t: "console" | "error" | "result" | "ready", … }.
 * The token is picked fresh for every run, so a message of an older run (or of anything else)
 * is ignored. The page cannot reach the workshop in any other way: the iframe has no
 * allow-same-origin, so it has an empty origin of its own.
 *
 * The function is written in plain old JavaScript with NO line comments, because its source
 * text is squeezed onto one line and put into the page (js/sandbox/sandboxPolicy.js).
 * ==========================================================
 */

/* eslint-disable no-var */
function lotusBridge(token, limitMs) {

    var root = window;

    var host = root.parent;

    function send(message) {

        message.__lotus = token;

        try { host.postMessage(message, "*"); } catch (error) { /* the workshop is gone */ }
    }

    function tag(node) {

        var text = "<" + String(node.nodeName).toLowerCase();

        if (node.id) text += " id=\"" + node.id + "\"";

        if (node.className && typeof node.className === "string") text += " class=\"" + node.className + "\"";

        return text + ">";
    }

    function show(value, depth, seen) {

        var type = typeof value;

        if (value === null) return "null";

        if (value === undefined) return "undefined";

        if (type === "string") return depth ? JSON.stringify(value) : value;

        if (type === "number" || type === "boolean") return String(value);

        if (type === "bigint") return String(value) + "n";

        if (type === "symbol") return String(value);

        if (type === "function") return "ƒ " + (value.name || "(anonim)") + "()";

        if (seen.indexOf(value) !== -1) return "[Döngüsel]";

        if (value instanceof Error || Object.prototype.toString.call(value) === "[object Error]") return (value.name || "Error") + ": " + value.message + (value.stack && !depth ? "\n" + String(value.stack).split("\n").slice(1, 4).join("\n") : "");

        if (value instanceof Date) return isNaN(value) ? "Invalid Date" : value.toISOString();

        if (value instanceof RegExp) return String(value);

        if (value.nodeType && value.nodeName) return tag(value);

        if (depth > 2) return Array.isArray(value) ? "[…]" : "{…}";

        var inner = seen.concat([value]);

        var list;

        if (Array.isArray(value)) {

            list = value.slice(0, 30).map(function (item) { return show(item, depth + 1, inner); });

            if (value.length > 30) list.push("… +" + (value.length - 30));

            return "[" + list.join(", ") + "]";
        }

        if (typeof Map !== "undefined" && value instanceof Map) {

            list = [];

            value.forEach(function (v, k) { if (list.length < 20) list.push(show(k, depth + 1, inner) + " => " + show(v, depth + 1, inner)); });

            return "Map(" + value.size + ") {" + list.join(", ") + "}";
        }

        if (typeof Set !== "undefined" && value instanceof Set) {

            list = [];

            value.forEach(function (v) { if (list.length < 20) list.push(show(v, depth + 1, inner)); });

            return "Set(" + value.size + ") {" + list.join(", ") + "}";
        }

        var keys;

        try { keys = Object.keys(value); } catch (error) { return "[nesne]"; }

        list = keys.slice(0, 30).map(function (key) {

            var item;

            try { item = show(value[key], depth + 1, inner); } catch (error) { item = "[okunamadı]"; }

            return key + ": " + item;
        });

        if (keys.length > 30) list.push("… +" + (keys.length - 30));

        var name = value.constructor && value.constructor.name && value.constructor.name !== "Object" ? value.constructor.name + " " : "";

        return name + "{" + list.join(", ") + "}";
    }

    function text(args) {

        return Array.prototype.map.call(args, function (item) { return show(item, 0, []); }).join(" ");
    }

    ["log", "info", "warn", "error", "debug"].forEach(function (level) {

        var original = root.console[level];

        root.console[level] = function () {

            send({ t: "console", level: level === "debug" ? "log" : level, text: text(arguments) });

            try { original.apply(root.console, arguments); } catch (error) { /* ignore */ }
        };
    });

    root.console.table = function (data) { send({ t: "console", level: "log", text: show(data, 0, []) }); };

    root.console.dir = function (data) { send({ t: "console", level: "log", text: show(data, 1, []) }); };

    root.console.assert = function (condition) { if (!condition) send({ t: "console", level: "error", text: "Doğrulama başarısız: " + text(Array.prototype.slice.call(arguments, 1)) }); };

    root.console.clear = function () { send({ t: "console", level: "clear", text: "" }); };

    root.addEventListener("error", function (event) {

        var target = event.target;

        if (target && target !== root && target.nodeName) {

            send({ t: "console", level: "warn", text: "Yüklenemedi: " + (target.currentSrc || target.src || target.href || tag(target)) });

            return;
        }

        send({ t: "error", message: String(event.message || "Hata"), line: event.lineno || 0, col: event.colno || 0 });

    }, true);

    root.addEventListener("unhandledrejection", function (event) {

        send({ t: "error", message: "Yakalanmamış söz (promise) hatası: " + show(event.reason, 0, []), line: 0, col: 0 });
    });

    var count = 0;

    var checked = Date.now();

    root.setInterval(function () { checked = Date.now(); }, 40);

    root.__lg = function () {

        count += 1;

        if (count % 2048 === 0 && Date.now() - checked > limitMs) {

            checked = Date.now();

            throw new Error("Sonsuz döngü şüphesi: sayfa " + Math.round(limitMs / 1000) + " sn boyunca nefes alamadı, döngü durduruldu. (Döngü korumasını araç çubuğundan kapatabilirsin.)");
        }
    };

    root.addEventListener("message", function (event) {

        var data = event.data;

        if (event.source !== host || !data || data.__lotusRun !== token) return;

        function done(ok, value) { send({ t: "result", id: data.id, ok: ok, text: show(value, 0, []) }); }

        try {

            var value = (0, root.eval)(String(data.code));

            if (value && typeof value.then === "function") value.then(function (v) { done(true, v); }, function (e) { done(false, e); });

            else done(true, value);

        } catch (error) { done(false, error); }
    });

    var announced = false;

    function ready() { if (announced) return; announced = true; send({ t: "ready" }); }

    root.addEventListener("load", ready);

    if (root.document.readyState === "complete") ready();
}

/** The script text (one line) that goes into the page. */
export function bridgeSource(token, limitMs = 3000) {

    const body = lotusBridge.toString().replace(/\s*\n\s*/g, " ");

    return `(${body})(${JSON.stringify(String(token))},${Number(limitMs) || 3000});`;
}

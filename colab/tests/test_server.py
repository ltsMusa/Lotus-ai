"""
colab/lotus_server.py testleri — gerçek soketlerle, sahte bir Ollama'ya karşı. GPU gerekmez.

Çalıştır:  python3 -m unittest discover -s colab/tests -v
"""

import http.client
import json
import os
import socket
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import lotus_server as ls  # noqa: E402

KEY = "test-key-0123456789abcdef"


# ----------------------------------------------------------------------------
# Sahte Ollama
# ----------------------------------------------------------------------------

class FakeOllama:
    def __init__(self):
        self.models = ["fake:7b", "other:3b"]
        self.events = [(0.0, "Mer"), (0.0, "haba"), (0.0, "!")]
        self.first_delay = 0.0
        self.fail = None  # (status, ham gövde)
        self.last_chat = None
        self.loaded = []
        self.unloads = []
        self.client_gone = threading.Event()
        self.chat_started = []
        self.chat_ended = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _send(self, status, raw):
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                if self.path == "/api/tags":
                    self._send(200, json.dumps({"models": [{"name": n} for n in outer.models]}).encode())
                elif self.path == "/api/ps":
                    self._send(200, json.dumps({"models": [{"name": n} for n in outer.loaded]}).encode())
                else:
                    self._send(404, b"{}")

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/api/generate":
                    if body.get("keep_alive") == 0:
                        outer.unloads.append(body["model"])
                        if body["model"] in outer.loaded:
                            outer.loaded.remove(body["model"])
                    self._send(200, b"{}")
                elif self.path == "/v1/chat/completions":
                    self.chat(body)
                else:
                    self._send(404, b"{}")

            def chat(self, body):
                outer.last_chat = body
                outer.chat_started.append(time.monotonic())
                if outer.first_delay:
                    time.sleep(outer.first_delay)
                if outer.fail:
                    self._send(*outer.fail)
                    outer.chat_ended.append(time.monotonic())
                    return
                if body["model"] not in outer.loaded:
                    outer.loaded.append(body["model"])
                if body.get("stream"):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    try:
                        for delay, text in outer.events:
                            time.sleep(delay)
                            data = ("data: " + json.dumps({"choices": [{"delta": {"content": text}}]}) + "\n\n").encode()
                            self.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
                            self.wfile.flush()
                        done = b"data: [DONE]\n\n"
                        self.wfile.write(b"%x\r\n" % len(done) + done + b"\r\n0\r\n\r\n")
                        self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        outer.client_gone.set()
                else:
                    time.sleep(sum(d for d, _ in outer.events))
                    text = "".join(t for _, t in outer.events)
                    self._send(200, json.dumps({"choices": [{"message": {"role": "assistant", "content": text}}]}).encode())
                outer.chat_ended.append(time.monotonic())

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class FakeEngine:
    name = "fake-sd"

    def __init__(self, ollama=None, delay=0.0):
        self.ollama = ollama
        self.delay = delay
        self.loaded = False
        self.last_used = time.monotonic()
        self.calls = []
        self.loaded_models_during = []
        self.started = []
        self.finished = []
        self.fail_with = None

    def generate(self, prompt, width, height, steps, seed):
        self.started.append(time.monotonic())
        self.calls.append({"prompt": prompt, "width": width, "height": height, "steps": steps, "seed": seed})
        if self.ollama is not None:
            self.loaded_models_during.append(list(self.ollama.loaded))
        if self.fail_with:
            raise self.fail_with
        time.sleep(self.delay)
        self.loaded = True
        self.last_used = time.monotonic()
        self.finished.append(time.monotonic())
        return b"\xff\xd8\xff-sahte-jpeg"

    def unload(self):
        self.loaded = False


# ----------------------------------------------------------------------------
# Yardımcılar
# ----------------------------------------------------------------------------

class Base(unittest.TestCase):
    def setUp(self):
        self.ollama = FakeOllama()
        self.servers = []

    def tearDown(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()
        self.ollama.stop()

    def start(self, engine=None, **overrides):
        settings = dict(
            key=KEY, ollama_url=f"http://127.0.0.1:{self.ollama.port}", port=0, default_model="fake:7b",
            first_byte_wait=0.3, heartbeat=0.2,
        )
        settings.update(overrides)
        server = ls.start_server(ls.Config(**settings), image_engine=engine)
        self.servers.append(server)
        self.port = server.server_address[1]
        return server

    def call(self, method, path, body=None, key=KEY, headers=None, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        send = dict(headers or {})
        if key is not None:
            send["Authorization"] = f"Bearer {key}"
        data = raw
        if body is not None:
            data = json.dumps(body)
            send["Content-Type"] = "application/json"
        conn.request(method, path, data, send)
        response = conn.getresponse()
        payload = response.read()
        conn.close()
        return response.status, response, payload

    def json_call(self, *args, **kwargs):
        status, response, payload = self.call(*args, **kwargs)
        return status, json.loads(payload.decode() or "{}"), response

    def stream_lines(self, body, key=KEY, headers=None):
        """Akışı satır satır okur: (zaman, satır) listesi ve yanıt."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        send = {"Content-Type": "application/json", "Authorization": f"Bearer {key}"}
        send.update(headers or {})
        conn.request("POST", "/v1/chat/completions", json.dumps(body), send)
        response = conn.getresponse()
        lines = []
        begin = time.monotonic()
        while True:
            line = response.readline()
            if not line:
                break
            lines.append((time.monotonic() - begin, line.decode().rstrip("\n")))
        conn.close()
        return response, lines


CHAT = {"model": "auto", "messages": [{"role": "user", "content": "selam"}]}


def texts(lines):
    out = ""
    for _, line in lines:
        if line.startswith("data:") and "[DONE]" not in line:
            event = json.loads(line[5:])
            out += event.get("choices", [{}])[0].get("delta", {}).get("content", "")
    return out


# ----------------------------------------------------------------------------
# Güvenlik
# ----------------------------------------------------------------------------

class SecurityTests(Base):
    def test_health_needs_no_key_and_says_nothing_private(self):
        self.start()
        status, data, _ = self.json_call("GET", "/health", key=None)
        self.assertEqual(status, 200)
        self.assertEqual(data, {"ok": True, "service": "lotus-server", "version": 1})

    def test_everything_else_needs_the_key(self):
        self.start()
        for method, path in [("GET", "/v1/status"), ("GET", "/v1/models"), ("POST", "/v1/chat/completions"), ("POST", "/v1/images/generations")]:
            status, data, _ = self.json_call(method, path, body={} if method == "POST" else None, key=None)
            self.assertEqual(status, 401, path)
            self.assertIn("anahtar", data["error"])
            status, _, _ = self.json_call(method, path, body={} if method == "POST" else None, key="yanlis-anahtar-123456")
            self.assertEqual(status, 401, path)

    def test_the_key_is_not_accepted_in_other_places(self):
        self.start()
        status, _, _ = self.json_call("GET", f"/v1/status?key={KEY}", key=None)
        self.assertEqual(status, 401)
        status, _, _ = self.json_call("GET", "/v1/status", key=None, headers={"X-Api-Key": KEY})
        self.assertEqual(status, 401)

    def test_cors_preflight_and_errors_carry_the_headers(self):
        self.start()
        status, response, _ = self.call("OPTIONS", "/v1/chat/completions", key=None, headers={
            "Origin": "https://appassets.androidplatform.net",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type,ngrok-skip-browser-warning",
        })
        self.assertEqual(status, 204)
        self.assertEqual(response.getheader("Access-Control-Allow-Origin"), "*")
        allowed = response.getheader("Access-Control-Allow-Headers").lower()
        for name in ("authorization", "content-type", "ngrok-skip-browser-warning"):
            self.assertIn(name, allowed)
        # a failed request must be readable by the page too
        status, response, _ = self.call("GET", "/v1/status", key="yanlis-anahtar-123456")
        self.assertEqual(status, 401)
        self.assertEqual(response.getheader("Access-Control-Allow-Origin"), "*")

    def test_repeated_wrong_keys_lock_that_address_out_but_not_others(self):
        self.start(auth_fail_limit=3)
        agent = {"X-Forwarded-For": "6.6.6.6"}
        for _ in range(3):
            self.assertEqual(self.json_call("GET", "/v1/status", key="yanlis-anahtar-123456", headers=agent)[0], 401)
        status, data, response = self.json_call("GET", "/v1/status", key=KEY, headers=agent)
        self.assertEqual(status, 429)
        self.assertEqual(response.getheader("Retry-After"), "60")
        self.assertEqual(self.json_call("GET", "/v1/status", key=KEY, headers={"X-Forwarded-For": "7.7.7.7"})[0], 200)

    def test_oversized_bodies_are_refused_before_they_are_read(self):
        self.start(max_body=1000)
        status, data, _ = self.json_call("POST", "/v1/chat/completions", raw="x" * 5000, headers={"Content-Type": "application/json"})
        self.assertEqual(status, 413)

    def test_a_weak_key_cannot_start_a_server(self):
        with self.assertRaises(ValueError):
            ls.App(ls.Config(key="kisa"))
        with self.assertRaises(ValueError):
            ls.App(ls.Config(key="bosluklu anahtar 123456"))

    def test_unknown_paths_and_methods(self):
        self.start()
        self.assertEqual(self.json_call("GET", "/v1/nope")[0], 404)
        self.assertEqual(self.json_call("GET", "/v1/chat/completions")[0], 404)
        self.assertEqual(self.json_call("POST", "/v1/status", body={})[0], 404)


# ----------------------------------------------------------------------------
# Durum ve modeller
# ----------------------------------------------------------------------------

class StatusTests(Base):
    def test_status_describes_the_server(self):
        self.start()
        status, data, _ = self.json_call("GET", "/v1/status")
        self.assertEqual(status, 200)
        self.assertEqual(data["service"], "lotus-server")
        self.assertEqual(data["model"], "fake:7b")
        self.assertEqual(data["images"], {"enabled": False, "loaded": False, "model": ""})
        self.assertIn("gpu", data)
        self.assertEqual(data["busy"], {"chats": 0, "waiting": 0})

    def test_status_reports_the_picture_module(self):
        engine = FakeEngine()
        self.start(engine=engine)
        _, data, _ = self.json_call("GET", "/v1/status")
        self.assertEqual(data["images"], {"enabled": True, "loaded": False, "model": "fake-sd"})

    def test_models_list_in_the_openai_shape(self):
        self.start()
        status, data, _ = self.json_call("GET", "/v1/models")
        self.assertEqual(status, 200)
        self.assertEqual([m["id"] for m in data["data"]], ["fake:7b", "other:3b"])
        self.assertEqual(data["object"], "list")

    def test_a_dead_ollama_is_a_clear_message_not_a_crash(self):
        self.start()
        self.ollama.stop()
        status, data, _ = self.json_call("GET", "/v1/models")
        self.assertEqual(status, 502)
        self.assertIn("Ollama", data["error"])
        self.assertEqual(self.json_call("GET", "/v1/status")[0], 200)  # status still answers


# ----------------------------------------------------------------------------
# Sohbet
# ----------------------------------------------------------------------------

class ChatTests(Base):
    def test_non_stream_answer_passes_through(self):
        self.start()
        status, data, _ = self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False))
        self.assertEqual(status, 200)
        self.assertEqual(data["choices"][0]["message"]["content"], "Merhaba!")

    def test_stream_arrives_in_pieces_and_ends_cleanly(self):
        self.ollama.events = [(0.0, "Mer"), (0.4, "haba"), (0.4, "!")]
        self.start()
        response, lines = self.stream_lines(dict(CHAT, stream=True))
        self.assertEqual(response.status, 200)
        self.assertIn("text/event-stream", response.getheader("Content-Type"))
        self.assertEqual(response.getheader("Transfer-Encoding"), "chunked")
        self.assertEqual(texts(lines), "Merhaba!")
        self.assertIn("data: [DONE]", [line for _, line in lines])
        first = next(at for at, line in lines if line.startswith("data:"))
        last = [at for at, line in lines if line.startswith("data:")][-1]
        self.assertLess(first, 0.3, "the first words must not wait for the last")
        self.assertGreater(last - first, 0.6)

    def test_auto_model_and_the_parameter_whitelist(self):
        self.start()
        body = {
            "model": "auto", "stream": False, "temperature": 0.5, "max_tokens": 99999,
            "messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "u"}],
            "keep_alive": 0, "options": {"num_ctx": 999999}, "tools": [{"x": 1}], "think": True,
        }
        self.assertEqual(self.json_call("POST", "/v1/chat/completions", body=body)[0], 200)
        sent = self.ollama.last_chat
        self.assertEqual(sent["model"], "fake:7b")
        self.assertEqual(sent["temperature"], 0.5)
        self.assertEqual(sent["max_tokens"], 8192, "capped")
        for forbidden in ("keep_alive", "options", "tools", "think"):
            self.assertNotIn(forbidden, sent)

    def test_a_named_model_must_exist(self):
        self.start()
        status, data, _ = self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, model="other:3b", stream=False))
        self.assertEqual(status, 200)
        self.assertEqual(self.ollama.last_chat["model"], "other:3b")
        status, data, _ = self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, model="yok:1b", stream=False))
        self.assertEqual(status, 404)
        self.assertIn("yok:1b", data["error"])
        self.assertIn("fake:7b", data["error"], "the answer names what is installed")

    def test_bad_requests_get_400(self):
        self.start()
        for body in ({}, {"messages": []}, {"messages": "merhaba"}, {"messages": [{"role": "user"}]}, {"messages": [1]}, dict(CHAT, max_tokens="çok")):
            self.assertEqual(self.json_call("POST", "/v1/chat/completions", body=body)[0], 400, body)
        self.assertEqual(self.json_call("POST", "/v1/chat/completions", raw="{bozuk", headers={"Content-Type": "application/json"})[0], 400)
        self.assertEqual(self.json_call("POST", "/v1/chat/completions", raw="[1,2]", headers={"Content-Type": "application/json"})[0], 400)

    def test_pictures_inside_messages_are_forwarded(self):
        self.start()
        content = [{"type": "text", "text": "bu ne?"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]
        status, _, _ = self.json_call("POST", "/v1/chat/completions", body={"model": "auto", "messages": [{"role": "user", "content": content}]})
        self.assertEqual(status, 200)
        self.assertEqual(self.ollama.last_chat["messages"][0]["content"], content)

    def test_chunked_request_bodies_work(self):
        self.start()
        data = json.dumps(dict(CHAT, stream=False)).encode()
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        head = f"POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {KEY}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
        half = len(data) // 2
        sock.sendall(head.encode() + b"%x\r\n" % half + data[:half] + b"\r\n" + b"%x\r\n" % (len(data) - half) + data[half:] + b"\r\n0\r\n\r\n")
        reply = b""
        while chunk := sock.recv(4096):
            reply += chunk
        sock.close()
        self.assertTrue(reply.startswith(b"HTTP/1.1 200"), reply[:80])
        self.assertIn(b"Merhaba!", reply)


class KeepAliveTests(Base):
    def test_a_slow_model_load_is_covered_by_heartbeats(self):
        self.ollama.first_delay = 1.0
        self.start()
        response, lines = self.stream_lines(dict(CHAT, stream=True))
        self.assertEqual(response.status, 200)
        beats = [at for at, line in lines if line.startswith(": ")]
        self.assertGreaterEqual(len(beats), 2, lines)
        first_data = next(at for at, line in lines if line.startswith("data:"))
        self.assertLess(beats[0], first_data)
        self.assertEqual(texts(lines), "Merhaba!", "the answer is intact between the heartbeats")

    def test_non_stream_waiting_is_covered_by_spaces_and_still_valid_json(self):
        self.ollama.first_delay = 1.0
        self.start()
        status, response, payload = self.call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False))
        self.assertEqual(status, 200)
        self.assertEqual(response.getheader("Transfer-Encoding"), "chunked")
        self.assertTrue(payload.startswith(b" "), "leading spaces keep the tunnel alive")
        self.assertEqual(json.loads(payload)["choices"][0]["message"]["content"], "Merhaba!")

    def test_an_error_before_anything_is_a_real_status(self):
        self.ollama.fail = (500, json.dumps({"error": "boom"}).encode())
        self.start()
        status, data, _ = self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=True))
        self.assertEqual(status, 502)
        self.assertIn("boom", data["error"])

    def test_a_memory_error_has_its_own_status_and_advice(self):
        self.ollama.fail = (500, json.dumps({"error": {"message": "model requires more system memory (9.0 GiB) than is available (6.0 GiB)"}}).encode())
        self.start()
        status, data, _ = self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=True))
        self.assertEqual(status, 507)
        self.assertIn("daha küçük bir model", data["error"])

    def test_an_error_after_the_heartbeats_started_arrives_as_an_event(self):
        self.ollama.first_delay = 0.8
        self.ollama.fail = (500, json.dumps({"error": "gec-boom"}).encode())
        self.start()
        response, lines = self.stream_lines(dict(CHAT, stream=True))
        self.assertEqual(response.status, 200)
        errors = [json.loads(line[5:]) for _, line in lines if line.startswith("data:") and "error" in line]
        self.assertTrue(errors, lines)
        self.assertIn("gec-boom", errors[0]["error"]["message"])
        self.assertIn("data: [DONE]", [line for _, line in lines])

    def test_leaving_stops_the_generation(self):
        self.ollama.events = [(0.15, "x")] * 60
        self.start()
        data = json.dumps(dict(CHAT, stream=True)).encode()
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        sock.sendall(
            (f"POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {KEY}\r\nContent-Type: application/json\r\nContent-Length: {len(data)}\r\n\r\n").encode() + data
        )
        seen = b""
        while b"data:" not in seen:
            seen += sock.recv(4096)
        sock.shutdown(socket.SHUT_RDWR)
        sock.close()
        self.assertTrue(self.ollama.client_gone.wait(5), "Ollama must see the connection close, so it stops")


class QueueTests(Base):
    def test_waiting_and_refusing(self):
        self.ollama.events = [(0.6, "x")]
        self.start(max_parallel=1, max_queue=1)
        results = []

        def one():
            results.append(self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False))[0])

        threads = []
        for _ in range(3):
            thread = threading.Thread(target=one)
            thread.start()
            threads.append(thread)
            time.sleep(0.15)
        for thread in threads:
            thread.join(10)
        self.assertEqual(sorted(results), [200, 200, 429])

    def test_the_refusal_says_when_to_come_back(self):
        self.ollama.events = [(0.6, "x")]
        self.start(max_parallel=1, max_queue=0)
        holder = threading.Thread(target=lambda: self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False)))
        holder.start()
        time.sleep(0.2)
        status, data, response = self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False))
        holder.join(10)
        self.assertEqual(status, 429)
        self.assertEqual(response.getheader("Retry-After"), "10")
        self.assertIn("meşgul", data["error"])


# ----------------------------------------------------------------------------
# Görsel
# ----------------------------------------------------------------------------

class ImageTests(Base):
    def test_disabled_module_says_so(self):
        self.start()
        status, data, _ = self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertEqual(status, 404)
        self.assertIn("görsel modülü kapalı", data["error"])

    def test_a_picture_comes_back_as_base64_jpeg(self):
        engine = FakeEngine(self.ollama)
        self.start(engine=engine)
        status, data, _ = self.json_call("POST", "/v1/images/generations", body={"prompt": "  bir kedi  ", "size": "704x400", "n": 4})
        self.assertEqual(status, 200)
        import base64

        self.assertEqual(base64.b64decode(data["data"][0]["b64_json"]), b"\xff\xd8\xff-sahte-jpeg")
        self.assertEqual(data["data"][0]["mime"], "image/jpeg")
        self.assertEqual(len(data["data"]), 1)
        self.assertEqual(engine.calls[0]["prompt"], "bir kedi")
        self.assertEqual((engine.calls[0]["width"], engine.calls[0]["height"]), (704, 400))

    def test_sizes_are_made_safe(self):
        engine = FakeEngine()
        self.start(engine=engine)
        for size, expected in [("1000x1000", (1000, 1000)), ("5000x64", (1024, 256)), ("515x517", (512, 512)), (None, (512, 512))]:
            body = {"prompt": "a"}
            if size:
                body["size"] = size
            self.assertEqual(self.json_call("POST", "/v1/images/generations", body=body)[0], 200)
            self.assertEqual((engine.calls[-1]["width"], engine.calls[-1]["height"]), expected, size)

    def test_bad_picture_requests(self):
        self.start(engine=FakeEngine())
        for body in ({}, {"prompt": ""}, {"prompt": 5}, {"prompt": "a" * 2001}, {"prompt": "a", "size": "büyük"}, {"prompt": "a", "steps": "x"}):
            self.assertEqual(self.json_call("POST", "/v1/images/generations", body=body)[0], 400, body)

    def test_the_chat_model_leaves_the_gpu_before_a_picture(self):
        engine = FakeEngine(self.ollama)
        self.start(engine=engine)
        self.assertEqual(self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False))[0], 200)
        self.assertEqual(self.ollama.loaded, ["fake:7b"])
        self.assertEqual(self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"})[0], 200)
        self.assertEqual(engine.loaded_models_during, [[]], "no chat model was in the GPU while the picture was made")
        self.assertEqual(self.ollama.unloads, ["fake:7b"])

    def test_the_picture_model_leaves_the_gpu_before_a_chat(self):
        engine = FakeEngine(self.ollama)
        self.start(engine=engine)
        self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertTrue(engine.loaded)
        self.assertEqual(self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False))[0], 200)
        self.assertFalse(engine.loaded)

    def test_a_picture_waits_for_running_chats_and_new_chats_wait_for_it(self):
        engine = FakeEngine(self.ollama, delay=0.5)
        self.ollama.events = [(0.8, "x")]
        self.start(engine=engine)
        order = []
        chat1 = threading.Thread(target=lambda: (self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False)), order.append("chat1")))
        chat1.start()
        time.sleep(0.2)
        image = threading.Thread(target=lambda: (self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"}), order.append("image")))
        image.start()
        time.sleep(0.2)
        chat2 = threading.Thread(target=lambda: (self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False)), order.append("chat2")))
        chat2.start()
        for thread in (chat1, image, chat2):
            thread.join(20)
        self.assertEqual(order, ["chat1", "image", "chat2"])
        self.assertGreaterEqual(engine.started[0], self.ollama.chat_ended[0] - 0.01, "the picture started after the first chat ended")

    def test_a_slow_picture_is_covered_by_spaces_and_still_valid_json(self):
        engine = FakeEngine(delay=1.0)
        self.start(engine=engine)
        status, response, payload = self.call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertEqual(status, 200)
        self.assertEqual(response.getheader("Transfer-Encoding"), "chunked")
        self.assertTrue(payload.startswith(b" "))
        self.assertIn("b64_json", json.loads(payload)["data"][0])

    def test_a_failed_picture_says_why(self):
        engine = FakeEngine()
        engine.fail_with = MemoryError("yetmedi")
        self.start(engine=engine)
        status, data, _ = self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertEqual(status, 507)
        self.assertIn("GPU belleği", data["error"])
        engine.fail_with = RuntimeError("içeride gizli ayrıntı")
        status, data, _ = self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertEqual(status, 500)
        self.assertNotIn("gizli", data["error"], "internal details are not sent to the page")

    def test_a_slow_failure_arrives_as_an_error_body(self):
        class Slow(FakeEngine):
            def generate(self, *args):
                time.sleep(0.8)
                raise MemoryError("yetmedi")

        self.start(engine=Slow())
        status, response, payload = self.call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertEqual(status, 200, "the status was already sent")
        self.assertIn("GPU belleği", json.loads(payload)["error"])

    def test_idle_picture_model_is_unloaded(self):
        engine = FakeEngine()
        server = self.start(engine=engine, image_idle_unload=0.2)
        self.json_call("POST", "/v1/images/generations", body={"prompt": "kedi"})
        self.assertTrue(engine.loaded)
        self.assertFalse(server.app.reap_idle_image_model(), "still fresh")
        time.sleep(0.3)
        self.assertTrue(server.app.reap_idle_image_model())
        self.assertFalse(engine.loaded)

    def test_an_idle_check_never_interrupts_a_chat(self):
        engine = FakeEngine()
        engine.loaded = True
        engine.last_used = 0
        server = self.start(engine=engine, image_idle_unload=0.0)
        self.ollama.events = [(0.8, "x")]
        thread = threading.Thread(target=lambda: self.json_call("POST", "/v1/chat/completions", body=dict(CHAT, stream=False)))
        thread.start()
        time.sleep(0.3)
        engine.loaded = True
        self.assertFalse(server.app.reap_idle_image_model(), "a chat is running")
        thread.join(10)


# ----------------------------------------------------------------------------
# Bağlantı kodu ve tünel
# ----------------------------------------------------------------------------

class CodeAndTunnelTests(unittest.TestCase):
    def test_connection_code_round_trip(self):
        code = ls.connection_code("https://abc-def.trycloudflare.com", KEY, "gemma3:12b", True)
        self.assertTrue(code.startswith("lotus1."))
        self.assertNotIn("=", code)
        self.assertEqual(ls.decode_connection_code(code), {"v": 1, "u": "https://abc-def.trycloudflare.com", "k": KEY, "m": "gemma3:12b", "i": 1})

    def test_the_code_has_the_exact_shape_the_app_reads(self):
        # js/serverPolicy.js decodes this very string (see tests/server.test.mjs, which uses the same vector)
        code = ls.connection_code("https://x.example.com", "abcdefghijkl", "m", False)
        self.assertEqual(code, "lotus1.eyJ2IjoxLCJ1IjoiaHR0cHM6Ly94LmV4YW1wbGUuY29tIiwiayI6ImFiY2RlZmdoaWprbCIsIm0iOiJtIiwiaSI6MH0")

    def test_generated_keys_are_strong_enough(self):
        keys = {ls.new_key() for _ in range(50)}
        self.assertEqual(len(keys), 50)
        for key in keys:
            self.assertGreaterEqual(len(key), 24)
            ls.App(ls.Config(key=key))  # accepted

    def test_tunnel_address_is_found_in_a_log_line(self):
        line = "2026-12-20T10:00:00Z INF |  https://quiet-lotus-demo-1234.trycloudflare.com                      |"
        self.assertEqual(ls.find_tunnel_url(line), "https://quiet-lotus-demo-1234.trycloudflare.com")
        self.assertIsNone(ls.find_tunnel_url("INF Requesting new quick Tunnel on trycloudflare.com..."))
        self.assertIsNone(ls.find_tunnel_url("https://api.trycloudflare.com/tunnel"), "the API host is not a tunnel address")  # noqa: E501

    def test_start_cloudflared_reads_the_address_from_the_program(self):
        script = "import sys,time; print('INF starting'); print('INF |  https://fake-demo-tunnel.trycloudflare.com  |'); sys.stdout.flush(); time.sleep(30)"
        process, url = ls.start_cloudflared(0, command=[sys.executable, "-c", script], wait=10)
        try:
            self.assertEqual(url, "https://fake-demo-tunnel.trycloudflare.com")
        finally:
            process.kill()
            process.wait()
            process.stdout.close()

    def test_start_cloudflared_gives_up_cleanly(self):
        with self.assertRaises(RuntimeError):
            ls.start_cloudflared(0, command=[sys.executable, "-c", "print('hiç adres yok')"], wait=10)
        with self.assertRaises(RuntimeError):
            ls.start_cloudflared(0, command=[sys.executable, "-c", "import time; time.sleep(30)"], wait=0.5)

    def test_banner_contains_the_code_and_nothing_else_secret(self):
        text = ls.banner("https://x.example.com", KEY, "m", False)
        self.assertIn(ls.connection_code("https://x.example.com", KEY, "m", False), text)
        self.assertNotIn(f"Anahtar : {KEY}", text)


class NotebookTests(unittest.TestCase):
    """colab/lotus_sunucu.ipynb: Colab'a verilen şey bozuk olmasın, gömülü sunucu dosyayla aynı olsun."""

    @classmethod
    def setUpClass(cls):
        folder = os.path.join(os.path.dirname(__file__), "..")
        with open(os.path.join(folder, "lotus_sunucu.ipynb"), encoding="utf-8") as handle:
            cls.notebook = json.load(handle)
        with open(os.path.join(folder, "lotus_server.py"), encoding="utf-8") as handle:
            cls.server_source = handle.read()

    def code_cells(self):
        return ["".join(c["source"]) for c in self.notebook["cells"] if c["cell_type"] == "code"]

    def test_shape_is_what_colab_expects(self):
        self.assertEqual(self.notebook["nbformat"], 4)
        self.assertEqual(self.notebook["metadata"]["accelerator"], "GPU")
        self.assertEqual(self.notebook["metadata"]["colab"]["gpuType"], "T4")
        for cell in self.notebook["cells"]:
            self.assertIn(cell["cell_type"], ("code", "markdown"))
            self.assertIsInstance(cell["source"], list)
            if cell["cell_type"] == "code":
                self.assertEqual(cell["outputs"], [])
                self.assertIsNone(cell["execution_count"])

    def test_the_embedded_server_is_the_file(self):
        embedded = [c for c in self.code_cells() if c.startswith("%%writefile lotus_server.py\n")]
        self.assertEqual(len(embedded), 1)
        self.assertEqual(embedded[0].split("\n", 1)[1], self.server_source, "colab/make_notebook.py'yi yeniden çalıştır")

    def test_every_other_cell_is_valid_python(self):
        import ast

        for source in self.code_cells():
            if source.startswith("%%writefile"):
                continue
            ast.parse(source)

    def test_the_cells_run_in_the_right_order_and_share_the_settings(self):
        cells = self.code_cells()
        names = ["MODEL", "GORSEL_MODULU"]
        self.assertTrue(all(name in cells[0] for name in names))
        self.assertIn('["ollama", "pull", MODEL]', cells[1])
        self.assertIn("--images", cells[-1])
        self.assertIn("lotus_server.main", cells[-1])
        self.assertIn("LOTUS_ANAHTAR", cells[-1])

    def test_the_model_name_cannot_inject_commands(self):
        form = self.code_cells()[0]
        self.assertIn("fullmatch", form)
        self.assertNotIn("shell=True", form)
        pull = [c for c in self.code_cells() if "ollama" in c and "pull" in c][0]
        self.assertIn('["ollama", "pull", MODEL]', pull, "the model name goes as an argument, never into a shell line")

    def test_the_warning_about_colab_rules_is_there(self):
        intro = "".join(self.notebook["cells"][0]["source"])
        self.assertIn("Colab kuralları", intro)
        self.assertIn("kısıtlar", intro)
        self.assertIn("adres değişir", intro)


class LanTests(unittest.TestCase):
    def test_lan_ip_is_an_address_or_nothing(self):
        address = ls.lan_ip()
        if address is not None:
            parts = address.split(".")
            self.assertEqual(len(parts), 4)
            self.assertTrue(all(part.isdigit() and 0 <= int(part) <= 255 for part in parts))
            self.assertFalse(address.startswith("127."))


class ConfigTests(unittest.TestCase):
    def test_friendly_errors(self):
        self.assertEqual(ls.friendly_error(404, "model 'x' not found")[0], 404)
        self.assertEqual(ls.friendly_error(500, "boom")[0], 502)
        self.assertEqual(ls.friendly_error(500, "CUDA error: out of memory")[0], 507)
        self.assertEqual(ls.friendly_error(400, "")[0], 400)

    def test_extract_error_reads_both_ollama_shapes(self):
        self.assertEqual(ls.extract_error(b'{"error":"a"}'), "a")
        self.assertEqual(ls.extract_error(b'{"error":{"message":"b"}}'), "b")
        self.assertEqual(ls.extract_error(b"<html>oops</html>"), "<html>oops</html>")


if __name__ == "__main__":
    unittest.main()

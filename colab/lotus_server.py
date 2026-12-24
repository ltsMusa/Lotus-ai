#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Lotus AI sunucusu
=================

Kendi GPU'nu (Colab T4, evdeki bilgisayar, kiralık makine ...) Lotus AI'nın yapay zekâ sunucusu yapar.
Önünde Ollama durur (modelleri o çalıştırır); bu dosya onun önüne şunları koyar:

  * anahtar koruması  — "Authorization: Bearer <anahtar>" olmayan istek içeri giremez
  * tarayıcı izni     — CORS (uygulama başka bir adresten konuşur)
  * akış              — yanıt kelime kelime gelir; model yüklenirken tünel kopmasın diye
                        sunucu "yaşıyorum" işareti yollar
  * sıra ve koruma    — aynı anda en çok birkaç sohbet, fazlası beklemeye alınır / reddedilir
  * görsel modülü     — (isteğe bağlı) Stable Diffusion tabanlı görsel üretimi; sohbet ve görsel
                        aynı GPU belleğini sırayla kullanır
  * bağlantı kodu     — adres + anahtar tek satırda; uygulamaya yapıştırman yeter

Yalnızca Python standart kütüphanesi kullanır: Colab'da hiçbir şey kurmadan çalışır.
Görsel modülü için ek olarak torch + diffusers gerekir (not defteri kurar).

Uç noktalar (hepsi /v1 altında, /health hariç anahtar ister):
  GET  /health                  açık mı?
  GET  /v1/status               GPU, model, görsel modülü
  GET  /v1/models               yüklü modeller
  POST /v1/chat/completions     sohbet (OpenAI biçimi, stream destekli, resim girdisi dahil)
  POST /v1/images/generations   görsel (b64_json)

Komut satırı:  python lotus_server.py --tunnel cloudflared
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import gc
import hmac
import http.client
import io
import json
import os
import queue
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

VERSION = 1
SERVICE = "lotus-server"

MIN_KEY_LENGTH = 12


# ----------------------------------------------------------------------------
# Ayarlar
# ----------------------------------------------------------------------------

@dataclass
class Config:
    key: str
    ollama_url: str = "http://127.0.0.1:11434"
    default_model: str = ""
    host: str = "127.0.0.1"
    port: int = 8000
    max_parallel: int = 2            # aynı anda çalışan sohbet
    max_queue: int = 6               # bekleyen sohbet; fazlası 429 alır
    queue_wait: float = 120.0        # sırada en çok bu kadar beklenir
    max_body: int = 12 * 1024 * 1024  # resim içeren istekler için
    max_tokens_cap: int = 8192
    first_byte_wait: float = 3.0     # bu süre içinde yanıt gelmezse "yaşıyorum" moduna geçilir
    heartbeat: float = 10.0
    max_total: float = 900.0         # bir sohbetin üst süresi
    gpu_wait: float = 120.0          # görsel, sohbetlerin bitmesini en çok bu kadar bekler
    image_idle_unload: float = 120.0  # görsel modeli bu kadar boşta kalırsa GPU'dan indirilir
    auth_fail_limit: int = 10
    auth_fail_window: float = 300.0
    socket_timeout: float = 120.0
    max_images_waiting: int = 3


class HttpError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class Busy(Exception):
    """Sunucu şu an kabul edemiyor."""


class ClientGone(Exception):
    """İstemci bağlantıyı kapattı."""


# ----------------------------------------------------------------------------
# Ollama
# ----------------------------------------------------------------------------

class OllamaError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


def extract_error(raw: bytes) -> str:
    """Ollama'nın hata gövdesinden okunabilir cümle."""
    text = raw.decode("utf-8", "replace").strip()
    try:
        data = json.loads(text)
    except ValueError:
        return text[:300]
    if isinstance(data, dict):
        error = data.get("error", data)
        if isinstance(error, dict):
            error = error.get("message", "")
        if isinstance(error, str) and error:
            return error[:300]
    return text[:300]


def friendly_error(status: int, message: str) -> tuple[int, str]:
    """Ollama hatasını (durum, Türkçe açıklama) çiftine çevirir."""
    low = message.lower()
    if "memory" in low and ("requires more" in low or "out of" in low or "not enough" in low) or "cuda" in low and "memory" in low:
        return 507, "Model GPU belleğine sığmadı. Not defterinde daha küçük bir model seç ya da görsel modülünü kapat."
    if status == 404:
        return 404, message or "Model bulunamadı."
    if status in (400, 413, 422):
        return 400, message or "İstek geçersiz."
    if status == 429:
        return 429, message or "Sunucu meşgul."
    return 502, f"Ollama hata verdi: {message}" if message else "Ollama hata verdi."


class OllamaClient:
    def __init__(self, base_url: str):
        parts = urlsplit(base_url)
        self.https = parts.scheme == "https"
        self.host = parts.hostname or "127.0.0.1"
        self.port = parts.port or (443 if self.https else 11434)

    def connect(self, timeout: float) -> http.client.HTTPConnection:
        cls = http.client.HTTPSConnection if self.https else http.client.HTTPConnection
        return cls(self.host, self.port, timeout=timeout)

    def json(self, method: str, path: str, body: dict | None = None, timeout: float = 10.0) -> dict:
        conn = self.connect(timeout)
        try:
            headers = {"Content-Type": "application/json"} if body is not None else {}
            conn.request(method, path, json.dumps(body) if body is not None else None, headers)
            response = conn.getresponse()
            raw = response.read()
            if response.status >= 400:
                raise OllamaError(extract_error(raw) or f"HTTP {response.status}", response.status)
            return json.loads(raw or b"{}")
        except OllamaError:
            raise
        except (OSError, http.client.HTTPException, ValueError) as error:
            raise OllamaError(f"Ollama'ya ulaşılamıyor ({type(error).__name__}). Not defterinde 'ollama serve' çalışıyor mu?", 502) from error
        finally:
            conn.close()

    def tags(self) -> list[str]:
        data = self.json("GET", "/api/tags")
        return [item["name"] for item in data.get("models", []) if isinstance(item, dict) and item.get("name")]

    def running(self) -> list[str]:
        data = self.json("GET", "/api/ps")
        return [item["name"] for item in data.get("models", []) if isinstance(item, dict) and item.get("name")]

    def unload_all(self, wait: float = 8.0) -> None:
        """Yüklü modelleri GPU'dan indirir (görsel için yer açar). Hata vermez."""
        try:
            for name in self.running():
                self.json("POST", "/api/generate", {"model": name, "keep_alive": 0})
            deadline = time.monotonic() + wait
            while time.monotonic() < deadline and self.running():
                time.sleep(0.25)
        except OllamaError:
            pass

    def open_chat(self, payload: dict, timeout: float):
        conn = self.connect(timeout)
        try:
            conn.request("POST", "/v1/chat/completions", json.dumps(payload), {"Content-Type": "application/json"})
            return conn, conn.getresponse()
        except BaseException:
            conn.close()
            raise


class ModelList:
    """Yüklü model adları (kısa süre önbellekte tutulur)."""

    def __init__(self, ollama: OllamaClient, ttl: float = 10.0):
        self.ollama = ollama
        self.ttl = ttl
        self._names: list[str] = []
        self._at = 0.0
        self._lock = threading.Lock()

    def names(self, fresh: bool = False) -> list[str]:
        with self._lock:
            if fresh or time.monotonic() - self._at > self.ttl or not self._names:
                self._names = self.ollama.tags()
                self._at = time.monotonic()
            return list(self._names)


# ----------------------------------------------------------------------------
# Sıra, GPU nöbeti, deneme sınırı
# ----------------------------------------------------------------------------

class Admission:
    """Aynı anda en çok `running_limit` iş; en çok `queue_limit` bekleyen."""

    def __init__(self, running_limit: int, queue_limit: int, queue_wait: float):
        self._sem = threading.Semaphore(max(1, running_limit))
        self._lock = threading.Lock()
        self.queue_limit = queue_limit
        self.queue_wait = queue_wait
        self.running = 0
        self.waiting = 0

    @contextlib.contextmanager
    def slot(self):
        if not self._sem.acquire(blocking=False):
            with self._lock:
                if self.waiting >= self.queue_limit:
                    raise Busy("Sunucu şu an çok meşgul. Biraz sonra yeniden dene.")
                self.waiting += 1
            try:
                got = self._sem.acquire(timeout=self.queue_wait)
            finally:
                with self._lock:
                    self.waiting -= 1
            if not got:
                raise Busy("Sırada çok beklendi. Biraz sonra yeniden dene.")
        with self._lock:
            self.running += 1
        try:
            yield
        finally:
            with self._lock:
                self.running -= 1
            self._sem.release()


class GpuTurns:
    """
    GPU belleğini sohbet ile görsel arasında paylaştırır.

    Sohbetler birlikte çalışabilir ("paylaşımlı"); görsel tek başına çalışır ("özel").
    Görsel sırada bekliyorsa yeni sohbet onu geçmez (görsel aç kalmasın).
    """

    def __init__(self, before_chat=None, before_image=None):
        self._cond = threading.Condition()
        self._chats = 0
        self._image = False
        self._image_waiting = 0
        self.before_chat = before_chat
        self.before_image = before_image

    @property
    def chats(self) -> int:
        return self._chats

    @property
    def image_running(self) -> bool:
        return self._image

    def _wait(self, predicate_blocked, timeout: float, message: str) -> None:
        deadline = time.monotonic() + timeout
        while predicate_blocked():
            left = deadline - time.monotonic()
            if left <= 0:
                raise Busy(message)
            self._cond.wait(left)

    @contextlib.contextmanager
    def chat(self, timeout: float = 120.0):
        with self._cond:
            self._wait(lambda: self._image or self._image_waiting, timeout, "GPU şu an görsel üretiyor. Biraz sonra yeniden dene.")
            self._chats += 1
        try:
            if self.before_chat:
                self.before_chat()
            yield
        finally:
            with self._cond:
                self._chats -= 1
                self._cond.notify_all()

    @contextlib.contextmanager
    def image(self, timeout: float = 120.0):
        with self._cond:
            self._image_waiting += 1
            try:
                self._wait(lambda: self._chats or self._image, timeout, "GPU şu an sohbetlerle meşgul. Biraz sonra yeniden dene.")
            finally:
                self._image_waiting -= 1
            self._image = True
        try:
            if self.before_image:
                self.before_image()
            yield
        finally:
            with self._cond:
                self._image = False
                self._cond.notify_all()

    def try_image(self) -> bool:
        """Beklemeden özel nöbet almaya çalışır (boşta temizlik için)."""
        with self._cond:
            if self._chats or self._image or self._image_waiting:
                return False
            self._image = True
            return True

    def release_image(self) -> None:
        with self._cond:
            self._image = False
            self._cond.notify_all()


class FailureLimiter:
    """Yanlış anahtar deneyen adresi bir süre bekletir."""

    def __init__(self, limit: int, window: float):
        self.limit = limit
        self.window = window
        self._fails: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _recent(self, ip: str, now: float) -> list[float]:
        recent = [t for t in self._fails.get(ip, []) if now - t < self.window]
        if recent:
            self._fails[ip] = recent
        else:
            self._fails.pop(ip, None)
        return recent

    def blocked(self, ip: str) -> bool:
        with self._lock:
            return len(self._recent(ip, time.monotonic())) >= self.limit

    def fail(self, ip: str) -> None:
        with self._lock:
            now = time.monotonic()
            recent = self._recent(ip, now)
            recent.append(now)
            self._fails[ip] = recent
            if len(self._fails) > 2000:  # bellek sınırı
                self._fails.pop(next(iter(self._fails)))


# ----------------------------------------------------------------------------
# GPU bilgisi
# ----------------------------------------------------------------------------

_gpu_cache: tuple[float, dict | None] = (0.0, None)


def gpu_info() -> dict | None:
    """nvidia-smi'den GPU adı ve bellek (2 sn önbellek). GPU yoksa None."""
    global _gpu_cache
    now = time.monotonic()
    if now - _gpu_cache[0] < 2.0:
        return _gpu_cache[1]
    info = None
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=4, check=True,
        ).stdout.strip().splitlines()
        if out:
            name, total, used = [part.strip() for part in out[0].split(",")]
            info = {"name": name, "vram_total_mb": int(float(total)), "vram_used_mb": int(float(used))}
    except (OSError, subprocess.SubprocessError, ValueError):
        info = None
    _gpu_cache = (now, info)
    return info


# ----------------------------------------------------------------------------
# Görsel modülü
# ----------------------------------------------------------------------------

class DiffusersEngine:
    """
    Stable Diffusion tabanlı görsel üretimi (torch + diffusers gerekir).
    Varsayılan: SDXL-Turbo — T4'te 512x512 görsel ~1-2 sn. (Lisans: araştırma / kişisel kullanım.)
    Model GPU'ya ilk istekte alınır, boşta kalınca indirilir (sohbet modeline yer açmak için).
    """

    def __init__(self, model_id: str = "stabilityai/sdxl-turbo", steps: int = 4, guidance: float = 0.0, log=print):
        self.name = model_id
        self.steps = steps
        self.guidance = guidance
        self.log = log
        self.last_used = time.monotonic()
        self._pipe = None
        self._lock = threading.Lock()

    @property
    def loaded(self) -> bool:
        return self._pipe is not None

    def prefetch(self) -> None:
        """Dosyaları diske indirir (GPU'ya almadan): ilk görsel istekte bekletmesin."""
        from huggingface_hub import snapshot_download  # not defteri kurar

        self.log(f"Görsel modeli indiriliyor: {self.name} ...")
        snapshot_download(
            self.name,
            allow_patterns=["model_index.json", "scheduler/*", "tokenizer/*", "tokenizer_2/*", "*/config.json", "*/*.fp16.safetensors"],
        )

    def _load(self):
        import torch
        from diffusers import AutoPipelineForText2Image

        self.log("Görsel modeli GPU'ya alınıyor ...")
        pipe = AutoPipelineForText2Image.from_pretrained(self.name, torch_dtype=torch.float16, variant="fp16")
        pipe.to("cuda")
        pipe.set_progress_bar_config(disable=True)
        return pipe

    def generate(self, prompt: str, width: int, height: int, steps: int | None = None, seed: int | None = None) -> bytes:
        import torch

        with self._lock:
            if self._pipe is None:
                self._pipe = self._load()
            pipe = self._pipe
            generator = torch.Generator("cuda").manual_seed(seed) if seed is not None else None
            try:
                with torch.inference_mode():
                    image = pipe(
                        prompt=prompt, width=width, height=height,
                        num_inference_steps=steps or self.steps, guidance_scale=self.guidance, generator=generator,
                    ).images[0]
            except torch.cuda.OutOfMemoryError as error:
                self._free()
                raise MemoryError("GPU belleği yetmedi") from error
            self.last_used = time.monotonic()
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, "JPEG", quality=90)
        return buffer.getvalue()

    def _free(self) -> None:
        self._pipe = None
        gc.collect()
        try:
            import torch

            torch.cuda.empty_cache()
        except Exception:  # noqa: BLE001 - temizlik hata vermemeli
            pass

    def unload(self) -> None:
        with self._lock:
            if self._pipe is not None:
                self.log("Görsel modeli GPU'dan indiriliyor ...")
                self._free()


def parse_image_request(body: dict, config: Config) -> dict:
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise HttpError(400, "“prompt” boş olamaz.")
    if len(prompt) > 2000:
        raise HttpError(400, "“prompt” en çok 2000 karakter olabilir.")

    width = height = 512
    size = body.get("size")
    if size is not None:
        match = re.fullmatch(r"(\d{2,4})x(\d{2,4})", str(size))
        if not match:
            raise HttpError(400, "“size” 512x512 biçiminde olmalı.")
        width, height = int(match.group(1)), int(match.group(2))

    # 8'in katı, her kenar 256..1024
    width = max(256, min(1024, width // 8 * 8))
    height = max(256, min(1024, height // 8 * 8))

    steps = body.get("steps")
    if steps is not None:
        try:
            steps = max(1, min(12, int(steps)))
        except (TypeError, ValueError):
            raise HttpError(400, "“steps” sayı olmalı.") from None

    seed = body.get("seed")
    if seed is not None:
        try:
            seed = int(seed) & 0x7FFFFFFF
        except (TypeError, ValueError):
            raise HttpError(400, "“seed” sayı olmalı.") from None

    return {"prompt": prompt.strip(), "width": width, "height": height, "steps": steps, "seed": seed}


# ----------------------------------------------------------------------------
# Ollama'ya giden istek (ayrı iş parçacığında: istemcinin tüneli canlı tutulabilsin)
# ----------------------------------------------------------------------------

class Upstream:
    def __init__(self, ollama: OllamaClient, payload: dict, timeout: float):
        self.events: queue.Queue = queue.Queue()
        self.cancel = threading.Event()
        self._conn = None
        self._ollama = ollama
        self._payload = payload
        self._timeout = timeout
        self._thread = threading.Thread(target=self._run, name="lotus-upstream", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        try:
            self._conn, response = self._ollama.open_chat(self._payload, self._timeout)
            self.events.put(("status", response.status))
            if response.status != 200:
                self.events.put(("error", response.status, extract_error(response.read(65536))))
                return
            while not self.cancel.is_set():
                chunk = response.read1(8192)
                if not chunk:
                    break
                self.events.put(("data", chunk))
            self.events.put(("end",))
        except Exception as error:  # noqa: BLE001
            # İstemci gidince close() soketi okurken kapatır; http.client bu durumda OSError yerine AttributeError
            # gibi şeyler fırlatabilir. İptal edildiyse sessizce bitir, değilse nedenini bildir.
            if not self.cancel.is_set():
                self.events.put(("error", 502, f"Ollama bağlantısı koptu ({type(error).__name__})."))
        finally:
            self.close()

    def get(self, timeout: float):
        try:
            return self.events.get(timeout=timeout)
        except queue.Empty:
            return None

    def close(self) -> None:
        """Bağlantıyı keser; Ollama üretimi durdurur."""
        self.cancel.set()
        conn, self._conn = self._conn, None
        if conn is None:
            return
        try:
            if conn.sock is not None:
                conn.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            conn.close()
        except OSError:
            pass


# ----------------------------------------------------------------------------
# Uygulama durumu ve HTTP işleyici
# ----------------------------------------------------------------------------

class App:
    def __init__(self, config: Config, ollama: OllamaClient | None = None, image_engine=None):
        if len(config.key) < MIN_KEY_LENGTH or not re.fullmatch(r"[\x21-\x7e]+", config.key):
            raise ValueError(f"Anahtar en az {MIN_KEY_LENGTH} karakter olmalı, boşluk içermemeli.")
        self.config = config
        self.ollama = ollama or OllamaClient(config.ollama_url)
        self.models = ModelList(self.ollama)
        self.image_engine = image_engine
        self.started = time.time()
        self.limiter = FailureLimiter(config.auth_fail_limit, config.auth_fail_window)
        self.chats = Admission(config.max_parallel, config.max_queue, config.queue_wait)
        self.images = Admission(1, config.max_images_waiting, config.queue_wait)
        self.gpu = GpuTurns(before_chat=self._free_image_model, before_image=self._free_chat_model)
        self.requests = 0

    # ---- GPU el değiştirme ----
    def _free_image_model(self) -> None:
        if self.image_engine is not None and self.image_engine.loaded:
            self.image_engine.unload()

    def _free_chat_model(self) -> None:
        self.ollama.unload_all()

    def reap_idle_image_model(self) -> bool:
        """Boşta kalan görsel modelini GPU'dan indirir. İndirdiyse True."""
        engine = self.image_engine
        if engine is None or not engine.loaded:
            return False
        if time.monotonic() - engine.last_used < self.config.image_idle_unload:
            return False
        if not self.gpu.try_image():
            return False
        try:
            engine.unload()
            return True
        finally:
            self.gpu.release_image()

    # ---- sohbet isteği ----
    def resolve_model(self, requested) -> str:
        names = self.models.names()
        if not names:
            raise HttpError(404, "Sunucuda hiç model yüklü değil. Not defterinde modeli indir (ollama pull).")
        wanted = requested.strip() if isinstance(requested, str) else ""
        if wanted.lower() in ("", "auto"):
            wanted = self.config.default_model
            if not wanted:
                return names[0]
        for name in names:
            if name == wanted or name == f"{wanted}:latest":
                return name
        raise HttpError(404, f"“{wanted}” modeli sunucuda yüklü değil. Yüklü olanlar: {', '.join(names)}.")

    def build_chat_payload(self, body: dict) -> dict:
        messages = body.get("messages")
        if not isinstance(messages, list) or not messages:
            raise HttpError(400, "“messages” boş olamaz.")
        if len(messages) > 400:
            raise HttpError(400, "“messages” çok uzun.")
        for message in messages:
            if (
                not isinstance(message, dict)
                or not isinstance(message.get("role"), str)
                or "content" not in message
                or not isinstance(message["content"], (str, list, type(None)))
            ):
                raise HttpError(400, "Her mesajın “role” ve “content” alanı olmalı.")
        payload: dict = {"model": self.resolve_model(body.get("model")), "messages": messages, "stream": bool(body.get("stream"))}
        for key in ("temperature", "top_p", "seed", "presence_penalty", "frequency_penalty", "stop", "response_format"):
            if body.get(key) is not None:
                payload[key] = body[key]
        cap = self.config.max_tokens_cap
        limit = body.get("max_tokens", body.get("max_completion_tokens"))
        try:
            payload["max_tokens"] = max(1, min(int(limit), cap)) if limit is not None else cap
        except (TypeError, ValueError):
            raise HttpError(400, "“max_tokens” sayı olmalı.") from None
        return payload

    def status(self) -> dict:
        try:
            names = self.models.names()
            model = self.config.default_model if self.config.default_model in names else (names[0] if names else "")
        except OllamaError:
            model = ""
        engine = self.image_engine
        return {
            "service": SERVICE,
            "version": VERSION,
            "model": model,
            "gpu": gpu_info(),
            "images": {"enabled": engine is not None, "loaded": bool(engine and engine.loaded), "model": engine.name if engine else ""},
            "busy": {"chats": self.chats.running, "waiting": self.chats.waiting},
            "uptime_s": int(time.time() - self.started),
        }


CORS_HEADERS = (
    ("Access-Control-Allow-Origin", "*"),
    ("Access-Control-Expose-Headers", "Retry-After"),
)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = f"LotusServer/{VERSION}"
    sys_version = ""

    # ---- ortak ----
    @property
    def app(self) -> App:
        return self.server.app  # type: ignore[attr-defined]

    def setup(self) -> None:
        self.timeout = self.server.app.config.socket_timeout  # type: ignore[attr-defined]
        super().setup()

    def log_message(self, format, *args) -> None:  # noqa: A002 - üst sınıfın imzası
        pass  # istek içerikleri ve anahtar asla yazılmaz; özet satırı _route'ta

    def send_response(self, code, message=None) -> None:
        self._status = code
        super().send_response(code, message)

    def _cors(self) -> None:
        for name, value in CORS_HEADERS:
            self.send_header(name, value)

    def _send(self, status: int, body: bytes, content_type: str = "application/json; charset=utf-8", extra=()) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        for name, value in extra:
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, data, extra=()) -> None:
        self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), extra=extra)

    def _error(self, status: int, message: str, extra=()) -> None:
        self._json(status, {"error": message}, extra=extra)

    def _begin_chunked(self, content_type: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-cache, no-store")
        self.send_header("X-Accel-Buffering", "no")
        self._cors()
        self.end_headers()
        self._flush()

    def _flush(self) -> None:
        try:
            self.wfile.flush()
        except (OSError, ValueError) as error:
            raise ClientGone from error

    def _write_chunk(self, data: bytes) -> None:
        if not data:
            return
        try:
            self.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
            self.wfile.flush()
        except (OSError, ValueError) as error:
            raise ClientGone from error

    def _end_chunked(self) -> None:
        try:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (OSError, ValueError) as error:
            raise ClientGone from error

    # ---- güvenlik ----
    def _client_ip(self) -> str:
        forwarded = (self.headers.get("CF-Connecting-IP") or (self.headers.get("X-Forwarded-For") or "").split(",")[0]).strip()
        return forwarded or self.client_address[0]

    def _authorized(self) -> bool:
        ip = self._client_ip()
        if self.app.limiter.blocked(ip):
            self._error(429, "Çok fazla hatalı anahtar denemesi. Bir süre sonra yeniden dene.", extra=(("Retry-After", "60"),))
            return False
        header = self.headers.get("Authorization", "")
        token = header[7:].strip() if header[:7].lower() == "bearer " else ""
        if token and hmac.compare_digest(token.encode("utf-8"), self.app.config.key.encode("utf-8")):
            return True
        self.app.limiter.fail(ip)
        self._error(401, "Sunucu anahtarı geçersiz.")
        return False

    # ---- gövde ----
    def _read_chunked(self, limit: int) -> bytes:
        data = bytearray()
        while True:
            line = self.rfile.readline(64)
            if not line:
                raise ClientGone
            try:
                size = int(line.split(b";")[0].strip() or b"0", 16)
            except ValueError:
                raise HttpError(400, "Geçersiz istek gövdesi.") from None
            if size == 0:
                while self.rfile.readline(1024).strip():  # sondaki başlıkları atla
                    pass
                return bytes(data)
            if len(data) + size > limit:
                self.close_connection = True
                raise HttpError(413, "İstek çok büyük.")
            data += self.rfile.read(size)
            self.rfile.readline(4)

    def _read_json(self) -> dict:
        limit = self.app.config.max_body
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            raw = self._read_chunked(limit)
        else:
            length = self.headers.get("Content-Length")
            if length is None:
                self.close_connection = True
                raise HttpError(411, "İçerik uzunluğu (Content-Length) gerekli.")
            try:
                size = int(length)
            except ValueError:
                self.close_connection = True
                raise HttpError(400, "Content-Length geçersiz.") from None
            if size < 0 or size > limit:
                self.close_connection = True
                raise HttpError(413, "İstek çok büyük.")
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ClientGone
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise HttpError(400, "Gövde geçerli bir JSON değil.") from None
        if not isinstance(value, dict):
            raise HttpError(400, "Gövde bir JSON nesnesi olmalı.")
        return value

    # ---- yönlendirme ----
    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "authorization, content-type, ngrok-skip-browser-warning")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        self._route()

    def do_POST(self) -> None:
        self._route()

    def do_HEAD(self) -> None:
        self._route()

    def _route(self) -> None:
        started = time.monotonic()
        self._status = 0
        path = urlsplit(self.path).path.rstrip("/") or "/"
        self.app.requests += 1
        try:
            if path == "/health":
                self._json(200, {"ok": True, "service": SERVICE, "version": VERSION})
            elif not self._authorized():
                pass
            elif path == "/v1/status" and self.command == "GET":
                self._json(200, self.app.status())
            elif path == "/v1/models" and self.command == "GET":
                names = self.app.models.names(fresh=True)
                self._json(200, {"object": "list", "data": [{"id": n, "object": "model", "owned_by": "ollama"} for n in names]})
            elif path == "/v1/chat/completions" and self.command == "POST":
                self._chat()
            elif path == "/v1/images/generations" and self.command == "POST":
                self._image()
            else:
                self._error(404, "Bulunamadı.")
        except HttpError as error:
            self._error(error.status, error.message)
        except Busy as error:
            self._error(429, str(error), extra=(("Retry-After", "10"),))
        except OllamaError as error:
            status, message = friendly_error(error.status, error.message)
            self._error(status, message)
        except ClientGone:
            self.close_connection = True
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            self.close_connection = True
        except Exception as error:  # noqa: BLE001 - sunucu ayakta kalmalı
            print(f"[lotus] beklenmeyen hata: {type(error).__name__}: {error}", file=sys.stderr)
            with contextlib.suppress(Exception):
                self._error(500, "Sunucu içinde beklenmeyen bir hata oldu.")
            self.close_connection = True
        finally:
            elapsed = int((time.monotonic() - started) * 1000)
            print(f"[lotus] {self.command} {path} -> {self._status} ({elapsed} ms)", file=sys.stderr)

    # ---- sohbet ----
    def _chat(self) -> None:
        payload = self.app.build_chat_payload(self._read_json())
        with self.app.chats.slot():
            with self.app.gpu.chat(self.app.config.gpu_wait):
                self._pump(Upstream(self.app.ollama, payload, self.app.config.max_total), streaming=payload["stream"])

    def _pump(self, upstream: Upstream, streaming: bool) -> None:
        """Ollama'nın yanıtını istemciye aktarır; bekleme sürerse tüneli canlı tutar."""
        config = self.app.config
        started = time.monotonic()
        begun = False
        at_boundary = True
        buffer = bytearray()
        content_type = "text/event-stream; charset=utf-8" if streaming else "application/json; charset=utf-8"

        def begin() -> None:
            nonlocal begun
            if not begun:
                self._begin_chunked(content_type)
                begun = True

        try:
            while True:
                if time.monotonic() - started > config.max_total:
                    event = ("error", 504, "Yanıt çok uzun sürdü, durduruldu.")
                else:
                    event = upstream.get(config.heartbeat if begun else config.first_byte_wait)

                if event is None:  # sessizlik: tüneli canlı tut
                    begin()
                    if streaming and at_boundary:
                        self._write_chunk(b": bekleniyor\n\n")
                    elif not streaming:
                        self._write_chunk(b" ")
                    continue

                kind = event[0]
                if kind == "status":
                    if streaming and event[1] == 200:
                        begin()
                elif kind == "data":
                    if streaming:
                        begin()
                        self._write_chunk(event[1])
                        at_boundary = event[1].endswith(b"\n\n")
                    else:
                        buffer += event[1]
                elif kind == "end":
                    if streaming:
                        begin()
                        self._end_chunked()
                    elif begun:
                        self._write_chunk(bytes(buffer))
                        self._end_chunked()
                    else:
                        self._send(200, bytes(buffer))
                    return
                elif kind == "error":
                    status, message = friendly_error(event[1], event[2])
                    if not begun:
                        self._error(status, message)
                    elif streaming:
                        failure = json.dumps({"error": {"message": message}}, ensure_ascii=False)
                        self._write_chunk(f"data: {failure}\n\ndata: [DONE]\n\n".encode("utf-8"))
                        self._end_chunked()
                    else:
                        self._write_chunk(json.dumps({"error": message}, ensure_ascii=False).encode("utf-8"))
                        self._end_chunked()
                    return
        except ClientGone:
            raise
        finally:
            upstream.close()  # istemci gittiyse Ollama üretmeyi bırakır

    # ---- görsel ----
    def _image(self) -> None:
        engine = self.app.image_engine
        if engine is None:
            raise HttpError(404, "Bu sunucuda görsel modülü kapalı. Not defterinde GORSEL_MODULU açık olmalı.")
        spec = parse_image_request(self._read_json(), self.app.config)

        def work() -> dict:
            with self.app.images.slot():
                with self.app.gpu.image(self.app.config.gpu_wait):
                    try:
                        data = engine.generate(spec["prompt"], spec["width"], spec["height"], spec["steps"], spec["seed"])
                    except MemoryError:
                        raise HttpError(507, "GPU belleği yetmedi. Not defterinde daha küçük bir sohbet modeli seç.") from None
            return {"created": int(time.time()), "data": [{"b64_json": base64.b64encode(data).decode("ascii"), "mime": "image/jpeg"}]}

        self._respond_lazily(work)

    def _respond_lazily(self, work) -> None:
        """İş çabuk bitiyorsa normal yanıt; uzuyorsa boşluklarla tüneli canlı tutup JSON'u sonda yolla."""
        config = self.app.config
        box: dict = {}

        def run() -> None:
            try:
                box["ok"] = work()
            except HttpError as error:
                box["err"] = (error.status, error.message)
            except Busy as error:
                box["err"] = (429, str(error))
            except Exception as error:  # noqa: BLE001
                print(f"[lotus] görsel hatası: {type(error).__name__}: {error}", file=sys.stderr)
                box["err"] = (500, "Görsel üretilemedi (sunucu günlüğüne bak).")

        worker = threading.Thread(target=run, name="lotus-work", daemon=True)
        worker.start()
        worker.join(config.first_byte_wait)
        if not worker.is_alive():
            if "ok" in box:
                self._json(200, box["ok"])
            else:
                self._error(*box["err"])
            return
        self._begin_chunked("application/json; charset=utf-8")
        while worker.is_alive():
            worker.join(config.heartbeat)
            if worker.is_alive():
                self._write_chunk(b" ")
        body = box["ok"] if "ok" in box else {"error": box["err"][1]}
        self._write_chunk(json.dumps(body, ensure_ascii=False).encode("utf-8"))
        self._end_chunked()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 64

    def __init__(self, address, app: App):
        super().__init__(address, Handler)
        self.app = app

    def handle_error(self, request, client_address) -> None:  # bağlantı kopmaları gürültü yapmasın
        error = sys.exc_info()[1]
        if isinstance(error, (ConnectionError, socket.timeout, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


def make_server(config: Config, ollama: OllamaClient | None = None, image_engine=None) -> Server:
    return Server((config.host, config.port), App(config, ollama, image_engine))


def start_server(config: Config, ollama: OllamaClient | None = None, image_engine=None) -> Server:
    """Sunucuyu arka plan iş parçacığında başlatır (not defteri için). Server.shutdown() ile durur."""
    server = make_server(config, ollama, image_engine)
    threading.Thread(target=server.serve_forever, name="lotus-http", daemon=True).start()

    def reaper() -> None:
        while True:
            time.sleep(15)
            try:
                server.app.reap_idle_image_model()
            except Exception as error:  # noqa: BLE001
                print(f"[lotus] temizlik hatası: {error}", file=sys.stderr)

    threading.Thread(target=reaper, name="lotus-reaper", daemon=True).start()
    return server


# ----------------------------------------------------------------------------
# Bağlantı kodu ve tünel
# ----------------------------------------------------------------------------

CODE_PREFIX = "lotus1."


def connection_code(url: str, key: str, model: str = "", images: bool = False) -> str:
    """Uygulamanın (js/serverPolicy.js) çözdüğü tek satırlık kod: adres + anahtar + model."""
    data = json.dumps({"v": 1, "u": url, "k": key, "m": model, "i": 1 if images else 0}, ensure_ascii=False, separators=(",", ":"))
    return CODE_PREFIX + base64.urlsafe_b64encode(data.encode("utf-8")).decode("ascii").rstrip("=")


def decode_connection_code(code: str) -> dict:
    payload = code.strip()[len(CODE_PREFIX):]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)).decode("utf-8"))


def new_key() -> str:
    return secrets.token_urlsafe(24)


TUNNEL_URL = re.compile(r"https://([a-z0-9-]+)\.trycloudflare\.com")


def find_tunnel_url(line: str) -> str | None:
    # cloudflared hata satırlarında kendi API adresini ("api.trycloudflare.com") de yazar; o bir tünel adresi değildir.
    for match in TUNNEL_URL.finditer(line):
        if match.group(1) != "api":
            return match.group(0)
    return None


def start_cloudflared(port: int, binary: str = "cloudflared", wait: float = 60.0, command: list[str] | None = None):
    """
    Hesapsız hızlı tünel (https://....trycloudflare.com). (process, url) döndürür.
    Adres her çalıştırmada değişir. Not: TLS Cloudflare'de sonlanır; yani trafik onların sunucularından geçer.
    """
    process = subprocess.Popen(
        command or [binary, "tunnel", "--url", f"http://127.0.0.1:{port}", "--no-autoupdate"],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
    )
    found: queue.Queue = queue.Queue()

    def pump() -> None:
        announced = False
        for line in process.stdout:  # type: ignore[union-attr]
            if not announced:
                url = find_tunnel_url(line)
                if url:
                    announced = True
                    found.put(url)
        found.put(None)

    threading.Thread(target=pump, name="lotus-tunnel", daemon=True).start()
    try:
        url = found.get(timeout=wait)
    except queue.Empty:
        process.kill()
        process.wait()
        raise RuntimeError("Tünel adresi zamanında alınamadı.") from None
    if url is None:
        process.wait()
        raise RuntimeError("Tünel programı adres vermeden kapandı.")
    return process, url


def wait_until_reachable(url: str, wait: float = 60.0) -> bool:
    """Yeni tünel adresi birkaç saniye sonra açılır; /health yanıt verene dek bekler."""
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/health", timeout=5) as response:
                if response.status == 200:
                    return True
        except (urllib.error.URLError, OSError, ValueError):
            pass
        time.sleep(2)
    return False


def lan_ip() -> str | None:
    """Bu bilgisayarın yerel ağdaki adresi (telefon buna bağlanır). Bulunamazsa None."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("10.255.255.255", 1))  # paket gönderilmez; yalnızca hangi arayüzün seçileceğine bakılır
        address = probe.getsockname()[0]
    except OSError:
        return None
    finally:
        probe.close()
    return None if address.startswith("127.") else address


def banner(url: str, key: str, model: str, images: bool) -> str:
    code = connection_code(url, key, model, images)
    return "\n".join([
        "=" * 64,
        "Lotus AI sunucun hazır.",
        f"  Adres : {url}",
        f"  Model : {model or '(sunucunun varsayılanı)'}   Görsel: {'açık' if images else 'kapalı'}",
        "",
        "Lotus AI → Ayarlar → Yapay Zekâ → Kendi sunucum → “Bağlantı kodu” alanına şunu yapıştır:",
        "",
        code,
        "=" * 64,
    ])


# ----------------------------------------------------------------------------
# Komut satırı
# ----------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Lotus AI sunucusu (Ollama'nın önünde anahtarlı, akışlı geçit)")
    parser.add_argument("--key", default=os.environ.get("LOTUS_KEY", ""), help="erişim anahtarı (boşsa üretilir)")
    parser.add_argument("--ollama", default=os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434"))
    parser.add_argument("--model", default=os.environ.get("LOTUS_MODEL", ""), help="varsayılan model (ör. gemma3:12b)")
    parser.add_argument("--host", default="127.0.0.1", help="yerel ağdan erişmek için 0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--images", action="store_true", help="görsel modülünü aç (torch + diffusers gerekir)")
    parser.add_argument("--image-model", default="stabilityai/sdxl-turbo")
    parser.add_argument("--tunnel", choices=["none", "cloudflared"], default="none")
    args = parser.parse_args(argv)

    key = args.key or new_key()
    config = Config(key=key, ollama_url=args.ollama, default_model=args.model, host=args.host, port=args.port)
    engine = DiffusersEngine(args.image_model) if args.images else None
    if engine:
        engine.prefetch()
    server = start_server(config, image_engine=engine)
    local = f"http://127.0.0.1:{args.port}"
    print(f"Sunucu dinliyor: {local}")

    url = local
    if args.host in ("0.0.0.0", "::"):
        address = lan_ip()
        if address:
            url = f"http://{address}:{args.port}"
    tunnel = None
    if args.tunnel == "cloudflared":
        tunnel, url = start_cloudflared(args.port)
        wait_until_reachable(url)
    print(banner(url, key, args.model, engine is not None))
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
        if tunnel:
            tunnel.terminate()
    return 0


if __name__ == "__main__":
    sys.exit(main())

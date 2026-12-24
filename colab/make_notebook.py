#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
colab/lotus_sunucu.ipynb dosyasını üretir. Sunucu kodu not defterine olduğu gibi gömülür
(Colab, özel bir depodan dosya çekemez; böylece not defteri tek başına çalışır).

lotus_server.py değişince yeniden çalıştır:   python3 colab/make_notebook.py
(colab/tests, not defterindeki sunucunun dosyayla aynı olduğunu denetler.)
"""

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

INTRO = """# Lotus AI sunucusu (Colab)

Bu not defteri, Colab'ın GPU'sunu **senin kendi Lotus AI sunucun** yapar: sohbet yanıtlarını (ve istersen görselleri) bu GPU üretir.

**Nasıl kullanılır**
1. **Çalışma zamanı → Çalışma zamanı türünü değiştir → T4 GPU** seç.
2. **Çalışma zamanı → Tümünü çalıştır**. İlk seferde Ollama ve modelin inmesi birkaç dakika sürer.
3. En alttaki hücre **"Bağlantı kodu"** yazdığında kodu kopyala; Lotus AI'da **Ayarlar → Yapay Zekâ → Kendi sunucum → Bağlantı kodu** alanına yapıştır. Gerisi kendiliğinden olur.
4. Bitirince **Çalışma zamanı → Oturumu sonlandır** de.

**Bilmen gerekenler**
- Son hücre açık kaldığı sürece sunucu çalışır. Colab oturumu bir süre sonra (ücretsiz planda kabaca 12 saat ya da boşta kalınca) kapanır; yeniden çalıştırdığında **adres değişir**, yeni kodu yapıştırman gerekir.
- Mesajların Colab'dan ve tünel hizmetinden (Cloudflare) geçer. Anahtar yalnızca sende ve bu oturumdadır; sunucuyu başkasıyla paylaşma.
- Sabit bir anahtar istersen Colab'ın sol tarafındaki **Gizli Anahtarlar (🔑)** bölümüne `LOTUS_ANAHTAR` adıyla en az 12 karakterlik bir değer ekle ve bu not defterine erişim izni ver.

> ⚠️ **Colab kuralları:** Colab'ın kullanım kuralları, etkileşimli hesaplama dışında dışarıdan erişilen bir web hizmeti çalıştırmayı (dosya/medya sunma, uzak erişim, vekil bağlantıları) kısıtlar. Bu not defteri bir tünelle dışarıya hizmet açtığı için Google bunu kural dışı sayıp çalışma zamanını sonlandırabilir ya da hesabına kısıtlama getirebilir; özellikle ücretsiz planda. Kullanım senin sorumluluğundadır. Daha güvenli yol: aynı sunucuyu kendi bilgisayarında ya da kiraladığın bir GPU'da çalıştırmak (`colab/KURULUM.md`).
"""

FORM = '''#@title 1 · Ayarlar ve GPU kontrolü { display-mode: "form" }
MODEL = "gemma3:12b"  #@param ["gemma3:12b", "qwen2.5:14b", "qwen2.5:7b", "llama3.1:8b", "gemma3:4b"] {allow-input: true}
GORSEL_MODULU = True  #@param {type:"boolean"}

import re
import subprocess

if not re.fullmatch(r"[A-Za-z0-9._:/-]{1,100}", MODEL):
    raise ValueError("Model adı geçersiz görünüyor: " + MODEL)

gpu = subprocess.run(
    ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
    capture_output=True, text=True,
)
if gpu.returncode != 0 or not gpu.stdout.strip():
    raise RuntimeError("GPU bulunamadı. Çalışma zamanı → Çalışma zamanı türünü değiştir → T4 GPU seç, sonra yeniden çalıştır.")
print("GPU:", gpu.stdout.strip())
print("Model:", MODEL, "| Görsel modülü:", "açık" if GORSEL_MODULU else "kapalı")
'''

OLLAMA = '''#@title 2 · Ollama'yı kur ve modeli indir { display-mode: "form" }
import os
import shutil
import subprocess
import time
import urllib.request

OLLAMA_ADRESI = "http://127.0.0.1:11434"


def ollama_acik():
    try:
        with urllib.request.urlopen(OLLAMA_ADRESI + "/api/tags", timeout=2):
            return True
    except OSError:
        return False


if not shutil.which("ollama"):
    subprocess.run("apt-get update -qq && apt-get install -y -qq pciutils zstd", shell=True, check=True)
    subprocess.run("curl -fsSL https://ollama.com/install.sh | sh", shell=True, check=True)

if not ollama_acik():
    ortam = dict(
        os.environ,
        OLLAMA_HOST="127.0.0.1:11434",
        OLLAMA_KEEP_ALIVE="30m",
        OLLAMA_FLASH_ATTENTION="1",
        OLLAMA_CONTEXT_LENGTH="8192",
    )
    gunluk = open("/content/ollama.log", "ab")
    subprocess.Popen(["ollama", "serve"], env=ortam, stdout=gunluk, stderr=gunluk)
    for _ in range(90):
        if ollama_acik():
            break
        time.sleep(1)
    else:
        raise RuntimeError("Ollama açılmadı. Ayrıntı için /content/ollama.log dosyasına bak.")

subprocess.run(["ollama", "pull", MODEL], check=True)
print("Ollama hazır, model indirildi:", MODEL)
'''

IMAGES = '''#@title 3 · Görsel modülü (isteğe bağlı) { display-mode: "form" }
import subprocess
import sys

if GORSEL_MODULU:
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "-q", "diffusers", "transformers", "accelerate", "safetensors"],
        check=True,
    )
    print("Görsel modülü kuruldu (SDXL-Turbo; lisansı ticari kullanıma izin vermez).")
else:
    print("Görsel modülü kapalı, atlandı.")
'''

WRITE_HEADER = "%%writefile lotus_server.py\n"

CLOUDFLARED = '''#@title 5 · Tünel programı (cloudflared) { display-mode: "form" }
import shutil
import subprocess

if not shutil.which("cloudflared"):
    subprocess.run(
        "curl -fsSL -o /usr/local/bin/cloudflared "
        "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 "
        "&& chmod +x /usr/local/bin/cloudflared",
        shell=True, check=True,
    )
print("cloudflared hazır.")
'''

RUN = '''#@title 6 · Sunucuyu başlat — bu hücre AÇIK kalmalı { display-mode: "form" }
import sys

sys.path.insert(0, "/content")
import lotus_server

try:
    from google.colab import userdata

    anahtar = userdata.get("LOTUS_ANAHTAR") or ""
except Exception:  # gizli anahtar yok ya da izin verilmemiş: yeni bir anahtar üretilir
    anahtar = ""

secenekler = ["--model", MODEL, "--tunnel", "cloudflared"]
if anahtar:
    secenekler += ["--key", anahtar]
if GORSEL_MODULU:
    secenekler += ["--images"]

# Durdurmak için hücrenin yanındaki ■ düğmesine bas.
lotus_server.main(secenekler)
'''


def cell(kind, source, **metadata):
    text = source if source.endswith("\n") or not source else source
    lines = text.splitlines(keepends=True)
    base = {"metadata": metadata, "source": lines}
    if kind == "markdown":
        return {"cell_type": "markdown", **base}
    return {"cell_type": "code", "execution_count": None, "outputs": [], **base}


def build(server_source: str) -> dict:
    return {
        "cells": [
            cell("markdown", INTRO),
            cell("code", FORM, cellView="form"),
            cell("code", OLLAMA, cellView="form"),
            cell("code", IMAGES, cellView="form"),
            cell("markdown", "**4 · Lotus sunucu dosyası** — aşağıdaki hücre sunucunun kendisidir (yalnızca Python standart kütüphanesi). Okuyabilirsin; değiştirmene gerek yok."),
            cell("code", WRITE_HEADER + server_source),
            cell("code", CLOUDFLARED, cellView="form"),
            cell("code", RUN, cellView="form"),
        ],
        "metadata": {
            "accelerator": "GPU",
            "colab": {"gpuType": "T4", "name": "Lotus AI sunucusu", "provenance": []},
            "kernelspec": {"display_name": "Python 3", "name": "python3"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4,
        "nbformat_minor": 0,
    }


def main() -> None:
    server_source = (HERE / "lotus_server.py").read_text(encoding="utf-8")
    notebook = build(server_source)
    target = HERE / "lotus_sunucu.ipynb"
    target.write_text(json.dumps(notebook, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Yazıldı: {target} ({len(notebook['cells'])} hücre)")


if __name__ == "__main__":
    main()

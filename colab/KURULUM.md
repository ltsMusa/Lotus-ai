# Kendi AI sunucun (Colab T4, kendi bilgisayarın …)

Lotus AI, **"Kendi sunucum"** ile senin kurduğun bir GPU sunucusuna bağlanabilir: sohbet yanıtlarını (ve istersen
görselleri) o GPU üretir. Sunucu `lotus_server.py` dosyasıdır; Ollama'nın önüne anahtar koruması, akış ve kuyruk koyar.
Konuşma biçimi OpenAI uyumludur, yani uygulama tarafı başka bir sunucuyla da çalışır.

> ⚠️ **Colab kuralları.** Colab'ın kullanım kuralları, etkileşimli hesaplama dışında dışarıdan erişilen bir web hizmeti
> çalıştırmayı (dosya/medya sunma, uzak erişim, vekil bağlantıları) kısıtlar. Not defteri bir tünelle dışarıya hizmet
> açtığı için Google bunu kural dışı sayıp çalışma zamanını sonlandırabilir ya da hesabına kısıtlama getirebilir; özellikle
> ücretsiz planda. Kullanım senin sorumluluğundadır. Kalıcı bir çözüm istiyorsan aşağıdaki "Kendi bilgisayarında" ya da
> kiralık bir GPU yolunu seç.

## Colab'da (T4 GPU)

1. `colab/lotus_sunucu.ipynb` dosyasını Colab'a yükle (Dosya → Not defterini yükle) ya da Drive'a koyup Colab'la aç.
2. **Çalışma zamanı → Çalışma zamanı türünü değiştir → T4 GPU**.
3. İstersen ilk hücrede modeli seç (varsayılan `gemma3:12b`, ~8 GB, görsel de anlar) ve görsel modülünü aç/kapat.
4. **Çalışma zamanı → Tümünü çalıştır.** İlk seferde Ollama ve model inerken birkaç dakika bekle.
5. En alttaki hücre şuna benzer bir kutu basar:

   ```
   Lotus AI → Ayarlar → Yapay Zekâ → Kendi sunucum → "Bağlantı kodu" alanına şunu yapıştır:

   lotus1.eyJ2IjoxLC…
   ```

6. Kodu kopyala, Lotus AI'da **Ayarlar → Yapay Zekâ → Kendi sunucum → Bağlantı kodu** alanına yapıştır. Adres, anahtar ve
   model kendiliğinden dolar, bağlantı denenir ve "Kendi sunucum" ana sağlayıcı olur.
7. Bitirince **Çalışma zamanı → Oturumu sonlandır**.

**Sabit anahtar (isteğe bağlı):** Colab'ın sol kenarındaki 🔑 *Gizli Anahtarlar* bölümüne `LOTUS_ANAHTAR` adıyla en az 12
karakterlik bir değer ekle, not defterine erişim izni ver. Aksi halde her çalıştırmada yeni bir anahtar üretilir.

### Sınırlar

| Konu | Durum |
|---|---|
| Süre | Ücretsiz Colab oturumu kabaca 12 saatte ya da boşta kalınca kapanır. |
| Adres | Her çalıştırmada değişir (hızlı Cloudflare tüneli). Yeni kodu yapıştırman gerekir. |
| Bellek | T4'te ~15 GB GPU belleği var. Sohbet modeli ve görsel modeli **sırayla** kullanılır: görsel gelince sohbet modeli, sohbet gelince görsel modeli GPU'dan çıkar. Geçiş birkaç saniye sürer. |
| Eşzamanlılık | Aynı anda en çok 2 sohbet çalışır, 6'sı sırada bekler; fazlası "sunucu meşgul" ile reddedilir. |
| Görsel | SDXL-Turbo, 512×512 kadar, T4'te birkaç saniye. Model lisansı ticari kullanıma izin vermez. |
| Yedek | Sunucu yanıt vermezse Lotus sıradaki sağlayıcıya (Groq, Gemini …) geçer; görselde Gemini ve ücretsiz servise. |

## Kendi bilgisayarında (Colab'sız)

Ollama kurulu ve bir GPU'lu (ya da güçlü bir işlemcili) bilgisayarda:

```
ollama pull gemma3:12b
python3 lotus_server.py --model gemma3:12b --host 0.0.0.0
```

Sunucu yerel ağ adresini ve bağlantı kodunu basar (`http://192.168.…:8000`). Telefon aynı Wi-Fi'daysa kodu uygulamaya
yapıştır. Dışarıdan erişmek için `--tunnel cloudflared` ekle (cloudflared kurulu olmalı) ya da kendi tünelini kullan;
adres ve anahtarı elle de girebilirsin. Görsel için `--images` (PyTorch ve `diffusers` gerekir).

Seçenekler: `--key` (anahtar), `--ollama` (Ollama adresi), `--model`, `--port`, `--images`, `--image-model`, `--tunnel`.

## Güvenlik

- Anahtar olmadan yalnızca `/health` yanıt verir; yanlış anahtarla art arda denemeler kısa süre engellenir.
- Anahtar yalnızca bu cihazda saklanır, Lotus hesabına eşitlenmez.
- Cloudflare tüneli trafiği iletirken şifreyi çözer, Colab'daki makine de Google'ındır: çok özel konuşmaları bu yoldan
  yapma. Ayrıntı: `GIZLILIK.md`.
- Anahtarı kaybettiysen ya da paylaştıysan not defterini yeniden çalıştır (yeni anahtar üretilir).

## Sorun giderme

| Uygulamada gördüğün | Nedeni |
|---|---|
| "Sunucuya ulaşılamadı" | Colab oturumu kapanmış ya da adres değişmiş. Not defterini çalıştır, yeni kodu yapıştır. |
| "Erişim anahtarı geçersiz" | Anahtar farklı. Aynı kodu yapıştır ya da sabit anahtar kullan. |
| "Model sunucuda yüklü değil" | Seçili model inmemiş. Hata mesajı yüklü olanları sayar; birini seç ya da not defterinde modeli değiştir. |
| "Sunucu meşgul" | Kuyruk dolu; birkaç saniye sonra tekrar dene. |
| "GPU belleği yetmedi" | Model çok büyük ya da görsel ve sohbet çakıştı. Daha küçük bir model seç (`qwen2.5:7b`, `gemma3:4b`). |
| Yanıt çok geç başlıyor | Model GPU'ya ilk kez yükleniyor (yarım dakikaya kadar). Sonraki yanıtlar hızlıdır. |

## Test

```
python3 -m unittest discover -s colab/tests -v
```

Testler sahte bir Ollama'ya karşı gerçek soketlerle çalışır; GPU gerekmez.

## Not defterini yeniden üretmek

Sunucu kodu not defterine gömülüdür. `lotus_server.py` değişirse: `python3 colab/make_notebook.py`

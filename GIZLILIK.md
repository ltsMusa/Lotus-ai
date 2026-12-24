# Lotus AI — Gizlilik Notu

**Sürüm:** 7.2 Beta · **Durum:** taslak (beta süresince değişebilir)

Bu not, Lotus AI'ın hangi verileri nerede tuttuğunu ve nereye gönderdiğini sade bir dille anlatır.
Hukuki bir metin değildir; uygulamanın bugünkü davranışını anlatır.

## Kısaca

- Giriş yapmazsan (misafir) sohbetlerin **yalnızca cihazında** durur.
- Giriş yaparsan sohbetlerin, mesajların ve hafızan **Supabase** veritabanında hesabına bağlı saklanır; başka kullanıcılar göremez.
- Mesajlarını yazdığın an, seçili **yapay zekâ sağlayıcısına** gider (aşağıda). Yerel model **Lotus Mini** kullanırsan mesajların cihazından çıkmaz.
- Sohbetler uçtan uca şifreli değildir. Projeyi yöneten kişi veritabanına teknik olarak erişebilir. Parola, kimlik, banka bilgisi gibi hassas şeyleri yazma.

## Hesap

| Veri | Nerede | Not |
|---|---|---|
| E-posta adresi | Supabase (Auth) | Giriş, doğrulama ve şifre sıfırlama e-postaları için |
| Şifre | Supabase (Auth) | Şifren düz metin olarak saklanmaz; biz göremeyiz |
| Google hesabı | Supabase (Auth) | "Google ile devam et"te Google'ın verdiği e-posta |
| API anahtarı (isteğe bağlı) | Supabase (`api_keys`) | Yalnızca **"Anahtarlarımı hesabımda sakla"** açıksa; aşağıya bak |

## Sohbetler ve hafıza (giriş yaptıysan)

Sohbet başlıkları, mesajlar ve "Hafıza" kayıtların Supabase'de, yalnızca senin hesabının okuyup yazabileceği
şekilde (satır düzeyinde güvenlik) tutulur. Böylece sohbetlerin cihazlar arasında senkron kalır.

## Hesabında saklanan API anahtarları (isteğe bağlı)

Anahtar sihirbazında ya da Ayarlar → Yapay Zekâ'da **"Anahtarlarımı hesabımda sakla"** açıksa Groq ve Gemini
anahtarın Supabase'deki `api_keys` tablosuna yazılır; başka bir telefonda giriş yapınca anahtar kendiliğinden gelir.

- **Varsayılan kapalıdır**; anahtarın hesabına yalnızca sen açarsan gider. Sihirbazda onay kutusu olarak sorulur.
- Anahtar **düz metin** olarak saklanır. Satır düzeyinde güvenlik yalnızca senin hesabının okuyup yazmasına izin verir,
  ama Supabase projesini yöneten kişi veritabanına teknik olarak erişebilir ve anahtarı görebilir. Bu yüzden
  anahtarlarını istersen yalnızca cihazında tut; **hesabında tutmak zorunda değilsin**.
- Hesaptaki kopya, anahtarı uygulamadan değiştirdiğinde güncellenir, silip boşalttığında ya da seçeneği kapattığında
  silinir. Anahtarı Groq/Google panelinden iptal etmek ayrıca senin işin.
- Anahtarlar sohbetlerinle birlikte **hiçbir yere gönderilmez**; yalnızca ilgili sağlayıcıya (Groq/Google) istek
  yaparken kullanılır.
- Anahtar sihirbazı, anahtarı bulmak için pano içeriğine bakar: yalnızca Groq (`gsk_…`) ve Gemini (`AIza…`) anahtarına
  benzeyen bir metin varsa onu alır; panodaki başka hiçbir şey saklanmaz ya da gönderilmez. Android'de panoya yalnızca
  uygulama ekrandayken bakılır.
- Kapatırsan hesaptaki kopyalar silinir.

**OpenRouter ile bağlan:** Anahtar sihirbazındaki bu seçenekte onayı OpenRouter'ın kendi sayfasında verirsin; Lotus
OpenRouter parolanı ya da hesabını görmez. OpenRouter'ın verdiği tek kullanımlık kod, cihazında üretilen doğrulama
değeriyle birlikte `openrouter.ai`'a gönderilir ve karşılığında senin adına oluşan anahtar gelir. Anahtar yalnızca bu
cihazda saklanır (hesabına yüklenmez) ve OpenRouter hesabında "Lotus AI" adıyla durur; istediğin zaman
openrouter.ai/keys sayfasından silebilirsin. Android'de kodu kopyalayınca uygulama panoya bakar ve yalnızca kod gibi
görünen tek parça metni alır.

## Yedek dosyası

Ayarlar → **Yedek ve veriler** ile sohbetlerini, hafıza notlarını ve tercihlerini tek bir `.json` dosyasına kaydedebilirsin.
Dosya yalnızca cihazına (Android'de İndirilenler klasörüne) yazılır; Lotus onu hiçbir yere göndermez.

- Dosyanın içinde **sohbetlerin düz metin olarak** durur (görseller dahil). Şifrelenmez; dosyayı kime verdiğine dikkat et.
- **API anahtarların varsayılan olarak yedeğe girmez.** "API anahtarlarımı da ekle" kutusunu işaretlersen anahtarların da
  dosyaya düz metin olarak yazılır; o dosyayı kimseyle paylaşma.
- Geri yüklerken mevcut sohbetlerin ve notların hiçbiri silinmez ya da değiştirilmez: yalnızca bu cihazda olmayan sohbetler
  ve notlar eklenir. Tercihler (tema, kişiselleştirme vb.) yedekteki haline döner.
  Yedekteki anahtarlar havuza eklenir; zaten olanlar tekrarlanmaz, hiçbiri silinmez.

## Kendi sunucum (Colab, kendi bilgisayarın …)

Ayarlar → Yapay Zekâ → **Kendi sunucum**, Lotus'u senin kurduğun bir yapay zekâ sunucusuna bağlar (`colab/` klasöründeki
sunucu ve Colab not defteri). Bu tamamen sana ait bir kurulumdur; Lotus bunun için hiçbir sunucu işletmez.

- Sunucunun **adresi ve erişim anahtarı yalnızca bu cihazda** durur. Hesabına eşitlenmez, yedeğe de girmez.
- Mesajların **doğrudan** senin sunucuna gider. Colab kullanıyorsan yol şöyledir: telefon → tünel hizmeti (Cloudflare) →
  Colab'daki sunucun. Tünel hizmeti trafiği iletirken şifreyi çözer; Colab da Google'ın makinesidir. Çok özel şeyleri bu
  yoldan geçirme. Kendi bilgisayarında, aynı Wi-Fi'da çalıştırırsan (`http://192.168…`) mesajlar evinin dışına çıkmaz.
- Sunucuya bağlanan herkes anahtarı bilmek zorundadır; anahtarı paylaşma. Şüphelenirsen not defterini yeniden çalıştır:
  yeni adres ve yeni anahtar üretilir, eskisi geçersiz olur.
- Sunucu mesajlarını diske yazmaz; yalnızca isteğin türünü, durum kodunu ve süresini kendi günlüğüne yazar.
- "Sunucuyu kaldır" adresi ve anahtarı bu cihazdan siler.

## Anahtar havuzu (birden fazla anahtar)

Ayarlar → Yapay Zekâ → **Anahtar havuzu** ile bir sağlayıcı (Groq, Gemini, OpenAI, OpenRouter, Tavily, Jina) için istediğin
kadar anahtar ekleyebilirsin; Lotus her istekte bu cihazın en az kullandığı, çalışan anahtarı seçer.

- Ekstra anahtarlar **yalnızca bu cihazda** durur. Hesapta saklama (yukarıda) yalnızca her sağlayıcının **ana** anahtarını
  taşır; ekstralar hesabına yazılmaz.
- Lotus anahtarların yanında yalnızca küçük bir kullanım kaydı tutar (kaç istek, ne zamana kadar dinleniyor, kabul edildi mi).
  Kayıt anahtarın kendisini içermez, yalnızca ondan türetilmiş kısa bir imza taşır.
- Yapıştırdığın anahtarlar kendi sağlayıcılarına **ücretsiz bir "model listesi / kimlik" isteğiyle** denenir
  (Groq, Gemini, OpenAI, OpenRouter); mesaj gitmez. Tavily ve Jina anahtarları ilk aramada denenir.
- Yedek dosyasına yalnızca "API anahtarlarımı da ekle" işaretliyse girer (yukarıya bak).

## Dosya teslimi ve önizleme

Lotus'tan "HTML dosyası yap" gibi bir şey istediğinde cevaptaki dosyalar **kart** olarak gelir: İndir, Önizle, Kopyala.

- Dosyalar senin cihazında, cevabın metninden üretilir; hiçbir yere yüklenmez. Android'de **İndirilenler** klasörüne, tarayıcıda normal indirme olarak kaydedilir.
- Mesajında dosya istediğinde modele yalnızca "dosyayı bu biçimde ver" diyen kısa bir talimat eklenir (başka bir veri eklenmez).
- **Önizle**, sayfayı kendi kutusunda çalıştırır. Bu kutu yalıtılmıştır: modelin yazdığı sayfa Lotus'un verilerine, API anahtarlarına, sohbetlerine ve çerezlerine erişemez, uygulamayı başka yere yönlendiremez. (Sayfa kendi başına internete istek atabilir; yazılımı tanımadığın bir sayfayı çalıştırmadan önce koduna bakmak iyi bir alışkanlıktır.)
- Birden fazla dosya olduğunda "Hepsini ZIP olarak indir" cihazında bir ZIP üretir.

### PDF, Word, Excel ve PowerPoint

Lotus bu dört belge türünü de verebilir. Model belgeyi yalnızca **metin** olarak yazar (Markdown ya da tablo); gerçek `.pdf`, `.docx`, `.xlsx` ve `.pptx` dosyası **senin cihazında**, İndir'e bastığında üretilir. Hiçbir sunucuya ya da servise gönderilmez, internet gerekmez.

- Cevabın altındaki **Dışa aktar** düğmesi o cevabı PDF, Word ya da Markdown olarak kaydeder; bu da aynı şekilde cihazında yapılır.
- Belge önizlemesi hiçbir betik çalıştırmaz; yalnızca belgenin içeriğini gösterir.
- Excel dosyalarında dışarıya bağlanan formüller (ör. `WEBSERVICE`, `HYPERLINK`, `IMPORTDATA`) formül olarak yazılmaz, düz metin kalır; Excel'de açtığında kendiliğinden bir yere istek atan hücre oluşmaz.
- Belgelerde bağlantı olarak yalnızca `http(s)` ve `mailto` adresleri tıklanabilir olur.

## Başka uygulamalardan paylaşma ("Paylaş → Lotus AI")

Bir tarayıcıdan, not ya da mesaj uygulamasından Lotus'a paylaştığın metin ya da bağlantı yeni bir sohbette yazı kutusuna **alıntı** olarak konur ve üstünde "Özetle · Çevir · Açıkla…" kısa yolları çıkar.

- **Kendiliğinden gönderilmez.** Bir kısa yola dokunmadan ya da gönder düğmesine basmadan hiçbir yere gitmez; o ana kadar yalnızca cihazındadır.
- Paylaşılan metin ekranda düz yazı olarak gösterilir; içindeki işaretleme ya da kod çalıştırılmaz.
- Web sürümünde adres çubuğuna düşen paylaşım verisi hemen temizlenir; tarayıcı geçmişinde ve çevrimdışı önbellekte tutulmaz.
- "Özetle" ya da "Çevir" bir bağlantıya uygulanırsa, Araçlar'daki aynı özellik gibi o sayfa okunur (bkz. aşağıdaki "Verilerin başkalarına gittiği yerler").

## Cihazında kalanlar

Ayarlar, tema, Kişiselleştirme (hitap, talimatlar), mesaj kutusundaki "/" menüsüne kendin eklediğin şablonlar,
misafir sohbetleri ve — kendin girersen — yapay zekâ sağlayıcı anahtarların tarayıcının/uygulamanın yerel
depolamasında durur. Çıkış yapınca hesabına ait oturum
bilgisi silinir.

## Verilerin başkalarına gittiği yerler

| Ne yaptığında | Kime gider | Ne gider |
|---|---|---|
| Bir yapay zekâ sağlayıcısıyla sohbet | Groq, Google Gemini, OpenAI veya OpenRouter (seçtiğine göre) | Mesajların ve gerekirse eklediğin dosya/görsel |
| "Sunucu üzerinden çalış" açık | Lotus sunucusu (Vercel) → sağlayıcı | Aynısı; sunucu mesajları kendi veritabanına kaydetmez, yalnızca hata durumunda hata kaydı tutar |
| Ayarlar'da **"Kendi sunucum"** kuruluysa (seçtiysen ya da diğer sağlayıcılar yanıt veremediğinde yedek olarak) | Senin kendi sunucun (ör. Colab'daki GPU) ve ona giden yoldaki tünel hizmeti (Colab not defteri Cloudflare kullanır) | Mesajların ve eklediğin görseller; görsel üretimini açtıysan görsel isteğin. Lotus'un kendi sunucusuna hiçbir şey gitmez. Tünel hizmeti trafiği geçirirken şifreyi çözdüğü için teknik olarak görebilir; Colab'da çalışan sunucu da Google'ın makinesindedir |
| Web araması açık | Tavily, Brave Search, Jina (ve haber/Vikipedi kaynakları) | Mesajından türetilen arama metni |
| Derin araştırma | Arama sağlayıcıların (Tavily, Jina, Lotus sunucusu, Vikipedi) ve sayfa okuyucu `r.jina.ai` | Konundan türetilen birkaç arama metni; ve okunan sayfaların adresleri (okuyucu, sayfayı senin yerine açar). Okunan sayfalardan seçilen kısımlar yapay zekâ sağlayıcına rapor yazılırken gider. Sayfaların kendisi kaydedilmez; raporun altındaki kaynak listesi sohbetle birlikte kalır |
| Kod Atölyesi | Yalnızca "Yapay Zekâ" bölümünü kullanırsan: seçili yapay zekâ sağlayıcın (Groq, Google, OpenAI, OpenRouter veya Lotus sunucusu) | İstediğin işlem (öneri, düzeltme…), projenin dosyaları ve konsoldaki hata/uyarı metni. Kodu çalıştırmak ve önizlemek tamamen cihazında olur; sayfa, uygulamanın kayıtlarına, anahtarlarına ve sohbetlerine erişemeyen yalıtılmış bir çerçevede çalışır (ama kodun kendisi internete istek atarsa bu istekler senin cihazından çıkar). Son projen yalnızca bu cihazın tarayıcı depolamasında (`lotus-workshop-v1`) saklanır; hesabına eşitlenmez |
| Lotus DevCore (terminal) | Yalnızca **AI Mod**'da (API anahtarın ve internet varken) ve yalnızca yapay zekâ komutlarını (`?`, `ai`, `acikla`, `duzelt`, `yaz`, `oner`, `analiz`) kullanırsan: seçili yapay zekâ sağlayıcın (Groq, Google, OpenAI, OpenRouter veya Lotus sunucusu). `curl` komutu yazdığın adrese doğrudan cihazından, `oku` komutu ise sayfa okuyucu `r.jina.ai` üzerinden gider | Yazdığın istek, ilgili dosyaların içeriği ya da dosya/klasör adları ve son komutun çıktısı. Standart Mod'da (anahtar ya da internet yokken, ya da "Her zaman Standart Mod" seçiliyken) hiçbir şey dışarı gitmez. Varsayılan oturumda komutlar, cihazında saklanan **sanal bir diskte** çalışır; dosyaların tarayıcı depolamasında (`lotus-devcore` veritabanı ve `lotus-devcore-v1`) kalır, hesabına eşitlenmez. **Yalnızca Android uygulamasında** `gercek` yazarsan (ve telefonun sorduğu izin penceresinde "İzin ver"e dokunursan) yazdığın komutlar telefonda **gerçekten** çalışır: bu komutlar Lotus AI'nın erişebildiği her şeye erişebilir, dosya silebilir ya da bozabilir ve hiçbir yere gönderilmez; gerçek oturumda yapay zekâ kullanılmaz, yazdığın gerçek komutlar geçmişe kaydedilmez (yalnızca ekran açıkken bellekte durur) ve izin uygulamayı kapatınca sıfırlanır. Terminaldeki `node` komutu kodu, uygulamanın kayıtlarına ve anahtarlarına erişemeyen yalıtılmış bir çerçevede çalıştırır (kodun kendisi internete istek atarsa bu istekler senin cihazından çıkar). Ayarlardaki "Diski sıfırla" ya da `devcore sifirla --evet` her şeyi siler |
| Görsel oluşturma (ücretsiz servis) | Pollinations | Görsel tarifin; adres (URL) içinde gider. Tarif, görsel stüdyosundaki "İngilizce tarife çevir" açıksa önce seçili yapay zekâ sağlayıcısıyla (Groq, Gemini…) İngilizceye çevrilip zenginleştirilir ve Pollinations'a o hali gider |
| Görsel oluşturma (Gemini anahtarın varsa) | Google (`generativelanguage.googleapis.com`) | Görsel tarifin ve anahtarın. Gelen görsel sohbetin içinde saklanır: giriş yapmadıysan bu cihazda, yaptıysan hesabındaki sohbetle birlikte |
| "OpenRouter ile bağlan" | OpenRouter (`openrouter.ai`) | Tek kullanımlık kod ve cihazında üretilen doğrulama değeri (parolan değil); karşılığında anahtarın gelir |
| Anahtar sihirbazı, anahtar havuzu "Anahtarları dene" | Groq (`api.groq.com`), Google (`generativelanguage.googleapis.com`), OpenAI (`api.openai.com`) veya OpenRouter (`openrouter.ai`) | Yalnızca anahtarı denemek için model listesi / kimlik isteği; mesaj gitmez |
| Canlı sesli sohbet (Whisper motoru) | Groq (`api.groq.com`), kendi Groq anahtarınla | Söylediğin her cümlenin kısa ses kaydı (16 kHz). Kayıt yalnızca bellekte tutulur, cihaza kaydedilmez. Tarayıcının kendi ses tanıması kullanılıyorsa ses o servise gider (aşağıdaki satır) |
| Sesle yazma / sesli okuma | Telefonun/tarayıcının konuşma servisi (cihaza göre Google dahil) | Ses |
| İlk kez Lotus Mini indirirken | Hugging Face | Yalnızca model dosyası indirilir; mesajların gitmez |

**Video stüdyosu:** Videoyu Lotus senin cihazında çizer, müziğini cihazında üretir ve cihazında kaydeder. Hiçbir görsel, ses ya da video sunucuya gitmez. Yapay zekâ sağlayıcısına yalnızca video isteğin ve modelin yazdığı sahne metni (sohbetin bir parçası olarak) gider. Videonun kendisi sohbete kaydedilmez; sohbette yalnızca senaryo metni durur. Videoyu "İndir" dersen dosya cihazına kaydedilir.

Bu hizmetlerin kendi gizlilik politikaları geçerlidir. Web aramasını ve sunucu kullanımını Ayarlar'dan kapatabilirsin.

## Silme

- Sohbetleri uygulamadan tek tek silebilirsin.
- **Hafıza → Tümünü sil** ile hafıza kayıtlarını silebilirsin.
- Hesabını tamamen silmek **beta sürümünde uygulama içinde henüz yok**: aşağıdaki adrese yazarsan hesabın ve
  verilerin silinir.

## İletişim ve geri bildirim

Soru, silme isteği veya hata bildirimi için: **[İLETİŞİM E-POSTASI BURAYA YAZILACAK]**
ya da GitHub'da bir [geri bildirim aç](https://github.com/ltsMusa/Lotus-ai/issues/new).

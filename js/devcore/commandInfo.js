/**
 * ==========================================================
 * Lotus AI - DevCore: komut bilgileri (veri)
 * ==========================================================
 * One place that says, for every command: a one- or two-word LABEL (shown next to what you type),
 * a short summary, how to use it, what its switches mean, and which commands are alternatives.
 * `help`, the labels, the suggestions and the "did you mean" all read from here, so they can never
 * disagree — and tests/devcore.test.mjs checks that every command has an entry and vice versa.
 * ==========================================================
 */

export const GROUPS = ["Gezinme", "Dosyalar", "Metin", "Kabuk", "Geliştirme", "Ağ", "Yapay Zekâ"];

const info = (name, group, label, summary, usage, extra = {}) => ({ name, group, label, summary, usage, flags: {}, related: [], examples: [], ...extra });

export const COMMAND_INFO = [

    // ---- gezinme ----
    info("pwd", "Gezinme", "konum", "Bulunduğun dizinin tam yolunu yazar", "pwd", { related: ["ls", "cd"] }),
    info("cd", "Gezinme", "dizin değiştir", "Başka bir dizine geçer (cd .. bir üste, cd - öncekine, cd tek başına eve)", "cd [dizin]", { related: ["ls", "pwd"], examples: ["cd ornek", "cd ..", "cd ~"] }),
    info("ls", "Gezinme", "listele", "Dizindeki dosya ve klasörleri listeler", "ls [-a] [-l] [-R] [-h] [yol…]", {
        flags: { a: "gizliler dahil", l: "ayrıntılı", R: "alt dizinler dahil", h: "okunur boyut", t: "zamana göre", S: "boyuta göre", r: "ters sıra", "1": "satır satır", d: "dizinin kendisi", F: "türü işaretle" },
        related: ["tree", "find", "stat"],
        examples: ["ls", "ls -la", "ls *.js"]
    }),
    info("tree", "Gezinme", "ağaç görünümü", "Dizin yapısını ağaç olarak çizer", "tree [-a] [-L derinlik] [dizin]", { flags: { a: "gizliler dahil", L: "derinlik" }, related: ["ls", "find"], examples: ["tree", "tree -L 2"] }),
    info("find", "Gezinme", "dosya bul", "Ada ya da türe göre dosya arar", "find [yol] [-name desen] [-type f|d] [-maxdepth n]", { related: ["grep", "ls", "tree"], examples: ["find . -name \"*.js\"", "find -type d"] }),

    // ---- dosyalar ----
    info("cat", "Dosyalar", "içeriği göster", "Dosyanın içeriğini yazar", "cat [-n] dosya…", { flags: { n: "satır numaralı" }, related: ["head", "tail", "grep", "edit"], examples: ["cat README.txt", "cat -n ornek/merhaba.js"] }),
    info("touch", "Dosyalar", "boş dosya", "Boş bir dosya oluşturur (varsa zamanını yeniler)", "touch dosya…", { related: ["mkdir", "echo"], examples: ["touch notlar.txt"] }),
    info("mkdir", "Dosyalar", "dizin oluştur", "Yeni dizin oluşturur", "mkdir [-p] dizin…", { flags: { p: "üst dizinleriyle" }, related: ["touch", "cp"], examples: ["mkdir proje", "mkdir -p proje/src/ui"] }),
    info("rmdir", "Dosyalar", "dizin sil", "Boş bir dizini siler", "rmdir dizin…", { related: ["rm"] }),
    info("rm", "Dosyalar", "sil", "Dosya siler (dizin için -r)", "rm [-r] [-f] [-v] yol…", { flags: { r: "dizinle birlikte", R: "dizinle birlikte", f: "sormadan", v: "ne sildiğini yaz" }, related: ["rmdir", "mv", "undo"], examples: ["rm eski.txt", "rm -r eski-proje"] }),
    info("cp", "Dosyalar", "kopyala", "Dosya ya da dizin kopyalar (dizin için -r)", "cp [-r] kaynak… hedef", { flags: { r: "dizinle birlikte", R: "dizinle birlikte" }, related: ["mv", "mkdir"], examples: ["cp a.txt b.txt", "cp -r ornek yedek"] }),
    info("mv", "Dosyalar", "taşı, adlandır", "Dosyayı taşır ya da adını değiştirir", "mv kaynak… hedef", { related: ["cp", "rm"], examples: ["mv eski.txt yeni.txt", "mv *.js src"] }),
    info("stat", "Dosyalar", "bilgi", "Dosyanın türünü, boyutunu ve zamanını gösterir", "stat yol…", { related: ["ls", "du"] }),
    info("du", "Dosyalar", "boyut", "Dosya ve dizinlerin kapladığı yeri gösterir", "du [-h] [-s] [yol…]", { flags: { h: "okunur boyut", s: "yalnızca toplam" }, related: ["df", "ls"] }),
    info("df", "Dosyalar", "disk durumu", "Sanal diskte ne kadar yer kaldığını gösterir", "df", { related: ["du"] }),
    info("basename", "Dosyalar", "dosya adı", "Yolun son parçasını (dosya adını) yazar", "basename yol", { related: ["dirname"] }),
    info("dirname", "Dosyalar", "üst dizin", "Yolun dizin kısmını yazar", "dirname yol", { related: ["basename"] }),

    // ---- metin ----
    info("echo", "Metin", "yazdır", "Verilen metni yazar (> ile dosyaya da yazılır)", "echo [-n] [metin…]", { flags: { n: "satır sonu yok", e: "\\n \\t çöz" }, related: ["printf", "cat", "tee"], examples: ["echo merhaba", "echo selam > a.txt"] }),
    info("printf", "Metin", "biçimli yaz", "Biçim ile metin yazar (%s %d %% \\n)", "printf biçim [değer…]", { related: ["echo"] }),
    info("head", "Metin", "ilk satırlar", "Dosyanın ilk satırlarını gösterir (varsayılan 10)", "head [-n sayı] [dosya…]", { flags: { n: "satır sayısı" }, related: ["tail", "cat"], examples: ["head -n 5 log.txt"] }),
    info("tail", "Metin", "son satırlar", "Dosyanın son satırlarını gösterir (varsayılan 10)", "tail [-n sayı] [dosya…]", { flags: { n: "satır sayısı" }, related: ["head", "cat"] }),
    info("wc", "Metin", "say", "Satır, kelime ve karakter sayar", "wc [-l] [-w] [-c] [dosya…]", { flags: { l: "satır", w: "kelime", c: "karakter", m: "karakter" }, related: ["grep", "cat"], examples: ["wc -l *.js"] }),
    info("grep", "Metin", "metin ara", "Dosyalarda ya da girdide metin arar", "grep [-i] [-n] [-r] [-v] [-c] [-l] desen [yol…]", {
        flags: { i: "büyük/küçük harf fark etmez", n: "satır numaralı", r: "alt dizinlerde", v: "olmayanları göster", c: "say", l: "yalnız dosya adı", w: "tam kelime", F: "düz metin" },
        related: ["find", "sed", "cat"],
        examples: ["grep -rn TODO .", "ls | grep js"]
    }),
    info("sort", "Metin", "sırala", "Satırları sıralar", "sort [-r] [-n] [-u] [dosya…]", { flags: { r: "ters", n: "sayısal", u: "tekrarsız", f: "büyük/küçük fark etmez" }, related: ["uniq"] }),
    info("uniq", "Metin", "tekrarları çıkar", "Yan yana tekrar eden satırları tek yapar", "uniq [-c] [-d] [-i] [dosya]", { flags: { c: "say", d: "yalnız tekrar edenler", i: "büyük/küçük fark etmez" }, related: ["sort"] }),
    info("cut", "Metin", "sütun kes", "Satırlardan alan ya da karakter keser", "cut -d ayraç -f alanlar | cut -c aralık", { flags: { d: "ayraç", f: "alanlar", c: "karakterler" }, related: ["sed"], examples: ["cut -d, -f1,3 tablo.csv"] }),
    info("sed", "Metin", "değiştir", "Metinde bul-değiştir yapar: sed 's/eski/yeni/g'", "sed [-i] 's/eski/yeni/[g][i]' [dosya…]", { flags: { i: "dosyayı yerinde değiştir" }, related: ["grep", "cut"], examples: ["sed 's/foo/bar/g' a.txt"] }),
    info("seq", "Metin", "sayı dizisi", "Sayıları sırayla yazar", "seq [başla] [adım] bitir", { related: ["echo"], examples: ["seq 5", "seq 2 2 10"] }),
    info("tee", "Metin", "kaydet", "Girdiyi hem ekrana hem dosyaya yazar", "tee [-a] dosya", { flags: { a: "sonuna ekle" }, related: ["echo", "cat"] }),
    info("diff", "Metin", "fark", "İki dosya arasındaki farkı gösterir", "diff dosya1 dosya2", { related: ["cat"] }),

    // ---- kabuk ----
    info("env", "Kabuk", "değişkenler", "Ortam değişkenlerini listeler", "env", { related: ["export", "echo"] }),
    info("export", "Kabuk", "değişken ata", "Değişken tanımlar: export ISIM=değer", "export ISIM=değer…", { related: ["env", "unset"] }),
    info("unset", "Kabuk", "değişken sil", "Bir değişkeni siler", "unset ISIM…", { related: ["export"] }),
    info("alias", "Kabuk", "kısayol", "Kısa ad tanımlar: alias ll='ls -la'", "alias [ad='komut']", { related: ["unalias"], examples: ["alias ll='ls -la'"] }),
    info("unalias", "Kabuk", "kısayol sil", "Bir kısayolu siler", "unalias ad…", { related: ["alias"] }),
    info("which", "Kabuk", "komut yeri", "Bir komutun ne olduğunu söyler", "which komut…", { related: ["help"] }),
    info("history", "Kabuk", "geçmiş", "Yazdığın son komutları listeler", "history [-c]", { flags: { c: "temizle" }, related: ["clear"] }),
    info("clear", "Kabuk", "ekranı temizle", "Ekranı temizler", "clear", { related: ["history"] }),
    info("help", "Kabuk", "yardım", "Komutları listeler; help komut ayrıntı verir", "help [komut]", { related: ["apropos", "ai"] }),
    info("apropos", "Kabuk", "komut ara", "Anlatımdan komut bulur: apropos boyut", "apropos kelime…", { related: ["help"], examples: ["apropos sil"] }),
    info("date", "Kabuk", "tarih saat", "Tarihi ve saati yazar", "date [+biçim]", { related: ["uname"], examples: ["date +%F"] }),
    info("whoami", "Kabuk", "kullanıcı", "Kullanıcı adını yazar", "whoami", {}),
    info("hostname", "Kabuk", "makine adı", "Makine adını yazar", "hostname", {}),
    info("uname", "Kabuk", "sistem bilgisi", "Sistem hakkında kısa bilgi verir", "uname [-a]", {}),
    info("sleep", "Kabuk", "bekle", "Verilen saniye kadar bekler (en çok 30)", "sleep saniye", {}),
    info("true", "Kabuk", "başarılı", "Hiçbir şey yapmaz; başarılı döner", "true", {}),
    info("false", "Kabuk", "başarısız", "Hiçbir şey yapmaz; başarısız döner", "false", {}),
    info("undo", "Kabuk", "geri al", "Dosyaları değiştiren son komutu geri alır", "undo", { related: ["rm", "history"] }),
    info("exit", "Kabuk", "çık", "Terminali kapatır", "exit", {}),
    info("devcore", "Kabuk", "ayarlar", "DevCore durumu ve ayarları: devcore mod ai|standart|otomatik", "devcore [durum | mod … | sifirla --evet]", { related: ["help"] }),
    info("gercek", "Kabuk", "gerçek kabuk", "Telefonda GERÇEKTEN çalışan kabuğa geçer (Android uygulaması; telefon izin sorar). Sanal diske dönmek: sanal", "gercek", { related: ["sanal", "devcore"] }),
    info("sanal", "Kabuk", "sanal oturum", "Gerçek kabuktan çıkıp cihazda saklanan sanal diske döner", "sanal", { related: ["gercek", "devcore"] }),

    // ---- geliştirme ----
    info("node", "Geliştirme", "JS çalıştır", "JavaScript dosyasını çalıştırır (yalıtılmış, internet ve uygulama verilerine erişemez)", "node dosya.js | node -e \"kod\" | node --check dosya.js", { flags: { e: "kodu çalıştır", c: "yalnız sözdizimi denetle" }, related: ["edit", "open", "ai"], examples: ["node merhaba.js", "node -e \"console.log(2+2)\""] }),
    info("open", "Geliştirme", "Atölyede aç", "HTML sayfasını (CSS ve JS ile) Kod Atölyesi'nde çalıştırır", "open dosya.html", { related: ["edit", "node"] }),
    info("edit", "Geliştirme", "düzenle", "Dosyayı Kod Atölyesi'nde düzenler; kapatınca kaydeder", "edit dosya", { related: ["open", "cat"], examples: ["edit ornek/script.js"] }),
    info("download", "Geliştirme", "cihaza indir", "Dosyayı (dizinse ZIP olarak) cihazına indirir", "download yol", { related: ["upload"] }),
    info("upload", "Geliştirme", "cihazdan al", "Cihazından dosya seçip bu dizine alır", "upload [dizin]", { related: ["download"] }),
    info("kontrol", "Geliştirme", "hata denetimi", "Projede çalıştırmadan hata arar (JS sözdizimi, kopuk bağlantılar)", "kontrol [yol]", { related: ["analiz", "node"] }),
    info("analiz", "Geliştirme", "proje analizi", "Projenin dosyalarını, boyutunu ve sorunlarını özetler (AI Mod'da yorum da ekler)", "analiz [dizin]", { related: ["kontrol", "tree"] }),

    // ---- ağ ----
    info("curl", "Ağ", "adres getir", "Bir adresin içeriğini getirir (siteler izin vermeyebilir)", "curl [-o dosya] adres", { flags: { o: "dosyaya kaydet", s: "sessiz" }, related: ["oku"] }),
    info("oku", "Ağ", "sayfayı oku", "Bir web sayfasını düz metin olarak okur", "oku adres", { related: ["curl"] }),

    // ---- yapay zeka ----
    info("ai", "Yapay Zekâ", "AI'ya sor", "Yapay zekâya doğal dille sor: komut önerir, açıklar, yardım eder", "ai soru…   (kısayol:  ? soru)", { related: ["acikla", "duzelt", "yaz"], examples: ["ai tüm js dosyalarını bul", "? bu dizinde ne var"] }),
    info("acikla", "Yapay Zekâ", "AI açıklasın", "Bir dosyadaki kodu ya da son hatayı açıklar", "acikla [dosya]", { related: ["duzelt", "ai"] }),
    info("duzelt", "Yapay Zekâ", "AI düzeltsin", "Bir dosyayı yapay zekâyla düzeltir ya da geliştirir; sen onaylamadan değiştirmez", "duzelt dosya [istek…]", { related: ["acikla", "yaz"], examples: ["duzelt script.js hatayı bul"] }),
    info("yaz", "Yapay Zekâ", "kod yazdır", "Anlattığın şeyi yapay zekâyla koda döker; sen onaylamadan dosya yazmaz", "yaz açıklama…", { related: ["duzelt", "ai"], examples: ["yaz bir hesap makinesi sayfası"] }),
    info("oner", "Yapay Zekâ", "sonraki adım", "Bu dizinde ve son komutlarına göre ne yapabileceğini önerir", "oner", { related: ["ai", "analiz"] })
];

export const INFO = new Map(COMMAND_INFO.map(item => [item.name, item]));

/** Names people type for the same thing (Turkish and the usual Unix habits). */
export const SYNONYMS = {
    yardim: "help", "yardım": "help", man: "help", "?": "ai", temizle: "clear", cls: "clear",
    dir: "ls", ll: "ls", listele: "ls",
    yukle: "upload", "yükle": "upload", indir: "download",
    nano: "edit", vi: "edit", vim: "edit", duzenle: "edit", "düzenle": "edit",
    js: "node", ara: "apropos",
    "düzelt": "duzelt", "açıkla": "acikla", "öner": "oner"
};

/** Real tools this terminal does not have, with what to do instead. */
export const UNSUPPORTED = {
    sudo: "sudo gerekmez; bu sanal diskte zaten tam yetkin var. Komutu başına sudo koymadan yaz.",
    python: "Python yok. JavaScript için node kullanabilirsin (örn. node dosya.js).",
    python3: "Python yok. JavaScript için node kullanabilirsin (örn. node dosya.js).",
    pip: "Paket yöneticisi yok. Bu terminal kendi başına çalışan saf JavaScript ve web dosyaları içindir.",
    pip3: "Paket yöneticisi yok. Bu terminal kendi başına çalışan saf JavaScript ve web dosyaları içindir.",
    npm: "npm yok (paket indirilemez). Kod yazıp node ile çalıştırabilir, sayfaları open ile açabilirsin.",
    npx: "npx yok. Kod yazıp node ile çalıştırabilirsin.",
    git: "git yok. Dosyalarını download ile cihazına indirip kendi git'ine verebilirsin.",
    apt: "Paket kurulumu yok; bu gerçek bir Linux değil.",
    "apt-get": "Paket kurulumu yok; bu gerçek bir Linux değil.",
    pkg: "Paket kurulumu yok; bu gerçek bir Termux değil.",
    ssh: "ssh yok; bu terminal yalnızca bu uygulamanın içindeki sanal diskle çalışır.",
    chmod: "Dosya izinleri yok; her dosya okunabilir ve yazılabilir.",
    chown: "Dosya sahipleri yok; her dosya senin.",
    ps: "Süreç listesi yok; bu gerçek bir işletim sistemi değil.",
    kill: "Süreç yok; çalışan bir komutu Ctrl+C ile durdurabilirsin.",
    top: "Süreç listesi yok; bu gerçek bir işletim sistemi değil."
};

/** Switch letters of a command in plain words, e.g. ["a", "l"] on ls → ["gizliler dahil", "ayrıntılı"] */
export function flagLabels(name, letters) {

    const flags = INFO.get(name)?.flags ?? {};

    return [...letters].map(letter => flags[letter]).filter(Boolean);
}

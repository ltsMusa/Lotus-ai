/**
 * ==========================================================
 * Lotus AI - "/" şablon menüsü: kurallar (saf)
 * ==========================================================
 * Mesaj kutusuna "/" yazınca hazır istek şablonları açılır: "/özetle", "/pdf",
 * "/sunum"... Bir şablonu seçmek mesaj kutusunu şablonun metniyle doldurur ve
 * boş bırakılacak ilk yeri ({metin}, {konu}...) seçili bırakır; Tab sonrakine geçer.
 * Kullanıcı kendi şablonlarını da ekleyebilir.
 *
 * Bu dosyada DOM yok: `node --test` ile denenir (tests/slash.test.mjs).
 * Menü ve kayıt: js/slashMenu.js.
 * ==========================================================
 */

export const TEMPLATE_LIMITS = { name: 24, text: 4000, count: 30 };

export const GROUPS = [
    { key: "yazi", label: "Yazı" },
    { key: "belge", label: "Belge" },
    { key: "video", label: "Video" },
    { key: "kod", label: "Kod" },
    { key: "ogren", label: "Öğren ve planla" },
    { key: "benim", label: "Şablonlarım" }
];

/** Built-in templates. `{...}` marks a place the user fills in. */
export const BUILTIN_TEMPLATES = [

    // ---- Yazı
    { id: "ozetle", name: "özetle", group: "yazi", title: "Metni özetle", hint: "Kısa özet + ana noktalar",
        text: "Aşağıdaki metni özetle. Önce 2-3 cümlelik kısa bir özet ver, sonra en önemli noktaları madde madde yaz.\n\n{metin}" },
    { id: "cevir", name: "çevir", group: "yazi", title: "Çevir", hint: "Anlamı ve tonu korur",
        text: "Şu metni {hedef dil} diline çevir. Anlamı ve tonu koru; yalnızca çeviriyi ver.\n\n{metin}" },
    { id: "duzelt", name: "düzelt", group: "yazi", title: "Yazım ve dil bilgisi", hint: "Düzeltir, neyi değiştirdiğini söyler",
        text: "Aşağıdaki metnin yazım ve dil bilgisi hatalarını düzelt; anlamını değiştirme. Önce düzeltilmiş metni ver, sonra neleri değiştirdiğini kısaca listele.\n\n{metin}" },
    { id: "eposta", name: "eposta", group: "yazi", title: "E-posta yaz", hint: "Konu satırıyla birlikte",
        text: "Şu konuda profesyonel ama sıcak bir e-posta yaz.\nKonu: {konu}\nAlıcı: {alıcı}\nAmaç: {istediğin sonuç}\n\nKonu satırını da ver." },
    { id: "sade", name: "sade", group: "yazi", title: "Sade anlat", hint: "Örneklerle, kolay dille",
        text: "Şunu 10 yaşında bir çocuğa anlatır gibi, sade bir dille ve örneklerle açıkla: {konu}" },
    { id: "fikir", name: "fikir", group: "yazi", title: "Fikir üret", hint: "10 farklı fikir",
        text: "{konu} için birbirinden farklı 10 yaratıcı fikir öner. Her fikre tek cümlelik gerekçe ekle." },

    // ---- Belge (PDF / Word / Excel / PowerPoint)
    { id: "pdf", name: "pdf", group: "belge", title: "PDF rapor", hint: "İndirilebilir PDF dosyası",
        text: "{konu} hakkında düzenli, başlıklı bir PDF raporu hazırla (özet, ana bölümler, sonuç). İndirilebilir dosya olarak ver." },
    { id: "word", name: "word", group: "belge", title: "Word belgesi", hint: "Düzenlenebilir .docx",
        text: "{konu} için bir Word belgesi hazırla. Başlıklar, kısa paragraflar ve gerekirse bir tablo kullan. Dosya olarak ver." },
    { id: "excel", name: "excel", group: "belge", title: "Excel tablosu", hint: "Formüllü .xlsx",
        text: "{konu} için bir Excel tablosu hazırla: uygun sütun başlıkları, örnek satırlar ve formülle hesaplanan bir toplam satırı olsun. Dosya olarak ver." },
    { id: "sunum", name: "sunum", group: "belge", title: "PowerPoint sunumu", hint: "Kısa, okunaklı slaytlar",
        text: "{konu} hakkında {5} slaytlık bir PowerPoint sunumu hazırla. Her slaytta kısa bir başlık ve en fazla 5 madde olsun. Dosya olarak ver." },
    { id: "ozgecmis", name: "özgeçmiş", group: "belge", title: "Özgeçmiş (CV)", hint: "Tek sayfalık Word belgesi",
        text: "Aşağıdaki bilgilerden tek sayfalık, düzenli bir özgeçmişi Word belgesi olarak hazırla.\n\n{bilgilerin}" },
    { id: "dilekce", name: "dilekçe", group: "belge", title: "Dilekçe", hint: "Resmî dilde PDF",
        text: "{kuruma} hitaben, {konu} hakkında resmî dilde bir dilekçe yaz ve PDF olarak ver." },
    { id: "butce", name: "bütçe", group: "belge", title: "Bütçe tablosu", hint: "Gelir, gider, kalan",
        text: "Aylık bütçe için gelir ve gider kalemlerini, toplamları ve kalan tutarı formüllerle hesaplayan bir Excel tablosu hazırla. Aylık gelirim: {tutar}" },

    // ---- Video (the video studio makes a real video of the script Lotus writes: js/video/*)
    { id: "video", name: "video", group: "video", title: "Tanıtım videosu", hint: "Müzikli, gerçek video dosyası",
        text: "{konu} için {30} saniyelik, müzikli bir tanıtım videosu yap." },
    { id: "reels", name: "reels", group: "video", title: "Dikey video (Reels, Shorts)", hint: "9:16, hızlı ve vurucu",
        text: "{konu} hakkında dikey (9:16) bir Reels videosu yap: kısa ve vurucu sahneler, enerjik müzik." },
    { id: "bilgivideo", name: "bilgivideo", group: "video", title: "Bilgi videosu", hint: "Sakin müzik, 6 sahne",
        text: "{konu} konusunu 6 sahnede anlatan, sakin müzikli bir bilgi videosu yap." },
    { id: "kutlama", name: "kutlama", group: "video", title: "Kutlama videosu", hint: "Kare, sıcak mesajlar",
        text: "{isim} için kare (1:1) bir kutlama videosu yap: sıcak mesajlar, neşeli müzik." },

    // ---- Kod
    { id: "html", name: "html", group: "kod", title: "Web sayfası", hint: "Tek dosya, mobil uyumlu",
        text: "{konu} için tek dosyalık, mobil uyumlu, güzel görünen bir HTML sayfası yap ve dosya olarak ver." },
    { id: "kodacikla", name: "kodaçıkla", group: "kod", title: "Kodu açıkla", hint: "Satır satır, hatalarıyla",
        text: "Aşağıdaki kodu anlaşılır şekilde açıkla ve olası hataları belirt.\n\n```\n{kod}\n```" },
    { id: "hata", name: "hata", group: "kod", title: "Hata ayıkla", hint: "Neden + düzeltilmiş kod",
        text: "Bu hatayı çöz. Önce nedenini açıkla, sonra düzeltilmiş kodu ver.\n\nHata: {hata mesajı}\n\nKod:\n```\n{kod}\n```" },

    // ---- Öğren ve planla
    { id: "arastir", name: "araştır", group: "ogren", title: "Derin araştırma", hint: "Çok kaynak okur, kaynaklı rapor yazar",
        text: "🔬 Derin araştırma: {konu}" },
    { id: "quiz", name: "quiz", group: "ogren", title: "Test hazırla", hint: "5 soru + cevap anahtarı",
        text: "{konu} hakkında 5 soruluk çoktan seçmeli bir test hazırla. Cevap anahtarını en sonda ver." },
    { id: "plan", name: "plan", group: "ogren", title: "Plan yap", hint: "Adım adım, gerçekçi",
        text: "{hedef} için adım adım, gerçekçi bir plan yap. Süre: {süre}. Her adım için kısa bir açıklama ver." },
    { id: "karsilastir", name: "karşılaştır", group: "ogren", title: "Karşılaştır", hint: "Tablo + kime uygun",
        text: "{A} ile {B} seçeneklerini karşılaştır: artılarını, eksilerini ve hangisinin kime uygun olduğunu bir tabloyla göster." }
];

// ----------------------------------------------------------
// Matching
// ----------------------------------------------------------

const FOLD = { "ç": "c", "ğ": "g", "ı": "i", "ö": "o", "ş": "s", "ü": "u", "â": "a", "î": "i", "û": "u", "İ": "i" };

/** "Özgeçmiş" → "ozgecmis": lower case (Turkish rules), no accents, letters and digits only. */
export function foldText(value) {

    return String(value ?? "")
        .toLocaleLowerCase("tr-TR")
        .replace(/[çğıöşüâîûİ]/g, char => FOLD[char] ?? char)
        .replace(/̇/g, "")
        .replace(/[^a-z0-9]/g, "");
}

/**
 * The text after the "/" when the whole message box holds just one "/command" word;
 * null when the box holds anything else (a space, a second line, a sentence).
 */
export function slashQuery(value) {

    const text = String(value ?? "");

    if (!/^\/[^\s/]{0,24}$/u.test(text)) return null;

    return text.slice(1);
}

const groupLabel = key => GROUPS.find(group => group.key === key)?.label ?? "";

/** Templates that match the query, best first. An empty query lists them all in menu order. */
export function filterTemplates(templates, query) {

    const needle = foldText(query);

    if (!needle) return [...templates];

    const scored = [];

    templates.forEach((template, index) => {

        const name = foldText(template.name);
        const group = foldText(`${template.group}${groupLabel(template.group)}`);
        const title = foldText(template.title);

        let score = -1;

        if (name.startsWith(needle)) score = 0;
        else if (name.includes(needle)) score = 1;
        else if (group.startsWith(needle) || group.includes(needle)) score = 2;
        else if (title.includes(needle)) score = 3;
        else if (foldText(`${template.hint ?? ""}${template.text}`).includes(needle)) score = 4;

        if (score >= 0) scored.push({ template, score, index });
    });

    return scored.sort((a, b) => a.score - b.score || a.index - b.index).map(item => item.template);
}

/** Templates in menu sections: [{ key, label, items }]. */
export function groupTemplates(templates) {

    const sections = [];

    for (const group of GROUPS) {

        const items = templates.filter(template => template.group === group.key);

        if (items.length) sections.push({ key: group.key, label: group.label, items });
    }

    return sections;
}

// ----------------------------------------------------------
// Placeholders: {metin}
// ----------------------------------------------------------

/** The first "{label}" at or after `from`, or null. */
export function findPlaceholder(text, from = 0) {

    const pattern = /\{([^{}\n]{1,40})\}/g;

    pattern.lastIndex = Math.max(0, from);

    const match = pattern.exec(String(text ?? ""));

    return match ? { start: match.index, end: match.index + match[0].length, label: match[1] } : null;
}

/** What the message box becomes when a template is chosen: its text, with the first blank selected. */
export function applyTemplate(text) {

    const value = String(text ?? "");

    const blank = findPlaceholder(value);

    return blank ? { value, start: blank.start, end: blank.end } : { value, start: value.length, end: value.length };
}

// ----------------------------------------------------------
// The user's own templates
// ----------------------------------------------------------

/** "/Özet Raporu" → "özet-raporu": a command is lower case letters, digits, "_" and "-". */
export function normalizeName(raw) {

    return String(raw ?? "")
        .trim()
        .replace(/^\/+/, "")
        .toLocaleLowerCase("tr-TR")
        .replace(/\s+/g, "-")
        .replace(/[^\p{L}\p{N}_-]/gu, "")
        .replace(/-{2,}/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, TEMPLATE_LIMITS.name);
}

const cleanTitle = (name, text) => {

    const first = String(text).split("\n").find(line => line.trim()) ?? name;

    return first.trim().slice(0, 44) + (first.trim().length > 44 ? "…" : "");
};

/** What was read from storage → a safe list (right shape, unique names, within limits). */
export function sanitizeUserTemplates(raw) {

    if (!Array.isArray(raw)) return [];

    const taken = new Set(BUILTIN_TEMPLATES.map(template => template.name));

    const list = [];

    for (const entry of raw) {

        if (!entry || typeof entry !== "object") continue;

        const name = normalizeName(entry.name);
        const text = typeof entry.text === "string" ? entry.text.replace(/\r\n?/g, "\n").trim().slice(0, TEMPLATE_LIMITS.text) : "";

        if (!name || !text || taken.has(name)) continue;

        taken.add(name);

        list.push({
            id: typeof entry.id === "string" && /^[\w-]{1,40}$/.test(entry.id) ? entry.id : `u${list.length + 1}${Date.now().toString(36)}`,
            name,
            group: "benim",
            title: cleanTitle(name, text),
            hint: "Kendi şablonun",
            text,
            user: true
        });

        if (list.length >= TEMPLATE_LIMITS.count) break;
    }

    return list;
}

/**
 * Checks a template the user typed.
 * @param {{ name: string, text: string }} input
 * @param {object[]} existing  the user's saved templates
 * @param {{ ignoreId?: string }} [options]  the template being edited (its own name is not a clash)
 * @returns {{ ok: true, template: { name: string, text: string } } | { ok: false, error: string }}
 */
export function validateTemplate(input, existing = [], { ignoreId = "" } = {}) {

    const name = normalizeName(input?.name);

    const text = String(input?.text ?? "").replace(/\r\n?/g, "\n").trim();

    if (!name) return { ok: false, error: "Komuta bir ad ver (harf ve rakam, ör. toplantı)." };

    if (!text) return { ok: false, error: "Şablonun metni boş olamaz." };

    if (text.length > TEMPLATE_LIMITS.text) return { ok: false, error: `Metin en fazla ${TEMPLATE_LIMITS.text} karakter olabilir.` };

    if (BUILTIN_TEMPLATES.some(template => template.name === name)) return { ok: false, error: `"/${name}" hazır şablonlarda var; başka bir ad seç.` };

    if (existing.some(template => template.name === name && template.id !== ignoreId)) return { ok: false, error: `"/${name}" adında bir şablonun zaten var.` };

    if (!ignoreId && existing.length >= TEMPLATE_LIMITS.count) return { ok: false, error: `En fazla ${TEMPLATE_LIMITS.count} şablon saklanabilir.` };

    return { ok: true, template: { name, text } };
}

/** The saved form of the user's templates (what goes to storage). */
export function serializeUserTemplates(templates) {

    return JSON.stringify(templates.map(({ id, name, text }) => ({ id, name, text })));
}

/**
 * ==========================================================
 * Lotus AI — Quick Actions
 * ==========================================================
 * Connects the welcome-screen shortcuts and sidebar About
 * button to real functionality:
 *  - Kod Yaz        → fills a coding-focused starter prompt
 *  - Görsel Oluştur → the Görsel stüdyosu (js/imageStudio.js), then REAL
 *                     image generation (js/imageGen.js)
 *  - Web Analiz     → opens the "Özetle" web tool (js/tools.js):
 *                     a link is fetched and read, or pasted text
 *                     is summarised
 *  - Dosya Analiz   → opens the real file picker (js/attachments.js)
 *  - Belge Hazırla  → the "/" menu on its Belge group (PDF, Word, Excel, PowerPoint)
 *  - Şablonlar      → the "/" prompt templates menu (js/slashMenu.js)
 *  - DevCore        → Lotus DevCore, the AI-assisted terminal (js/devcore/terminal.js)
 * ==========================================================
 */

import chatManager from "./chat.js";
import { openTools } from "./tools.js";
import { showToast } from "./toast.js";
import { openImageStudio } from "./imageStudio.js";
import { IMAGE_PREFIX } from "./imagePolicy.js";
import { openSlashMenu } from "./slashMenu.js";

document.addEventListener("DOMContentLoaded", () => {

    const input = document.getElementById("message-input");
    const aboutModal = document.getElementById("about-modal");

    const setPrompt = text => {

        if (!input) return;

        input.value = text;
        input.focus();
        input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    document.getElementById("quick-docs")?.addEventListener("click", () => openSlashMenu("/belge"));

    document.getElementById("quick-video")?.addEventListener("click", () => openSlashMenu("/video"));

    document.getElementById("quick-templates")?.addEventListener("click", () => openSlashMenu("/"));

    // Lotus DevCore (the terminal) — loaded only when it is opened.
    document.getElementById("quick-devcore")?.addEventListener("click", async () => {

        try {

            const { openDevCore } = await import("./devcore/terminal.js");

            await openDevCore();

        } catch (error) {

            console.warn("Lotus DevCore could not open:", error);

            showToast("Lotus DevCore açılamadı.", "error");
        }
    });

    document.getElementById("quick-code")?.addEventListener("click", () => {
        setPrompt("Birlikte kod yazalım. Ne geliştirmek istiyorsun?");
    });

    document.getElementById("quick-file")?.addEventListener("click", () => {
        // attachments.js owns the actual supported-file picker.
        document.getElementById("attach-button")?.click();
    });

    // ------------------------------------------------------
    // GÖRSEL OLUŞTUR — real image generation
    // ------------------------------------------------------

    document.getElementById("quick-image")?.addEventListener("click", async () => {

        if (chatManager.isGenerating) {

            showToast("Lotus şu an bir yanıt hazırlıyor — bitince tekrar dene.", "info");

            return;
        }

        // The studio: idea + shape + style (the choices are saved and used for this picture).
        const choice = await openImageStudio();

        if (!choice) return;

        if (chatManager.isGenerating) return;

        const prompt = choice.prompt;

        chatManager.addUserMessage(`${IMAGE_PREFIX}${prompt}`);

        chatManager.scrollToBottom(true);

        await chatManager.regenerateImage(prompt);
    });

    // ------------------------------------------------------
    // WEB ANALİZ — the "Özetle" tool
    // ------------------------------------------------------

    document.getElementById("quick-web")?.addEventListener("click", () => openTools("summarize"));

    // ------------------------------------------------------
    // ABOUT
    // ------------------------------------------------------

    document.getElementById("about-button")?.addEventListener("click", event => {

        event.preventDefault();

        aboutModal?.classList.remove("hidden");
    });

    aboutModal?.querySelectorAll(".close-modal").forEach(button => {
        button.addEventListener("click", () => {
            aboutModal.classList.add("hidden");
        });
    });
});

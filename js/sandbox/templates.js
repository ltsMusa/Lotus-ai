/**
 * Lotus AI - Kod Atölyesi: başlangıç şablonları
 * Each one runs as it is, without any outside library or address (the workshop page is isolated).
 */

const page = (title, body) => `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
${body}
  <script src="script.js"></script>
</body>
</html>
`;

const BASE_CSS = `:root { color-scheme: dark; }

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  font-family: system-ui, sans-serif;
  color: #f1eaff;
  background: radial-gradient(circle at 20% 10%, #3b1d6e, #0b0618 60%);
}
`;

export const TEMPLATES = [
    {
        id: "bos",
        title: "Boş sayfa",
        hint: "HTML + CSS + JS, sıfırdan",
        files: [
            { name: "index.html", code: page("Yeni sayfa", `  <main>\n    <h1>Merhaba Lotus 🪷</h1>\n    <p>Burayı düzenle, sağdaki önizleme anında değişir.</p>\n  </main>`) },
            { name: "style.css", code: `${BASE_CSS}\nmain { text-align: center; }\n\nh1 { margin: 0 0 8px; font-size: 2rem; }\n` },
            { name: "script.js", code: `console.log("Sayfa hazır");\n` }
        ]
    },
    {
        id: "sayac",
        title: "Sayaç",
        hint: "Düğme, durum, konsol çıktısı",
        files: [
            { name: "index.html", code: page("Sayaç", `  <main class="card">\n    <p class="label">Sayaç</p>\n    <p id="count" class="count">0</p>\n    <div class="row">\n      <button id="minus" aria-label="Azalt">−</button>\n      <button id="plus" aria-label="Artır">+</button>\n    </div>\n    <button id="reset" class="ghost">Sıfırla</button>\n  </main>`) },
            { name: "style.css", code: `${BASE_CSS}\n.card { width: min(320px, 100%); padding: 28px; text-align: center; border-radius: 22px; background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.12); }\n.label { margin: 0; opacity: .7; }\n.count { margin: 8px 0 18px; font-size: 4.5rem; font-weight: 700; }\n.row { display: flex; gap: 12px; justify-content: center; margin-bottom: 14px; }\nbutton { min-width: 64px; padding: 12px 18px; font-size: 1.4rem; color: #fff; border: 0; border-radius: 14px; background: linear-gradient(135deg, #8b5cf6, #ec4899); cursor: pointer; }\nbutton:active { transform: scale(.96); }\n.ghost { font-size: .95rem; background: transparent; border: 1px solid rgba(255,255,255,.25); }\n` },
            { name: "script.js", code: `let count = 0;\n\nconst view = document.getElementById("count");\n\nfunction show() {\n  view.textContent = count;\n  console.log("Sayaç:", count);\n}\n\ndocument.getElementById("plus").addEventListener("click", () => { count += 1; show(); });\ndocument.getElementById("minus").addEventListener("click", () => { count -= 1; show(); });\ndocument.getElementById("reset").addEventListener("click", () => { count = 0; show(); });\n` }
        ]
    },
    {
        id: "canvas",
        title: "Canvas animasyonu",
        hint: "Zıplayan renkli toplar",
        files: [
            { name: "index.html", code: page("Toplar", `  <canvas id="stage"></canvas>`) },
            { name: "style.css", code: `${BASE_CSS}\nbody { padding: 0; }\ncanvas { width: 100vw; height: 100vh; display: block; touch-action: none; }\n` },
            { name: "script.js", code: `const canvas = document.getElementById("stage");\nconst ctx = canvas.getContext("2d");\n\nlet width = 0;\nlet height = 0;\n\nfunction resize() {\n  const ratio = window.devicePixelRatio || 1;\n  width = canvas.clientWidth;\n  height = canvas.clientHeight;\n  canvas.width = width * ratio;\n  canvas.height = height * ratio;\n  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);\n}\n\nresize();\naddEventListener("resize", resize);\n\nconst balls = Array.from({ length: 24 }, (_, i) => ({\n  x: Math.random() * width,\n  y: Math.random() * height,\n  vx: (Math.random() - .5) * 4,\n  vy: (Math.random() - .5) * 4,\n  r: 10 + Math.random() * 18,\n  hue: i * 15\n}));\n\nfunction add(x, y) {\n  balls.push({ x, y, vx: (Math.random() - .5) * 6, vy: (Math.random() - .5) * 6, r: 12 + Math.random() * 16, hue: Math.random() * 360 });\n  console.log("Top sayısı:", balls.length);\n}\n\ncanvas.addEventListener("pointerdown", event => add(event.clientX, event.clientY));\n\nfunction frame() {\n  ctx.fillStyle = "rgba(11, 6, 24, .25)";\n  ctx.fillRect(0, 0, width, height);\n\n  for (const ball of balls) {\n    ball.x += ball.vx;\n    ball.y += ball.vy;\n\n    if (ball.x < ball.r || ball.x > width - ball.r) ball.vx *= -1;\n    if (ball.y < ball.r || ball.y > height - ball.r) ball.vy *= -1;\n\n    ctx.beginPath();\n    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);\n    ctx.fillStyle = \`hsl(\${ball.hue}, 85%, 62%)\`;\n    ctx.fill();\n  }\n\n  requestAnimationFrame(frame);\n}\n\nframe();\n` }
        ]
    },
    {
        id: "yapilacaklar",
        title: "Yapılacaklar listesi",
        hint: "Ekle, işaretle, sil",
        files: [
            { name: "index.html", code: page("Yapılacaklar", `  <main class="card">\n    <h1>Yapılacaklar</h1>\n    <form id="form">\n      <input id="text" placeholder="Yeni iş…" autocomplete="off" required>\n      <button>Ekle</button>\n    </form>\n    <ul id="list"></ul>\n    <p id="info" class="info"></p>\n  </main>`) },
            { name: "style.css", code: `${BASE_CSS}\n.card { width: min(420px, 100%); padding: 24px; border-radius: 22px; background: rgba(255,255,255,.06); border: 1px solid rgba(255,255,255,.12); }\nh1 { margin: 0 0 14px; font-size: 1.4rem; }\nform { display: flex; gap: 8px; }\ninput { flex: 1; min-width: 0; padding: 12px 14px; color: inherit; border: 1px solid rgba(255,255,255,.2); border-radius: 12px; background: rgba(0,0,0,.25); }\nbutton { padding: 0 16px; color: #fff; border: 0; border-radius: 12px; background: linear-gradient(135deg, #8b5cf6, #ec4899); cursor: pointer; }\nul { margin: 14px 0 0; padding: 0; list-style: none; display: grid; gap: 8px; }\nli { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 12px; background: rgba(255,255,255,.05); }\nli.done span { text-decoration: line-through; opacity: .5; }\nli span { flex: 1; cursor: pointer; }\nli button { padding: 4px 10px; background: transparent; border: 1px solid rgba(255,255,255,.2); }\n.info { margin: 12px 0 0; opacity: .6; font-size: .9rem; }\n` },
            { name: "script.js", code: `const tasks = [{ text: "Lotus Atölyesi'ni dene", done: false }];\n\nconst list = document.getElementById("list");\nconst info = document.getElementById("info");\n\nfunction render() {\n  list.innerHTML = "";\n\n  tasks.forEach((task, index) => {\n    const item = document.createElement("li");\n    item.className = task.done ? "done" : "";\n\n    const label = document.createElement("span");\n    label.textContent = task.text;\n    label.onclick = () => { task.done = !task.done; render(); };\n\n    const remove = document.createElement("button");\n    remove.textContent = "Sil";\n    remove.onclick = () => { tasks.splice(index, 1); render(); };\n\n    item.append(label, remove);\n    list.append(item);\n  });\n\n  const left = tasks.filter(task => !task.done).length;\n\n  info.textContent = \`\${left} iş kaldı\`;\n}\n\ndocument.getElementById("form").addEventListener("submit", event => {\n  event.preventDefault();\n\n  const input = document.getElementById("text");\n\n  tasks.push({ text: input.value.trim(), done: false });\n\n  input.value = "";\n\n  render();\n});\n\nrender();\n` }
        ]
    },
    {
        id: "js",
        title: "JavaScript denemesi",
        hint: "Yalnızca kod, çıktı Konsol'da",
        files: [
            { name: "script.js", code: `// Bu dosya boş bir sayfada çalışır; çıktıyı Konsol sekmesinde gör.\n\nfunction fibonacci(n) {\n  const result = [0, 1];\n\n  while (result.length < n) {\n    result.push(result.at(-1) + result.at(-2));\n  }\n\n  return result.slice(0, n);\n}\n\nconsole.log("İlk 15 Fibonacci sayısı:", fibonacci(15));\n\nconst words = ["lotus", "kod", "atölye", "kod"];\n\nconsole.log("Tekrarsız:", [...new Set(words)]);\nconsole.table(words.map((word, i) => ({ sıra: i + 1, kelime: word, uzunluk: word.length })));\n` }
        ]
    },
    {
        id: "svg",
        title: "SVG çizimi",
        hint: "Vektör çizim ve animasyon",
        files: [
            { name: "cizim.svg", code: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="320" height="320">\n  <defs>\n    <radialGradient id="g" cx="50%" cy="40%" r="70%">\n      <stop offset="0" stop-color="#f0abfc"/>\n      <stop offset="1" stop-color="#7c3aed"/>\n    </radialGradient>\n  </defs>\n  <rect width="200" height="200" rx="28" fill="#12081f"/>\n  <g transform="translate(100 110)" fill="url(#g)">\n    <ellipse rx="16" ry="48" transform="rotate(-50)"/>\n    <ellipse rx="16" ry="48" transform="rotate(50)"/>\n    <ellipse rx="18" ry="58"/>\n    <ellipse rx="14" ry="40" transform="rotate(-25)"/>\n    <ellipse rx="14" ry="40" transform="rotate(25)"/>\n    <animateTransform attributeName="transform" type="scale" values="1;1.06;1" dur="3s" repeatCount="indefinite" additive="sum"/>\n  </g>\n</svg>\n` }
        ]
    }
];

export const templateById = id => TEMPLATES.find(template => template.id === id) ?? TEMPLATES[0];

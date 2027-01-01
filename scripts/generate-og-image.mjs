// scripts/generate-og-image.mjs
//
// Pre-renderiza las piezas fijas de la tarjeta Open Graph (1200×630, estética
// «Asfalto») usando Chromium local (playwright-core) + las fuentes reales del
// proyecto (`public/fonts/mona-sans` y `geist-mono`) + la silueta del logo
// (`assets/brand-logo-source.png`).
//
// Por qué se pre-renderiza aquí y no en el servidor: el runtime serverless de
// Vercel no trae fuentes y rasterizar texto allí devuelve cajitas (tofu).
//
// Produce:
//   1. api/_lib/og-overlay.js  → OVERLAY_PNG_BASE64 (capa 1200×630 con hueco
//      redondeado transparente para la foto a color + píldora «INTENTO 1 / 5»
//      flotando encima) y MARCADORES_BASE64 (las seis tarjetas 1/5…5/5, X/5).
//   2. public/og-image.jpg     → respaldo estático completo compuesto por la
//      misma `componerTarjetaOG` que usa `api/og-image.js`.
//
// Uso:
//   npm run og:build

import { createServer } from "node:http";
import { access, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import sharp from "sharp";
import {
  W,
  H,
  FOTO_X,
  FOTO_Y,
  FOTO_W,
  FOTO_H,
  FOTO_R,
  CARD_X,
  CARD_Y,
  CARD_W,
  CARD_H,
  CARD_R,
  CLAVES_MARCADOR,
  componerTarjetaOG,
} from "../api/_lib/og-card.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const MASTER = resolve(ROOT, "assets/brand-logo-source.png");
const SPLASH_CAR = resolve(ROOT, "public/splash-car.jpg");
const FONTS_DIR = resolve(ROOT, "public/fonts");
const OUT_OVERLAY = resolve(ROOT, "api/_lib/og-overlay.js");
const OUT_JPG = resolve(ROOT, "public/og-image.jpg");

async function existe(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function abrirNavegador() {
  const candidatos = [
    process.env.CDD_CHROMIUM,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  for (const executablePath of candidatos) {
    if (await existe(executablePath)) {
      return chromium.launch({ executablePath });
    }
  }
  return chromium.launch({ channel: "chrome" });
}

function iniciarServidorFuentes() {
  return new Promise((resolveServer) => {
    const server = createServer(async (req, res) => {
      try {
        const name = (req.url || "/").replace(/^\/+/, "").split("?")[0];
        const data = await readFile(join(FONTS_DIR, name));
        res.writeHead(200, { "Content-Type": "font/woff2" });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveServer({ server, fontBase: `http://127.0.0.1:${port}` });
    });
  });
}

// Extrae la silueta del coupé desde assets/brand-logo-source.png en blanco
// hueso (#f5f6f7), igual que scripts/gen-store-graphics.mjs.
async function siluetaBlancaBase64() {
  const { data, info } = await sharp(MASTER)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const px = info.width * info.height;
  const out = Buffer.alloc(px * 4);
  for (let i = 0; i < px; i++) {
    const s = i * 4;
    const r = data[s], g = data[s + 1], b = data[s + 2], a = data[s + 3];
    const esRojo = r - g > 40 && r - b > 40;
    out[s] = 245;
    out[s + 1] = 246;
    out[s + 2] = 247;
    out[s + 3] = esRojo ? 0 : a;
  }

  const buf = await sharp(out, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .trim()
    .png()
    .toBuffer();

  return buf.toString("base64");
}

function cssFuentes(fontBase) {
  return `
  @font-face {
    font-family: 'Mona Sans';
    src: url('${fontBase}/mona-sans-normal-400-700-latin.woff2') format('woff2');
    font-weight: 400 700;
    font-style: normal;
  }
  @font-face {
    font-family: 'Geist Mono';
    src: url('${fontBase}/geist-mono-normal-400-600-latin.woff2') format('woff2');
    font-weight: 400 600;
    font-style: normal;
  }`;
}

// Capa base (1200×630 opaca): fondo Asfalto, identidad de marca, tarjeta
// genérica inferior (cuando se comparte la home sin `?r=`) y bisel derecho.
// El hueco de la foto se perfora después con sharp `dest-out` para obtener
// esquinas redondeadas antialiaseadas exactas.
function htmlBase(fontBase, carB64) {
  const bezelX = FOTO_X - 12;
  const bezelY = FOTO_Y - 12;
  const bezelW = FOTO_W + 24;
  const bezelH = FOTO_H + 24;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${cssFuentes(fontBase)}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${W}px;
    height: ${H}px;
    overflow: hidden;
    background: #121316;
    font-family: 'Mona Sans', system-ui, sans-serif;
    color: #f5f6f7;
    -webkit-font-smoothing: antialiased;
  }
  .lienzo {
    position: relative;
    width: ${W}px;
    height: ${H}px;
    background:
      radial-gradient(640px 460px at 18% 14%, rgba(255, 74, 31, 0.16), transparent 68%),
      linear-gradient(135deg, #181a1e 0%, #101114 100%);
  }
  .izq {
    position: absolute;
    left: ${CARD_X}px;
    top: 46px;
    width: ${CARD_W}px;
  }
  .marca-fila {
    display: flex;
    align-items: center;
    gap: 14px;
    margin-bottom: 18px;
  }
  .mini-coche {
    width: 72px;
    height: auto;
    display: block;
  }
  .kicker {
    font-family: 'Geist Mono', monospace;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.14em;
    color: #ff5d36;
    text-transform: uppercase;
  }
  h1 {
    font-size: 66px;
    font-weight: 700;
    line-height: 1.02;
    letter-spacing: -0.028em;
    color: #f5f6f7;
  }
  .rayas {
    width: 184px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin: 18px 0 18px;
  }
  .r1 { height: 5px; border-radius: 2px; background: #ff4a1f; }
  .r2 { height: 2px; border-radius: 2px; background: #ff4a1f; opacity: 0.72; }
  .sub {
    font-size: 22px;
    font-weight: 400;
    line-height: 1.35;
    color: #a3a9b5;
  }

  /* Tarjeta genérica (visible solo cuando NO se superpone un marcador ?r=) */
  .tarjeta-generica {
    position: absolute;
    left: ${CARD_X}px;
    top: ${CARD_Y}px;
    width: ${CARD_W}px;
    height: ${CARD_H}px;
    background: #1b1e22;
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: ${CARD_R}px;
    padding: 28px 30px;
    display: flex;
    align-items: center;
    gap: 28px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  }
  .mini-rejilla {
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: none;
  }
  .mini-fila {
    display: flex;
    gap: 8px;
  }
  .celda {
    width: 34px;
    height: 34px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    font-weight: 700;
    background: #2a2e35;
    color: #8b929e;
  }
  .celda.ambar { background: #8f560d; color: #f5f6f7; }
  .celda.verde { background: #3fcf8e; color: #121316; }
  .gen-texto {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .gen-kicker {
    font-family: 'Geist Mono', monospace;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #e8c86e;
  }
  .gen-titulo {
    font-size: 24px;
    font-weight: 700;
    line-height: 1.2;
    color: #f5f6f7;
    letter-spacing: -0.015em;
  }
  .gen-pie {
    font-size: 16px;
    color: #a3a9b5;
  }

  /* Pie con dominio */
  .dominio {
    position: absolute;
    left: ${CARD_X}px;
    top: 562px;
    font-family: 'Geist Mono', monospace;
    font-size: 16px;
    font-weight: 500;
    letter-spacing: 0.06em;
    color: #8b929e;
  }

  /* Bisel derecho alrededor del hueco de fotografía */
  .bisel {
    position: absolute;
    left: ${bezelX}px;
    top: ${bezelY}px;
    width: ${bezelW}px;
    height: ${bezelH}px;
    background: #1e2024;
    border: 1px solid rgba(255, 255, 255, 0.10);
    border-radius: 22px;
    box-shadow:
      0 26px 60px rgba(0, 0, 0, 0.65),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
</style>
</head>
<body>
  <div class="lienzo">
    <div class="izq">
      <div class="marca-fila">
        <img class="mini-coche" src="data:image/png;base64,${carB64}" alt="" />
        <span class="kicker">RETO DIARIO DE MOTOR</span>
      </div>
      <h1>Coche del Día</h1>
      <div class="rayas">
        <div class="r1"></div>
        <div class="r2"></div>
      </div>
      <p class="sub">Adivina marca, modelo y año en 5 intentos.</p>
    </div>

    <div class="tarjeta-generica">
      <div class="mini-rejilla">
        <div class="mini-fila">
          <div class="celda ambar">~</div>
          <div class="celda">✕</div>
          <div class="celda">✕</div>
        </div>
        <div class="mini-fila">
          <div class="celda verde">✓</div>
          <div class="celda verde">✓</div>
          <div class="celda verde">✓</div>
        </div>
      </div>
      <div class="gen-texto">
        <span class="gen-kicker">ZOOM PROGRESIVO</span>
        <span class="gen-titulo">¿Qué coche es hoy?</span>
        <span class="gen-pie">Un reto nuevo cada 24 h · Gratis</span>
      </div>
    </div>

    <div class="dominio">cochedeldia.com</div>
    <div class="bisel"></div>
  </div>
</body>
</html>`;
}

// Cromo transparente que va ENCIMA de la foto viva: la píldora «INTENTO 1 / 5»
// en la esquina superior derecha del recorte + un filete interior sutil que
// limpia el encuentro con fotos muy oscuras o muy claras.
function htmlCromoSobreFoto(fontBase) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${cssFuentes(fontBase)}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${W}px;
    height: ${H}px;
    overflow: hidden;
    background: transparent;
    -webkit-font-smoothing: antialiased;
  }
  .marco-foto {
    position: absolute;
    left: ${FOTO_X}px;
    top: ${FOTO_Y}px;
    width: ${FOTO_W}px;
    height: ${FOTO_H}px;
    border-radius: ${FOTO_R}px;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.10);
  }
  .pill {
    position: absolute;
    top: 16px;
    right: 16px;
    background: rgba(18, 19, 22, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #f5f6f7;
    font-family: 'Geist Mono', monospace;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.08em;
    padding: 8px 14px;
    border-radius: 999px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  }
</style>
</head>
<body>
  <div class="marco-foto">
    <div class="pill">INTENTO 1 / 5</div>
  </div>
</body>
</html>`;
}

// Tarjeta de marcador pre-renderizada (528×224) para las seis variantes
// 1/5…5/5 y X/5. La mitad derecha queda despejada para que `dibujarRejilla()`
// estampe allí los intentos reales del jugador en tiempo de ejecución.
const META_MARCADOR = {
  "1": {
    kicker: "A QUEMARROPA",
    kickerColor: "#e8c86e",
    scoreColor: "#e8c86e",
    pique: "A la primera. ¿Te atreves?",
  },
  "2": {
    kicker: "RESUELTO",
    kickerColor: "#3fcf8e",
    scoreColor: "#f5f6f7",
    pique: "¿Lo sacas en menos?",
  },
  "3": {
    kicker: "RESUELTO",
    kickerColor: "#3fcf8e",
    scoreColor: "#f5f6f7",
    pique: "¿Lo sacas en menos?",
  },
  "4": {
    kicker: "SALVADO",
    kickerColor: "#3fcf8e",
    scoreColor: "#f5f6f7",
    pique: "¿Lo sacas en menos?",
  },
  "5": {
    kicker: "AL LÍMITE",
    kickerColor: "#e8c86e",
    scoreColor: "#f5f6f7",
    pique: "¿Lo sacas en menos?",
  },
  X: {
    kicker: "SIN RESOLVER",
    kickerColor: "#f86852",
    scoreColor: "#f86852",
    pique: "Hoy es un hueso. ¿Puedes?",
  },
};

function htmlMarcador(fontBase, clave) {
  const m = META_MARCADOR[clave];
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  ${cssFuentes(fontBase)}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${CARD_W}px;
    height: ${CARD_H}px;
    overflow: hidden;
    background: transparent;
    font-family: 'Mona Sans', system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    position: relative;
    width: ${CARD_W}px;
    height: ${CARD_H}px;
    background: #1b1e22;
    border: 1px solid rgba(255, 255, 255, 0.11);
    border-radius: ${CARD_R}px;
    padding: 26px 28px;
    display: flex;
    align-items: center;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  }
  .col-izq {
    width: 288px;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .kicker {
    font-family: 'Geist Mono', monospace;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.12em;
    color: ${m.kickerColor};
    margin-bottom: 6px;
  }
  .score {
    font-size: 86px;
    font-weight: 700;
    line-height: 0.94;
    letter-spacing: -0.03em;
    color: ${m.scoreColor};
    font-variant-numeric: tabular-nums;
  }
  .pique {
    margin-top: 12px;
    font-size: 19px;
    font-weight: 500;
    color: #c1c7d0;
    line-height: 1.25;
  }
  .divisor {
    position: absolute;
    left: 322px;
    top: 26px;
    bottom: 26px;
    width: 1px;
    background: rgba(255, 255, 255, 0.09);
  }
</style>
</head>
<body>
  <div class="card">
    <div class="col-izq">
      <div class="kicker">${m.kicker}</div>
      <div class="score">${clave}/5</div>
      <div class="pique">${m.pique}</div>
    </div>
    <div class="divisor"></div>
  </div>
</body>
</html>`;
}

async function screenshotHtml(browser, width, height, html, omitBackground = false) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  const buf = await page.screenshot({ type: "png", omitBackground });
  await context.close();
  return buf;
}

// Recorte cuadrado del splash-car para el respaldo estático public/og-image.jpg
// (encuadre atractivo del frontal del Skyline GT-R, coherente con el intento 1).
async function recorteSplashRespaldo() {
  const meta = await sharp(SPLASH_CAR).metadata();
  const lado = Math.round(Math.min(meta.width, meta.height) * 0.72);
  const left = Math.max(0, Math.round(meta.width * 0.12));
  const top = Math.max(0, Math.round((meta.height - lado) * 0.62));
  return sharp(SPLASH_CAR)
    .extract({
      left,
      top,
      width: Math.min(lado, meta.width - left),
      height: Math.min(lado, meta.height - top),
    })
    .toBuffer();
}

async function generate() {
  const { server, fontBase } = await iniciarServidorFuentes();
  const browser = await abrirNavegador();

  try {
    const carB64 = await siluetaBlancaBase64();

    // 1) Capa base + perforación redondeada del hueco de foto + píldora encima.
    const basePng = await screenshotHtml(browser, W, H, htmlBase(fontBase, carB64), false);
    const cromoPng = await screenshotHtml(browser, W, H, htmlCromoSobreFoto(fontBase), true);

    const mascaraHueco = Buffer.from(
      `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="${FOTO_X}" y="${FOTO_Y}" width="${FOTO_W}" height="${FOTO_H}" rx="${FOTO_R}" ry="${FOTO_R}" fill="#ffffff"/>` +
        `</svg>`
    );

    const perforada = await sharp(basePng)
      .ensureAlpha()
      .composite([{ input: mascaraHueco, blend: "dest-out" }])
      .png()
      .toBuffer();

    const overlayPng = await sharp(perforada)
      .composite([{ input: cromoPng, blend: "over" }])
      .png({ palette: true, quality: 92, compressionLevel: 9 })
      .toBuffer();

    // 2) Los seis marcadores (1/5…5/5, X/5), también con paleta optimizada
    //    para mantener `api/_lib/og-overlay.js` ligero en el bundle serverless.
    const marcadores = {};
    for (const clave of CLAVES_MARCADOR) {
      const raw = await screenshotHtml(
        browser,
        CARD_W,
        CARD_H,
        htmlMarcador(fontBase, clave),
        true
      );
      const opt = await sharp(raw)
        .png({ palette: true, quality: 92, compressionLevel: 9 })
        .toBuffer();
      marcadores[clave] = opt.toString("base64");
    }

    const pesoMarcadores = Object.values(marcadores).reduce((n, b) => n + b.length, 0);

    const modulo = `// api/_lib/og-overlay.js
// GENERADO — no editar a mano. Se regenera con: npm run og:build
//
// La capa fija de la tarjeta Open Graph (${W}×${H}, estética «Asfalto»), ya
// rasterizada con Mona Sans + Geist Mono: identidad de marca, bisel con hueco
// transparente para la foto a todo color y píldora «INTENTO 1 / 5». Más los
// seis marcadores (1/5…5/5, X/5). El porqué completo, en api/_lib/og-card.js.
export const OVERLAY_PNG_BASE64 =
  "${overlayPng.toString("base64")}";

export const MARCADORES_BASE64 = {
${CLAVES_MARCADOR.map((k) => `  "${k}":\n    "${marcadores[k]}",`).join("\n")}
};
`;
    await writeFile(OUT_OVERLAY, modulo, "utf8");
    console.log(
      `✓ ${OUT_OVERLAY} (capa ${Math.round(overlayPng.length / 1024)} KB + ` +
        `${CLAVES_MARCADOR.length} marcadores, ${Math.round(pesoMarcadores / 1024)} KB en base64)`
    );

    // 3) Respaldo estático (public/og-image.jpg) usando la capa RECIÉN
    //    generada en memoria. Antes se hacía un import dinámico de og-card.js
    //    con ?v=..., pero Node seguía cacheando el import estático interno de
    //    ./og-overlay.js y el respaldo salía con la piel anterior en la primera
    //    ejecución. Pasando los buffers explícitos el script es idempotente en
    //    una sola pasada.
    const fotoRespaldo = await recorteSplashRespaldo();
    const tarjeta = await componerTarjetaOG(fotoRespaldo, {
      overlayBase64: overlayPng.toString("base64"),
      marcadoresBase64: marcadores,
    });
    await writeFile(OUT_JPG, tarjeta);
    console.log(`✓ ${OUT_JPG} (${W}×${H}, ${Math.round(tarjeta.length / 1024)} KB)`);
  } finally {
    await browser.close();
    server.close();
  }
}

generate().catch((err) => {
  console.error("[og-image] ERROR:", err);
  process.exit(1);
});

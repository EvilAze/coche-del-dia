// api/_lib/og-card.js
// Composición de la tarjeta Open Graph (1200×630) en la estética «Asfalto».
//
// Dos consumidores:
//   · api/og-image.js               → la tarjeta VIVA, con el recorte a todo
//                                     color del intento 1 del coche de hoy,
//                                     la rejilla del jugador y la píldora de
//                                     percentil («TOP X% HOY» / «SOLO EL X%
//                                     LO SACÓ») calculada desde daily_stats.
//   · scripts/generate-og-image.mjs → la capa fija pre-renderizada (con Mona
//                                     Sans + Geist Mono locales) y el respaldo
//                                     estático (public/og-image.jpg).
// Una sola geometría: generador y servidor importan las mismas constantes de
// posición, así no pueden divergir nunca.
//
// POR QUÉ EL TEXTO NO SE DIBUJA EN TIEMPO DE EJECUCIÓN
//   El runtime de producción no depende de fuentes instaladas en el SO. Toda
//   la tipografía —wordmark, píldora «INTENTO 1 / 5», los seis marcadores
//   1/5…X/5 y los glifos monoespaciados (0-9, %, «TOP », « HOY», «SOLO EL »,
//   « LO SACÓ») en Geist Mono— se pre-renderiza en `npm run og:build` dentro
//   de `og-overlay.js`. En el servidor solo se redimensiona la foto a color,
//   se colocan los sprites pre-renderizados y se rasteriza la rejilla con
//   <rect> y <path> puros (cero fuentes).

import sharp from "sharp";
// Import de NAMESPACE a propósito: permite que el generador arranque aunque el
// overlay anterior aún no exporte un campo nuevo, y que la tarjeta degrade sin
// romper si faltan marcadores o sprites.
import * as capa from "./og-overlay.js";

const OVERLAY_PNG_BASE64 = capa.OVERLAY_PNG_BASE64;
const MARCADORES_BASE64 = capa.MARCADORES_BASE64 ?? {};
const BADGE_SPRITES = capa.BADGE_SPRITES ?? null;

export const W = 1200;
export const H = 630;

// Fondo grafito «Asfalto» (misma familia que DESIGN.md y play-feature-graphic).
export const BG_ASFALTO = "#121316";

// Hueco transparente de la fotografía del coche (lado derecho, dentro del
// bisel oscuro). Casi cuadrado para respetar el recorte 1:1 del intento 1.
export const FOTO_X = 646;
export const FOTO_Y = 46;
export const FOTO_W = 508;
export const FOTO_H = 538;
export const FOTO_R = 14;

// Tarjeta de resultado compartido (lado izquierdo inferior). Cuando hay `?r=`,
// el PNG pre-renderizado del marcador (1/5…X/5) sustituye la tarjeta genérica
// ocupando exactamente esta caja, y a su derecha se dibuja la rejilla viva.
export const CARD_X = 56;
export const CARD_Y = 312;
export const CARD_W = 528;
export const CARD_H = 224;
export const CARD_R = 18;

// Píldora dinámica de percentil («TOP 14% HOY» / «SOLO EL 31% LO SACÓ»)
// situada debajo del marcador grande dentro de la tarjeta de resultado.
export const BADGE_X = CARD_X + 28;
export const BADGE_Y = CARD_Y + 154;
export const BADGE_H = 36;
export const BADGE_R = 8;
export const BADGE_PAD_X = 14;
export const BADGE_SPRITE_H = 24;

// Mínimo de partidas en daily_stats para enseñar el porcentaje (misma regla
// que src/components/configurator/dailyStats.jsx).
const MIN_GAMES_BADGE = 5;

// Zona reservada a la rejilla de intentos dentro de la tarjeta de resultado.
const GRID_CENTER_X = CARD_X + 422;
const GRID_CENTER_Y = CARD_Y + Math.round(CARD_H / 2);

// Tokens «Asfalto» noche para los cuadros de veredicto (DESIGN.md §2).
const VERDE = "#3fcf8e";
const VERDE_TINTA = "#121316";
const FALLO_BG = "#2a2e35";
const FALLO_TINTA = "#8b929e";

/** Las seis claves posibles de marcador. El generador itera sobre esto. */
export const CLAVES_MARCADOR = ["1", "2", "3", "4", "5", "X"];

// Recorte limpio a TODO COLOR: sin grayscale ni tint, para conservar el color
// real de pintura del coche tal y como el jugador lo verá un segundo después.
async function procesarFoto(entrada) {
  return sharp(entrada)
    .resize(FOTO_W, FOTO_H, { fit: "cover", position: "center" })
    .toBuffer();
}

// Rejilla de veredicto «Asfalto» (3 columnas × 1..5 filas) dibujada con formas
// vectoriales puras (<rect> + <path>), cero texto.
function dibujarRejilla(intentos) {
  if (!intentos?.length) return null;
  const filas = intentos.slice(0, 5);
  const n = filas.length;

  const cell = n >= 5 ? 27 : 32;
  const gap = n >= 5 ? 6 : 7;
  const radio = n >= 5 ? 6 : 7;

  const totalW = 3 * cell + 2 * gap;
  const totalH = n * cell + (n - 1) * gap;
  const x0 = Math.round(GRID_CENTER_X - totalW / 2);
  const y0 = Math.round(GRID_CENTER_Y - totalH / 2);

  const nodos = filas
    .map((fila, f) =>
      [fila.marca, fila.modelo, fila.anio]
        .map((ok, c) => {
          const x = x0 + c * (cell + gap);
          const y = y0 + f * (cell + gap);
          if (ok) {
            const p1x = (x + cell * 0.27).toFixed(1);
            const p1y = (y + cell * 0.52).toFixed(1);
            const p2x = (x + cell * 0.44).toFixed(1);
            const p2y = (y + cell * 0.69).toFixed(1);
            const p3x = (x + cell * 0.74).toFixed(1);
            const p3y = (y + cell * 0.34).toFixed(1);
            return (
              `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="${radio}" fill="${VERDE}"/>` +
              `<path d="M${p1x} ${p1y} L${p2x} ${p2y} L${p3x} ${p3y}" fill="none" stroke="${VERDE_TINTA}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/>`
            );
          }
          const m = cell * 0.33;
          const x1 = (x + m).toFixed(1);
          const y1 = (y + m).toFixed(1);
          const x2 = (x + cell - m).toFixed(1);
          const y2 = (y + cell - m).toFixed(1);
          return (
            `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="${radio}" fill="${FALLO_BG}"/>` +
            `<path d="M${x1} ${y1} L${x2} ${y2} M${x2} ${y1} L${x1} ${y2}" fill="none" stroke="${FALLO_TINTA}" stroke-width="2.2" stroke-linecap="round"/>`
          );
        })
        .join("")
    )
    .join("");

  return Buffer.from(
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${nodos}</svg>`
  );
}

/**
 * Clave del marcador para una partida: "1".."5" si se resolvió, "X" si no.
 * Ganar = el último intento con las tres celdas acertadas, misma definición que
 * usa buildShareText para su "N/5".
 */
export function claveMarcador(intentos) {
  if (!intentos?.length) return null;
  const ultimo = intentos[intentos.length - 1];
  const gano = Boolean(ultimo.marca && ultimo.modelo && ultimo.anio);
  return gano ? String(Math.min(5, intentos.length)) : "X";
}

/**
 * Calcula qué píldora estadística corresponde mostrar dentro de la tarjeta OG
 * a partir de los intentos de la partida y la fila `daily_stats` del día.
 * Acepta tanto el formato de tabla Supabase (`total_games`, `attempt_1`…) como
 * el formato normalizado (`totalGames`, `distribution`).
 *
 * @returns {{ tipo: "top"|"solo", pct: number } | null}
 */
export function calcularBadge(intentos, dailyStats) {
  const clave = claveMarcador(intentos);
  if (!clave || !dailyStats) return null;

  const totalGames = Number(dailyStats.total_games ?? dailyStats.totalGames ?? 0);
  if (!Number.isFinite(totalGames) || totalGames < MIN_GAMES_BADGE) return null;

  const wins = Number(dailyStats.wins ?? 0);
  const losses = Number(dailyStats.losses ?? 0);
  const dist = Array.isArray(dailyStats.distribution)
    ? dailyStats.distribution.map((n) => Number(n) || 0)
    : [
        Number(dailyStats.attempt_1) || 0,
        Number(dailyStats.attempt_2) || 0,
        Number(dailyStats.attempt_3) || 0,
        Number(dailyStats.attempt_4) || 0,
        Number(dailyStats.attempt_5) || 0,
      ];

  if (clave !== "X") {
    const attempts = Number(clave);
    let worse = losses;
    for (let i = attempts; i < 5; i++) worse += dist[i] || 0;
    const betterThanPct = Math.round((worse / totalGames) * 100);
    // Solo mostramos «TOP X% HOY» cuando el resultado está en la mitad
    // superior del día (Top 1%..Top 50%): evita etiquetas poco favorecedoras.
    if (betterThanPct >= 50) {
      return { tipo: "top", pct: Math.max(1, Math.min(50, 100 - betterThanPct)) };
    }
    return null;
  }

  // En derrota: si hoy fue un coche difícil (≤65% de acierto), el dato valida
  // la dificultad en la tarjeta sin necesidad de texto extra en el chat.
  const winRate = Math.round((wins / totalGames) * 100);
  if (winRate > 0 && winRate <= 65) {
    return { tipo: "solo", pct: winRate };
  }
  return null;
}

// Construye las capas sharp (fondo de píldora SVG + sprites de texto Geist
// Mono pre-renderizados) para la píldora de percentil. Si falta algún sprite,
// degrada en silencio devolviendo [].
function construirCapasBadge(badge, sprites) {
  if (!sprites) return [];

  // Sin estadísticas suficientes aún (madrugada o 5/5 fácil): etiqueta sobria
  // para mantener equilibrada la columna izquierda de la tarjeta.
  if (!badge) {
    const s = sprites.fallback;
    if (!s?.b64) return [];
    const pillW = s.w + BADGE_PAD_X * 2;
    const pillSvg = Buffer.from(
      `<svg width="${pillW}" height="${BADGE_H}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect x="0.5" y="0.5" width="${pillW - 1}" height="${BADGE_H - 1}" rx="${BADGE_R}" fill="#252930" stroke="#3c4149" stroke-width="1"/>` +
        `</svg>`
    );
    return [
      { input: pillSvg, top: BADGE_Y, left: BADGE_X },
      {
        input: Buffer.from(s.b64, "base64"),
        top: BADGE_Y + Math.round((BADGE_H - s.h) / 2),
        left: BADGE_X + BADGE_PAD_X,
      },
    ];
  }

  const esTop = badge.tipo === "top";
  const paleta = esTop ? sprites.oro : sprites.rojo;
  const pre = esTop ? sprites.topPre : sprites.soloPre;
  const suf = esTop ? sprites.topSuf : sprites.soloSuf;
  if (!paleta || !pre?.b64 || !suf?.b64) return [];

  const chars = `${Math.max(1, Math.min(99, Math.round(badge.pct)))}%`.split("");
  const secuencia = [pre];
  for (const ch of chars) {
    const sp = paleta[ch];
    if (!sp?.b64) return [];
    secuencia.push(sp);
  }
  secuencia.push(suf);

  const textoW = secuencia.reduce((acc, s) => acc + s.w, 0);
  const pillW = textoW + BADGE_PAD_X * 2;
  const fill = esTop ? "rgba(232, 200, 110, 0.14)" : "rgba(248, 104, 82, 0.14)";
  const stroke = esTop ? "rgba(232, 200, 110, 0.40)" : "rgba(248, 104, 82, 0.40)";

  const pillSvg = Buffer.from(
    `<svg width="${pillW}" height="${BADGE_H}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect x="0.5" y="0.5" width="${pillW - 1}" height="${BADGE_H - 1}" rx="${BADGE_R}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>` +
      `</svg>`
  );

  const capas = [{ input: pillSvg, top: BADGE_Y, left: BADGE_X }];
  let x = BADGE_X + BADGE_PAD_X;
  for (const sp of secuencia) {
    capas.push({
      input: Buffer.from(sp.b64, "base64"),
      top: BADGE_Y + Math.round((BADGE_H - sp.h) / 2),
      left: x,
    });
    x += sp.w;
  }
  return capas;
}

/**
 * Compone la tarjeta completa (1200×630 JPEG):
 *   1. Lienzo base grafito «Asfalto».
 *   2. Foto del coche del día A TODO COLOR colocada en el hueco derecho.
 *   3. Capa fija «Asfalto» por encima (enmascara las esquinas redondeadas del
 *      hueco de foto y pinta el bisel, el wordmark y la píldora «INTENTO 1 / 5»).
 *   4. Si hay partida (`intentos`), la tarjeta pre-renderizada del marcador
 *      (1/5…X/5), la píldora viva de percentil («TOP X% HOY» / «SOLO EL X% LO
 *      SACÓ») y la rejilla vectorial viva.
 *
 * @param {Buffer|string} foto  Bytes de la imagen (o ruta, para el script).
 * @param {object} [opciones]
 * @param {Array}  [opciones.intentos]    Partida decodificada (result-code.js).
 * @param {object} [opciones.dailyStats]  Fila de `daily_stats` para el Top %.
 * @returns {Promise<Buffer>} JPEG 1200×630.
 */
export async function componerTarjetaOG(
  foto,
  {
    intentos = null,
    dailyStats = null,
    overlayBase64 = OVERLAY_PNG_BASE64,
    marcadoresBase64 = MARCADORES_BASE64,
    badgeSprites = BADGE_SPRITES,
  } = {}
) {
  const base = await sharp({
    create: { width: W, height: H, channels: 3, background: BG_ASFALTO },
  })
    .png()
    .toBuffer();

  const fotoColor = await procesarFoto(foto);
  const capaFija = Buffer.from(overlayBase64, "base64");
  const rejilla = dibujarRejilla(intentos);
  const clave = claveMarcador(intentos);
  const marcador = clave && marcadoresBase64?.[clave];

  const capas = [
    { input: fotoColor, top: FOTO_Y, left: FOTO_X },
    { input: capaFija, top: 0, left: 0 },
  ];
  if (marcador) {
    capas.push({
      input: Buffer.from(marcador, "base64"),
      top: CARD_Y,
      left: CARD_X,
    });
    const badge = calcularBadge(intentos, dailyStats);
    capas.push(...construirCapasBadge(badge, badgeSprites));
  }
  if (rejilla) {
    capas.push({ input: rejilla, top: 0, left: 0 });
  }

  return sharp(base)
    .composite(capas)
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}

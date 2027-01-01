// api/_lib/og-card.js
// Composición de la tarjeta Open Graph (1200×630) en la estética «Asfalto».
//
// Dos consumidores:
//   · api/og-image.js               → la tarjeta VIVA, con el recorte a todo
//                                     color del intento 1 del coche de hoy.
//   · scripts/generate-og-image.mjs → la capa fija pre-renderizada (con Mona
//                                     Sans + Geist Mono locales) y el respaldo
//                                     estático (public/og-image.jpg).
// Una sola geometría: generador y servidor importan las mismas constantes de
// posición, así no pueden divergir nunca.
//
// POR QUÉ A TODO COLOR Y SOBRE ASFALTO
//   1. La versión anterior pintaba papel crema y foto en duotono sepia (la
//      piel «Prensa del motor» retirada en oct-2026). En un chat oscuro de
//      WhatsApp/Telegram, la foto en sepia se perdía; para un aficionado al
//      motor, el COLOR DE PINTURA es la mitad del gancho que frena el scroll.
//   2. El hueco de la foto pasa a ser casi cuadrado (508×538), acorde con el
//      recorte cuadrado del intento 1 que saca api/og-image.js: antes (440×630)
//      se comía el 30% lateral del detalle del faro o la llanta.
//
// POR QUÉ EL TEXTO NO SE DIBUJA EN TIEMPO DE EJECUCIÓN
//   El runtime serverless de Vercel no trae fuentes, así que rasterizar <text>
//   en producción devuelve cajitas (tofu). Toda la tipografía —wordmark,
//   etiqueta, pill «INTENTO 1 / 5» y los seis marcadores 1/5…5/5, X/5— se
//   pre-renderiza en `npm run og:build` a PNGs embebidos en `og-overlay.js`.
//   En el servidor solo se redimensiona la foto a color y se rasteriza la
//   rejilla de veredictos con <rect> y <path> puros (cero fuentes).

import sharp from "sharp";
// Import de NAMESPACE a propósito (ver comentario histórico): permite que el
// generador arranque aunque el overlay anterior aún no exporte un campo nuevo,
// y que la tarjeta degrade sin romper si faltan marcadores.
import * as capa from "./og-overlay.js";

const OVERLAY_PNG_BASE64 = capa.OVERLAY_PNG_BASE64;
const MARCADORES_BASE64 = capa.MARCADORES_BASE64 ?? {};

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
// vectoriales puras (<rect> + <path>), cero texto: 100% inmune a la ausencia
// de fuentes en Vercel.
function dibujarRejilla(intentos) {
  if (!intentos?.length) return null;
  const filas = intentos.slice(0, 5);
  const n = filas.length;

  // 5 filas ajustan ligeramente el tamaño para mantener respiración vertical
  // generosa dentro de los 224px de la tarjeta.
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
            // Check centrado en coordenadas proporcionales al cuadro.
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
 * Compone la tarjeta completa (1200×630 JPEG):
 *   1. Lienzo base grafito «Asfalto».
 *   2. Foto del coche del día A TODO COLOR colocada en el hueco derecho.
 *   3. Capa fija «Asfalto» por encima (enmascara las esquinas redondeadas del
 *      hueco de foto y pinta el bisel, el wordmark y la píldora «INTENTO 1 / 5»).
 *   4. Si hay partida (`intentos`), la tarjeta pre-renderizada del marcador
 *      (1/5…X/5 + frase de pique) y encima la rejilla vectorial viva.
 *
 * @param {Buffer|string} foto  Bytes de la imagen (o ruta, para el script).
 * @param {object} [opciones]
 * @param {Array}  [opciones.intentos]  Partida decodificada (result-code.js).
 * @returns {Promise<Buffer>} JPEG 1200×630.
 */
export async function componerTarjetaOG(
  foto,
  {
    intentos = null,
    overlayBase64 = OVERLAY_PNG_BASE64,
    marcadoresBase64 = MARCADORES_BASE64,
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
  }
  if (rejilla) {
    capas.push({ input: rejilla, top: 0, left: 0 });
  }

  return sharp(base)
    .composite(capas)
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}

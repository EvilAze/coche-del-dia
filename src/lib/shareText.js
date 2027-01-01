// src/lib/shareText.js
// Generación PURA del texto que el jugador comparte. Extraído de useGame.js
// para poder testearlo sin montar el hook ni React, y para ser la FUENTE ÚNICA
// de la rejilla compartible.
//
// ─── POR QUÉ ESTE FORMATO (Plantilla A · "El Pique de Grupo") ────────────────
// Este texto se pega sobre todo en grupos de WhatsApp y Telegram de motor,
// donde el espacio vertical importa (si ocupa media pantalla, se siente spam)
// y lo que dispara clics nuevos es el PIQUE de conocimiento:
//
//   1. CABECERA → "Coche del Día · DD/MM · N/5 (Top X% hoy)"
//      · En la vista previa de un chat solo se lee la primera línea, así que
//        marcador y contexto de dificultad van ahí.
//      · En victoria, si el jugador quedó en el Top 50% del día (dato real de
//        /api/daily-stats, ya cargado en EndScreen), se muestra "(Top X% hoy)".
//        Un "2/5" solo no dice si el coche era fácil o un hueso; el percentil
//        lo convierte en estatus verificable.
//      · En derrota, si el coche fue duro (winRate <= 60%), se muestra
//        "(solo lo sacó el X%)": quita la vergüenza de compartir un fallo y lo
//        convierte en reto de dificultad.
//   2. REJILLA  →
//      · En victoria: una línea por intento (✅ acierto · 🟨 mismo país · ❌ fallo).
//      · En derrota: los 5 intentos COLAPSADOS en una sola línea separados por
//        " · " para no robar 8 líneas verticales a un canal de Telegram y
//        enseñar de un vistazo el "casi lo saco".
//   3. REMATE   → una línea corta de pique (sin spoiler), adaptada a 1/5,
//      victoria normal o derrota (si se quedó a un dato o si el coche es duro).
//   4. ENLACE   → SIEMPRE la última línea, sin texto alrededor:
//      `cochedeldia.com/r/DD-MM/CODIGO`.
//      · La fecha (DD-MM) rompe la caché de preview de Telegram/WhatsApp cada
//        día para que enseñen el recorte del coche de HOY, no uno antiguo.
//      · El código (encodeResult) lo intercepta middleware.js y sirve la
//        tarjeta OG personalizada de esa partida (/api/og-image?d=…&r=…).
//      · Si no hay intentos (entrada vacía/defensiva), cae al dominio a secas.

import { getMadridDateStr } from "./dates";
import { encodeResult } from "./resultCode";

// Fallback de intentos máximos para el score del share. La fuente de verdad es
// el servidor (get-daily-car), que el caller pasa explícitamente; este default
// solo cubre llamadas sin el dato.
const SHARE_MAX_ATTEMPTS = 5;

// Rejilla compartible: una línea por intento, con los MISMOS tres estados que
// la rejilla dibujada del panel final (EndScreen, cuadros bien/cerca/mal).
// «partial» solo existe en la marca (mismo país, ver api/_lib/compare-guess.js).
// Optional chaining + guard de array → nunca lanza con estado corrupto o lista
// vacía (cae a ❌, que es lo correcto: sin status no es acierto).
const EMOJI = { correct: "✅", partial: "🟨" };
const celda = (c) => EMOJI[c?.status] || "❌";
const filaTexto = (g) => celda(g?.marca) + celda(g?.modelo) + celda(g?.anio);

export function shareGrid(guesses) {
  return (Array.isArray(guesses) ? guesses : []).map(filaTexto).join("\n");
}

// Rejilla en una sola línea (para derrotas de 5 intentos): evita ocupar media
// pantalla en un grupo de Telegram/WhatsApp conservando la historia del fallo.
export function shareGridCompact(guesses) {
  return (Array.isArray(guesses) ? guesses : []).map(filaTexto).join(" · ");
}

// Fecha corta DD/MM (sin año) a partir de una clave YYYY-MM-DD de Madrid.
// `todayStr` es inyectable para tests deterministas; por defecto, hoy en Madrid.
export function getShareDate(todayStr = getMadridDateStr()) {
  const [, month, day] = String(todayStr).split("-");
  return `${day}/${month}`;
}

// Comprueba si en una derrota el jugador llegó a acertar al menos 2 de los 3
// campos (en el mismo intento o a lo largo de la partida): es el "me quedé a
// un dato" que convierte un fallo en pique.
function casiLoSaco(list) {
  const marca = list.some((g) => g?.marca?.status === "correct");
  const modelo = list.some((g) => g?.modelo?.status === "correct");
  const anio = list.some((g) => g?.anio?.status === "correct");
  return Number(marca) + Number(modelo) + Number(anio) >= 2;
}

const COPY = {
  es: {
    titulo: "Coche del Día",
    top: (pct) => ` (Top ${pct}% hoy)`,
    soloWinRate: (pct) => ` (solo lo sacó el ${pct}%)`,
    piquePrimero: "A la primera. ¿Te atreves? 👇",
    piqueVictoria: "A ver si lo sacas antes 👇",
    piqueCasi: "Me quedé a un dato. ¿Tú lo sacas? 👇",
    piqueDuro: "Hoy es un hueso. Si lo sacas, paga café 👇",
    piqueDerrota: "Hoy se me resistió. ¿Tú lo sacas? 👇",
  },
  en: {
    titulo: "Car of the Day",
    top: (pct) => ` (Top ${pct}% today)`,
    soloWinRate: (pct) => ` (only ${pct}% got it)`,
    piquePrimero: "First try. Beat that 👇",
    piqueVictoria: "Can you get it faster? 👇",
    piqueCasi: "Missed by one detail. Can you get it? 👇",
    piqueDuro: "Brutal one today. Bet you can't get it 👇",
    piqueDerrota: "Stumped me today. Can you get it? 👇",
  },
};

// Contexto de dificultad para la cabecera (opcional: depende de que
// /api/daily-stats haya respondido y supere el mínimo de partidas).
function contextoCabecera({ gano, daily, copy }) {
  if (!daily || daily.ready === false) return "";
  const betterThan = Number(daily.betterThanPct);
  const winRate = Number(daily.winRate);

  if (gano) {
    // Solo mostramos el Top % cuando de verdad luce (mitad superior del día):
    // anunciar "Top 85%" en un 5/5 fácil resta en vez de sumar.
    if (Number.isFinite(betterThan) && betterThan >= 50) {
      const topPct = Math.max(1, Math.round(100 - betterThan));
      return copy.top(topPct);
    }
    if (Number.isFinite(winRate) && winRate > 0 && winRate <= 45) {
      return copy.soloWinRate(Math.round(winRate));
    }
    return "";
  }

  // En derrota: si el coche fue genuinamente difícil (≤60% de acierto),
  // mostrar la tasa quita el estigma de compartir un X/5 y reta al grupo.
  if (Number.isFinite(winRate) && winRate > 0 && winRate <= 60) {
    return copy.soloWinRate(Math.round(winRate));
  }
  return "";
}

function lineaPique({ gano, intentos, list, daily, copy }) {
  if (gano) {
    return intentos === 1 ? copy.piquePrimero : copy.piqueVictoria;
  }
  if (casiLoSaco(list)) return copy.piqueCasi;
  const winRate = Number(daily?.winRate);
  if (daily && daily.ready !== false && Number.isFinite(winRate) && winRate > 0 && winRate <= 45) {
    return copy.piqueDuro;
  }
  return copy.piqueDerrota;
}

// Texto completo del share. `todayStr` y `options` inyectables para tests.
// Firma retrocompatible: las llamadas con (guesses, streak, maxAttempts, todayStr)
// siguen funcionando sin cambios; EndScreen pasa { daily, locale } en `options`.
export function buildShareText(
  guesses,
  streak = 0,
  maxAttempts = SHARE_MAX_ATTEMPTS,
  todayStr = getMadridDateStr(),
  options = {}
) {
  const list = Array.isArray(guesses) ? guesses : [];
  const locale = options?.locale === "en" ? "en" : "es";
  const copy = COPY[locale];
  const daily = options?.daily ?? null;
  const fecha = getShareDate(todayStr);

  // Victoria = última fila con las tres celdas correctas (no hay otra forma de
  // ganar; la partida se cierra ahí). Derrota → "X/5", como Wordle.
  const ultima = list[list.length - 1];
  const gano = Boolean(
    ultima &&
      ultima.marca?.status === "correct" &&
      ultima.modelo?.status === "correct" &&
      ultima.anio?.status === "correct"
  );
  const marcador = `${gano ? list.length : "X"}/${maxAttempts}`;
  const contexto = contextoCabecera({ gano, daily, copy });
  const cabecera = `${copy.titulo} · ${fecha} · ${marcador}${contexto}`;

  // Guard defensivo: sin intentos no inventamos rejilla ni un enlace /r/ vacío.
  if (list.length === 0) {
    return `${cabecera}\ncochedeldia.com`;
  }

  const rejilla = gano ? shareGrid(list) : shareGridCompact(list);
  const pique = lineaPique({ gano, intentos: list.length, list, daily, copy });
  // La fecha va DD/MM en cabecera (legible) y DD-MM en la URL (evita %2F).
  const fechaUrl = fecha.replace("/", "-");
  const codigo = encodeResult(list);
  const enlace = codigo ? `cochedeldia.com/r/${fechaUrl}/${codigo}` : "cochedeldia.com";

  return `${cabecera}\n${rejilla}\n${pique}\n${enlace}`;
}

// src/lib/shareText.js
// Generación PURA del texto que el jugador comparte. Extraído de useGame.js
// para poder testearlo sin montar el hook ni React.
//
// ─── POR QUÉ SON SOLO DOS LÍNEAS ────────────────────────────────────────────
// La tarjeta OG viva (/api/og-image?d=…&r=…) ya muestra en WhatsApp/Telegram
// el recorte a todo color del intento 1, el marcador grande (N/5 o X/5), el
// percentil real del día («TOP X% HOY» / «SOLO EL X% LO SACÓ») y la rejilla de
// intentos. Repetir rejilla de emojis, porcentaje y frases de pique en el
// texto resultaba redundante y robaba espacio al chat.
//
// Formato resultante:
//   1. CABECERA → "Coche del Día · DD/MM · 2/5" ("X/5" al perder). En la vista
//      previa y notificaciones de un chat solo se lee la primera línea, así que
//      el marcador tiene que estar ahí.
//   2. ENLACE   → `cochedeldia.com/r/DD-MM/CODIGO`, sin texto alrededor.
//      · La fecha (DD-MM) rompe la caché de preview cada día para que enseñen
//        el coche de HOY, no uno antiguo.
//      · El código (encodeResult) lo intercepta server.mjs / middleware.js y
//        sirve la tarjeta OG personalizada de esa partida.

import { getMadridDateStr } from "./dates";
import { encodeResult } from "./resultCode";

// Fallback de intentos máximos para el score del share. La fuente de verdad es
// el servidor (get-daily-car), que el caller pasa explícitamente; este default
// solo cubre llamadas sin el dato.
const SHARE_MAX_ATTEMPTS = 5;

// Fecha corta DD/MM (sin año) a partir de una clave YYYY-MM-DD de Madrid.
// `todayStr` es inyectable para tests deterministas; por defecto, hoy en Madrid.
export function getShareDate(todayStr = getMadridDateStr()) {
  const [, month, day] = String(todayStr).split("-");
  return `${day}/${month}`;
}

// Texto completo del share. `todayStr` y `options` inyectables para tests.
// Firma retrocompatible: las llamadas con (guesses, streak, maxAttempts, todayStr)
// siguen funcionando sin cambios; EndScreen pasa { locale } en `options`.
export function buildShareText(
  guesses,
  streak = 0,
  maxAttempts = SHARE_MAX_ATTEMPTS,
  todayStr = getMadridDateStr(),
  options = {}
) {
  const list = Array.isArray(guesses) ? guesses : [];
  const titulo = options?.locale === "en" ? "Car of the Day" : "Coche del Día";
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
  const cabecera = `${titulo} · ${fecha} · ${marcador}`;

  // Guard defensivo: sin intentos no emitimos un /r/ vacío.
  if (list.length === 0) {
    return `${cabecera}\ncochedeldia.com`;
  }

  // La fecha va DD/MM en cabecera (legible) y DD-MM en la URL (evita %2F).
  const fechaUrl = fecha.replace("/", "-");
  const codigo = encodeResult(list);
  const enlace = codigo ? `cochedeldia.com/r/${fechaUrl}/${codigo}` : "cochedeldia.com";

  return `${cabecera}\n${enlace}`;
}

// src/lib/shareText.test.js
// Tests del generador PURO del texto compartido. Contrato ultra-limpio de dos
// líneas: cabecera con marcador y enlace /r/DD-MM/CODIGO para que la tarjeta OG
// haga el trabajo visual sin redundancia ni ruido en el chat.

import { describe, it, expect } from "vitest";
import { buildShareText, getShareDate } from "./shareText";

const C = { status: "correct" };
const W = { status: "wrong" };
const P = { status: "partial" };
const row = (marca, modelo, anio) => ({ marca, modelo, anio });

const WIN_DATE = "2026-05-24";

describe("getShareDate", () => {
  it("convierte YYYY-MM-DD en DD/MM (sin año)", () => {
    expect(getShareDate("2026-05-24")).toBe("24/05");
    expect(getShareDate("2026-01-05")).toBe("05/01");
  });
});

describe("buildShareText", () => {
  it("victoria: dos líneas limpias sin emojis ni frases de relleno", () => {
    const guesses = [row(P, W, W), row(C, C, C)];
    const text = buildShareText(guesses, 3, 5, WIN_DATE);
    expect(text).toBe("Coche del Día · 24/05 · 2/5\ncochedeldia.com/r/24-05/07");
  });

  it("victoria a la primera: 1/5 y código 7", () => {
    expect(buildShareText([row(C, C, C)], 0, 5, WIN_DATE)).toBe(
      "Coche del Día · 24/05 · 1/5\ncochedeldia.com/r/24-05/7"
    );
  });

  it("derrota: X/5 sin racha, sin rejilla de emojis y con el código completo", () => {
    const guesses = [row(C, W, W), row(C, C, W), row(C, C, W), row(C, C, W), row(C, C, W)];
    const text = buildShareText(guesses, 7, 5, WIN_DATE);
    expect(text).toBe("Coche del Día · 24/05 · X/5\ncochedeldia.com/r/24-05/46666");
  });

  it("soporta inglés (locale: 'en') con el mismo enlace /r/", () => {
    const text = buildShareText([row(P, W, W), row(C, C, C)], 0, 5, WIN_DATE, {
      locale: "en",
    });
    expect(text).toBe("Car of the Day · 24/05 · 2/5\ncochedeldia.com/r/24-05/07");
  });

  it("no lanza con guesses vacío o no-array y cae al dominio sin /r/ roto", () => {
    expect(() => buildShareText([], 0, 5, WIN_DATE)).not.toThrow();
    expect(() => buildShareText(undefined, 0, 5, WIN_DATE)).not.toThrow();
    expect(buildShareText([], 0, 5, WIN_DATE)).toBe("Coche del Día · 24/05 · X/5\ncochedeldia.com");
  });
});

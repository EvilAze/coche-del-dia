// src/lib/shareText.test.js
// Tests del generador PURO del texto compartido. Es un contrato visible (lo
// que el jugador pega en WhatsApp/Telegram) y el espejo de la rejilla que
// pinta EndScreen.

import { describe, it, expect } from "vitest";
import { buildShareText, shareGrid, shareGridCompact, getShareDate } from "./shareText";

// Helpers para fabricar guesses con la forma del contrato (result de compareGuess).
const C = { status: "correct" };
const W = { status: "wrong" };
const P = { status: "partial" };
const row = (marca, modelo, anio) => ({ marca, modelo, anio });

const WIN_DATE = "2026-05-24"; // inyectada → tests deterministas (no usa "hoy")

describe("shareGrid", () => {
  it("una línea ✅/❌ por intento, tres aciertos → ✅✅✅", () => {
    expect(shareGrid([row(C, C, C)])).toBe("✅✅✅");
  });

  it("tres estados: partial (mismo país) es 🟨, no un fallo más", () => {
    expect(shareGrid([row(P, W, W)])).toBe("🟨❌❌");
    expect(shareGrid([row(P, W, C), row(C, C, C)])).toBe("🟨❌✅\n✅✅✅");
  });

  it("varias filas se unen con salto de línea", () => {
    expect(shareGrid([row(C, W, C), row(C, C, C)])).toBe("✅❌✅\n✅✅✅");
  });

  it("no lanza con lista vacía ni filas malformadas", () => {
    expect(shareGrid([])).toBe("");
    expect(() => shareGrid([{}, null])).not.toThrow();
    expect(shareGrid([{}])).toBe("❌❌❌");
  });
});

describe("shareGridCompact", () => {
  it("une los intentos en una sola línea separados por punto medio", () => {
    expect(shareGridCompact([row(C, W, W), row(C, C, W)])).toBe("✅❌❌ · ✅✅❌");
  });
});

describe("getShareDate", () => {
  it("convierte YYYY-MM-DD en DD/MM (sin año)", () => {
    expect(getShareDate("2026-05-24")).toBe("24/05");
    expect(getShareDate("2026-01-05")).toBe("05/01");
  });
});

describe("buildShareText", () => {
  it("victoria sin stats: cabecera, rejilla vertical, pique y enlace /r/DD-MM/CODIGO", () => {
    const guesses = [row(P, W, W), row(C, C, C)];
    const text = buildShareText(guesses, 0, 5, WIN_DATE);
    expect(text).toBe(
      [
        "Coche del Día · 24/05 · 2/5",
        "🟨❌❌",
        "✅✅✅",
        "A ver si lo sacas antes 👇",
        "cochedeldia.com/r/24-05/07",
      ].join("\n")
    );
  });

  it("victoria con stats en Top 50%: añade (Top X% hoy) a la cabecera", () => {
    const guesses = [row(P, W, W), row(C, C, C)];
    const text = buildShareText(guesses, 3, 5, WIN_DATE, {
      daily: { ready: true, betterThanPct: 86, winRate: 62 },
    });
    expect(text.split("\n")[0]).toBe("Coche del Día · 24/05 · 2/5 (Top 14% hoy)");
  });

  it("victoria en 1/5 usa copy propio (nadie puede sacarlo antes) y Top 1% mínimo", () => {
    const text = buildShareText([row(C, C, C)], 0, 5, WIN_DATE, {
      daily: { ready: true, betterThanPct: 100, winRate: 40 },
    });
    expect(text).toBe(
      [
        "Coche del Día · 24/05 · 1/5 (Top 1% hoy)",
        "✅✅✅",
        "A la primera. ¿Te atreves? 👇",
        "cochedeldia.com/r/24-05/7",
      ].join("\n")
    );
  });

  it("victoria fuera del Top 50% en día fácil no añade un Top poco atractivo", () => {
    const guesses = [row(W, W, W), row(W, W, W), row(W, W, W), row(W, W, W), row(C, C, C)];
    const text = buildShareText(guesses, 0, 5, WIN_DATE, {
      daily: { ready: true, betterThanPct: 15, winRate: 85 },
    });
    expect(text.split("\n")[0]).toBe("Coche del Día · 24/05 · 5/5");
  });

  it("derrota: colapsa los 5 intentos en 1 línea, añade tasa si fue difícil y detecta 'a un dato'", () => {
    const guesses = [
      row(C, W, W),
      row(C, C, W),
      row(C, C, W),
      row(C, C, W),
      row(C, C, W),
    ];
    const text = buildShareText(guesses, 7, 5, WIN_DATE, {
      daily: { ready: true, betterThanPct: 0, winRate: 31 },
    });
    expect(text).toBe(
      [
        "Coche del Día · 24/05 · X/5 (solo lo sacó el 31%)",
        "✅❌❌ · ✅✅❌ · ✅✅❌ · ✅✅❌ · ✅✅❌",
        "Me quedé a un dato. ¿Tú lo sacas? 👇",
        "cochedeldia.com/r/24-05/46666",
      ].join("\n")
    );
    expect(text).not.toContain("🔥");
  });

  it("derrota dura sin quedarse a un dato usa el reto de 'hueso'", () => {
    const guesses = [row(W, W, W), row(P, W, W), row(C, W, W), row(C, W, W), row(C, W, W)];
    const text = buildShareText(guesses, 0, 5, WIN_DATE, {
      daily: { ready: true, betterThanPct: 0, winRate: 28 },
    });
    expect(text.split("\n")[0]).toBe("Coche del Día · 24/05 · X/5 (solo lo sacó el 28%)");
    expect(text.split("\n")[2]).toBe("Hoy es un hueso. Si lo sacas, paga café 👇");
  });

  it("soporta inglés (locale: 'en') con el mismo enlace /r/", () => {
    const text = buildShareText([row(P, W, W), row(C, C, C)], 0, 5, WIN_DATE, {
      daily: { ready: true, betterThanPct: 88, winRate: 50 },
      locale: "en",
    });
    expect(text).toBe(
      [
        "Car of the Day · 24/05 · 2/5 (Top 12% today)",
        "🟨❌❌",
        "✅✅✅",
        "Can you get it faster? 👇",
        "cochedeldia.com/r/24-05/07",
      ].join("\n")
    );
  });

  it("no lanza con guesses vacío o no-array y cae al dominio sin /r/ roto", () => {
    expect(() => buildShareText([], 0, 5, WIN_DATE)).not.toThrow();
    expect(() => buildShareText(undefined, 0, 5, WIN_DATE)).not.toThrow();
    expect(buildShareText([], 0, 5, WIN_DATE)).toBe("Coche del Día · 24/05 · X/5\ncochedeldia.com");
  });
});

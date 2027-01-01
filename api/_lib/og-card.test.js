// api/_lib/og-card.test.js
// Verifica el compositor de la tarjeta Open Graph («Asfalto» a todo color)
// y el cálculo de la píldora de percentil («TOP X% HOY» / «SOLO EL X% LO SACÓ»).

import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { W, H, claveMarcador, calcularBadge, componerTarjetaOG } from "./og-card.js";
import { decodeResult } from "./result-code.js";

const STATS_DIA = {
  total_games: 100,
  wins: 42,
  losses: 58,
  attempt_1: 4,
  attempt_2: 10,
  attempt_3: 12,
  attempt_4: 10,
  attempt_5: 6,
};

describe("claveMarcador", () => {
  it("devuelve null sin intentos", () => {
    expect(claveMarcador(null)).toBeNull();
    expect(claveMarcador([])).toBeNull();
  });

  it("devuelve '1'..'5' si el último intento acierta marca, modelo y año", () => {
    expect(claveMarcador(decodeResult("7"))).toBe("1");
    expect(claveMarcador(decodeResult("07"))).toBe("2");
    expect(claveMarcador(decodeResult("00467"))).toBe("5");
  });

  it("devuelve 'X' cuando se agotan intentos sin acertar los tres campos", () => {
    expect(claveMarcador(decodeResult("46666"))).toBe("X");
    expect(claveMarcador(decodeResult("00000"))).toBe("X");
  });
});

describe("calcularBadge", () => {
  it("devuelve null si hay menos de 5 partidas o no hay stats", () => {
    expect(calcularBadge(decodeResult("7"), null)).toBeNull();
    expect(calcularBadge(decodeResult("7"), { ...STATS_DIA, total_games: 4 })).toBeNull();
  });

  it("en victoria dentro del Top 50%, calcula el Top % exacto", () => {
    // Intento 1: peores = 10+12+10+6+58 = 96 → betterThan=96% → Top 4%
    expect(calcularBadge(decodeResult("7"), STATS_DIA)).toEqual({ tipo: "top", pct: 4 });
    // Intento 2: peores = 12+10+6+58 = 86 → betterThan=86% → Top 14%
    expect(calcularBadge(decodeResult("07"), STATS_DIA)).toEqual({ tipo: "top", pct: 14 });
  });

  it("en victoria fácil fuera del Top 50%, devuelve null", () => {
    const facil = {
      total_games: 100,
      wins: 90,
      losses: 10,
      attempt_1: 25,
      attempt_2: 30,
      attempt_3: 20,
      attempt_4: 10,
      attempt_5: 5,
    };
    expect(calcularBadge(decodeResult("00007"), facil)).toBeNull();
  });

  it("en derrota en coche difícil (≤55%), devuelve 'solo' con la tasa de acierto", () => {
    expect(calcularBadge(decodeResult("46666"), STATS_DIA)).toEqual({ tipo: "solo", pct: 42 });
  });

  it("en derrota en coche normal/fácil (>55%), devuelve 'acierto' con la tasa real", () => {
    expect(
      calcularBadge(decodeResult("46666"), { ...STATS_DIA, wins: 72, losses: 28 })
    ).toEqual({ tipo: "acierto", pct: 72 });
  });
});

describe("componerTarjetaOG", () => {
  it("produce JPEG 1200×630 válido con y sin píldora de percentil", async () => {
    const fotoDummy = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 210, g: 38, b: 30 } },
    })
      .jpeg()
      .toBuffer();

    const generica = await componerTarjetaOG(fotoDummy);
    const victoriaConBadge = await componerTarjetaOG(fotoDummy, {
      intentos: decodeResult("07"),
      dailyStats: STATS_DIA,
    });
    const victoriaSinBadge = await componerTarjetaOG(fotoDummy, {
      intentos: decodeResult("07"),
    });
    const derrotaConBadge = await componerTarjetaOG(fotoDummy, {
      intentos: decodeResult("46666"),
      dailyStats: STATS_DIA,
    });

    for (const buf of [generica, victoriaConBadge, victoriaSinBadge, derrotaConBadge]) {
      const meta = await sharp(buf).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.width).toBe(W);
      expect(meta.height).toBe(H);
    }
    expect(victoriaConBadge.equals(victoriaSinBadge)).toBe(false);
    expect(victoriaConBadge.equals(derrotaConBadge)).toBe(false);
  });
});

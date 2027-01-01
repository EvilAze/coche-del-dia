// api/_lib/og-card.test.js
// Verifica que el compositor de la tarjeta Open Graph («Asfalto» a todo color)
// genere un JPEG 1200×630 válido tanto en su versión genérica como con
// marcadores de victoria y derrota, sin depender de fuentes del sistema.

import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { W, H, claveMarcador, componerTarjetaOG } from "./og-card.js";
import { decodeResult } from "./result-code.js";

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

describe("componerTarjetaOG", () => {
  it("produce JPEG 1200×630 válido en modo genérico, victoria y derrota", async () => {
    const fotoDummy = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 210, g: 38, b: 30 } },
    })
      .jpeg()
      .toBuffer();

    const generica = await componerTarjetaOG(fotoDummy);
    const victoria = await componerTarjetaOG(fotoDummy, { intentos: decodeResult("07") });
    const derrota = await componerTarjetaOG(fotoDummy, { intentos: decodeResult("46666") });

    for (const buf of [generica, victoria, derrota]) {
      const meta = await sharp(buf).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.width).toBe(W);
      expect(meta.height).toBe(H);
    }
    // Las tres composiciones deben ser distintas (genérica vs 2/5 vs X/5).
    expect(generica.equals(victoria)).toBe(false);
    expect(victoria.equals(derrota)).toBe(false);
  });
});

// lib/admin-handlers/schedule.test.js
// El botón «Aleatorizar» pasó a ser liberar + volver a sortear con
// pick_daily_car (antes barajaba en JS y se saltaba la temática de la
// temporada). Ese cambio le hereda los daños irreversibles del DELETE: liberar
// HOY cambiaría el coche a gente que ya está jugando, y liberar el PASADO
// destruiría el histórico del que cuelgan El Archivo, los logros y las stats.
//
// De ahí este fichero: la propiedad que hay que sostener es que el lote empieza
// en MAÑANA, pase lo que pase con las constantes del handler.

import { describe, it, expect } from "vitest";
import { randomizeBatchDates } from "./schedule.js";

const TODAY = "2026-08-17";
const MAX = "2026-08-30"; // hoy + 13: la ventana de 14 días que pinta el panel

describe("randomizeBatchDates", () => {
  it("son seis días y empiezan mañana", () => {
    expect(randomizeBatchDates({ today: TODAY, maxDate: MAX })).toEqual([
      "2026-08-18",
      "2026-08-19",
      "2026-08-20",
      "2026-08-21",
      "2026-08-22",
      "2026-08-23",
    ]);
  });

  it("nunca incluye hoy ni ninguna fecha pasada", () => {
    const dates = randomizeBatchDates({ today: TODAY, maxDate: MAX });
    expect(dates).not.toContain(TODAY);
    for (const date of dates) {
      expect(date > TODAY).toBe(true);
    }
  });

  it("aunque le pidan empezar antes, el guard corta", () => {
    // El bucle arranca en hoy+1, pero quien lo garantiza de verdad es
    // validateFreeDate: pedir 40 días no acerca el lote ni un día a hoy.
    const dates = randomizeBatchDates({ today: TODAY, maxDate: MAX, days: 40 });
    expect(dates[0]).toBe("2026-08-18");
    expect(dates).not.toContain(TODAY);
  });

  it("no se sale de la ventana visible del panel", () => {
    // Programar más allá de lo que el panel pinta sería una asignación
    // fantasma: el admin no la ve, así que no puede corregirla.
    expect(
      randomizeBatchDates({ today: TODAY, maxDate: "2026-08-20" })
    ).toEqual(["2026-08-18", "2026-08-19", "2026-08-20"]);
  });

  it("cuenta bien a través del cambio de mes y de año", () => {
    expect(
      randomizeBatchDates({ today: "2026-08-29", maxDate: "2026-09-11", days: 3 })
    ).toEqual(["2026-08-30", "2026-08-31", "2026-09-01"]);

    expect(
      randomizeBatchDates({ today: "2026-12-30", maxDate: "2027-01-12", days: 3 })
    ).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
  });
});

import { pickRandomBatch } from "./schedule.js";
import { carMatchesTheme } from "../../api/_lib/season-theme.js";

describe("carMatchesTheme", () => {
  const f40 = { make: "Ferrari", pais: "Italia", year: 1987, tags: ["grupo-b", "superdeportivo"] };

  it("sin filtro o vacío casa con cualquier coche", () => {
    expect(carMatchesTheme(f40, null)).toBe(true);
    expect(carMatchesTheme(f40, {})).toBe(true);
  });

  it("filtra case-insensitive por tags, país, marca y rango de años", () => {
    expect(carMatchesTheme(f40, { tags: ["GRUPO-B"], pais: ["italia"], year_from: 1980, year_to: 1989 })).toBe(true);
    expect(carMatchesTheme(f40, { make: ["Porsche"] })).toBe(false);
    expect(carMatchesTheme(f40, { year_from: 1990 })).toBe(false);
    expect(carMatchesTheme({ make: "X", year: null }, { year_from: 1980 })).toBe(false);
  });
});

describe("pickRandomBatch", () => {
  const fechas = [
    "2026-08-18",
    "2026-08-19",
    "2026-08-20",
    "2026-08-21",
    "2026-08-22",
    "2026-08-23",
  ];

  const catalogo = Array.from({ length: 20 }, (_, i) => ({
    id: `car-${i + 1}`,
    make: ["Ferrari", "Porsche", "BMW", "Audi", "Honda", "Toyota", "Lancia"][i % 7],
    pais: i % 2 === 0 ? "Italia" : "Alemania",
    year: 1980 + i,
    tags: i < 10 ? ["clasicos"] : ["modernos"],
    image_ready: true,
  }));

  it("nunca repite coches ya usados (pasado/hoy), otros futuros ni dentro del mismo lote", () => {
    const used = ["car-1", "car-2", "car-3", "car-4"];
    const otherFuture = ["car-5", "car-6"];
    const res = pickRandomBatch({
      dates: fechas,
      cars: catalogo,
      usedCarIds: used,
      otherFutureCarIds: otherFuture,
    });

    expect(res).toHaveLength(6);
    const ids = res.map((r) => r.car_id);
    expect(new Set(ids).size).toBe(6);
    for (const id of ids) {
      expect(used).not.toContain(id);
      expect(otherFuture).not.toContain(id);
    }
  });

  it("evita los 6 coches recién descartados (previousBatchIds) cuando hay otros libres", () => {
    const prev = ["car-1", "car-2", "car-3", "car-4", "car-5", "car-6"];
    for (let run = 0; run < 20; run++) {
      const res = pickRandomBatch({
        dates: fechas,
        cars: catalogo,
        previousBatchIds: prev,
      });
      expect(res).toHaveLength(6);
      for (const r of res) {
        expect(prev).not.toContain(r.car_id);
      }
    }
  });

  it("si no quedan suficientes frescos, cae a previousBatchIds pero jamás a usedCarIds", () => {
    const used = catalogo.slice(0, 12).map((c) => c.id); // 12 usados → quedan 8
    const prev = catalogo.slice(12, 18).map((c) => c.id); // 6 eran la tanda previa → 2 frescos
    const res = pickRandomBatch({
      dates: fechas,
      cars: catalogo,
      usedCarIds: used,
      previousBatchIds: prev,
    });

    expect(res).toHaveLength(6);
    const ids = res.map((r) => r.car_id);
    expect(new Set(ids).size).toBe(6);
    // Los 2 coches realmente frescos (car-19, car-20) siempre entran antes que reciclar prev.
    expect(ids).toContain("car-19");
    expect(ids).toContain("car-20");
    for (const id of ids) {
      expect(used).not.toContain(id);
    }
  });

  it("evita repetir la misma marca en dos días consecutivos cuando hay alternativa", () => {
    const res = pickRandomBatch({
      dates: fechas,
      cars: catalogo,
      previousDayMake: "Ferrari",
    });
    const byId = Object.fromEntries(catalogo.map((c) => [c.id, c]));
    let prevMake = "Ferrari";
    for (const r of res) {
      expect(byId[r.car_id].make).not.toBe(prevMake);
      prevMake = byId[r.car_id].make;
    }
  });

  it("respeta el theme_filter por fecha y permite coches sin image_ready por defecto", () => {
    const soloBorradores = [
      { id: "draft-1", make: "Mazda", pais: "Japón", year: 1995, tags: ["clasicos"], image_ready: false },
      { id: "draft-2", make: "Lancia", pais: "Italia", year: 1985, tags: ["clasicos"], image_ready: false },
      { id: "draft-3", make: "Honda", pais: "Japón", year: 1966, tags: ["clasicos"], image_ready: false },
      { id: "draft-4", make: "Ferrari", pais: "Italia", year: 1994, tags: ["clasicos"], image_ready: false },
      { id: "draft-5", make: "Porsche", pais: "Alemania", year: 1953, tags: ["clasicos"], image_ready: false },
      { id: "draft-6", make: "Lotus", pais: "Reino Unido", year: 1962, tags: ["clasicos"], image_ready: false },
    ];
    const themeByDate = Object.fromEntries(fechas.map((d) => [d, { tags: ["clasicos"] }]));
    const res = pickRandomBatch({
      dates: fechas,
      cars: soloBorradores,
      themeByDate,
    });
    expect(res).toHaveLength(6);
    expect(new Set(res.map((r) => r.car_id)).size).toBe(6);
  });

  it("excluye coches sin image_ready cuando includeDrafts es false", () => {
    const conBorrador = [
      ...catalogo,
      { id: "draft-1", make: "Mazda", pais: "Japón", year: 1995, tags: ["clasicos"], image_ready: false },
    ];
    const themeByDate = Object.fromEntries(fechas.map((d) => [d, { tags: ["clasicos"] }]));
    const res = pickRandomBatch({
      dates: fechas,
      cars: conBorrador,
      themeByDate,
      includeDrafts: false,
    });
    const byId = Object.fromEntries(conBorrador.map((c) => [c.id, c]));
    expect(res).toHaveLength(6);
    for (const r of res) {
      expect(r.car_id).not.toBe("draft-1");
      expect(byId[r.car_id].tags).toContain("clasicos");
    }
  });
});

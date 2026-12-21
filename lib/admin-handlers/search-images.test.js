import { describe, it, expect } from "vitest";
import {
  buildSearchQueries,
  filterAndRankCandidates,
  isSafePublicHttpUrl,
  partitionEvaluated,
  resolveMinResolution,
} from "./search-images.js";

describe("search-images: isSafePublicHttpUrl (SSRF guard)", () => {
  it("acepta URLs públicas http/https", () => {
    expect(isSafePublicHttpUrl("https://bringatrailer.com/wp-content/uploads/car.jpg")).toBe(true);
    expect(isSafePublicHttpUrl("https://ejemplo-motor.es/fotos/montreal.webp")).toBe(true);
    expect(isSafePublicHttpUrl("http://cdn.example.org/2k.png")).toBe(true);
  });

  it("bloquea localhost, IPs privadas, metadatos cloud y esquemas no HTTP", () => {
    expect(isSafePublicHttpUrl("http://localhost:3000/a.jpg")).toBe(false);
    expect(isSafePublicHttpUrl("http://127.0.0.1/a.jpg")).toBe(false);
    expect(isSafePublicHttpUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isSafePublicHttpUrl("http://10.0.0.5/a.jpg")).toBe(false);
    expect(isSafePublicHttpUrl("http://192.168.1.1/a.jpg")).toBe(false);
    expect(isSafePublicHttpUrl("http://172.20.0.1/a.jpg")).toBe(false);
    expect(isSafePublicHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isSafePublicHttpUrl("javascript:alert(1)")).toBe(false);
  });
});

describe("search-images: filterAndRankCandidates (mínimo 3K por defecto + niveles)", () => {
  it("exige mínimo 3000x1600 por defecto, orientación horizontal y descarta stock/interiores", () => {
    const raw = [
      // Rechazada en 3K: solo 2K
      {
        imageUrl: "https://example.com/only-2k.jpg",
        imageWidth: 2560,
        imageHeight: 1707,
        title: "Alfa Romeo Montreal",
      },
      // Rechazada: vertical
      {
        imageUrl: "https://example.com/portrait.jpg",
        imageWidth: 3200,
        imageHeight: 4800,
        title: "Alfa Romeo Montreal",
      },
      // Rechazada: banco de stock con marca de agua
      {
        imageUrl: "https://www.shutterstock.com/image/alfa-montreal.jpg",
        imageWidth: 4000,
        imageHeight: 2667,
        title: "Alfa Romeo Montreal",
      },
      // Rechazada: interior por título
      {
        imageUrl: "https://example.com/dash.jpg",
        imageWidth: 3600,
        imageHeight: 2400,
        title: "Alfa Romeo Montreal interior dashboard",
      },
      // Aceptada: cualquier web pública >= 3K
      {
        imageUrl: "https://blog-clasicos-italianos.com/fotos/montreal-3k.jpg",
        imageWidth: 3200,
        imageHeight: 2133,
        title: "1970 Alfa Romeo Montreal",
      },
      // Duplicada de la anterior
      {
        imageUrl: "https://blog-clasicos-italianos.com/fotos/montreal-3k.jpg",
        imageWidth: 3200,
        imageHeight: 2133,
        title: "1970 Alfa Romeo Montreal",
      },
      // Aceptada: subasta 4K (debe quedar primera)
      {
        imageUrl: "https://bringatrailer.com/wp-content/uploads/montreal-4k.jpg",
        imageWidth: 4200,
        imageHeight: 2800,
        title: "1972 Alfa Romeo Montreal",
      },
    ];

    const out3k = filterAndRankCandidates(raw);
    expect(out3k).toHaveLength(2);
    expect(out3k[0].imageUrl).toContain("bringatrailer.com");
    expect(out3k[1].imageUrl).toContain("blog-clasicos-italianos.com");

    // En modo 4K solo pasa la de 4200px
    const { minWidth: w4, minHeight: h4 } = resolveMinResolution("4k");
    const out4k = filterAndRankCandidates(raw, { minWidth: w4, minHeight: h4 });
    expect(out4k).toHaveLength(1);
    expect(out4k[0].imageUrl).toContain("montreal-4k.jpg");

    // En modo 2K entran también las de 2560px
    const { minWidth: w2, minHeight: h2 } = resolveMinResolution("2k");
    const out2k = filterAndRankCandidates(raw, { minWidth: w2, minHeight: h2 });
    expect(out2k).toHaveLength(3);
  });
});

describe("search-images: partitionEvaluated (tolerancia cero)", () => {
  const baseCands = [
    {
      imageUrl: "https://a.com/1.jpg",
      thumbnailUrl: "https://a.com/1_t.jpg",
      width: 3840,
      height: 2560,
      aspect: 1.5,
      domain: "a.com",
      title: "Foto 1",
      sourcePage: "https://a.com/1",
    },
    {
      imageUrl: "https://b.com/2.jpg",
      thumbnailUrl: "https://b.com/2_t.jpg",
      width: 3000,
      height: 2000,
      aspect: 1.5,
      domain: "b.com",
      title: "Foto 2",
      sourcePage: "https://b.com/2",
    },
    {
      imageUrl: "https://c.com/3.jpg",
      thumbnailUrl: "https://c.com/3_t.jpg",
      width: 2400,
      height: 1600,
      aspect: 1.5,
      domain: "c.com",
      title: "Foto 3",
      sourcePage: "https://c.com/3",
    },
  ];

  it("rechaza cualquier foto con personas u otros coches aunque tenga nota 10", () => {
    const { aprobadas, descartadas } = partitionEvaluated(baseCands, [
      {
        indice: 1,
        es_coche_exacto: true,
        sin_personas: false, // persona al fondo -> RECHAZADA
        sin_otros_coches: true,
        exterior_limpio: true,
        matricula_chivata: false,
        nota: 10,
        motivo: "Se ve una persona al fondo.",
      },
      {
        indice: 2,
        es_coche_exacto: true,
        sin_personas: true,
        sin_otros_coches: false, // coche detrás -> RECHAZADA
        exterior_limpio: true,
        matricula_chivata: false,
        nota: 9,
        motivo: "Hay otro coche aparcado detrás.",
      },
      {
        indice: 3,
        es_coche_exacto: true,
        sin_personas: true,
        sin_otros_coches: true,
        exterior_limpio: true,
        matricula_chivata: false,
        nota: 8,
        motivo: "Coche solo en exterior limpio.",
      },
    ]);

    expect(aprobadas).toHaveLength(1);
    expect(aprobadas[0].imageUrl).toBe("https://c.com/3.jpg");
    expect(descartadas).toHaveLength(2);
  });
});

describe("search-images: buildSearchQueries", () => {
  it("genera dos consultas limpias sin operadores bloqueados en cuentas gratis de Serper", () => {
    const qs = buildSearchQueries({
      marca: "Mercedes-Benz",
      modelo: "500 E",
      anio: "1991",
      queryExtra: "W124",
    });
    expect(qs).toHaveLength(2);
    expect(qs[0]).toBe("Mercedes-Benz 500 E 1991 W124 exterior car photo high resolution");
    expect(qs[1]).toBe("Mercedes-Benz 500 E 1991 W124 auction press studio 4k photo");
    for (const q of qs) {
      expect(q).not.toMatch(/["]|(\bOR\b)|\s-\w/);
    }
  });
});

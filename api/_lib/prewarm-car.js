// api/_lib/prewarm-car.js
// Pre-generación en segundo plano de las variantes de imagen de un coche
// recién guardado o actualizado desde el Taller:
//   1. Carga el original en la caché RAM de imagen-origen.js (200 coches / 24h).
//   2. Calienta las portadas del Garaje (clear 320/640/1080 + blurred) en
//      la caché local de Nginx (30 días), de modo que incluso el primer
//      visitante reciba X-Cache-Status: HIT en ~35 ms.
//
// Solo se activa en servidor dedicado (cuando LOCAL_EDGE_CONFIG_PATH está
// definido) para no interferir con tests unitarios ni entornos sin Nginx.

import { leerImagenOrigen } from "./imagen-origen.js";
import { signImageToken, IMAGE_MODE_CLEAR, IMAGE_MODE_BLURRED } from "./image-token.js";
import { versionDePortada } from "./version-imagen.js";

export async function prewarmCarCover(carId, imageUrl) {
  if (!process.env.LOCAL_EDGE_CONFIG_PATH) return { skipped: true };
  if (!carId || !imageUrl) return { skipped: true };

  try {
    await leerImagenOrigen(imageUrl);
    const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || "cochedeldia.com";
    const baseUrl = `https://${host}`;

    const clearToken = signImageToken({ carId, mode: IMAGE_MODE_CLEAR });
    const blurToken = signImageToken({ carId, mode: IMAGE_MODE_BLURRED });
    const v = await versionDePortada(imageUrl);
    const vParam = v ? `&v=${encodeURIComponent(v)}` : "";

    const urls = [];
    if (clearToken) {
      for (const w of [320, 640, 1080]) {
        urls.push(`${baseUrl}/api/car-image?t=${encodeURIComponent(clearToken)}&w=${w}${vParam}`);
      }
    }
    if (blurToken) {
      urls.push(`${baseUrl}/api/car-image?t=${encodeURIComponent(blurToken)}${vParam}`);
    }

    await Promise.allSettled(
      urls.map(async (u) => {
        const r = await fetch(u, { headers: { "User-Agent": "CocheDelDia/prewarm" } });
        await r.arrayBuffer();
      })
    );
    return { ok: true, warmed: urls.length };
  } catch (err) {
    console.error("[prewarm-car] error:", err?.message || err);
    return { ok: false };
  }
}

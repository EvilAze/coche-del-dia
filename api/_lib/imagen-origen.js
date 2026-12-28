// api/_lib/imagen-origen.js
// De dónde saca /api/daily-image los BYTES sobre los que recorta. Dos cosas,
// y las dos existen por la misma factura.
//
// EL PROBLEMA. Las fotos viven en Supabase Storage, y cada fallo de caché del
// CDN de Vercel hace que la función se descargue el ORIGINAL ENTERO otra vez.
// Y las variantes son muchas: 3 anchuras × 3 formatos × 6 estados de zoom =
// 54 entradas de caché al día, cada una con su propio fallo, multiplicadas por
// cada PoP. Con originales de ~1,3 MB eso son cientos de MB diarios de egress
// — el consumo que en agosto de 2026 se comió la cuota del plan gratuito
// (6,70 GB sobre 5 GB incluidos).
//
// DOS RECORTES, ninguno de los cuales toca un solo píxel de lo que se ve:
//
//   1. CACHÉ EN MEMORIA DEL PROCESO. Las 54 variantes salen todas del MISMO
//      original. Guardándolo en el módulo, una instancia caliente lo descarga
//      UNA vez y sirve todas las variantes que le toquen con esa copia.
//
//   2. MASTER EN WEBP. Un gemelo del original a la MISMA RESOLUCIÓN, solo
//      cambiando el contenedor. Pesa ~la mitad y se recorta exactamente igual.
//
// POR QUÉ EL MASTER NO SE REDUCE DE TAMAÑO, que era la idea obvia y es la
// equivocada: la resolución que ve el jugador en cada intento es
// `ladoCorto × porcentajeDeRecorte`, y ese porcentaje es minúsculo al
// principio (22% en el intento 1). Con originales de ~2700 px de lado corto,
// el intento 1 ya sirve solo ~600 px. Un master de 1920 px lo dejaría en ~289:
// menos de la mitad de resolución justo en la vista más ampliada, que es
// donde el jugador se deja los ojos. El ahorro tiene que salir del formato,
// nunca de los píxeles.

import { conTimeout, PLAZOS, TimeoutError } from "./timeout.js";

// Caché del proceso. En serverless (default) se mantiene pequeña (2 entradas,
// 30 min); en servidor dedicado con 24 GB RAM se amplía vía env
// (IMAGE_ORIGIN_CACHE_MAX / IMAGE_ORIGIN_CACHE_TTL_MS) para mantener el
// catálogo caliente en memoria y reducir el egress de Supabase casi a cero.
function getMaxEntradas() {
  const n = Number.parseInt(process.env.IMAGE_ORIGIN_CACHE_MAX || "", 10);
  return Number.isFinite(n) && n > 0 ? n : 2;
}
function getTtlMs() {
  const n = Number.parseInt(process.env.IMAGE_ORIGIN_CACHE_TTL_MS || "", 10);
  return Number.isFinite(n) && n > 0 ? n : 30 * 60 * 1000;
}
const _cache = new Map(); // url -> { buffer, contentType, en }

/**
 * URL del master WebP que corresponde a una imagen del bucket, por CONVENCIÓN
 * de ruta: el master vive en la carpeta `master/` del mismo bucket, con el
 * mismo nombre y sufijo `.webp`.
 *
 * Se deriva en vez de guardarse en una columna a propósito: `cars` no gana un
 * campo nuevo (con su migración y su discusión de GRANT), y un coche sin
 * master sigue funcionando solo — se cae al original y ya.
 *
 * @param {string} imageUrl URL pública del original
 * @returns {string|null}
 */
export function urlDelMaster(imageUrl) {
  try {
    const u = new URL(imageUrl);
    // .../storage/v1/object/public/<bucket>/<ruta>
    const m = u.pathname.match(/^(.*\/object\/public\/[^/]+\/)(.+)$/);
    if (!m) return null;
    const [, prefijo, ruta] = m;
    if (ruta.startsWith("master/")) return null; // ya es un master
    u.pathname = `${prefijo}master/${ruta}.webp`;
    return u.toString();
  } catch {
    return null;
  }
}

async function descargar(url) {
  // PLAZOS.CDN (15 s): descargar varios MB puede tardar, así que esto no corta
  // descargas lentas, corta cuelgues. Vive en timeout.js —y no aquí como
  // constante suelta— para que el test que suma la cadena de daily-image pueda
  // contarlo: es el plazo más largo del handler y el que más margen se lleva.
  const res = await conTimeout(fetch(url), PLAZOS.CDN, { etiqueta: `descarga ${url.slice(0, 60)}` });
  if (!res.ok) return { ok: false, status: res.status };
  return {
    ok: true,
    buffer: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get("content-type") || "image/jpeg",
  };
}

function guardar(url, entrada) {
  const maxEntradas = getMaxEntradas();
  if (_cache.size >= maxEntradas) {
    const masVieja = [..._cache.entries()].sort((a, b) => a[1].en - b[1].en)[0];
    if (masVieja) _cache.delete(masVieja[0]);
  }
  _cache.set(url, { ...entrada, en: Date.now() });
}

/**
 * Bytes sobre los que recortar. Prefiere el master (más ligero, misma
 * resolución) y cae al original si no existe todavía — que es lo normal
 * mientras no se hayan generado, y lo que hace que esto se pueda desplegar
 * sin migrar nada.
 *
 * NUNCA lanza por el master: un fallo ahí solo significa usar el original.
 *
 * @param {string} imageUrl
 * @returns {Promise<{buffer: Buffer, contentType: string, deMaster: boolean}|null>}
 */
export async function leerImagenOrigen(imageUrl) {
  const master = urlDelMaster(imageUrl);
  const candidatos = master ? [master, imageUrl] : [imageUrl];
  const ttlMs = getTtlMs();

  // La caché se consulta por las dos, para no volver a preguntar por un
  // master que ya sabemos que existe (ni redescargar el original).
  for (const url of candidatos) {
    const hit = _cache.get(url);
    if (hit && Date.now() - hit.en < ttlMs) {
      return { buffer: hit.buffer, contentType: hit.contentType, deMaster: url === master };
    }
  }

  for (const url of candidatos) {
    try {
      const r = await descargar(url);
      if (r.ok) {
        guardar(url, r);
        return { buffer: r.buffer, contentType: r.contentType, deMaster: url === master };
      }
      // 404 del master es lo esperado antes de generarlos: al original.
      if (url === master) continue;
      console.error("[imagen-origen] status del original:", r.status);
      return null;
    } catch (err) {
      if (url === master) {
        // EL ORIGINAL NO SE INTENTA SI EL MASTER VENCIÓ EL PLAZO. Los dos
        // ficheros viven en el MISMO Storage: si el primero no ha contestado en
        // 15 s, el segundo tampoco va a hacerlo, y probarlo pone 15 s más en la
        // cuenta de una función que después todavía tiene que pasar por sharp
        // (segundos en frío). El caso que este `continue` existe para cubrir
        // —el master que aún no se ha generado— NO llega por aquí: eso es un
        // 404, que se resuelve al instante y sale por la rama de arriba.
        if (err instanceof TimeoutError) {
          console.error("[imagen-origen] Storage atrancado en el master, no se prueba el original");
          return null;
        }
        console.error("[imagen-origen] master no disponible:", err?.message || err);
        continue;
      }
      console.error("[imagen-origen] fallo al descargar el original:", err?.message || err);
      return null;
    }
  }
  return null;
}

// Solo para tests.
export function _resetCacheImagenes() {
  _cache.clear();
}

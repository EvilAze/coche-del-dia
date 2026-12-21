// lib/admin-handlers/search-images.js
// Buscador e importador de fotos >= 2K verificadas por VISIÓN IA (100% gratis)
// para el admin.
//
// Dos acciones sobre el mismo endpoint POST /api/admin/search-images (respeta
// el límite de 12 funciones serverless de Vercel Hobby):
//
//   1. action: "search" (default)
//      Body: { marca, modelo, anio?, query_extra? }
//      - Busca en toda la web vía Serper.dev (SERPER_API_KEY, 2.500 gratis) con
//        dos consultas en texto plano en paralelo.
//      - Filtro técnico duro: ancho >= 2000 px (mínimo 2K), alto >= 1100 px,
//        orientación horizontal (1.20–2.15), fuera bancos de stock con marca
//        de agua y fuera títulos de interior/motor/maqueta.
//      - Juez visual multimodal GRATUITO vía Groq Vision (GROQ_API_KEY, Llama 4
//        Scout/Maverick con respaldo dinámico del catálogo de Groq): evalúa las
//        top 8 candidatas en 2 lotes paralelos de 4 con tolerancia cero:
//        0 personas, 0 otros coches, coche exacto y exterior limpio.
//      - Si la visión IA no está configurada o falla, NO devuelve error: degrada
//        limpiamente y devuelve las candidatas >= 2K para selección visual en 1 clic.
//
//   2. action: "import"
//      Body: { image_url, marca?, modelo?, anio? }
//      - Descarga la foto elegida desde el servidor (evita CORS del navegador),
//        valida con sharp que sea una imagen real >= 2000 px de ancho y la sube
//        al bucket público `cars_images` de Supabase Storage.

import Groq from "groq-sdk";
import sharp from "sharp";
import { requireAdmin } from "../../api/_lib/auth.js";
import { methodGuard, parseBody } from "../../api/_lib/http.js";
import { getSupabaseAdmin, getMissingAdminEnvs } from "../../api/_lib/supabase.js";
import { conTimeout } from "../../api/_lib/timeout.js";

const STORAGE_BUCKET = "cars_images";
const DEFAULT_GROQ_VISION_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct";
const GROQ_VISION_FALLBACK_ORDER = [
  /llama-4-scout/i,
  /llama-4-maverick/i,
  /vision/i,
];

export const RESOLUTION_PRESETS = {
  "2k": { minWidth: 2000, minHeight: 1100, label: "2K (≥ 2000 px)" },
  "3k": { minWidth: 3000, minHeight: 1600, label: "3K (≥ 3000 px)" },
  "4k": { minWidth: 3840, minHeight: 2000, label: "4K (≥ 3840 px)" },
};
export const DEFAULT_RESOLUTION_TIER = "3k";
export const MIN_WIDTH_PX = RESOLUTION_PRESETS[DEFAULT_RESOLUTION_TIER].minWidth;
export const MIN_HEIGHT_PX = RESOLUTION_PRESETS[DEFAULT_RESOLUTION_TIER].minHeight;

export function resolveMinResolution(tier) {
  const key = typeof tier === "string" ? tier.trim().toLowerCase() : "";
  return RESOLUTION_PRESETS[key] || RESOLUTION_PRESETS[DEFAULT_RESOLUTION_TIER];
}
export const MIN_ASPECT = 1.2;
export const MAX_ASPECT = 2.15;
const MAX_VISION_CANDIDATES = 8;
const VISION_BATCH_SIZE = 4; // Groq Vision admite hasta 5 imágenes por petición
const MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MB
const SERPER_TIMEOUT_MS = 10000;
const GROQ_VISION_TIMEOUT_MS = 22000;
const FETCH_IMG_TIMEOUT_MS = 15000;
const MIN_PASSING_SCORE = 6;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Bancos de stock con marca de agua o redes donde las URLs suelen ser miniaturas/recortes.
const BLOCKED_DOMAINS_RE =
  /(^|\.)(alamy\.|shutterstock\.|gettyimages\.|istockphoto\.|dreamstime\.|123rf\.|depositphotos\.|vecteezy\.|stock\.adobe\.|bigstockphoto\.|canstockphoto\.|pinterest\.|pinimg\.|tiktok\.|facebook\.|fbcdn\.|instagram\.)/i;

// Títulos o rutas que casi siempre corresponden a descartes (interiores, motores, maquetas, etc.).
const BAD_TEXT_RE =
  /\b(interior|dashboard|cockpit|cabin|engine|engine[- ]bay|motor|wheel|rim|badge|emblem|logo|steering|seat|seats|gauge|gauges|speedometer|odometer|brochure|poster|scale|1:18|1:24|1:43|1:64|diecast|toy|drawing|sketch|blueprint|stamp|crash|wreck|wrecked|salvage|detail|taillight|headlight|grille|exhaust|trunk|boot|underside|undercarriage|chassis|cutaway|gearbox|shifter|pedal|instrument|cluster|key|manual|replica|kit[- ]car|slot[- ]car|lego|hot[- ]wheels|tomica|matchbox|forza|gran[- ]turismo|assetto|gta)\b/i;

// Dominios conocidos por fotografía limpia de coche solo (solo sirve para
// desempatar/ordenar ANTES de pasar al juez visual; NO excluye ninguna web).
const CLEAN_SOURCE_BONUS_RE =
  /(bringatrailer\.com|rmsothebys\.com|collectingcars\.com|carsandbids\.com|bonhams\.com|broadarrowauctions\.com|goodingco\.com|artcurial\.com|wheelsage\.org|netcarshow\.com|favcars\.com|ultimatecarpage\.com|supercars\.net|press\.|media\.)/i;

export function extractDomain(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Protección SSRF básica para descargas server-side (action: "import").
 * Solo permite http/https hacia hosts públicos (bloquea localhost, IPs privadas
 * y metadatos cloud).
 */
export function isSafePublicHttpUrl(urlStr) {
  if (typeof urlStr !== "string") return false;
  let u;
  try {
    u = new URL(urlStr.trim());
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return false;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  if (host.startsWith("[")) {
    const inner = host.slice(1, -1);
    if (inner === "::1" || inner.startsWith("fe80:") || inner.startsWith("fc") || inner.startsWith("fd")) {
      return false;
    }
  }
  return true;
}

/**
 * Filtra y ordena resultados brutos de búsqueda por criterios técnicos duros:
 * mínimo 2K (>= 2000 px ancho), horizontal, sin bancos de stock con marca de
 * agua y sin palabras de interior/motor/maqueta.
 */
export function filterAndRankCandidates(
  rawItems,
  {
    limit = MAX_VISION_CANDIDATES,
    minWidth = MIN_WIDTH_PX,
    minHeight = MIN_HEIGHT_PX,
  } = {}
) {
  const seen = new Set();
  const filtered = [];

  for (const item of rawItems || []) {
    const imageUrl = typeof item?.imageUrl === "string" ? item.imageUrl.trim() : "";
    if (!imageUrl || !isSafePublicHttpUrl(imageUrl)) continue;
    if (seen.has(imageUrl)) continue;

    const width = Number(item?.imageWidth) || 0;
    const height = Number(item?.imageHeight) || 0;
    if (width < minWidth || height < minHeight) continue;

    const aspect = width / height;
    if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) continue;

    const domain = extractDomain(imageUrl) || extractDomain(item?.link || "");
    if (BLOCKED_DOMAINS_RE.test(domain) || BLOCKED_DOMAINS_RE.test(imageUrl)) continue;

    const title = String(item?.title || "").trim();
    if (BAD_TEXT_RE.test(title) || BAD_TEXT_RE.test(imageUrl)) continue;

    seen.add(imageUrl);

    let preScore = 0;
    if (width >= 4500) preScore += 36;
    else if (width >= 3840) preScore += 30;
    else if (width >= 3000) preScore += 22;
    else preScore += 14;

    if (CLEAN_SOURCE_BONUS_RE.test(domain) || CLEAN_SOURCE_BONUS_RE.test(item?.link || "")) {
      preScore += 20;
    }
    preScore += Math.max(0, 15 - Math.abs(aspect - 1.5) * 25);

    filtered.push({
      imageUrl,
      thumbnailUrl:
        typeof item?.thumbnailUrl === "string" && item.thumbnailUrl.startsWith("http")
          ? item.thumbnailUrl
          : imageUrl,
      width,
      height,
      aspect: Number(aspect.toFixed(2)),
      domain,
      title,
      sourcePage: typeof item?.link === "string" ? item.link : "",
      preScore: Math.round(preScore),
    });
  }

  filtered.sort((a, b) => b.preScore - a.preScore || b.width - a.width);
  return filtered.slice(0, limit);
}

/**
 * Construye las dos consultas complementarias sobre toda la web en texto plano
 * (sin operadores avanzados como `OR`, `-palabra` ni comillas, que Serper
 * bloquea en cuentas gratuitas con HTTP 400 "Query pattern not allowed").
 * El filtrado de interiores/motores ya lo hacen BAD_TEXT_RE y la visión IA.
 */
export function buildSearchQueries({ marca, modelo, anio, queryExtra }) {
  const base = [marca, modelo, anio, queryExtra]
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .join(" ");
  return [
    `${base} exterior car photo high resolution`,
    `${base} auction press studio 4k photo`,
  ];
}

async function querySerperImages(query, apiKey) {
  const res = await conTimeout(
    fetch("https://google.serper.dev/images", {
      method: "POST",
      headers: {
        "X-API-KEY": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ q: query, num: 30 }),
    }),
    SERPER_TIMEOUT_MS,
    { etiqueta: "serper images" }
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Serper HTTP ${res.status}${txt ? `: ${txt.slice(0, 120)}` : ""}`);
  }
  const data = await res.json();
  return Array.isArray(data?.images) ? data.images : [];
}

/**
 * Descarga una miniatura ligera en JPEG <= 720px para pasársela a Groq Vision
 * en base64 (data URL). Evita fallos por hotlink/referer y mantiene el payload ligero.
 */
async function fetchThumbnailDataUrl(candidate) {
  const urlsToTry = [candidate.thumbnailUrl, candidate.imageUrl].filter(Boolean);
  for (const url of urlsToTry) {
    try {
      const res = await conTimeout(
        fetch(url, {
          headers: { "User-Agent": BROWSER_UA, Accept: "image/*" },
          redirect: "follow",
        }),
        6000,
        { etiqueta: "thumb" }
      );
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 2000) continue;
      const normalized = await sharp(buf)
        .rotate()
        .resize({ width: 720, withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      return `data:image/jpeg;base64,${normalized.toString("base64")}`;
    } catch {
      // Probamos la siguiente URL
    }
  }
  return null;
}

/**
 * Clasifica candidatas evaluadas en `aprobadas` (tolerancia cero) y `descartadas`.
 */
export function partitionEvaluated(candidates, evaluaciones) {
  const byIdx = new Map();
  for (const ev of evaluaciones || []) {
    byIdx.set(Number(ev.indice), ev);
  }

  const aprobadas = [];
  const descartadas = [];

  candidates.forEach((cand, i) => {
    const idx = i + 1;
    const ev = byIdx.get(idx);
    if (!ev) {
      descartadas.push({
        ...cand,
        evaluacion: {
          es_coche_exacto: false,
          sin_personas: false,
          sin_otros_coches: false,
          exterior_limpio: false,
          matricula_chivata: false,
          nota: 1,
          motivo: "Sin evaluación devuelta por el modelo.",
        },
      });
      return;
    }

    const passes =
      ev.es_coche_exacto === true &&
      ev.sin_personas === true &&
      ev.sin_otros_coches === true &&
      ev.exterior_limpio === true &&
      Number(ev.nota) >= MIN_PASSING_SCORE;

    const enriched = {
      imageUrl: cand.imageUrl,
      thumbnailUrl: cand.thumbnailUrl,
      width: cand.width,
      height: cand.height,
      aspect: cand.aspect,
      domain: cand.domain,
      title: cand.title,
      sourcePage: cand.sourcePage,
      evaluacion: {
        es_coche_exacto: Boolean(ev.es_coche_exacto),
        sin_personas: Boolean(ev.sin_personas),
        sin_otros_coches: Boolean(ev.sin_otros_coches),
        exterior_limpio: Boolean(ev.exterior_limpio),
        matricula_chivata: Boolean(ev.matricula_chivata),
        nota: Number(ev.nota) || 1,
        motivo: String(ev.motivo || "").trim(),
      },
    };

    if (passes) aprobadas.push(enriched);
    else descartadas.push(enriched);
  });

  aprobadas.sort((a, b) => b.evaluacion.nota - a.evaluacion.nota || b.width - a.width);
  descartadas.sort((a, b) => b.evaluacion.nota - a.evaluacion.nota || b.width - a.width);

  return { aprobadas, descartadas };
}

async function resolveGroqVisionFallback(groq, failedModel) {
  try {
    const list = await conTimeout(groq.models.list(), 5000, { etiqueta: "groq models" });
    const ids = (list?.data || [])
      .map((m) => m.id)
      .filter((id) => id && id !== failedModel && !/guard|whisper|tts/i.test(id));
    for (const rx of GROQ_VISION_FALLBACK_ORDER) {
      const hit = ids.find((id) => rx.test(id));
      if (hit) return hit;
    }
  } catch {
    // Sin respaldo disponible
  }
  return null;
}

async function evaluateBatchWithGroq(groq, model, batch, { marca, modelo, anio }) {
  const targetLabel = [marca, modelo, anio ? `(${anio})` : ""].filter(Boolean).join(" ");
  const content = [
    {
      type: "text",
      text:
        `Eres el editor fotográfico de "Coche del Día". Evalúa cada foto para:\n` +
        `COCHE OBJETIVO: ${targetLabel}.\n\n` +
        `Reglas de TOLERANCIA CERO:\n` +
        `1. es_coche_exacto: true SOLO si coincide exactamente marca, modelo, generación/año y carrocería (ej. Stradale de calle != coche de rally con dorsales).\n` +
        `2. sin_personas: true SOLO si NO aparece NINGUNA persona en toda la foto (ni al fondo, ni caminando, ni dentro visible).\n` +
        `3. sin_otros_coches: true SOLO si NO aparece NINGÚN otro coche o vehículo en toda la foto (ni aparcado detrás ni en una esquina).\n` +
        `4. exterior_limpio: true SOLO si es exterior completo y nítido, sin recortar paragolpes/ruedas, sin interiores/motores, sin cadenas/vallas/carteles de museo, sin marcas de agua ni maquetas/renders.\n` +
        `5. matricula_chivata: true si una matrícula o cartel escribe explícitamente la marca o modelo.\n` +
        `6. nota: entero 1..10 (calidad fotográfica global).\n` +
        `7. motivo: frase muy breve en español (máx. 12 palabras).\n\n` +
        `Responde EXCLUSIVAMENTE un objeto JSON válido con esta forma exacta:\n` +
        `{"evaluaciones":[{"indice":1,"es_coche_exacto":true,"sin_personas":true,"sin_otros_coches":true,"exterior_limpio":true,"matricula_chivata":false,"nota":8,"motivo":"..."}]}\n` +
        `Usa los números de índice exactos que acompañan a cada imagen.`,
    },
  ];

  for (const item of batch) {
    content.push({
      type: "text",
      text: `Candidata #${item.indice} (${item.cand.width}x${item.cand.height}, ${item.cand.domain}):`,
    });
    content.push({
      type: "image_url",
      image_url: { url: item.dataUrl },
    });
  }

  const completion = await conTimeout(
    groq.chat.completions.create({
      model,
      temperature: 0.1,
      max_tokens: 1024,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content }],
    }),
    GROQ_VISION_TIMEOUT_MS,
    { etiqueta: "groq vision" }
  );

  const rawText = completion?.choices?.[0]?.message?.content || "";
  const parsed = JSON.parse(rawText);
  if (!Array.isArray(parsed?.evaluaciones)) {
    throw new Error("Groq Vision no devolvió array evaluaciones");
  }
  return parsed.evaluaciones;
}

async function evaluateWithGroqVision(viewable, { marca, modelo, anio }) {
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) return { ok: false, reason: "GROQ_API_KEY no configurada" };

  const groq = new Groq({ apiKey: groqKey });
  let model = process.env.SEARCH_VISION_MODEL || DEFAULT_GROQ_VISION_MODEL;

  const indexed = viewable.map((v, i) => ({ ...v, indice: i + 1 }));
  const batches = [];
  for (let i = 0; i < indexed.length; i += VISION_BATCH_SIZE) {
    batches.push(indexed.slice(i, i + VISION_BATCH_SIZE));
  }

  try {
    const results = await Promise.all(
      batches.map((b) => evaluateBatchWithGroq(groq, model, b, { marca, modelo, anio }))
    );
    return { ok: true, model, evaluaciones: results.flat() };
  } catch (err) {
    const status = err?.status || err?.statusCode;
    // Si el modelo rotó (404) o está saturado (429/503), probamos respaldo dinámico una vez.
    if (status === 404 || status === 429 || status === 503 || status === 400) {
      const fallbackModel = await resolveGroqVisionFallback(groq, model);
      if (fallbackModel) {
        try {
          const results = await Promise.all(
            batches.map((b) =>
              evaluateBatchWithGroq(groq, fallbackModel, b, { marca, modelo, anio })
            )
          );
          return { ok: true, model: fallbackModel, evaluaciones: results.flat() };
        } catch (err2) {
          return { ok: false, reason: err2?.message || "Error en Groq Vision respaldo" };
        }
      }
    }
    return { ok: false, reason: err?.message || "Error en Groq Vision" };
  }
}

async function handleSearch(body, res) {
  const serperKey = process.env.SERPER_API_KEY;
  if (!serperKey) {
    return res.status(503).json({
      error:
        "Búsqueda de imágenes no configurada (falta SERPER_API_KEY en el servidor).",
    });
  }

  const marca = typeof body.marca === "string" ? body.marca.trim() : "";
  const modelo = typeof body.modelo === "string" ? body.modelo.trim() : "";
  const anio = body.anio != null ? String(body.anio).trim() : "";
  const queryExtra = typeof body.query_extra === "string" ? body.query_extra.trim().slice(0, 80) : "";
  const { minWidth, minHeight } = resolveMinResolution(body.min_res);

  if (!marca || !modelo) {
    return res.status(400).json({ error: "Marca y modelo son obligatorios para buscar fotos." });
  }

  const queries = buildSearchQueries({ marca, modelo, anio, queryExtra });
  const settled = await Promise.allSettled(queries.map((q) => querySerperImages(q, serperKey)));

  const rawItems = [];
  for (const r of settled) {
    if (r.status === "fulfilled") rawItems.push(...r.value);
  }

  if (rawItems.length === 0) {
    const firstErr = settled.find((r) => r.status === "rejected")?.reason?.message;
    if (firstErr) {
      return res.status(502).json({ error: `Error buscando imágenes: ${firstErr}` });
    }
    return res.status(200).json({
      aprobadas: [],
      descartadas: [],
      total_bruto: 0,
      total_2k: 0,
    });
  }

  const candidates = filterAndRankCandidates(rawItems, {
    limit: MAX_VISION_CANDIDATES,
    minWidth,
    minHeight,
  });
  if (candidates.length === 0) {
    return res.status(200).json({
      aprobadas: [],
      descartadas: [],
      total_bruto: rawItems.length,
      total_2k: 0,
    });
  }

  // Descargamos miniaturas en paralelo para pasarlas a Groq Vision (gratis).
  const dataUrls = await Promise.all(candidates.map((c) => fetchThumbnailDataUrl(c)));
  const viewable = [];
  for (let i = 0; i < candidates.length; i++) {
    if (dataUrls[i]) viewable.push({ cand: candidates[i], dataUrl: dataUrls[i] });
  }

  if (viewable.length > 0) {
    const vision = await evaluateWithGroqVision(viewable, { marca, modelo, anio });
    if (vision.ok) {
      const { aprobadas, descartadas } = partitionEvaluated(
        viewable.map((v) => v.cand),
        vision.evaluaciones
      );
      return res.status(200).json({
        aprobadas,
        descartadas,
        total_bruto: rawItems.length,
        total_2k: candidates.length,
        modelo_vision: vision.model,
        vision_fallback: false,
      });
    }
    console.warn("[search-images] Groq Vision degradado a selección directa:", vision.reason);
  }

  // Degradación limpia (0 €): devolvemos las candidatas >= 2K directamente para
  // que el admin elija visualmente en 1 clic sin bloquearse por cuotas de IA.
  const directas = candidates.map((c) => ({
    imageUrl: c.imageUrl,
    thumbnailUrl: c.thumbnailUrl,
    width: c.width,
    height: c.height,
    aspect: c.aspect,
    domain: c.domain,
    title: c.title,
    sourcePage: c.sourcePage,
    evaluacion: null,
  }));

  return res.status(200).json({
    aprobadas: directas,
    descartadas: [],
    total_bruto: rawItems.length,
    total_2k: candidates.length,
    modelo_vision: null,
    vision_fallback: true,
  });
}

function sanitizeSlug(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 60);
}

async function handleImport(body, res) {
  const missing = getMissingAdminEnvs();
  if (missing.length > 0) {
    return res.status(503).json({
      error: `Faltan variables de Supabase admin: ${missing.join(", ")}`,
    });
  }

  const imageUrl = typeof body.image_url === "string" ? body.image_url.trim() : "";
  if (!isSafePublicHttpUrl(imageUrl)) {
    return res.status(400).json({ error: "URL de imagen inválida o no permitida." });
  }

  const imgRes = await conTimeout(
    fetch(imageUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "image/avif,image/webp,image/apng,image/jpeg,image/png,*/*;q=0.8",
      },
      redirect: "follow",
    }),
    FETCH_IMG_TIMEOUT_MS,
    { etiqueta: "descarga imagen 2K" }
  );

  if (!imgRes.ok) {
    return res.status(502).json({
      error: `El servidor origen rechazó la descarga (HTTP ${imgRes.status}). Prueba otra candidata.`,
    });
  }

  const contentType = (imgRes.headers.get("content-type") || "").toLowerCase();
  if (contentType && !contentType.startsWith("image/")) {
    return res.status(400).json({
      error: "La URL no devolvió una imagen válida (posible bloqueo hotlink).",
    });
  }

  const rawBuf = Buffer.from(await imgRes.arrayBuffer());
  if (rawBuf.length === 0) {
    return res.status(502).json({ error: "Imagen vacía al descargar." });
  }
  if (rawBuf.length > MAX_IMPORT_BYTES) {
    return res.status(413).json({ error: "La imagen supera el límite de 25 MB." });
  }

  let meta;
  try {
    meta = await sharp(rawBuf).metadata();
  } catch {
    return res.status(400).json({
      error: "Los bytes descargados no son una imagen válida.",
    });
  }

  const { minWidth, minHeight } = resolveMinResolution(body.min_res);
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (width < minWidth || height < minHeight) {
    return res.status(422).json({
      error: `La imagen real mide ${width}×${height} px (mínimo exigido: ${minWidth}×${minHeight} px). Prueba otra candidata o baja el filtro a 2K.`,
    });
  }

  const isWebp = meta.format === "webp";
  const outBuf = isWebp
    ? await sharp(rawBuf).rotate().webp({ quality: 92 }).toBuffer()
    : await sharp(rawBuf).rotate().jpeg({ quality: 92, mozjpeg: true }).toBuffer();

  const ext = isWebp ? "webp" : "jpg";
  const outMime = isWebp ? "image/webp" : "image/jpeg";
  const slug =
    sanitizeSlug([body.marca, body.modelo, body.anio].filter(Boolean).join("-")) ||
    "coche";
  const storagePath = `${Date.now()}-${slug}.${ext}`;

  const supabase = getSupabaseAdmin();
  const { error: uploadError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, outBuf, {
      cacheControl: "3600",
      upsert: false,
      contentType: outMime,
    });

  if (uploadError) {
    return res.status(502).json({
      error: `No se pudo subir la imagen a Storage: ${uploadError.message}`,
    });
  }

  const { data: publicData } = supabase.storage
    .from(STORAGE_BUCKET)
    .getPublicUrl(storagePath);

  if (!publicData?.publicUrl) {
    return res.status(502).json({ error: "No se pudo obtener la URL pública." });
  }

  return res.status(200).json({
    publicUrl: publicData.publicUrl,
    width,
    height,
    bytes: outBuf.length,
    format: ext,
  });
}

export default async function handler(req, res) {
  if (methodGuard(req, res, "POST")) return;

  try {
    const { error: authError } = await requireAdmin(req);
    if (authError) {
      return res.status(authError.status).json({ error: authError.message });
    }

    const body = parseBody(req);
    const action = body?.action === "import" ? "import" : "search";

    if (action === "import") {
      return await handleImport(body, res);
    }
    return await handleSearch(body, res);
  } catch (err) {
    console.error("[search-images] error:", err);
    return res.status(500).json({
      error: err?.message || "Error inesperado en el buscador de imágenes.",
    });
  }
}

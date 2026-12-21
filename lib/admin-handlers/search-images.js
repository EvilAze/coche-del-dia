// lib/admin-handlers/search-images.js
// Buscador e importador de fotos 2K verificadas por VISIÓN IA para el admin.
//
// Dos acciones sobre el mismo endpoint POST /api/admin/search-images (respeta
// el límite de 12 funciones serverless de Vercel Hobby):
//
//   1. action: "search" (default)
//      Body: { marca, modelo, anio?, query_extra? }
//      - Busca en toda la web vía Serper.dev (SERPER_API_KEY) con dos consultas
//        en paralelo (exterior general + subastas/prensa/estudio).
//      - Filtro técnico duro: ancho >= 2000 px (mínimo 2K), alto >= 1100 px,
//        orientación horizontal (1.20–2.15), fuera bancos de stock con marca
//        de agua y fuera títulos de interior/motor/maqueta.
//      - Juez visual multimodal (Claude vía ANTHROPIC_API_KEY, tool_use forzado):
//        inspecciona las top candidatas en UNA sola llamada y aplica tolerancia
//        cero: 0 personas, 0 otros coches, coche exacto y exterior limpio.
//      - Devuelve { aprobadas, descartadas, total_bruto, total_2k }.
//
//   2. action: "import"
//      Body: { image_url, marca?, modelo?, anio? }
//      - Descarga la foto elegida desde el servidor (evita CORS del navegador),
//        valida con sharp que sea una imagen real >= 2000 px de ancho y la sube
//        al bucket público `cars_images` de Supabase Storage.
//      - Devuelve { publicUrl, width, height, bytes, format }.
//
// Degradación silenciosa: si falta SERPER_API_KEY o ANTHROPIC_API_KEY responde
// 503 con un mensaje claro, igual que analyze-image.js y describe-car.js.

import Anthropic from "@anthropic-ai/sdk";
import sharp from "sharp";
import { requireAdmin } from "../../api/_lib/auth.js";
import { methodGuard, parseBody } from "../../api/_lib/http.js";
import { getSupabaseAdmin, getMissingAdminEnvs } from "../../api/_lib/supabase.js";
import { conTimeout } from "../../api/_lib/timeout.js";

const STORAGE_BUCKET = "cars_images";
const DEFAULT_VISION_MODEL = "claude-haiku-4-5";

export const MIN_WIDTH_PX = 2000;
export const MIN_HEIGHT_PX = 1100;
export const MIN_ASPECT = 1.2;
export const MAX_ASPECT = 2.15;
const MAX_VISION_CANDIDATES = 8;
const MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MB
const SERPER_TIMEOUT_MS = 10000;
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
  // Bloquear IPv4 privadas / loopback / link-local (incluye 169.254.169.254 metadata)
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  // Bloquear IPv6 literales locales/loopback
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
export function filterAndRankCandidates(rawItems, { limit = MAX_VISION_CANDIDATES } = {}) {
  const seen = new Set();
  const filtered = [];

  for (const item of rawItems || []) {
    const imageUrl = typeof item?.imageUrl === "string" ? item.imageUrl.trim() : "";
    if (!imageUrl || !isSafePublicHttpUrl(imageUrl)) continue;
    if (seen.has(imageUrl)) continue;

    const width = Number(item?.imageWidth) || 0;
    const height = Number(item?.imageHeight) || 0;
    if (width < MIN_WIDTH_PX || height < MIN_HEIGHT_PX) continue;

    const aspect = width / height;
    if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) continue;

    const domain = extractDomain(imageUrl) || extractDomain(item?.link || "");
    if (BLOCKED_DOMAINS_RE.test(domain) || BLOCKED_DOMAINS_RE.test(imageUrl)) continue;

    const title = String(item?.title || "").trim();
    if (BAD_TEXT_RE.test(title) || BAD_TEXT_RE.test(imageUrl)) continue;

    seen.add(imageUrl);

    // Puntuación heurística solo para decidir qué top N pasan al juez visual.
    let preScore = 0;
    if (width >= 3200) preScore += 30;
    else if (width >= 2400) preScore += 22;
    else preScore += 14;

    if (CLEAN_SOURCE_BONUS_RE.test(domain) || CLEAN_SOURCE_BONUS_RE.test(item?.link || "")) {
      preScore += 20;
    }
    // Aspect ratio cercano a 3:2 (1.5) o 16:10 (1.6) es ideal para el juego.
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
 * El filtrado de interiores/motores ya lo hacen BAD_TEXT_RE y Claude Vision.
 */
export function buildSearchQueries({ marca, modelo, anio, queryExtra }) {
  const base = [marca, modelo, anio, queryExtra]
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .join(" ");
  return [
    `${base} exterior car photo`,
    `${base} auction press studio photo`,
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
 * Descarga una miniatura ligera para pasársela a Claude en base64.
 * Usar base64 evita que Anthropic falle al intentar acceder a servidores con
 * hotlink protection o referer checks.
 */
async function fetchThumbnailBase64(candidate) {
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
      // Normalizamos a JPEG <= 800px para que Claude la vea nítida y rápida sin
      // gastar tokens de más ni tropezar con formatos raros (avif/bmp/etc.).
      const normalized = await sharp(buf)
        .rotate()
        .resize({ width: 800, withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer();
      return {
        media_type: "image/jpeg",
        data: normalized.toString("base64"),
      };
    } catch {
      // Probamos la siguiente URL
    }
  }
  return null;
}

const EVALUATE_TOOL = {
  name: "evaluar_candidatas",
  description:
    "Evalúa cada foto candidata de coche con criterios estrictos de calidad visual y limpieza.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      evaluaciones: {
        type: "array",
        items: {
          type: "object",
          properties: {
            indice: {
              type: "integer",
              description: "Número de candidata (1..N) tal como aparece etiquetada.",
            },
            es_coche_exacto: {
              type: "boolean",
              description:
                "true SOLO si el coche corresponde exactamente a la marca, modelo, generación/año y carrocería pedidos (p. ej. versión de calle vs rally, generación correcta). Si dudas, false.",
            },
            sin_personas: {
              type: "boolean",
              description:
                "TOLERANCIA CERO: true SOLO si NO aparece ninguna persona en toda la foto (ni de fondo, ni caminando, ni conduciendo de forma visible, ni medio cuerpo).",
            },
            sin_otros_coches: {
              type: "boolean",
              description:
                "TOLERANCIA CERO: true SOLO si NO aparece ningún otro coche o vehículo en toda la foto (ni aparcado detrás, ni al lado, ni asomando por una esquina).",
            },
            exterior_limpio: {
              type: "boolean",
              description:
                "true SOLO si es una toma exterior completa y nítida del coche (3/4 delantero, 3/4 trasero o perfil), sin recortar paragolpes/ruedas, sin interiores, motores, cadenas, vallas, atriles/carteles, marcas de agua, texto superpuesto, maquetas ni renders de videojuegos.",
            },
            matricula_chivata: {
              type: "boolean",
              description:
                "true si una matrícula o cartel visible en el coche escribe explícitamente la marca o el nombre del modelo (spoiler para un juego de adivinanza).",
            },
            nota: {
              type: "integer",
              enum: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
              description:
                "Calidad fotográfica global (nitidez, iluminación, fondo limpio, ángulo atractivo para portada). 1-5 mediocre, 6-7 buena, 8-10 excelente nivel subasta/prensa.",
            },
            motivo: {
              type: "string",
              description:
                "Explicación breve en español (máx. 15 palabras) del veredicto o motivo del descarte.",
            },
          },
          required: [
            "indice",
            "es_coche_exacto",
            "sin_personas",
            "sin_otros_coches",
            "exterior_limpio",
            "matricula_chivata",
            "nota",
            "motivo",
          ],
          additionalProperties: false,
        },
      },
    },
    required: ["evaluaciones"],
    additionalProperties: false,
  },
};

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

async function handleSearch(body, res) {
  const serperKey = process.env.SERPER_API_KEY;
  if (!serperKey) {
    return res.status(503).json({
      error:
        "Búsqueda de imágenes no configurada (falta SERPER_API_KEY en el servidor).",
    });
  }
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (!anthropicKey) {
    return res.status(503).json({
      error:
        "Verificación visual con IA no configurada (falta ANTHROPIC_API_KEY en el servidor).",
    });
  }

  const marca = typeof body.marca === "string" ? body.marca.trim() : "";
  const modelo = typeof body.modelo === "string" ? body.modelo.trim() : "";
  const anio = body.anio != null ? String(body.anio).trim() : "";
  const queryExtra = typeof body.query_extra === "string" ? body.query_extra.trim().slice(0, 80) : "";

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

  const candidates = filterAndRankCandidates(rawItems, { limit: MAX_VISION_CANDIDATES });
  if (candidates.length === 0) {
    return res.status(200).json({
      aprobadas: [],
      descartadas: [],
      total_bruto: rawItems.length,
      total_2k: 0,
    });
  }

  // Descargamos miniaturas en paralelo para enviarlas en base64 a Claude Vision.
  const thumbs = await Promise.all(candidates.map((c) => fetchThumbnailBase64(c)));
  const viewable = [];
  for (let i = 0; i < candidates.length; i++) {
    if (thumbs[i]) viewable.push({ cand: candidates[i], thumb: thumbs[i] });
  }

  if (viewable.length === 0) {
    return res.status(200).json({
      aprobadas: [],
      descartadas: [],
      total_bruto: rawItems.length,
      total_2k: candidates.length,
    });
  }

  const content = [
    {
      type: "text",
      text:
        `Eres el editor fotográfico de "Coche del Día". Buscamos la mejor foto exterior para:\n` +
        `COCHE OBJETIVO: ${[marca, modelo, anio ? `(${anio})` : ""].filter(Boolean).join(" ")}.\n\n` +
        `Reglas de TOLERANCIA CERO (sé extremadamente estricto):\n` +
        `1. es_coche_exacto: debe coincidir exactamente la marca, el modelo, la generación/año y la carrocería (ej. Stradale de calle ≠ coche de rally con dorsales).\n` +
        `2. sin_personas: CERO personas en toda la imagen (ni al fondo, ni de espaldas, ni conduciendo de forma visible).\n` +
        `3. sin_otros_coches: CERO otros vehículos en toda la imagen (ni aparcados atrás ni asomando en una esquina).\n` +
        `4. exterior_limpio: coche completo, nítido, sin recortes, sin interiores/motores, sin cadenas/vallas/carteles de museo, sin marcas de agua ni texto superpuesto.\n\n` +
        `Evalúa las ${viewable.length} imágenes numeradas a continuación y llama a la herramienta evaluar_candidatas.`,
    },
  ];

  viewable.forEach((v, i) => {
    content.push({
      type: "text",
      text: `Candidata #${i + 1} (${v.cand.width}x${v.cand.height}, ${v.cand.domain}):`,
    });
    content.push({
      type: "image",
      source: {
        type: "base64",
        media_type: v.thumb.media_type,
        data: v.thumb.data,
      },
    });
  });

  const client = new Anthropic({ apiKey: anthropicKey });
  const model = process.env.SEARCH_VISION_MODEL || DEFAULT_VISION_MODEL;

  const message = await client.messages.create({
    model,
    max_tokens: 2048,
    tools: [EVALUATE_TOOL],
    tool_choice: { type: "tool", name: EVALUATE_TOOL.name },
    messages: [{ role: "user", content }],
  });

  const toolUse = message.content.find(
    (block) => block.type === "tool_use" && block.name === EVALUATE_TOOL.name
  );
  if (!toolUse || !Array.isArray(toolUse.input?.evaluaciones)) {
    return res.status(502).json({
      error: "El juez visual no devolvió evaluaciones estructuradas.",
    });
  }

  const { aprobadas, descartadas } = partitionEvaluated(
    viewable.map((v) => v.cand),
    toolUse.input.evaluaciones
  );

  return res.status(200).json({
    aprobadas,
    descartadas,
    total_bruto: rawItems.length,
    total_2k: candidates.length,
    modelo_vision: model,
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

  const width = meta.width || 0;
  const height = meta.height || 0;
  if (width < MIN_WIDTH_PX || height < MIN_HEIGHT_PX) {
    return res.status(422).json({
      error: `La imagen real mide ${width}×${height} px (mínimo exigido: ${MIN_WIDTH_PX}×${MIN_HEIGHT_PX} px). Prueba otra candidata.`,
    });
  }

  // Conservamos la resolución original intacta (sin reescalar hacia abajo,
  // igual que api/_lib/imagen-origen.js), normalizando orientación EXIF y
  // formato a JPEG de alta calidad o WebP si ya venía en WebP.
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

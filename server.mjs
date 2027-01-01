// server.mjs — Standalone Node.js 22+ server for Coche del Día (replaces Vercel runtime)
// Serves build/ static SPA, middleware logic (admin gate, /r/ OG rewrite, / hero preload),
// and all 14 api/ handlers (both Node (req,res) and Web Fetch Edge Request->Response).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env / .env.local before importing API handlers that read process.env at module load
function loadEnvIfExists(filePath) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvIfExists(path.join(__dirname, ".env.production"));
loadEnvIfExists(path.join(__dirname, ".env"));
loadEnvIfExists(path.join(__dirname, ".env.local"));

// Dynamic imports after env vars are loaded
const [
  { cabeceraCookie, decidirPuerta },
  { default: carImage },
  { default: dailyImage },
  { default: dailyStats },
  { default: deleteAccount },
  { default: garage },
  { default: getDailyCar },
  { default: health },
  { default: listCars },
  { default: ogImage },
  { default: push },
  { default: validateGuess },
  { default: adminDispatch },
  { default: cronDispatch },
  { default: repescaDispatch },
] = await Promise.all([
  import("./api/_lib/edge/admin-gate.js"),
  import("./api/car-image.js"),
  import("./api/daily-image.js"),
  import("./api/daily-stats.js"),
  import("./api/delete-account.js"),
  import("./api/garage.js"),
  import("./api/get-daily-car.js"),
  import("./api/health.js"),
  import("./api/list-cars.js"),
  import("./api/og-image.js"),
  import("./api/push.js"),
  import("./api/validate-guess.js"),
  import("./api/admin/[...slug].js"),
  import("./api/cron/[...job].js"),
  import("./api/repesca/[...action].js"),
]);

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || "127.0.0.1";
const BUILD_DIR = path.join(__dirname, "build");
const MAX_BODY_BYTES = 15 * 1024 * 1024; // 15 MB

const ADMIN_HOST = process.env.ADMIN_HOST || "";
const ADMIN_GATE_KEY = process.env.ADMIN_GATE_KEY || "";
const CABECERAS_INTERNAS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cache-Control": "private, no-store",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json; charset=utf-8",
};

const RUTA_RESULTADO = /^\/r\/(\d{2}-\d{2})\/([0-7]{0,5})\/?$/;
const IMAGE_SIZES = "(max-width: 480px) 200vw, (max-width: 1280px) 1280px, 1920px";

const EDGE_ROUTES = {
  "/api/delete-account": deleteAccount,
  "/api/get-daily-car": getDailyCar,
  "/api/health": health,
  "/api/push": push,
};

const NODE_ROUTES = {
  "/api/car-image": carImage,
  "/api/daily-image": dailyImage,
  "/api/daily-stats": dailyStats,
  "/api/garage": garage,
  "/api/list-cars": listCars,
  "/api/og-image": ogImage,
  "/api/validate-guess": validateGuess,
};

function todayInMadrid() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

let preloadCache = { mtimeMs: 0, value: null };
function getLocalDailyPreload() {
  const localPath = process.env.LOCAL_EDGE_CONFIG_PATH;
  if (!localPath) return null;
  try {
    const st = fs.statSync(localPath);
    if (st.mtimeMs !== preloadCache.mtimeMs) {
      const parsed = JSON.parse(fs.readFileSync(localPath, "utf8"));
      preloadCache = { mtimeMs: st.mtimeMs, value: parsed?.daily_preload || null };
    }
    return preloadCache.value;
  } catch {
    return null;
  }
}

function getBaseHtml() {
  return fs.readFileSync(path.join(BUILD_DIR, "index.html"), "utf8");
}

// Resuelve el titular de pique a partir del código de la URL sin tocar la DB:
// último dígito "7" (marca+modelo+año) = victoria en N intentos; si no, "X/5".
function titularDeResultado(codigo) {
  if (!codigo) return null;
  const gano = codigo[codigo.length - 1] === "7";
  if (gano) {
    const n = codigo.length;
    return n === 1
      ? "Coche del Día · 1/5 — A la primera. ¿Te atreves?"
      : `Coche del Día · ${n}/5 — ¿Lo sacas en menos?`;
  }
  return "Coche del Día · X/5 — Hoy es un hueso. ¿Puedes sacarlo?";
}

function reescribirEtiquetas(html, fecha, codigo, origin = "https://cochedeldia.com") {
  const tarjeta = `${origin}/api/og-image?d=${fecha}&r=${codigo}`;
  const urlCompartida = `${origin}/r/${fecha}/${codigo}`;
  const titular = titularDeResultado(codigo);
  let out = html
    .replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/, `$1${tarjeta}$2`)
    .replace(/(<meta\s+property="og:image:secure_url"\s+content=")[^"]*(")/, `$1${tarjeta}$2`)
    .replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/, `$1${tarjeta}$2`)
    .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/, `$1${urlCompartida}$2`)
    .replace(/(<meta\s+name="twitter:url"\s+content=")[^"]*(")/, `$1${urlCompartida}$2`);

  if (titular) {
    out = out
      .replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/, `$1${titular}$2`)
      .replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/, `$1${titular}$2`);
  }
  return out;
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("Payload too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function decorateRes(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.headersSent) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    res.end(JSON.stringify(obj));
    return res;
  };
  res.send = (body) => {
    if (body === undefined || body === null) {
      res.end();
      return res;
    }
    if (Buffer.isBuffer(body)) {
      res.end(body);
      return res;
    }
    if (typeof body === "object") {
      return res.json(body);
    }
    res.end(String(body));
    return res;
  };
  res.redirect = (statusOrUrl, maybeUrl) => {
    const status = typeof statusOrUrl === "number" ? statusOrUrl : 307;
    const target = typeof statusOrUrl === "number" ? maybeUrl : statusOrUrl;
    res.statusCode = status;
    res.setHeader("Location", target);
    res.end();
    return res;
  };
  return res;
}

function parseQuery(searchParams) {
  const q = {};
  for (const [k, v] of searchParams.entries()) {
    if (k in q) {
      q[k] = Array.isArray(q[k]) ? [...q[k], v] : [q[k], v];
    } else {
      q[k] = v;
    }
  }
  return q;
}

async function runEdgeHandler(handler, req, res, fullUrl) {
  const method = req.method || "GET";
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  const rawBody = hasBody ? await readRawBody(req) : undefined;
  const webReq = new Request(fullUrl, {
    method,
    headers,
    body: hasBody && rawBody.length > 0 ? rawBody : undefined,
  });

  const webRes = await handler(webReq);
  res.statusCode = webRes.status;
  const setCookies = typeof webRes.headers.getSetCookie === "function" ? webRes.headers.getSetCookie() : [];
  for (const [k, v] of webRes.headers.entries()) {
    if (k.toLowerCase() === "set-cookie") continue;
    res.setHeader(k, v);
  }
  if (setCookies.length > 0) {
    res.setHeader("Set-Cookie", setCookies);
  }
  const buf = Buffer.from(await webRes.arrayBuffer());
  res.end(buf);
}

async function runNodeHandler(handler, req, res, urlObj, extraQuery = {}) {
  req.query = { ...parseQuery(urlObj.searchParams), ...extraQuery };
  const method = req.method || "GET";
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const raw = await readRawBody(req);
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (raw.length === 0) {
      req.body = {};
    } else if (ct.includes("application/json")) {
      try {
        req.body = JSON.parse(raw.toString("utf8"));
      } catch {
        req.body = raw.toString("utf8");
      }
    } else if (ct.includes("application/x-www-form-urlencoded")) {
      req.body = Object.fromEntries(new URLSearchParams(raw.toString("utf8")));
    } else {
      req.body = raw;
    }
  } else {
    req.body = undefined;
  }
  decorateRes(res);
  await handler(req, res);
}

function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!res.getHeader(k)) res.setHeader(k, v);
  }
}

function serveStaticFile(res, filePath, pathname, extraHeaders = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  applySecurityHeaders(res);
  res.setHeader("Content-Type", mime);

  if (pathname.startsWith("/assets/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else if (pathname === "/sitemap.xml" || pathname === "/robots.txt") {
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
  } else if (pathname === "/.well-known/assetlinks.json") {
    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=3600");
  } else if (ext === ".html") {
    res.setHeader("Cache-Control", "no-cache");
  }

  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.statusCode = 200;
  fs.createReadStream(filePath).pipe(res);
}

function matchesAdminGatePath(pathname) {
  return (
    pathname === "/" ||
    pathname === "/admin-tools" ||
    pathname.startsWith("/admin-tools/") ||
    pathname === "/preview" ||
    pathname.startsWith("/admin/")
  );
}

const server = http.createServer(async (req, res) => {
  try {
    const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
    const hostHeader = String(req.headers.host || `localhost:${PORT}`);
    const fullUrl = `${proto}://${hostHeader}${req.url || "/"}`;
    const urlObj = new URL(fullUrl);
    const pathname = urlObj.pathname;

    // 1. API routes
    if (pathname.startsWith("/api/")) {
      applySecurityHeaders(res);
      const cleanPath = pathname.endsWith("/") && pathname.length > 1 ? pathname.slice(0, -1) : pathname;

      if (EDGE_ROUTES[cleanPath]) {
        await runEdgeHandler(EDGE_ROUTES[cleanPath], req, res, fullUrl);
        return;
      }
      if (NODE_ROUTES[cleanPath]) {
        await runNodeHandler(NODE_ROUTES[cleanPath], req, res, urlObj);
        return;
      }
      if (cleanPath.startsWith("/api/admin/")) {
        const slug = cleanPath.slice("/api/admin/".length).split("/").filter(Boolean);
        await runNodeHandler(adminDispatch, req, res, urlObj, { slug });
        return;
      }
      if (cleanPath.startsWith("/api/cron/")) {
        const job = cleanPath.slice("/api/cron/".length).split("/").filter(Boolean);
        await runNodeHandler(cronDispatch, req, res, urlObj, { job });
        return;
      }
      if (cleanPath.startsWith("/api/repesca/")) {
        const action = cleanPath.slice("/api/repesca/".length).split("/").filter(Boolean);
        await runNodeHandler(repescaDispatch, req, res, urlObj, { action });
        return;
      }

      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    // 2. Middleware: Admin Gate
    let extraHtmlHeaders = {};
    if (matchesAdminGatePath(pathname) && ADMIN_HOST && ADMIN_GATE_KEY) {
      try {
        const decision = decidirPuerta({
          hostname: urlObj.hostname,
          pathname,
          search: urlObj.search,
          cookieHeader: String(req.headers.cookie || ""),
          hostInterno: ADMIN_HOST,
          clave: ADMIN_GATE_KEY,
        });
        if (decision.tipo === "redirigir") {
          res.writeHead(307, { Location: new URL(decision.a, urlObj).toString(), ...CABECERAS_INTERNAS });
          res.end();
          return;
        }
        if (decision.tipo === "sellar") {
          res.writeHead(307, {
            Location: new URL(decision.a, urlObj).toString(),
            "Set-Cookie": cabeceraCookie(ADMIN_GATE_KEY),
            ...CABECERAS_INTERNAS,
          });
          res.end();
          return;
        }
        if (decision.tipo === "ocultar") {
          res.writeHead(404, CABECERAS_INTERNAS);
          res.end();
          return;
        }
        if (decision.tipo === "seguir") {
          extraHtmlHeaders = { "Set-Cookie": cabeceraCookie(ADMIN_GATE_KEY), ...CABECERAS_INTERNAS };
        }
      } catch {
        // Degrade safely
      }
    }

    // 3. Middleware: Shared result OG rewrite (/r/DD-MM/CODIGO)
    if (pathname.startsWith("/r/")) {
      const m = pathname.match(RUTA_RESULTADO);
      if (m) {
        try {
          // En local (localhost/127.0.0.1) apuntamos al propio servidor para
          // poder probar /r/* + /api/og-image sin depender de producción; en
          // producción fijamos el dominio canónico (inmune a Host spoofing).
          const esLocal = urlObj.hostname === "127.0.0.1" || urlObj.hostname === "localhost";
          const origin = esLocal ? `http://${hostHeader}` : "https://cochedeldia.com";
          const html = reescribirEtiquetas(getBaseHtml(), m[1], m[2], origin);
          applySecurityHeaders(res);
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800",
            ...extraHtmlHeaders,
          });
          res.end(html);
          return;
        } catch {
          // Fall through to normal index.html
        }
      }
    }

    // 4. Static files in build/
    const safeRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
    const candidate = path.join(BUILD_DIR, safeRel);
    if (candidate.startsWith(BUILD_DIR) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      serveStaticFile(res, candidate, pathname, extraHtmlHeaders);
      return;
    }

    // 5. SPA fallback -> build/index.html (+ home Link preload header)
    if (pathname === "/") {
      try {
        const today = todayInMadrid();
        const preload = getLocalDailyPreload();
        if (preload?.img && preload.date === today) {
          const variant = `${preload.img}&z=1&f=avif`;
          const srcset = `${variant}&w=640 640w, ${variant}&w=1280 1280w, ${variant}&w=1920 1920w`;
          const fallback = `${variant}&w=1280`;
          extraHtmlHeaders.Link = `<${fallback}>; rel=preload; as=image; fetchpriority=high; imagesrcset="${srcset}"; imagesizes="${IMAGE_SIZES}"`;
        }
      } catch {
        // Degrade safely
      }
    }

    serveStaticFile(res, path.join(BUILD_DIR, "index.html"), "/index.html", extraHtmlHeaders);
  } catch (err) {
    console.error("[server] Unhandled error:", err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Internal Server Error" }));
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[coche-del-dia] Server listening on http://${HOST}:${PORT}`);
});

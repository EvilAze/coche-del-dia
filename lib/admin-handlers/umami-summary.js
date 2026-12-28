// lib/admin-handlers/umami-summary.js
// Agrega los datos de tráfico y comportamiento del Umami self-hosted
// (127.0.0.1:3002) para la pestaña «Analítica» del Taller.
//
//   GET /api/admin/umami-summary?range=24h|7d|14d|30d|90d

import { requireAdmin } from "../../api/_lib/auth.js";
import { methodGuard } from "../../api/_lib/http.js";

const RANGE_MS = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "14d": 14 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

let cachedToken = null;
let tokenFetchedAt = 0;
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

async function getUmamiToken(baseUrl, username, password, forceRefresh = false) {
  if (!forceRefresh && cachedToken && Date.now() - tokenFetchedAt < TOKEN_TTL_MS) {
    return cachedToken;
  }
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) throw new Error(`Umami auth HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.token) throw new Error("Umami auth sin token");
  cachedToken = data.token;
  tokenFetchedAt = Date.now();
  return cachedToken;
}

async function umamiGet(baseUrl, path, token) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    const err = new Error("UMAMI_UNAUTHORIZED");
    err.status = 401;
    throw err;
  }
  if (!res.ok) return null;
  return res.json();
}

function normalizeRows(arr, limit = 8) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((r) => r && r.x != null && Number(r.y) > 0)
    .slice(0, limit)
    .map((r) => ({ label: String(r.x), count: Number(r.y) }));
}

function valOf(statField) {
  if (typeof statField === "number") return statField;
  if (statField && typeof statField.value === "number") return statField.value;
  return 0;
}

export default async function handler(req, res) {
  if (methodGuard(req, res, "GET")) return;

  const { error: authError } = await requireAdmin(req);
  if (authError) {
    return res.status(authError.status).json({ error: authError.message });
  }

  const baseUrl = (process.env.UMAMI_API_URL || "http://127.0.0.1:3002").replace(/\/$/, "");
  const websiteId = process.env.UMAMI_WEBSITE_ID;
  const username = process.env.UMAMI_USERNAME || "admin";
  const password = process.env.UMAMI_PASSWORD;

  if (!websiteId || !password) {
    return res.status(200).json({ configured: false });
  }

  const rangeKey = typeof req.query?.range === "string" && RANGE_MS[req.query.range] ? req.query.range : "7d";
  const endAt = Date.now();
  const startAt = endAt - RANGE_MS[rangeKey];
  const qs = `startAt=${startAt}&endAt=${endAt}`;

  async function fetchAll(token) {
    const [
      active,
      stats,
      countries,
      cities,
      devices,
      oses,
      browsers,
      referrers,
      languages,
      events,
      propPlataforma,
      propTema,
    ] = await Promise.all([
      umamiGet(baseUrl, `/api/websites/${websiteId}/active`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/stats?${qs}`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=country&limit=8`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=city&limit=8`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=device&limit=5`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=os&limit=6`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=browser&limit=6`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=referrer&limit=8`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=language&limit=6`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/metrics?${qs}&type=event&limit=20`, token),
      umamiGet(baseUrl, `/api/websites/${websiteId}/event-data/values?${qs}&event=daily_win&propertyName=plataforma`, token).catch(() => null),
      umamiGet(baseUrl, `/api/websites/${websiteId}/event-data/values?${qs}&event=daily_win&propertyName=tema`, token).catch(() => null),
    ]);

    return {
      active,
      stats,
      countries,
      cities,
      devices,
      oses,
      browsers,
      referrers,
      languages,
      events,
      propPlataforma,
      propTema,
    };
  }

  try {
    let token = await getUmamiToken(baseUrl, username, password, false);
    let raw;
    try {
      raw = await fetchAll(token);
    } catch (err) {
      if (err?.status === 401) {
        token = await getUmamiToken(baseUrl, username, password, true);
        raw = await fetchAll(token);
      } else {
        throw err;
      }
    }

    const visitors = valOf(raw.stats?.visitors);
    const visits = valOf(raw.stats?.visits);
    const pageviews = valOf(raw.stats?.pageviews);
    const bounces = valOf(raw.stats?.bounces);
    const totaltime = valOf(raw.stats?.totaltime);

    const prevVisitors = valOf(raw.stats?.comparison?.visitors);
    const prevVisits = valOf(raw.stats?.comparison?.visits);
    const prevTotaltime = valOf(raw.stats?.comparison?.totaltime);

    const avgVisitSec = visits > 0 ? Math.round(totaltime / visits) : 0;
    const prevAvgVisitSec = prevVisits > 0 ? Math.round(prevTotaltime / prevVisits) : 0;
    const bounceRate = visits > 0 ? Number(((bounces / visits) * 100).toFixed(1)) : 0;
    const pagesPerVisit = visits > 0 ? Number((pageviews / visits).toFixed(2)) : 0;

    const gameEvents = normalizeRows(
      (Array.isArray(raw.events) ? raw.events : []).filter((e) => e?.x !== "web_vital"),
      12
    );

    const normalizeProp = (rows) =>
      Array.isArray(rows)
        ? rows
            .filter((r) => r && r.value != null && Number(r.total) > 0)
            .map((r) => ({ label: String(r.value), count: Number(r.total) }))
        : [];

    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({
      configured: true,
      range: rangeKey,
      dashboardUrl: "https://stats.cochedeldia.com",
      activeVisitors: Number(raw.active?.visitors ?? raw.active?.x ?? 0),
      summary: {
        visitors,
        prevVisitors,
        visits,
        prevVisits,
        pageviews,
        avgVisitSec,
        prevAvgVisitSec,
        bounceRate,
        pagesPerVisit,
      },
      breakdowns: {
        countries: normalizeRows(raw.countries, 8),
        cities: normalizeRows(raw.cities, 8),
        referrers: normalizeRows(raw.referrers, 8),
        devices: normalizeRows(raw.devices, 5),
        oses: normalizeRows(raw.oses, 6),
        browsers: normalizeRows(raw.browsers, 6),
        languages: normalizeRows(raw.languages, 6),
        events: gameEvents,
        plataforma: normalizeProp(raw.propPlataforma),
        tema: normalizeProp(raw.propTema),
      },
    });
  } catch (err) {
    console.error("[admin/umami-summary]", err?.message || err);
    return res.status(502).json({ error: "Umami no disponible", detail: err?.message });
  }
}

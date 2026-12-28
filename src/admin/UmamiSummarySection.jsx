// src/admin/UmamiSummarySection.jsx
// Resumen en vivo de Umami self-hosted integrado dentro de la pestaña
// «Analítica» del Taller: visitantes en directo, tiempo medio jugando,
// rebote, países, ciudades, orígenes, dispositivos, OS/navegador y eventos.

import { useEffect, useState } from "react";
import { supabase } from "../supabaseClient";

const COUNTRY_NAMES = {
  ES: "España",
  MX: "México",
  AR: "Argentina",
  CO: "Colombia",
  CL: "Chile",
  US: "EE. UU.",
  GB: "Reino Unido",
  FR: "Francia",
  DE: "Alemania",
  IT: "Italia",
  PT: "Portugal",
  PE: "Perú",
  UY: "Uruguay",
  EC: "Ecuador",
  VE: "Venezuela",
  NL: "Países Bajos",
  BE: "Bélgica",
  CH: "Suiza",
  AD: "Andorra",
};

const EVENT_LABELS = {
  daily_win: "Victoria diaria",
  daily_lose: "Derrota diaria",
  repesca_start: "Repesca iniciada",
  repesca_win: "Repesca ganada",
  share: "Compartir resultado",
  garage_open: "Abrir Garaje",
  garage_from_endscreen: "Garaje desde final",
  repesca_from_endscreen: "Repesca desde final",
  ranking_open: "Abrir Ranking",
  champions_view: "Ver Campeones",
  legends_view: "Ver Leyendas",
  profile_view: "Ver Perfil",
  login_prompt_shown: "Modal login abierto",
  login_success: "Login completado",
  app_promo_shown: "Banner App visto",
  app_promo_click: "Clic a Play Store",
  push_subscribed: "Suscrito a Push",
};

const DEVICE_LABELS = {
  mobile: "Móvil",
  desktop: "Escritorio",
  laptop: "Portátil",
  tablet: "Tablet",
};

function formatDuration(sec) {
  if (!sec || sec <= 0) return "0 s";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s} s`;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

function deltaBadge(curr, prev) {
  if (!prev || prev <= 0) return null;
  const diff = ((curr - prev) / prev) * 100;
  if (!Number.isFinite(diff) || Math.abs(diff) < 0.5) return null;
  const up = diff > 0;
  return (
    <span
      className={`ml-1.5 font-mono text-[10px] font-semibold ${
        up ? "text-emerald-400" : "text-red-400"
      }`}
    >
      {up ? "+" : ""}
      {diff.toFixed(0)}%
    </span>
  );
}

function BarCard({ title, rows, mapLabel, emptyText = "Sin datos todavía" }) {
  const max = rows.reduce((m, r) => Math.max(m, r.count), 0) || 1;
  const total = rows.reduce((s, r) => s + r.count, 0) || 1;

  return (
    <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
      <h4 className="mb-3 text-[11px] font-semibold uppercase tracking-widest text-muted">
        {title}
      </h4>
      {rows.length === 0 ? (
        <p className="text-xs text-muted">{emptyText}</p>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const label = mapLabel ? mapLabel(r.label) : r.label || "Directo";
            const widthPct = Math.max(4, Math.round((r.count / max) * 100));
            const sharePct = Math.round((r.count / total) * 100);
            return (
              <div key={r.label} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-white/90" title={label}>
                    {label}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">
                    <strong className="text-white">{r.count}</strong> ({sharePct}%)
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-accent/80 transition-all"
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function UmamiSummarySection({ range }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      try {
        const token = session?.access_token;
        if (!token) throw new Error("Sin sesión");
        const res = await fetch(`/api/admin/umami-summary?range=${range}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!cancelled) setData(json);
      } catch (err) {
        if (!cancelled) setError(err?.message || "No se pudo cargar Umami");
      } finally {
        if (!cancelled) setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [range]);

  if (data && data.configured === false) return null;

  return (
    <section className="space-y-4 rounded-2xl border border-border bg-bg-primary/50 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.22em] text-accent">
              Umami propio · Sin adblockers · Sin límites
            </p>
            <h3 className="font-display text-lg tracking-wider text-white">
              Tráfico, tiempo de juego y procedencia
            </h3>
          </div>
          {data && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
              {data.activeVisitors} en vivo ahora
            </span>
          )}
        </div>
        <a
          href={data?.dashboardUrl || "https://stats.cochedeldia.com"}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg border border-border bg-bg-secondary px-3 py-1.5 text-xs font-medium text-white/90 transition hover:border-accent/60 hover:text-accent"
        >
          Abrir panel Umami ↗
        </a>
      </div>

      {error && (
        <p className="text-xs text-red-300">Error consultando Umami: {error}</p>
      )}

      {loading && !data && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl bg-white/[0.03]" />
          ))}
        </div>
      )}

      {data?.summary && (
        <>
          {/* 5 KPIs principales */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-muted">Visitantes</p>
              <p className="mt-1 font-mono text-2xl font-bold text-white">
                {data.summary.visitors}
                {deltaBadge(data.summary.visitors, data.summary.prevVisitors)}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-muted">Sesiones</p>
              <p className="mt-1 font-mono text-2xl font-bold text-white">
                {data.summary.visits}
                {deltaBadge(data.summary.visits, data.summary.prevVisits)}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-muted">Tiempo medio</p>
              <p className="mt-1 font-mono text-2xl font-bold text-accent">
                {formatDuration(data.summary.avgVisitSec)}
                {deltaBadge(data.summary.avgVisitSec, data.summary.prevAvgVisitSec)}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-muted">Rebote</p>
              <p className="mt-1 font-mono text-2xl font-bold text-white">
                {data.summary.bounceRate}%
              </p>
            </div>
            <div className="col-span-2 rounded-xl border border-border bg-bg-secondary/40 p-3.5 sm:col-span-1">
              <p className="text-[10px] uppercase tracking-wider text-muted">Págs / sesión</p>
              <p className="mt-1 font-mono text-2xl font-bold text-white">
                {data.summary.pagesPerVisit}
              </p>
            </div>
          </div>

          {/* Desgloses */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            <BarCard
              title="Países"
              rows={data.breakdowns.countries}
              mapLabel={(code) => COUNTRY_NAMES[code] ? `${COUNTRY_NAMES[code]} (${code})` : code}
            />
            <BarCard
              title="Ciudades"
              rows={data.breakdowns.cities}
            />
            <BarCard
              title="De dónde llegan (Referrers)"
              rows={data.breakdowns.referrers}
              mapLabel={(r) => r || "Directo / App"}
              emptyText="Tráfico directo o sin referrer"
            />
            <BarCard
              title="Dispositivos"
              rows={data.breakdowns.devices}
              mapLabel={(d) => DEVICE_LABELS[d] || d}
            />
            <BarCard
              title="Sistemas y Navegadores"
              rows={[
                ...data.breakdowns.oses.slice(0, 4).map((r) => ({ label: `OS · ${r.label}`, count: r.count })),
                ...data.breakdowns.browsers.slice(0, 4).map((r) => ({ label: `Nav · ${r.label}`, count: r.count })),
              ]}
            />
            <BarCard
              title="Eventos del juego"
              rows={data.breakdowns.events}
              mapLabel={(ev) => EVENT_LABELS[ev] || ev}
              emptyText="Aún sin eventos en este rango"
            />
          </div>
        </>
      )}
    </section>
  );
}

// src/admin/ServerMonitorPanel.jsx
// Pestaña «Servidor» del Taller: monitorización en vivo de la máquina
// Oracle Always Free (CPU, RAM, disco, caché Nginx, servicios systemd,
// Redis local, Supabase, Control Flotas, preload diario y certificados SSL).

import { useCallback, useEffect, useState } from "react";
import { supabase } from "../supabaseClient";

function formatUptime(sec) {
  if (sec == null) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function barColor(pct) {
  if (pct >= 85) return "bg-red-500";
  if (pct >= 65) return "bg-amber-400";
  return "bg-emerald-500";
}

function StatusBadge({ ok, labelOk = "OK", labelFail = "Fallo" }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
        ok
          ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
          : "bg-red-500/15 text-red-300 border border-red-500/30"
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-400" : "bg-red-400"}`} />
      {ok ? labelOk : labelFail}
    </span>
  );
}

export default function ServerMonitorPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const load = useCallback(async () => {
    try {
      setError(null);
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error("Sin sesión de administrador");
      const res = await fetch("/api/admin/server-monitor", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      const json = await res.json();
      setData(json);
    } catch (err) {
      setError(err?.message || "Error al consultar el servidor");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, [autoRefresh, load]);

  return (
    <div className="space-y-5">
      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-bg-secondary/40 p-4">
        <div>
          <p className="text-[10px] uppercase tracking-[0.22em] text-accent">
            Oracle Always Free · Madrid (eu-madrid-3)
          </p>
          <h2 className="mt-0.5 font-display text-xl tracking-wider text-white">
            Monitor del servidor
          </h2>
          {data?.timestamp && (
            <p className="mt-0.5 font-mono text-[11px] text-muted">
              Última lectura:{" "}
              {new Date(data.timestamp).toLocaleTimeString("es-ES", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
              {data?.host?.uptimeSec != null && ` · Uptime: ${formatUptime(data.host.uptimeSec)}`}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              autoRefresh
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-border bg-bg-secondary text-muted hover:text-white"
            }`}
          >
            {autoRefresh ? "Auto 15s: ON" : "Auto 15s: OFF"}
          </button>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              load();
            }}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-bg-primary transition hover:opacity-90"
          >
            {loading ? "Leyendo…" : "Actualizar"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-200">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Recursos: CPU, RAM, Disco */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {/* CPU */}
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-muted">
                  CPU ({data.cpu.cores} OCPUs · {data.host.arch})
                </span>
                <span className="font-mono text-sm font-bold text-white">{data.cpu.pct}%</span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full transition-all ${barColor(data.cpu.pct)}`}
                  style={{ width: `${Math.max(2, data.cpu.pct)}%` }}
                />
              </div>
              <p className="mt-2 font-mono text-[11px] text-muted">
                Carga: {data.cpu.load1} / {data.cpu.load5} / {data.cpu.load15}
              </p>
            </div>

            {/* RAM */}
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-muted">Memoria RAM</span>
                <span className="font-mono text-sm font-bold text-white">{data.memory.pct}%</span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full transition-all ${barColor(data.memory.pct)}`}
                  style={{ width: `${Math.max(2, data.memory.pct)}%` }}
                />
              </div>
              <p className="mt-2 font-mono text-[11px] text-muted">
                {data.memory.usedGb} / {data.memory.totalGb} GB (Node: {data.host.nodeRssMb} MB)
              </p>
            </div>

            {/* Disco */}
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-muted">Disco raíz</span>
                <span className="font-mono text-sm font-bold text-white">
                  {data.disk?.root ? `${data.disk.root.pct}%` : "—"}
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full transition-all ${barColor(data.disk?.root?.pct ?? 0)}`}
                  style={{ width: `${Math.max(2, data.disk?.root?.pct ?? 0)}%` }}
                />
              </div>
              <p className="mt-2 font-mono text-[11px] text-muted">
                {data.disk?.root
                  ? `${data.disk.root.usedGb} / ${data.disk.root.totalGb} GB`
                  : "No disponible"}
                {data.disk?.nginxCacheMb != null && ` · Caché img: ${data.disk.nginxCacheMb} MB`}
              </p>
            </div>
          </div>

          {/* Servicios systemd */}
          <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted">
              Servicios del servidor
            </h3>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {(data.services || []).map((svc) => (
                <div
                  key={svc.name}
                  className="flex items-center justify-between rounded-lg border border-border/70 bg-bg-primary/40 px-3 py-2.5"
                >
                  <span className="truncate font-mono text-xs text-white">{svc.name}</span>
                  <StatusBadge ok={svc.active} labelOk="Activo" labelFail={svc.state} />
                </div>
              ))}
            </div>
          </div>

          {/* Dependencias y comprobaciones en vivo */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted">
                Comprobaciones en vivo
              </h3>
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between border-b border-border/50 pb-2">
                  <div>
                    <p className="font-medium text-white">Supabase (Base de datos)</p>
                    <p className="font-mono text-[11px] text-muted">
                      Latencia: {data.checks?.supabase?.ms ?? "—"} ms
                    </p>
                  </div>
                  <StatusBadge ok={Boolean(data.checks?.supabase?.ok)} labelOk="Online" />
                </div>

                <div className="flex items-center justify-between border-b border-border/50 pb-2">
                  <div>
                    <p className="font-medium text-white">Redis local (Rate limit + JWKS)</p>
                    <p className="font-mono text-[11px] text-muted">
                      {data.checks?.redis?.ok
                        ? `${data.checks.redis.ms} ms · ${data.checks.redis.keys ?? 0} claves · ${data.checks.redis.memory || "—"}`
                        : "Sin respuesta"}
                    </p>
                  </div>
                  <StatusBadge ok={Boolean(data.checks?.redis?.ok)} labelOk="PONG" />
                </div>

                <div className="flex items-center justify-between border-b border-border/50 pb-2">
                  <div>
                    <p className="font-medium text-white">Control Flotas (PWA)</p>
                    <p className="font-mono text-[11px] text-muted">
                      HTTP {data.checks?.controlFlotas?.status ?? "—"} · {data.checks?.controlFlotas?.ms ?? "—"} ms
                    </p>
                  </div>
                  <StatusBadge ok={Boolean(data.checks?.controlFlotas?.ok)} labelOk="200 OK" />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium text-white">Preload diario local</p>
                    <p className="font-mono text-[11px] text-muted">
                      {data.checks?.dailyPreload
                        ? `Fecha: ${data.checks.dailyPreload.date}`
                        : "Sin fichero preload"}
                    </p>
                  </div>
                  <StatusBadge
                    ok={Boolean(data.checks?.dailyPreload?.isToday)}
                    labelOk="Al día"
                    labelFail="Desactualizado"
                  />
                </div>
              </div>
            </div>

            {/* Certificados SSL + info Node */}
            <div className="rounded-xl border border-border bg-bg-secondary/40 p-4">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted">
                Certificados SSL (Let&apos;s Encrypt) y runtime
              </h3>
              <div className="space-y-2.5 text-xs">
                {(data.ssl || []).map((cert) => (
                  <div
                    key={cert.hostname}
                    className="flex items-center justify-between border-b border-border/50 pb-2"
                  >
                    <div>
                      <p className="font-mono font-medium text-white">{cert.hostname}</p>
                      <p className="font-mono text-[11px] text-muted">
                        Caduca: {cert.validTo || "—"}
                      </p>
                    </div>
                    <StatusBadge
                      ok={Boolean(cert.ok)}
                      labelOk={cert.daysLeft != null ? `${cert.daysLeft} días` : "OK"}
                      labelFail={cert.daysLeft != null ? `${cert.daysLeft} días` : "Error"}
                    />
                  </div>
                ))}

                <div className="flex items-center justify-between pt-1">
                  <div>
                    <p className="font-medium text-white">Proceso Node.js ({data.host.nodeVersion})</p>
                    <p className="font-mono text-[11px] text-muted">
                      Host: {data.host.hostname} · Activo {formatUptime(data.host.processUptimeSec)}
                    </p>
                  </div>
                  <StatusBadge ok labelOk="Online" />
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

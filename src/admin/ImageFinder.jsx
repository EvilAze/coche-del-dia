// src/admin/ImageFinder.jsx
// Buscador visual de fotos >= 2K verificadas por IA (0 personas, 0 otros coches)
// para EditCarPanel y AddCarPanel.
//
// Flujo:
//   1. POST /api/admin/search-images { action: "search", marca, modelo, anio, query_extra }
//      Busca en toda la web, filtra >= 2000 px horizontales y pasa las top 8 por
//      Claude Vision con tolerancia cero.
//   2. El admin elige una aprobada -> POST /api/admin/search-images { action: "import", ... }
//      El servidor descarga los bytes reales (sin CORS), verifica con sharp que
//      mide >= 2000 px y la sube a Supabase Storage (`cars_images`).
//   3. Llama a onImageImported({ publicUrl, width, height, domain }) para que el
//      formulario actualice la vista previa y el FocusPicker al instante.

import { useEffect, useState } from "react";
import { supabase } from "../supabaseClient";

function MotivosDescarte({ ev }) {
  const flags = [];
  if (!ev.es_coche_exacto) flags.push("Otro modelo/gen");
  if (!ev.sin_personas) flags.push("Personas");
  if (!ev.sin_otros_coches) flags.push("Otros coches");
  if (!ev.exterior_limpio) flags.push("Encuadre/obstáculo");
  if (flags.length === 0 && ev.nota < 6) flags.push(`Nota ${ev.nota}/10`);
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <span
          key={f}
          className="rounded border border-red-400/40 bg-red-400/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-red-300"
        >
          {f}
        </span>
      ))}
    </div>
  );
}

function CandidateCard({
  item,
  rejected = false,
  importing,
  disabled,
  onImport,
}) {
  const [imgSrc, setImgSrc] = useState(item.thumbnailUrl || item.imageUrl);
  const ev = item.evaluacion || {};

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border ${
        rejected
          ? "border-border/70 bg-black/25 opacity-80"
          : "border-border bg-black/40"
      }`}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-black">
        <img
          src={imgSrc}
          alt={item.title || "Candidata"}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => {
            if (imgSrc !== item.imageUrl) setImgSrc(item.imageUrl);
          }}
          className="h-full w-full object-cover"
        />
        <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
          {item.width}×{item.height}
        </span>
        {item.evaluacion && (
          <span
            className={`absolute right-2 top-2 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
              rejected
                ? "bg-red-950/85 text-red-200"
                : "bg-emerald-950/85 text-emerald-200"
            }`}
          >
            {ev.nota ?? "?"}/10
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
            <span className="truncate font-mono">{item.domain || "web"}</span>
            {item.sourcePage && (
              <a
                href={item.sourcePage}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 text-accent hover:underline"
              >
                ver origen ↗
              </a>
            )}
          </div>

          {rejected && <MotivosDescarte ev={ev} />}

          {ev.matricula_chivata && (
            <span className="self-start rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              ⚠ Matrícula chivata
            </span>
          )}

          {ev.motivo && (
            <p className="text-[11px] leading-snug text-white/80">
              {ev.motivo}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => onImport(item)}
          disabled={disabled || importing}
          className={`mt-1 w-full rounded-lg px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] transition disabled:cursor-not-allowed disabled:opacity-40 ${
            rejected
              ? "border border-border bg-black/40 text-muted hover:border-white/30 hover:text-white"
              : "bg-accent text-bg-primary hover:bg-accent-dark"
          }`}
        >
          {importing
            ? "Descargando y subiendo 2K..."
            : rejected
              ? "Usar igualmente"
              : "Usar esta foto"}
        </button>
      </div>
    </div>
  );
}

const RES_OPTIONS = [
  { id: "3k", label: "3K+", minPx: 3000 },
  { id: "4k", label: "4K+", minPx: 3840 },
  { id: "2k", label: "2K+", minPx: 2000 },
];

export default function ImageFinder({
  marca = "",
  modelo = "",
  anio = "",
  disabled = false,
  onImageImported,
}) {
  const [minRes, setMinRes] = useState("3k");
  const [queryExtra, setQueryExtra] = useState("");
  const [searching, setSearching] = useState(false);
  const [importingUrl, setImportingUrl] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [importOk, setImportOk] = useState(null);
  const [showRejected, setShowRejected] = useState(false);

  // Limpiar resultados al cambiar de coche en el editor.
  useEffect(() => {
    setResult(null);
    setError(null);
    setImportOk(null);
    setShowRejected(false);
    setQueryExtra("");
  }, [marca, modelo, anio]);

  const canSearch =
    !disabled && !searching && !importingUrl && marca.trim() && modelo.trim();

  async function handleSearch() {
    if (!canSearch) return;
    setSearching(true);
    setError(null);
    setImportOk(null);
    setShowRejected(false);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Sin sesión");

      const res = await fetch("/api/admin/search-images", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          action: "search",
          marca: marca.trim(),
          modelo: modelo.trim(),
          anio: anio ? String(anio).trim() : "",
          query_extra: queryExtra.trim(),
          min_res: minRes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setResult(data);
    } catch (err) {
      console.error("[ImageFinder] search:", err);
      setError(err?.message || "No se pudieron buscar fotos.");
    } finally {
      setSearching(false);
    }
  }

  async function handleImport(item) {
    if (importingUrl || disabled) return;
    setImportingUrl(item.imageUrl);
    setError(null);
    setImportOk(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Sin sesión");

      const res = await fetch("/api/admin/search-images", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          action: "import",
          image_url: item.imageUrl,
          marca: marca.trim(),
          modelo: modelo.trim(),
          anio: anio ? String(anio).trim() : "",
          min_res: minRes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }

      setImportOk(
        `Importada (${data.width}×${data.height} px · ${(data.bytes / 1024 / 1024).toFixed(2)} MB). Revisa el foco y pulsa Guardar.`
      );
      if (typeof onImageImported === "function") {
        onImageImported({
          publicUrl: data.publicUrl,
          width: data.width,
          height: data.height,
          domain: item.domain,
        });
      }
    } catch (err) {
      console.error("[ImageFinder] import:", err);
      setError(err?.message || "No se pudo importar la imagen.");
    } finally {
      setImportingUrl(null);
    }
  }

  const aprobadas = result?.aprobadas ?? [];
  const descartadas = result?.descartadas ?? [];
  const activeRes = RES_OPTIONS.find((o) => o.id === minRes) || RES_OPTIONS[0];

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-black/25 p-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={handleSearch}
          disabled={!canSearch}
          className="shrink-0 rounded-lg border border-accent/50 bg-accent/10 px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-accent transition hover:border-accent hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {searching
            ? `Buscando y verificando ${activeRes.label}...`
            : `Buscar fotos ${activeRes.label} con IA`}
        </button>
        <div
          className="inline-flex shrink-0 overflow-hidden rounded-lg border border-border bg-bg-primary/60"
          role="group"
          aria-label="Resolución mínima"
        >
          {RES_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setMinRes(opt.id)}
              disabled={disabled || searching || Boolean(importingUrl)}
              title={`Mínimo ${opt.minPx} px de ancho`}
              className={`px-2.5 py-2 font-mono text-[11px] font-semibold transition disabled:opacity-50 ${
                minRes === opt.id
                  ? "bg-accent text-bg-primary"
                  : "text-muted hover:text-white"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={queryExtra}
          onChange={(e) => setQueryExtra(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleSearch();
            }
          }}
          placeholder="Refinar (opcional: W124, Stradale...)"
          maxLength={80}
          disabled={disabled || searching || Boolean(importingUrl)}
          className="w-full rounded-lg border border-border bg-bg-primary/60 px-3 py-2 text-xs text-white placeholder:text-muted/70 focus:border-accent focus:outline-none disabled:opacity-50"
        />
      </div>

      <p className="text-[11px] leading-relaxed text-muted">
        Busca en toda la web originales{" "}
        <strong className="text-white">≥ {activeRes.minPx} px</strong> y pasa las
        candidatas por visión IA con tolerancia cero:{" "}
        <strong className="text-white">0 personas</strong>,{" "}
        <strong className="text-white">0 otros coches</strong> y exterior completo.
      </p>

      {error && (
        <div className="rounded-lg border border-red-400/40 bg-red-400/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {importOk && (
        <div className="rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-300">
          {importOk}
        </div>
      )}

      {result && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
            <span>
              {result.vision_fallback ? (
                <strong className="text-amber-300">
                  {aprobadas.length} candidatas {activeRes.label} (sin filtro visual IA)
                </strong>
              ) : (
                <>
                  <strong className="text-emerald-300">
                    {aprobadas.length} aprobadas
                  </strong>
                  {" · "}
                  {descartadas.length} descartadas
                </>
              )}
              <span className="ml-1 opacity-75">
                (de {result.total_bruto} en web, {result.total_2k} en {activeRes.label})
              </span>
            </span>
            {descartadas.length > 0 && (
              <button
                type="button"
                onClick={() => setShowRejected((v) => !v)}
                className="text-accent hover:underline"
              >
                {showRejected
                  ? "Ocultar descartadas"
                  : `Ver descartadas (${descartadas.length})`}
              </button>
            )}
          </div>

          {aprobadas.length === 0 ? (
            <p className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-xs text-amber-200">
              Ninguna candidata pasó el filtro estricto ({activeRes.label}, 0 personas, 0 otros coches).
              Prueba a bajar a 2K+, añadir un código de chasis en «Refinar» o revisar las descartadas.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {aprobadas.map((item) => (
                <CandidateCard
                  key={item.imageUrl}
                  item={item}
                  importing={importingUrl === item.imageUrl}
                  disabled={disabled || Boolean(importingUrl)}
                  onImport={handleImport}
                />
              ))}
            </div>
          )}

          {showRejected && descartadas.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
              <p className="text-[10px] uppercase tracking-[0.2em] text-muted">
                Descartadas por el juez visual
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {descartadas.map((item) => (
                  <CandidateCard
                    key={item.imageUrl}
                    item={item}
                    rejected
                    importing={importingUrl === item.imageUrl}
                    disabled={disabled || Boolean(importingUrl)}
                    onImport={handleImport}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// api/admin/schedule.js
// Vista admin del calendario de coches del día: hoy + 13 días siguientes (2
// semanas, para curar una temporada temática entera), con capacidad de swap.
//
// Métodos:
//   GET  /api/admin/schedule
//     Para i=0..13, llama a pick_daily_car(fecha_i). Como la RPC es
//     idempotente (devuelve la fila existente en daily_cars si la hay),
//     esto NO altera asignaciones ya fijadas — solo materializa las que
//     aún no existían. Luego JOIN con `cars` y devuelve datos completos.
//     Además devuelve `usedCarIds`: IDs de coches que YA salieron (incluido
//     el de hoy). El SwapCarModal lo usa para deshabilitar esas opciones
//     en la lista de selección — la regla de no reutilización ya la valida
//     el POST con 409, pero deshabilitar en UI ahorra clicks ciegos.
//     Resultado: { today, days, usedCarIds }.
//
//   POST /api/admin/schedule
//     Body JSON: { date: "YYYY-MM-DD", car_id: uuid }.
//     Asigna `car_id` al día `date` (futuro estricto, dentro de la ventana
//     de 14 días — a HOY se llega solo por /api/admin/emergency-swap). Si ese
//     coche estaba en otra fecha futura, libera la vieja. Si ya salió en el
//     pasado o es el coche de hoy, rechaza con 409 — no permitimos reusar un
//     coche ya jugado.
//
//     Body JSON: { randomize: true }
//     Vuelve a sortear los 6 días siguientes (hoy+1..hoy+6): libera esas
//     fechas y deja que pick_daily_car las reasigne. Mismo camino que el
//     DELETE de aquí abajo, así que respeta la temática de la temporada
//     que contiene CADA fecha del lote.
//
//   DELETE /api/admin/schedule
//     Body JSON: { date: "YYYY-MM-DD" }  → libera ese día
//                { all: true }           → libera TODOS los días futuros
//                                          de la ventana
//     "Liberar" = borrar la fila de daily_cars para que pick_daily_car
//     vuelva a elegir. Es la pieza que faltaba para las Temporadas
//     Temáticas: como el GET de aquí materializa los 14 días llamando a
//     pick_daily_car, abrir esta pestaña deja el calendario FIJADO. Si
//     luego creas una temporada con filtro, esos días ya asignados no la
//     respetan (el primer escalón del sorteo es "día ya fijado manda"), y
//     hasta ahora la única salida era un DELETE a mano en Supabase.
//
// Seguridad: requireAdmin (whitelist por email). Toda la mutación
// pasa por service_role; daily_cars está revocado para anon/authenticated
// por el hardening de RLS.

import { randomInt } from "node:crypto";
import { getSupabaseAdmin, getMissingAdminEnvs } from "../../api/_lib/supabase.js";
import { requireAdmin } from "../../api/_lib/auth.js";
import { parseBody, methodGuard } from "../../api/_lib/http.js";
import { todayInMadrid } from "../../api/_lib/date.js";
import { carMatchesTheme } from "../../api/_lib/season-theme.js";
import {
  validateFreeDate,
  validateSwapDate,
  draftsAllowedFor,
  MIN_DRAFT_OFFSET_DAYS,
} from "../../api/_lib/schedule-free.js";

const DAYS_WINDOW = 14; // 2 semanas: cubre la curación de una temporada entera
// Cuántos días re-sortea el botón «Aleatorizar». Es la mitad de la ventana a
// propósito: «aleatorizar» re-tira la semana que viene y deja la siguiente como
// está; para vaciar las dos semanas ya está «Liberar días futuros».
const RANDOMIZE_DAYS = 6;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Suma `n` días a una fecha YYYY-MM-DD interpretada como naive (sin TZ).
// El cliente no le importa la TZ exacta — todo el sistema usa la fecha
// "calendario Madrid" como identificador. Usar Date + setUTCDate evita
// que un horario de verano nos coma un día.
function addDays(yyyyMmDd, n) {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

// Las fechas que toca el lote de «aleatorizar», ya pasadas por el guard de
// liberación. Empieza en MAÑANA, nunca en hoy.
//
// Va aquí, exportada y sin I/O, para poder probar justo eso: aleatorizar es
// liberar + volver a sortear, así que le aplican los dos daños irreversibles
// que documenta api/_lib/schedule-free.js — hoy ya se está jugando y el pasado
// es el histórico del que cuelgan El Archivo, los logros y las estadísticas.
// El `i = 1` de abajo lo garantiza, pero el guard es quien lo sostiene si algún
// día alguien toca el bucle.
export function randomizeBatchDates({ today, maxDate, days = RANDOMIZE_DAYS }) {
  const dates = [];
  for (let i = 1; i <= days; i++) {
    const check = validateFreeDate({ date: addDays(today, i), today, maxDate });
    // Un día fuera de la ventana visible se descarta sin tumbar el lote: los
    // demás sí se pueden re-sortear.
    if (check.ok) dates.push(check.date);
  }
  return dates;
}

/**
 * Elige un lote verdaderamente aleatorio (CSPRNG) de coches sin estrenar para
 * `dates`, garantizando:
 *   1. Jamás devuelve un coche en `usedCarIds` (pasado + hoy) ni en
 *      `otherFutureCarIds` (otros días futuros ya fijados en daily_cars).
 *   2. Jamás repite un coche dentro del mismo lote.
 *   3. Respeta el `theme_filter` de la temporada que cubra cada fecha (y cae al
 *      catálogo general sin estrenar si el tema se queda sin candidatos).
 *   4. Evita re-elegir los coches que el admin ACABA de descartar
 *      (`previousBatchIds`) siempre que existan otros candidatos libres, y
 *      evita repetir la misma marca en dos días consecutivos cuando hay
 *      alternativa. Así cada clic en «Aleatorizar» trae una semana realmente
 *      nueva en vez de reciclar los mismos coches.
 *   5. Permite incluir coches sin foto (`includeDrafts = true`, default) para
 *      que las novedades del catálogo sin imagen entren en el sorteo y el admin
 *      les suba la foto antes de su día (el panel avisa con «Falta la foto»).
 */
export function pickRandomBatch({
  dates,
  cars,
  usedCarIds = [],
  otherFutureCarIds = [],
  previousBatchIds = [],
  previousDayMake = null,
  themeByDate = {},
  includeDrafts = true,
  randInt = (max) => randomInt(0, max),
}) {
  const forbidden = new Set([...usedCarIds, ...otherFutureCarIds]);
  const previous = new Set(previousBatchIds);
  let lastMake = previousDayMake ? String(previousDayMake).toLowerCase() : null;

  const assignments = [];

  for (const date of dates) {
    const eligible = cars.filter(
      (c) => (includeDrafts || c.image_ready !== false) && !forbidden.has(c.id)
    );
    if (eligible.length === 0) continue;

    const filter = themeByDate[date] || null;
    const hasTheme = Boolean(
      filter && typeof filter === "object" && !Array.isArray(filter) && Object.keys(filter).length > 0
    );

    let pool = eligible;
    if (hasTheme) {
      const themed = eligible.filter((c) => carMatchesTheme(c, filter));
      if (themed.length > 0) pool = themed;
    }

    // Prioridad 1: coches que NO estaban en la tanda que acabamos de quitar.
    // Solo volvemos a tocarlos si el pool libre ya no da para más.
    const fresh = pool.filter((c) => !previous.has(c.id));
    const base = fresh.length > 0 ? fresh : pool;

    // Prioridad 2: no encadenar dos días seguidos de la misma marca si hay otra.
    const diffMake = lastMake
      ? base.filter((c) => String(c.make || "").toLowerCase() !== lastMake)
      : base;
    const candidates = diffMake.length > 0 ? diffMake : base;

    const chosen = candidates[randInt(candidates.length)];
    forbidden.add(chosen.id);
    lastMake = chosen.make ? String(chosen.make).toLowerCase() : null;
    assignments.push({ date, car_id: chosen.id });
  }

  return assignments;
}

function shapeCar(row) {
  if (!row) return null;
  return {
    id: row.id,
    marca: row.make,
    modelo: row.model,
    anio: row.year,
    pais: row.pais,
    description: row.description ?? null,
    description_en: row.description_en ?? null,
    image_url: row.image_url ?? null,
  };
}

export default async function handler(req, res) {
  if (methodGuard(req, res, ["GET", "POST", "DELETE"])) return;

  try {
    if (!getSupabaseAdmin()) {
      console.error(`[admin/schedule] missing env vars: ${getMissingAdminEnvs().join(", ")}`);
      return res.status(500).json({ error: "Server misconfigured" });
    }

    const { error: authError } = await requireAdmin(req);
    if (authError) {
      return res.status(authError.status).json({ error: authError.message });
    }

    if (req.method === "GET") {
      return handleGet(req, res);
    }
    if (req.method === "DELETE") {
      return handleFree(req, res);
    }
    return handlePost(req, res);
  } catch (err) {
    console.error("[admin/schedule] UNCAUGHT:", err && err.stack ? err.stack : err);
    return res.status(500).json({
      error: "Internal error",
      detail:
        process.env.NODE_ENV === "production"
          ? undefined
          : String(err?.message || err),
    });
  }
}

async function handleGet(req, res) {
  const today = todayInMadrid();
  const dates = Array.from({ length: DAYS_WINDOW }, (_, i) => addDays(today, i));

  // 1) Leemos primero las fechas que YA tienen fila en daily_cars en UNA sola
  //    consulta. Solo llamamos a pick_daily_car para las que faltan, y en SERIE
  //    (nunca Promise.all): en paralelo dos días vacíos pueden leer el mismo
  //    estado de daily_cars y llevarse el mismo coche antes de que el otro
  //    inserte. Además, con los 14 días ya fijados evita 14 RPCs innecesarias.
  const carIdByDate = {};
  const { data: existingRows, error: existingErr } = await getSupabaseAdmin()
    .from("daily_cars")
    .select("date, car_id")
    .in("date", dates);
  if (existingErr) {
    console.error("[admin/schedule] read existing daily_cars:", existingErr);
  } else {
    for (const r of existingRows || []) {
      if (r.date && r.car_id) carIdByDate[r.date] = r.car_id;
    }
  }

  for (const date of dates) {
    if (carIdByDate[date]) continue;
    const { data, error } = await getSupabaseAdmin().rpc("pick_daily_car", {
      p_date: date,
    });
    if (error) {
      console.error(`[admin/schedule] pick_daily_car(${date}):`, error);
      carIdByDate[date] = null;
      continue;
    }
    carIdByDate[date] = data || null;
  }

  const uniqueCarIds = [...new Set(Object.values(carIdByDate).filter(Boolean))];

  let carsById = {};
  if (uniqueCarIds.length > 0) {
    const { data: rows, error: rowsErr } = await getSupabaseAdmin()
      .from("cars")
      .select("id, make, model, year, pais, description, description_en, image_url")
      .in("id", uniqueCarIds);
    if (rowsErr) {
      console.error("[admin/schedule] read cars:", rowsErr);
      return res.status(500).json({ error: "Failed to read cars" });
    }
    carsById = Object.fromEntries((rows || []).map((r) => [r.id, r]));
  }

  const days = dates.map((date) => ({
    date,
    car: shapeCar(carsById[carIdByDate[date]]) || null,
  }));

  // IDs de coches "consumidos": ya jugados en pasado o hoy. Futuros se
  // pueden reasignar libremente (el POST gestiona el swap), así que NO
  // entran. Si falla la lectura no rompemos la respuesta — el frontend
  // simplemente no podrá deshabilitar opciones en el SwapCarModal y el
  // POST devolverá 409 al intentarlo (red-pill UX, pero no se rompe nada).
  let usedCarIds = [];
  const { data: usedRows, error: usedErr } = await getSupabaseAdmin()
    .from("daily_cars")
    .select("car_id")
    .lte("date", today);
  if (usedErr) {
    console.error("[admin/schedule] read used car_ids:", usedErr);
  } else {
    usedCarIds = (usedRows || []).map((r) => r.car_id).filter(Boolean);
  }

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ today, days, usedCarIds });
}

// Vuelve a sortear las fechas dadas llamando a pick_daily_car una por una.
// Devuelve cuántas quedaron asignadas.
//
// Es el único sitio del handler que sortea, y es a propósito: la temática de la
// temporada vive DENTRO de la RPC (busca el `theme_filter` de la temporada que
// contiene esa fecha y filtra con car_matches_theme), así que cualquier camino
// que elija coche sin pasar por aquí se salta el tema en silencio.
//
// SECUENCIAL a propósito, no Promise.all: pick_daily_car inserta su elección en
// daily_cars antes de volver, así que cada asignación cambia el «este coche no
// ha salido nunca» de la siguiente. En paralelo, varios días del lote podrían
// llevarse el mismo coche del tema.
//
// Un fallo puntual no aborta el resto: ese día lo rellenará el GET al repintar
// el calendario, y abortar dejaría media tanda liberada y sin sortear.
async function reassignDates(dates, { today, includeDrafts = false }) {
  let assigned = 0;
  for (const date of dates) {
    // Los borradores son opt-in Y además exigen margen para subir la foto: un
    // coche sin imagen que llega a su día deja la jornada injugable.
    const allowDrafts = includeDrafts === true && draftsAllowedFor({ date, today });
    const { error: rpcErr } = await getSupabaseAdmin().rpc("pick_daily_car", {
      p_date: date,
      p_allow_drafts: allowDrafts,
    });
    if (rpcErr) {
      console.error(`[admin/schedule] reassign(${date}):`, rpcErr);
      continue;
    }
    assigned += 1;
  }
  return assigned;
}

// DELETE — "liberar" días: borra su fila de daily_cars para que pick_daily_car
// vuelva a sortear la próxima vez que se consulte ese día (el GET de este mismo
// handler lo hará al repintar el calendario, ya respetando la temática de la
// temporada activa).
//
// LÍMITE DURO: solo se liberan días ESTRICTAMENTE FUTUROS. No es prudencia
// excesiva, son dos daños distintos e irreversibles:
//
//   · HOY  → la gente ya está jugando. Liberarlo haría que pick_daily_car
//            eligiera otro coche, y las partidas en curso (y las filas ya
//            escritas en user_guesses / daily_stats contra el car_id viejo)
//            quedarían apuntando a un coche que ya no es el del día.
//   · PASADO → daily_cars ES el histórico: de ahí sale qué coche tocó cada día,
//            y con eso El Archivo, los logros y las estadísticas. Borrar una
//            fila pasada no "reordena" nada, destruye el registro.
//
// El guard vive aquí, en el servidor, no en la UI: el botón deshabilitado es
// cortesía, esto es la cerradura.
async function handleFree(req, res) {
  const body = parseBody(req) || {};
  const today = todayInMadrid();
  // Primer día liberable = mañana. Comparar strings YYYY-MM-DD es comparación
  // cronológica correcta (mismo criterio que usa handlePost).
  const firstFreeable = addDays(today, 1);
  const maxDate = addDays(today, DAYS_WINDOW - 1);

  let query = getSupabaseAdmin().from("daily_cars").delete();

  if (body.all === true) {
    // Acotado a la ventana visible: el admin solo puede vaciar lo que ve. Una
    // asignación más allá de hoy+13 no se pinta en el panel, así que borrarla
    // sería un efecto invisible.
    query = query.gte("date", firstFreeable).lte("date", maxDate);
  } else {
    // El guard vive en api/_lib/schedule-free.js, con tests: protege datos
    // irreversibles y no queríamos que su única garantía fuera una lectura
    // atenta de este if/else.
    const check = validateFreeDate({ date: body.date, today, maxDate });
    if (!check.ok) {
      return res.status(check.status).json({ error: check.error });
    }
    query = query.eq("date", check.date);
  }

  // .select() devuelve las filas borradas → sabemos cuántos días se liberaron
  // de verdad, en vez de reportar un éxito genérico.
  const { data, error } = await query.select("date");
  if (error) {
    console.error("[admin/schedule] free:", error);
    return res.status(500).json({ error: "Failed to free dates" });
  }

  const dates = (data || []).map((r) => r.date).filter(Boolean).sort();

  // Modo "voy montando el tema": re-sorteamos AQUÍ mismo permitiendo coches sin
  // foto. Tiene que ser aquí y no en el GET porque el GET llama a la RPC con un
  // solo argumento (p_allow_drafts cae a su default FALSE), que es justo la
  // garantía de que el juego nunca saque un borrador por su cuenta.
  let assigned = 0;
  if (body.include_drafts === true) {
    assigned = await reassignDates(dates, { today, includeDrafts: true });
  }

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    freed: dates.length,
    dates,
    assigned,
    // Para que el panel pueda explicar por qué mañana no recibió un borrador.
    minDraftOffsetDays: MIN_DRAFT_OFFSET_DAYS,
  });
}

// POST { randomize: true } — «vuelve a sortear los próximos 6 días».
//
// UN SOLO CAMINO DE SORTEO: libera las fechas del lote y deja que
// pick_daily_car las vuelva a elegir, exactamente igual que el botón «Liberar
// días futuros».
//
// No es refactor por gusto, es la corrección de un bug silencioso. La versión
// anterior leía `cars` entero, barajaba en JS y hacía upsert directo, sin pasar
// NUNCA por la RPC — y la temática de la temporada vive dentro de la RPC. Con
// una temporada temática activa, pulsar «aleatorizar» la desactivaba para los
// seis días siguientes, y el síntoma («hoy salió un coche que no pinta nada»)
// aparecía días después y lejos de la causa.
//
// Y no valía con filtrar los candidatos por el tema aquí, antes de barajar: el
// predicado es car_matches_theme() en SQL, y una segunda copia en JS es una
// copia que diverge. season_pool_stats() existe justo para no tener dos: el
// preview de pool del panel cuenta con el MISMO predicado del que tira el
// sorteo, y si mintiera se programarían temporadas imposibles.
//
// Lo que NO cambia: sigue tocando solo hoy+1..hoy+6 (nunca hoy ni el pasado),
// sigue reemplazando lo que hubiera programado ahí, y sigue sin poder sacar
// borradores — `cars.image_ready` es NOT NULL DEFAULT TRUE, así que el viejo
// `image_ready !== false` y el `image_ready = true` de la RPC son exactamente
// el mismo conjunto. Los coches sin foto solo entran por la casilla del DELETE.
//
// De paso se cierra un duplicado latente: el barajado descartaba los coches
// usados hasta HOY, pero no los ya programados en hoy+7..hoy+13, así que podía
// colocar el mismo coche dos veces en el calendario — y un coche en dos fechas
// revienta el `.eq("car_id", …).maybeSingle()` del swap. pick_daily_car excluye
// cualquier coche con fila en daily_cars, sea de la fecha que sea.
async function handleRandomize(req, res) {
  const today = todayInMadrid();
  const maxDate = addDays(today, DAYS_WINDOW - 1);
  const dates = randomizeBatchDates({ today, maxDate });

  if (dates.length === 0) {
    // Inalcanzable mientras RANDOMIZE_DAYS < DAYS_WINDOW. Está por si alguien
    // toca esas constantes: mejor un 400 explícito que un `.in("date", [])`.
    return res.status(400).json({ error: "No hay días futuros que aleatorizar." });
  }

  const batchSet = new Set(dates);
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];

  // 1) Leemos el estado actual en paralelo: qué coches ya salieron (<= hoy),
  //    cuáles ocupan hoy+7..hoy+13, cuáles estaban en la tanda que vamos a
  //    reemplazar (para no volver a sacarlos), el catálogo completo —incluidos
  //    los borradores sin foto, para que las altas nuevas puedan salir en el
  //    sorteo y el admin les suba imagen desde el panel— y las temporadas que
  //    solapan con la tanda.
  const [dailyRes, carsRes, seasonsRes] = await Promise.all([
    getSupabaseAdmin().from("daily_cars").select("date, car_id"),
    getSupabaseAdmin()
      .from("cars")
      .select("id, make, pais, year, tags, image_ready"),
    getSupabaseAdmin()
      .from("seasons")
      .select("starts_at, ends_at, theme_filter")
      .lte("starts_at", lastDate)
      .gte("ends_at", firstDate)
      .order("starts_at", { ascending: false }),
  ]);

  if (dailyRes.error || carsRes.error) {
    console.error("[admin/schedule] randomize read:", dailyRes.error || carsRes.error);
    return res.status(500).json({ error: "Failed to read catalog for randomize" });
  }

  const usedCarIds = [];
  const otherFutureCarIds = [];
  const previousBatchIds = [];
  let todayCarId = null;

  for (const row of dailyRes.data || []) {
    if (!row.car_id) continue;
    if (row.date <= today) {
      usedCarIds.push(row.car_id);
      if (row.date === today) todayCarId = row.car_id;
    } else if (batchSet.has(row.date)) {
      previousBatchIds.push(row.car_id);
    } else {
      otherFutureCarIds.push(row.car_id);
    }
  }

  const cars = carsRes.data || [];
  const todayCar = todayCarId ? cars.find((c) => c.id === todayCarId) : null;

  // Mismo criterio que pick_daily_car: para cada fecha manda la temporada que
  // la contiene ordenada por starts_at desc. Si falla la lectura de seasons,
  // degradamos sin tema (regla 9).
  const themeByDate = {};
  const seasons = seasonsRes.error ? [] : seasonsRes.data || [];
  for (const date of dates) {
    const season = seasons.find((s) => date >= s.starts_at && date <= s.ends_at);
    if (season?.theme_filter) themeByDate[date] = season.theme_filter;
  }

  // 2) Elegimos 6 coches nuevos con CSPRNG (`crypto.randomInt`), garantizando
  //    que nunca salen coches ya jugados, que se evitan los 6 recién rechazados,
  //    que no se encadenan marcas repetidas si hay alternativa y permitiendo
  //    coches sin imagen (`includeDrafts: true`) para irlos cubriendo en el panel.
  const assignments = pickRandomBatch({
    dates,
    cars,
    usedCarIds,
    otherFutureCarIds,
    previousBatchIds,
    previousDayMake: todayCar?.make || null,
    themeByDate,
    includeDrafts: true,
  });

  // 3) Reemplazamos las 6 fechas del lote en daily_cars.
  const { error: delErr } = await getSupabaseAdmin()
    .from("daily_cars")
    .delete()
    .in("date", dates);
  if (delErr) {
    console.error("[admin/schedule] randomize free:", delErr);
    return res.status(500).json({ error: "Failed to free dates" });
  }

  let assigned = 0;
  if (assignments.length > 0) {
    const { error: insErr } = await getSupabaseAdmin()
      .from("daily_cars")
      .insert(assignments);
    if (insErr) {
      console.error("[admin/schedule] randomize insert:", insErr);
      // Red de seguridad: si falló el insert tras borrar, rellenamos vía RPC
      // para no dejar los 6 días vacíos.
      assigned = await reassignDates(dates, { today, includeDrafts: true });
    } else {
      assigned = assignments.length;
    }
  }

  // Si el catálogo entero tuviera menos de 6 coches sin estrenar, completamos
  // las fechas sobrantes con la RPC (paso 4 de emergencia) para no dejar huecos.
  const assignedDates = new Set(assignments.map((a) => a.date));
  const missingDates = dates.filter((d) => !assignedDates.has(d));
  if (missingDates.length > 0 && assigned === assignments.length) {
    assigned += await reassignDates(missingDates, { today, includeDrafts: true });
  }

  if (assigned === 0) {
    return res.status(500).json({ error: "Failed to save randomized schedule" });
  }

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ success: true, count: assigned, dates, assigned });
}

async function handlePost(req, res) {
  const body = parseBody(req);

  if (body.randomize === true) {
    return handleRandomize(req, res);
  }

  const targetDate = typeof body.date === "string" ? body.date.trim() : "";
  const carId = typeof body.car_id === "string" ? body.car_id.trim() : "";

  if (!DATE_RE.test(targetDate)) {
    return res.status(400).json({ error: "Invalid date (expected YYYY-MM-DD)" });
  }
  if (!UUID_RE.test(carId)) {
    return res.status(400).json({ error: "Invalid car_id" });
  }

  // Solo permitimos tocar fechas ESTRICTAMENTE FUTURAS dentro de la ventana
  // visible. Bloquear el pasado es obvio (ya se jugó), y bloquear más allá de
  // hoy+13 evita asignaciones "fantasma" que el admin no recordaría.
  //
  // HOY tampoco: antes este POST lo aceptaba y lo único que lo impedía era un
  // botón deshabilitado en el panel — la cerradura era de cortesía. Cambiar el
  // coche del día con partidas en curso tiene su propia puerta
  // (/api/admin/emergency-swap), que avisa a cuánta gente afecta y guarda el
  // coche saliente en daily_cars.prev_car_ids. El guard vive en
  // api/_lib/schedule-free.js, con tests, por lo mismo que el de liberar.
  const today = todayInMadrid();
  const maxDate = addDays(today, DAYS_WINDOW - 1);
  const check = validateSwapDate({ date: targetDate, today, maxDate });
  if (!check.ok) {
    return res.status(check.status).json({ error: check.error });
  }

  // ¿El coche existe?
  const { data: car, error: carErr } = await getSupabaseAdmin()
    .from("cars")
    .select("id, make, model, year, pais, description, description_en, image_url")
    .eq("id", carId)
    .maybeSingle();
  if (carErr) {
    console.error("[admin/schedule] read car:", carErr);
    return res.status(500).json({ error: "Failed to read car" });
  }
  if (!car) {
    return res.status(404).json({ error: "Car not found" });
  }

  // ¿El coche está ya programado en otra fecha?
  const { data: existing, error: existingErr } = await getSupabaseAdmin()
    .from("daily_cars")
    .select("date")
    .eq("car_id", carId)
    .maybeSingle();
  if (existingErr) {
    console.error("[admin/schedule] read daily_cars existing:", existingErr);
    return res.status(500).json({ error: "Failed to check existing" });
  }

  if (existing) {
    if (existing.date === targetDate) {
      // Ya estaba en la fecha objetivo. Es un no-op idempotente.
      return res.status(200).json({ date: targetDate, car: shapeCar(car) });
    }
    if (existing.date < today) {
      return res.status(409).json({
        error: `Este coche ya fue coche del día (${existing.date}). No se puede reutilizar.`,
      });
    }
    if (existing.date === today) {
      return res.status(409).json({
        error: "Este coche es el de hoy. No se puede mover.",
      });
    }
    // existing.date > today → futura: liberamos para que el upsert al
    // targetDate no choque con un eventual UNIQUE(car_id).
    const { error: delErr } = await getSupabaseAdmin()
      .from("daily_cars")
      .delete()
      .eq("date", existing.date);
    if (delErr) {
      console.error("[admin/schedule] free old date:", delErr);
      return res.status(500).json({ error: "Failed to free old date" });
    }
  }

  // Sustituye lo que hubiera en targetDate por este coche. onConflict=date
  // porque date es la PK natural de daily_cars (un coche por día).
  const { error: upErr } = await getSupabaseAdmin()
    .from("daily_cars")
    .upsert({ date: targetDate, car_id: carId }, { onConflict: "date" });
  if (upErr) {
    console.error("[admin/schedule] upsert:", upErr);
    return res.status(500).json({ error: "Failed to assign", detail: upErr.message });
  }

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ date: targetDate, car: shapeCar(car) });
}

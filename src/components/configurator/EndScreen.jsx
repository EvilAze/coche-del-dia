// src/components/configurator/EndScreen.jsx
// EL CIERRE DE LA EDICIÓN: una sola columna, en orden de lectura, SIN PESTAÑAS.
//
// Tuvo dos (COMPARTIR / FICHA) y fallaban por dos motivos. El de fondo: el
// contenido no era paralelo. «Compartir» era tu resultado + la acción; «Ficha»
// era la historia del coche + el mundo. Una barra de pestañas promete «dos vistas
// de lo mismo» y aquí escondía la mitad del premio detrás de una elección, justo
// en el pico de dopamina de la partida. El otro: un segmentado es vocabulario de
// app, y este es un periódico — un periódico no te hace elegir entre el titular y
// el artículo, los apila y deja que el pliegue priorice.
//
// El orden ES la jerarquía: revelado → el pie de tu partida (una línea) →
// COMPARTIR → lo que ganaste → la crónica → el parte → el mundo → el reloj. Lo
// que hay por encima del pliegue es tu resultado y la acción; lo de abajo es para
// quien quiera quedarse.
//
// REGLA DE ATENCIÓN: en esta pantalla solo UNA cosa lleva relleno saturado, y es
// COMPARTIR (rojo de rotativa, el color de acción del juego). Todo lo demás es
// tipografía y filete. Antes competían cuatro elementos por delante del botón —
// tres ✅ emoji dibujados por el sistema operativo, el sello, la caja de oro de la
// portada y el marco de doble filete del parte—, así que el CTA era el quinto
// objeto más llamativo de una pantalla que solo tiene un trabajo.
//
// La copia usa el texto de compartir de producción; las piezas críticas
// (compartir nativo/clipboard, CTA de registro para anónimos) se conservan.

import { useEffect, useRef, useState } from "react";
import { menosMovimiento } from "../../lib/movimiento";
import { useCountdown } from "../../hooks/useCountdown";
import { useSelloSentido } from "../../hooks/useSelloSentido";
import { useT, getCarDescription, getLocalizedCountry } from "../../i18n";
import { cifrasVisibles, formatearCifra } from "../../lib/cifras";
import { haptic } from "../../lib/haptics";
import { track } from "../../lib/analytics";
import { flagImagePath } from "../../data/countries";
import { apiUrl } from "../../lib/apiUrl";
import { puntuacionDelDia } from "../../lib/puntos";
import { buildShareText } from "../../lib/shareText";
import { compartirEnApp } from "../../lib/compartir";
import { useToast } from "../Toast";
import { Icon, I, MicroIcon, MICRO } from "./icons";
// `Percentile` se retiró de dailyStats: era una caja con el porcentaje y ahora ese
// dato viaja como el remate del pie de la partida, en una línea.
import { useDailyStats, Distribution } from "./dailyStats";
// Opt-in de recordatorio (web push / notif nativa). Vive aquí, en la pestaña
// COMPARTIR (la de por defecto al ganar), que es el pico de engagement tras la
// partida diaria — su pantalla viva es ESTA.
import NotificationOptIn from "../NotificationOptIn";
import FaldonApp from "../FaldonApp";
import {
  momentoDeFaldon,
  faldonDescartado,
  faldonRegistroDescartado,
} from "../../lib/edicionApp";
import PanelFin from "./PanelFin";
import RankParte from "./RankParte";
// (Aquí se importaba `shareGrid` para pintar la rejilla ✅/❌ EN PANTALLA. Esa
// función existe para el TEXTO que se copia a WhatsApp, donde el emoji es el
// idioma de Wordle y lo dibuja la app destino — por eso `shareText.js` tiene su
// excepción razonada en check-estetica. Usarla también para pintar metía esa
// excepción DENTRO de nuestro lienzo: tres cuadros verdes dibujados por el
// sistema operativo, a su tamaño y con su color, los píxeles más saturados de la
// web, justo al lado del botón al que tenía que irse el ojo.
// En pantalla el resultado lo cuentan los pips de negativo del pie de foto, que
// es vocabulario que la app ya habla; el emoji se queda en el portapapeles. El
// jugador tampoco pierde la rejilla: sus intentos siguen en el historial, igual
// que en Wordle el tablero ES la rejilla.)

function legacyCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
    ta.setAttribute("readonly", "");
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ── LAS PIEZAS DEL PANEL «ASFALTO» ───────────────────────────────────────────
// El panel se compone de tarjetas, en el orden del diseño: la foto con su
// chapa, el coche, lo que hiciste (el marcador si ganas, tu partida si no),
// compartir y el reloj, y debajo lo que se lee si te quedas (la racha, la
// repesca, la clasificación, el mundo y la ficha).

// La cifra que sube de 0 a su valor al abrirse el panel. Con movimiento
// reducido salta directamente: el número es el dato, la subida es adorno.
function useCuenta(objetivo, ms = 700) {
  const [valor, setValor] = useState(() => (menosMovimiento() ? objetivo : 0));
  useEffect(() => {
    if (!objetivo || menosMovimiento()) { setValor(objetivo || 0); return undefined; }
    let raf;
    const inicio = performance.now();
    const paso = (ahora) => {
      const t = Math.min(1, (ahora - inicio) / ms);
      setValor(Math.round(objetivo * (1 - Math.pow(1 - t, 3))));
      if (t < 1) raf = requestAnimationFrame(paso);
    };
    raf = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(raf);
  }, [objetivo, ms]);
  return valor;
}

// La rejilla de la partida: tres cuadros por intento (marca, modelo, año) en
// el color de su veredicto. Es la misma rejilla que viaja en el texto de
// compartir, pero dibujada por nosotros, no con emoji del sistema.
function cuadro(status) {
  return status === "correct" ? "bien" : status === "partial" ? "cerca" : "mal";
}

// LO QUE DICE LA REJILLA, EN PALABRAS. Los cuadros van con aria-hidden (son
// dibujo), así que un lector de pantalla oía «Fiat · Panda · 1986» sin saber qué
// había acertado. Esto es lo que se lee en su lugar: «Intento 1 de 4: Fiat,
// mismo país; Panda, incorrecto; 1986, correcto» (auditoría 7-oct).
export function leerIntento(g, n, total, t) {
  const estado = (s) =>
    s === "correct"
      ? t("cdd.srCorrect")
      : s === "partial"
      ? t("cdd.sameCountry").toLocaleLowerCase()
      : t("cdd.srWrong");
  const partes = [g.marca, g.modelo, g.anio]
    .filter((c) => c?.val != null && c.val !== "")
    .map((c) => `${c.val}, ${estado(c.status)}`);
  return `${t("prensa.pista", { n, max: total })}: ${partes.join("; ")}`;
}
function Cuadro({ status }) {
  const tipo = cuadro(status);
  return (
    <i className={tipo}>
      {tipo === "bien" ? (
        <MicroIcon d={MICRO.check} />
      ) : tipo === "cerca" ? (
        "~"
      ) : (
        <MicroIcon d={MICRO.xMark} />
      )}
    </i>
  );
}

export function Rejilla({ guesses }) {
  return (
    <span className="fin-rejilla" aria-hidden="true">
      {guesses.map((g, i) => (
        <span key={i} className="fila">
          <Cuadro status={g.marca?.status} />
          <Cuadro status={g.modelo?.status} />
          <Cuadro status={g.anio?.status} />
        </span>
      ))}
    </span>
  );
}

// Lo que se puede decir de una partida perdida mirando qué campos llegaron a
// acertarse. Una frase, sin consuelo impostado: qué faltó.
function lecturaDerrota(guesses, car, t) {
  const tuvo = (campo) => guesses.some((g) => g[campo]?.status === "correct");
  const marca = tuvo("marca"), modelo = tuvo("modelo"), anio = tuvo("anio");
  if (!car?.modelo) return null;
  if (marca && anio && !modelo) return t("fin.faltoModelo", { modelo: car.modelo });
  if (marca && modelo && !anio) return t("fin.faltoAnio", { anio: car.anio });
  if (marca && !modelo && !anio) return t("fin.soloMarca");
  if (!marca) return t("fin.nada");
  return null;
}

export default function EndScreen({
  won,
  car,
  guesses,
  max,
  streak,
  shareText,
  user,
  rank,
  repescaAlert = false,
  necesitaNick = false,
  onOpenNickname,
  onClose,
  onOpenLogin,
  onOpenGarage,
  onOpenRanking,
  // true solo cuando el panel se abre SOLO al terminar la partida: entonces el
  // sello, al caer, hace sentir el acierto o la derrota (useSelloSentido).
  sentirSello = false,
  // La puntuación que devolvió el servidor al cerrar la partida (base, bonus de
  // racha, racha actual y mejor racha). Solo existe en la sesión en que se
  // terminó; al reabrir tras recargar se reconstruye (ver `marcador`, abajo).
  score = null,
  // La racha que había ANTES de esta partida. Al perder, `streak` ya vale 0 y
  // sin esto no se podría decir qué racha se acaba de cortar.
  rachaPrevia = 0,
}) {
  const { t, tn, locale } = useT();
  const toast = useToast();
  const countdown = useCountdown();
  const [copied, setCopied] = useState(false);
  // EL PLAN B DE COMPARTIR. Sin share nativo y sin portapapeles (un WebView
  // raro, un iframe, permisos denegados) el botón solo decía «No se pudo» y el
  // resultado se perdía. Ahora el texto aparece en un cuadro, seleccionado,
  // para copiarlo a mano (auditoría 7-oct, P14).
  const [copiaManual, setCopiaManual] = useState(false);
  // Reparto limpio de ofertas para no apilar dos tarjetas seguidas arriba:
  //   · Anónimo en Android web con 3+ días → FaldonApp (cara «Antes de mudarte»)
  //     hace de oferta de cuenta con su mejor argumento (racha + app).
  //   · Resto de anónimos → tarjeta concreta de registro arriba (nombrando
  //     puntos/coche/repesca o racha) + recordatorio diario al pie de la columna
  //     para que puedan volver mañana aunque aún no creen cuenta.
  //   · Con cuenta → firma si falta, luego faldón de Play si toca, si no aviso.
  const [faldonEstado] = useState(() => ({
    enMomento: momentoDeFaldon(),
    playDescartado: faldonDescartado(),
    registroDescartado: faldonRegistroDescartado(),
  }));
  const ofertaAppAnon = !user && faldonEstado.enMomento && !faldonEstado.registroDescartado;
  const ofertaCuenta = !user && !ofertaAppAnon;
  const ofertaFirma = Boolean(won && user && necesitaNick);
  const ofertaAppUsuario =
    Boolean(user) && !ofertaFirma && faldonEstado.enMomento && !faldonEstado.playDescartado;
  const ofertaApp = ofertaAppAnon || ofertaAppUsuario;
  const ofertaAvisoArriba = Boolean(user) && !ofertaFirma && !ofertaAppUsuario;
  const ofertaAvisoAbajo = !user && !ofertaAppAnon;
  const alEstamparSello = useSelloSentido({ won, activo: sentirSello });

  // ── EL VÍDEO DEL COCHE (temporadas presentadas) ───────────────────────────
  // Llega en el `reveal`, o sea solo con la partida cerrada (regla 5: antes de
  // eso el ID de YouTube ES la respuesta). Sin vídeo, esta pantalla es la de
  // siempre y no se ejecuta nada de lo de abajo.
  //
  // FACHADA, NO EMBED DIRECTO. Un iframe de YouTube montado de entrada son ~1 MB
  // y cookies de terceros en el momento más importante de la partida, para todo
  // el mundo, lo vea o no. Así que de entrada se queda la MISMA fotografía que
  // ya había —que además es la portada correcta, y la única que podemos usar:
  // la miniatura de YouTube lleva el ID en la URL— con un sello de reproducir
  // encima. El iframe se monta al tocarlo, y ni un byte antes.
  //
  // `youtube-nocookie.com`: el dominio sin cookies de seguimiento hasta que hay
  // reproducción. No convierte esto en privado —sigue siendo una petición a
  // Google— pero es el mínimo decente cuando el usuario no ha pedido el vídeo.
  const [videoAbierto, setVideoAbierto] = useState(false);
  const videoId = car?.videoId || null;
  // (Aquí vivía `tab`. Ya no hay pestañas: la columna es única y el orden de
  // lectura hace de jerarquía. Ver la cabecera del archivo.)
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  // El armazón del modal —foco, Escape, «atrás», bloqueo del scroll, la ✕ y su
  // franja— vive en PanelFin, compartido con la Repesca.

  const hasReveal = Boolean(car?.marca && car?.modelo && car?.anio);
  const attempts = guesses.length;
  const description = getCarDescription(car)?.trim();
  // Las cifras de la ficha técnica, solo las que existan (lib/cifras.js). Llegan
  // únicamente al ganar, como la descripción: perdiendo esto es [] siempre.
  const cifras = cifrasVisibles(car?.cifras);
  // Datos reales del día (un solo fetch): alimenta el percentil (COMPARTIR) y
  // la distribución de intentos (FICHA).
  const daily = useDailyStats(attempts, won);
  // Percentil: solo se enseña si hay dato y ventaja real (el hook lo deja en 0
  // para quien pierde o cuando aún no hay partidas suficientes).
  const pct = daily.ready && won ? daily.betterThanPct : 0;
  // Texto vivo de compartir: cuando /api/daily-stats responde, se enriquece al
  // vuelo con "(Top X% hoy)" o "(solo lo sacó el X%)" y el enlace /r/DD-MM/COD.
  // Si el panel se montara sin intentos (tests/defensivo), cae al prop.
  const textoCompartir =
    Array.isArray(guesses) && guesses.length > 0
      ? buildShareText(guesses, streak, max, undefined, {
          daily: daily.ready ? daily : null,
          locale,
        })
      : shareText;

  async function copyShare() {
    haptic.impactLight();
    try {
      const finalShareText = textoCompartir;

      // En la app, la hoja nativa: el WebView no trae `navigator.share` y esto
      // caía al portapapeles (ver lib/compartir.js). Fuera de la app devuelve
      // null y sigue el camino web de siempre.
      const enApp = await compartirEnApp(finalShareText);
      if (enApp) {
        if (enApp === "compartido") {
          track("share", { method: "native_app", where: "end_screen", result: won ? "win" : "lose" });
        }
        return;
      }

      if (navigator.share) {
        await navigator.share({ text: finalShareText });
        // Solo resuelve si se completó (cancelar → AbortError al catch): el
        // evento cuenta comparticiones REALES, la métrica de viralidad.
        track("share", { method: "native", where: "end_screen", result: won ? "win" : "lose" });
        return;
      }
      let ok = false;
      let method = "legacy";
      if (navigator.clipboard && window.isSecureContext !== false) {
        await navigator.clipboard.writeText(finalShareText);
        ok = true;
        method = "clipboard";
      } else {
        ok = legacyCopy(finalShareText);
      }
      if (ok) {
        haptic.success();
        setCopied(true);
        clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(false), 1800);
        toast.push(t("result.shareCopied"), { type: "success" });
        track("share", { method, where: "end_screen", result: won ? "win" : "lose" });
      } else {
        // Antes: un toast de error que culpaba al navegador y se iba. Ahora el
        // texto a la vista para copiarlo (vale igual en web y en la app).
        setCopiaManual(true);
      }
    } catch (err) {
      if (err?.name === "AbortError") return;
      haptic.error();
      setCopiaManual(true);
    }
  }

  // EL MARCADOR NO SE BORRA AL VOLVER. `score` solo llega en la respuesta del
  // intento que cerró la partida, así que quien volvía más tarde —recarga, otra
  // visita, la app que se recarga sola— veía «Puntos de hoy —» por unos puntos
  // que ya tenía (medido el 7-oct: 3 pts recién ganada, «—» al recargar, en día,
  // noche y escritorio). Con los intentos y la racha de hoy la cuenta se rehace
  // exacta (lib/puntos.js, réplica del servidor con su test de sincronía). Lo
  // único que no se puede rehacer es la MEJOR racha, que solo trae el servidor:
  // esa línea se omite, como ya hacía cuando no llegaba.
  const marcador = score ?? (won ? puntuacionDelDia(attempts, streak) : null);
  const puntos = useCuenta(marcador?.totalPoints ?? 0);
  const lectura = !won && hasReveal ? lecturaDerrota(guesses, car, t) : null;
  const mejorRacha = score?.maxStreak ?? null;
  // «No eres el único»: qué parte del mundo tampoco lo sacó hoy. En tanto por
  // ciento y no en «N de cada 10»: con 4 derrotas de 32, redondear a décimos
  // decía «1 de cada 10» al lado de una barra que marcaba un 13 %.
  const pctPerdidas =
    !won && daily.ready && daily.totalGames > 0
      ? Math.round((daily.losses / daily.totalGames) * 100)
      : 0;

  return (
    <PanelFin onClose={onClose}>
      {/* DOS GRUPOS, UNA O DOS COLUMNAS. En el móvil los dos son display:
          contents y el panel es la columna de siempre. Desde 1024px se ponen
          lado a lado: a la izquierda lo que pasó (foto, coche, marcador y
          compartir), a la derecha lo que se lee si te quedas. Era una columna
          de móvil de 460px con scroll interno en mitad de un escritorio
          (auditoría 7-oct, P21). */}
      <div className="fin-col fin-col-a">
        {/* LA FOTO, ya entera, con la chapa del veredicto: «Resuelto en 3 de 5»
            en verde o «Sin resolver» en neutro. La chapa cae con su rebote y su
            golpe háptico (useSelloSentido). */}
        <div className={"fin-foto" + (videoAbierto ? " reproduciendo" : "")}>
          {car?.img && (
            // apiUrl(): `car.img` es la ruta RELATIVA del proxy; en la app el
            // WebView sirve desde https://localhost y hay que absolutizarla.
            <img src={apiUrl(car.img)} alt="" draggable={false} className="fin-foto-img" />
          )}
          <div className={"prensa-sello" + (won ? "" : " tinta")} aria-hidden="true" onAnimationStart={alEstamparSello}>
            {won ? (
              <>
                <Icon d={I.check} size={15} />
                {t("fin.resueltoEn", { n: attempts, max })}
              </>
            ) : (
              <>
                <Icon d={I.x} size={14} />
                {t("prensa.selloLose")}
              </>
            )}
          </div>
          {/* El vídeo del coche (temporadas presentadas): fachada con la misma
              foto y un botón; el iframe solo existe a partir del toque. */}
          {videoId && !videoAbierto && (
            <button
              type="button"
              className="cdd-reveal-play"
              aria-label={t("result.verVideo")}
              onClick={() => { haptic.impactLight(); setVideoAbierto(true); }}
            >
              <span className="marca">
                <Icon d={I.play} size={17} />
                {t("result.verVideo")}
              </span>
            </button>
          )}
          {videoAbierto && (
            <iframe
              className="cdd-reveal-video"
              src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&playsinline=1&rel=0&modestbranding=1`}
              title={t("result.videoTitulo")}
              allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          )}
        </div>

        {/* EL COCHE: quién era, en grande, y su ficha corta en chapas. */}
        <header className="fin-titulo fin-entra">
          <span className="fin-kicker">{won ? t("fin.kickerWin") : t("fin.kickerLose")}</span>
          {hasReveal ? (
            <>
              <h2 className="fin-coche">{car.marca} {car.modelo}</h2>
              <div className="fin-chapas">
                {car.pais && (
                  <span className="fin-chapa">
                    <img className="bandera" src={flagImagePath(car.pais)} alt="" />
                    {getLocalizedCountry(car.pais)}
                  </span>
                )}
                <span className="fin-chapa mono">{car.anio}</span>
              </div>
            </>
          ) : (
            <p className="fin-sin-ficha">{t("cdd.revealUnavailable")}</p>
          )}
        </header>

        {/* LO QUE HICISTE. Ganando, el marcador: los puntos del día, de dónde
            salen y la racha. Perdiendo, tu partida intento a intento y lo que
            faltó, en una frase. */}
        {won ? (
          <section className="fin-tarjeta fin-entra" aria-label={t("score.yourScore")}>
            <div className="fin-marcador">
              <div className="fin-marcador-cifra">
                <span className="fin-etiqueta">{t("fin.puntosHoy")}</span>
                {marcador ? (
                  <span className="fin-puntos">
                    {puntos}
                    <small>{t("score.points")}</small>
                  </span>
                ) : (
                  <span className="fin-puntos fin-puntos--sin">—</span>
                )}
              </div>
              <Rejilla guesses={guesses} />
              <span className="sr-only">
                {guesses.map((g, i) => leerIntento(g, i + 1, max, t)).join(". ")}
              </span>
            </div>
            {marcador && (
              <dl className="fin-desglose">
                <div>
                  <dt>{t("fin.base", { n: attempts })}</dt>
                  <dd>+{marcador.basePoints}</dd>
                </div>
                {marcador.streakBonus > 0 && (
                  <div>
                    <dt>{t("fin.bonusRacha")}</dt>
                    <dd className="oro">+{marcador.streakBonus}</dd>
                  </div>
                )}
              </dl>
            )}
            {streak > 0 && (
              <div className="fin-racha">
                <span className="fin-icono oro"><Icon d={I.flame} size={18} /></span>
                <span className="fin-fila-texto">
                  <b className="oro">{tn("fin.diasSeguidos", streak)}</b>
                  {mejorRacha ? <span>{t("fin.mejorRacha", { n: mejorRacha })}</span> : null}
                </span>
              </div>
            )}
          </section>
        ) : (
          <section className="fin-tarjeta fin-entra">
            <h3 className="fin-tarjeta-titulo">{t("fin.tuPartida")}</h3>
            <ol className="fin-partida">
              {guesses.map((g, i) => (
                <li key={i} style={{ animationDelay: `calc(var(--ms-hoja) + ${i} * var(--ms-paso) * 2)` }}>
                  <span className="cuadros" aria-hidden="true">
                    <Cuadro status={g.marca?.status} />
                    <Cuadro status={g.modelo?.status} />
                    <Cuadro status={g.anio?.status} />
                  </span>
                  <span className="texto" aria-hidden="true">{[g.marca?.val, g.modelo?.val, g.anio?.val].filter(Boolean).join(" · ")}</span>
                  <span className="sr-only">{leerIntento(g, i + 1, max, t)}</span>
                </li>
              ))}
            </ol>
            {lectura && <p className="fin-lectura">{lectura}</p>}
          </section>
        )}

        {/* COMPARTIR y EL RELOJ: la acción y su respuesta («vuelve mañana»). */}
        <div className="fin-acciones fin-entra">
          <button className="cdd-submit cdd-share-btn" onClick={copyShare}>
            <Icon d={I.share} size={17} /> <span>{copied ? t("cdd.copied") : t("cdd.copyResult")}</span>
          </button>
          {copiaManual && (
            <label className="fin-copia">
              <span className="fin-copia-k">{t("result.shareManual")}</span>
              <textarea
                readOnly
                autoFocus
                rows={textoCompartir.split("\n").length}
                value={textoCompartir}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
          )}
          <div className="fin-reloj">
            <span className="fin-reloj-k">
              <Icon d={I.reloj} size={17} />
              {won ? t("result.nextCar") : t("fin.revancha")}
            </span>
            <span className="fin-reloj-cifra">{countdown.formatted}</span>
          </div>
        </div>
      </div>

      <div className="fin-col fin-col-b">
        <div className="fin-extra">
          {/* Nueva portada en el Archivo: un renglón, no una caja (es la acción
              menos importante y no debe competir con compartir). */}
          {won && user && hasReveal && (
            <button
              type="button"
              className="cdd-unlock"
              aria-label={t("cdd.garageAria")}
              onClick={() => { haptic.impactLight(); track("garage_from_endscreen"); onOpenGarage?.(); }}
            >
              <span className="cdd-unlock-kicker">{t("cdd.unlockKicker")}</span>
              <span className="cdd-unlock-name">{car.modelo}</span>
              <Icon d={I.chevR} size={15} className="cdd-unlock-chev" />
            </button>
          )}
          {/* Sin cuenta: tarjeta concreta con lo que acaba de ganar o puede
              rescatar en esta partida (más convincente que un genérico «guardar
              progreso»). */}
          {ofertaCuenta && (
            <section className="oferta">
              <h3 className="oferta-titulo">
                {streak > 1
                  ? tn("result.saveStreakCta", streak)
                  : won && hasReveal
                    ? t("result.saveWinTitle")
                    : t("result.saveLoseTitle")}
              </h3>
              <p className="oferta-texto">
                {won && marcador && hasReveal
                  ? t("result.saveWinBody", {
                      points: marcador.totalPoints,
                      model: car.modelo,
                    })
                  : won
                    ? t("result.saveWinBodyPlain")
                    : t("result.saveLoseBody")}
              </p>
              <div className="oferta-botones">
                <button
                  type="button"
                  className="pm-btn"
                  onClick={() => onOpenLogin?.("endscreen")}
                >
                  {t("app.registerCta")}
                </button>
              </div>
            </section>
          )}
          {/* Ganó, tiene cuenta y le falta firma: el único momento en que elegir
              nick tiene una consecuencia visible (salir en la tabla). */}
          {ofertaFirma && (
            <button className="cdd-submit cdd-submit--ghost" onClick={onOpenNickname}>
              <span>{t("result.pickNickCta")}</span>
            </button>
          )}
          {/* Recordatorio diario para cuentas ya registradas. */}
          {ofertaAvisoArriba && <NotificationOptIn />}
        </div>

        {/* LA RACHA CORTADA, solo al perder y si había racha. Sin rojo: perder
            se cuenta, no se castiga. */}
        {!won && rachaPrevia > 0 && (
          <section className="fin-tarjeta fin-fila fin-entra">
            <span className="fin-icono"><Icon d={I.flame} size={19} /></span>
            <span className="fin-fila-texto">
              <b>{tn("fin.rachaCortada", rachaPrevia)}</b>
              {mejorRacha ? <span>{t("fin.mejorSigue", { n: mejorRacha })}</span> : null}
            </span>
            <span className="fin-salto mono" aria-hidden="true">
              <s>{rachaPrevia}</s>
              <Icon d={I.arrowR} size={13} />
              <b>0</b>
            </span>
          </section>
        )}

        {/* LA REPESCA. Al perder con cuenta, este coche se queda pendiente en el
            Archivo y vuelve en la repesca (en Modo Veterano). Al ganar, la
            tarjeta solo sale si hay una repesca esperando hoy. Ámbar: «hay algo
            disponible», nunca aviso. */}
        {((!won && user) || repescaAlert) && (
          <button
            type="button"
            className="fin-tarjeta fin-fila fin-repesca fin-entra"
            onClick={() => {
              haptic.impactLight();
              track("repesca_from_endscreen");
              onOpenGarage?.();
            }}
          >
            <span className="fin-icono ambar"><Icon d={I.shuffle} size={19} /></span>
            <span className="fin-fila-texto">
              <b>{!won && user ? t("fin.vuelveTitulo") : t("cdd.repescaKicker")}</b>
              <span>{!won && user ? t("fin.vuelveCuerpo") : t("cdd.repescaCta")}</span>
            </span>
            <Icon d={I.chevR} size={17} className="fin-chev" />
          </button>
        )}

        {/* El parte de la clasificación: cuánto subes o bajas, y a cuánto estás
            del de arriba. Toda la tarjeta lleva a la tabla. */}
        <RankParte rank={rank} user={user} onOpenRanking={onOpenRanking} />

        {/* HOY EN EL MUNDO: la distribución del día, con tu barra en tinta (la
            de ✕ si perdiste) y una frase que la lee. */}
        {daily.ready && (
          <section className="fin-tarjeta fin-entra">
            <div className="fin-tarjeta-cabeza">
              <h3 className="fin-tarjeta-titulo">{t("dailyStats.title")}</h3>
              <span>{t("dailyStats.gamesPlayed", { count: daily.totalGames })}, {t("dailyStats.winRate", { pct: daily.winRate })}</span>
            </div>
            <Distribution data={daily} attempts={attempts} won={won} sinPie />
            {won && pct > 0 && <p className="fin-pie">{t("dailyStats.betterThanShare", { pct })}</p>}
            {!won && pctPerdidas >= 1 && <p className="fin-pie">{t("fin.noEresElUnico", { pct: pctPerdidas })}</p>}
          </section>
        )}

        {/* LA FICHA: el coche en cifras y su crónica, que solo se revelan al
            acertar. Las cifras van primero y en grande porque es lo primero que
            busca un aficionado en una ficha —y lo que se lee de un vistazo—; el
            texto, debajo, para quien se quede. Cada mitad sale solo si existe:
            un coche con cifras y sin crónica tiene ficha, y uno sin cifras
            tiene la de siempre. */}
        {won && hasReveal && (description || cifras.length > 0) && (
          <section className="fin-tarjeta fin-entra">
            <h3 className="fin-tarjeta-titulo">{t("fin.ficha")}</h3>
            {cifras.length > 0 && (
              <dl className="fin-cifras">
                {cifras.map((c) => (
                  <div key={c.clave}>
                    <dt>{t(c.etiqueta)}</dt>
                    <dd>
                      {formatearCifra(c.valor, c.decimales, locale)}
                      <small>{t(c.unidad)}</small>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {description && <p className="cdd-note">{description}</p>}
          </section>
        )}

        {/* La edición Android (para usuarios o anónimos con 3+ días en Android
            web) o el recordatorio diario para anónimos al pie de la columna. */}
        {ofertaApp && <FaldonApp user={user} streak={streak} onOpenLogin={onOpenLogin} />}
        {ofertaAvisoAbajo && <NotificationOptIn />}

        <div className="cdd-end-links">
          <button type="button" className="cdd-end-link" onClick={onClose}>
            {t("cdd.seeGame")}
          </button>
        </div>
      </div>
    </PanelFin>
  );
}

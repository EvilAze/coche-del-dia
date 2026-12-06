// src/App.jsx
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "./supabaseClient";

import Configurator from "./components/configurator/Configurator";
import LoginModal from "./components/LoginModal";
import ModalShell from "./components/ModalShell";
import { getMySeasonRank } from "./lib/statsService";
import { plataforma, track } from "./lib/analytics";
import { registrarSesionDiaria } from "./lib/sesionDiaria";
import { comprobarAppInstalada } from "./lib/edicionApp";
import {
  leerErrorAuth,
  limpiarErrorAuth,
  esIdentidadYaVinculada,
} from "./lib/authCallback";
import { useGame } from "./hooks/useGame";
import { useAuthSession } from "./hooks/useAuthSession";
import { useCompensacionAviso } from "./hooks/useCompensacionAviso";
import { useModalState } from "./hooks/useModalState";
import { useEscape } from "./hooks/useEscape";
import { useHistoryClose } from "./hooks/useHistoryClose";
import { useDayRollover } from "./hooks/useDayRollover";
import { useT } from "./i18n";
import { apiUrl } from "./lib/apiUrl";
import { esApp } from "./lib/plataforma";
import { isNative, rearmIfEnabled } from "./lib/notifications";
import { reminderCopy } from "./lib/reminderCopy";
import { puntuacionDelDia } from "./lib/puntos";

// Modales lazy: viven todos detrás de un clic, así que NO entran en el bundle
// inicial. Se descargan la primera vez que se abren y, una vez montados, se
// mantienen (ver `mounted` más abajo) para que las animaciones de salida de
// ModalShell/AnimatePresence sigan funcionando.
const Ranking = lazy(() => import("./components/Ranking"));
const Garage = lazy(() => import("./components/Garage"));
const MyStats = lazy(() => import("./components/MyStats"));
const NicknameModal = lazy(() => import("./components/NicknameModal"));
// Escribir al equipo. Lazy y sin prefetch: es la puerta menos transitada de
// todas —hay que abrir el perfil y bajar hasta Ajustes— y su chunk no debe
// competir por el ancho de banda del primer minuto de partida.
const ContactoModal = lazy(() => import("./components/ContactoModal"));
const HowToPlayModal = lazy(() => import("./components/HowToPlayModal"));
// El sumario (el menú del juego): también lazy, y también prefetcheado en el
// primer hueco de ocio — es el modal con más probabilidad de abrirse, así que
// pagar su chunk en el primer toque sería justo el peor sitio para pagarlo.
const SumarioModal = lazy(() => import("./components/SumarioModal"));
// Aviso de la compensación del 15-oct (TVR/Tvr). Lazy y sin prefetch: lo ven
// diecinueve cuentas una sola vez, el resto no debe pagar ni un byte por él.
const CompensacionAviso = lazy(() => import("./components/CompensacionAviso"));

export default function App() {
  const { t, tn } = useT();
  // Sesión + perfil + racha: la lógica de auth vive en useAuthSession; aquí
  // solo consumimos el estado y los setters que necesitan otros flujos.
  const {
    user,
    profile,
    setProfile,
    checkingProfile,
    streak,
    setStreak,
    rank,
    setRank,
    recienEntrado,
    setRecienEntrado,
    recuperandoClave,
    setRecuperandoClave,
    resetAuth,
  } = useAuthSession();
  // Overlays globales: modal activo + mapa de modales lazy ya montados.
  const {
    activeModal,
    setActiveModal,
    mounted,
    // (`mountModal` ya no se usa aquí: lo consumía el auto-montaje del modal de
    // nick, que se abría solo. Ahora el nick se pide con `openModal`, que monta
    // y activa de una vez, como el resto.)
    openModal,
    closeModal,
  } = useModalState();
  // "?" de ayuda: pulsa sutilmente SOLO en la primera visita para invitar al
  // recién llegado, sin modal forzado (evita la fricción de entrada). Se apaga
  // al abrir el "cómo se juega".
  const [howtoPulse, setHowtoPulse] = useState(false);
  useEffect(() => {
    try {
      if (!localStorage.getItem("ccd_howto_seen")) setHowtoPulse(true);
    } catch {
      // localStorage puede fallar (modo privado/iframe): sin pulso, sin drama.
    }
  }, []);

  // ── VUELTA DE UN LOGIN FALLIDO ──────────────────────────────────────────
  // Si el flujo de OAuth vuelve con error, la URL lo trae y hasta ahora no lo
  // miraba nadie: supabase-js no encontraba tokens, la app se quedaba como
  // estaba y el jugador veía… nada. Ese silencio es lo que convirtió un fallo
  // concreto (vincular Google a una sesión anónima cuando esa cuenta ya es de
  // otro usuario) en un «no funciona» imposible de diagnosticar.
  //
  // Se lee UNA vez al arrancar, se limpia la URL —si no, recargar repite el
  // aviso y el enlace queda con el error pegado— y se abre el modal de login
  // con la explicación y la salida.
  const [avisoLogin, setAvisoLogin] = useState(null);
  // De dónde viene el jugador que abre la puerta de entrada. Sin esto el embudo
  // de registro no tiene denominador: se sabría cuánta gente entra, pero no qué
  // puerta la trajo — que es justo lo que hace falta para arreglar la que no
  // funciona. Se declara aquí arriba porque el efecto de la vuelta de OAuth,
  // unas líneas más abajo, también abre el modal y también cuenta.
  const [loginSurface, setLoginSurface] = useState(null);
  useEffect(() => {
    const err = leerErrorAuth();
    if (!err) return;
    limpiarErrorAuth();
    console.warn("[auth] vuelta con error:", err.code, err.description);
    setAvisoLogin(esIdentidadYaVinculada(err) ? "identidad-ocupada" : "generico");
    // Esta apertura no la pidió nadie: la provoca la vuelta de un OAuth
    // fallido. Cuenta como superficie propia porque su tasa de éxito no se
    // parece a la de las demás — aquí el jugador ya falló una vez.
    setLoginSurface("vuelta-error");
    track("login_prompt_shown", { surface: "vuelta-error" });
    setActiveModal("login");
  }, [setActiveModal]);

  // Detecta si venimos de repesca con ?garage=true y abre el garaje automáticamente
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("garage") === "true") {
        openModal("garage");
        const newUrl = window.location.pathname;
        window.history.replaceState({}, document.title, newUrl);
      }
    } catch (e) {
      console.error(e);
    }
  }, [openModal]);
  // Badge ámbar del icono del Garaje: true cuando hay repesca disponible
  // hoy y al menos un coche "missed" (ya fue coche del día y no se ganó).
  // Lo calculamos con una llamada ligera a /api/garage tras login.
  const [repescaAlert, setRepescaAlert] = useState(false);
  // El radar de abajo quería re-consultar «al cerrar El Archivo», pero dependía
  // de `activeModal` entero: abrir o cerrar CUALQUIER overlay (clasificación,
  // perfil, cómo se juega, la firma…) disparaba otra llamada a
  // /api/garage, que devuelve el catálogo COMPLETO con sus tokens de imagen —
  // el endpoint más caro que tenemos— para acabar quedándose con un booleano.
  // Este contador solo avanza en la transición que de verdad importa.
  const [repescaNonce, setRepescaNonce] = useState(0);
  const modalPrevioRef = useRef(activeModal);
  useEffect(() => {
    const previo = modalPrevioRef.current;
    modalPrevioRef.current = activeModal;
    if (previo === "garage" && activeModal !== "garage") {
      setRepescaNonce((n) => n + 1);
    }
  }, [activeModal]);
  // `revealReady` = la imagen completa (sin crop) del coche del día ya ha
  // cargado tras terminar la partida. Lo enciende CarImage vía onRevealLoad.
  // ResultPanel lo usa para temporizar su scroll automático: espera a que
  // el jugador vea el coche entero antes de desplazar la vista al resultado.
  const [revealReady, setRevealReady] = useState(false);
  const handleRevealLoad = useCallback(() => setRevealReady(true), []);

  // Sin splash bloqueante. Antes había un GarageDoorSplash con duración
  // mínima de 1700 ms que el usuario fiel veía cada día (o cada sesión)
  // antes de poder jugar. La pieza era preciosa pero suponía un peaje
  // visible: ~25% del tiempo total que el jugador medio pasa en la web.
  //
  // Estrategia actual: app-shell instantáneo + skeleton del recuadro de
  // imagen mientras /api/get-daily-car resuelve. Header, contador de
  // intentos y formulario aparecen en el primer paint (~150-400 ms tras
  // la navegación), y el coche encaja en su sitio con el fade-in nativo
  // de CarImage (LQIP → AVIF) sin overlay que ocultar.
  //
  // Si en el futuro quieres recuperar la pieza de marca, hazlo como
  // intro opcional (link "Ver intro" en footer) o como animación de
  // arranque de PWA — no como bloqueo del primer paint.

  // Marca de "dispositivo activo hoy", partida por plataforma: es lo único que
  // le dice al panel admin cuánto uso viene de la app de Play y cuánto del
  // navegador (la plataforma no llega a Postgres por ninguna otra vía; ver
  // src/lib/sesionDiaria.js).
  //
  // Espera a `!checkingProfile` A PROPÓSITO: `user` arranca en null y se
  // resuelve de forma asíncrona, así que marcar en el primer render etiquetaría
  // como "anon" a TODO el mundo, incluido yo. El módulo tiene su propio tope
  // por día, así que da igual que el efecto se reevalúe.
  useEffect(() => {
    if (checkingProfile) return;
    registrarSesionDiaria({ logueado: !!user });
  }, [checkingProfile, user]);

  // ¿Tiene ya instalada la edición Android? Se pregunta UNA vez por arranque y
  // la respuesta se guarda, porque las dos superficies del embudo deciden
  // síncronas en su primer render (lib/edicionApp.js). Aquí y no en el faldón: a
  // ese solo se llega terminando una partida, así que preguntándolo allí la
  // respuesta llegaría tarde para su propio render y nunca para la portadilla
  // del perfil. No se espera ni se encadena nada — si falla, se sigue ofreciendo
  // la app, que es como se comportaba antes de existir esta comprobación.
  useEffect(() => {
    comprobarAppInstalada();
  }, []);

  // Al perder la sesión (logout desde otra pestaña, token caducado…),
  // cerramos cualquier modal abierto: la mayoría muestran datos del usuario
  // que ya no existe. Solo se dispara en la TRANSICIÓN de logueado → sin
  // sesión, nunca en el primer montaje con `user === null`: si corriera al
  // montar, cerraría de golpe el `LoginModal` que el efecto de vuelta de OAuth
  // (`leerErrorAuth`) acaba de abrir en ese mismo ciclo.
  const prevUserRef = useRef(user);
  useEffect(() => {
    const teniaSesion = Boolean(prevUserRef.current);
    prevUserRef.current = user;
    if (teniaSesion && !user) closeModal();
  }, [user, closeModal]);

  // Al iniciar sesión, cerramos el modal de login y volvemos al juego. En web
  // el redirect de signInWithOAuth lo hacía implícito (recarga de página); en
  // la app el login NATIVO o GIS vuelve a la misma vista con la sesión ya creada,
  // así que el modal hay que cerrarlo aquí al detectar el usuario — salvo si
  // estamos en medio de una recuperación de contraseña (PASSWORD_RECOVERY).
  useEffect(() => {
    if (user && activeModal === "login" && !recuperandoClave) closeModal();
  }, [user, activeModal, recuperandoClave, closeModal]);

  // Vuelta desde el enlace de «Olvidé mi contraseña»: abrimos el diálogo en
  // modo nueva contraseña para que el jugador la guarde antes de seguir.
  useEffect(() => {
    if (recuperandoClave) setActiveModal("login");
  }, [recuperandoClave, setActiveModal]);

  // (El recordatorio local se reprograma más abajo, justo después de useGame:
  // necesita saber si la partida de hoy está cerrada y `status` se declara
  // allí.)

  // Radar de repesca: tras login, miramos si hay repesca disponible Y
  // al menos un coche "missed" en el catálogo. Una sola petición ligera;
  // se refresca cuando cambia el `user.id` (login/logout) y cuando se
  // cierra el modal del Garaje (por si acaba de jugarse una repesca).
  useEffect(() => {
    if (!user) {
      setRepescaAlert(false);
      return;
    }
    let cancelled = false;
    async function checkAlert() {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.access_token) return;
        const res = await fetch("/api/garage", {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (!res.ok) return;
        const body = await res.json();
        if (cancelled) return;
        // `repescaPoolSize` lo calcula el server: coches que ya fueron daily
        // y el usuario no ha ganado. Antes derivábamos esto en cliente
        // sumando `wasDaily && !unlocked`, pero exponer `wasDaily` por-coche
        // filtraba candidatos al coche del día (ver api/garage.js).
        const poolSize = Number(body.repescaPoolSize) || 0;
        setRepescaAlert(Boolean(body.repescaAvailable) && poolSize > 0);
      } catch (err) {
        // Fallar silenciosamente: el badge es decorativo, no crítico.
        console.error("[App] repesca alert check:", err);
      }
    }
    checkAlert();
    return () => {
      cancelled = true;
    };
    // Re-check al CERRAR El Archivo (repescaNonce): el usuario puede haber
    // navegado a /repesca, jugado, y vuelto.
  }, [user, repescaNonce]);

  // `source` = desde dónde se abrió ("cabecera" = la barra del pliego,
  // "end_screen" = el parte del final de partida). Sin él no hay forma de saber
  // qué puerta usa la gente: el evento contaba aperturas, pero no de dónde
  // venían. Si aparece "unknown" en el panel es que alguien añadió una entrada
  // nueva y se dejó el argumento.
  const openRanking = (source = "unknown") => {
    // Medir cuánto se usa la "palanca" del ranking. Dos sumideros:
    //   1) Umami (track): visible en el dashboard de Umami (free tier).
    //   2) Contador propio en Supabase: lo lee el panel admin de Analítica.
    //      La API de Umami es de pago, así que el panel NO puede leer de ahí;
    //      en su lugar incrementamos una RPC SECURITY DEFINER (no requiere
    //      permiso de escritura del cliente, corre como owner). Misma
    //      convención `auth` que garage_open.
    const auth = user ? "user" : "anon";
    track("ranking_open", { auth, source: typeof source === "string" ? source : "unknown" });
    // Fire-and-forget: jamás bloquear ni romper la apertura del ranking.
    supabase
      .rpc("increment_feature_event", {
        p_event: "ranking_open",
        p_auth: auth,
        // Desde 2026-08 el contador reparte por plataforma. Los APKs viejos
        // llaman sin este argumento y caen en 'legacy' (la RPC lo tiene por
        // defecto), así que sus pulsaciones se siguen contando sin ensuciar
        // el reparto app/web.
        p_plataforma: plataforma(),
      })
      .then(undefined, () => {});
    openModal("ranking");
  };
  const openGarage = () => openModal("garage");
  const openProfile = () => openModal("profile");
  const openMenu = () => openModal("menu");
  const openContacto = () => openModal("contacto");

  // LoginModal NO es lazy a propósito: es la puerta de entrada y un chunk que
  // descargar en ese momento se nota. No necesita mountModal.
  function openLogin(surface = "desconocida") {
    setLoginSurface(surface);
    track("login_prompt_shown", { surface });
    setActiveModal("login");
  }

  function openHowTo() {
    try { localStorage.setItem("ccd_howto_seen", "1"); } catch { /* ignore */ }
    setHowtoPulse(false);
    openModal("howto");
  }

  function handleSignedOut() {
    resetAuth();
    closeModal();
  }

  // ── EL NICK YA NO ES UN PEAJE ─────────────────────────────────────────────
  // Antes, este componente abría NicknameModal SOLO en cuanto veía a un usuario
  // logueado sin display_name, y el modal no se podía cerrar: el jugador que
  // acababa de crear cuenta se topaba con un formulario obligatorio antes de
  // poder jugar. Y sobraba, porque el nick solo lo usa la clasificación (ver el
  // comentario largo de NicknameModal.jsx).
  //
  // Ahora `necesitaNick` no ABRE nada: solo informa a las dos pantallas donde la
  // firma significa algo —la clasificación y la victoria— para que ofrezcan
  // elegirla. El jugador que nunca mire el ranking nunca verá este modal.
  const necesitaNick = Boolean(user && !checkingProfile && !profile?.display_name);

  // A dónde volver tras guardar. El slot de modal activo es único, así que pedir
  // el nick desde el ranking lo cierra; sin esto, el jugador guardaba su firma y
  // se quedaba mirando el juego, lejos de la tabla que iba a ver.
  const [nickVolverA, setNickVolverA] = useState(null);
  const openNickname = useCallback(
    (volverA = null) => {
      setNickVolverA(volverA);
      openModal("nickname");
    },
    [openModal]
  );

  // ── ...PERO SÍ SE OFRECE AL ENTRAR ────────────────────────────────────────
  // Y esto NO es volver al peaje, aunque se le parezca de lejos. Lo que hacía
  // insufrible la versión vieja era que se disparaba en CADA carga de página de
  // cualquier usuario sin firma, y que no se podía cerrar. Aquí las dos cosas
  // son al revés: `recienEntrado` solo está encendido en el instante en que la
  // sesión NACIÓ —lo enciende reportarLogin, en useAuthSession— y NicknameModal
  // se cierra como cualquier otro.
  //
  // Por qué justo aquí y no más tarde: acaba de decidir crear cuenta, que es el
  // momento de más buena voluntad que va a tener; y sin firma no sale en la
  // clasificación, así que la cuenta que acaba de crear todavía no hace lo que
  // fue a buscar. Preguntárselo ahora es terminar el registro, no interrumpirlo.
  //
  // Se espera a `checkingProfile` porque hasta que el perfil no llega no se sabe
  // si YA tiene firma: sin esa espera, a quien vuelve a entrar con su nick de
  // siempre se le abriría el modal para nada.
  useEffect(() => {
    if (!recienEntrado || checkingProfile) return;
    // Se apaga SIEMPRE, tenga firma o no: es un disparo por entrada, y si se
    // quedara encendido volvería a abrirse en la siguiente pasada del efecto.
    setRecienEntrado(false);
    if (necesitaNick) {
      openNickname("registro");
      return;
    }
    // Y si no hace falta firma, al menos QUITAR LA PUERTA DE EN MEDIO. El caso
    // que lo pide: el correo lleva enlace y código, así que quien pulsa el
    // enlace entra por otra pestaña — y supabase-js propaga la sesión a esta
    // por el almacenamiento compartido del origen. Sin esto, la pestaña donde
    // pidió el código se queda enseñándole «escribe tus seis cifras» a alguien
    // que ya está dentro.
    if (activeModal === "login") closeModal();
  }, [
    recienEntrado, checkingProfile, necesitaNick,
    setRecienEntrado, openNickname, activeModal, closeModal,
  ]);

  // Aviso de la compensación del 15-oct (temporal). A quién y cuántas veces lo
  // decide el hook y, sobre todo, el servidor: ver useCompensacionAviso.
  const { datos: compensacion, cerrar: cerrarCompensacion } =
    useCompensacionAviso(user?.id);

  // Prefetch de los chunks de modales ligeros cuando el navegador está OCIOSO.
  // El bundle inicial sigue ligero (no se ejecutan al cargar), pero al pulsar
  // se abren al instante porque el chunk ya está en caché → preserva el flujo
  // premium sin penalizar el primer paint. Garaje se deja fuera a propósito
  // (chunk pesado por framer-motion; acción deliberada y menos frecuente).
  // Respetamos Save-Data: si el usuario pide ahorro de datos, no prefetcheamos.
  useEffect(() => {
    if (navigator.connection?.saveData) return;
    const prefetch = () => {
      import("./components/Ranking");
      import("./components/MyStats");
      import("./components/NicknameModal");
      import("./components/SumarioModal");
    };
    const ric = window.requestIdleCallback;
    if (ric) {
      const id = ric(prefetch, { timeout: 4000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const t = setTimeout(prefetch, 2500);
    return () => clearTimeout(t);
  }, []);

  useEscape(activeModal === "login", closeModal);

  // «Atrás» de Android / gesto del navegador: cierra el overlay activo en vez
  // de sacar al usuario de la web. Como `activeModal` es un único slot, una
  // sola línea cubre login, ranking, perfil, cómo-se-juega y el nick.
  //
  // TRES quedan FUERA a propósito, y por el mismo motivo: tienen NIVELES
  // INTERNOS, así que gestionan su propia cadena con useHistoryChain. Meterlos
  // aquí apuntaría DOS manejadores por el mismo overlay, y como manda el de
  // arriba, cerrar el panel costaría dos pulsaciones en vez de una.
  //
  //   · el Archivo (detalle → filtro → cerrar),
  //   · la Clasificación (ayuda → perfil ajeno → cerrar),
  //   · el Carnet (confirmación de borrado → cerrar).
  //
  // Los dos últimos se sumaron al arreglar una incoherencia entre los dos gestos
  // de descartar: el Escape SÍ estaba encadenado en los dos (cada sub-modal se
  // cierra antes que su padre) y la «atrás» no, porque esta línea cerraba el slot
  // entero. En la app eso es lo grave, porque ahí la «atrás» no es una
  // alternativa al Escape: es EL gesto. Abrir el perfil de otro jugador desde la
  // clasificación y pulsar atrás te sacaba de la clasificación entera en vez de
  // devolverte a la tabla, y cancelar un borrado de cuenta te echaba del carnet.
  //
  // NicknameModal ya NO es la excepción que era: cuando era obligatorio (ni
  // scrim ni Escape lo cerraban) tampoco debía cerrarse con la atrás, y además
  // vivía fuera de `activeModal`. Ahora es un modal normal en el slot, así que
  // esta línea lo cubre — y por eso el componente NO monta su propio trap.
  useHistoryClose(
    activeModal !== null &&
      activeModal !== "garage" &&
      activeModal !== "ranking" &&
      activeModal !== "profile",
    closeModal
  );

  // Day rollover: el usuario dejó la pestaña abierta cruzando medianoche.
  // El front muestra los datos de "ayer" pero el server ya valida contra
  // el coche de "hoy" — un nuevo intento devolvería respuestas raras y
  // rompería la sensación de partida. El modal pide recargar (no lo hacemos
  // automáticamente para no descartar input no enviado del usuario, p.ej.
  // un guess a medio escribir).
  const staleDay = useDayRollover();

  const {
    car,
    isLoading,
    initError,
    retryInit,
    isSubmitting,
    guesses,
    pendingGuess,
    justRevealedIndex,
    attempts,
    status,
    zoom,
    aumento,
    hintIndex,
    totalHints,
    score,
    maxAttempts,
    submitGuess,
    buildShareText,
  } = useGame();

  // Recordatorio local: se reprograma cuando cambia la racha (al loguear o al
  // terminar partida) y cuando la partida de hoy pasa a cerrada.
  //
  // `status !== "playing"` ES la señal de «ya jugó hoy», y es la que faltaba.
  // Antes el aviso se programaba como repetición diaria y sonaba a las 20:00
  // juegues o no: quien jugaba por la mañana recibía por la tarde un «no
  // pierdas tu racha de N días» por una racha que ya había asegurado. Ahora se
  // programa una ventana de días sueltos y el día que ya has jugado
  // sencillamente no está en ella (ver src/lib/reminderSchedule.js).
  //
  // Depende de `status` y no del contador de intentos porque lo que importa es
  // si la edición de hoy está cerrada —ganada o perdida—, no cuánto costó.
  // Solo nativo; rearmIfEnabled no-opea sin permiso del SO. Anónimos tienen
  // racha 0 → copy genérico.
  useEffect(() => {
    if (!isNative()) return;
    rearmIfEnabled({
      ...reminderCopy(t, tn, streak),
      yaJugoHoy: status !== "playing",
    }).catch(() => {});
  }, [streak, status, t, tn]);

  // Cuando una partida termina, /api/validate-guess persiste el resultado y
  // record_daily_result_v2 devuelve el currentStreak ya actualizado. Lo
  // recibimos vía `score` (de useGame) y lo aplicamos al header al instante,
  // sin un refetch extra a Supabase.
  // Solo actuamos si:
  //   - score viene de un POST persistido (score.persisted),
  //   - currentStreak está presente (puede ser 0 si perdió y se cortó).
  //
  // Ya NO se exige `user`. Desde las sesiones anónimas, el jugador sin cuenta
  // TAMBIÉN tiene racha: su partida se persiste con el JWT anónimo y
  // record_daily_result_v2 le devuelve su currentStreak como a cualquiera. Es
  // justo la cifra que el final de partida necesita para poder decirle «no
  // pierdas tu racha de N días» en vez de un genérico «guarda tu progreso».
  // `score.persisted` ya garantiza que hubo escritura real en servidor, así
  // que sirve de gate por sí solo.
  useEffect(() => {
    if (score?.persisted && typeof score.currentStreak === "number") {
      setStreak(score.currentStreak);
      // El puesto SÍ sigue siendo cosa de cuentas reales: un anónimo no sale en
      // la tabla (sin display_name), así que preguntar por su puesto es un viaje
      // para un null garantizado.
      //
      // El resultado persistido cambia mis puntos de la temporada → mi puesto
      // puede haber subido. Refrescamos la píldora de estado. Solo aplicamos si
      // llega un puesto real: así un fallo transitorio (null) NO borra el valor
      // bueno que ya tenía la píldora (evita el parpadeo "tengo puesto → nada").
      if (user) {
        getMySeasonRank(user.id).then((next) => {
          if (next) setRank(next);
        });
      }
    }
  }, [user, score?.persisted, score?.currentStreak]);

  // Reset del gate de revelado al volver a "playing" (nueva partida sin
  // recargar, p.ej. tras day-rollover si algún día lo hiciéramos sin reload).
  // Mantiene la coherencia: el scroll automático solo debe ocurrir una vez
  // por partida terminada.
  useEffect(() => {
    if (status === "playing") setRevealReady(false);
  }, [status]);

  const dataReady = !isLoading && !!car;

  // ── EL ARCHIVO, CUANDO YA SE HA MOSTRADO INTERÉS ─────────────────────────
  // VA AQUÍ, DESPUÉS DE `useGame`, Y NO ARRIBA CON EL PREFETCH OCIOSO. Lee
  // `status`, que es una `const` desestructurada de useGame más arriba en el
  // fichero pero MÁS ABAJO que el otro prefetch: puesto allí, el array de
  // dependencias se evalúa durante el render y toca la variable antes de que
  // exista → `ReferenceError: Cannot access 'status' before initialization`, y
  // como pasa en el cuerpo de App, se lleva por delante la app entera (el
  // ErrorBoundary pinta «Algo falló en la rotativa»). No lo caza ni el build ni
  // el linter: es un error de EJECUCIÓN, y hasta ahora ninguna suite montaba
  // <App />. Ahora sí — ver App.smoke.test.jsx.
  // Queda FUERA del prefetch ocioso de arriba, y con razón: su chunk es el más
  // pesado de la app (framer-motion) y bajarlo al arrancar le quita ancho de
  // banda a la fotografía del día, que es la única pieza que corre prisa.
  //
  // Pero «no lo bajes al arrancar» no es lo mismo que «bájalo cuando ya lo han
  // pulsado». Sus dos puertas son el sumario y el final de partida, y las dos se
  // ven ANTES del toque que abre el archivo: cuando el jugador está leyendo el
  // menú o su resultado hay varios segundos de sobra y ninguna otra petición en
  // vuelo. Con esto, el toque de GARAJE se encuentra el chunk ya en caché y
  // abre en el mismo frame en vez de dejar la pantalla quieta mientras baja.
  //
  // Import idempotente: el módulo se evalúa una sola vez, así que repetirlo en
  // cada apertura del sumario no cuesta nada.
  useEffect(() => {
    if (navigator.connection?.saveData) return;
    const puertaALaVista =
      activeModal === "menu" || activeModal === "profile" || status !== "playing";
    if (!puertaALaVista) return;
    import("./components/Garage");
  }, [activeModal, status]);

  // El cartel de "edición no disponible" solo cuando NO hay nada que enseñar.
  // Si el snapshot local trajo la partida de hoy, `car` existe y preferimos
  // pintar esa aunque el servidor no conteste: la fuente de verdad sigue siendo
  // el servidor, pero enseñar la partida cacheada es mejor que un cartel de
  // error sobre una pantalla que el usuario ya tenía resuelta.
  const showLoadError = !!initError && !car;

  // Preload del daily-image en cuanto conocemos la URL. CarImage va a
  // renderizar su <picture> en el mismo ciclo, así que la ganancia neta
  // es de pocos ms — pero el navegador trata `<link rel=preload>` con
  // prioridad alta desde el primer byte, así que el fetch arranca antes
  // de pasar por el reconciliador de React. Imagesrcset/imagesizes deben
  // coincidir EXACTAMENTE con los del <picture> de CarImage para que el
  // browser reuse el resource cuando CarImage monte (si difieren, doble
  // descarga). El AVIF es el path feliz; navegadores antiguos ignorarán
  // el preload AVIF y caerán al img JPEG fallback de CarImage sin
  // penalización.
  useEffect(() => {
    if (!car?.img) return;
    if (typeof document === "undefined") return;
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "image";
    link.type = "image/avif";
    // En nativo el preload debe apuntar al dominio de producción (igual que
    // CarImage), o el navegador descarga una URL que no existe en localhost.
    const preBase = apiUrl(car.img);
    link.imageSrcset = `${preBase}&f=avif&w=640 640w, ${preBase}&f=avif&w=1280 1280w, ${preBase}&f=avif&w=1920 1920w`;
    link.imageSizes = "(max-width: 480px) 200vw, (max-width: 1280px) 1280px, 1920px";
    link.fetchPriority = "high";
    document.head.appendChild(link);
    return () => {
      try {
        document.head.removeChild(link);
      } catch {
        // El link puede haber desaparecido si React limpió el head
        // (hot-reload, navegación rara). No es crítico.
      }
    };
  }, [car?.img]);

  return (
    <div className="w-full max-w-full overflow-x-hidden">
      {/* Pantalla de juego rediseñada ("configurador premium", dir. Platino).
          Encapsula header, intro, escenario con HUD, intentos, formulario y el
          revelado cinematográfico. La lógica vive en useGame y llega por props.
          Los modales (login, ranking, garaje, perfil, day-rollover) siguen
          siendo overlays globales gestionados aquí abajo. */}
      <Configurator
        dataReady={dataReady}
        loadError={showLoadError ? initError : null}
        onRetryLoad={retryInit}
        isRetryingLoad={isLoading}
        car={car}
        status={status}
        zoom={zoom}
        aumento={aumento}
        hintIndex={hintIndex}
        totalHints={totalHints}
        guesses={guesses}
        pendingGuess={pendingGuess}
        justRevealedIndex={justRevealedIndex}
        attempts={attempts}
        maxAttempts={maxAttempts}
        tolerance={2}
        isSubmitting={isSubmitting}
        submitGuess={submitGuess}
        streak={streak}
        rank={rank}
        // La faja de clasificación necesita distinguir "aún no sé tu puesto" de
        // "no tienes puesto": sin esto, un jugador rankeado veía medio segundo
        // la invitación de «gana hoy y entras en la tabla» antes de que llegara
        // su cifra — mentira y salto de altura. `checkingProfile` nace en true,
        // así que el primer paint ya cae del lado prudente.
        rankCargando={checkingProfile}
        user={user}
        // Al ganar, el EndScreen ofrece elegir firma si aún no la tiene: es el
        // único momento en que el nick le sirve para algo inmediato (su
        // resultado entra en la tabla de hoy).
        necesitaNick={necesitaNick}
        onOpenNickname={openNickname}
        repescaAlert={repescaAlert}
        shareText={buildShareText(streak)}
        score={score}
        revealReady={revealReady}
        onRevealLoad={handleRevealLoad}
        onOpenMenu={openMenu}
        onOpenLogin={openLogin}
        onOpenRanking={openRanking}
        onOpenGarage={openGarage}
        onOpenProfile={openProfile}
        onOpenHowTo={openHowTo}
        howtoPulse={howtoPulse}
      />


      <LoginModal
        open={activeModal === "login"}
        // El botón de cerrar y el backdrop pasan su evento de click, que no
        // trae `exito`: solo lo trae el camino de verificación correcta. Sin
        // esa distinción, cada registro conseguido se contaría ADEMÁS como un
        // abandono y la métrica diría lo contrario de lo que pasa.
        onClose={(res) => {
          if (!res?.exito) track("login_dismiss", { surface: loginSurface });
          setAvisoLogin(null);
          setRecuperandoClave(false);
          closeModal();
        }}
        aviso={avisoLogin}
        recuperandoClave={recuperandoClave}
        // Si el jugador viene de un CTA de conversión («Guardar resultado»,
        // «No pierdas tu racha», Archivo, Clasificación, faldón o menú) abrimos
        // directamente en «Crear cuenta» para ahorrarle un clic y evitar errores
        // de credenciales al intentar entrar sin cuenta.
        modoInicial={
          avisoLogin !== "identidad-ocupada" &&
          ["endscreen", "garage", "ranking", "faldon", "sumario"].includes(loginSurface)
            ? "registro"
            : "entrar"
        }
        // Solo intentamos linkIdentity si el anónimo tiene racha real (> 0):
        // sin racha que proteger, entrar directo por signInWithOAuth evita el
        // doble login con Google a cualquier jugador que ya tenga cuenta.
        vincularAnonimo={streak > 0}
      />

      {/* Modales lazy: solo se montan tras su primera apertura (mounted.*) y,
          una vez montados, permanecen para conservar la animación de salida.
          Cada uno lleva su PROPIO <Suspense> a propósito (no uno compartido):
          si un modal lazy aún no tiene su chunk en caché, suspende mientras
          descarga. Con un Suspense compartido, esa suspensión reemplazaba por
          `fallback={null}` a TODOS los modales del boundary —incluido el
          Perfil, que estuviera a media animación de salida—. Al arrancar ese
          modal del árbol en pleno exit, framer-motion (AnimatePresence) perdía
          el control de la salida y dejaba su backdrop `bg-black/85` colgado y
          opaco encima de todo, capturando los clics → la página parecía
          congelada y había que recargar. El caso típico es cualquier salto de
          un modal a otro: abrir la Clasificación desde el Perfil, por ejemplo,
          cierra el Perfil y monta un chunk lazy a la vez.
          Aislando el Suspense por modal, la suspensión de uno nunca desmonta a
          otro: el que se va completa su salida limpiamente. */}
      {mounted.ranking && (
        <Suspense fallback={<VeloDeEspera className="modal-scrim fixed inset-0 z-hoja" onClose={closeModal} />}>
          <Ranking
            open={activeModal === "ranking"}
            onClose={closeModal}
            user={user}
            // El puesto con su movimiento del día: lo dice el apunte de tu fila
            // («Subes 4 puestos · a 3 puntos del 17º»).
            rank={rank}
            onOpenLogin={openLogin}
            // Lo que el anónimo ya ganó hoy y aún no cuenta: es el motivo para
            // entrar que la clasificación puede dar con su número (P27).
            puntosHoy={
              status === "won"
                ? (score?.totalPoints ?? puntuacionDelDia(attempts, streak)?.totalPoints ?? 0)
                : 0
            }
            // Aquí es donde el nick significa algo: sin firma no se sale en la
            // tabla. Se ofrece dentro del ranking, no como puerta para entrar.
            necesitaNick={necesitaNick}
            onOpenNickname={() => openNickname("ranking")}
          />
        </Suspense>
      )}

      {mounted.garage && (
        <Suspense fallback={<VeloDeEspera className="scrim-flat fixed inset-0 z-hoja" onClose={closeModal} />}>
          <Garage
            open={activeModal === "garage"}
            onClose={closeModal}
            user={user}
            onOpenLogin={openLogin}
          />
        </Suspense>
      )}

      {mounted.profile && (
        <Suspense fallback={null}>
          <MyStats
            open={activeModal === "profile"}
            onClose={closeModal}
            onSignedOut={handleSignedOut}
            onOpenLogin={openLogin}
            onOpenGarage={openGarage}
            onOpenRanking={openRanking}
            // El candado junto al nick pasa a ser un botón: ya se puede cambiar.
            onOpenNickname={() => openNickname("profile")}
            onOpenContacto={openContacto}
          />
        </Suspense>
      )}

      {mounted.nickname && (
        <Suspense fallback={null}>
          <NicknameModal
            open={activeModal === "nickname"}
            valorActual={profile?.display_name ?? null}
            onClose={closeModal}
            onSaved={(nextProfile) => {
              setProfile(nextProfile);
              // Devolvemos al jugador de donde venía (la clasificación, casi
              // siempre): guardó la firma PARA ver algo, no por el gusto de
              // rellenar un formulario.
              if (nickVolverA) {
                const destino = nickVolverA;
                setNickVolverA(null);
                openModal(destino);
              } else {
                setActiveModal(null);
              }
            }}
          />
        </Suspense>
      )}

      {mounted.contacto && (
        <Suspense fallback={null}>
          <ContactoModal
            open={activeModal === "contacto"}
            onClose={closeModal}
            user={user}
          />
        </Suspense>
      )}

      {mounted.howto && (
        <Suspense fallback={null}>
          <HowToPlayModal open={activeModal === "howto"} onClose={closeModal} />
        </Suspense>
      )}

      {/* EL SUMARIO. Las secciones que ofrece son los MISMOS modales de este
          slot, así que abrir una desde dentro no necesita cerrarlo antes:
          `activeModal` cambia y ModalShell se encarga de su animación de salida
          mientras entra la siguiente. */}
      {mounted.menu && (
        <Suspense fallback={<VeloDeEspera className="modal-scrim fixed inset-0 z-hoja" onClose={closeModal} />}>
          <SumarioModal
            open={activeModal === "menu"}
            onClose={closeModal}
            user={user}
            rank={rank}
            rankCargando={checkingProfile}
            streak={streak}
            repescaAlert={repescaAlert}
            onOpenGarage={openGarage}
            onOpenRanking={openRanking}
            onOpenProfile={openProfile}
            onOpenLogin={openLogin}
            onOpenHowTo={openHowTo}
          />
        </Suspense>
      )}

      {compensacion && (
        <Suspense fallback={null}>
          <CompensacionAviso datos={compensacion} onClose={cerrarCompensacion} />
        </Suspense>
      )}

      {/* Day rollover: no dismissable por backdrop ni por ESC. Lo único
          que puede hacer el usuario es recargar la página. Si dejamos
          cerrar el modal, seguiría jugando con el coche de ayer y todos
          los intentos darían respuesta inconsistente. */}
      <ModalShell
        open={staleDay}
        onClose={() => {}}
        dismissOnBackdrop={false}
        backdropClassName="modal-scrim fixed inset-0 z-dialogo-sobre flex items-center justify-center p-4"
        panelClassName="modal-panel-flat relative w-full max-w-sm p-6"
      >
        {/* Sello de "edición caducada", esquina superior derecha. Sustituye al
            emoji 🚗 dentro de un disco de acento que había aquí: era el único
            modal que no llegó a migrar al sistema pm-, así que arrastraba a la
            vez el emoji (que cada SO dibuja a su manera y a su tamaño) y el
            lenguaje del tema neón anterior. El sello dice lo mismo sin dibujar
            un coche, y `sellar` le da el golpe de muñeca al estampar. */}
        <div className="absolute -top-2 right-4 animate-sellar">
          <span className="pm-sello" aria-hidden="true">
            {t("app.dayRolloverStamp")}
          </span>
        </div>

        <p className="pm-kicker">{t("app.dayRolloverKicker")}</p>
        <h2 className="pm-title mt-1.5">{t("app.dayRolloverTitle")}</h2>
        {/* «Recarga la página» no existe dentro del APK: ahí no hay página que
            recargar, hay una app abierta. El gesto es el mismo (el WebView se
            recarga igual) pero el nombre tiene que ser el de la app. */}
        <p className="pm-body mt-2.5">
          {esApp() ? t("app.dayRolloverBodyApp") : t("app.dayRolloverBody")}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="pm-btn mt-6"
        >
          {esApp() ? t("app.dayRolloverButtonApp") : t("app.dayRolloverButton")}
        </button>
      </ModalShell>
    </div>
  );
}

// ── EL VELO MIENTRAS BAJA EL CHUNK ───────────────────────────────────────────
// Los modales son `React.lazy`, así que la PRIMERA vez que se pulsan hay que
// descargar su código. Con `fallback={null}` eso se veía así: tocas GARAJE y no
// pasa absolutamente nada durante lo que tarde la red. En una pantalla táctil
// —donde el resaltado del sistema está apagado (regla 23)— un toque que no
// produce NADA no se lee como «espera», se lee como «no me ha cogido», y el
// jugador vuelve a tocar.
//
// Esto es lo mínimo que hace falta para que el toque exista: el mismo velo que
// pondrá el modal, puesto ya. Cuando el chunk llega, el modal monta encima con
// su propio velo y la transición es continua — el fondo ya estaba apagado.
//
// Y SE PUEDE CERRAR, que no es un detalle: si el chunk NO llega (se cae la red a
// media descarga) Suspense no resuelve nunca y un velo sin salida dejaría la app
// secuestrada. Tocándolo se vuelve al juego, igual que en cualquier otro velo.
function VeloDeEspera({ className, onClose }) {
  return <div className={className} onClick={onClose} aria-hidden="true" />;
}

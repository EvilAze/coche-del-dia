// src/lib/auth.js
// Helpers de autenticación unificados web/nativo.
//
// DOS PUERTAS:
//   1. Correo y contraseña (principal, en web Y en Android): registro estándar
//      con entrada inmediata sin código de 6 cifras, casilla «Recordarme» y
//      recuperación de contraseña por enlace.
//   2. Google (secundaria): en Android usa el selector nativo (`nativeAuth.js`
//      → `signInWithIdToken`); en web usa Google Identity Services (`idToken`
//      directo sin pasar por `*.supabase.co`) con respaldo a `signInWithOAuth`.

import { Capacitor } from "@capacitor/core";
import { supabase } from "../supabaseClient";
import { nativeGoogleSignIn, nativeSignOut } from "./nativeAuth";
import { getRecordarSesion, setRecordarSesion } from "./authStorage";

export { getRecordarSesion, setRecordarSesion };

/**
 * ¿Es este usuario una CUENTA REAL (no una sesión anónima)?
 *
 * Regla central del modelo de sesión, y por eso vive aquí y la usan por igual
 * useAuthSession y useGame. Desde que existen las sesiones anónimas de Supabase,
 * "tener sesión" y "tener cuenta" dejaron de ser lo mismo: un jugador anónimo
 * tiene JWT, rol `authenticated` y fila en auth.users, pero NO es un usuario
 * registrado a efectos de la interfaz.
 */
export function esCuentaReal(user) {
  return Boolean(user) && user.is_anonymous !== true;
}

/**
 * Crea la sesión anónima si aún no hay ninguna. Devuelve la sesión vigente, o
 * null si no se pudo (que es un final perfectamente válido, ver abajo).
 *
 * CUÁNDO se llama: al enviar el PRIMER intento, no al cargar la página.
 */
export async function asegurarSesionAnonima() {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session) return data.session;

    const { data: nueva, error } = await supabase.auth.signInAnonymously();
    if (error) {
      console.warn("[auth] sesión anónima no disponible:", error.message);
      return null;
    }
    return nueva?.session ?? null;
  } catch (err) {
    console.warn("[auth] sesión anónima falló:", err?.message || err);
    return null;
  }
}

/**
 * Id de la sesión anónima vigente, o null si no hay o no es anónima.
 */
async function idAnonimoVigente() {
  try {
    const { data } = await supabase.auth.getSession();
    const u = data?.session?.user;
    return u && u.is_anonymous === true ? u.id : null;
  } catch {
    return null;
  }
}

// ── La nota que sobrevive al redirect ──────────────────────────────────────
// Cuando en web caemos al respaldo OAuth (redirect), entrar con Google se lleva
// la página entera a otro dominio y la trae de vuelta recargada. Sin esta nota
// en sessionStorage, `login_success` no sabría distinguir una vuelta de login
// de alguien que ya venía logueado.
const CLAVE_LOGIN = "ccd_login_en_curso";

/** Apunta que ESTA pestaña se va a un redirect de login. @param {string|null} anonId */
export function marcarLoginEnCurso(method, anonId) {
  try {
    sessionStorage.setItem(CLAVE_LOGIN, JSON.stringify({ method, anonId: anonId ?? null }));
  } catch {
    // Sin sessionStorage (modo privado, sandbox) solo se pierde la métrica.
  }
}

/** Lee la nota y LA CONSUME. Devuelve null si no había, o si estaba corrupta. */
export function leerLoginEnCurso() {
  try {
    const raw = sessionStorage.getItem(CLAVE_LOGIN);
    if (!raw) return null;
    sessionStorage.removeItem(CLAVE_LOGIN);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * A dónde vuelve el enlace de recuperación de contraseña: a la PORTADA, no a
 * la ruta actual. Sin `window` (tests en node) devuelve undefined para que
 * Supabase use el Site URL del proyecto.
 */
function destinoDelEnlace() {
  return typeof window === "undefined" ? undefined : window.location.origin;
}

/**
 * Detecta si un error de Supabase indica que el correo ya tiene cuenta.
 * Comparación laxa porque GoTrue cambia el texto exacto entre versiones y
 * entre `signUp` y `updateUser`.
 */
function esErrorCorreoOcupado(error) {
  const msg = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return (
    msg.includes("already") ||
    msg.includes("registered") ||
    msg.includes("exists") ||
    msg.includes("email_exists") ||
    msg.includes("taken")
  );
}

/**
 * Entrar con Google usando un `idToken` obtenido directamente de Google
 * (Google Identity Services en web o plugin nativo en Android).
 * Evita pasar por el dominio `*.supabase.co`.
 */
export async function signInWithGoogleIdToken(idToken, { recordar = true } = {}) {
  setRecordarSesion(recordar);
  return supabase.auth.signInWithIdToken({
    provider: "google",
    token: idToken,
  });
}

/**
 * Entrar con Google (nativo en Android; respaldo OAuth redirect en web cuando
 * GIS no está disponible o no hay `VITE_GOOGLE_WEB_CLIENT_ID`).
 */
export async function signInWithGoogle({ vincular = true, recordar = true } = {}) {
  setRecordarSesion(recordar);

  if (Capacitor.isNativePlatform()) {
    return nativeGoogleSignIn();
  }

  const anonId = await idAnonimoVigente();
  marcarLoginEnCurso("google", anonId);

  if (vincular && anonId) {
    const res = await supabase.auth.linkIdentity({ provider: "google" });
    if (!res?.error) return res;
    console.warn("[auth] linkIdentity rechazado antes de redirigir:", res.error.message);
  }

  return supabase.auth.signInWithOAuth({ provider: "google" });
}

/**
 * ¿Está disponible el acceso con correo y contraseña?
 * Siempre true: funciona tanto en web como en la app Android (ya no depende de
 * enlaces mágicos que abran el navegador fuera del WebView ni de envío de
 * correos en cada alta/acceso).
 */
export function emailLoginDisponible() {
  return true;
}

/**
 * Crear cuenta con correo y contraseña (entrada inmediata sin código).
 *
 * Si hay una sesión anónima vigente, convierte ESA misma cuenta mediante
 * `updateUser({ email, password })` para conservar `user.id`, racha,
 * estadísticas y Archivo. Si no la hay, crea cuenta nueva con `signUp`.
 *
 * Nota de configuración en Supabase: para entrada al instante sin confirmación
 * por correo, «Confirm email» (Auth → Providers → Email) debe estar desactivado.
 * Si estuviera activado, devolvemos `requiereConfirmacion: true` para que la UI
 * informe con honestidad en vez de fingir que ya está dentro (regla 21).
 */
export async function registrarConCorreo(email, password, { recordar = true } = {}) {
  setRecordarSesion(recordar);
  const redirect = destinoDelEnlace();

  if (await idAnonimoVigente()) {
    const res = await supabase.auth.updateUser(
      { email, password },
      { emailRedirectTo: redirect }
    );
    if (res?.error) {
      return {
        data: null,
        error: res.error,
        correoOcupado: esErrorCorreoOcupado(res.error),
        requiereConfirmacion: false,
      };
    }
    const usuario = res?.data?.user ?? null;
    // Con «Confirm email» activado en Supabase, el usuario sigue siendo
    // anónimo hasta confirmar (el correo queda pendiente en `new_email`).
    const requiereConfirmacion = Boolean(usuario && !esCuentaReal(usuario));
    return {
      data: res?.data ?? null,
      error: null,
      correoOcupado: false,
      requiereConfirmacion,
    };
  }

  const res = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: redirect },
  });
  if (res?.error) {
    return {
      data: null,
      error: res.error,
      correoOcupado: esErrorCorreoOcupado(res.error),
      requiereConfirmacion: false,
    };
  }

  // Con confirmación activada, Supabase devuelve `identities: []` sin error
  // cuando el correo ya existía (anti-enumeración). Lo tratamos como ocupado.
  const identities = res?.data?.user?.identities;
  if (Array.isArray(identities) && identities.length === 0) {
    return {
      data: null,
      error: { message: "User already registered" },
      correoOcupado: true,
      requiereConfirmacion: false,
    };
  }

  const requiereConfirmacion = Boolean(res?.data?.user && !res?.data?.session);
  return {
    data: res?.data ?? null,
    error: null,
    correoOcupado: false,
    requiereConfirmacion,
  };
}

/**
 * Reenvía el correo de confirmación tras un registro pendiente.
 * Usa `email_change` si la cuenta nació vinculando una sesión anónima, o
 * `signup` si fue un alta nueva.
 */
export async function reenviarConfirmacion(email) {
  const tipo = (await idAnonimoVigente()) ? "email_change" : "signup";
  return supabase.auth.resend({
    type: tipo,
    email,
    options: { emailRedirectTo: destinoDelEnlace() },
  });
}

/**
 * Iniciar sesión con correo y contraseña.
 */
export async function entrarConCorreo(email, password, { recordar = true } = {}) {
  setRecordarSesion(recordar);
  return supabase.auth.signInWithPassword({ email, password });
}

/**
 * Envía el correo de recuperación de contraseña.
 */
export async function pedirRecuperacion(email) {
  return supabase.auth.resetPasswordForEmail(email, {
    redirectTo: destinoDelEnlace(),
  });
}

/**
 * Guarda la nueva contraseña tras volver de un enlace de recuperación.
 */
export async function actualizarContrasena(password) {
  return supabase.auth.updateUser({ password });
}

function tieneTokenEn(storage) {
  if (!storage) return false;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith("sb-") && key.endsWith("-auth-token")) {
      const val = storage.getItem(key);
      if (val && val !== "null" && val !== '""') return true;
    }
  }
  return false;
}

/**
 * ¿Hay sesión de Supabase en localStorage o sessionStorage? Lectura SÍNCRONA
 * para decisiones de layout en el primer render.
 */
export function haySesionLocal() {
  if (typeof window === "undefined") return false;
  try {
    return tieneTokenEn(window.localStorage) || tieneTokenEn(window.sessionStorage);
  } catch {
    return false;
  }
}

export async function signOut() {
  const result = await supabase.auth.signOut();
  if (Capacitor.isNativePlatform()) {
    await nativeSignOut();
  }
  return result;
}

// src/lib/googleWebAuth.js
// Google Identity Services (GIS) en web para evitar el redirect a *.supabase.co.
//
// POR QUÉ EXISTE: con `signInWithOAuth({ provider: "google" })` el navegador
// pasa por el dominio del proyecto en Supabase (`xxxxx.supabase.co`), y la
// pantalla de Google enseña ese dominio ajeno en lugar de cochedeldia.com. Eso
// genera desconfianza justo en el momento de entrar.
//
// Con GIS el flujo ocurre directamente con Google (popup / FedCM en
// accounts.google.com), devuelve un `idToken` JWT y lo canjeamos en Supabase
// con `signInWithIdToken` — el mismo mecanismo que ya usa Android nativo en
// `lib/nativeAuth.js`. Si el script no carga (bloqueador, sin red) o falta
// `VITE_GOOGLE_WEB_CLIENT_ID`, LoginModal cae limpiamente al botón estándar.

import { Capacitor } from "@capacitor/core";

const GIS_SRC = "https://accounts.google.com/gsi/client";
const GIS_TIMEOUT_MS = 5000;

let promesaCarga = null;

export function getGoogleWebClientId() {
  return (import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID || "").trim();
}

export function googleWebDirectoDisponible() {
  if (Capacitor.isNativePlatform()) return false;
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  return Boolean(getGoogleWebClientId());
}

/**
 * Carga perezosamente el script de Google Identity Services. Se inyecta solo
 * cuando el usuario abre el modal de acceso en web, nunca en la carga inicial
 * de la portada (regla 9: no degradar ni engordar la home).
 */
export function cargarGoogleGis() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Sin entorno DOM"));
  }
  if (window.google?.accounts?.id) {
    return Promise.resolve(window.google.accounts.id);
  }
  if (promesaCarga) return promesaCarga;

  promesaCarga = new Promise((resolve, reject) => {
    let terminado = false;
    const finalizar = (fn, valor) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(temporizador);
      fn(valor);
    };

    const temporizador = setTimeout(() => {
      promesaCarga = null;
      finalizar(reject, new Error("Timeout cargando Google Identity Services"));
    }, GIS_TIMEOUT_MS);

    let script = document.querySelector(`script[src="${GIS_SRC}"]`);
    if (!script) {
      script = document.createElement("script");
      script.src = GIS_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }

    script.addEventListener(
      "load",
      () => {
        if (window.google?.accounts?.id) {
          finalizar(resolve, window.google.accounts.id);
        } else {
          promesaCarga = null;
          finalizar(reject, new Error("GIS cargó sin google.accounts.id"));
        }
      },
      { once: true }
    );

    script.addEventListener(
      "error",
      () => {
        promesaCarga = null;
        finalizar(reject, new Error("Error cargando Google Identity Services"));
      },
      { once: true }
    );
  });

  return promesaCarga;
}

/**
 * Inicializa GIS y pinta el botón oficial de Google dentro de `contenedor`.
 * Devuelve `true` si se montó correctamente o `false` si hubo que caer al
 * respaldo (bloqueador, fallo de red, sin clientId).
 */
export async function montarBotonGoogleWeb(
  contenedor,
  { onCredential, dark = false, locale = "es" } = {}
) {
  const clientId = getGoogleWebClientId();
  if (!contenedor || !clientId || Capacitor.isNativePlatform()) return false;

  try {
    const gis = await cargarGoogleGis();
    gis.initialize({
      client_id: clientId,
      callback: (response) => {
        if (response?.credential) onCredential?.(response.credential);
      },
      auto_select: false,
      itp_support: true,
    });

    // GIS exige un ancho numérico en px (entre 200 y 400). Medimos el hueco
    // real del diálogo para que el botón ocupe el mismo ancho que el formulario.
    const ancho = Math.min(
      400,
      Math.max(220, Math.floor(contenedor.clientWidth || 320))
    );
    contenedor.innerHTML = "";
    gis.renderButton(contenedor, {
      type: "standard",
      theme: dark ? "filled_black" : "outline",
      size: "large",
      text: "continue_with",
      shape: "rectangular",
      locale,
      width: ancho,
    });
    return true;
  } catch (err) {
    console.warn("[googleWebAuth] GIS no disponible, usando respaldo:", err?.message || err);
    return false;
  }
}

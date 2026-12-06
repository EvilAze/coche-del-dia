// src/lib/authStorage.js
// Adaptador de almacenamiento para la sesión de Supabase que soporta la casilla
// «Recordarme».
//
// POR QUÉ UN ADAPTADOR Y NO DOS CLIENTES: Supabase guarda el token en el
// storage que recibe `createClient`. Si el jugador deja marcada «Recordarme»
// (el valor por defecto en un juego diario), el token vive en localStorage y
// sobrevive al cierre del navegador. Si la desmarca, vive en sessionStorage y
// muere al cerrar la pestaña o el navegador — sin tener que recrear el cliente
// ni romper sesiones que ya existían en localStorage.

const CLAVE_PREFERENCIA = "ccd_recordar_sesion";

let recordarMemoria = true;

function storageSeguro(tipo) {
  try {
    if (typeof window === "undefined") return null;
    return window[tipo] ?? null;
  } catch {
    return null;
  }
}

export function getRecordarSesion() {
  const ls = storageSeguro("localStorage");
  if (!ls) return recordarMemoria;
  try {
    const val = ls.getItem(CLAVE_PREFERENCIA);
    if (val === "0") return false;
    if (val === "1") return true;
    return recordarMemoria;
  } catch {
    return recordarMemoria;
  }
}

export function setRecordarSesion(recordar) {
  const valor = Boolean(recordar);
  recordarMemoria = valor;
  const ls = storageSeguro("localStorage");
  if (!ls) return;
  try {
    ls.setItem(CLAVE_PREFERENCIA, valor ? "1" : "0");
  } catch {
    // En modo privado sin escritura nos quedamos con `recordarMemoria`.
  }
}

export const authStorage = {
  getItem(key) {
    const ls = storageSeguro("localStorage");
    const ss = storageSeguro("sessionStorage");
    try {
      const enLocal = ls?.getItem(key);
      if (enLocal !== null && enLocal !== undefined) return enLocal;
    } catch {
      /* noop */
    }
    try {
      const enSesion = ss?.getItem(key);
      if (enSesion !== null && enSesion !== undefined) return enSesion;
    } catch {
      /* noop */
    }
    return null;
  },

  setItem(key, value) {
    const ls = storageSeguro("localStorage");
    const ss = storageSeguro("sessionStorage");
    const recordar = getRecordarSesion();
    const destino = recordar ? ls : ss;
    const otro = recordar ? ss : ls;
    try {
      destino?.setItem(key, value);
    } catch {
      // Si falla el destino preferido (p. ej. cuota o modo privado), intentamos el otro.
      try {
        otro?.setItem(key, value);
      } catch {
        /* noop */
      }
      return;
    }
    try {
      otro?.removeItem(key);
    } catch {
      /* noop */
    }
  },

  removeItem(key) {
    const ls = storageSeguro("localStorage");
    const ss = storageSeguro("sessionStorage");
    try {
      ls?.removeItem(key);
    } catch {
      /* noop */
    }
    try {
      ss?.removeItem(key);
    } catch {
      /* noop */
    }
  },
};

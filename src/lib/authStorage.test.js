// src/lib/authStorage.test.js
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

function crearStorage() {
  const store = {};
  return {
    store,
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
}

describe("authStorage (Recordarme)", () => {
  let ls;
  let ss;

  beforeEach(() => {
    vi.resetModules();
    ls = crearStorage();
    ss = crearStorage();
    vi.stubGlobal("window", { localStorage: ls, sessionStorage: ss });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("por defecto recuerda la sesión y escribe en localStorage", async () => {
    const { authStorage, getRecordarSesion } = await import("./authStorage");
    expect(getRecordarSesion()).toBe(true);
    authStorage.setItem("sb-demo-auth-token", "tok1");
    expect(ls.store["sb-demo-auth-token"]).toBe("tok1");
    expect(ss.store["sb-demo-auth-token"]).toBeUndefined();
    expect(authStorage.getItem("sb-demo-auth-token")).toBe("tok1");
  });

  it("con Recordarme desmarcado escribe en sessionStorage y limpia localStorage", async () => {
    const { authStorage, setRecordarSesion, getRecordarSesion } = await import("./authStorage");
    authStorage.setItem("sb-demo-auth-token", "viejo");
    setRecordarSesion(false);
    expect(getRecordarSesion()).toBe(false);

    authStorage.setItem("sb-demo-auth-token", "temporal");
    expect(ss.store["sb-demo-auth-token"]).toBe("temporal");
    expect(ls.store["sb-demo-auth-token"]).toBeUndefined();
    expect(authStorage.getItem("sb-demo-auth-token")).toBe("temporal");
  });

  it("removeItem borra en ambos almacenes", async () => {
    const { authStorage } = await import("./authStorage");
    ls.store["sb-demo-auth-token"] = "a";
    ss.store["sb-demo-auth-token"] = "b";
    authStorage.removeItem("sb-demo-auth-token");
    expect(ls.store["sb-demo-auth-token"]).toBeUndefined();
    expect(ss.store["sb-demo-auth-token"]).toBeUndefined();
  });
});

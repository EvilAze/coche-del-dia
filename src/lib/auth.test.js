// src/lib/auth.test.js
import { describe, it, expect, vi, beforeEach } from "vitest";

// Patrón del repo: vi.doMock + vi.resetModules + await import (entorno node).
// `sesion`: null (sin sesión) | "anon" | "real".
function setup({ isNative = false, sesion = null, linkFalla = false } = {}) {
  const signInWithOAuth = vi.fn().mockResolvedValue({ data: {}, error: null });
  const signInWithIdToken = vi.fn().mockResolvedValue({ data: { session: {} }, error: null });
  const signInWithPassword = vi.fn().mockResolvedValue({ data: { session: {} }, error: null });
  const signUp = vi.fn().mockResolvedValue({
    data: { user: { id: "u2", identities: [{}] }, session: { access_token: "jwt" } },
    error: null,
  });
  const resetPasswordForEmail = vi.fn().mockResolvedValue({ data: {}, error: null });
  const resend = vi.fn().mockResolvedValue({ data: {}, error: null });
  const signOutSb = vi.fn().mockResolvedValue({ error: null });
  const nativeGoogleSignIn = vi.fn().mockResolvedValue({ data: {}, error: null });
  const nativeSignOut = vi.fn().mockResolvedValue();
  const setRecordarSesion = vi.fn();
  const getRecordarSesion = vi.fn(() => true);

  const sesionObj =
    sesion === null
      ? null
      : { access_token: "jwt", user: { id: "u1", is_anonymous: sesion === "anon" } };

  const getSession = vi.fn().mockResolvedValue({ data: { session: sesionObj } });
  const signInAnonymously = vi
    .fn()
    .mockResolvedValue({ data: { session: { access_token: "jwt-anon" } }, error: null });
  const linkIdentity = vi.fn().mockResolvedValue(
    linkFalla ? { error: { message: "manual linking disabled" } } : { data: {}, error: null }
  );
  const updateUser = vi.fn().mockResolvedValue(
    linkFalla
      ? { data: null, error: { message: "A user with this email address has already been registered" } }
      : { data: { user: { id: "u1", is_anonymous: false } }, error: null }
  );

  vi.doMock("@capacitor/core", () => ({
    Capacitor: { isNativePlatform: () => isNative },
  }));
  vi.doMock("../supabaseClient", () => ({
    supabase: {
      auth: {
        signInWithOAuth,
        signInWithIdToken,
        signInWithPassword,
        signUp,
        resetPasswordForEmail,
        resend,
        signOut: signOutSb,
        getSession,
        signInAnonymously,
        linkIdentity,
        updateUser,
      },
    },
  }));
  vi.doMock("./nativeAuth", () => ({ nativeGoogleSignIn, nativeSignOut }));
  vi.doMock("./authStorage", () => ({ getRecordarSesion, setRecordarSesion }));

  return {
    signInWithOAuth,
    signInWithIdToken,
    signInWithPassword,
    signUp,
    resetPasswordForEmail,
    resend,
    signOutSb,
    nativeGoogleSignIn,
    nativeSignOut,
    getSession,
    signInAnonymously,
    linkIdentity,
    updateUser,
    setRecordarSesion,
  };
}

describe("auth helpers", () => {
  beforeEach(() => vi.resetModules());

  it("web: signInWithGoogle usa signInWithOAuth como respaldo y aplica recordar", async () => {
    const m = setup({ isNative: false });
    const { signInWithGoogle } = await import("./auth");
    await signInWithGoogle({ recordar: false });
    expect(m.setRecordarSesion).toHaveBeenCalledWith(false);
    expect(m.signInWithOAuth).toHaveBeenCalledWith({ provider: "google" });
    expect(m.nativeGoogleSignIn).not.toHaveBeenCalled();
  });

  it("web GIS: signInWithGoogleIdToken canjea el idToken directo en Supabase", async () => {
    const m = setup({ isNative: false });
    const { signInWithGoogleIdToken } = await import("./auth");
    await signInWithGoogleIdToken("jwt-google-123", { recordar: false });
    expect(m.setRecordarSesion).toHaveBeenCalledWith(false);
    expect(m.signInWithIdToken).toHaveBeenCalledWith({
      provider: "google",
      token: "jwt-google-123",
    });
  });

  it("nativo: signInWithGoogle usa el flujo nativo", async () => {
    const m = setup({ isNative: true });
    const { signInWithGoogle } = await import("./auth");
    await signInWithGoogle();
    expect(m.nativeGoogleSignIn).toHaveBeenCalledTimes(1);
    expect(m.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("web: signOut solo cierra la sesión Supabase", async () => {
    const m = setup({ isNative: false });
    const { signOut } = await import("./auth");
    await signOut();
    expect(m.signOutSb).toHaveBeenCalledTimes(1);
    expect(m.nativeSignOut).not.toHaveBeenCalled();
  });

  it("nativo: signOut cierra Supabase y además el plugin", async () => {
    const m = setup({ isNative: true });
    const { signOut } = await import("./auth");
    await signOut();
    expect(m.signOutSb).toHaveBeenCalledTimes(1);
    expect(m.nativeSignOut).toHaveBeenCalledTimes(1);
  });

  it("emailLoginDisponible está activo tanto en web como en nativo", async () => {
    setup({ isNative: false });
    expect((await import("./auth")).emailLoginDisponible()).toBe(true);
    vi.resetModules();
    setup({ isNative: true });
    expect((await import("./auth")).emailLoginDisponible()).toBe(true);
  });

  // ── Registro e inicio de sesión estándar (correo + contraseña) ──────────
  describe("correo y contraseña", () => {
    it("entrarConCorreo llama a signInWithPassword y guarda preferencia recordar", async () => {
      const m = setup();
      const { entrarConCorreo } = await import("./auth");
      await entrarConCorreo("piloto@ejemplo.com", "secreto123", { recordar: false });
      expect(m.setRecordarSesion).toHaveBeenCalledWith(false);
      expect(m.signInWithPassword).toHaveBeenCalledWith({
        email: "piloto@ejemplo.com",
        password: "secreto123",
      });
    });

    it("registrarConCorreo sin sesión anónima llama a signUp y entra al instante", async () => {
      const m = setup({ sesion: null });
      const { registrarConCorreo } = await import("./auth");
      const res = await registrarConCorreo("piloto@ejemplo.com", "secreto123", { recordar: true });
      expect(m.setRecordarSesion).toHaveBeenCalledWith(true);
      expect(m.signUp).toHaveBeenCalledWith({
        email: "piloto@ejemplo.com",
        password: "secreto123",
        options: { emailRedirectTo: undefined },
      });
      expect(m.updateUser).not.toHaveBeenCalled();
      expect(res.error).toBeNull();
      expect(res.correoOcupado).toBe(false);
      expect(res.requiereConfirmacion).toBe(false);
    });

    it("registrarConCorreo con sesión anónima vincula con updateUser para conservar la racha", async () => {
      const m = setup({ sesion: "anon" });
      const { registrarConCorreo } = await import("./auth");
      const res = await registrarConCorreo("piloto@ejemplo.com", "secreto123");
      expect(m.updateUser).toHaveBeenCalledWith(
        { email: "piloto@ejemplo.com", password: "secreto123" },
        { emailRedirectTo: undefined }
      );
      expect(m.signUp).not.toHaveBeenCalled();
      expect(res.error).toBeNull();
      expect(res.correoOcupado).toBe(false);
      expect(res.requiereConfirmacion).toBe(false);
    });

    it("registrarConCorreo detecta correo ya registrado al vincular anónimo", async () => {
      setup({ sesion: "anon", linkFalla: true });
      const { registrarConCorreo } = await import("./auth");
      const res = await registrarConCorreo("piloto@ejemplo.com", "secreto123");
      expect(res.correoOcupado).toBe(true);
      expect(res.error).toBeTruthy();
    });

    it("registrarConCorreo detecta correo ya registrado en signUp (identities vacío)", async () => {
      const m = setup({ sesion: null });
      m.signUp.mockResolvedValueOnce({
        data: { user: { id: "u2", identities: [] }, session: null },
        error: null,
      });
      const { registrarConCorreo } = await import("./auth");
      const res = await registrarConCorreo("piloto@ejemplo.com", "secreto123");
      expect(res.correoOcupado).toBe(true);
    });

    it("registrarConCorreo informa si Supabase aún exige confirmación por correo", async () => {
      const m = setup({ sesion: null });
      m.signUp.mockResolvedValueOnce({
        data: { user: { id: "u2", identities: [{}] }, session: null },
        error: null,
      });
      const { registrarConCorreo } = await import("./auth");
      const res = await registrarConCorreo("piloto@ejemplo.com", "secreto123");
      expect(res.error).toBeNull();
      expect(res.requiereConfirmacion).toBe(true);
    });

    it("pedirRecuperacion envía redirectTo a la portada", async () => {
      const m = setup();
      vi.stubGlobal("window", { location: { origin: "https://cochedeldia.com" } });
      const { pedirRecuperacion } = await import("./auth");
      await pedirRecuperacion("piloto@ejemplo.com");
      expect(m.resetPasswordForEmail).toHaveBeenCalledWith("piloto@ejemplo.com", {
        redirectTo: "https://cochedeldia.com",
      });
      vi.unstubAllGlobals();
    });

    it("actualizarContrasena llama a updateUser con la nueva clave", async () => {
      const m = setup();
      const { actualizarContrasena } = await import("./auth");
      await actualizarContrasena("nuevaClave123");
      expect(m.updateUser).toHaveBeenCalledWith({ password: "nuevaClave123" });
    });

    it("reenviarConfirmacion usa 'signup' sin anónimo y 'email_change' con anónimo", async () => {
      const m1 = setup({ sesion: null });
      await (await import("./auth")).reenviarConfirmacion("piloto@ejemplo.com");
      expect(m1.resend).toHaveBeenCalledWith({
        type: "signup",
        email: "piloto@ejemplo.com",
        options: { emailRedirectTo: undefined },
      });

      vi.resetModules();
      const m2 = setup({ sesion: "anon" });
      await (await import("./auth")).reenviarConfirmacion("piloto@ejemplo.com");
      expect(m2.resend).toHaveBeenCalledWith({
        type: "email_change",
        email: "piloto@ejemplo.com",
        options: { emailRedirectTo: undefined },
      });
    });
  });

  // ── Sesión anónima ───────────────────────────────────────────────────────
  describe("esCuentaReal", () => {
    it("distingue cuenta registrada de sesión anónima y de nada", async () => {
      setup();
      const { esCuentaReal } = await import("./auth");
      expect(esCuentaReal({ id: "u1" })).toBe(true);
      expect(esCuentaReal({ id: "u1", is_anonymous: false })).toBe(true);
      expect(esCuentaReal({ id: "u1", is_anonymous: true })).toBe(false);
      expect(esCuentaReal(null)).toBe(false);
      expect(esCuentaReal(undefined)).toBe(false);
    });
  });

  describe("asegurarSesionAnonima", () => {
    it("con sesión ya existente NO crea otra", async () => {
      const m = setup({ sesion: "real" });
      const { asegurarSesionAnonima } = await import("./auth");
      await asegurarSesionAnonima();
      expect(m.signInAnonymously).not.toHaveBeenCalled();
    });

    it("sin sesión, crea la anónima", async () => {
      const m = setup({ sesion: null });
      const { asegurarSesionAnonima } = await import("./auth");
      const s = await asegurarSesionAnonima();
      expect(m.signInAnonymously).toHaveBeenCalledTimes(1);
      expect(s).toEqual({ access_token: "jwt-anon" });
    });

    it("si Supabase la rechaza, devuelve null sin lanzar", async () => {
      const m = setup({ sesion: null });
      m.signInAnonymously.mockResolvedValueOnce({
        data: null,
        error: { message: "Anonymous sign-ins are disabled" },
      });
      const { asegurarSesionAnonima } = await import("./auth");
      await expect(asegurarSesionAnonima()).resolves.toBeNull();
    });

    it("si getSession lanza, devuelve null sin propagar", async () => {
      const m = setup({ sesion: null });
      m.getSession.mockRejectedValueOnce(new Error("storage roto"));
      const { asegurarSesionAnonima } = await import("./auth");
      await expect(asegurarSesionAnonima()).resolves.toBeNull();
    });
  });

  describe("vincular identidad sobre una sesión anónima", () => {
    it("Google respaldo: con sesión anónima VINCULA en vez de entrar", async () => {
      const m = setup({ isNative: false, sesion: "anon" });
      const { signInWithGoogle } = await import("./auth");
      await signInWithGoogle();
      expect(m.linkIdentity).toHaveBeenCalledWith({ provider: "google" });
      expect(m.signInWithOAuth).not.toHaveBeenCalled();
    });

    it("Google respaldo: sin sesión anónima entra normal", async () => {
      const m = setup({ isNative: false, sesion: null });
      const { signInWithGoogle } = await import("./auth");
      await signInWithGoogle();
      expect(m.linkIdentity).not.toHaveBeenCalled();
      expect(m.signInWithOAuth).toHaveBeenCalledWith({ provider: "google" });
    });

    it("Google respaldo: si vincular falla, cae al login normal", async () => {
      const m = setup({ isNative: false, sesion: "anon", linkFalla: true });
      const { signInWithGoogle } = await import("./auth");
      await signInWithGoogle();
      expect(m.linkIdentity).toHaveBeenCalledTimes(1);
      expect(m.signInWithOAuth).toHaveBeenCalledWith({ provider: "google" });
    });

    it("nativo: Google sigue yendo por el plugin aunque haya sesión anónima", async () => {
      const m = setup({ isNative: true, sesion: "anon" });
      const { signInWithGoogle } = await import("./auth");
      await signInWithGoogle();
      expect(m.nativeGoogleSignIn).toHaveBeenCalledTimes(1);
      expect(m.linkIdentity).not.toHaveBeenCalled();
    });
  });

  describe("marca de login en curso", () => {
    function conStorage(inicial = {}) {
      const store = { ...inicial };
      vi.stubGlobal("sessionStorage", {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; },
      });
      return store;
    }

    it("se guarda al entrar con Google en web, con el id anónimo de origen", async () => {
      const m = setup({ isNative: false, sesion: "anon" });
      const store = conStorage();
      const { signInWithGoogle } = await import("./auth");
      await signInWithGoogle();
      expect(JSON.parse(store.ccd_login_en_curso)).toEqual({ method: "google", anonId: "u1" });
      expect(m.linkIdentity).toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it("NO se guarda en nativo", async () => {
      setup({ isNative: true });
      const store = conStorage();
      const { signInWithGoogle } = await import("./auth");
      await signInWithGoogle();
      expect(store.ccd_login_en_curso).toBeUndefined();
      vi.unstubAllGlobals();
    });

    it("leerLoginEnCurso devuelve la nota y la borra", async () => {
      setup({ isNative: false });
      const store = conStorage({
        ccd_login_en_curso: JSON.stringify({ method: "google", anonId: null }),
      });
      const { leerLoginEnCurso } = await import("./auth");
      expect(leerLoginEnCurso()).toEqual({ method: "google", anonId: null });
      expect(store.ccd_login_en_curso).toBeUndefined();
      expect(leerLoginEnCurso()).toBeNull();
      vi.unstubAllGlobals();
    });
  });
});

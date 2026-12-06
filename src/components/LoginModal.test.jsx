// @vitest-environment jsdom
//
// src/components/LoginModal.test.jsx
// Pruebas de la puerta de entrada estándar: correo + contraseña como camino
// principal, casilla «Recordarme», registro inmediato sin código de 6 cifras,
// recuperación de contraseña y recuadro secundario de Google (GIS + respaldo).

import React from "react"; // eslint-disable-line no-unused-vars
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const entrarConCorreo = vi.fn();
const registrarConCorreo = vi.fn();
const reenviarConfirmacion = vi.fn();
const pedirRecuperacion = vi.fn();
const actualizarContrasena = vi.fn();
const signInWithGoogle = vi.fn();
const signInWithGoogleIdToken = vi.fn();
const setRecordarSesion = vi.fn();
const montarBotonGoogleWeb = vi.fn();
const track = vi.fn();
const push = vi.fn();

async function montar({ gisDisponible = false, onClose = vi.fn(), ...props } = {}) {
  vi.resetModules();

  vi.doMock("../lib/auth", () => ({
    entrarConCorreo,
    registrarConCorreo,
    reenviarConfirmacion,
    pedirRecuperacion,
    actualizarContrasena,
    signInWithGoogle,
    signInWithGoogleIdToken,
    getRecordarSesion: () => true,
    setRecordarSesion,
  }));
  vi.doMock("../lib/googleWebAuth", () => ({
    googleWebDirectoDisponible: () => gisDisponible,
    montarBotonGoogleWeb,
  }));
  vi.doMock("../lib/analytics", () => ({ track }));
  vi.doMock("../lib/theme", () => ({ useTheme: () => ({ tema: "noche" }) }));
  vi.doMock("../i18n", () => ({ useT: () => ({ t: (k) => k, locale: "es" }) }));
  vi.doMock("./Toast", () => ({ useToast: () => ({ push }) }));
  vi.doMock("./ModalShell", () => ({
    default: ({ open, children }) => (open ? <div>{children}</div> : null),
  }));
  vi.doMock("./CloseButton", () => ({ default: () => <button type="button">cerrar</button> }));

  const { default: LoginModal } = await import("./LoginModal.jsx");
  const utils = render(<LoginModal open onClose={onClose} {...props} />);
  return { ...utils, onClose };
}

describe("LoginModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    entrarConCorreo.mockResolvedValue({ data: { session: {} }, error: null });
    registrarConCorreo.mockResolvedValue({
      data: { session: {} },
      error: null,
      correoOcupado: false,
      requiereConfirmacion: false,
    });
    reenviarConfirmacion.mockResolvedValue({ data: {}, error: null });
    pedirRecuperacion.mockResolvedValue({ data: {}, error: null });
    actualizarContrasena.mockResolvedValue({ data: {}, error: null });
    signInWithGoogle.mockResolvedValue({ error: null });
    signInWithGoogleIdToken.mockResolvedValue({ data: { session: {} }, error: null });
    montarBotonGoogleWeb.mockResolvedValue(false);
  });

  afterEach(() => {
    cleanup();
    vi.resetModules();
  });

  it("muestra correo y contraseña arriba, Recordarme marcado por defecto y Google debajo", async () => {
    await montar();
    expect(screen.getByPlaceholderText("app.emailPlaceholder")).toBeTruthy();
    expect(screen.getByPlaceholderText("app.passwordPlaceholder")).toBeTruthy();
    expect(screen.getByRole("checkbox").checked).toBe(true);
    expect(screen.getByText("app.signInWithGoogle")).toBeTruthy();
    expect(screen.getByText("app.loginPrivacyNote")).toBeTruthy();
  });

  it("abre directamente en Crear cuenta cuando modoInicial es 'registro'", async () => {
    await montar({ modoInicial: "registro" });
    expect(screen.getByText("app.registerCta")).toBeTruthy();
  });

  it("valida correo y longitud mínima de contraseña antes de llamar a Supabase", async () => {
    await montar();
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "invalido" },
    });
    fireEvent.click(screen.getByText("app.loginCta"));
    expect(screen.getByText("app.emailInvalid")).toBeTruthy();
    expect(entrarConCorreo).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "piloto@ejemplo.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "123" },
    });
    fireEvent.click(screen.getByText("app.loginCta"));
    expect(screen.getByText("app.passwordTooShort")).toBeTruthy();
    expect(entrarConCorreo).not.toHaveBeenCalled();
  });

  it("inicia sesión con correo y contraseña pasando el estado de Recordarme", async () => {
    const { onClose } = await montar();
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "piloto@ejemplo.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "secreto123" },
    });
    fireEvent.click(screen.getByRole("checkbox")); // desmarca Recordarme
    expect(setRecordarSesion).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByText("app.loginCta"));
    await waitFor(() =>
      expect(entrarConCorreo).toHaveBeenCalledWith("piloto@ejemplo.com", "secreto123", {
        recordar: false,
      })
    );
    expect(onClose).toHaveBeenCalledWith({ exito: true });
  });

  it("muestra error claro ante credenciales inválidas", async () => {
    entrarConCorreo.mockResolvedValueOnce({
      data: null,
      error: { message: "Invalid login credentials" },
    });
    await montar();
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "piloto@ejemplo.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "malaclave" },
    });
    fireEvent.click(screen.getByText("app.loginCta"));
    await screen.findByText("app.loginInvalidCredentials");
  });

  it("permite crear cuenta al instante sin código de 6 cifras", async () => {
    const { onClose } = await montar();
    fireEvent.click(screen.getByText("app.registerTab"));
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "nuevo@ejemplo.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "claveSegura1" },
    });
    fireEvent.click(screen.getByText("app.registerCta"));

    await waitFor(() =>
      expect(registrarConCorreo).toHaveBeenCalledWith("nuevo@ejemplo.com", "claveSegura1", {
        recordar: true,
      })
    );
    expect(onClose).toHaveBeenCalledWith({ exito: true });
  });

  it("avisa si el correo ya tiene cuenta al intentar registrarse", async () => {
    registrarConCorreo.mockResolvedValueOnce({
      data: null,
      error: { message: "User already registered" },
      correoOcupado: true,
      requiereConfirmacion: false,
    });
    await montar();
    fireEvent.click(screen.getByText("app.registerTab"));
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "ya@ejemplo.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "claveSegura1" },
    });
    fireEvent.click(screen.getByText("app.registerCta"));
    await screen.findByText("app.registerEmailTaken");
  });

  it("si requiere confirmación por correo, ofrece volver a entrar y cuenta atrás de reenvío", async () => {
    registrarConCorreo.mockResolvedValueOnce({
      data: { user: { id: "u2" }, session: null },
      error: null,
      correoOcupado: false,
      requiereConfirmacion: true,
    });
    await montar();
    fireEvent.click(screen.getByText("app.registerTab"));
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "nuevo@ejemplo.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "claveSegura1" },
    });
    fireEvent.click(screen.getByText("app.registerCta"));

    await screen.findByText("app.registerConfirmPending");
    expect(screen.getByText("app.registerConfirmResendWait")).toBeTruthy();
    fireEvent.click(screen.getByText("app.registerConfirmCta"));
    expect(screen.getByText("app.loginCta")).toBeTruthy();
  });

  it("permite pedir recuperación de contraseña", async () => {
    await montar();
    fireEvent.click(screen.getByText("app.forgotPassword"));
    fireEvent.change(screen.getByPlaceholderText("app.emailPlaceholder"), {
      target: { value: "piloto@ejemplo.com" },
    });
    fireEvent.click(screen.getByText("app.resetCta"));
    await waitFor(() => expect(pedirRecuperacion).toHaveBeenCalledWith("piloto@ejemplo.com"));
    await screen.findByText("app.resetSentBody");
  });

  it("en modo recuperandoClave guarda la nueva contraseña", async () => {
    const { onClose } = await montar({ recuperandoClave: true });
    fireEvent.change(screen.getByPlaceholderText("app.passwordPlaceholder"), {
      target: { value: "nuevaClave99" },
    });
    fireEvent.click(screen.getByText("app.newPasswordCta"));
    await waitFor(() => expect(actualizarContrasena).toHaveBeenCalledWith("nuevaClave99"));
    expect(onClose).toHaveBeenCalledWith({ exito: true });
  });

  it("Google funciona en respaldo cuando GIS no está disponible", async () => {
    await montar({ gisDisponible: false });
    fireEvent.click(screen.getByText("app.signInWithGoogle"));
    expect(track).toHaveBeenCalledWith("login_method", { method: "google" });
    await waitFor(() =>
      expect(signInWithGoogle).toHaveBeenCalledWith({ vincular: true, recordar: true })
    );
  });

  it("cuando GIS está disponible, canjea el idToken directo y NO se remonta al cambiar de pestaña", async () => {
    let cb = null;
    montarBotonGoogleWeb.mockImplementation(async (_el, opts) => {
      cb = opts.onCredential;
      return true;
    });
    const { onClose } = await montar({ gisDisponible: true });
    await waitFor(() => expect(montarBotonGoogleWeb).toHaveBeenCalledTimes(1));
    expect(montarBotonGoogleWeb.mock.calls[0][1].dark).toBe(true);

    // Alternar entre Entrar y Crear cuenta NO debe volver a destruir/montar el iframe de Google.
    fireEvent.click(screen.getByText("app.registerTab"));
    fireEvent.click(screen.getByText("app.loginTab"));
    expect(montarBotonGoogleWeb).toHaveBeenCalledTimes(1);

    await cb("google-id-token-xyz");
    expect(signInWithGoogleIdToken).toHaveBeenCalledWith("google-id-token-xyz", {
      recordar: true,
    });
    expect(onClose).toHaveBeenCalledWith({ exito: true });
  });
});

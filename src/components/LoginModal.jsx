// src/components/LoginModal.jsx
// La puerta de entrada.
//
// JERARQUÍA: correo y contraseña primero (registro estándar con pestañas
// Entrar / Crear cuenta, casilla «Recordarme» y entrada inmediata sin código de
// 6 cifras). Debajo, en un recuadro secundario y discreto, «Entrar con Google»
// — en web mediante Google Identity Services (idToken directo, sin redirect a
// *.supabase.co) con respaldo a OAuth si GIS no carga, y en Android mediante el
// selector nativo.

import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { useTheme } from "../lib/theme";
import {
  signInWithGoogle,
  signInWithGoogleIdToken,
  entrarConCorreo,
  registrarConCorreo,
  reenviarConfirmacion,
  pedirRecuperacion,
  actualizarContrasena,
  getRecordarSesion,
  setRecordarSesion,
} from "../lib/auth";
import {
  googleWebDirectoDisponible,
  montarBotonGoogleWeb,
} from "../lib/googleWebAuth";
import { track } from "../lib/analytics";
import { useToast } from "./Toast";
import { Segmentado } from "./Ajustes";
import ModalShell from "./ModalShell";
import CloseButton from "./CloseButton";

// Validación deliberadamente laxa: "algo@algo.algo".
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CLAVE_MIN = 6;
const SEGUNDOS_REENVIO = 60;

function GoogleGlyph() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </svg>
  );
}

function esErrorRateLimit(error) {
  return error?.status === 429 || /rate limit|too many/i.test(error?.message || "");
}

function esErrorCredenciales(error) {
  const msg = `${error?.code ?? ""} ${error?.message ?? ""}`.toLowerCase();
  return msg.includes("invalid login") || msg.includes("invalid_credentials");
}

export default function LoginModal({
  open,
  onClose,
  aviso = null,
  vincularAnonimo = true,
  recuperandoClave = false,
  modoInicial = "entrar",
}) {
  const { t, locale } = useT();
  const { tema } = useTheme();
  const toast = useToast();

  // "entrar" | "registro" | "recuperar" | "nueva-clave"
  const [vista, setVista] = useState(recuperandoClave ? "nueva-clave" : modoInicial);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [verClave, setVerClave] = useState(false);
  const [recordar, setRecordar] = useState(() => getRecordarSesion());
  const [enviando, setEnviando] = useState(false);
  const [errorForm, setErrorForm] = useState(null);
  const [recuperacionEnviada, setRecuperacionEnviada] = useState(false);
  const [confirmacionPendiente, setConfirmacionPendiente] = useState(false);
  const [reenviando, setReenviando] = useState(false);
  const [reenvioEn, setReenvioEn] = useState(0);

  // Doble toque en Google nativo o GIS.
  const [entrandoGoogle, setEntrandoGoogle] = useState(false);
  // Si GIS está disponible en web y se montó bien, pintamos su botón oficial
  // (idToken directo, sin redirect a supabase.co). Si no carga, cae al botón
  // clásico `.dlg-google`.
  const [gisActivo, setGisActivo] = useState(false);
  const gisRef = useRef(null);
  // Guardamos callbacks y estado en un ref para que el efecto de GIS NO se
  // re-ejecute al teclear ni al alternar entre «Entrar» y «Crear cuenta»
  // (`onClose`, `t` y `toast` cambian de identidad entre renders y destruir el
  // iframe de Google en cada render rompe el botón).
  const handlersRef = useRef({ onClose, t, toast, recordar });
  handlersRef.current = { onClose, t, toast, recordar };

  useEffect(() => {
    if (recuperandoClave) {
      setVista("nueva-clave");
      setPassword("");
      setErrorForm(null);
    }
  }, [recuperandoClave]);

  // Al abrirse, selecciona la pestaña que corresponde al punto de entrada
  // («registro» desde CTAs de guardar progreso, «entrar» desde cabecera o error
  // de identidad ocupada). Al cerrarse, limpia errores y contraseña pero
  // conserva el correo escrito.
  useEffect(() => {
    if (open) {
      if (!recuperandoClave) {
        setVista(aviso === "identidad-ocupada" ? "entrar" : modoInicial);
      }
      return;
    }
    setVista(recuperandoClave ? "nueva-clave" : modoInicial);
    setPassword("");
    setVerClave(false);
    setErrorForm(null);
    setRecuperacionEnviada(false);
    setConfirmacionPendiente(false);
    setReenvioEn(0);
  }, [open, recuperandoClave, modoInicial, aviso]);

  // Cuenta atrás para reenviar el correo de confirmación sin disparar rate limit.
  useEffect(() => {
    if (reenvioEn <= 0) return undefined;
    const id = setTimeout(() => setReenvioEn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [reenvioEn]);

  // Monta el botón de Google Identity Services UNA vez mientras el diálogo esté
  // abierto en su vista principal (`entrar` o `registro`). Alternar de pestaña
  // mantiene `enPrincipal === true`, así que el botón de Google permanece intacto.
  const enPrincipal = open && (vista === "entrar" || vista === "registro");
  useEffect(() => {
    if (!enPrincipal || !googleWebDirectoDisponible()) {
      setGisActivo(false);
      return undefined;
    }

    let cancelado = false;
    const contenedor = gisRef.current;
    if (!contenedor) return undefined;

    montarBotonGoogleWeb(contenedor, {
      dark: tema === "noche",
      locale: locale || "es",
      onCredential: async (idToken) => {
        if (cancelado) return;
        const h = handlersRef.current;
        setEntrandoGoogle(true);
        setErrorForm(null);
        track("login_method", { method: "google" });
        try {
          const { error } =
            (await signInWithGoogleIdToken(idToken, { recordar: h.recordar })) || {};
          if (error) {
            h.toast.push(h.t("app.loginError"), { type: "error" });
            return;
          }
          h.onClose?.({ exito: true });
        } catch {
          h.toast.push(h.t("app.loginError"), { type: "error" });
        } finally {
          if (!cancelado) setEntrandoGoogle(false);
        }
      },
    }).then((ok) => {
      if (!cancelado) setGisActivo(Boolean(ok));
    });

    return () => {
      cancelado = true;
    };
  }, [enPrincipal, locale, tema]);

  function cambiarVista(nueva) {
    setVista(nueva);
    setErrorForm(null);
    setRecuperacionEnviada(false);
    setConfirmacionPendiente(false);
  }

  function cambiarRecordar(e) {
    const valor = e.target.checked;
    setRecordar(valor);
    setRecordarSesion(valor);
  }

  async function entrarConGoogle(vincular = true) {
    if (entrandoGoogle) return;
    setEntrandoGoogle(true);
    setErrorForm(null);
    track("login_method", { method: "google" });
    try {
      const { error } = (await signInWithGoogle({ vincular, recordar })) || {};
      if (error) toast.push(t("app.loginError"), { type: "error" });
    } finally {
      setEntrandoGoogle(false);
    }
  }

  async function enviarAcceso(e) {
    e?.preventDefault();
    const limpio = email.trim();
    if (!EMAIL_RE.test(limpio)) {
      setErrorForm("app.emailInvalid");
      return;
    }
    if (password.length < CLAVE_MIN) {
      setErrorForm("app.passwordTooShort");
      return;
    }

    setEnviando(true);
    setErrorForm(null);
    setConfirmacionPendiente(false);
    track("login_method", { method: "email", mode: vista });

    try {
      if (vista === "registro") {
        const { error, correoOcupado, requiereConfirmacion } = await registrarConCorreo(
          limpio,
          password,
          { recordar }
        );
        if (correoOcupado) {
          setErrorForm("app.registerEmailTaken");
          return;
        }
        if (error) {
          setErrorForm(esErrorRateLimit(error) ? "app.emailRateLimited" : "app.registerError");
          return;
        }
        if (requiereConfirmacion) {
          setConfirmacionPendiente(true);
          setReenvioEn(SEGUNDOS_REENVIO);
          return;
        }
        onClose?.({ exito: true });
        return;
      }

      const { error } = (await entrarConCorreo(limpio, password, { recordar })) || {};
      if (error) {
        if (esErrorRateLimit(error)) {
          setErrorForm("app.emailRateLimited");
        } else if (esErrorCredenciales(error)) {
          setErrorForm("app.loginInvalidCredentials");
        } else {
          setErrorForm("app.loginError");
        }
        return;
      }
      onClose?.({ exito: true });
    } catch {
      setErrorForm("app.loginNetworkError");
    } finally {
      setEnviando(false);
    }
  }

  async function reenviarCorreoConfirmacion() {
    if (reenviando || reenvioEn > 0) return;
    setReenviando(true);
    try {
      const { error } = (await reenviarConfirmacion(email.trim())) || {};
      if (error) {
        toast.push(
          esErrorRateLimit(error) ? t("app.emailRateLimited") : t("app.registerConfirmResendError"),
          { type: "error" }
        );
        return;
      }
      setReenvioEn(SEGUNDOS_REENVIO);
      toast.push(t("app.registerConfirmResent"), { type: "success" });
    } catch {
      toast.push(t("app.loginNetworkError"), { type: "error" });
    } finally {
      setReenviando(false);
    }
  }

  async function enviarRecuperacion(e) {
    e?.preventDefault();
    const limpio = email.trim();
    if (!EMAIL_RE.test(limpio)) {
      setErrorForm("app.emailInvalid");
      return;
    }
    setEnviando(true);
    setErrorForm(null);
    try {
      const { error } = (await pedirRecuperacion(limpio)) || {};
      if (error) {
        setErrorForm(esErrorRateLimit(error) ? "app.emailRateLimited" : "app.resetError");
        return;
      }
      setRecuperacionEnviada(true);
    } catch {
      setErrorForm("app.loginNetworkError");
    } finally {
      setEnviando(false);
    }
  }

  async function guardarNuevaClave(e) {
    e?.preventDefault();
    if (password.length < CLAVE_MIN) {
      setErrorForm("app.passwordTooShort");
      return;
    }
    setEnviando(true);
    setErrorForm(null);
    try {
      const { error } = (await actualizarContrasena(password)) || {};
      if (error) {
        setErrorForm("app.newPasswordError");
        return;
      }
      toast.push(t("app.newPasswordSaved"), { type: "success" });
      onClose?.({ exito: true });
    } catch {
      setErrorForm("app.loginNetworkError");
    } finally {
      setEnviando(false);
    }
  }

  const titulo =
    vista === "registro"
      ? t("app.registerTab")
      : vista === "recuperar"
        ? t("app.resetTitle")
        : vista === "nueva-clave"
          ? t("app.newPasswordTitle")
          : t("app.loginModalTitle");

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      label={titulo}
      backdropClassName="modal-scrim fixed inset-0 z-dialogo flex items-center justify-center p-4"
      panelClassName="modal-panel-flat relative w-full max-w-sm max-h-full overflow-y-auto overscroll-contain"
    >
      <div className="dlg">
        <div className="dlg-cab">
          <h2 className="dlg-titulo">{titulo}</h2>
          <CloseButton onClick={onClose} />
        </div>

        {vista === "recuperar" ? (
          <>
            {recuperacionEnviada ? (
              <>
                <p className="dlg-texto">
                  {t("app.resetSentBody", { email: email.trim() })}
                </p>
                <button
                  type="button"
                  onClick={() => cambiarVista("entrar")}
                  className="pm-btn"
                >
                  {t("app.backToLogin")}
                </button>
              </>
            ) : (
              <form onSubmit={enviarRecuperacion} noValidate className="dlg-campo">
                <p className="dlg-texto">{t("app.resetBody")}</p>
                <label htmlFor="login-email" className="dlg-etiqueta">
                  {t("app.emailLabel")}
                </label>
                <input
                  id="login-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="send"
                  className="dlg-input"
                  placeholder={t("app.emailPlaceholder")}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorForm) setErrorForm(null);
                  }}
                  disabled={enviando}
                  aria-invalid={errorForm === "app.emailInvalid" ? "true" : undefined}
                />
                {errorForm && <p className="dlg-error">{t(errorForm)}</p>}
                <button type="submit" className="pm-btn" disabled={enviando}>
                  {enviando ? t("app.emailSending") : t("app.resetCta")}
                </button>
                <div className="dlg-pie">
                  <button
                    type="button"
                    onClick={() => cambiarVista("entrar")}
                    className="dlg-enlace"
                  >
                    {t("app.backToLogin")}
                  </button>
                </div>
              </form>
            )}
          </>
        ) : vista === "nueva-clave" ? (
          <form onSubmit={guardarNuevaClave} noValidate className="dlg-campo">
            <p className="dlg-texto">{t("app.newPasswordBody")}</p>
            <label htmlFor="login-nueva-clave" className="dlg-etiqueta">
              {t("app.newPasswordLabel")}
            </label>
            <div className="dlg-clave-wrap">
              <input
                id="login-nueva-clave"
                type={verClave ? "text" : "password"}
                autoComplete="new-password"
                enterKeyHint="done"
                className="dlg-input"
                placeholder={t("app.passwordPlaceholder")}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorForm) setErrorForm(null);
                }}
                disabled={enviando}
                aria-invalid={errorForm === "app.passwordTooShort" ? "true" : undefined}
              />
              <button
                type="button"
                className="dlg-clave-ver"
                onClick={() => setVerClave((v) => !v)}
              >
                {verClave ? t("app.hidePassword") : t("app.showPassword")}
              </button>
            </div>
            {errorForm && <p className="dlg-error">{t(errorForm)}</p>}
            <button type="submit" className="pm-btn" disabled={enviando}>
              {enviando ? t("app.savingPassword") : t("app.newPasswordCta")}
            </button>
          </form>
        ) : (
          <>
            {aviso === "identidad-ocupada" ? (
              <p className="dlg-aviso">{t("app.loginLinkTakenBody")}</p>
            ) : aviso ? (
              <p className="dlg-aviso">{t("app.loginFailedBody")}</p>
            ) : (
              <p className="dlg-texto">{t("app.loginModalDescription")}</p>
            )}

            <Segmentado
              etiqueta={t("app.authModeAria")}
              valor={vista}
              onCambio={cambiarVista}
              opciones={[
                ["entrar", t("app.loginTab")],
                ["registro", t("app.registerTab")],
              ]}
            />

            {confirmacionPendiente ? (
              <div className="dlg-campo">
                <p className="dlg-aviso">
                  {t("app.registerConfirmPending", { email: email.trim() })}
                </p>
                <button
                  type="button"
                  onClick={() => cambiarVista("entrar")}
                  className="pm-btn"
                >
                  {t("app.registerConfirmCta")}
                </button>
                <div className="dlg-pie">
                  {reenvioEn > 0 ? (
                    <span className="dlg-espera">
                      {t("app.registerConfirmResendWait", { seconds: reenvioEn })}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={reenviarCorreoConfirmacion}
                      className="dlg-enlace"
                      disabled={reenviando}
                    >
                      {reenviando ? t("app.emailSending") : t("app.registerConfirmResend")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmacionPendiente(false);
                      setReenvioEn(0);
                    }}
                    className="dlg-enlace"
                  >
                    {t("app.registerConfirmChangeEmail")}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={enviarAcceso} noValidate className="dlg-campo">
                <label htmlFor="login-email" className="dlg-etiqueta">
                  {t("app.emailLabel")}
                </label>
                <input
                  id="login-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  className="dlg-input"
                  placeholder={t("app.emailPlaceholder")}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorForm) setErrorForm(null);
                  }}
                  disabled={enviando}
                  aria-invalid={errorForm === "app.emailInvalid" ? "true" : undefined}
                />

                <label htmlFor="login-password" className="dlg-etiqueta">
                  {t("app.passwordLabel")}
                </label>
                <div className="dlg-clave-wrap">
                  <input
                    id="login-password"
                    type={verClave ? "text" : "password"}
                    autoComplete={vista === "registro" ? "new-password" : "current-password"}
                    enterKeyHint="go"
                    className="dlg-input"
                    placeholder={t("app.passwordPlaceholder")}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (errorForm) setErrorForm(null);
                    }}
                    disabled={enviando}
                    aria-invalid={errorForm === "app.passwordTooShort" ? "true" : undefined}
                  />
                  <button
                    type="button"
                    className="dlg-clave-ver"
                    onClick={() => setVerClave((v) => !v)}
                  >
                    {verClave ? t("app.hidePassword") : t("app.showPassword")}
                  </button>
                </div>

                {vista === "registro" && (
                  <p className="dlg-nota">{t("app.passwordHint")}</p>
                )}

                <div className="dlg-opciones">
                  <label className="dlg-check">
                    <input
                      type="checkbox"
                      checked={recordar}
                      onChange={cambiarRecordar}
                      disabled={enviando}
                    />
                    <span>{t("app.rememberMe")}</span>
                  </label>
                  {vista === "entrar" && (
                    <button
                      type="button"
                      onClick={() => cambiarVista("recuperar")}
                      className="dlg-enlace"
                    >
                      {t("app.forgotPassword")}
                    </button>
                  )}
                </div>

                {errorForm && <p className="dlg-error">{t(errorForm)}</p>}

                <button type="submit" className="pm-btn" disabled={enviando}>
                  {enviando
                    ? vista === "registro"
                      ? t("app.registering")
                      : t("app.signingIn")
                    : vista === "registro"
                      ? t("app.registerCta")
                      : t("app.loginCta")}
                </button>
              </form>
            )}

            <div className="dlg-o">
              <i aria-hidden="true" />
              <span>{t("app.orSeparator")}</span>
              <i aria-hidden="true" />
            </div>

            <div className="dlg-google-caja">
              {googleWebDirectoDisponible() && (
                <div
                  ref={gisRef}
                  className={gisActivo ? "dlg-google-gis" : "hidden"}
                  aria-busy={entrandoGoogle}
                />
              )}
              {!gisActivo && (
                <button
                  type="button"
                  onClick={() =>
                    entrarConGoogle(vincularAnonimo && aviso !== "identidad-ocupada")
                  }
                  disabled={entrandoGoogle}
                  aria-busy={entrandoGoogle}
                  className="dlg-google"
                >
                  <GoogleGlyph />
                  {t("app.signInWithGoogle")}
                </button>
              )}
            </div>

            <p className="dlg-privacidad">
              {t("app.loginPrivacyNote")}{" "}
              <a href="/privacidad" target="_blank" rel="noopener noreferrer">
                {t("app.footerPrivacy")}
              </a>
            </p>
          </>
        )}
      </div>
    </ModalShell>
  );
}

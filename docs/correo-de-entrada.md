# Los correos de acceso y recuperación

Plantillas HTML y configuración del envío para el registro estándar con **correo y contraseña** (confirmación de alta y recuperación de contraseña). Se pegan en el panel de Supabase (**Authentication → Email Templates**) y se versionan aquí como parte del producto.

---

## SON TRES PLANTILLAS EN SUPABASE

`src/lib/auth.js` usa tres flujos de correo distintos y cada uno dispara su propia plantilla en Supabase:

| Plantilla en Supabase | Cuándo se dispara | Qué hace |
|---|---|---|
| **Confirm signup** | `signUp({ email, password })` | Jugador que crea cuenta **antes** de hacer ningún intento. |
| **Change Email Address** | `updateUser({ email, password })` | Jugador con sesión anónima activa (la mayoría: ya hizo al menos 1 intento) que crea cuenta conservando su racha y Archivo. |
| **Reset Password** | `resetPasswordForEmail(email)` | Jugador que pulsa «¿Olvidaste tu contraseña?». |

**Importante:** **Confirm signup** y **Change Email Address** llevan **exactamente el mismo asunto y el mismo HTML** (plantilla 1 de abajo). Desde el punto de vista del jugador ambos casos son «acabo de crear mi cuenta»: si dejas la de *Change Email Address* sin tocar, a casi todos los nuevos registros les llegará en inglés diciendo «Confirm Email Change».

---

## 1. Plantilla de confirmación de cuenta (`Confirm signup` Y `Change Email Address`)

Pega el mismo asunto y cuerpo en **ambas** plantillas.

**Asunto:** `Confirma tu cuenta en Coche del Día`

```html
<div style="margin:0;padding:24px;background:#f5f1e8;font-family:Georgia,'Times New Roman',serif;">
  <div style="max-width:480px;margin:0 auto;background:#faf7f0;border:1px solid #d8d0bf;padding:32px 28px;">

    <p style="margin:0 0 4px;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:.18em;text-transform:uppercase;color:#8a8172;">
      Edición del día
    </p>
    <p style="margin:0;font-size:30px;line-height:1.05;font-weight:bold;color:#1b1712;">
      Coche del Día
    </p>

    <div style="border-top:3px double #1b1712;border-bottom:3px double #1b1712;margin:20px 0 24px;padding:6px 0;">
      <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#1b1712;">
        Confirma tu cuenta · Confirm your account
      </p>
    </div>

    <p style="margin:0 0 20px;font-size:16px;line-height:1.55;color:#1b1712;">
      Pulsa el botón para confirmar tu correo y activar tu cuenta. Tu racha, tus
      puntos y tu Archivo quedarán guardados.
    </p>

    <a href="{{ .ConfirmationURL }}"
       style="display:block;background:#1b1712;color:#faf7f0;text-decoration:none;text-align:center;padding:15px 14px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;letter-spacing:.12em;text-transform:uppercase;">
      Confirmar mi cuenta
    </a>

    <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#6b6355;">
      Si estabas en la app de Android, una vez confirmado vuelve a la app y pulsa
      «Entrar». El enlace caduca en una hora. Si no has creado ninguna cuenta,
      ignora este correo.
    </p>

    <div style="border-top:1px solid #d8d0bf;margin:24px 0 0;padding-top:16px;">
      <p style="margin:0;font-size:13px;line-height:1.5;color:#6b6355;">
        <strong style="color:#1b1712;">In English —</strong> Tap the button above
        to confirm your email and activate your account. Your streak, points and
        Archive will be saved. If you signed up from the Android app, come back
        to the app afterwards and tap «Sign in». If you didn't request this,
        simply ignore this email.
      </p>
    </div>

    <p style="margin:24px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#8a8172;text-align:center;">
      cochedeldia.com
    </p>

  </div>
</div>
```

---

## 2. Plantilla de recuperación de contraseña (`Reset Password`)

**Asunto:** `Restablece tu contraseña en Coche del Día`

```html
<div style="margin:0;padding:24px;background:#f5f1e8;font-family:Georgia,'Times New Roman',serif;">
  <div style="max-width:480px;margin:0 auto;background:#faf7f0;border:1px solid #d8d0bf;padding:32px 28px;">

    <p style="margin:0 0 4px;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:.18em;text-transform:uppercase;color:#8a8172;">
      Edición del día
    </p>
    <p style="margin:0;font-size:30px;line-height:1.05;font-weight:bold;color:#1b1712;">
      Coche del Día
    </p>

    <div style="border-top:3px double #1b1712;border-bottom:3px double #1b1712;margin:20px 0 24px;padding:6px 0;">
      <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#1b1712;">
        Nueva contraseña · Password reset
      </p>
    </div>

    <p style="margin:0 0 20px;font-size:16px;line-height:1.55;color:#1b1712;">
      Has pedido cambiar tu contraseña. Pulsa el botón para abrir Coche del Día
      y elegir una nueva:
    </p>

    <a href="{{ .ConfirmationURL }}"
       style="display:block;background:#b3271b;color:#faf7f0;text-decoration:none;text-align:center;padding:15px 14px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:bold;letter-spacing:.12em;text-transform:uppercase;">
      Elegir nueva contraseña
    </a>

    <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#6b6355;">
      El enlace caduca en una hora. Si no has pedido este cambio, ignora este
      correo: tu contraseña actual sigue intacta.
    </p>

    <div style="border-top:1px solid #d8d0bf;margin:24px 0 0;padding-top:16px;">
      <p style="margin:0;font-size:13px;line-height:1.5;color:#6b6355;">
        <strong style="color:#1b1712;">In English —</strong> Tap the button above
        to open Car of the Day and choose a new password. The link expires in an
        hour. If you didn't request this, ignore this email and your password
        will remain unchanged.
      </p>
    </div>

    <p style="margin:24px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#8a8172;text-align:center;">
      cochedeldia.com
    </p>

  </div>
</div>
```

---

## Checklist de configuración externa

### Supabase
| Ajuste | Dónde | Valor |
|---|---|---|
| Email provider | `/auth/providers` → Email | **Enable Email provider = ON** y **Confirm email = ON** |
| Secure email change | `/auth/providers` → Email | **OFF** recomendado (para que siempre baste 1 correo de confirmación) |
| SMTP | `/auth/smtp` | `smtp.resend.com` · 465 · usuario `resend` · contraseña = API key de Resend (permiso **Sending access**) |
| Remitente | `/auth/smtp` | `redaccion@cochedeldia.com` · «Coche del Día» |
| Límite de envío | `/auth/rate-limits` | Subirlo del 30/hora por defecto (el plan gratuito de Resend permite hasta 100/día y 3.000/mes) |
| Redirect URLs | `/auth/url-configuration` | `https://cochedeldia.com` incluido en Site URL / Redirect URLs |
| Plantillas | `/auth/templates` | **Confirm signup**, **Change Email Address** (mismo HTML) y **Reset Password** |
| Google provider | `/auth/providers` → Google | **Skip nonce checks = ON** (necesario para `signInWithIdToken` tanto en Android como en Google Identity Services web) |

### Google Cloud Console + Vercel (Google sin redirect a `*.supabase.co`)
1. En **Google Cloud Console → APIs & Services → Credentials → tu Web Client ID**:
   - En **Authorized JavaScript origins**, añade `https://cochedeldia.com` (y `http://localhost:5173` / `http://localhost:3000` si quieres probar GIS en local).
2. En **Vercel → Settings → Environment Variables**:
   - Define `VITE_GOOGLE_WEB_CLIENT_ID` con ese mismo Web Client ID (no es secreto; es el mismo que ya usa Android nativo).

---

## DNS del dominio (ya aplicado, aquí por si hay que rehacerlo)

Registrados en Namecheap (**Advanced DNS**; los MX de entrada viven aparte en **Mail Settings**):

| Tipo | Host | Valor |
|---|---|---|
| TXT | `resend._domainkey` | clave pública DKIM |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` |
| MX | `send` | `feedback-smtp.eu-west-1.amazonses.com` (prio 10) |
| TXT | `_dmarc` | `v=DMARC1; p=none;` |

Verificación rápida desde PowerShell:

```powershell
Resolve-DnsName resend._domainkey.cochedeldia.com -Type TXT -Server 8.8.8.8 -DnsOnly
```

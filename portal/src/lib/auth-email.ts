// KAIA-2103 — Shared email-sending helpers for auth flows.
// Wraps the Resend API with consistent error handling.

import { Resend } from 'resend';
import { authFromAddress } from './email-sender';

let _Resend: Resend | null = null;

function getResendClient(): Resend {
  if (_Resend) return _Resend;
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
  _Resend = new Resend(apiKey);
  return _Resend;
}

const FROM_ADDRESS = authFromAddress();
const SUPPORT_EMAIL = process.env.AUTH_SUPPORT_EMAIL ?? 'hola@kairikos.com';

export interface SendEmailParams {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export async function sendEmail(params: SendEmailParams): Promise<void> {
  const resend = getResendClient();
  const result = await resend.emails.send({
    from: FROM_ADDRESS,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });
  if (result.error) {
    throw new Error(`Resend send failed: ${result.error.message}`);
  }
}

export function buildPasswordResetHtml(resetUrl: string, expiryHours: number): string {
  return `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">Restablece tu contraseña</h1>
    </div>
    <p>Hola,</p>
    <p>Hemos recibido una solicitud para restablecer la contraseña de tu cuenta.</p>
    <p style="margin: 28px 0;">
      <a href="${resetUrl}" style="background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block; font-weight: 600;">
        Restablecer contraseña
      </a>
    </p>
    <p style="font-size: 12px; color: #6b7280;">Este enlace caduca en ${expiryHours} horas y solo puede usarse una vez.</p>
    <p style="font-size: 12px; color: #6b7280;">Si el botón no funciona, copia y pega este enlace en tu navegador:</p>
    <p style="font-size: 12px; color: #6b7280; word-break: break-all;">${resetUrl}</p>
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿No has solicitado este restablecimiento? Puedes ignorar este mensaje.<br />
      ¿Necesitas ayuda? Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`;
}

export function buildSetupEmailHtml(setupUrl: string): string {
  return `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">Activa tu acceso al portal</h1>
    </div>
    <p>Hola,</p>
    <p>El equipo de Kairikos te ha dado acceso al portal de cliente.</p>
    <p>Haz clic en el botón para crear tu contraseña y acceder:</p>
    <p style="margin: 28px 0;">
      <a href="${setupUrl}" style="background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block; font-weight: 600;">
        Crear mi contraseña
      </a>
    </p>
    <p style="font-size: 12px; color: #6b7280;">Este enlace es personal y caduca en 7 días.</p>
    <p style="font-size: 12px; color: #6b7280;">Si el botón no funciona, copia y pega este enlace en tu navegador:</p>
    <p style="font-size: 12px; color: #6b7280; word-break: break-all;">${setupUrl}</p>
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿Necesitas ayuda? Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`;
}

export function buildVerifyEmailHtml(verifyUrl: string): string {
  return `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">Confirma tu email</h1>
    </div>
    <p>Hola,</p>
    <p>Gracias por crear tu cuenta en Kairikos. Confirma que este es tu correo para activarla y continuar con el pago:</p>
    <p style="margin: 28px 0;">
      <a href="${verifyUrl}" style="background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block; font-weight: 600;">
        Confirmar mi email y continuar
      </a>
    </p>
    <p style="font-size: 12px; color: #6b7280;">Este enlace es personal y caduca en 7 días. Hasta que lo pulses, nadie puede entrar en la cuenta.</p>
    <p style="font-size: 12px; color: #6b7280;">¿No has creado tú esta cuenta? No pulses el enlace: sin él la cuenta no se activa. Puedes ignorar este mensaje.</p>
    <p style="font-size: 12px; color: #6b7280;">Si el botón no funciona, copia y pega este enlace en tu navegador:</p>
    <p style="font-size: 12px; color: #6b7280; word-break: break-all;">${verifyUrl}</p>
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿Necesitas ayuda? Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`;
}

export function buildResetAdminEmailHtml(resetUrl: string, expiryHours: number): string {
  return `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">Restablece tu contraseña</h1>
    </div>
    <p>Hola,</p>
    <p>El equipo de Kairikos ha solicitado un restablecimiento de contraseña para tu cuenta.</p>
    <p style="margin: 28px 0;">
      <a href="${resetUrl}" style="background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block; font-weight: 600;">
        Restablecer contraseña
      </a>
    </p>
    <p style="font-size: 12px; color: #6b7280;">Este enlace caduca en ${expiryHours} horas y solo puede usarse una vez.</p>
    <p style="font-size: 12px; color: #6b7280;">Si el botón no funciona, copia y pega este enlace en tu navegador:</p>
    <p style="font-size: 12px; color: #6b7280; word-break: break-all;">${resetUrl}</p>
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿No has solicitado esto? Contacta con nosotros inmediatamente.<br />
      Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`;
}

export const SETUP_EMAIL_LINK_EXPIRY_DAYS = 7;

// KAIA-13282 — canonical "send setup-password" helper.
//
// Shared by the admin "send-setup-email" route (existing) and the new
// PATCH /api/admin/portal/clients/[id] path that fires when the operator
// edits a client's email. The setup URL is the `/portal/setup-password?email=…&token=…`
// page — the secure (KAIA-11500) flow, where the `token` is a 64-char hex
// secret backed by a PasswordResetToken row.
//
// Why this lives in auth-email.ts: the template + subject + body live
// next to the other auth templates, and the email-transport wrapper
// (`sendEmail`) is already here. Callers that mint the token + generate
// the URL are still responsible for that — the helper just owns the
// "render the email + push it through Resend" half of the flow.
export async function sendSetupPassword(params: {
  to: string;
  setupUrl: string;
}): Promise<void> {
  const subject = 'Activa tu acceso al portal — Kairikos';
  const text = [
    'Hola,',
    '',
    'El equipo de Kairikos te ha dado acceso al portal de cliente.',
    '',
    'Haz clic en el siguiente enlace para crear tu contraseña y acceder al portal:',
    params.setupUrl,
    '',
    `Este enlace es personal y caduca en ${SETUP_EMAIL_LINK_EXPIRY_DAYS} días.`,
    '',
    '— Equipo Kairikos',
  ].join('\n');

  await sendEmail({
    to: params.to,
    subject,
    text,
    html: buildSetupEmailHtml(params.setupUrl),
  });
}

export async function sendVerifyEmail(params: { to: string; verifyUrl: string }): Promise<void> {
  const subject = 'Confirma tu email — Kairikos';
  const text = [
    'Hola,',
    '',
    'Gracias por crear tu cuenta en Kairikos. Confirma que este es tu correo para activarla y continuar con el pago:',
    params.verifyUrl,
    '',
    'Este enlace es personal y caduca en 7 días. Hasta que lo pulses, nadie puede entrar en la cuenta.',
    '',
    '¿No has creado tú esta cuenta? No pulses el enlace: sin él la cuenta no se activa. Puedes ignorar este mensaje.',
    '',
    '— Equipo Kairikos',
  ].join('\n');

  await sendEmail({
    to: params.to,
    subject,
    text,
    html: buildVerifyEmailHtml(params.verifyUrl),
  });
}

// Seguridad (22/09/2026) — el alta del TOTP de un operador exige, además de
// la contraseña, este código enviado a su email: quien solo tenga la
// contraseña no puede registrar su propio autenticador. Ver operator-login.ts.
export async function sendOperatorEnrollmentCode(params: { to: string; code: string }): Promise<void> {
  const subject = `${params.code} es tu código para activar la verificación en dos pasos — Kairikos`;
  const text = [
    'Hola,',
    '',
    'Alguien ha entrado con tu contraseña en la vista de soporte de Kairikos y va a activar la verificación en dos pasos.',
    '',
    `Tu código: ${params.code}`,
    '',
    'Caduca en 10 minutos. Si no has sido tú, no lo compartas y cambia tu contraseña: alguien la conoce.',
    '',
    '— Equipo Kairikos',
  ].join('\n');

  await sendEmail({
    to: params.to,
    subject,
    text,
    html: `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos · Soporte</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">Activa la verificación en dos pasos</h1>
    </div>
    <p>Alguien ha entrado con tu contraseña en la vista de soporte y va a activar la verificación en dos pasos. Este es el código:</p>
    <p style="margin: 24px 0; font-size: 32px; font-weight: 700; letter-spacing: 0.3em; font-family: ui-monospace, Menlo, monospace;">${params.code}</p>
    <p style="font-size: 12px; color: #6b7280;">Caduca en 10 minutos.</p>
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿No has sido tú? No compartas el código y cambia tu contraseña: alguien la conoce.<br />
      Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`,
  });
}

// Revisión de seguridad del 22/09/2026 — el alta de autoservicio contesta
// igual tanto si el email es nuevo como si ya tiene cuenta (así no delata
// quién es cliente). La diferencia llega aquí, al buzón del dueño real: en
// vez del enlace de activación, un aviso con la entrada y el "he olvidado
// mi contraseña". Si el alta no la hizo él, no tiene que hacer nada.
export async function sendAccountExistsEmail(params: { to: string; loginUrl: string; forgotUrl: string }): Promise<void> {
  const subject = 'Ya tienes una cuenta en Kairikos';
  const text = [
    'Hola,',
    '',
    'Alguien ha intentado crear una cuenta en Kairikos con este correo, pero ya tienes una.',
    '',
    `Para entrar: ${params.loginUrl}`,
    `Si no recuerdas la contraseña: ${params.forgotUrl}`,
    '',
    'Si no has sido tú, no tienes que hacer nada: tu cuenta sigue igual.',
    '',
    '— Equipo Kairikos',
  ].join('\n');
  const html = `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">Ya tienes una cuenta</h1>
    </div>
    <p>Hola,</p>
    <p>Alguien ha intentado crear una cuenta en Kairikos con este correo, pero ya tienes una.</p>
    <p style="margin: 28px 0;">
      <a href="${params.loginUrl}" style="background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block; font-weight: 600;">
        Entrar en el portal
      </a>
    </p>
    <p style="font-size: 12px; color: #6b7280;">¿No recuerdas la contraseña? <a href="${params.forgotUrl}">Restablécela aquí</a>.</p>
    <p style="font-size: 12px; color: #6b7280;">Si no has sido tú, no tienes que hacer nada: tu cuenta sigue igual.</p>
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿Necesitas ayuda? Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`;
  await sendEmail({ to: params.to, subject, text, html });
}

// 26/12/2026 — cambio del email de contacto con confirmación
// (lib/client-email-change.ts). Tres correos con el mismo armazón: el enlace a
// la dirección nueva, el aviso a la anterior, y el que recibe la nueva si ya es
// de otra cuenta (la respuesta del portal es la misma en los dos casos).
function accountNoticeHtml(title: string, paragraphs: string[], button?: { url: string; label: string }): string {
  return `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">${title}</h1>
    </div>
    ${paragraphs.map((p) => `<p>${p}</p>`).join('\n    ')}
    ${
      button
        ? `<p style="margin: 28px 0;">
      <a href="${button.url}" style="background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block; font-weight: 600;">
        ${button.label}
      </a>
    </p>
    <p style="font-size: 12px; color: #6b7280; word-break: break-all;">${button.url}</p>`
        : ''
    }
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      ¿Necesitas ayuda? Escríbenos a <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
    </p>
  </body>
</html>`;
}

async function sendAccountNotice(params: {
  to: string;
  subject: string;
  title: string;
  paragraphs: string[];
  button?: { url: string; label: string };
}): Promise<void> {
  await sendEmail({
    to: params.to,
    subject: params.subject,
    text: [
      'Hola,',
      '',
      ...params.paragraphs.flatMap((p) => [p, '']),
      ...(params.button ? [params.button.url, ''] : []),
      '— Equipo Kairikos',
    ].join('\n'),
    html: accountNoticeHtml(params.title, ['Hola,', ...params.paragraphs], params.button),
  });
}

export async function sendEmailChangeConfirmation(params: { to: string; confirmUrl: string }): Promise<void> {
  await sendAccountNotice({
    to: params.to,
    subject: 'Confirma tu nuevo email de contacto — Kairikos',
    title: 'Confirma tu nuevo email',
    paragraphs: [
      'Has pedido usar esta dirección como email de contacto de tu cuenta de Kairikos. Confírmalo desde este enlace, que caduca en 24 horas y solo sirve una vez.',
      'Si no lo has pedido tú, no pulses nada: sin el enlace no cambia nada.',
    ],
    button: { url: params.confirmUrl, label: 'Confirmar este email' },
  });
}

/** A la dirección que tenía la ficha. No dice cuál es la nueva: si la cuenta
 *  la está usando otra persona, ese dato no es para reenviarlo por correo. */
export async function sendEmailChangeNotice(params: { to: string; stage: 'requested' | 'applied' }): Promise<void> {
  const applied = params.stage === 'applied';
  await sendAccountNotice({
    to: params.to,
    subject: applied
      ? 'El email de contacto de tu cuenta ha cambiado — Kairikos'
      : 'Han pedido cambiar el email de contacto de tu cuenta — Kairikos',
    title: applied ? 'Tu email de contacto ha cambiado' : 'Cambio de email solicitado',
    paragraphs: [
      applied
        ? 'El email de contacto de tu cuenta de Kairikos ya es otro. Los avisos y las facturas dejan de llegar a esta dirección.'
        : 'Desde tu cuenta de Kairikos se ha pedido cambiar el email de contacto. El cambio no se aplica hasta que se confirme desde la dirección nueva.',
      `Si has sido tú, no tienes que hacer nada. Si no, cambia tu contraseña y escríbenos a ${SUPPORT_EMAIL}.`,
    ],
  });
}

export async function sendEmailChangeTaken(params: { to: string }): Promise<void> {
  await sendAccountNotice({
    to: params.to,
    subject: 'Tu correo ya tiene una cuenta en Kairikos',
    title: 'Este correo ya tiene una cuenta',
    paragraphs: [
      'Alguien ha intentado poner esta dirección como email de contacto de otra cuenta de Kairikos. No se ha cambiado nada: este correo ya tiene la suya.',
      'Si has sido tú y quieres juntar las dos cuentas, escríbenos. Si no, no tienes que hacer nada.',
    ],
  });
}

export {
  FROM_ADDRESS,
  SUPPORT_EMAIL,
};

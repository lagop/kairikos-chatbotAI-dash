import 'server-only';
import { notifyFromAddress } from './email-sender';

// =============================================================================
// Citas, fase A (04/12/2026) — aviso al negocio de que el chatbot ha apuntado
// una solicitud de cita. Calcado de handoff-alert-email.ts: SDK de Resend con
// import dinámico (nunca eval('require'): ver email-resend-loading.test.ts),
// nunca lanza, degrada sin RESEND_API_KEY.
//
// La solicitud ya está guardada (y su evento provisional en el calendario)
// antes de intentar el envío: un correo perdido no pierde la cita, solo
// retrasa que el negocio se entere. Y como la suite mockea el envío, que este
// correo salga de verdad solo se sabe mandando uno desde producción.
//
// Lleva lo mínimo: cuándo, qué servicio, el nombre si lo dio y el enlace. El
// contacto de la persona está en la conversación, no en el correo.
// =============================================================================

const FROM_ADDRESS = notifyFromAddress();
const PORTAL_BASE_URL = (process.env.NEXT_PUBLIC_PORTAL_URL || 'https://portal.kairikos.cloud').replace(/\/$/, '');

const CHANNEL_LABEL: Record<string, string> = {
  web: 'el chat de tu web',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface SendBookingRequestEmailInput {
  to: string;
  businessName: string;
  /** «martes, 9 de diciembre a las 10:00», el mismo texto que leyó la persona. */
  label: string;
  service: string | null;
  customerName: string | null;
  channel: string;
  conversationId: string;
  /** false si Google no aceptó el evento provisional: hay que apuntarla a mano. */
  calendarEventCreated: boolean;
}

export type SendBookingRequestEmailResult =
  | { ok: true; messageId: string }
  | { ok: true; skipped: true; messageId: null; reason: 'no_api_key' | 'no_recipient' }
  | { ok: false; error: string };

export function buildBookingRequestEmail(vars: Omit<SendBookingRequestEmailInput, 'to'>): {
  subject: string;
  text: string;
  html: string;
} {
  const channel = CHANNEL_LABEL[vars.channel] ?? vars.channel;
  const citasUrl = `${PORTAL_BASE_URL}/portal/citas`;
  const conversationUrl = `${PORTAL_BASE_URL}/portal/conversations/${vars.conversationId}`;
  const who = vars.customerName ? ` de ${vars.customerName}` : '';
  const what = vars.service ? ` (${vars.service})` : '';

  const subject = `Nueva solicitud de cita: ${vars.label}`;
  const calendarLine = vars.calendarEventCreated
    ? 'Está en tu Google Calendar como evento provisional hasta que la confirmes.'
    : 'Ojo: no se pudo apuntar en tu Google Calendar. Apúntala a mano si la confirmas.';
  const contactLine =
    'El chatbot NO le avisa cuando la confirmas: escríbele o llámale tú. Su contacto está en la conversación.';

  const lines = [
    `Hola ${vars.businessName},`,
    '',
    `El chatbot ha apuntado una solicitud de cita${who} por ${channel}: ${vars.label}${what}.`,
    '',
    calendarLine,
    contactLine,
    '',
    `Confirmar o rechazar: ${citasUrl}`,
    `Ver la conversación: ${conversationUrl}`,
    '',
    '— Kairikos',
  ];

  const html = [
    `<p>Hola ${escapeHtml(vars.businessName)},</p>`,
    `<p>El chatbot ha apuntado una solicitud de cita${escapeHtml(who)} por ${escapeHtml(channel)}: <strong>${escapeHtml(vars.label)}</strong>${escapeHtml(what)}.</p>`,
    `<p>${escapeHtml(calendarLine)}<br>${escapeHtml(contactLine)}</p>`,
    `<p><a href="${escapeHtml(citasUrl)}">Confirmar o rechazar en el portal</a> · <a href="${escapeHtml(conversationUrl)}">Ver la conversación</a></p>`,
    '<p>— Kairikos</p>',
  ].join('\n');

  return { subject, text: lines.join('\n'), html };
}

export async function sendBookingRequestEmail(input: SendBookingRequestEmailInput): Promise<SendBookingRequestEmailResult> {
  if (!input.to || !input.to.includes('@')) {
    return { ok: true, skipped: true, messageId: null, reason: 'no_recipient' };
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { ok: true, skipped: true, messageId: null, reason: 'no_api_key' };

  try {
    const { Resend } = await import('resend');
    const resend = new Resend(apiKey);
    const result = await resend.emails.send({ from: FROM_ADDRESS, to: [input.to], ...buildBookingRequestEmail(input) });
    if (result.error) return { ok: false, error: result.error.message };
    return { ok: true, messageId: result.data?.id ?? 'unknown' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown error' };
  }
}

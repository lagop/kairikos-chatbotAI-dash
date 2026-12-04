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
//
// Fase B — con reserva directa la cita llega ya confirmada y el correo es un
// aviso, no una petición. Y si la reserva directa no pudo apuntar el evento
// (el calendario falló), se quedó en solicitud: el correo lo explica, porque
// el negocio eligió «directa» y no espera tener que confirmar nada.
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
  /** false si el calendario no aceptó el evento: hay que apuntarla a mano. */
  calendarEventCreated: boolean;
  /** Reserva directa con el evento en la agenda: ya está confirmada. */
  confirmed?: boolean;
  /** Reserva directa que se quedó en solicitud porque el evento no se creó. */
  directModeFellBack?: boolean;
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

  const confirmed = vars.confirmed === true;
  const subject = confirmed ? `Nueva cita confirmada: ${vars.label}` : `Nueva solicitud de cita: ${vars.label}`;
  const intro = confirmed
    ? `El chatbot ha reservado una cita${who} por ${channel}: ${vars.label}${what}. Ya está confirmada.`
    : `El chatbot ha apuntado una solicitud de cita${who} por ${channel}: ${vars.label}${what}.`;
  const calendarLine = confirmed
    ? 'Ya está en tu calendario. Si no puedes atenderla, cancélala en el portal y avisa tú a la persona.'
    : vars.directModeFellBack
      ? 'Tienes activada la reserva directa, pero no se pudo apuntar en tu calendario, así que se ha quedado como solicitud: la persona sabe que está pendiente. Confírmala en el portal y apúntala a mano.'
      : vars.calendarEventCreated
        ? 'Está en tu calendario como evento provisional hasta que la confirmes.'
        : 'Ojo: no se pudo apuntar en tu calendario. Apúntala a mano si la confirmas.';
  const contactLine = confirmed
    ? 'El chatbot NO le avisa si la cancelas: escríbele o llámale tú. Su contacto está en la conversación.'
    : 'El chatbot NO le avisa cuando la confirmas: escríbele o llámale tú. Su contacto está en la conversación.';
  const actionLabel = confirmed ? 'Ver o cancelar' : 'Confirmar o rechazar';

  const lines = [
    `Hola ${vars.businessName},`,
    '',
    intro,
    '',
    calendarLine,
    contactLine,
    '',
    `${actionLabel}: ${citasUrl}`,
    `Ver la conversación: ${conversationUrl}`,
    '',
    '— Kairikos',
  ];

  const html = [
    `<p>Hola ${escapeHtml(vars.businessName)},</p>`,
    `<p>${escapeHtml(intro)}</p>`,
    `<p>${escapeHtml(calendarLine)}<br>${escapeHtml(contactLine)}</p>`,
    `<p><a href="${escapeHtml(citasUrl)}">${actionLabel} en el portal</a> · <a href="${escapeHtml(conversationUrl)}">Ver la conversación</a></p>`,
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

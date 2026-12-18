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
//
// Fase C — el chatbot ya avisa a la persona por su chat cuando el negocio
// decide (chatbot-booking-notices.ts): el correo lo dice, en vez de pedirle al
// negocio que avise él siempre.
//
// Cancelación desde el chat (después de la fase C) — el mismo correo avisa de
// que la propia persona canceló su cita (`cancelledByCustomer`) y de si el
// evento se pudo quitar del calendario.
//
// Cambiar de día — con `rescheduleFrom` el correo es de un cambio: «de X a
// Y». En solicitud explica que confirmar la nueva cancela la vieja y que
// rechazarla la deja como estaba.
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
  /** Negocio de salud: van el día y la hora, no el nombre ni el servicio
   *  (health-privacy.ts). Obligatorio: quien llama lo decide. */
  omitPersonalData: boolean;
  /** false si el calendario no aceptó el evento: hay que apuntarla a mano. */
  calendarEventCreated: boolean;
  /** Reserva directa con el evento en la agenda: ya está confirmada. */
  confirmed?: boolean;
  /** Reserva directa que se quedó en solicitud porque el evento no se creó. */
  directModeFellBack?: boolean;
  /** La persona canceló su cita desde el chat. Con esto,
   *  `calendarEventCreated` dice si la cita tenía evento en el calendario. */
  cancelledByCustomer?: boolean;
  /** Con cancelledByCustomer: si el evento se quitó del calendario. */
  calendarEventDeleted?: boolean;
  /** Cambiar de día: la cita vieja («martes, 9 de diciembre a las 10:00»).
   *  Con esto el correo es de un cambio, no de una cita nueva. */
  rescheduleFrom?: string;
  /** Cambio ya confirmado: qué pasó con el evento de la vieja. */
  replacedCalendar?: 'deleted' | 'none' | 'failed';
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
  // Sin conversación (se borró y la cita quedó con conversation_id a NULL) no
  // hay enlace que dar.
  const conversationUrl = vars.conversationId
    ? `${PORTAL_BASE_URL}/portal/conversations/${vars.conversationId}`
    : null;
  const who = vars.customerName && !vars.omitPersonalData ? ` de ${vars.customerName}` : '';
  const what = vars.service && !vars.omitPersonalData ? ` (${vars.service})` : '';

  if (vars.cancelledByCustomer) {
    const intro = `Se ha cancelado desde ${channel} la cita${who}: ${vars.label}${what}. La ha cancelado la propia persona en el chat.`;
    const calendarLine = !vars.calendarEventCreated
      ? 'No estaba en tu calendario.'
      : vars.calendarEventDeleted
        ? 'La hemos quitado de tu calendario.'
        : 'Ojo: no se ha podido quitar de tu calendario. Bórrala a mano.';
    const contactLine =
      !vars.calendarEventCreated || vars.calendarEventDeleted
        ? 'El hueco vuelve a estar libre para el chatbot. No tienes que hacer nada más.'
        : 'Mientras siga en tu calendario, el chatbot no ofrecerá ese hueco.';
    return composeEmail(vars.businessName, `Cita cancelada por el cliente: ${vars.label}`, intro, calendarLine, contactLine, 'Ver tus citas', citasUrl, conversationUrl);
  }

  const confirmed = vars.confirmed === true;

  if (vars.rescheduleFrom) {
    const from = vars.rescheduleFrom;
    const subject = confirmed ? `Cita cambiada: ${vars.label}` : `Solicitud de cambio de cita: ${vars.label}`;
    const intro = confirmed
      ? `El chatbot ha cambiado por ${channel} la cita${who} de ${from} a ${vars.label}${what}. La nueva ya está confirmada.`
      : `El chatbot ha apuntado por ${channel} una solicitud para cambiar la cita${who} de ${from} a ${vars.label}${what}.`;
    const calendarLine = confirmed
      ? vars.replacedCalendar === 'failed'
        ? 'La nueva ya está en tu calendario. Ojo: la anterior no se ha podido quitar; bórrala a mano.'
        : vars.replacedCalendar === 'deleted'
          ? 'La nueva ya está en tu calendario y la anterior se ha quitado.'
          : 'La nueva ya está en tu calendario.'
      : vars.directModeFellBack
        ? 'Tienes activada la reserva directa, pero la nueva no se pudo apuntar en tu calendario, así que se ha quedado como solicitud. Confírmala en el portal y apúntala a mano.'
        : vars.calendarEventCreated
          ? 'La nueva está en tu calendario como evento provisional hasta que la confirmes.'
          : 'Ojo: la nueva no se pudo apuntar en tu calendario. Apúntala a mano si la confirmas.';
    const contactLine = confirmed
      ? 'La anterior queda cancelada en el portal. No tienes que hacer nada más.'
      : `Si la confirmas, la de ${from} se cancela sola; si la rechazas, sigue en pie. El chatbot se lo dice por su chat si el canal lo permite.`;
    return composeEmail(
      vars.businessName,
      subject,
      intro,
      calendarLine,
      contactLine,
      confirmed ? 'Ver tus citas' : 'Confirmar o rechazar',
      citasUrl,
      conversationUrl,
    );
  }

  const subject = confirmed ? `Nueva cita confirmada: ${vars.label}` : `Nueva solicitud de cita: ${vars.label}`;
  const intro = confirmed
    ? `El chatbot ha reservado una cita${who} por ${channel}: ${vars.label}${what}. Ya está confirmada.`
    : `El chatbot ha apuntado una solicitud de cita${who} por ${channel}: ${vars.label}${what}.`;
  const calendarLine = confirmed
    ? 'Ya está en tu calendario. Si no puedes atenderla, cancélala en el portal.'
    : vars.directModeFellBack
      ? 'Tienes activada la reserva directa, pero no se pudo apuntar en tu calendario, así que se ha quedado como solicitud: la persona sabe que está pendiente. Confírmala en el portal y apúntala a mano.'
      : vars.calendarEventCreated
        ? 'Está en tu calendario como evento provisional hasta que la confirmes.'
        : 'Ojo: no se pudo apuntar en tu calendario. Apúntala a mano si la confirmas.';
  const contactLine = confirmed
    ? 'Si la cancelas, el chatbot se lo dice por su chat cuando el canal lo permite; si no, el portal te avisa de que lo hagas tú.'
    : 'Cuando la confirmes o la rechaces, el chatbot se lo dice por su chat si el canal lo permite; si no, el portal te avisa de que lo hagas tú.';
  const actionLabel = confirmed ? 'Ver o cancelar' : 'Confirmar o rechazar';

  return composeEmail(vars.businessName, subject, intro, calendarLine, contactLine, actionLabel, citasUrl, conversationUrl);
}

function composeEmail(
  businessName: string,
  subject: string,
  intro: string,
  calendarLine: string,
  contactLine: string,
  actionLabel: string,
  citasUrl: string,
  conversationUrl: string | null,
): { subject: string; text: string; html: string } {
  const lines = [
    `Hola ${businessName},`,
    '',
    intro,
    '',
    calendarLine,
    contactLine,
    '',
    `${actionLabel}: ${citasUrl}`,
    ...(conversationUrl ? [`Ver la conversación: ${conversationUrl}`] : []),
    '',
    '— Kairikos',
  ];

  const conversationLink = conversationUrl ? ` · <a href="${escapeHtml(conversationUrl)}">Ver la conversación</a>` : '';
  const html = [
    `<p>Hola ${escapeHtml(businessName)},</p>`,
    `<p>${escapeHtml(intro)}</p>`,
    `<p>${escapeHtml(calendarLine)}<br>${escapeHtml(contactLine)}</p>`,
    `<p><a href="${escapeHtml(citasUrl)}">${actionLabel} en el portal</a>${conversationLink}</p>`,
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

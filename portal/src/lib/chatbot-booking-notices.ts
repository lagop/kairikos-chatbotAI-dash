import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { logError } from './observability';
import { formatBookingSlotLabel } from './booking-labels';
import { deliverOnChannel, isHandoffChannel, parseRecipient, type HandoffChannel } from './chatbot-handoff';
import { isCalendarBookingInPlan, REMINDER_HOURS_OPTIONS } from './chatbot-calendar';
import { createMessageTemplate, isAccessTokenError, sendTemplate } from './whatsapp-api';
import { metaSenderFor } from './recall-messaging';
import { namesAlreadySubmitted } from './recall-templates';
import { markConnectionNeedsReconnect } from './whatsapp-health';
import { metaMessageId, recordSend } from './message-ledger';
import { openJson, sealJson } from './personal-text-crypto';

// =============================================================================
// Citas, fase C (04/12/2026) — avisar a la persona que pidió la cita, por el
// mismo canal por el que la pidió. Plan en docs/plan-citas-chatbot.md.
//
// Dos momentos:
//
//   1. Cuando el negocio DECIDE (confirmar, rechazar, cancelar) desde
//      /portal/citas. En la fase A el bot decía «el negocio te la confirmará»
//      y luego nadie se lo decía: el negocio tenía que avisar a mano. Ahora
//      decideBooking llama a notifyBookingCustomer.
//   2. Un RECORDATORIO antes de la cita (2, 24 o 48 h, lo elige el negocio en
//      el paso 12), desde el cron chatbot-bookings-tick.
//
// El texto lo escribe el portal, nunca el modelo, y queda en el transcript
// como un turno del asistente (`by: 'booking'`): el negocio lo ve en la
// conversación, y si la persona contesta, el bot sabe qué se le dijo.
//
// **La ventana de 24 horas manda.** WhatsApp, Messenger e Instagram solo
// dejan escribir texto libre en las 24 h siguientes al último mensaje de la
// persona. Un recordatorio de 24 h casi siempre cae fuera.
//   - Telegram: sin ventana, siempre texto.
//   - WhatsApp fuera de ventana: plantilla aprobada por Meta en la cuenta del
//     negocio (BOOKING_NOTICE_TEMPLATES, categoría UTILITY: es una relación ya
//     abierta, la persona pidió la cita). Se someten solas desde el cron en
//     cuanto el negocio tiene la agenda encendida y su WhatsApp conectado;
//     mientras Meta no las apruebe, `skipped_template_not_approved`.
//   - Messenger e Instagram fuera de ventana: NO se envía.
//     LIMITACIÓN ACEPTADA: las etiquetas de mensaje de Meta que permitían
//     esto (CONFIRMED_EVENT_UPDATE) no están garantizadas y Instagram solo
//     admite HUMAN_AGENT, que no es esto. Se queda en `skipped_outside_window`
//     y la pantalla le dice al negocio que avise él.
//   - Chat de la web: no hay a dónde escribir (la pestaña ya se cerró; ver
//     chatbot-handoff.ts). `skipped_no_channel`: el contacto que dejó la
//     persona está en la conversación, y el negocio avisa él.
//
// NO hay correo a la persona: en ningún canal tenemos un correo suyo con
// consentimiento para esto. El del formulario de la web se dejó para que el
// negocio la contacte, no para que Kairikos le escriba en su nombre.
//
// Un aviso nunca lanza y nunca bloquea la decisión del negocio: devuelve qué
// pasó, y quien llama lo guarda en la cita (notice_outcome, reminder_outcome).
//
// LIMITACIÓN ACEPTADA (la misma que la lista de huecos): los textos van en
// español.
// =============================================================================

export const BOOKING_NOTICE_KINDS = ['confirmed', 'unavailable', 'reminder'] as const;
export type BookingNoticeKind = (typeof BOOKING_NOTICE_KINDS)[number];

export type NoticeOutcome =
  | 'sent_text'
  | 'sent_template'
  | 'skipped_no_channel'
  | 'skipped_no_recipient'
  | 'skipped_outside_window'
  | 'skipped_template_not_approved'
  | 'failed';

export interface BookingNoticeTemplate {
  name: string;
  languageCode: 'es';
  category: 'UTILITY';
  /** El mismo texto sale como texto libre dentro de la ventana y como
   *  plantilla fuera de ella: la persona lee lo mismo por los dos caminos. */
  bodyText: string;
  bodyExamples: readonly string[];
}

// Las reglas de Meta que ya rechazaron borradores de recall (ver
// recall-templates.ts): que no termine en variable y que haya bastantes
// palabras por variable. Por eso la fecha va en medio y no al final.
export const BOOKING_NOTICE_TEMPLATES: Record<BookingNoticeKind, BookingNoticeTemplate> = {
  confirmed: {
    name: 'cita_confirmada_v1',
    languageCode: 'es',
    category: 'UTILITY',
    bodyText: 'Tu cita queda confirmada: {{1}}. Si necesitas cambiarla, responde a este mensaje.',
    bodyExamples: ['mañana (viernes 5) a las 10:00'],
  },
  unavailable: {
    name: 'cita_no_disponible_v1',
    languageCode: 'es',
    category: 'UTILITY',
    bodyText: 'Lo sentimos, tu cita no va a poder ser: {{1}}. Responde a este mensaje si quieres buscar otro hueco.',
    bodyExamples: ['martes, 9 de diciembre a las 10:00'],
  },
  reminder: {
    name: 'cita_recordatorio_v1',
    languageCode: 'es',
    category: 'UTILITY',
    bodyText: 'Te recordamos tu cita: {{1}}. Si no puedes venir o necesitas cambiarla, responde a este mensaje.',
    bodyExamples: ['mañana (viernes 5) a las 10:00'],
  },
};

/** El texto que lee la persona. Pura. */
export function bookingNoticeText(kind: BookingNoticeKind, label: string): string {
  return BOOKING_NOTICE_TEMPLATES[kind].bodyText.replace('{{1}}', label);
}

// ---------------------------------------------------------------------------
// La ventana de 24 h (pura)
// ---------------------------------------------------------------------------

export const FREEFORM_WINDOW_MS = 24 * 60 * 60_000;
/** Margen: el reloj de Meta y el nuestro no son el mismo, y un envío
 *  rechazado por un minuto es un aviso perdido. */
export const FREEFORM_WINDOW_SAFETY_MS = 30 * 60_000;

/** Cuándo escribió la persona por última vez, según el transcript. */
export function lastCustomerMessageAt(transcript: unknown): Date | null {
  if (!Array.isArray(transcript)) return null;
  let latest: number | null = null;
  for (const entry of transcript) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { role?: unknown; at?: unknown };
    if (e.role !== 'user' || typeof e.at !== 'string') continue;
    const t = Date.parse(e.at);
    if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
  }
  return latest === null ? null : new Date(latest);
}

/** ¿Se puede mandar texto libre ahora por este canal? */
export function freeformAllowed(channel: HandoffChannel, lastCustomerAt: Date | null, now: Date): boolean {
  if (channel === 'telegram') return true;
  if (!lastCustomerAt) return false;
  return now.getTime() - lastCustomerAt.getTime() < FREEFORM_WINDOW_MS - FREEFORM_WINDOW_SAFETY_MS;
}

// ---------------------------------------------------------------------------
// Enviar un aviso
// ---------------------------------------------------------------------------

export interface NotifyBookingCustomerResult {
  outcome: NoticeOutcome;
  detail?: string;
}

/**
 * Avisa a la persona de una cita. Nunca lanza. No guarda el resultado en la
 * cita: eso lo hace quien llama, que sabe en qué columna va.
 */
export async function notifyBookingCustomer(
  prisma: PrismaClient,
  input: {
    bookingId: string;
    kind: BookingNoticeKind;
    now?: Date;
    /** Una frase más, solo en texto libre (cambiar de día: «La de … queda
     *  anulada» / «Tu cita de … sigue en pie»). LIMITACIÓN ACEPTADA: la
     *  plantilla de WhatsApp fuera de las 24 h no la lleva; dice lo mismo que
     *  sin cambio de día y su «responde a este mensaje» deja preguntar. */
    note?: string;
  },
): Promise<NotifyBookingCustomerResult> {
  const now = input.now ?? new Date();
  try {
    const booking = await prisma.chatbotBooking.findUnique({
      where: { id: input.bookingId },
      select: {
        startsAt: true,
        timezone: true,
        conversation: {
          select: {
            id: true,
            clientId: true,
            clientProductId: true,
            channel: true,
            externalSessionId: true,
            startedAt: true,
            transcript: true,
          },
        },
      },
    });
    const row = booking?.conversation;
    if (!booking || !row || !isHandoffChannel(row.channel)) return { outcome: 'skipped_no_channel' };
    // Antes de enviar nada: si el historial no se puede leer, lanza y el aviso
    // cuenta como fallido. appendNoticeTurn lo reescribe entero.
    const conversation = { ...row, transcript: openJson(row.transcript) };
    const channel = row.channel;
    const recipient = parseRecipient(channel, conversation.externalSessionId);
    if (!recipient) return { outcome: 'skipped_no_recipient' };

    const label = formatBookingSlotLabel(booking.startsAt, now, booking.timezone);
    const text = input.note ? `${bookingNoticeText(input.kind, label)} ${input.note}` : bookingNoticeText(input.kind, label);

    let outcome: NoticeOutcome;
    if (freeformAllowed(channel, lastCustomerMessageAt(conversation.transcript), now)) {
      const sent = await deliverOnChannel(
        prisma,
        conversation.clientId,
        channel,
        recipient,
        text,
        conversation.clientProductId,
      );
      if (!sent.ok) return { outcome: 'failed', detail: sent.error };
      outcome = 'sent_text';
    } else if (channel === 'whatsapp') {
      const viaTemplate = await sendNoticeTemplate(prisma, {
        clientId: conversation.clientId,
        clientProductId: conversation.clientProductId,
        recipient,
        kind: input.kind,
        label,
      });
      if (viaTemplate.outcome !== 'sent_template') return viaTemplate;
      outcome = 'sent_template';
    } else {
      return { outcome: 'skipped_outside_window' };
    }

    await appendNoticeTurn(prisma, conversation, text, input.kind, outcome, now);
    return { outcome };
  } catch (err) {
    logError('chatbot_booking_notices.notify_failed', err, { bookingId: input.bookingId, kind: input.kind }, 'warn');
    return { outcome: 'failed', detail: err instanceof Error ? err.message : 'unknown_error' };
  }
}

/** La conexión de WhatsApp del chatbot, como la busca chatbot-handoff.ts. */
async function chatbotWhatsappConnection(prisma: PrismaClient, clientId: string, clientProductId: string | null) {
  return prisma.metaChannelConnection.findFirst({
    where: { clientId, channel: 'whatsapp', status: 'active', ...(clientProductId ? { clientProductId } : {}) },
    select: {
      id: true,
      externalId: true,
      status: true,
      accessTokenCiphertext: true,
      accessTokenIv: true,
      accessTokenTag: true,
    },
  });
}

async function sendNoticeTemplate(
  prisma: PrismaClient,
  input: { clientId: string; clientProductId: string | null; recipient: string; kind: BookingNoticeKind; label: string },
): Promise<NotifyBookingCustomerResult> {
  const connection = await chatbotWhatsappConnection(prisma, input.clientId, input.clientProductId);
  const sender = metaSenderFor(connection);
  if (!connection || !sender) return { outcome: 'failed', detail: 'no_connection' };

  const def = BOOKING_NOTICE_TEMPLATES[input.kind];
  const approved = await prisma.whatsappTemplate.findFirst({
    where: { connectionId: connection.id, name: def.name, languageCode: def.languageCode, status: 'APPROVED' },
    select: { id: true },
  });
  if (!approved) return { outcome: 'skipped_template_not_approved' };

  const result = await sendTemplate(sender.token, sender.phoneNumberId, input.recipient, {
    name: def.name,
    languageCode: def.languageCode,
    bodyParams: [input.label],
  });
  // Una plantilla fuera de ventana se cobra: al libro mayor, salga o no
  // (message-ledger.ts). El texto libre dentro de la ventana no pasa por aquí.
  await recordSend(prisma, {
    clientId: input.clientId,
    productCode: 'chatbot',
    channel: 'whatsapp',
    kind: 'template',
    category: def.category,
    templateName: def.name,
    toE164: input.recipient.startsWith('+') ? input.recipient : `+${input.recipient}`,
    providerMessageId: result.ok ? metaMessageId(result.data) : null,
    ok: result.ok,
    error: result.ok ? null : result.error,
  });
  if (!result.ok) {
    logError('chatbot_booking_notices.template_failed', new Error(result.error), { connectionId: connection.id, template: def.name }, 'warn');
    return { outcome: 'failed', detail: result.error };
  }
  return { outcome: 'sent_template' };
}

/**
 * El aviso queda en la conversación, como las respuestas de la bandeja
 * (chatbot-handoff.ts): primero se envía y solo después se guarda, para que
 * el historial no enseñe un mensaje que la persona no recibió.
 */
async function appendNoticeTurn(
  prisma: PrismaClient,
  conversation: { id: string; startedAt: Date; transcript: Prisma.JsonValue },
  text: string,
  kind: BookingNoticeKind,
  outcome: NoticeOutcome,
  now: Date,
): Promise<void> {
  try {
    const entries = Array.isArray(conversation.transcript) ? [...(conversation.transcript as unknown[])] : [];
    entries.push({
      role: 'assistant',
      content: text,
      at: now.toISOString(),
      by: 'booking',
      notice: kind,
      via: outcome === 'sent_template' ? 'template' : 'text',
    });
    await prisma.chatbotConversation.update({
      where: { id: conversation.id },
      data: {
        transcript: sealJson(entries as Prisma.InputJsonValue),
        duration: Math.max(0, Math.round((now.getTime() - conversation.startedAt.getTime()) / 1000)),
      },
    });
  } catch (err) {
    // El aviso ya salió: perder la línea del historial es mucho menos grave
    // que contarlo como fallido y que el negocio vuelva a avisar.
    logError('chatbot_booking_notices.transcript_failed', err, { conversationId: conversation.id }, 'warn');
  }
}

// ---------------------------------------------------------------------------
// Recordatorios: ¿toca ya? (pura)
// ---------------------------------------------------------------------------

/** Pasada esta antelación ya no se recuerda: a media hora de la cita, un
 *  «te recordamos tu cita» llega tarde o sobra. Cubre también un scheduler
 *  parado durante horas, que al volver no debe mandar recordatorios viejos. */
export const REMINDER_LATEST_BEFORE_MS = 30 * 60_000;

export type ReminderDecision = 'not_yet' | 'due' | 'skip_too_late' | 'skip_confirmed_late';

export function reminderDecision(
  booking: { startsAt: Date; decidedAt: Date | null; createdAt: Date },
  reminderHours: number,
  now: Date,
): ReminderDecision {
  const remindAt = booking.startsAt.getTime() - reminderHours * 60 * 60_000;
  // Si se confirmó cuando ya tocaba recordar (alguien reserva hoy para
  // mañana, con el recordatorio de 24 h), la propia confirmación es el aviso:
  // un recordatorio minutos después sobra.
  const confirmedAt = (booking.decidedAt ?? booking.createdAt).getTime();
  if (confirmedAt >= remindAt) return 'skip_confirmed_late';
  if (now.getTime() < remindAt) return 'not_yet';
  if (now.getTime() > booking.startsAt.getTime() - REMINDER_LATEST_BEFORE_MS) return 'skip_too_late';
  return 'due';
}

// ---------------------------------------------------------------------------
// El barrido de recordatorios (cron)
// ---------------------------------------------------------------------------

export interface ReminderSweepResult {
  considered: number;
  sent: number;
  skipped: number;
  failed: number;
}

const REMINDER_SWEEP_LIMIT = 200;

/**
 * Idempotente: el scheduler lo llama cada 5 minutos y la lógica de «¿toca
 * ya?» es reminderDecision. Cada cita se reclama UNA vez (reminder_at, con un
 * updateMany condicionado) antes de enviar: dos barridos a la vez no mandan
 * dos recordatorios, y uno fallido no se reintenta.
 */
export async function sendDueBookingReminders(
  prisma: PrismaClient,
  opts: { now?: Date } = {},
): Promise<ReminderSweepResult> {
  const now = opts.now ?? new Date();
  const result: ReminderSweepResult = { considered: 0, sent: 0, skipped: 0, failed: 0 };
  const maxHours = Math.max(...REMINDER_HOURS_OPTIONS);

  const rows = await prisma.chatbotBooking.findMany({
    where: {
      status: 'confirmada',
      reminderAt: null,
      startsAt: { gt: now, lte: new Date(now.getTime() + maxHours * 60 * 60_000) },
    },
    orderBy: { startsAt: 'asc' },
    take: REMINDER_SWEEP_LIMIT,
    select: {
      id: true,
      startsAt: true,
      decidedAt: true,
      createdAt: true,
      clientProduct: {
        select: {
          status: true,
          product: { select: { features: true } },
          chatbotCalendarConnection: { select: { reminderHours: true } },
        },
      },
    },
  });

  for (const row of rows) {
    const cp = row.clientProduct;
    const hours = cp.chatbotCalendarConnection?.reminderHours ?? null;
    // Sin recordatorios elegidos, sin agenda, o sin el permiso de la tarifa:
    // no se marca, por si el negocio los enciende antes de la cita.
    if (hours === null || cp.status !== 'active' || !isCalendarBookingInPlan(cp.product.features)) continue;

    const decision = reminderDecision(row, hours, now);
    if (decision === 'not_yet') continue;
    result.considered += 1;

    const claimed = await prisma.chatbotBooking.updateMany({
      where: { id: row.id, reminderAt: null, status: 'confirmada' },
      data: {
        reminderAt: now,
        ...(decision === 'due' ? {} : { reminderOutcome: decision === 'skip_too_late' ? 'skipped_too_late' : 'skipped_confirmed_late' }),
      },
    });
    if (claimed.count === 0) continue;
    if (decision !== 'due') {
      result.skipped += 1;
      continue;
    }

    const notice = await notifyBookingCustomer(prisma, { bookingId: row.id, kind: 'reminder', now });
    await prisma.chatbotBooking
      .update({ where: { id: row.id }, data: { reminderOutcome: notice.outcome } })
      .catch((err: unknown) => logError('chatbot_booking_notices.reminder_outcome_failed', err, { bookingId: row.id }, 'warn'));
    if (notice.outcome === 'sent_text' || notice.outcome === 'sent_template') result.sent += 1;
    else if (notice.outcome === 'failed') result.failed += 1;
    else result.skipped += 1;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Someter las plantillas (cron)
// ---------------------------------------------------------------------------

/** Mismo tope y misma razón que prospecting-templates.ts: Meta limita la
 *  creación de plantillas y el barrido corre cada 5 minutos. */
const MAX_TEMPLATE_SUBMISSIONS_PER_TICK = 10;

export interface EnsureBookingTemplatesResult {
  connections: number;
  submitted: number;
  failed: number;
}

/** Qué plantillas faltan en una conexión, dado su espejo. Pura. */
export function missingBookingNoticeTemplates(existingNames: ReadonlySet<string>): BookingNoticeTemplate[] {
  return Object.values(BOOKING_NOTICE_TEMPLATES).filter((def) => !existingNames.has(def.name));
}

/**
 * Somete las tres plantillas de aviso a la cuenta de WhatsApp de cada chatbot
 * con la agenda ENCENDIDA y del plan que la incluye. Con la agenda apagada no
 * se somete nada: un negocio que no usa citas no recibe plantillas que no ha
 * pedido (y la cuenta interna «Kairikos», la de la revisión de Meta, no se
 * toca). El estado lo trae después syncTemplateStatuses (whatsapp-health.ts,
 * en recall-tick), que ya recorre todas las cuentas de WhatsApp activas.
 */
export async function ensureBookingTemplatesSubmitted(
  prisma: PrismaClient,
  opts: { now?: Date } = {},
): Promise<EnsureBookingTemplatesResult> {
  const now = opts.now ?? new Date();
  const result: EnsureBookingTemplatesResult = { connections: 0, submitted: 0, failed: 0 };

  const agendas = await prisma.chatbotCalendarConnection.findMany({
    where: { enabled: true, clientProduct: { status: 'active' } },
    select: { clientProductId: true, clientProduct: { select: { product: { select: { features: true } } } } },
  });
  const clientProductIds = agendas
    .filter((a) => isCalendarBookingInPlan(a.clientProduct.product.features))
    .map((a) => a.clientProductId);
  if (clientProductIds.length === 0) return result;

  const connections = await prisma.metaChannelConnection.findMany({
    where: { channel: 'whatsapp', status: 'active', clientProductId: { in: clientProductIds }, wabaId: { not: null } },
    select: {
      id: true,
      clientId: true,
      wabaId: true,
      externalId: true,
      status: true,
      accessTokenCiphertext: true,
      accessTokenIv: true,
      accessTokenTag: true,
    },
  });

  let budget = MAX_TEMPLATE_SUBMISSIONS_PER_TICK;
  for (const connection of connections) {
    if (budget <= 0) break;
    if (!connection.wabaId) continue;
    const sender = metaSenderFor(connection);
    if (!sender) continue;

    const existing = await prisma.whatsappTemplate.findMany({
      where: { connectionId: connection.id },
      select: { name: true, status: true, lastCheckedAt: true },
    });
    const missing = missingBookingNoticeTemplates(namesAlreadySubmitted(existing, now));
    if (missing.length === 0) continue;
    result.connections += 1;

    for (const def of missing) {
      if (budget <= 0) break;
      budget -= 1;
      const created = await createMessageTemplate(sender.token, connection.wabaId, {
        name: def.name,
        languageCode: def.languageCode,
        category: def.category,
        bodyText: def.bodyText,
        bodyExamples: def.bodyExamples,
      });

      if (!created.ok && isAccessTokenError(created)) {
        // La conexión está muerta, no la plantilla: sin fila, y se deja de
        // intentar con ella este ciclo (igual que prospecting-templates.ts).
        await markConnectionNeedsReconnect(prisma, connection.id, created.error, now);
        result.failed += 1;
        break;
      }

      await prisma.whatsappTemplate.upsert({
        where: {
          connectionId_name_languageCode: { connectionId: connection.id, name: def.name, languageCode: def.languageCode },
        },
        create: {
          clientId: connection.clientId,
          connectionId: connection.id,
          name: def.name,
          languageCode: def.languageCode,
          metaTemplateId: created.ok ? (created.data.id ?? null) : null,
          status: created.ok ? (created.data.status ?? 'PENDING') : 'SUBMIT_FAILED',
          category: def.category,
          rejectedReason: created.ok ? null : created.error.slice(0, 500),
          lastCheckedAt: now,
        },
        update: created.ok
          ? { metaTemplateId: created.data.id ?? null, status: created.data.status ?? 'PENDING', rejectedReason: null, lastCheckedAt: now }
          : { rejectedReason: created.error.slice(0, 500), lastCheckedAt: now },
      });

      if (created.ok) {
        result.submitted += 1;
      } else {
        result.failed += 1;
        logError('chatbot_booking_notices.template_submit_failed', new Error(created.error), { connectionId: connection.id, template: def.name }, 'warn');
      }
    }
  }
  return result;
}

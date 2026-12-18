import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { logError } from './observability';
import { formatBookingSlotLabel } from './booking-labels';
import { isHandoffChannel, parseRecipient } from './chatbot-handoff';
import { canTransitionBooking, syncDecisionToCalendar } from './chatbot-bookings';
import { sendBookingRequestEmail } from './booking-request-email';
import { omitPersonalDataInEmails } from './health-privacy';
import { readText } from './personal-text-crypto';

// =============================================================================
// Citas (04/12/2026, después de la fase C): la persona cancela su cita desde
// el chat. Plan en docs/plan-citas-chatbot.md.
//
// Mismo molde que pedir cita: el modelo solo marca `cancelar` y el portal
// decide. Y en DOS pasos, como «el 2» al reservar:
//
//   1. `cancelar` sin número → el portal busca las citas de ESTA persona que
//      se pueden cancelar, las enumera debajo del mensaje del modelo y guarda
//      la lista en ese turno del transcript (`cancelOffer`).
//   2. `cancelar` con número → solo vale contra la lista del turno anterior y
//      si sigue vigente (CANCEL_OFFER_TTL_MS). Antes de cancelar se vuelve a
//      comprobar que la cita sigue siendo suya, futura y cancelable.
//
// Así un modelo que entiende mal («¿y si no puedo ir?») como mucho enseña la
// lista; para cancelar hace falta que la persona haya visto sus citas y haya
// dicho cuál. Nunca se cancela una cita que no se le enseñó en este chat.
//
// **Quién es «esta persona» lo dice la plataforma, nunca el modelo.**
//   - WhatsApp, Telegram, Messenger, Instagram: el identificador estable de
//     quien escribe (el mismo que la ruta pone en externalSessionId,
//     `<canal>-<id>-<timestamp>`). Valen las citas pedidas desde ese mismo
//     número o chat, en cualquier conversación de ESTE chatbot, aunque sea de
//     hace días (lo normal: le llega el recordatorio y contesta «cancélala»).
//     Se comprueba con parseRecipient que el id coincide entero, no solo el
//     prefijo.
//   - Chat de la web: no hay identidad estable, solo la sesión de la pestaña.
//     Valen solo las citas pedidas en ESTA misma conversación. LIMITACIÓN
//     ACEPTADA: quien vuelve otro día a la web no puede cancelar desde el chat
//     (el bot le pasa con el negocio, como antes).
//
// Al cancelar: estado 'cancelada' (con updateMany condicionado: si el negocio
// la estaba decidiendo a la vez, gana quien llegó primero), auditoría con
// actor `bot:<canal>`, el evento se borra del calendario y el negocio recibe
// un correo. Como con la reserva directa, «queda cancelada» lo escribe el
// portal y solo cuando lo está.
// =============================================================================

/** La lista caduca antes que la de huecos: «el 1» de mañana ya no se
 *  refiere a lo que vio hoy. */
export const CANCEL_OFFER_TTL_MS = 2 * 60 * 60_000;
export const MAX_CANCEL_ITEMS = 5;

const CANCELLABLE_STATUSES = ['solicitada', 'confirmada'];

export interface CancelOfferItem {
  n: number;
  bookingId: string;
  label: string;
}

export interface CancelOffer {
  createdAt: string;
  items: CancelOfferItem[];
}

/** De quién son las citas que se pueden cancelar en este turno. */
export type CancelScope =
  | { kind: 'person'; channel: string; recipient: string; sessionPrefix: string }
  | { kind: 'conversation'; conversationId: string };

/**
 * Pura. En los canales con identidad estable, la persona (sacada del prefijo
 * de sesión que construye la ruta del canal); en la web, la conversación.
 * null si no hay forma segura de saber quién es.
 */
export function cancelScopeFor(
  channel: string,
  key: { kind: 'exact'; externalSessionId: string } | { kind: 'inactivity'; sessionPrefix: string },
  conversationId: string | null,
): CancelScope | null {
  if (key.kind === 'inactivity' && isHandoffChannel(channel)) {
    const prefix = `${channel}-`;
    if (!key.sessionPrefix.startsWith(prefix) || !key.sessionPrefix.endsWith('-')) return null;
    const recipient = key.sessionPrefix.slice(prefix.length, -1);
    return recipient ? { kind: 'person', channel, recipient, sessionPrefix: key.sessionPrefix } : null;
  }
  return conversationId ? { kind: 'conversation', conversationId } : null;
}

// ---------------------------------------------------------------------------
// Textos (puros)
// ---------------------------------------------------------------------------

export const NO_CANCELLABLE_TEXT =
  'No veo ninguna cita pendiente pedida desde este chat. Si la pediste por otro sitio, el equipo te ayuda a cancelarla.';
export const CANCEL_UNAVAILABLE_TEXT =
  'Ahora mismo no puedo consultar tus citas. Si quieres, el equipo te ayuda a cancelarla.';

export function buildCancelListText(items: readonly CancelOfferItem[]): string {
  const lines = items.map((i) => `${i.n}. ${i.label}`);
  return items.length === 1
    ? `Tienes esta cita:\n${lines[0]}\nSi quieres cancelarla, contesta «1».`
    : `Tienes estas citas:\n${lines.join('\n')}\nDime el número de la que quieres cancelar.`;
}

export function buildCancelledText(label: string): string {
  return `Hecho: tu cita de ${label} queda cancelada.`;
}

/** La última lista de citas que el portal enseñó en esta conversación, si
 *  sigue vigente. Solo cuenta la ÚLTIMA: una anterior no se resucita. */
export function findLatestCancelOffer(entries: readonly unknown[], now: Date): CancelOffer | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    if (e.role !== 'assistant' || e.cancelOffer === undefined) continue;
    const offer = parseCancelOffer(e.cancelOffer);
    if (!offer) return null;
    const age = now.getTime() - Date.parse(offer.createdAt);
    return age >= 0 && age <= CANCEL_OFFER_TTL_MS ? offer : null;
  }
  return null;
}

function parseCancelOffer(raw: unknown): CancelOffer | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.createdAt !== 'string' || !Array.isArray(o.items)) return null;
  const items: CancelOfferItem[] = [];
  for (const it of o.items) {
    if (!it || typeof it !== 'object') return null;
    const i = it as Record<string, unknown>;
    if (typeof i.n !== 'number' || typeof i.bookingId !== 'string' || typeof i.label !== 'string') return null;
    items.push({ n: i.n, bookingId: i.bookingId, label: i.label });
  }
  return items.length > 0 ? { createdAt: o.createdAt, items } : null;
}

// ---------------------------------------------------------------------------
// Con la base de datos (no lanzan)
// ---------------------------------------------------------------------------

export interface CancellableRow {
  id: string;
  status: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  serviceName: string | null;
  customerName: string | null;
  channel: string | null;
  conversationId: string | null;
  clientProductId: string;
  calendarProvider: string;
  calendarId: string;
  externalEventId: string | null;
  conversation: { externalSessionId: string | null; channel: string | null } | null;
}

/** Las citas de esta persona en este chatbot que aún se pueden cancelar. */
export async function listCancellableBookings(
  prisma: PrismaClient,
  input: { clientProductId: string; scope: CancelScope; now: Date },
): Promise<CancellableRow[]> {
  const stored = (await prisma.chatbotBooking.findMany({
    where: {
      clientProductId: input.clientProductId,
      status: { in: CANCELLABLE_STATUSES },
      startsAt: { gt: input.now },
      ...(input.scope.kind === 'conversation'
        ? { conversationId: input.scope.conversationId }
        : { conversation: { channel: input.scope.channel, externalSessionId: { startsWith: input.scope.sessionPrefix } } }),
    },
    orderBy: { startsAt: 'asc' },
    take: 20,
    select: {
      id: true,
      status: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      serviceName: true,
      customerName: true,
      channel: true,
      conversationId: true,
      clientProductId: true,
      calendarProvider: true,
      calendarId: true,
      externalEventId: true,
      conversation: { select: { externalSessionId: true, channel: true } },
    },
  })) as CancellableRow[];
  // Ilegible sale como si no estuviera: esto se le escribe a la persona, y la
  // fecha basta para reconocer la cita.
  const rows = stored.map((r) => ({
    ...r,
    serviceName: readText(r.serviceName, 'ChatbotBooking.serviceName', null),
    customerName: readText(r.customerName, 'ChatbotBooking.customerName', null),
  }));

  if (input.scope.kind === 'conversation') return rows;
  // El prefijo solo no basta: el id de quien escribe tiene que coincidir
  // entero (un id que contuviera guiones no puede colarse por el prefijo).
  const { channel, recipient } = input.scope;
  return rows.filter((r) => parseRecipient(channel, r.conversation?.externalSessionId ?? null) === recipient);
}

export function labelForBooking(row: { startsAt: Date; timezone: string; serviceName: string | null }, now: Date): string {
  const when = formatBookingSlotLabel(row.startsAt, now, row.timezone);
  return row.serviceName ? `${when} (${row.serviceName})` : when;
}

export type OfferCancellationResult =
  | { ok: true; text: string; offer: CancelOffer }
  | { ok: false; reason: 'none' | 'unavailable'; text: string };

/** Paso 1: enumerar sus citas. */
export async function offerCancellation(
  prisma: PrismaClient,
  input: { clientProductId: string; scope: CancelScope | null; now: Date },
): Promise<OfferCancellationResult> {
  if (!input.scope) return { ok: false, reason: 'none', text: NO_CANCELLABLE_TEXT };
  try {
    const rows = await listCancellableBookings(prisma, { clientProductId: input.clientProductId, scope: input.scope, now: input.now });
    if (rows.length === 0) return { ok: false, reason: 'none', text: NO_CANCELLABLE_TEXT };
    const items = rows.slice(0, MAX_CANCEL_ITEMS).map((r, i) => ({ n: i + 1, bookingId: r.id, label: labelForBooking(r, input.now) }));
    return { ok: true, text: buildCancelListText(items), offer: { createdAt: input.now.toISOString(), items } };
  } catch (err) {
    logError('chatbot_booking_cancel.offer_failed', err, { clientProductId: input.clientProductId }, 'warn');
    return { ok: false, reason: 'unavailable', text: CANCEL_UNAVAILABLE_TEXT };
  }
}

export type CancelFromChatResult =
  | { ok: true; text: string; bookingId: string; calendarSynced: boolean }
  | { ok: false; reason: 'invalid_choice' | 'gone' | 'unavailable'; text: string; offer?: CancelOffer };

/**
 * Paso 2: cancelar la que eligió de la lista. Vuelve a comprobar que sigue
 * siendo suya, futura y cancelable; si no, enseña la lista de nuevo.
 */
export async function cancelBookingFromChat(
  prisma: PrismaClient,
  input: {
    clientId: string;
    clientProductId: string;
    scope: CancelScope | null;
    offer: CancelOffer;
    choice: number;
    channel: string;
    businessName: string;
    now: Date;
  },
): Promise<CancelFromChatResult> {
  const chosen = input.offer.items.find((i) => i.n === input.choice);
  if (!chosen) {
    return { ok: false, reason: 'invalid_choice', text: `No tengo ninguna cita con ese número. ${buildCancelListText(input.offer.items)}`, offer: input.offer };
  }
  if (!input.scope) return { ok: false, reason: 'gone', text: NO_CANCELLABLE_TEXT };

  try {
    const rows = await listCancellableBookings(prisma, { clientProductId: input.clientProductId, scope: input.scope, now: input.now });
    const row = rows.find((r) => r.id === chosen.bookingId);
    if (!row || !canTransitionBooking(row.status, 'cancelada')) {
      // Ya no está: la canceló el negocio, ya pasó o cambió de estado.
      const again = await offerCancellation(prisma, { clientProductId: input.clientProductId, scope: input.scope, now: input.now });
      const lead = 'Esa cita ya no se puede cancelar desde aquí (puede que ya esté cancelada).';
      return again.ok
        ? { ok: false, reason: 'gone', text: `${lead} ${again.text}`, offer: again.offer }
        : { ok: false, reason: 'gone', text: lead };
    }

    // Condicionado al estado que se leyó: si el negocio la decidió a la vez,
    // no se pisa su decisión.
    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.chatbotBooking.updateMany({
        where: { id: row.id, status: row.status },
        data: { status: 'cancelada', decidedAt: input.now },
      });
      if (res.count === 0) return false;
      await tx.chatbotBookingAudit.create({
        data: {
          bookingId: row.id,
          clientId: input.clientId,
          action: 'cancelled',
          fromStatus: row.status,
          toStatus: 'cancelada',
          actorId: `bot:${input.channel}`,
        },
      });
      return true;
    });
    if (!updated) {
      return { ok: false, reason: 'gone', text: 'Esa cita acaba de cambiar de estado. Si necesitas algo más, el equipo te ayuda.' };
    }

    const calendarSynced = await syncDecisionToCalendar(prisma, row, 'cancelada');
    const label = labelForBooking(row, input.now);
    await notifyBusinessOfCancellation(prisma, {
      clientId: input.clientId,
      businessName: input.businessName,
      label: formatBookingSlotLabel(row.startsAt, input.now, row.timezone),
      service: row.serviceName,
      customerName: row.customerName,
      channel: input.channel,
      conversationId: row.conversationId,
      calendarEventDeleted: calendarSynced,
      hadCalendarEvent: Boolean(row.externalEventId),
    });
    return { ok: true, text: buildCancelledText(label), bookingId: row.id, calendarSynced };
  } catch (err) {
    logError('chatbot_booking_cancel.cancel_failed', err, { bookingId: chosen.bookingId }, 'warn');
    return { ok: false, reason: 'unavailable', text: CANCEL_UNAVAILABLE_TEXT };
  }
}

async function notifyBusinessOfCancellation(
  prisma: PrismaClient,
  vars: {
    clientId: string;
    businessName: string;
    label: string;
    service: string | null;
    customerName: string | null;
    channel: string;
    conversationId: string | null;
    calendarEventDeleted: boolean;
    hadCalendarEvent: boolean;
  },
): Promise<void> {
  try {
    const client = await prisma.chatbotClient.findUnique({ where: { id: vars.clientId }, select: { email: true } });
    if (!client?.email) return;
    const result = await sendBookingRequestEmail({
      to: client.email,
      businessName: vars.businessName,
      label: vars.label,
      service: vars.service,
      customerName: vars.customerName,
      channel: vars.channel,
      conversationId: vars.conversationId ?? '',  // vacío: el correo omite el enlace
      calendarEventCreated: vars.hadCalendarEvent,
      cancelledByCustomer: true,
      omitPersonalData: await omitPersonalDataInEmails(prisma, vars.clientId),
      calendarEventDeleted: vars.calendarEventDeleted,
    });
    if (!result.ok) {
      logError('chatbot_booking_cancel.notify_failed', new Error(result.error), { clientId: vars.clientId }, 'warn');
    }
  } catch (err) {
    logError('chatbot_booking_cancel.notify_failed', err, { clientId: vars.clientId }, 'warn');
  }
}

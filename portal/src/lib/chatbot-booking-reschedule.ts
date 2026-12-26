import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { logError } from './observability';
import {
  buildRescheduleLead,
  offerCalendarSlots,
  type BookingOffer,
  type BookingPreference,
  type CalendarTurnContext,
} from './chatbot-bookings';
import {
  MAX_CANCEL_ITEMS,
  labelForBooking,
  listCancellableBookings,
  type CancelOffer,
  type CancelOfferItem,
  type CancelScope,
  type CancellableRow,
} from './chatbot-booking-cancel';

// =============================================================================
// Citas (04/12/2026, después de cancelar desde el chat): la persona cambia su
// cita de día desde el chat. Plan en docs/plan-citas-chatbot.md.
//
// Es pedir una cita nueva que SUSTITUYE a otra, con las piezas que ya había:
//
//   1. El modelo marca `cambiar`. El portal busca las citas de esta persona
//      con las mismas reglas de identidad que al cancelar
//      (chatbot-booking-cancel.ts: su número o chat; en la web, solo su
//      conversación).
//      - Si tiene una, ofrece directamente huecos para ella.
//      - Si tiene varias, las enumera (la lista se guarda como la de cancelar,
//        `cancelOffer`) y espera a que diga cuál: `cambiar` con número.
//      Ofrecer huecos no cambia nada, por eso con una sola cita no hace falta
//      el paso de la lista que sí exige cancelar.
//   2. Los huecos van con el servicio y la duración de la cita vieja, y la
//      oferta lleva `replaces`. Al reservar (`reservar`, como siempre) se
//      vuelve a comprobar que la vieja sigue siendo suya y activa.
//   3. La nueva se crea con replacesBookingId.
//      - Si queda confirmada al momento (reserva directa con el evento en la
//        agenda), la vieja se anula en ese paso.
//      - En modo solicitud, la vieja SIGUE EN PIE hasta que el negocio
//        confirme la nueva (decideBooking la anula entonces). Si la rechaza,
//        la persona conserva la que tenía y el aviso se lo dice.
//      Nunca se queda sin cita por un cambio que no salió.
//
// LIMITACIONES ACEPTADAS:
//   - La cita vieja ocupa su hueco mientras se busca la nueva, así que no se
//     puede mover a una hora que se solape con ella (de las 10:00 a las 10:30
//     del mismo día). Lo normal es cambiar de día; lo otro, con el negocio.
//   - Una búsqueda (`cita`) justo después de una oferta de cambio sigue siendo
//     el cambio («mejor el jueves»). Quien quiera, además, otra cita aparte en
//     ese momento la pide después de cerrar el cambio.
// =============================================================================

export const NO_RESCHEDULABLE_TEXT =
  'No veo ninguna cita pendiente pedida desde este chat. Si la pediste por otro sitio, el equipo te ayuda a cambiarla.';
export const RESCHEDULE_UNAVAILABLE_TEXT =
  'Ahora mismo no puedo consultar tus citas. Si quieres, el equipo te ayuda a cambiarla.';

export function buildRescheduleListText(items: readonly CancelOfferItem[]): string {
  return `Tienes estas citas:\n${items.map((i) => `${i.n}. ${i.label}`).join('\n')}\nDime el número de la que quieres cambiar.`;
}

export type OfferRescheduleResult =
  /** Huecos para la cita elegida: guardar `offer` como bookingOffer. */
  | { kind: 'slots'; text: string; offer: BookingOffer }
  /** Tiene varias: guardar `list` como cancelOffer y esperar el número. */
  | { kind: 'list'; text: string; list: CancelOffer }
  /** Nada que ofrecer (sin citas, sin huecos o la agenda no contesta). */
  | { kind: 'none'; text: string };

/** Duración de la cita vieja, para buscar huecos del mismo tamaño. */
function durationOf(row: { startsAt: Date; endsAt: Date }): number {
  return Math.max(5, Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000));
}

function listResult(rows: readonly CancellableRow[], now: Date, lead?: string): OfferRescheduleResult {
  const items = rows.slice(0, MAX_CANCEL_ITEMS).map((r, i) => ({ n: i + 1, bookingId: r.id, label: labelForBooking(r, now) }));
  const text = buildRescheduleListText(items);
  return { kind: 'list', text: lead ? `${lead} ${text}` : text, list: { createdAt: now.toISOString(), items } };
}

/** Huecos para cambiar `row`, con su servicio y su duración. Pública para
 *  la búsqueda que sigue a una oferta de cambio («mejor el jueves»). */
export async function offerSlotsToReplace(
  prisma: PrismaClient,
  ctx: CalendarTurnContext,
  input: {
    replaces: { bookingId: string; label: string };
    service: { name: string | null; durationMinutes: number };
    preference: BookingPreference;
  },
): Promise<OfferRescheduleResult> {
  const result = await offerCalendarSlots(prisma, ctx, { service: input.service, preference: input.preference });
  if (!result.ok) return { kind: 'none', text: result.text };
  return {
    kind: 'slots',
    text: `${buildRescheduleLead(input.replaces.label)}\n${result.text}`,
    offer: { ...result.offer, replaces: input.replaces },
  };
}

/**
 * `cambiar` del modelo. Con `choice` y una lista vigente, la de ese número;
 * sin número, la única que tenga o la lista para que elija. No cambia nada:
 * solo ofrece. No lanza.
 */
export async function offerReschedule(
  prisma: PrismaClient,
  ctx: CalendarTurnContext,
  input: {
    scope: CancelScope | null;
    list: CancelOffer | null;
    choice: number | null;
    preference: BookingPreference;
  },
): Promise<OfferRescheduleResult> {
  if (!input.scope) return { kind: 'none', text: NO_RESCHEDULABLE_TEXT };
  const now = ctx.now;
  try {
    const rows = await listCancellableBookings(prisma, {
      clientProductId: ctx.calendar.clientProductId,
      scope: input.scope,
      now,
    });
    if (rows.length === 0) return { kind: 'none', text: NO_RESCHEDULABLE_TEXT };

    let target: CancellableRow | undefined;
    if (input.choice !== null && input.list) {
      const item = input.list.items.find((i) => i.n === input.choice);
      if (!item) return listResult(rows, now, 'No tengo ninguna cita con ese número.');
      target = rows.find((r) => r.id === item.bookingId);
      if (!target) return listResult(rows, now, 'Esa cita ya no se puede cambiar desde aquí (puede que ya esté cancelada).');
    } else if (rows.length === 1) {
      target = rows[0];
    } else {
      return listResult(rows, now);
    }

    return await offerSlotsToReplace(prisma, ctx, {
      replaces: { bookingId: target.id, label: labelForBooking(target, now) },
      service: { name: target.serviceName, durationMinutes: durationOf(target) },
      preference: input.preference,
    });
  } catch (err) {
    logError('chatbot_booking_reschedule.offer_failed', err, { clientProductId: ctx.calendar.clientProductId }, 'warn');
    return { kind: 'none', text: RESCHEDULE_UNAVAILABLE_TEXT };
  }
}

/**
 * Antes de reservar el hueco nuevo: ¿la cita que sustituye sigue siendo de
 * esta persona, activa y futura? Con su etiqueta recalculada («mañana» de
 * ayer ya no es mañana). null = ya no hay nada que sustituir y la nueva va
 * como una cita más. No lanza.
 */
export async function resolveReplacement(
  prisma: PrismaClient,
  input: { clientProductId: string; scope: CancelScope | null; bookingId: string; now: Date },
): Promise<{ bookingId: string; label: string } | null> {
  if (!input.scope) return null;
  try {
    const rows = await listCancellableBookings(prisma, {
      clientProductId: input.clientProductId,
      scope: input.scope,
      now: input.now,
    });
    const row = rows.find((r) => r.id === input.bookingId);
    return row ? { bookingId: row.id, label: labelForBooking(row, input.now) } : null;
  } catch (err) {
    logError('chatbot_booking_reschedule.resolve_failed', err, { bookingId: input.bookingId }, 'warn');
    return null;
  }
}

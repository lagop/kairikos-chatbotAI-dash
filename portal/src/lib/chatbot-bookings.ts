import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { logError } from './observability';
import type { BusinessHours } from './recall-hours';
import { findAvailableSlots, isSlotStillFree, type BusyInterval, type Slot } from './booking-slots';
import { calendarProvider } from './calendar-provider';
import { getCalendarAccess, type BookingMode, type CalendarForBot } from './chatbot-calendar';
import { sendBookingRequestEmail } from './booking-request-email';
import { omitPersonalDataInEmails } from './health-privacy';
import { localParts, formatBookingSlotLabel } from './booking-labels';
import { notifyBookingCustomer, type NoticeOutcome } from './chatbot-booking-notices';
import { openText, readText, sealText } from './personal-text-crypto';

// =============================================================================
// Citas, fase A (04/12/2026) — huecos libres y solicitudes de cita desde el
// chatbot. Plan en docs/plan-citas-chatbot.md.
//
// La regla de la casa, «el portal decide y la IA solo interpreta», llevada
// hasta el final:
//
//   1. El modelo NO ve el calendario. Cuando alguien quiere cita, marca
//      `cita` con el servicio (de la lista del paso 3) y, si la persona lo
//      dice, desde qué día y si prefiere mañana o tarde.
//   2. El portal pregunta al calendario qué está ocupado, calcula los huecos
//      (booking-slots.ts) y AÑADE él la lista numerada debajo del mensaje del
//      modelo. El modelo no escribe ni una hora.
//   3. Cuando la persona elige, el modelo marca `reservar` con el número, y
//      el portal vuelve a preguntar al calendario justo antes de apuntarla (dos
//      personas pueden querer el mismo hueco).
//   4. Se apunta como SOLICITUD: un evento provisional en el calendario del
//      negocio y una fila 'solicitada'. La confirma el negocio desde el portal.
//   5. Fase B — o, si el negocio eligió la reserva DIRECTA, queda confirmada
//      al momento. Pero solo si el evento llega a su calendario: si el
//      proveedor falla, se queda en solicitud y la persona lo lee así. «Tu
//      cita queda confirmada» solo se dice cuando está en la agenda.
//
// Por qué NO hay una segunda llamada al modelo con los huecos (el plan la
// proponía): la lista la escribe el código, así que no puede inventarse una
// hora, cuesta la mitad, tarda la mitad y es el mismo patrón que ya funciona
// en producción con las devoluciones de llamada de recall (recall-slots.ts:
// lista numerada y «contesta con el número»).
//
// LIMITACIÓN ACEPTADA: los textos que añade el portal están en español. El bot
// contesta en el idioma de la persona, pero la lista de huecos y el acuse no.
// Para la fase A (clínicas y oficios de Canarias, en español) vale; antes de
// venderlo a turismo hay que traducirlos.
// =============================================================================

export const MAX_OFFERED_BOOKING_SLOTS = 3;
/** Separación mínima entre las opciones, como en recall-slots.ts: «10:00,
 *  10:30 y 11:00» no es elegir. */
export const BOOKING_SLOT_SPACING_MINUTES = 120;
/** Una oferta más vieja que esto ya no vale: «el 2» de mañana no puede
 *  apuntar un hueco que se calculó ayer. */
export const OFFER_TTL_MS = 24 * 60 * 60_000;
/** Mañana = empieza antes de las 14:00 (hora local); tarde = a partir de ahí. */
const AFTERNOON_FROM_HOUR = 14;

export type Franja = 'manana' | 'tarde';

export interface BookingPreference {
  /** AAAA-MM-DD, día local desde el que buscar. */
  desde: string | null;
  franja: Franja | null;
}

export interface OfferedSlot {
  start: string;
  end: string;
  label: string;
}

/** Lo que se guarda en el turno del bot (transcript) junto al texto. */
export interface BookingOffer {
  service: string | null;
  durationMinutes: number;
  createdAt: string;
  slots: OfferedSlot[];
  /** Cambiar de día (chatbot-booking-reschedule.ts): la cita que la nueva
   *  sustituirá. Al reservar se vuelve a comprobar que sigue siendo de esta
   *  persona y activa; el `label` es solo para el texto de la oferta. */
  replaces?: { bookingId: string; label: string };
}

// ---------------------------------------------------------------------------
// Estados
// ---------------------------------------------------------------------------

/** Valores de ChatbotBooking.status (texto libre; ver el comentario del modelo). */
export const BOOKING_STATUSES = ['solicitada', 'confirmada', 'rechazada', 'cancelada'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

const TRANSITIONS: Readonly<Record<string, readonly BookingStatus[]>> = {
  solicitada: ['confirmada', 'rechazada', 'cancelada'],
  confirmada: ['cancelada'],
  rechazada: [],
  cancelada: [],
};

export function canTransitionBooking(from: string, to: string): boolean {
  return (TRANSITIONS[from] ?? []).includes(to as BookingStatus);
}

/** Las que ocupan hueco: una solicitud pendiente también, o dos personas
 *  pedirían el mismo. */
const ACTIVE_STATUSES: BookingStatus[] = ['solicitada', 'confirmada'];

// Las fechas en la hora del negocio viven en booking-labels.ts (fase C); se
// reexportan para quien ya las importaba de aquí.
export { formatBookingSlotLabel, bookingTodayLine } from './booking-labels';

// ---------------------------------------------------------------------------
// Elegir qué ofrecer (pura)
// ---------------------------------------------------------------------------

function matchesPreference(slot: Slot, pref: BookingPreference, timezone: string): boolean {
  const local = localParts(slot.start, timezone);
  if (pref.desde && local.date < pref.desde) return false;
  if (pref.franja === 'manana' && local.hour >= AFTERNOON_FROM_HOUR) return false;
  if (pref.franja === 'tarde' && local.hour < AFTERNOON_FROM_HOUR) return false;
  return true;
}

function pickSpaced(slots: readonly Slot[], max: number): Slot[] {
  const picked: Slot[] = [];
  const spacing = BOOKING_SLOT_SPACING_MINUTES * 60_000;
  for (const slot of slots) {
    if (picked.length >= max) break;
    const last = picked[picked.length - 1];
    if (!last || slot.start.getTime() - last.start.getTime() >= spacing) picked.push(slot);
  }
  return picked;
}

/**
 * Hasta tres huecos separados entre sí, los primeros que encajen con lo que
 * pidió la persona. Si con su preferencia no hay ninguno, los primeros libres
 * sin ella (`matchedPreference: false`, y el texto lo dice): mejor ofrecer el
 * jueves que contestar «no hay nada» a quien pidió el martes.
 */
export function selectOfferedSlots(
  slots: readonly Slot[],
  pref: BookingPreference,
  timezone: string,
  max = MAX_OFFERED_BOOKING_SLOTS,
): { slots: Slot[]; matchedPreference: boolean } {
  const hasPreference = Boolean(pref.desde || pref.franja);
  if (hasPreference) {
    const filtered = pickSpaced(slots.filter((s) => matchesPreference(s, pref, timezone)), max);
    if (filtered.length > 0) return { slots: filtered, matchedPreference: true };
  }
  return { slots: pickSpaced(slots, max), matchedPreference: !hasPreference };
}

// ---------------------------------------------------------------------------
// Servicios (puras)
// ---------------------------------------------------------------------------

export interface BookableService {
  name: string;
  durationMinutes: number | null;
}

/** Los servicios del paso 3 (bloque `servicios` de la configuración). */
export function bookableServices(serviciosBlock: Record<string, unknown> | null | undefined): BookableService[] {
  const list = serviciosBlock?.servicios;
  if (!Array.isArray(list)) return [];
  const out: BookableService[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Record<string, unknown>;
    if (typeof s.nombre !== 'string' || !s.nombre.trim()) continue;
    const d = typeof s.duracion_min === 'number' && Number.isFinite(s.duracion_min) && s.duracion_min > 0 ? s.duracion_min : null;
    out.push({ name: s.nombre.trim(), durationMinutes: d });
  }
  return out;
}

const normalize = (v: string) =>
  v
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** El servicio que nombró el modelo, si está en la lista; si no, ninguno (y
 *  la duración por defecto). Nunca se apunta un servicio que el negocio no
 *  tiene, ni se fía de una duración que no haya escrito él. */
export function resolveBookingService(
  requested: string | null,
  services: readonly BookableService[],
  defaultDurationMinutes: number,
): { name: string | null; durationMinutes: number } {
  if (requested) {
    const wanted = normalize(requested);
    const match = services.find((s) => normalize(s.name) === wanted);
    if (match) return { name: match.name, durationMinutes: match.durationMinutes ?? defaultDurationMinutes };
  }
  return { name: null, durationMinutes: defaultDurationMinutes };
}

// ---------------------------------------------------------------------------
// Textos que añade el portal (puros)
// ---------------------------------------------------------------------------

export function buildOfferText(input: {
  service: string | null;
  slots: readonly OfferedSlot[];
  matchedPreference: boolean;
  mode?: BookingMode;
}): string {
  const head = input.matchedPreference
    ? `Huecos libres${input.service ? ` para ${input.service}` : ''}:`
    : `Con esa preferencia no veo huecos libres. Los primeros que hay${input.service ? ` para ${input.service}` : ''}:`;
  const list = input.slots.map((s, i) => `${i + 1}) ${s.label}`).join('\n');
  const ask =
    input.mode === 'directa'
      ? 'Dime el número del que prefieras y te la reservo.'
      : 'Dime el número del que prefieras y lo apunto como solicitud; el negocio te la confirmará.';
  return `${head}\n${list}\n\n${ask}`;
}

export const NO_SLOTS_TEXT =
  'Ahora mismo no veo huecos libres en la agenda para los próximos días. Si quieres, el equipo te busca uno.';
export const CALENDAR_UNAVAILABLE_TEXT =
  'Ahora mismo no puedo consultar la agenda. Si quieres, el equipo te busca un hueco.';

export function buildRequestedText(label: string, byForm: boolean): string {
  const base = `He apuntado tu solicitud de cita para ${label}. Todavía no está confirmada: el negocio la revisará y te la confirmará.`;
  return byForm ? `${base} Déjanos un teléfono o un correo en el formulario para que puedan avisarte.` : base;
}

/** Fase B — reserva directa con el evento ya en la agenda del negocio. */
export function buildConfirmedText(label: string, byForm: boolean): string {
  const base = `Listo: tu cita queda confirmada para ${label}.`;
  return byForm ? `${base} Déjanos un teléfono o un correo en el formulario por si el negocio necesita contactarte.` : base;
}

/** Cambiar de día — la línea que va encima de los huecos. */
export function buildRescheduleLead(oldLabel: string): string {
  return `Cambio de tu cita de ${oldLabel}.`;
}

/** Cambiar de día con la nueva ya confirmada (reserva directa): la vieja se
 *  anuló en ese mismo paso. */
export function buildRescheduledText(newLabel: string, oldLabel: string, byForm: boolean): string {
  const base = `Listo: tu cita pasa a ${newLabel}. La de ${oldLabel} queda anulada.`;
  return byForm ? `${base} Déjanos un teléfono o un correo en el formulario por si el negocio necesita contactarte.` : base;
}

/** Cambiar de día en modo solicitud: la vieja sigue hasta que el negocio
 *  confirme la nueva. Decírselo evita que deje de ir a la que sí tiene. */
export function buildRescheduleRequestedText(newLabel: string, oldLabel: string, byForm: boolean): string {
  const base = `He pedido el cambio de tu cita a ${newLabel}. Hasta que el negocio lo confirme, tu cita de ${oldLabel} sigue en pie.`;
  return byForm ? `${base} Déjanos un teléfono o un correo en el formulario para que puedan avisarte.` : base;
}

export function buildAlreadyRequestedText(label: string, confirmed = false): string {
  return confirmed
    ? `Ya tienes la cita confirmada para ${label}.`
    : `Ya tengo apuntada tu solicitud para ${label}. El negocio la revisará y te la confirmará.`;
}

/** El texto que el portal añade debajo del del modelo. Si el modelo escribió
 *  algo, va primero; el bloque del portal siempre al final. */
export function appendPortalText(reply: string, portalText: string): string {
  const text = reply.trim();
  return text ? `${text}\n\n${portalText}` : portalText;
}

// ---------------------------------------------------------------------------
// La oferta en el transcript (pura)
// ---------------------------------------------------------------------------

function parseOffer(raw: unknown): BookingOffer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.createdAt !== 'string' || !Array.isArray(o.slots)) return null;
  if (typeof o.durationMinutes !== 'number') return null;
  const slots: OfferedSlot[] = [];
  for (const s of o.slots) {
    if (!s || typeof s !== 'object') return null;
    const { start, end, label } = s as Record<string, unknown>;
    if (typeof start !== 'string' || typeof end !== 'string' || typeof label !== 'string') return null;
    if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return null;
    slots.push({ start, end, label });
  }
  if (slots.length === 0) return null;
  const r = o.replaces as Record<string, unknown> | undefined;
  const replaces =
    r && typeof r === 'object' && typeof r.bookingId === 'string' && typeof r.label === 'string'
      ? { bookingId: r.bookingId, label: r.label }
      : null;
  return {
    service: typeof o.service === 'string' ? o.service : null,
    durationMinutes: o.durationMinutes,
    createdAt: o.createdAt,
    slots,
    ...(replaces ? { replaces } : {}),
  };
}

/**
 * La última oferta de huecos de esta conversación, si sigue vigente. Se lee
 * tal cual se guardó y NUNCA se recalcula: el «2» de la persona es el 2 que
 * vio (mismo motivo que slotsFromJson en recall-slots.ts).
 */
export function findLatestBookingOffer(entries: readonly unknown[], now: Date): BookingOffer | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    if (e.role !== 'assistant' || e.bookingOffer === undefined) continue;
    const offer = parseOffer(e.bookingOffer);
    if (!offer) return null;
    const age = now.getTime() - Date.parse(offer.createdAt);
    return age >= 0 && age <= OFFER_TTL_MS ? offer : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Con el calendario (no lanzan)
// ---------------------------------------------------------------------------

export interface CalendarTurnContext {
  calendar: CalendarForBot;
  hours: BusinessHours;
  timezone: string;
  now: Date;
}

type BusyResult = { ok: true; busy: BusyInterval[]; accessToken: string } | { ok: false };

/** Lo ocupado: lo que dice el calendario más nuestras propias citas activas.
 *  Las nuestras se suman aunque su evento ya ocupe el hueco en el
 *  calendario, por si el evento no llegó a crearse. */
async function loadBusy(prisma: PrismaClient, ctx: CalendarTurnContext, from: Date, to: Date): Promise<BusyResult> {
  const token = await getCalendarAccess(prisma, ctx.calendar);
  if (!token.ok) return { ok: false };
  const external = await calendarProvider(ctx.calendar.provider).queryBusy(token.accessToken, ctx.calendar.calendarId, from, to);
  if (!external.ok) return { ok: false };
  const own = await prisma.chatbotBooking.findMany({
    where: {
      clientProductId: ctx.calendar.clientProductId,
      status: { in: ACTIVE_STATUSES },
      startsAt: { lt: to },
      endsAt: { gt: from },
    },
    select: { startsAt: true, endsAt: true },
  });
  return {
    ok: true,
    accessToken: token.accessToken,
    busy: [...external.busy, ...own.map((b) => ({ start: b.startsAt, end: b.endsAt }))],
  };
}

export type OfferResult =
  | { ok: true; text: string; offer: BookingOffer }
  | { ok: false; text: string };

/** Busca huecos y devuelve el texto a añadir y la oferta a guardar. */
export async function offerCalendarSlots(
  prisma: PrismaClient,
  ctx: CalendarTurnContext,
  request: { service: { name: string | null; durationMinutes: number }; preference: BookingPreference },
): Promise<OfferResult> {
  try {
    const horizonEnd = new Date(ctx.now.getTime() + ctx.calendar.horizonDays * 24 * 60 * 60_000);
    const busy = await loadBusy(prisma, ctx, ctx.now, horizonEnd);
    if (!busy.ok) return { ok: false, text: CALENDAR_UNAVAILABLE_TEXT };

    const free = findAvailableSlots({
      hours: ctx.hours,
      timezone: ctx.timezone,
      busy: busy.busy,
      durationMinutes: request.service.durationMinutes,
      now: ctx.now,
      leadMinutes: ctx.calendar.leadMinutes,
      bufferMinutes: ctx.calendar.bufferMinutes,
      horizonDays: ctx.calendar.horizonDays,
      limit: 2000,
    });
    const chosen = selectOfferedSlots(free, request.preference, ctx.timezone);
    if (chosen.slots.length === 0) return { ok: false, text: NO_SLOTS_TEXT };

    const offer: BookingOffer = {
      service: request.service.name,
      durationMinutes: request.service.durationMinutes,
      createdAt: ctx.now.toISOString(),
      slots: chosen.slots.map((s) => ({
        start: s.start.toISOString(),
        end: s.end.toISOString(),
        label: formatBookingSlotLabel(s.start, ctx.now, ctx.timezone),
      })),
    };
    return {
      ok: true,
      offer,
      text: buildOfferText({
        service: offer.service,
        slots: offer.slots,
        matchedPreference: chosen.matchedPreference,
        mode: ctx.calendar.bookingMode,
      }),
    };
  } catch (err) {
    logError('chatbot_bookings.offer_failed', err, { clientProductId: ctx.calendar.clientProductId }, 'warn');
    return { ok: false, text: CALENDAR_UNAVAILABLE_TEXT };
  }
}

export type RequestBookingResult =
  /** `status`: 'confirmada' solo en reserva directa con el evento creado. */
  | { ok: true; text: string; bookingId: string; created: boolean; status: 'solicitada' | 'confirmada' }
  /** El hueco ya no está libre: `text` trae una oferta nueva (o el aviso de
   *  que no hay), y `offer` la oferta a guardar si la hay. */
  | { ok: false; reason: 'slot_taken'; text: string; offer: BookingOffer | null }
  | { ok: false; reason: 'invalid_choice' | 'calendar_unavailable'; text: string };

export interface RequestBookingInput {
  offer: BookingOffer;
  /** 1-based, el número que eligió la persona. */
  choice: number;
  customerName: string | null;
  conversationId: string;
  channel: string;
  byForm: boolean;
  businessName: string;
  /** Cambiar de día: la cita que esta sustituye, YA comprobada por quien
   *  llama (de esta persona, activa y futura) y con su etiqueta recién
   *  calculada. null o ausente = una cita nueva sin más. */
  replaces?: { bookingId: string; label: string } | null;
}

/** Apunta la solicitud: comprueba otra vez, crea la fila y el evento
 *  provisional, y avisa al negocio. */
export async function requestCalendarBooking(
  prisma: PrismaClient,
  ctx: CalendarTurnContext,
  input: RequestBookingInput,
): Promise<RequestBookingResult> {
  const picked = input.offer.slots[input.choice - 1];
  if (!picked || !Number.isInteger(input.choice)) {
    return {
      ok: false,
      reason: 'invalid_choice',
      text: `Dime el número de uno de los huecos de la lista (del 1 al ${input.offer.slots.length}).`,
    };
  }
  const slot: Slot = { start: new Date(picked.start), end: new Date(picked.end) };

  try {
    // ¿Ya la pidió? Repetir «el 2» no puede apuntarla dos veces ni decirle
    // que su propio hueco está ocupado.
    const mine = await prisma.chatbotBooking.findFirst({
      where: {
        conversationId: input.conversationId,
        startsAt: slot.start,
        status: { in: ACTIVE_STATUSES },
      },
      select: { id: true, status: true },
    });
    if (mine) {
      const confirmed = mine.status === 'confirmada';
      return {
        ok: true,
        text: buildAlreadyRequestedText(picked.label, confirmed),
        bookingId: mine.id,
        created: false,
        status: confirmed ? 'confirmada' : 'solicitada',
      };
    }

    const buffer = ctx.calendar.bufferMinutes * 60_000;
    const busy = await loadBusy(prisma, ctx, new Date(slot.start.getTime() - buffer), new Date(slot.end.getTime() + buffer));
    if (!busy.ok) return { ok: false, reason: 'calendar_unavailable', text: CALENDAR_UNAVAILABLE_TEXT };

    const stillFree = isSlotStillFree(slot, {
      hours: ctx.hours,
      timezone: ctx.timezone,
      busy: busy.busy,
      now: ctx.now,
      leadMinutes: ctx.calendar.leadMinutes,
      bufferMinutes: ctx.calendar.bufferMinutes,
    });
    if (!stillFree) {
      const fresh = await offerCalendarSlots(prisma, ctx, {
        service: { name: input.offer.service, durationMinutes: input.offer.durationMinutes },
        preference: { desde: null, franja: null },
      });
      const lead = 'Ese hueco se acaba de ocupar.';
      // Si era un cambio de día (y la cita vieja sigue en pie), la oferta
      // nueva sigue siéndolo.
      const replaces = input.replaces ?? null;
      return fresh.ok
        ? {
            ok: false,
            reason: 'slot_taken',
            text: `${lead} ${fresh.text}`,
            offer: replaces ? { ...fresh.offer, replaces } : fresh.offer,
          }
        : { ok: false, reason: 'slot_taken', text: `${lead} ${fresh.text}`, offer: null };
    }
    const replaces = input.replaces ?? null;

    const booking = await prisma.$transaction(async (tx) => {
      const created = await tx.chatbotBooking.create({
        data: {
          clientProductId: ctx.calendar.clientProductId,
          clientId: ctx.calendar.clientId,
          conversationId: input.conversationId,
          channel: input.channel,
          status: 'solicitada',
          // Cifrados al guardar; el evento y el correo llevan el texto.
          serviceName: sealText(input.offer.service),
          customerName: sealText(input.customerName),
          startsAt: slot.start,
          endsAt: slot.end,
          timezone: ctx.timezone,
          calendarProvider: ctx.calendar.provider,
          calendarId: ctx.calendar.calendarId,
          ...(replaces ? { replacesBookingId: replaces.bookingId } : {}),
        },
        select: { id: true },
      });
      await tx.chatbotBookingAudit.create({
        data: {
          bookingId: created.id,
          clientId: ctx.calendar.clientId,
          action: 'created',
          fromStatus: null,
          toStatus: 'solicitada',
          actorId: `bot:${input.channel}`,
        },
      });
      return created;
    });

    // El evento va después de la fila: si el calendario falla, la solicitud
    // existe igual (y ocupa el hueco por la comprobación de arriba, que suma
    // las nuestras), y el negocio la ve en el portal.
    const direct = ctx.calendar.bookingMode === 'directa';
    const event = await calendarProvider(ctx.calendar.provider).insertEvent(busy.accessToken, ctx.calendar.calendarId, {
      summary: eventSummary(direct ? 'Cita' : 'Solicitud de cita', input.offer.service, input.customerName),
      description: eventDescription(input.channel, booking.id, direct),
      start: slot.start,
      end: slot.end,
      timezone: ctx.timezone,
      bookingId: booking.id,
      confirmed: direct,
    });
    // Reserva directa: confirmada SOLO si el evento está en la agenda. Si no,
    // se queda en solicitud (la persona lee «solicitud», el correo lo explica)
    // y el negocio decide como en la fase A.
    const confirmed = direct && event.ok;
    if (event.ok) {
      if (confirmed) {
        await prisma.$transaction([
          prisma.chatbotBooking.update({
            where: { id: booking.id },
            data: { externalEventId: event.eventId, status: 'confirmada', decidedAt: ctx.now },
          }),
          prisma.chatbotBookingAudit.create({
            data: {
              bookingId: booking.id,
              clientId: ctx.calendar.clientId,
              action: 'confirmed',
              fromStatus: 'solicitada',
              toStatus: 'confirmada',
              actorId: `bot:${input.channel}`,
            },
          }),
        ]);
      } else {
        await prisma.chatbotBooking.update({ where: { id: booking.id }, data: { externalEventId: event.eventId } });
      }
    } else {
      logError('chatbot_bookings.event_insert_failed', new Error(event.error), { bookingId: booking.id }, 'warn');
    }

    // Cambiar de día: con la nueva ya confirmada, la vieja se anula ahora. En
    // solicitud sigue en pie hasta que el negocio confirme la nueva
    // (decideBooking); si la rechaza, la persona conserva la que tenía.
    const retired =
      replaces && confirmed
        ? await retireReplacedBooking(prisma, {
            bookingId: replaces.bookingId,
            clientId: ctx.calendar.clientId,
            actorId: `bot:${input.channel}`,
            now: ctx.now,
          })
        : null;

    void notifyBusiness(prisma, {
      clientId: ctx.calendar.clientId,
      businessName: input.businessName,
      label: picked.label,
      service: input.offer.service,
      customerName: input.customerName,
      channel: input.channel,
      conversationId: input.conversationId,
      calendarEventCreated: event.ok,
      confirmed,
      directModeFellBack: direct && !event.ok,
      ...(replaces
        ? { rescheduleFrom: replaces.label, ...(retired?.retired ? { replacedCalendar: retired.calendar } : {}) }
        : {}),
    });

    if (confirmed) {
      const text =
        replaces && retired?.retired
          ? buildRescheduledText(picked.label, replaces.label, input.byForm)
          : buildConfirmedText(picked.label, input.byForm);
      return { ok: true, text, bookingId: booking.id, created: true, status: 'confirmada' };
    }
    const text = replaces
      ? buildRescheduleRequestedText(picked.label, replaces.label, input.byForm)
      : buildRequestedText(picked.label, input.byForm);
    return { ok: true, text, bookingId: booking.id, created: true, status: 'solicitada' };
  } catch (err) {
    logError('chatbot_bookings.request_failed', err, { clientProductId: ctx.calendar.clientProductId }, 'warn');
    return { ok: false, reason: 'calendar_unavailable', text: CALENDAR_UNAVAILABLE_TEXT };
  }
}

/** Título del evento: lo mínimo. En una clínica, el motivo de la cita es un
 *  dato de salud; el servicio sale de la lista pública del negocio. */
export function eventSummary(prefix: string, service: string | null, customerName: string | null): string {
  return [prefix, service, customerName].filter(Boolean).join(' · ').slice(0, 200);
}

const CHANNEL_NAMES: Record<string, string> = {
  web: 'el chat de la web',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

function eventDescription(channel: string, bookingId: string, direct: boolean): string {
  const base = (process.env.NEXT_PUBLIC_PORTAL_URL || 'https://portal.kairikos.cloud').replace(/\/$/, '');
  const via = CHANNEL_NAMES[channel] ?? channel;
  return direct
    ? [`Reservada por el chatbot desde ${via}. Confirmada.`, `Para cancelarla, en el portal: ${base}/portal/citas#${bookingId}`].join('\n')
    : [
        `Pedida por el chatbot desde ${via}. Pendiente de confirmar.`,
        `Confírmala o recházala en el portal: ${base}/portal/citas#${bookingId}`,
      ].join('\n');
}

async function notifyBusiness(
  prisma: PrismaClient,
  vars: {
    clientId: string;
    businessName: string;
    label: string;
    service: string | null;
    customerName: string | null;
    channel: string;
    conversationId: string;
    calendarEventCreated: boolean;
    confirmed: boolean;
    directModeFellBack: boolean;
    rescheduleFrom?: string;
    replacedCalendar?: ReplacedCalendarOutcome;
  },
): Promise<void> {
  try {
    const client = await prisma.chatbotClient.findUnique({ where: { id: vars.clientId }, select: { email: true } });
    if (!client?.email) return;
    const result = await sendBookingRequestEmail({
      to: client.email,
      ...vars,
      omitPersonalData: await omitPersonalDataInEmails(prisma, vars.clientId),
    });
    if (!result.ok) {
      logError('chatbot_bookings.notify_failed', new Error(result.error), { conversationId: vars.conversationId }, 'warn');
    }
  } catch (err) {
    logError('chatbot_bookings.notify_failed', err, { conversationId: vars.conversationId }, 'warn');
  }
}

// ---------------------------------------------------------------------------
// El negocio decide (portal)
// ---------------------------------------------------------------------------

export type BookingDecision = 'confirm' | 'reject' | 'cancel';

const DECISION_TARGET: Record<BookingDecision, BookingStatus> = {
  confirm: 'confirmada',
  reject: 'rechazada',
  cancel: 'cancelada',
};

export type DecideBookingResult =
  | {
      ok: true;
      status: BookingStatus;
      calendarSynced: boolean;
      /** Fase C. Cómo le llegó la decisión a la persona; null si no se le
       *  avisó porque la cita ya había pasado. */
      customerNotice: NoticeOutcome | null;
      /** Cambiar de día: al confirmar una cita que sustituye a otra, la vieja
       *  queda cancelada. Su id, para que la pantalla la actualice; null si
       *  no había ninguna que anular. */
      replacedBookingId: string | null;
    }
  | { ok: false; error: 'not_found' | 'invalid_transition' };

/**
 * Confirmar, rechazar o cancelar. El estado del portal cambia aunque el
 * calendario falle: la decisión es del negocio y no puede quedarse bloqueada por una
 * agenda desconectada. En ese caso `calendarSynced: false` y la pantalla le
 * dice que cambie el evento a mano.
 *
 * Fase C: después se avisa a la persona por su canal (chatbot-booking-notices.ts)
 * y el resultado se guarda en la cita y vuelve a la pantalla, que le dice al
 * negocio si tiene que avisar él (web, ventana de 24 h cerrada, plantilla aún
 * sin aprobar). Un aviso fallido no deshace la decisión.
 */
export async function decideBooking(
  prisma: PrismaClient,
  input: { clientId: string; bookingId: string; decision: BookingDecision },
): Promise<DecideBookingResult> {
  const booking = await prisma.chatbotBooking.findUnique({ where: { id: input.bookingId } });
  if (!booking || booking.clientId !== input.clientId) return { ok: false, error: 'not_found' };
  const target = DECISION_TARGET[input.decision];
  if (!canTransitionBooking(booking.status, target)) return { ok: false, error: 'invalid_transition' };

  const now = new Date();
  await prisma.$transaction([
    prisma.chatbotBooking.update({ where: { id: booking.id }, data: { status: target, decidedAt: now } }),
    prisma.chatbotBookingAudit.create({
      data: {
        bookingId: booking.id,
        clientId: input.clientId,
        action: input.decision === 'confirm' ? 'confirmed' : input.decision === 'reject' ? 'rejected' : 'cancelled',
        fromStatus: booking.status,
        toStatus: target,
        actorId: `client:${input.clientId}`,
      },
    }),
  ]);

  const calendarSynced = await syncDecisionToCalendar(prisma, booking, target);

  // Cambiar de día: confirmar la nueva anula la vieja. Rechazarla (o
  // cancelarla) deja la vieja como estaba, y se le dice a la persona.
  let replacedBookingId: string | null = null;
  let note: string | undefined;
  if (booking.replacesBookingId) {
    if (target === 'confirmada') {
      const retired = await retireReplacedBooking(prisma, {
        bookingId: booking.replacesBookingId,
        clientId: input.clientId,
        actorId: `client:${input.clientId}`,
        now,
      });
      if (retired.retired) {
        replacedBookingId = booking.replacesBookingId;
        note = `La de ${formatBookingSlotLabel(retired.startsAt, now, retired.timezone)} queda anulada.`;
      }
    } else {
      const old = await prisma.chatbotBooking.findUnique({
        where: { id: booking.replacesBookingId },
        select: { status: true, startsAt: true, timezone: true },
      });
      if (old && ACTIVE_STATUSES.includes(old.status as BookingStatus) && old.startsAt.getTime() > now.getTime()) {
        note = `Tu cita de ${formatBookingSlotLabel(old.startsAt, now, old.timezone)} sigue en pie.`;
      }
    }
  }

  // Una cita que ya pasó no se avisa: cancelarla es ordenar la lista.
  let customerNotice: NoticeOutcome | null = null;
  if (booking.startsAt.getTime() > now.getTime()) {
    const notice = await notifyBookingCustomer(prisma, {
      bookingId: booking.id,
      kind: target === 'confirmada' ? 'confirmed' : 'unavailable',
      now,
      ...(note ? { note } : {}),
    });
    customerNotice = notice.outcome;
    await prisma.chatbotBooking
      .update({ where: { id: booking.id }, data: { noticeOutcome: notice.outcome } })
      .catch((err: unknown) => logError('chatbot_bookings.notice_outcome_failed', err, { bookingId: booking.id }, 'warn'));
  }
  return { ok: true, status: target, calendarSynced, customerNotice, replacedBookingId };
}

/** Qué pasó con el evento de la cita sustituida. */
export type ReplacedCalendarOutcome = 'deleted' | 'none' | 'failed';

export type RetireReplacedResult =
  | { retired: true; calendar: ReplacedCalendarOutcome; startsAt: Date; timezone: string }
  | { retired: false };

/**
 * Cambiar de día — anula la cita vieja cuando la nueva queda confirmada.
 * Solo si sigue activa, es del mismo cliente y aún no ha pasado; con el
 * cambio de estado condicionado, como al cancelar desde el chat: si alguien
 * la cambió a la vez, no se pisa. Auditoría 'rescheduled'. No lanza.
 */
export async function retireReplacedBooking(
  prisma: PrismaClient,
  input: { bookingId: string; clientId: string; actorId: string; now: Date },
): Promise<RetireReplacedResult> {
  try {
    const old = await prisma.chatbotBooking.findUnique({ where: { id: input.bookingId } });
    if (!old || old.clientId !== input.clientId) return { retired: false };
    if (!canTransitionBooking(old.status, 'cancelada') || old.startsAt.getTime() <= input.now.getTime()) {
      return { retired: false };
    }
    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.chatbotBooking.updateMany({
        where: { id: old.id, status: old.status },
        data: { status: 'cancelada', decidedAt: input.now },
      });
      if (res.count === 0) return false;
      await tx.chatbotBookingAudit.create({
        data: {
          bookingId: old.id,
          clientId: input.clientId,
          action: 'rescheduled',
          fromStatus: old.status,
          toStatus: 'cancelada',
          actorId: input.actorId,
        },
      });
      return true;
    });
    if (!updated) return { retired: false };
    const synced = await syncDecisionToCalendar(prisma, old, 'cancelada');
    return {
      retired: true,
      calendar: old.externalEventId ? (synced ? 'deleted' : 'failed') : 'none',
      startsAt: old.startsAt,
      timezone: old.timezone,
    };
  } catch (err) {
    logError('chatbot_bookings.retire_replaced_failed', err, { bookingId: input.bookingId }, 'warn');
    return { retired: false };
  }
}

export async function syncDecisionToCalendar(
  prisma: PrismaClient,
  booking: {
    id: string;
    clientProductId: string;
    calendarProvider: string;
    calendarId: string;
    externalEventId: string | null;
    serviceName: string | null;
    customerName: string | null;
  },
  target: BookingStatus,
): Promise<boolean> {
  if (!booking.externalEventId) return false;
  try {
    const connection = await prisma.chatbotCalendarConnection.findUnique({ where: { clientProductId: booking.clientProductId } });
    if (!connection || connection.status !== 'active') return false;
    // El evento está en el proveedor donde se creó. Si el negocio se pasó al
    // otro después, el token nuevo no puede tocarlo: a mano (calendarSynced
    // false, y la pantalla lo dice).
    if (connection.provider !== booking.calendarProvider) return false;
    const token = await getCalendarAccess(prisma, {
      ...connection,
      connectionId: connection.id,
    });
    if (!token.ok) return false;
    const provider = calendarProvider(connection.provider);
    const result =
      target === 'confirmada'
        ? await provider.confirmEvent(
            token.accessToken,
            booking.calendarId,
            booking.externalEventId,
            // Lanza si no se puede leer: el catch lo cuenta como no
            // sincronizado, y el calendario del negocio no se toca.
            eventSummary('Cita', openText(booking.serviceName), openText(booking.customerName)),
          )
        : await provider.deleteEvent(token.accessToken, booking.calendarId, booking.externalEventId);
    return result.ok;
  } catch (err) {
    logError('chatbot_bookings.sync_decision_failed', err, { bookingId: booking.id }, 'warn');
    return false;
  }
}

export interface BookingListItem {
  id: string;
  status: string;
  serviceName: string | null;
  customerName: string | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  channel: string | null;
  conversationId: string | null;
  hasCalendarEvent: boolean;
  createdAt: string;
  /** Fase C — ver chatbot-booking-notices.ts. */
  noticeOutcome: string | null;
  reminderOutcome: string | null;
  /** Quién la canceló, sacado de su auditoría: la propia persona desde el chat
   *  ('customer', actor `bot:<canal>`) o el negocio desde el portal
   *  ('business', actor `client:<id>`). null si no está cancelada o la
   *  auditoría no lo dice. */
  cancelledBy: BookingCancelledBy | null;
  /** Cambiar de día: cuándo era la cita que esta sustituye. null si no
   *  sustituye a ninguna (o la vieja ya no existe). */
  replaces: { startsAt: string; timezone: string } | null;
}

/** 'rescheduled' = se anuló porque la persona la cambió de día y la nueva
 *  quedó confirmada. */
export type BookingCancelledBy = 'customer' | 'business' | 'rescheduled';

/** La fila de cancelación de la auditoría, traducida a quién canceló. Pura. */
export function cancelledByFromActor(actorId: string | null | undefined, action?: string | null): BookingCancelledBy | null {
  if (action === 'rescheduled') return 'rescheduled';
  if (!actorId) return null;
  if (actorId === 'bot' || actorId.startsWith('bot:')) return 'customer';
  if (actorId.startsWith('client:')) return 'business';
  return null;
}

/** Las solicitudes de un cliente para la pantalla de citas: las pendientes y
 *  las que aún no han pasado, más las últimas decididas. */
export async function listBookingsForClient(prisma: PrismaClient, clientId: string, now = new Date()): Promise<BookingListItem[]> {
  const rows = await prisma.chatbotBooking.findMany({
    where: {
      clientId,
      OR: [{ status: 'solicitada' }, { endsAt: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60_000) } }],
    },
    orderBy: { startsAt: 'asc' },
    take: 200,
    // Solo la última fila de cancelación: dice quién la canceló sin otra
    // columna ni migración. Las no canceladas no traen nada.
    include: {
      audits: {
        where: { toStatus: 'cancelada' },
        orderBy: { changedAt: 'desc' },
        take: 1,
        select: { actorId: true, action: true },
      },
      replacesBooking: { select: { startsAt: true, timezone: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    serviceName: readText(r.serviceName, 'ChatbotBooking.serviceName'),
    customerName: readText(r.customerName, 'ChatbotBooking.customerName'),
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt.toISOString(),
    timezone: r.timezone,
    channel: r.channel,
    conversationId: r.conversationId,
    hasCalendarEvent: Boolean(r.externalEventId),
    createdAt: r.createdAt.toISOString(),
    noticeOutcome: r.noticeOutcome,
    reminderOutcome: r.reminderOutcome,
    cancelledBy: r.status === 'cancelada' ? cancelledByFromActor(r.audits[0]?.actorId, r.audits[0]?.action) : null,
    replaces: r.replacesBooking
      ? { startsAt: r.replacesBooking.startsAt.toISOString(), timezone: r.replacesBooking.timezone }
      : null,
  }));
}

// =============================================================================
// Cambiar de día desde el chat — lib/chatbot-booking-reschedule.ts.
//
// Lo que importa:
//   - con una sola cita, huecos directamente; con varias, la lista y el número;
//   - los huecos se buscan con el servicio y la duración de la cita vieja, y
//     la oferta lleva `replaces` para que la reserva la sustituya;
//   - un número sin lista, o fuera de ella, nunca ofrece huecos para otra cita;
//   - antes de reservar se vuelve a comprobar que la vieja sigue siendo suya.
//
// La identidad (su número o chat; en la web, su conversación) es la de
// cancelar y tiene sus tests en chatbot-booking-cancel.test.ts.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  offerCalendarSlots: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock('@/lib/chatbot-bookings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-bookings')>()),
  offerCalendarSlots: (...a: unknown[]) => m.offerCalendarSlots(...a),
}));
vi.mock('@/lib/booking-request-email', () => ({ sendBookingRequestEmail: vi.fn() }));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  NO_RESCHEDULABLE_TEXT,
  RESCHEDULE_UNAVAILABLE_TEXT,
  buildRescheduleListText,
  offerReschedule,
  resolveReplacement,
} from '@/lib/chatbot-booking-reschedule';
import type { CancelOffer, CancelScope } from '@/lib/chatbot-booking-cancel';
import type { CalendarTurnContext } from '@/lib/chatbot-bookings';

const TZ = 'Atlantic/Canary';
const NOW = new Date('2026-12-07T08:00:00Z'); // lunes, 08:00

const WA: CancelScope = { kind: 'person', channel: 'whatsapp', recipient: '34600111222', sessionPrefix: 'whatsapp-34600111222-' };

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bk_1',
    status: 'confirmada',
    startsAt: new Date('2026-12-08T10:00:00Z'),
    endsAt: new Date('2026-12-08T10:45:00Z'),
    timezone: TZ,
    serviceName: 'Limpieza',
    customerName: 'Ana',
    channel: 'whatsapp',
    conversationId: 'conv_old',
    clientProductId: 'cp_1',
    calendarProvider: 'google',
    calendarId: 'primary',
    externalEventId: 'ev_1',
    conversation: { externalSessionId: 'whatsapp-34600111222-1733000000000', channel: 'whatsapp' },
    ...overrides,
  };
}

const ctx = {
  calendar: { clientProductId: 'cp_1', clientId: 'c1', bookingMode: 'solicitud' },
  hours: {},
  timezone: TZ,
  now: NOW,
} as unknown as CalendarTurnContext;

const prisma = {
  chatbotBooking: { findMany: (...a: unknown[]) => m.findMany(...a) },
} as unknown as Parameters<typeof offerReschedule>[0];

const SLOTS_OFFER = {
  service: 'Limpieza',
  durationMinutes: 45,
  createdAt: NOW.toISOString(),
  slots: [{ start: '2026-12-09T10:00:00.000Z', end: '2026-12-09T10:45:00.000Z', label: 'el miércoles 9 a las 10:00' }],
};

beforeEach(() => {
  m.offerCalendarSlots.mockReset();
  m.findMany.mockReset();
  m.offerCalendarSlots.mockResolvedValue({ ok: true, text: 'Huecos libres para Limpieza:\n1) el miércoles 9 a las 10:00', offer: SLOTS_OFFER });
});

const pref = { desde: null, franja: null };

describe('offerReschedule', () => {
  it('con una sola cita: huecos directamente, con su servicio y su duración', async () => {
    m.findMany.mockResolvedValue([booking()]);
    const r = await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: null, preference: { desde: '2026-12-09', franja: 'manana' } });
    expect(r.kind).toBe('slots');
    expect(m.offerCalendarSlots.mock.calls[0][2]).toEqual({
      service: { name: 'Limpieza', durationMinutes: 45 },
      preference: { desde: '2026-12-09', franja: 'manana' },
    });
    if (r.kind !== 'slots') throw new Error('esperaba huecos');
    expect(r.text).toBe('Cambio de tu cita de mañana (martes 8) a las 10:00 (Limpieza).\nHuecos libres para Limpieza:\n1) el miércoles 9 a las 10:00');
    expect(r.offer.replaces).toEqual({ bookingId: 'bk_1', label: 'mañana (martes 8) a las 10:00 (Limpieza)' });
  });

  it('con varias y sin número: la lista, sin ofrecer huecos', async () => {
    m.findMany.mockResolvedValue([booking(), booking({ id: 'bk_2', startsAt: new Date('2026-12-10T16:00:00Z'), serviceName: null })]);
    const r = await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: null, preference: pref });
    expect(r.kind).toBe('list');
    expect(r.text).toBe(buildRescheduleListText([
      { n: 1, bookingId: 'bk_1', label: 'mañana (martes 8) a las 10:00 (Limpieza)' },
      { n: 2, bookingId: 'bk_2', label: 'jueves, 10 de diciembre a las 16:00' },
    ]));
    expect(r.text).toContain('Dime el número de la que quieres cambiar.');
    expect(m.offerCalendarSlots).not.toHaveBeenCalled();
  });

  it('con número y la lista vigente: huecos para ESA', async () => {
    m.findMany.mockResolvedValue([booking(), booking({ id: 'bk_2', serviceName: 'Revisión' })]);
    const list: CancelOffer = {
      createdAt: NOW.toISOString(),
      items: [
        { n: 1, bookingId: 'bk_1', label: 'x' },
        { n: 2, bookingId: 'bk_2', label: 'y' },
      ],
    };
    const r = await offerReschedule(prisma, ctx, { scope: WA, list, choice: 2, preference: pref });
    expect(r.kind === 'slots' && r.offer.replaces?.bookingId).toBe('bk_2');
    expect(m.offerCalendarSlots.mock.calls[0][2].service).toEqual({ name: 'Revisión', durationMinutes: 45 });
  });

  it('con número pero sin lista: se enseña la lista, no se adivina', async () => {
    m.findMany.mockResolvedValue([booking(), booking({ id: 'bk_2' })]);
    const r = await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: 2, preference: pref });
    expect(r.kind).toBe('list');
    expect(m.offerCalendarSlots).not.toHaveBeenCalled();
  });

  it('un número fuera de la lista, o una cita que ya no está: la lista otra vez', async () => {
    m.findMany.mockResolvedValue([booking()]);
    const list: CancelOffer = { createdAt: NOW.toISOString(), items: [{ n: 1, bookingId: 'bk_gone', label: 'x' }] };
    const fuera = await offerReschedule(prisma, ctx, { scope: WA, list, choice: 3, preference: pref });
    expect(fuera.kind).toBe('list');
    expect(fuera.text).toMatch(/^No tengo ninguna cita con ese número\./);
    const ida = await offerReschedule(prisma, ctx, { scope: WA, list, choice: 1, preference: pref });
    expect(ida.kind).toBe('list');
    expect(ida.text).toMatch(/^Esa cita ya no se puede cambiar desde aquí/);
    expect(m.offerCalendarSlots).not.toHaveBeenCalled();
  });

  it('sin identidad o sin citas: nada que cambiar', async () => {
    expect(await offerReschedule(prisma, ctx, { scope: null, list: null, choice: null, preference: pref })).toEqual({
      kind: 'none',
      text: NO_RESCHEDULABLE_TEXT,
    });
    m.findMany.mockResolvedValue([]);
    expect(await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: null, preference: pref })).toEqual({
      kind: 'none',
      text: NO_RESCHEDULABLE_TEXT,
    });
  });

  it('sin huecos o con la agenda caída: lo dice, sin oferta', async () => {
    m.findMany.mockResolvedValue([booking()]);
    m.offerCalendarSlots.mockResolvedValue({ ok: false, text: 'No veo huecos.' });
    expect(await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: null, preference: pref })).toEqual({
      kind: 'none',
      text: 'No veo huecos.',
    });
    m.findMany.mockRejectedValue(new Error('db'));
    expect(await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: null, preference: pref })).toEqual({
      kind: 'none',
      text: RESCHEDULE_UNAVAILABLE_TEXT,
    });
  });

  it('en WhatsApp, una cita de otro número con el mismo prefijo no cuenta', async () => {
    m.findMany.mockResolvedValue([
      booking({ conversation: { externalSessionId: 'whatsapp-34600111222-99-1733000000000', channel: 'whatsapp' } }),
    ]);
    const r = await offerReschedule(prisma, ctx, { scope: WA, list: null, choice: null, preference: pref });
    expect(r).toEqual({ kind: 'none', text: NO_RESCHEDULABLE_TEXT });
  });
});

describe('resolveReplacement', () => {
  it('la vieja sigue siendo suya y activa: su id y la etiqueta de hoy', async () => {
    m.findMany.mockResolvedValue([booking()]);
    expect(await resolveReplacement(prisma, { clientProductId: 'cp_1', scope: WA, bookingId: 'bk_1', now: NOW })).toEqual({
      bookingId: 'bk_1',
      label: 'mañana (martes 8) a las 10:00 (Limpieza)',
    });
  });

  it('ya no está (cancelada, pasada o de otra persona) o no hay identidad: null', async () => {
    m.findMany.mockResolvedValue([]);
    expect(await resolveReplacement(prisma, { clientProductId: 'cp_1', scope: WA, bookingId: 'bk_1', now: NOW })).toBeNull();
    expect(await resolveReplacement(prisma, { clientProductId: 'cp_1', scope: null, bookingId: 'bk_1', now: NOW })).toBeNull();
    m.findMany.mockRejectedValue(new Error('db'));
    expect(await resolveReplacement(prisma, { clientProductId: 'cp_1', scope: WA, bookingId: 'bk_1', now: NOW })).toBeNull();
  });
});

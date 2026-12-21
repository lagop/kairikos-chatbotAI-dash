// =============================================================================
// Citas, fase A — lib/chatbot-bookings.ts.
//
// Lo que importa: el portal escribe las horas (el modelo nunca), la oferta se
// lee tal cual se guardó, el hueco se vuelve a comprobar antes de apuntarlo,
// repetir «el 2» no apunta dos veces, y la decisión del negocio cambia el
// estado aunque Google falle.
//
// Fechas: Atlantic/Canary va a UTC+0 en invierno, así que las horas locales y
// las Z coinciden. El 7/12/2026 es lunes.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BusinessHours } from '@/lib/recall-hours';

const g = vi.hoisted(() => ({
  getCalendarAccess: vi.fn(),
  calendarProvider: vi.fn(),
  queryBusy: vi.fn(),
  insertEvent: vi.fn(),
  confirmEvent: vi.fn(),
  deleteEvent: vi.fn(),
  sendBookingRequestEmail: vi.fn(),
  notifyBookingCustomer: vi.fn(),
}));

// Fase B — el proveedor es un objeto: se comprueba cuál se pidió
// (calendarProvider) y qué se le llamó, sea Google o Microsoft.
vi.mock('@/lib/calendar-provider', () => ({
  calendarProvider: (name: string) => {
    g.calendarProvider(name);
    return {
      name,
      queryBusy: (...a: unknown[]) => g.queryBusy(...a),
      insertEvent: (...a: unknown[]) => g.insertEvent(...a),
      confirmEvent: (...a: unknown[]) => g.confirmEvent(...a),
      deleteEvent: (...a: unknown[]) => g.deleteEvent(...a),
    };
  },
}));
// getCalendarAccess (marca el token rechazado y guarda el rotado) tiene sus
// tests en chatbot-calendar.test.ts; aquí solo importa qué devuelve.
vi.mock('@/lib/chatbot-calendar', () => ({
  getCalendarAccess: (...a: unknown[]) => g.getCalendarAccess(...a),
}));
vi.mock('@/lib/booking-request-email', () => ({
  sendBookingRequestEmail: (...a: unknown[]) => g.sendBookingRequestEmail(...a),
}));
// Fase C — el aviso a la persona tiene sus tests en
// chatbot-booking-notices.test.ts; aquí, que se pide y que se guarda.
vi.mock('@/lib/chatbot-booking-notices', () => ({
  notifyBookingCustomer: (...a: unknown[]) => g.notifyBookingCustomer(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  OFFER_TTL_MS,
  appendPortalText,
  bookableServices,
  bookingTodayLine,
  buildOfferText,
  buildRescheduledText,
  buildRescheduleRequestedText,
  retireReplacedBooking,
  buildRequestedText,
  canTransitionBooking,
  cancelledByFromActor,
  listBookingsForClient,
  decideBooking,
  eventSummary,
  findLatestBookingOffer,
  formatBookingSlotLabel,
  offerCalendarSlots,
  requestCalendarBooking,
  resolveBookingService,
  selectOfferedSlots,
  CALENDAR_UNAVAILABLE_TEXT,
  NO_SLOTS_TEXT,
  type BookingOffer,
  type CalendarTurnContext,
} from '@/lib/chatbot-bookings';
import { isSealed, openText } from '@/lib/personal-text-crypto';

const TZ = 'Atlantic/Canary';
const NOW = new Date('2026-12-07T08:00:00Z'); // lunes, 08:00
const d = (iso: string) => new Date(iso);

const LABORAL: BusinessHours = {
  mon: [['09:00', '14:00'], ['16:00', '19:00']],
  tue: [['09:00', '14:00'], ['16:00', '19:00']],
  wed: [['09:00', '14:00'], ['16:00', '19:00']],
  thu: [['09:00', '14:00'], ['16:00', '19:00']],
  fri: [['09:00', '14:00'], ['16:00', '19:00']],
  sat: [],
  sun: [],
};

function ctx(overrides: Partial<CalendarTurnContext['calendar']> = {}): CalendarTurnContext {
  return {
    calendar: {
      connectionId: 'conn_1',
      clientProductId: 'cp_1',
      clientId: 'c1',
      provider: 'google',
      calendarId: 'primary',
      bookingMode: 'solicitud',
      defaultDurationMinutes: 30,
      leadMinutes: 120,
      bufferMinutes: 0,
      horizonDays: 14,
      refreshTokenCiphertext: Buffer.alloc(1),
      refreshTokenIv: Buffer.alloc(1),
      refreshTokenTag: Buffer.alloc(1),
      ...overrides,
    },
    hours: LABORAL,
    timezone: TZ,
    now: NOW,
  };
}

const db = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  auditCreate: vi.fn(),
  connectionFindUnique: vi.fn(),
  clientFindUnique: vi.fn(),
};

const prisma = {
  chatbotBooking: {
    findMany: (...a: unknown[]) => db.findMany(...a),
    findFirst: (...a: unknown[]) => db.findFirst(...a),
    findUnique: (...a: unknown[]) => db.findUnique(...a),
    updateMany: (...a: unknown[]) => db.updateMany(...a),
    create: (...a: unknown[]) => db.create(...a),
    update: (...a: unknown[]) => db.update(...a),
  },
  chatbotBookingAudit: { create: (...a: unknown[]) => db.auditCreate(...a) },
  chatbotCalendarConnection: { findUnique: (...a: unknown[]) => db.connectionFindUnique(...a) },
  chatbotClient: { findUnique: (...a: unknown[]) => db.clientFindUnique(...a) },
  $transaction: async (arg: unknown) => (typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[])),
} as unknown as Parameters<typeof offerCalendarSlots>[0];

beforeEach(() => {
  for (const fn of Object.values(g)) fn.mockReset();
  for (const fn of Object.values(db)) fn.mockReset();
  g.getCalendarAccess.mockResolvedValue({ ok: true, accessToken: 'tok' });
  g.queryBusy.mockResolvedValue({ ok: true, busy: [] });
  g.insertEvent.mockResolvedValue({ ok: true, eventId: 'ev_1' });
  g.confirmEvent.mockResolvedValue({ ok: true });
  g.deleteEvent.mockResolvedValue({ ok: true });
  g.sendBookingRequestEmail.mockResolvedValue({ ok: true, messageId: 'm1' });
  g.notifyBookingCustomer.mockResolvedValue({ outcome: 'sent_text' });
  db.findMany.mockResolvedValue([]);
  db.findFirst.mockResolvedValue(null);
  db.create.mockResolvedValue({ id: 'bk_1' });
  db.update.mockResolvedValue({});
  db.updateMany.mockResolvedValue({ count: 1 });
  db.auditCreate.mockResolvedValue({});
  db.clientFindUnique.mockResolvedValue({ email: 'duena@clinica.example' });
});

// ---------------------------------------------------------------------------
// Puras
// ---------------------------------------------------------------------------

describe('canTransitionBooking', () => {
  it('solicitada se decide una vez; confirmada solo se cancela; el resto es final', () => {
    expect(canTransitionBooking('solicitada', 'confirmada')).toBe(true);
    expect(canTransitionBooking('solicitada', 'rechazada')).toBe(true);
    expect(canTransitionBooking('solicitada', 'cancelada')).toBe(true);
    expect(canTransitionBooking('confirmada', 'cancelada')).toBe(true);
    expect(canTransitionBooking('confirmada', 'rechazada')).toBe(false);
    expect(canTransitionBooking('rechazada', 'confirmada')).toBe(false);
    expect(canTransitionBooking('cancelada', 'confirmada')).toBe(false);
    expect(canTransitionBooking('inventado', 'confirmada')).toBe(false);
  });
});

describe('formatBookingSlotLabel y bookingTodayLine', () => {
  it('hoy, mañana con el día, y fecha completa a partir de pasado mañana', () => {
    expect(formatBookingSlotLabel(d('2026-12-07T10:00:00Z'), NOW, TZ)).toBe('hoy a las 10:00');
    expect(formatBookingSlotLabel(d('2026-12-08T09:30:00Z'), NOW, TZ)).toBe('mañana (martes 8) a las 9:30');
    expect(formatBookingSlotLabel(d('2026-12-09T16:00:00Z'), NOW, TZ)).toBe('miércoles, 9 de diciembre a las 16:00');
  });

  it('usa la hora del negocio, no la del servidor', () => {
    // 23:30Z del domingo es lunes 00:30 en Madrid: «hoy» para el negocio.
    expect(formatBookingSlotLabel(d('2026-12-07T09:00:00Z'), d('2026-12-06T23:30:00Z'), 'Europe/Madrid')).toBe(
      'hoy a las 10:00',
    );
  });

  it('la línea de hoy lleva la fecha ISO para que el modelo pueda calcular', () => {
    expect(bookingTodayLine(NOW, TZ)).toBe('lunes, 7 de diciembre de 2026 (2026-12-07)');
  });
});

describe('selectOfferedSlots', () => {
  const slots = [
    { start: d('2026-12-07T10:00:00Z'), end: d('2026-12-07T10:30:00Z') },
    { start: d('2026-12-07T10:30:00Z'), end: d('2026-12-07T11:00:00Z') },
    { start: d('2026-12-07T12:00:00Z'), end: d('2026-12-07T12:30:00Z') },
    { start: d('2026-12-07T16:00:00Z'), end: d('2026-12-07T16:30:00Z') },
    { start: d('2026-12-08T09:00:00Z'), end: d('2026-12-08T09:30:00Z') },
    { start: d('2026-12-08T17:00:00Z'), end: d('2026-12-08T17:30:00Z') },
  ];
  const starts = (r: { slots: { start: Date }[] }) => r.slots.map((s) => s.start.toISOString());

  it('sin preferencia: los tres primeros separados al menos dos horas', () => {
    const r = selectOfferedSlots(slots, { desde: null, franja: null }, TZ);
    expect(starts(r)).toEqual(['2026-12-07T10:00:00.000Z', '2026-12-07T12:00:00.000Z', '2026-12-07T16:00:00.000Z']);
    expect(r.matchedPreference).toBe(true);
  });

  it('respeta desde y franja', () => {
    expect(starts(selectOfferedSlots(slots, { desde: '2026-12-08', franja: null }, TZ))).toEqual([
      '2026-12-08T09:00:00.000Z',
      '2026-12-08T17:00:00.000Z',
    ]);
    expect(starts(selectOfferedSlots(slots, { desde: null, franja: 'tarde' }, TZ))).toEqual([
      '2026-12-07T16:00:00.000Z',
      '2026-12-08T17:00:00.000Z',
    ]);
  });

  it('si con la preferencia no hay nada, ofrece los primeros y lo dice', () => {
    const r = selectOfferedSlots(slots, { desde: '2026-12-20', franja: null }, TZ);
    expect(r.matchedPreference).toBe(false);
    expect(r.slots).toHaveLength(3);
  });
});

describe('servicios', () => {
  const services = bookableServices({
    servicios: [
      { nombre: '  Limpieza dental ', duracion_min: 45 },
      { nombre: 'Revisión' },
      { nombre: '' },
      { duracion_min: 30 },
      'basura',
      { nombre: 'Ortodoncia', duracion_min: -5 },
    ],
  });

  it('lee la lista del paso 3 y descarta lo que no sirve', () => {
    expect(services).toEqual([
      { name: 'Limpieza dental', durationMinutes: 45 },
      { name: 'Revisión', durationMinutes: null },
      { name: 'Ortodoncia', durationMinutes: null },
    ]);
    expect(bookableServices(null)).toEqual([]);
    expect(bookableServices({ servicios: 'no' })).toEqual([]);
  });

  it('casa el servicio sin tildes ni mayúsculas y usa su duración', () => {
    expect(resolveBookingService('limpieza DENTAL', services, 30)).toEqual({ name: 'Limpieza dental', durationMinutes: 45 });
    expect(resolveBookingService('revision', services, 30)).toEqual({ name: 'Revisión', durationMinutes: 30 });
  });

  it('un servicio que el negocio no tiene no se apunta', () => {
    expect(resolveBookingService('Blanqueamiento', services, 30)).toEqual({ name: null, durationMinutes: 30 });
    expect(resolveBookingService(null, services, 30)).toEqual({ name: null, durationMinutes: 30 });
  });
});

describe('textos del portal', () => {
  it('la lista numerada con el servicio y la instrucción', () => {
    const text = buildOfferText({
      service: 'Limpieza',
      slots: [
        { start: 'a', end: 'b', label: 'hoy a las 10:00' },
        { start: 'c', end: 'd', label: 'mañana (martes 8) a las 9:00' },
      ],
      matchedPreference: true,
    });
    expect(text).toBe(
      'Huecos libres para Limpieza:\n1) hoy a las 10:00\n2) mañana (martes 8) a las 9:00\n\n' +
        'Dime el número del que prefieras y lo apunto como solicitud; el negocio te la confirmará.',
    );
  });

  it('dice que no encontró lo que pidió cuando ofrece otra cosa', () => {
    expect(buildOfferText({ service: null, slots: [{ start: 'a', end: 'b', label: 'x' }], matchedPreference: false })).toMatch(
      /^Con esa preferencia no veo huecos libres\. Los primeros que hay:/,
    );
  });

  it('el acuse deja claro que no está confirmada, y pide contacto en el chat web', () => {
    expect(buildRequestedText('hoy a las 10:00', false)).toContain('Todavía no está confirmada');
    expect(buildRequestedText('hoy a las 10:00', false)).not.toContain('formulario');
    expect(buildRequestedText('hoy a las 10:00', true)).toContain('formulario');
  });

  it('el bloque del portal va siempre al final', () => {
    expect(appendPortalText('Claro.', 'LISTA')).toBe('Claro.\n\nLISTA');
    expect(appendPortalText('   ', 'LISTA')).toBe('LISTA');
  });

  it('el título del evento lleva lo mínimo', () => {
    expect(eventSummary('Solicitud de cita', 'Limpieza', 'Ana')).toBe('Solicitud de cita · Limpieza · Ana');
    expect(eventSummary('Cita', null, null)).toBe('Cita');
  });
});

describe('findLatestBookingOffer', () => {
  const offer: BookingOffer = {
    service: 'Limpieza',
    durationMinutes: 30,
    createdAt: NOW.toISOString(),
    slots: [{ start: '2026-12-07T10:00:00.000Z', end: '2026-12-07T10:30:00.000Z', label: 'hoy a las 10:00' }],
  };

  it('lee la última oferta del bot tal cual se guardó', () => {
    const entries = [
      { role: 'user', content: 'cita' },
      { role: 'assistant', content: 'x', bookingOffer: offer },
      { role: 'user', content: 'el 1' },
    ];
    expect(findLatestBookingOffer(entries, d('2026-12-07T08:05:00Z'))).toEqual(offer);
  });

  it('una oferta caducada o rota no vale, y no se busca una anterior', () => {
    const later = new Date(NOW.getTime() + OFFER_TTL_MS + 1);
    expect(findLatestBookingOffer([{ role: 'assistant', bookingOffer: offer }], later)).toBeNull();
    expect(
      findLatestBookingOffer(
        [
          { role: 'assistant', bookingOffer: offer },
          { role: 'assistant', bookingOffer: { ...offer, slots: [{ start: 'no-es-fecha', end: 'x', label: 'l' }] } },
        ],
        NOW,
      ),
    ).toBeNull();
  });

  it('sin oferta en la conversación, null', () => {
    expect(findLatestBookingOffer([{ role: 'assistant', content: 'hola' }, null, 'basura'], NOW)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Con Google (mockeado)
// ---------------------------------------------------------------------------

describe('offerCalendarSlots', () => {
  const request = { service: { name: 'Limpieza', durationMinutes: 30 }, preference: { desde: null, franja: null } };

  it('suma lo ocupado de Google y nuestras solicitudes, y guarda la oferta', async () => {
    g.queryBusy.mockResolvedValue({ ok: true, busy: [{ start: d('2026-12-07T10:00:00Z'), end: d('2026-12-07T11:00:00Z') }] });
    db.findMany.mockResolvedValue([{ startsAt: d('2026-12-07T11:00:00Z'), endsAt: d('2026-12-07T11:30:00Z') }]);

    const r = await offerCalendarSlots(prisma, ctx(), request);
    if (!r.ok) throw new Error('esperaba oferta');
    // Antelación de 2 h: nada antes de las 10:00. 10–11 ocupado en Google,
    // 11:00 ocupado por una solicitud nuestra.
    expect(r.offer.slots.map((s) => s.start)).toEqual([
      '2026-12-07T11:30:00.000Z',
      '2026-12-07T13:30:00.000Z',
      '2026-12-07T16:00:00.000Z',
    ]);
    expect(r.offer.slots[0].label).toBe('hoy a las 11:30');
    expect(r.offer).toMatchObject({ service: 'Limpieza', durationMinutes: 30, createdAt: NOW.toISOString() });
    expect(r.text).toContain('1) hoy a las 11:30');
    expect(db.findMany.mock.calls[0][0].where).toMatchObject({
      clientProductId: 'cp_1',
      status: { in: ['solicitada', 'confirmada'] },
    });
  });

  it('si Google no responde, lo dice y no ofrece nada', async () => {
    g.queryBusy.mockResolvedValue({ ok: false, error: 'freebusy_failed' });
    expect(await offerCalendarSlots(prisma, ctx(), request)).toEqual({ ok: false, text: CALENDAR_UNAVAILABLE_TEXT });
  });

  it('sin acceso a la agenda no se consulta nada', async () => {
    g.getCalendarAccess.mockResolvedValue({ ok: false, error: 'invalid_grant', tokenRejected: true });
    expect(await offerCalendarSlots(prisma, ctx(), request)).toEqual({ ok: false, text: CALENDAR_UNAVAILABLE_TEXT });
    expect(g.getCalendarAccess).toHaveBeenCalledWith(prisma, expect.objectContaining({ connectionId: 'conn_1', provider: 'google' }));
    expect(g.queryBusy).not.toHaveBeenCalled();
  });

  it('pregunta al proveedor de ESTA agenda (fase B: Outlook)', async () => {
    const r = await offerCalendarSlots(prisma, ctx({ provider: 'microsoft', calendarId: 'AAMkAD' }), request);
    expect(r.ok).toBe(true);
    expect(g.calendarProvider).toHaveBeenCalledWith('microsoft');
    expect(g.queryBusy.mock.calls[0][1]).toBe('AAMkAD');
  });

  it('en reserva directa la instrucción no habla de solicitud', async () => {
    const r = await offerCalendarSlots(prisma, ctx({ bookingMode: 'directa' }), request);
    expect(r.text).toContain('Dime el número del que prefieras y te la reservo.');
    expect(r.text).not.toContain('solicitud');
  });

  it('agenda llena: no hay huecos', async () => {
    g.queryBusy.mockResolvedValue({ ok: true, busy: [{ start: d('2026-12-01T00:00:00Z'), end: d('2027-01-31T00:00:00Z') }] });
    expect(await offerCalendarSlots(prisma, ctx(), request)).toEqual({ ok: false, text: NO_SLOTS_TEXT });
  });
});

describe('requestCalendarBooking', () => {
  const offer: BookingOffer = {
    service: 'Limpieza',
    durationMinutes: 30,
    createdAt: NOW.toISOString(),
    slots: [
      { start: '2026-12-07T10:00:00.000Z', end: '2026-12-07T10:30:00.000Z', label: 'hoy a las 10:00' },
      { start: '2026-12-07T12:00:00.000Z', end: '2026-12-07T12:30:00.000Z', label: 'hoy a las 12:00' },
    ],
  };
  const input = {
    offer,
    choice: 2,
    customerName: 'Ana',
    conversationId: 'conv_1',
    channel: 'whatsapp',
    byForm: false,
    businessName: 'Clínica Orly',
  };

  it('apunta la solicitud, el evento provisional y avisa al negocio', async () => {
    const r = await requestCalendarBooking(prisma, ctx(), input);
    expect(r).toEqual({
      ok: true,
      bookingId: 'bk_1',
      created: true,
      status: 'solicitada',
      text: expect.stringContaining('He apuntado tu solicitud de cita para hoy a las 12:00'),
    });
    expect(db.create.mock.calls[0][0].data).toMatchObject({
      clientProductId: 'cp_1',
      clientId: 'c1',
      conversationId: 'conv_1',
      status: 'solicitada',
      serviceName: 'Limpieza',
      customerName: 'Ana',
      startsAt: d('2026-12-07T12:00:00Z'),
      endsAt: d('2026-12-07T12:30:00Z'),
      timezone: TZ,
      calendarProvider: 'google',
    });
    expect(db.auditCreate.mock.calls[0][0].data).toMatchObject({
      bookingId: 'bk_1',
      action: 'created',
      toStatus: 'solicitada',
      actorId: 'bot:whatsapp',
    });
    expect(g.insertEvent.mock.calls[0][2]).toMatchObject({
      summary: 'Solicitud de cita · Limpieza · Ana',
      bookingId: 'bk_1',
      confirmed: false,
    });
    expect(db.update).toHaveBeenCalledWith({ where: { id: 'bk_1' }, data: { externalEventId: 'ev_1' } });
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalledTimes(1));
    expect(g.sendBookingRequestEmail.mock.calls[0][0]).toMatchObject({
      to: 'duena@clinica.example',
      label: 'hoy a las 12:00',
      calendarEventCreated: true,
      confirmed: false,
    });
  });

  it('repetir «el 2» no la apunta dos veces', async () => {
    db.findFirst.mockResolvedValue({ id: 'bk_prev', status: 'solicitada' });
    const r = await requestCalendarBooking(prisma, ctx(), input);
    expect(r).toMatchObject({ ok: true, bookingId: 'bk_prev', created: false });
    expect(r.text).toContain('Ya tengo apuntada');
    expect(db.create).not.toHaveBeenCalled();
    expect(g.insertEvent).not.toHaveBeenCalled();
  });

  it('un número fuera de la lista no apunta nada', async () => {
    const r = await requestCalendarBooking(prisma, ctx(), { ...input, choice: 3 });
    expect(r).toMatchObject({ ok: false, reason: 'invalid_choice' });
    expect(r.text).toContain('del 1 al 2');
    expect(db.create).not.toHaveBeenCalled();
  });

  it('si el hueco se ocupó entretanto, ofrece otros y no apunta', async () => {
    g.queryBusy.mockResolvedValue({ ok: true, busy: [{ start: d('2026-12-07T12:00:00Z'), end: d('2026-12-07T13:00:00Z') }] });
    const r = await requestCalendarBooking(prisma, ctx(), input);
    expect(r).toMatchObject({ ok: false, reason: 'slot_taken' });
    expect(r.text).toMatch(/^Ese hueco se acaba de ocupar\. Huecos libres para Limpieza:/);
    if (r.ok || r.reason !== 'slot_taken') throw new Error('esperaba slot_taken');
    expect(r.offer?.slots.map((s) => s.start)).not.toContain('2026-12-07T12:00:00.000Z');
    expect(db.create).not.toHaveBeenCalled();
  });

  it('si Google no acepta el evento, la solicitud queda igual y el correo lo dice', async () => {
    g.insertEvent.mockResolvedValue({ ok: false, error: 'event_insert_http_403' });
    const r = await requestCalendarBooking(prisma, ctx(), input);
    expect(r).toMatchObject({ ok: true, created: true });
    expect(db.update).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalledTimes(1));
    expect(g.sendBookingRequestEmail.mock.calls[0][0].calendarEventCreated).toBe(false);
  });

  it('en el chat web pide el contacto en el formulario', async () => {
    const r = await requestCalendarBooking(prisma, ctx(), { ...input, byForm: true });
    expect(r.text).toContain('formulario');
  });

  it('sin agenda disponible no apunta nada', async () => {
    g.queryBusy.mockResolvedValue({ ok: false, error: 'freebusy_failed' });
    expect(await requestCalendarBooking(prisma, ctx(), input)).toEqual({
      ok: false,
      reason: 'calendar_unavailable',
      text: CALENDAR_UNAVAILABLE_TEXT,
    });
    expect(db.create).not.toHaveBeenCalled();
  });
});

describe('requestCalendarBooking — reserva directa (fase B)', () => {
  const offer: BookingOffer = {
    service: 'Limpieza',
    durationMinutes: 30,
    createdAt: NOW.toISOString(),
    slots: [{ start: '2026-12-07T12:00:00.000Z', end: '2026-12-07T12:30:00.000Z', label: 'hoy a las 12:00' }],
  };
  const input = {
    offer,
    choice: 1,
    customerName: 'Ana',
    conversationId: 'conv_1',
    channel: 'whatsapp',
    byForm: false,
    businessName: 'Clínica Orly',
  };
  const direct = () => ctx({ bookingMode: 'directa' });

  it('con el evento en la agenda: confirmada, auditada como del bot y dicho así', async () => {
    const r = await requestCalendarBooking(prisma, direct(), input);
    expect(r).toEqual({
      ok: true,
      bookingId: 'bk_1',
      created: true,
      status: 'confirmada',
      text: 'Listo: tu cita queda confirmada para hoy a las 12:00.',
    });
    // Nace solicitada (la fila existe aunque el calendario falle) y pasa a
    // confirmada SOLO después de que el evento esté creado.
    expect(db.create.mock.calls[0][0].data.status).toBe('solicitada');
    expect(g.insertEvent.mock.calls[0][2]).toMatchObject({ summary: 'Cita · Limpieza · Ana', confirmed: true });
    expect(db.update).toHaveBeenCalledWith({
      where: { id: 'bk_1' },
      data: { externalEventId: 'ev_1', status: 'confirmada', decidedAt: NOW },
    });
    expect(db.auditCreate.mock.calls.map((c) => c[0].data)).toEqual([
      expect.objectContaining({ action: 'created', toStatus: 'solicitada', actorId: 'bot:whatsapp' }),
      expect.objectContaining({ action: 'confirmed', fromStatus: 'solicitada', toStatus: 'confirmada', actorId: 'bot:whatsapp' }),
    ]);
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalledTimes(1));
    expect(g.sendBookingRequestEmail.mock.calls[0][0]).toMatchObject({ confirmed: true, directModeFellBack: false });
  });

  it('si el evento no llega a la agenda, se queda en solicitud y la persona lo lee así', async () => {
    g.insertEvent.mockResolvedValue({ ok: false, error: 'event_insert_http_500' });
    const r = await requestCalendarBooking(prisma, direct(), input);
    expect(r).toMatchObject({ ok: true, status: 'solicitada' });
    expect(r.text).toContain('Todavía no está confirmada');
    expect(r.text).not.toContain('queda confirmada');
    expect(db.update).not.toHaveBeenCalled();
    expect(db.auditCreate).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalledTimes(1));
    expect(g.sendBookingRequestEmail.mock.calls[0][0]).toMatchObject({ confirmed: false, directModeFellBack: true });
  });

  it('en el chat web pide el contacto «por si el negocio necesita contactarte»', async () => {
    const r = await requestCalendarBooking(prisma, direct(), { ...input, byForm: true });
    expect(r.text).toContain('queda confirmada');
    expect(r.text).toContain('formulario');
  });

  it('repetir «el 1» sobre una confirmada dice que ya está confirmada', async () => {
    db.findFirst.mockResolvedValue({ id: 'bk_prev', status: 'confirmada' });
    const r = await requestCalendarBooking(prisma, direct(), input);
    expect(r).toEqual({
      ok: true,
      bookingId: 'bk_prev',
      created: false,
      status: 'confirmada',
      text: 'Ya tienes la cita confirmada para hoy a las 12:00.',
    });
  });

  it('el evento va al proveedor de la agenda y la cita lo recuerda', async () => {
    await requestCalendarBooking(prisma, ctx({ provider: 'microsoft', calendarId: 'AAMkAD', bookingMode: 'directa' }), input);
    expect(g.calendarProvider).toHaveBeenCalledWith('microsoft');
    expect(db.create.mock.calls[0][0].data).toMatchObject({ calendarProvider: 'microsoft', calendarId: 'AAMkAD' });
  });
});

describe('decideBooking', () => {
  const booking = {
    id: 'bk_1',
    clientId: 'c1',
    clientProductId: 'cp_1',
    status: 'solicitada',
    calendarProvider: 'google',
    calendarId: 'primary',
    externalEventId: 'ev_1',
    serviceName: 'Limpieza',
    customerName: 'Ana',
    // decideBooking usa el reloj real: una cita futura de verdad.
    startsAt: new Date('2099-01-05T10:00:00Z'),
  };
  const connection = {
    id: 'conn_1',
    clientProductId: 'cp_1',
    clientId: 'c1',
    provider: 'google',
    status: 'active',
    refreshTokenCiphertext: Buffer.alloc(1),
    refreshTokenIv: Buffer.alloc(1),
    refreshTokenTag: Buffer.alloc(1),
  };

  beforeEach(() => {
    db.findUnique.mockResolvedValue(booking);
    db.connectionFindUnique.mockResolvedValue(connection);
  });

  it('confirmar: estado, auditoría y el evento pasa a confirmado', async () => {
    expect(await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'confirm' })).toEqual({
      ok: true,
      status: 'confirmada',
      calendarSynced: true,
      customerNotice: 'sent_text',
      replacedBookingId: null,
    });
    expect(db.update.mock.calls[0][0].data).toMatchObject({ status: 'confirmada' });
    expect(db.auditCreate.mock.calls[0][0].data).toMatchObject({
      action: 'confirmed',
      fromStatus: 'solicitada',
      toStatus: 'confirmada',
      actorId: 'client:c1',
    });
    expect(g.confirmEvent).toHaveBeenCalledWith('tok', 'primary', 'ev_1', 'Cita · Limpieza · Ana');
  });

  it('rechazar borra el evento provisional', async () => {
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'reject' });
    expect(r).toEqual({ ok: true, status: 'rechazada', calendarSynced: true, customerNotice: 'sent_text', replacedBookingId: null });
    expect(g.deleteEvent).toHaveBeenCalledWith('tok', 'primary', 'ev_1');
  });

  it('la cita de otro cliente no existe', async () => {
    expect(await decideBooking(prisma, { clientId: 'otro', bookingId: 'bk_1', decision: 'confirm' })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(db.update).not.toHaveBeenCalled();
  });

  it('una ya rechazada no se confirma', async () => {
    db.findUnique.mockResolvedValue({ ...booking, status: 'rechazada' });
    expect(await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'confirm' })).toEqual({
      ok: false,
      error: 'invalid_transition',
    });
  });

  it('si el calendario falla, la decisión vale igual y se avisa de que no se sincronizó', async () => {
    g.getCalendarAccess.mockResolvedValue({ ok: false, error: 'invalid_grant', tokenRejected: true });
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'confirm' });
    expect(r).toEqual({ ok: true, status: 'confirmada', calendarSynced: false, customerNotice: 'sent_text', replacedBookingId: null });
    expect(db.update).toHaveBeenCalled();
    expect(g.getCalendarAccess).toHaveBeenCalledWith(prisma, expect.objectContaining({ connectionId: 'conn_1', provider: 'google' }));
  });

  it('si el negocio se pasó al otro proveedor, el evento viejo no se toca con el token nuevo', async () => {
    db.connectionFindUnique.mockResolvedValue({ ...connection, provider: 'microsoft' });
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'reject' });
    expect(r).toEqual({ ok: true, status: 'rechazada', calendarSynced: false, customerNotice: 'sent_text', replacedBookingId: null });
    expect(g.getCalendarAccess).not.toHaveBeenCalled();
    expect(g.deleteEvent).not.toHaveBeenCalled();
  });

  it('cancelar una reservada directamente borra su evento', async () => {
    db.findUnique.mockResolvedValue({ ...booking, status: 'confirmada' });
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'cancel' });
    expect(r).toEqual({ ok: true, status: 'cancelada', calendarSynced: true, customerNotice: 'sent_text', replacedBookingId: null });
    expect(g.deleteEvent).toHaveBeenCalledWith('tok', 'primary', 'ev_1');
  });

  it('sin evento en Google no hay nada que sincronizar', async () => {
    db.findUnique.mockResolvedValue({ ...booking, externalEventId: null });
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'cancel' });
    expect(r).toEqual({ ok: true, status: 'cancelada', calendarSynced: false, customerNotice: 'sent_text', replacedBookingId: null });
    expect(g.deleteEvent).not.toHaveBeenCalled();
  });

  // Fase C
  it('avisa a la persona: «confirmada» al confirmar, «no va a poder ser» al rechazar o cancelar', async () => {
    await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'confirm' });
    expect(g.notifyBookingCustomer).toHaveBeenLastCalledWith(prisma, expect.objectContaining({ bookingId: 'bk_1', kind: 'confirmed' }));
    await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'reject' });
    expect(g.notifyBookingCustomer).toHaveBeenLastCalledWith(prisma, expect.objectContaining({ kind: 'unavailable' }));
    db.findUnique.mockResolvedValue({ ...booking, status: 'confirmada' });
    await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'cancel' });
    expect(g.notifyBookingCustomer).toHaveBeenLastCalledWith(prisma, expect.objectContaining({ kind: 'unavailable' }));
  });

  it('guarda cómo le llegó el aviso, y si no le llegó la decisión vale igual', async () => {
    g.notifyBookingCustomer.mockResolvedValue({ outcome: 'skipped_outside_window' });
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'confirm' });
    expect(r).toMatchObject({ ok: true, status: 'confirmada', customerNotice: 'skipped_outside_window' });
    expect(db.update).toHaveBeenLastCalledWith({ where: { id: 'bk_1' }, data: { noticeOutcome: 'skipped_outside_window' } });
  });

  it('una cita que ya pasó no se avisa', async () => {
    db.findUnique.mockResolvedValue({ ...booking, status: 'confirmada', startsAt: new Date('2020-01-01T10:00:00Z') });
    const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_1', decision: 'cancel' });
    expect(r).toMatchObject({ ok: true, status: 'cancelada', customerNotice: null });
    expect(g.notifyBookingCustomer).not.toHaveBeenCalled();
  });
});

describe('quién canceló la cita', () => {
  it('traduce el actor de la auditoría', () => {
    expect(cancelledByFromActor('bot:whatsapp')).toBe('customer');
    expect(cancelledByFromActor('bot')).toBe('customer');
    expect(cancelledByFromActor('client:c1')).toBe('business');
    expect(cancelledByFromActor('operator:o1')).toBeNull();
    expect(cancelledByFromActor(null)).toBeNull();
    expect(cancelledByFromActor(undefined)).toBeNull();
  });

  function row(over: Record<string, unknown>) {
    return {
      id: 'bk',
      status: 'confirmada',
      serviceName: null,
      customerName: null,
      startsAt: new Date('2026-12-10T09:00:00Z'),
      endsAt: new Date('2026-12-10T09:30:00Z'),
      timezone: 'Atlantic/Canary',
      channel: 'whatsapp',
      conversationId: 'conv',
      externalEventId: null,
      createdAt: new Date('2026-12-04T09:00:00Z'),
      noticeOutcome: null,
      reminderOutcome: null,
      audits: [],
      ...over,
    };
  }

  it('la lista dice quién canceló, sacándolo de la última fila de cancelación', async () => {
    const findMany = vi.fn().mockResolvedValue([
      row({ id: 'a', status: 'cancelada', audits: [{ actorId: 'bot:telegram' }] }),
      row({ id: 'b', status: 'cancelada', audits: [{ actorId: 'client:c1' }] }),
      row({ id: 'c', status: 'cancelada', audits: [] }),
      row({ id: 'd', status: 'confirmada' }),
    ]);
    const prisma = { chatbotBooking: { findMany } } as never;
    const list = await listBookingsForClient(prisma, 'c1', new Date('2026-12-04T10:00:00Z'));
    expect(list.map((b) => [b.id, b.cancelledBy])).toEqual([
      ['a', 'customer'],
      ['b', 'business'],
      ['c', null],
      ['d', null],
    ]);
    expect(findMany.mock.calls[0][0].include).toEqual({
      audits: { where: { toStatus: 'cancelada' }, orderBy: { changedAt: 'desc' }, take: 1, select: { actorId: true, action: true } },
      replacesBooking: { select: { startsAt: true, timezone: true } },
    });
  });
});

// ---------------------------------------------------------------------------
// Cambiar de día — la reserva que sustituye a otra y la decisión del negocio.
// ---------------------------------------------------------------------------

describe('cambiar de día', () => {
  const offer: BookingOffer = {
    service: 'Limpieza',
    durationMinutes: 30,
    createdAt: NOW.toISOString(),
    slots: [{ start: '2026-12-07T12:00:00.000Z', end: '2026-12-07T12:30:00.000Z', label: 'hoy a las 12:00' }],
    replaces: { bookingId: 'bk_old', label: 'mañana (martes 8) a las 10:00 (Limpieza)' },
  };
  const replaces = { bookingId: 'bk_old', label: 'mañana (martes 8) a las 10:00 (Limpieza)' };
  const input = {
    offer,
    choice: 1,
    customerName: 'Ana',
    conversationId: 'conv_1',
    channel: 'whatsapp',
    byForm: false,
    businessName: 'Clínica Orly',
    replaces,
  };
  const old = {
    id: 'bk_old',
    clientId: 'c1',
    clientProductId: 'cp_1',
    status: 'confirmada',
    calendarProvider: 'google',
    calendarId: 'primary',
    externalEventId: 'ev_old',
    serviceName: 'Limpieza',
    customerName: 'Ana',
    startsAt: d('2026-12-08T10:00:00Z'),
    timezone: TZ,
  };
  const connection = {
    id: 'conn_1',
    clientProductId: 'cp_1',
    clientId: 'c1',
    provider: 'google',
    status: 'active',
    refreshTokenCiphertext: Buffer.alloc(1),
    refreshTokenIv: Buffer.alloc(1),
    refreshTokenTag: Buffer.alloc(1),
  };

  beforeEach(() => {
    db.findUnique.mockResolvedValue(old);
    db.connectionFindUnique.mockResolvedValue(connection);
  });

  it('textos: confirmado, la vieja queda anulada; en solicitud, sigue en pie', () => {
    expect(buildRescheduledText('hoy a las 12:00', 'mañana a las 10:00', false)).toBe(
      'Listo: tu cita pasa a hoy a las 12:00. La de mañana a las 10:00 queda anulada.',
    );
    expect(buildRescheduleRequestedText('hoy a las 12:00', 'mañana a las 10:00', false)).toBe(
      'He pedido el cambio de tu cita a hoy a las 12:00. Hasta que el negocio lo confirme, tu cita de mañana a las 10:00 sigue en pie.',
    );
  });

  it('en solicitud: la nueva apunta a la vieja y la vieja NO se toca', async () => {
    const r = await requestCalendarBooking(prisma, ctx(), input);
    expect(r).toMatchObject({ ok: true, status: 'solicitada', created: true });
    expect(r.ok && r.text).toBe(
      'He pedido el cambio de tu cita a hoy a las 12:00. Hasta que el negocio lo confirme, tu cita de mañana (martes 8) a las 10:00 (Limpieza) sigue en pie.',
    );
    expect(db.create.mock.calls[0][0].data.replacesBookingId).toBe('bk_old');
    expect(db.updateMany).not.toHaveBeenCalled();
    expect(g.deleteEvent).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalledTimes(1));
    expect(g.sendBookingRequestEmail.mock.calls[0][0]).toMatchObject({
      rescheduleFrom: replaces.label,
      confirmed: false,
    });
    expect(g.sendBookingRequestEmail.mock.calls[0][0].replacedCalendar).toBeUndefined();
  });

  it('en directa con el evento en la agenda: la vieja se anula en el mismo paso', async () => {
    const r = await requestCalendarBooking(prisma, ctx({ bookingMode: 'directa' }), input);
    expect(r).toMatchObject({ ok: true, status: 'confirmada' });
    expect(r.ok && r.text).toBe(
      'Listo: tu cita pasa a hoy a las 12:00. La de mañana (martes 8) a las 10:00 (Limpieza) queda anulada.',
    );
    // Condicionado al estado leído, auditado como cambio y su evento borrado.
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: 'bk_old', status: 'confirmada' },
      data: { status: 'cancelada', decidedAt: NOW },
    });
    expect(db.auditCreate.mock.calls.map((c) => c[0].data)).toContainEqual(
      expect.objectContaining({ bookingId: 'bk_old', action: 'rescheduled', toStatus: 'cancelada', actorId: 'bot:whatsapp' }),
    );
    expect(g.deleteEvent).toHaveBeenCalledWith('tok', 'primary', 'ev_old');
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalledTimes(1));
    expect(g.sendBookingRequestEmail.mock.calls[0][0]).toMatchObject({ confirmed: true, replacedCalendar: 'deleted' });
  });

  it('en directa pero el evento nuevo no entra: solicitud, y la vieja sigue en pie', async () => {
    g.insertEvent.mockResolvedValue({ ok: false, error: 'boom' });
    const r = await requestCalendarBooking(prisma, ctx({ bookingMode: 'directa' }), input);
    expect(r).toMatchObject({ ok: true, status: 'solicitada' });
    expect(r.ok && r.text).toContain('sigue en pie');
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it('si el hueco se ocupó, la oferta nueva sigue siendo un cambio', async () => {
    g.queryBusy
      .mockResolvedValueOnce({ ok: true, busy: [{ start: d('2026-12-07T12:00:00Z'), end: d('2026-12-07T12:30:00Z') }] })
      .mockResolvedValue({ ok: true, busy: [] });
    const r = await requestCalendarBooking(prisma, ctx(), input);
    expect(r).toMatchObject({ ok: false, reason: 'slot_taken' });
    expect(!r.ok && r.reason === 'slot_taken' && r.offer?.replaces).toEqual(replaces);
  });

  it('sin replaces (la vieja ya no estaba), la nueva va como una cita más', async () => {
    const r = await requestCalendarBooking(prisma, ctx(), { ...input, replaces: null });
    expect(r.ok && r.text).toBe(
      'He apuntado tu solicitud de cita para hoy a las 12:00. Todavía no está confirmada: el negocio la revisará y te la confirmará.',
    );
    expect(db.create.mock.calls[0][0].data.replacesBookingId).toBeUndefined();
  });

  it('retireReplacedBooking no toca una cita de otro cliente, ya cancelada o pasada', async () => {
    db.findUnique.mockResolvedValueOnce({ ...old, clientId: 'otro' });
    expect(await retireReplacedBooking(prisma, { bookingId: 'bk_old', clientId: 'c1', actorId: 'bot:web', now: NOW })).toEqual({ retired: false });
    db.findUnique.mockResolvedValueOnce({ ...old, status: 'cancelada' });
    expect(await retireReplacedBooking(prisma, { bookingId: 'bk_old', clientId: 'c1', actorId: 'bot:web', now: NOW })).toEqual({ retired: false });
    db.findUnique.mockResolvedValueOnce({ ...old, startsAt: d('2026-12-01T10:00:00Z') });
    expect(await retireReplacedBooking(prisma, { bookingId: 'bk_old', clientId: 'c1', actorId: 'bot:web', now: NOW })).toEqual({ retired: false });
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it('retireReplacedBooking: si alguien la cambió a la vez, no se pisa', async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    expect(await retireReplacedBooking(prisma, { bookingId: 'bk_old', clientId: 'c1', actorId: 'bot:web', now: NOW })).toEqual({ retired: false });
    expect(db.auditCreate).not.toHaveBeenCalled();
    expect(g.deleteEvent).not.toHaveBeenCalled();
  });

  describe('el negocio decide un cambio pendiente', () => {
    const pending = {
      id: 'bk_new',
      clientId: 'c1',
      clientProductId: 'cp_1',
      status: 'solicitada',
      calendarProvider: 'google',
      calendarId: 'primary',
      externalEventId: 'ev_new',
      serviceName: 'Limpieza',
      customerName: 'Ana',
      startsAt: new Date('2099-01-05T10:00:00Z'),
      replacesBookingId: 'bk_old',
    };
    const oldFuture = { ...old, startsAt: new Date('2099-01-03T10:00:00Z') };

    it('confirmar la nueva anula la vieja, se lo dice a la persona y lo devuelve', async () => {
      db.findUnique.mockImplementation(async (q: { where: { id: string } }) => (q.where.id === 'bk_new' ? pending : oldFuture));
      const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_new', decision: 'confirm' });
      expect(r).toMatchObject({ ok: true, status: 'confirmada', replacedBookingId: 'bk_old' });
      expect(db.updateMany).toHaveBeenCalledWith({
        where: { id: 'bk_old', status: 'confirmada' },
        data: expect.objectContaining({ status: 'cancelada' }),
      });
      expect(db.auditCreate.mock.calls.map((c) => c[0].data)).toContainEqual(
        expect.objectContaining({ bookingId: 'bk_old', action: 'rescheduled', actorId: 'client:c1' }),
      );
      expect(g.deleteEvent).toHaveBeenCalledWith('tok', 'primary', 'ev_old');
      expect(g.notifyBookingCustomer.mock.calls[0][1]).toMatchObject({ bookingId: 'bk_new', kind: 'confirmed' });
      expect(g.notifyBookingCustomer.mock.calls[0][1].note).toMatch(/^La de .* queda anulada\.$/);
    });

    it('rechazar la nueva deja la vieja como estaba, y se lo dice', async () => {
      db.findUnique.mockImplementation(async (q: { where: { id: string } }) => (q.where.id === 'bk_new' ? pending : oldFuture));
      const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_new', decision: 'reject' });
      expect(r).toMatchObject({ ok: true, status: 'rechazada', replacedBookingId: null });
      expect(db.updateMany).not.toHaveBeenCalled();
      expect(g.notifyBookingCustomer.mock.calls[0][1]).toMatchObject({ kind: 'unavailable' });
      expect(g.notifyBookingCustomer.mock.calls[0][1].note).toMatch(/^Tu cita de .* sigue en pie\.$/);
    });

    it('si la vieja ya no está activa, confirmar no anula nada ni lo menciona', async () => {
      db.findUnique.mockImplementation(async (q: { where: { id: string } }) =>
        q.where.id === 'bk_new' ? pending : { ...oldFuture, status: 'cancelada' },
      );
      const r = await decideBooking(prisma, { clientId: 'c1', bookingId: 'bk_new', decision: 'confirm' });
      expect(r).toMatchObject({ ok: true, replacedBookingId: null });
      expect(db.updateMany).not.toHaveBeenCalled();
      expect(g.notifyBookingCustomer.mock.calls[0][1].note).toBeUndefined();
    });
  });

  it('la lista marca la vieja como cambiada de día y la nueva dice a cuál sustituye', async () => {
    db.findMany.mockResolvedValue([
      {
        ...old,
        status: 'cancelada',
        endsAt: d('2026-12-08T10:30:00Z'),
        channel: 'whatsapp',
        conversationId: 'conv_1',
        createdAt: NOW,
        noticeOutcome: null,
        reminderOutcome: null,
        audits: [{ actorId: 'client:c1', action: 'rescheduled' }],
        replacesBooking: null,
      },
      {
        ...old,
        id: 'bk_new',
        status: 'confirmada',
        startsAt: d('2026-12-09T10:00:00Z'),
        endsAt: d('2026-12-09T10:30:00Z'),
        channel: 'whatsapp',
        conversationId: 'conv_1',
        createdAt: NOW,
        noticeOutcome: null,
        reminderOutcome: null,
        audits: [],
        replacesBooking: { startsAt: d('2026-12-08T10:00:00Z'), timezone: TZ },
      },
    ]);
    const list = await listBookingsForClient(prisma, 'c1', NOW);
    expect(list[0]).toMatchObject({ cancelledBy: 'rescheduled', replaces: null });
    expect(list[1]).toMatchObject({ cancelledBy: null, replaces: { startsAt: '2026-12-08T10:00:00.000Z', timezone: TZ } });
  });
});

describe('requestCalendarBooking — cifrado al guardar', () => {
  beforeEach(() => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32));
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('guarda servicio y nombre cifrados; el evento del calendario y el correo los llevan en claro', async () => {
    const offer: BookingOffer = {
      service: 'Limpieza',
      durationMinutes: 30,
      createdAt: NOW.toISOString(),
      slots: [{ start: '2026-12-07T12:00:00.000Z', end: '2026-12-07T12:30:00.000Z', label: 'hoy a las 12:00' }],
    };
    await requestCalendarBooking(prisma, ctx(), {
      offer, choice: 1, customerName: 'Ana', conversationId: 'conv_1', channel: 'whatsapp', byForm: false, businessName: 'Clínica Orly',
    });
    const { data } = db.create.mock.calls[0][0];
    expect(isSealed(data.serviceName)).toBe(true);
    expect(isSealed(data.customerName)).toBe(true);
    expect(openText(data.serviceName)).toBe('Limpieza');
    expect(openText(data.customerName)).toBe('Ana');
    expect(g.insertEvent.mock.calls[0][2].summary).toContain('Limpieza');
    expect(g.insertEvent.mock.calls[0][2].summary).toContain('Ana');
    await vi.waitFor(() => expect(g.sendBookingRequestEmail).toHaveBeenCalled());
    expect(g.sendBookingRequestEmail).toHaveBeenCalledWith(expect.objectContaining({ service: 'Limpieza', customerName: 'Ana' }));
  });
});

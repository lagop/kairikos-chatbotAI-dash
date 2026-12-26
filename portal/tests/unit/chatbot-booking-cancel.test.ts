// =============================================================================
// Cancelación desde el chat — lib/chatbot-booking-cancel.ts.
//
// Lo que importa:
//   - quién es la persona lo dice la plataforma: en WhatsApp y compañía, su id
//     entero (no basta el prefijo); en la web, solo su propia conversación;
//   - nunca se cancela una cita que no se le enseñó, ni con una lista caducada;
//   - antes de cancelar se vuelve a comprobar, y si el negocio la decidió a la
//     vez, no se pisa su decisión;
//   - al cancelar: auditoría con el bot como actor, calendario y correo.
//
// Atlantic/Canary va a UTC+0 en invierno: las horas locales y las Z coinciden.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  syncDecisionToCalendar: vi.fn(),
  sendBookingRequestEmail: vi.fn(),
}));

vi.mock('@/lib/chatbot-bookings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-bookings')>()),
  syncDecisionToCalendar: (...a: unknown[]) => m.syncDecisionToCalendar(...a),
}));
vi.mock('@/lib/booking-request-email', () => ({
  sendBookingRequestEmail: (...a: unknown[]) => m.sendBookingRequestEmail(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  CANCEL_OFFER_TTL_MS,
  NO_CANCELLABLE_TEXT,
  buildCancelListText,
  cancelBookingFromChat,
  cancelScopeFor,
  findLatestCancelOffer,
  listCancellableBookings,
  offerCancellation,
  type CancelOffer,
  type CancelScope,
} from '@/lib/chatbot-booking-cancel';

const TZ = 'Atlantic/Canary';
const NOW = new Date('2026-12-07T08:00:00Z'); // lunes, 08:00

const WA: CancelScope = { kind: 'person', channel: 'whatsapp', recipient: '34600111222', sessionPrefix: 'whatsapp-34600111222-' };

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bk_1',
    status: 'confirmada',
    startsAt: new Date('2026-12-08T10:00:00Z'),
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

const db = {
  findMany: vi.fn(),
  updateMany: vi.fn(),
  auditCreate: vi.fn(),
  clientFindUnique: vi.fn(),
};

const prisma = {
  chatbotBooking: {
    findMany: (...a: unknown[]) => db.findMany(...a),
    updateMany: (...a: unknown[]) => db.updateMany(...a),
  },
  chatbotBookingAudit: { create: (...a: unknown[]) => db.auditCreate(...a) },
  chatbotClient: { findUnique: (...a: unknown[]) => db.clientFindUnique(...a) },
  $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
} as unknown as Parameters<typeof offerCancellation>[0];

beforeEach(() => {
  for (const fn of [...Object.values(m), ...Object.values(db)]) fn.mockReset();
  db.findMany.mockResolvedValue([booking()]);
  db.updateMany.mockResolvedValue({ count: 1 });
  db.auditCreate.mockResolvedValue({});
  db.clientFindUnique.mockResolvedValue({ email: 'duena@clinica.example' });
  m.syncDecisionToCalendar.mockResolvedValue(true);
  m.sendBookingRequestEmail.mockResolvedValue({ ok: true, messageId: 'm1' });
});

// ---------------------------------------------------------------------------
// Puras
// ---------------------------------------------------------------------------

describe('cancelScopeFor', () => {
  it('en los canales con identidad, la persona sale del prefijo de sesión de la ruta', () => {
    expect(cancelScopeFor('whatsapp', { kind: 'inactivity', sessionPrefix: 'whatsapp-34600111222-' }, null)).toEqual(WA);
    expect(cancelScopeFor('telegram', { kind: 'inactivity', sessionPrefix: 'telegram--100123-' }, 'conv_1')).toEqual({
      kind: 'person',
      channel: 'telegram',
      recipient: '-100123',
      sessionPrefix: 'telegram--100123-',
    });
  });

  it('un prefijo de otro canal o mal formado no da identidad', () => {
    expect(cancelScopeFor('whatsapp', { kind: 'inactivity', sessionPrefix: 'telegram-1-' }, null)).toBeNull();
    expect(cancelScopeFor('whatsapp', { kind: 'inactivity', sessionPrefix: 'whatsapp-' }, null)).toBeNull();
    expect(cancelScopeFor('whatsapp', { kind: 'inactivity', sessionPrefix: 'whatsapp-34600' }, null)).toBeNull();
  });

  it('en la web, solo la propia conversación; sin conversación, nada', () => {
    expect(cancelScopeFor('web', { kind: 'exact', externalSessionId: 'abc' }, 'conv_1')).toEqual({
      kind: 'conversation',
      conversationId: 'conv_1',
    });
    expect(cancelScopeFor('web', { kind: 'exact', externalSessionId: 'abc' }, null)).toBeNull();
  });
});

describe('textos y la lista guardada', () => {
  const offer: CancelOffer = {
    createdAt: NOW.toISOString(),
    items: [{ n: 1, bookingId: 'bk_1', label: 'mañana (martes 8) a las 10:00 (Limpieza)' }],
  };

  it('una sola cita pide «1»; varias, el número', () => {
    expect(buildCancelListText(offer.items)).toBe(
      'Tienes esta cita:\n1. mañana (martes 8) a las 10:00 (Limpieza)\nSi quieres cancelarla, contesta «1».',
    );
    expect(buildCancelListText([...offer.items, { n: 2, bookingId: 'bk_2', label: 'x' }])).toContain(
      'Dime el número de la que quieres cancelar.',
    );
  });

  it('findLatestCancelOffer: la última, vigente y bien formada', () => {
    const turn = (o: unknown) => ({ role: 'assistant', content: '…', cancelOffer: o });
    expect(findLatestCancelOffer([turn(offer)], NOW)).toEqual(offer);
    expect(findLatestCancelOffer([turn(offer)], new Date(NOW.getTime() + CANCEL_OFFER_TTL_MS + 1))).toBeNull();
    // Una lista rota más reciente no resucita la anterior.
    expect(findLatestCancelOffer([turn(offer), turn({ createdAt: 'x', items: [{ n: 1 }] })], NOW)).toBeNull();
    expect(findLatestCancelOffer([{ role: 'user', content: '1', cancelOffer: offer }], NOW)).toBeNull();
    expect(findLatestCancelOffer([turn({ createdAt: NOW.toISOString(), items: [] })], NOW)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Con la base de datos
// ---------------------------------------------------------------------------

describe('listCancellableBookings', () => {
  it('por persona: este chatbot, futuras, cancelables, y el id tiene que coincidir entero', async () => {
    db.findMany.mockResolvedValue([
      booking(),
      // Mismo prefijo, otra persona (un id que empieza igual): fuera.
      booking({ id: 'bk_x', conversation: { externalSessionId: 'whatsapp-34600111222-99-1733', channel: 'whatsapp' } }),
      booking({ id: 'bk_y', conversation: null }),
    ]);
    const rows = await listCancellableBookings(prisma, { clientProductId: 'cp_1', scope: WA, now: NOW });
    expect(rows.map((r) => r.id)).toEqual(['bk_1']);
    expect(db.findMany.mock.calls[0][0].where).toEqual({
      clientProductId: 'cp_1',
      status: { in: ['solicitada', 'confirmada'] },
      startsAt: { gt: NOW },
      conversation: { channel: 'whatsapp', externalSessionId: { startsWith: 'whatsapp-34600111222-' } },
    });
  });

  it('en la web, solo las de esta conversación', async () => {
    await listCancellableBookings(prisma, { clientProductId: 'cp_1', scope: { kind: 'conversation', conversationId: 'conv_1' }, now: NOW });
    expect(db.findMany.mock.calls[0][0].where).toMatchObject({ conversationId: 'conv_1' });
    expect(db.findMany.mock.calls[0][0].where.conversation).toBeUndefined();
  });
});

describe('offerCancellation', () => {
  it('enumera sus citas y guarda la lista', async () => {
    const r = await offerCancellation(prisma, { clientProductId: 'cp_1', scope: WA, now: NOW });
    expect(r).toEqual({
      ok: true,
      text: 'Tienes esta cita:\n1. mañana (martes 8) a las 10:00 (Limpieza)\nSi quieres cancelarla, contesta «1».',
      offer: { createdAt: NOW.toISOString(), items: [{ n: 1, bookingId: 'bk_1', label: 'mañana (martes 8) a las 10:00 (Limpieza)' }] },
    });
  });

  it('sin citas, o sin saber quién es, lo dice y no guarda lista', async () => {
    db.findMany.mockResolvedValue([]);
    expect(await offerCancellation(prisma, { clientProductId: 'cp_1', scope: WA, now: NOW })).toEqual({
      ok: false,
      reason: 'none',
      text: NO_CANCELLABLE_TEXT,
    });
    expect((await offerCancellation(prisma, { clientProductId: 'cp_1', scope: null, now: NOW })).ok).toBe(false);
  });

  it('si la base de datos falla, no lanza', async () => {
    db.findMany.mockRejectedValue(new Error('caída'));
    expect(await offerCancellation(prisma, { clientProductId: 'cp_1', scope: WA, now: NOW })).toMatchObject({
      ok: false,
      reason: 'unavailable',
    });
  });
});

describe('cancelBookingFromChat', () => {
  const offer: CancelOffer = { createdAt: NOW.toISOString(), items: [{ n: 1, bookingId: 'bk_1', label: 'x' }] };
  const input = {
    clientId: 'c1',
    clientProductId: 'cp_1',
    scope: WA,
    offer,
    choice: 1,
    channel: 'whatsapp',
    businessName: 'Clínica Orly',
    now: NOW,
  };

  it('cancela: estado condicionado, auditoría del bot, calendario y correo', async () => {
    const r = await cancelBookingFromChat(prisma, input);
    expect(r).toEqual({
      ok: true,
      text: 'Hecho: tu cita de mañana (martes 8) a las 10:00 (Limpieza) queda cancelada.',
      bookingId: 'bk_1',
      calendarSynced: true,
    });
    expect(db.updateMany).toHaveBeenCalledWith({
      where: { id: 'bk_1', status: 'confirmada' },
      data: { status: 'cancelada', decidedAt: NOW },
    });
    expect(db.auditCreate.mock.calls[0][0].data).toEqual({
      bookingId: 'bk_1',
      clientId: 'c1',
      action: 'cancelled',
      fromStatus: 'confirmada',
      toStatus: 'cancelada',
      actorId: 'bot:whatsapp',
    });
    expect(m.syncDecisionToCalendar).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: 'bk_1' }), 'cancelada');
    expect(m.sendBookingRequestEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'duena@clinica.example',
        cancelledByCustomer: true,
        calendarEventCreated: true,
        calendarEventDeleted: true,
        label: 'mañana (martes 8) a las 10:00',
        service: 'Limpieza',
        conversationId: 'conv_old',
      }),
    );
  });

  it('un número que no está en la lista no cancela nada y la repite', async () => {
    const r = await cancelBookingFromChat(prisma, { ...input, choice: 3 });
    expect(r).toMatchObject({ ok: false, reason: 'invalid_choice', offer });
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it('si ya no es suya, ya pasó o cambió de estado, no la toca y enseña lo que queda', async () => {
    db.findMany.mockResolvedValue([booking({ id: 'bk_2' })]);
    const r = await cancelBookingFromChat(prisma, input);
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ reason: 'gone' });
    expect(r.text).toContain('ya no se puede cancelar');
    expect(r.ok === false && r.offer?.items[0].bookingId).toBe('bk_2');
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it('si el negocio la decidió a la vez, gana él: ni auditoría ni correo', async () => {
    db.updateMany.mockResolvedValue({ count: 0 });
    const r = await cancelBookingFromChat(prisma, input);
    expect(r).toMatchObject({ ok: false, reason: 'gone' });
    expect(db.auditCreate).not.toHaveBeenCalled();
    expect(m.syncDecisionToCalendar).not.toHaveBeenCalled();
    expect(m.sendBookingRequestEmail).not.toHaveBeenCalled();
  });

  it('si el calendario falla, la cita queda cancelada igual y el correo pide borrarla a mano', async () => {
    m.syncDecisionToCalendar.mockResolvedValue(false);
    const r = await cancelBookingFromChat(prisma, input);
    expect(r).toMatchObject({ ok: true, calendarSynced: false });
    expect(m.sendBookingRequestEmail).toHaveBeenCalledWith(expect.objectContaining({ calendarEventDeleted: false }));
  });

  it('sin saber quién es, no cancela', async () => {
    const r = await cancelBookingFromChat(prisma, { ...input, scope: null });
    expect(r).toMatchObject({ ok: false, reason: 'gone' });
    expect(db.findMany).not.toHaveBeenCalled();
  });
});

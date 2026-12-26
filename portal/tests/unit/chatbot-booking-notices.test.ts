// =============================================================================
// Citas, fase C — lib/chatbot-booking-notices.ts.
//
// Lo que importa:
//   - la ventana de 24 h decide si sale texto libre, plantilla o nada, y un
//     canal donde no se puede escribir se dice («avísale tú»), no se finge;
//   - lo que se envía queda en la conversación, y lo que no sale, no;
//   - cada recordatorio se reclama UNA vez antes de enviarse, y solo cuando
//     toca;
//   - las plantillas se someten solo donde la agenda está encendida.
//
// Atlantic/Canary va a UTC+0 en invierno: las horas locales y las Z coinciden.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const m = vi.hoisted(() => ({
  deliverOnChannel: vi.fn(),
  sendTemplate: vi.fn(),
  createMessageTemplate: vi.fn(),
  metaSenderFor: vi.fn(),
  markConnectionNeedsReconnect: vi.fn(),
  recordSend: vi.fn(),
}));

vi.mock('@/lib/chatbot-handoff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-handoff')>()),
  deliverOnChannel: (...a: unknown[]) => m.deliverOnChannel(...a),
}));
vi.mock('@/lib/whatsapp-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp-api')>()),
  sendTemplate: (...a: unknown[]) => m.sendTemplate(...a),
  createMessageTemplate: (...a: unknown[]) => m.createMessageTemplate(...a),
}));
vi.mock('@/lib/recall-messaging', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/recall-messaging')>()),
  metaSenderFor: (...a: unknown[]) => m.metaSenderFor(...a),
}));
vi.mock('@/lib/whatsapp-health', () => ({
  markConnectionNeedsReconnect: (...a: unknown[]) => m.markConnectionNeedsReconnect(...a),
}));
vi.mock('@/lib/message-ledger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/message-ledger')>()),
  recordSend: (...a: unknown[]) => m.recordSend(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  BOOKING_NOTICE_TEMPLATES,
  FREEFORM_WINDOW_MS,
  bookingNoticeText,
  ensureBookingTemplatesSubmitted,
  freeformAllowed,
  lastCustomerMessageAt,
  missingBookingNoticeTemplates,
  notifyBookingCustomer,
  reminderDecision,
  sendDueBookingReminders,
} from '@/lib/chatbot-booking-notices';
import { sealJson, isSealed, openJson } from '@/lib/personal-text-crypto';

const TZ = 'Atlantic/Canary';
const NOW = new Date('2026-12-07T08:00:00Z'); // lunes, 08:00
const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const db = {
  bookingFindUnique: vi.fn(),
  bookingFindMany: vi.fn(),
  bookingUpdateMany: vi.fn(),
  bookingUpdate: vi.fn(),
  conversationUpdate: vi.fn(),
  metaFindFirst: vi.fn(),
  metaFindMany: vi.fn(),
  templateFindFirst: vi.fn(),
  templateFindMany: vi.fn(),
  templateUpsert: vi.fn(),
  agendaFindMany: vi.fn(),
};

const prisma = {
  chatbotBooking: {
    findUnique: (...a: unknown[]) => db.bookingFindUnique(...a),
    findMany: (...a: unknown[]) => db.bookingFindMany(...a),
    updateMany: (...a: unknown[]) => db.bookingUpdateMany(...a),
    update: (...a: unknown[]) => db.bookingUpdate(...a),
  },
  chatbotConversation: { update: (...a: unknown[]) => db.conversationUpdate(...a) },
  metaChannelConnection: {
    findFirst: (...a: unknown[]) => db.metaFindFirst(...a),
    findMany: (...a: unknown[]) => db.metaFindMany(...a),
  },
  whatsappTemplate: {
    findFirst: (...a: unknown[]) => db.templateFindFirst(...a),
    findMany: (...a: unknown[]) => db.templateFindMany(...a),
    upsert: (...a: unknown[]) => db.templateUpsert(...a),
  },
  chatbotCalendarConnection: { findMany: (...a: unknown[]) => db.agendaFindMany(...a) },
} as unknown as Parameters<typeof notifyBookingCustomer>[0];

function bookingWith(conversation: Record<string, unknown> | null, startsAt = new Date('2026-12-08T10:00:00Z')) {
  return {
    startsAt,
    timezone: TZ,
    conversation: conversation && {
      id: 'conv_1',
      clientId: 'c1',
      clientProductId: 'cp_1',
      startedAt: new Date(NOW.getTime() - 2 * HOUR),
      transcript: [{ role: 'user', content: 'Quiero cita', at: ago(2 * HOUR) }],
      ...conversation,
    },
  };
}

const waConnection = { id: 'wa_1', externalId: 'pn_1', status: 'active' };

beforeEach(() => {
  for (const fn of [...Object.values(m), ...Object.values(db)]) fn.mockReset();
  m.deliverOnChannel.mockResolvedValue({ ok: true });
  m.sendTemplate.mockResolvedValue({ ok: true, data: { messages: [{ id: 'wamid' }] } });
  m.metaSenderFor.mockImplementation((c: unknown) => (c ? { token: 'meta_tok', phoneNumberId: 'pn_1' } : null));
  db.conversationUpdate.mockResolvedValue({});
  db.bookingUpdate.mockResolvedValue({});
  db.bookingUpdateMany.mockResolvedValue({ count: 1 });
  db.metaFindFirst.mockResolvedValue(waConnection);
  db.templateFindFirst.mockResolvedValue({ id: 'tpl_1' });
  db.templateFindMany.mockResolvedValue([]);
  db.templateUpsert.mockResolvedValue({});
});

// ---------------------------------------------------------------------------
// Puras
// ---------------------------------------------------------------------------

describe('textos y plantillas', () => {
  it('el texto lleva la fecha tal cual', () => {
    expect(bookingNoticeText('confirmed', 'mañana (martes 8) a las 10:00')).toBe(
      'Tu cita queda confirmada: mañana (martes 8) a las 10:00. Si necesitas cambiarla, responde a este mensaje.',
    );
    expect(bookingNoticeText('reminder', 'hoy a las 17:30')).toContain('Te recordamos tu cita: hoy a las 17:30.');
    expect(bookingNoticeText('unavailable', 'hoy a las 17:30')).toContain('no va a poder ser: hoy a las 17:30.');
  });

  it('las plantillas cumplen lo que Meta ya rechazó otras veces', () => {
    for (const def of Object.values(BOOKING_NOTICE_TEMPLATES)) {
      expect(def.category).toBe('UTILITY');
      expect(def.bodyText.match(/\{\{\d+\}\}/g)).toEqual(['{{1}}']);
      expect(def.bodyExamples).toHaveLength(1);
      // Que no termine en variable.
      expect(def.bodyText.trim().endsWith('}}')).toBe(false);
      expect(def.name).toMatch(/^[a-z0-9_]+$/);
    }
  });

  it('missingBookingNoticeTemplates: solo las que no están en el espejo', () => {
    expect(missingBookingNoticeTemplates(new Set(['cita_confirmada_v1'])).map((d) => d.name)).toEqual([
      'cita_no_disponible_v1',
      'cita_recordatorio_v1',
    ]);
  });
});

describe('la ventana de 24 horas', () => {
  it('lastCustomerMessageAt: el último turno de la persona, no del bot', () => {
    const at = lastCustomerMessageAt([
      { role: 'user', at: ago(5 * HOUR) },
      { role: 'user', at: ago(3 * HOUR) },
      { role: 'assistant', at: ago(1 * HOUR) },
      { role: 'user', at: 'no es una fecha' },
      null,
    ]);
    expect(at?.toISOString()).toBe(ago(3 * HOUR));
    expect(lastCustomerMessageAt(null)).toBeNull();
    expect(lastCustomerMessageAt([{ role: 'assistant', at: ago(HOUR) }])).toBeNull();
  });

  it('Telegram siempre; los de Meta solo dentro de la ventana, con margen', () => {
    expect(freeformAllowed('telegram', null, NOW)).toBe(true);
    expect(freeformAllowed('whatsapp', new Date(NOW.getTime() - 23 * HOUR), NOW)).toBe(true);
    expect(freeformAllowed('whatsapp', new Date(NOW.getTime() - FREEFORM_WINDOW_MS + 10 * 60_000), NOW)).toBe(false);
    expect(freeformAllowed('messenger', new Date(NOW.getTime() - 25 * HOUR), NOW)).toBe(false);
    expect(freeformAllowed('instagram', null, NOW)).toBe(false);
  });
});

describe('reminderDecision', () => {
  const startsAt = new Date('2026-12-08T10:00:00Z');
  const createdAt = new Date('2026-12-01T10:00:00Z');

  it('antes de su hora, no; en su hora, sí', () => {
    const b = { startsAt, decidedAt: createdAt, createdAt };
    expect(reminderDecision(b, 24, new Date('2026-12-07T09:59:00Z'))).toBe('not_yet');
    expect(reminderDecision(b, 24, new Date('2026-12-07T10:00:00Z'))).toBe('due');
    expect(reminderDecision(b, 2, new Date('2026-12-08T08:30:00Z'))).toBe('due');
  });

  it('a menos de media hora de la cita ya no se manda', () => {
    expect(reminderDecision({ startsAt, decidedAt: createdAt, createdAt }, 24, new Date('2026-12-08T09:40:00Z'))).toBe(
      'skip_too_late',
    );
  });

  it('si se confirmó cuando ya tocaba recordar, la confirmación hace de recordatorio', () => {
    const decidedAt = new Date('2026-12-07T20:00:00Z'); // 14 h antes
    expect(reminderDecision({ startsAt, decidedAt, createdAt }, 24, new Date('2026-12-07T20:05:00Z'))).toBe(
      'skip_confirmed_late',
    );
    // Sin decidedAt (fila antigua) cuenta cuándo se creó.
    expect(reminderDecision({ startsAt, decidedAt: null, createdAt: decidedAt }, 24, decidedAt)).toBe('skip_confirmed_late');
  });
});

// ---------------------------------------------------------------------------
// notifyBookingCustomer
// ---------------------------------------------------------------------------

describe('notifyBookingCustomer', () => {
  it('Telegram: texto libre por la conexión del chatbot, y queda en la conversación', async () => {
    db.bookingFindUnique.mockResolvedValue(
      bookingWith({ channel: 'telegram', externalSessionId: 'telegram-12345-1733000000000', transcript: [] }),
    );
    const r = await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW });
    expect(r).toEqual({ outcome: 'sent_text' });
    const text = 'Tu cita queda confirmada: mañana (martes 8) a las 10:00. Si necesitas cambiarla, responde a este mensaje.';
    expect(m.deliverOnChannel).toHaveBeenCalledWith(prisma, 'c1', 'telegram', '12345', text, 'cp_1');
    const turn = db.conversationUpdate.mock.calls[0][0].data.transcript.at(-1);
    expect(turn).toMatchObject({ role: 'assistant', content: text, by: 'booking', notice: 'confirmed', via: 'text' });
  });

  it('WhatsApp dentro de la ventana: texto libre, sin plantilla', async () => {
    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'whatsapp', externalSessionId: 'whatsapp-34600111222-1' }));
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'reminder', now: NOW })).toEqual({
      outcome: 'sent_text',
    });
    expect(m.sendTemplate).not.toHaveBeenCalled();
  });

  it('WhatsApp fuera de la ventana: la plantilla aprobada, con la fecha como parámetro', async () => {
    db.bookingFindUnique.mockResolvedValue(
      bookingWith({
        channel: 'whatsapp',
        externalSessionId: 'whatsapp-34600111222-1',
        transcript: [{ role: 'user', at: ago(30 * HOUR) }],
      }),
    );
    const r = await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'reminder', now: NOW });
    expect(r).toEqual({ outcome: 'sent_template' });
    expect(m.deliverOnChannel).not.toHaveBeenCalled();
    expect(db.metaFindFirst.mock.calls[0][0].where).toMatchObject({ clientId: 'c1', channel: 'whatsapp', clientProductId: 'cp_1' });
    expect(db.templateFindFirst.mock.calls[0][0].where).toMatchObject({
      connectionId: 'wa_1',
      name: 'cita_recordatorio_v1',
      status: 'APPROVED',
    });
    expect(m.sendTemplate).toHaveBeenCalledWith('meta_tok', 'pn_1', '34600111222', {
      name: 'cita_recordatorio_v1',
      languageCode: 'es',
      bodyParams: ['mañana (martes 8) a las 10:00'],
    });
    expect(db.conversationUpdate.mock.calls[0][0].data.transcript.at(-1)).toMatchObject({ via: 'template' });
    // Se cobra: al libro mayor.
    expect(m.recordSend).toHaveBeenCalledWith(prisma, expect.objectContaining({
      clientId: 'c1',
      productCode: 'chatbot',
      kind: 'template',
      category: 'UTILITY',
      templateName: 'cita_recordatorio_v1',
      toE164: '+34600111222',
      providerMessageId: 'wamid',
      ok: true,
    }));
  });

  it('WhatsApp fuera de la ventana sin plantilla aprobada: no sale, y se dice', async () => {
    db.bookingFindUnique.mockResolvedValue(
      bookingWith({ channel: 'whatsapp', externalSessionId: 'whatsapp-34600111222-1', transcript: [] }),
    );
    db.templateFindFirst.mockResolvedValue(null);
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW })).toEqual({
      outcome: 'skipped_template_not_approved',
    });
    expect(m.sendTemplate).not.toHaveBeenCalled();
    expect(db.conversationUpdate).not.toHaveBeenCalled();
  });

  it('Messenger e Instagram fuera de la ventana: no se envía nada', async () => {
    db.bookingFindUnique.mockResolvedValue(
      bookingWith({ channel: 'messenger', externalSessionId: 'messenger-psid99-1', transcript: [{ role: 'user', at: ago(48 * HOUR) }] }),
    );
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'unavailable', now: NOW })).toEqual({
      outcome: 'skipped_outside_window',
    });
    expect(m.deliverOnChannel).not.toHaveBeenCalled();
    expect(m.sendTemplate).not.toHaveBeenCalled();
  });

  it('chat de la web, o sin conversación: no hay a dónde escribir', async () => {
    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'web', externalSessionId: 'abc' }));
    expect((await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW })).outcome).toBe(
      'skipped_no_channel',
    );
    db.bookingFindUnique.mockResolvedValue(bookingWith(null));
    expect((await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW })).outcome).toBe(
      'skipped_no_channel',
    );
    expect(m.deliverOnChannel).not.toHaveBeenCalled();
  });

  it('un id de sesión que no generamos nosotros no se adivina', async () => {
    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'telegram', externalSessionId: 'telegram-12345-abc' }));
    expect((await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW })).outcome).toBe(
      'skipped_no_recipient',
    );
  });

  it('si el envío falla, no queda en la conversación', async () => {
    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'telegram', externalSessionId: 'telegram-12345-1' }));
    m.deliverOnChannel.mockResolvedValue({ ok: false, error: 'send_failed' });
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW })).toEqual({
      outcome: 'failed',
      detail: 'send_failed',
    });
    expect(db.conversationUpdate).not.toHaveBeenCalled();
  });

  it('nunca lanza', async () => {
    db.bookingFindUnique.mockRejectedValue(new Error('db caída'));
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'confirmed', now: NOW })).toEqual({
      outcome: 'failed',
      detail: 'db caída',
    });
  });
});

// ---------------------------------------------------------------------------
// El barrido de recordatorios
// ---------------------------------------------------------------------------

describe('sendDueBookingReminders', () => {
  const PREMIUM = { features: { calendarBooking: true } };
  function row(overrides: Record<string, unknown> = {}, reminderHours: number | null = 24) {
    return {
      id: 'bk_1',
      startsAt: new Date('2026-12-08T07:30:00Z'), // dentro de 23,5 h
      decidedAt: new Date('2026-12-01T10:00:00Z'),
      createdAt: new Date('2026-12-01T10:00:00Z'),
      clientProduct: { status: 'active', product: PREMIUM, chatbotCalendarConnection: { reminderHours } },
      ...overrides,
    };
  }

  beforeEach(() => {
    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'telegram', externalSessionId: 'telegram-12345-1' }));
  });

  it('busca confirmadas sin recordatorio en el horizonte, reclama y envía', async () => {
    db.bookingFindMany.mockResolvedValue([row()]);
    const r = await sendDueBookingReminders(prisma, { now: NOW });
    expect(r).toEqual({ considered: 1, sent: 1, skipped: 0, failed: 0 });
    expect(db.bookingFindMany.mock.calls[0][0].where).toMatchObject({ status: 'confirmada', reminderAt: null });
    expect(db.bookingUpdateMany).toHaveBeenCalledWith({
      where: { id: 'bk_1', reminderAt: null, status: 'confirmada' },
      data: { reminderAt: NOW },
    });
    expect(m.deliverOnChannel).toHaveBeenCalledTimes(1);
    expect(db.bookingUpdate).toHaveBeenCalledWith({ where: { id: 'bk_1' }, data: { reminderOutcome: 'sent_text' } });
  });

  it('si otro barrido la reclamó antes, no la envía otra vez', async () => {
    db.bookingFindMany.mockResolvedValue([row()]);
    db.bookingUpdateMany.mockResolvedValue({ count: 0 });
    const r = await sendDueBookingReminders(prisma, { now: NOW });
    expect(r.sent).toBe(0);
    expect(m.deliverOnChannel).not.toHaveBeenCalled();
  });

  it('aún no toca: ni se reclama', async () => {
    db.bookingFindMany.mockResolvedValue([row({}, 2)]);
    expect(await sendDueBookingReminders(prisma, { now: NOW })).toEqual({ considered: 0, sent: 0, skipped: 0, failed: 0 });
    expect(db.bookingUpdateMany).not.toHaveBeenCalled();
  });

  it('sin recordatorios elegidos, sin el plan o con el chatbot dado de baja: nada, y sin marcar', async () => {
    db.bookingFindMany.mockResolvedValue([
      row({}, null),
      row({ clientProduct: { status: 'active', product: { features: {} }, chatbotCalendarConnection: { reminderHours: 24 } } }),
      row({ clientProduct: { status: 'cancelled', product: PREMIUM, chatbotCalendarConnection: { reminderHours: 24 } } }),
      row({ clientProduct: { status: 'active', product: PREMIUM, chatbotCalendarConnection: null } }),
    ]);
    expect(await sendDueBookingReminders(prisma, { now: NOW })).toEqual({ considered: 0, sent: 0, skipped: 0, failed: 0 });
    expect(db.bookingUpdateMany).not.toHaveBeenCalled();
  });

  it('las que ya no tocan se marcan para no mirarlas más, sin enviar', async () => {
    db.bookingFindMany.mockResolvedValue([row({ startsAt: new Date('2026-12-07T08:20:00Z') })]);
    expect(await sendDueBookingReminders(prisma, { now: NOW })).toEqual({ considered: 1, sent: 0, skipped: 1, failed: 0 });
    expect(db.bookingUpdateMany.mock.calls[0][0].data).toEqual({ reminderAt: NOW, reminderOutcome: 'skipped_too_late' });
    expect(m.deliverOnChannel).not.toHaveBeenCalled();
  });

  it('un canal que no deja escribir cuenta como omitido; un envío roto, como fallido', async () => {
    db.bookingFindMany.mockResolvedValue([row()]);
    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'web', externalSessionId: 'x' }));
    expect((await sendDueBookingReminders(prisma, { now: NOW })).skipped).toBe(1);
    expect(db.bookingUpdate).toHaveBeenLastCalledWith({ where: { id: 'bk_1' }, data: { reminderOutcome: 'skipped_no_channel' } });

    db.bookingFindUnique.mockResolvedValue(bookingWith({ channel: 'telegram', externalSessionId: 'telegram-12345-1' }));
    m.deliverOnChannel.mockResolvedValue({ ok: false, error: 'send_failed' });
    expect((await sendDueBookingReminders(prisma, { now: NOW })).failed).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Someter las plantillas
// ---------------------------------------------------------------------------

describe('ensureBookingTemplatesSubmitted', () => {
  const agenda = { clientProductId: 'cp_1', clientProduct: { product: { features: { calendarBooking: true } } } };
  const connection = { ...waConnection, clientId: 'c1', wabaId: 'waba_1' };

  it('sin agendas encendidas no toca ninguna cuenta de WhatsApp', async () => {
    db.agendaFindMany.mockResolvedValue([]);
    expect(await ensureBookingTemplatesSubmitted(prisma, { now: NOW })).toEqual({ connections: 0, submitted: 0, failed: 0 });
    expect(db.agendaFindMany.mock.calls[0][0].where).toMatchObject({ enabled: true });
    expect(db.metaFindMany).not.toHaveBeenCalled();
  });

  it('una agenda de un plan sin citas tampoco', async () => {
    db.agendaFindMany.mockResolvedValue([{ ...agenda, clientProduct: { product: { features: {} } } }]);
    await ensureBookingTemplatesSubmitted(prisma, { now: NOW });
    expect(db.metaFindMany).not.toHaveBeenCalled();
  });

  it('somete las que faltan en el WhatsApp de ESE chatbot y las apunta en el espejo', async () => {
    db.agendaFindMany.mockResolvedValue([agenda]);
    db.metaFindMany.mockResolvedValue([connection]);
    db.templateFindMany.mockResolvedValue([{ name: 'cita_confirmada_v1', status: 'APPROVED', lastCheckedAt: NOW }]);
    m.createMessageTemplate.mockResolvedValue({ ok: true, data: { id: 'meta_tpl', status: 'PENDING' } });

    const r = await ensureBookingTemplatesSubmitted(prisma, { now: NOW });
    expect(r).toEqual({ connections: 1, submitted: 2, failed: 0 });
    expect(db.metaFindMany.mock.calls[0][0].where).toMatchObject({ channel: 'whatsapp', clientProductId: { in: ['cp_1'] } });
    expect(m.createMessageTemplate.mock.calls.map((c) => c[2].name)).toEqual(['cita_no_disponible_v1', 'cita_recordatorio_v1']);
    expect(m.createMessageTemplate.mock.calls[0][1]).toBe('waba_1');
    expect(db.templateUpsert.mock.calls[0][0].create).toMatchObject({ name: 'cita_no_disponible_v1', status: 'PENDING', category: 'UTILITY' });
  });

  it('un token caducado marca la conexión y no deja filas', async () => {
    db.agendaFindMany.mockResolvedValue([agenda]);
    db.metaFindMany.mockResolvedValue([connection]);
    m.createMessageTemplate.mockResolvedValue({ ok: false, error: 'Session has expired', code: 190 });
    const r = await ensureBookingTemplatesSubmitted(prisma, { now: NOW });
    expect(r.failed).toBe(1);
    expect(m.markConnectionNeedsReconnect).toHaveBeenCalledWith(prisma, 'wa_1', 'Session has expired', NOW);
    expect(db.templateUpsert).not.toHaveBeenCalled();
  });
});

describe('notifyBookingCustomer — conversación cifrada', () => {
  const TURNS = [{ role: 'user', content: 'Quiero cita', at: ago(2 * HOUR) }];
  beforeEach(() => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32)); vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on');
    db.bookingFindUnique.mockResolvedValue(
      bookingWith({ channel: 'whatsapp', externalSessionId: 'whatsapp-34600111222-1', transcript: sealJson(TURNS) }),
    );
  });
  afterEach(() => vi.unstubAllEnvs());

  it('ve la ventana de 24 horas y conserva el historial', async () => {
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'reminder', now: NOW })).toEqual({ outcome: 'sent_text' });
    const raw = db.conversationUpdate.mock.calls[0][0].data.transcript;
    expect(isSealed(raw)).toBe(true);
    const entries = openJson(raw) as unknown[];
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(TURNS[0]);
  });

  it('si no se puede leer, ni avisa ni guarda', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    expect(await notifyBookingCustomer(prisma, { bookingId: 'bk_1', kind: 'reminder', now: NOW })).toMatchObject({ outcome: 'failed' });
    expect(m.deliverOnChannel).not.toHaveBeenCalled();
    expect(m.sendTemplate).not.toHaveBeenCalled();
    expect(db.conversationUpdate).not.toHaveBeenCalled();
  });
});

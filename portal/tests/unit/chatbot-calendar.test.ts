// =============================================================================
// Citas, fase A — lib/chatbot-calendar.ts: las tres puertas (tarifa, conexión
// sana, interruptor del negocio) y lo que se audita al conectar, ajustar y
// desconectar. Lo esencial: sin las tres abiertas, el bot no ve la agenda; y
// el refresh token nunca entra en la auditoría.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const g = vi.hoisted(() => ({ revokeCalendarToken: vi.fn() }));
vi.mock('@/lib/google-calendar', () => ({
  CALENDAR_SCOPES: [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.freebusy',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  ],
  encryptCalendarRefreshToken: () => ({ ciphertext: Buffer.from('CT'), iv: Buffer.from('IV'), tag: Buffer.from('TAG') }),
  revokeCalendarToken: (...a: unknown[]) => g.revokeCalendarToken(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  disconnectCalendar,
  getCalendarPanelState,
  isCalendarBookingInPlan,
  loadCalendarForBot,
  markCalendarTokenRejected,
  saveCalendarConnection,
  saveCalendarSettings,
  validCalendarSettings,
} from '@/lib/chatbot-calendar';

const db = {
  connFindUnique: vi.fn(),
  connUpsert: vi.fn(),
  connUpdate: vi.fn(),
  connDelete: vi.fn(),
  auditCreate: vi.fn(),
  cpFindUnique: vi.fn(),
};

const prisma = {
  chatbotCalendarConnection: {
    findUnique: (...a: unknown[]) => db.connFindUnique(...a),
    upsert: (...a: unknown[]) => db.connUpsert(...a),
    update: (...a: unknown[]) => db.connUpdate(...a),
    delete: (...a: unknown[]) => db.connDelete(...a),
  },
  chatbotCalendarAudit: { create: (...a: unknown[]) => db.auditCreate(...a) },
  clientProduct: { findUnique: (...a: unknown[]) => db.cpFindUnique(...a) },
  $transaction: async (arg: unknown) => (typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[])),
} as unknown as Parameters<typeof loadCalendarForBot>[0];

const ROW = {
  id: 'conn_1',
  clientProductId: 'cp_1',
  clientId: 'c1',
  enabled: true,
  status: 'active',
  calendarId: 'primary',
  calendarName: 'Mi agenda',
  googleAccountEmail: 'yo@clinica.example',
  defaultDurationMinutes: 30,
  leadMinutes: 120,
  bufferMinutes: 0,
  horizonDays: 14,
  refreshTokenCiphertext: Buffer.from('CT'),
  refreshTokenIv: Buffer.from('IV'),
  refreshTokenTag: Buffer.from('TAG'),
  connectedAt: new Date('2026-12-04T10:00:00Z'),
};

const PREMIUM_CP = { status: 'active', product: { code: 'chatbot', features: { calendarBooking: true } } };

beforeEach(() => {
  for (const fn of Object.values(db)) fn.mockReset().mockResolvedValue({});
  g.revokeCalendarToken.mockReset().mockResolvedValue(true);
});

describe('isCalendarBookingInPlan', () => {
  it('solo un true literal', () => {
    expect(isCalendarBookingInPlan({ calendarBooking: true })).toBe(true);
    expect(isCalendarBookingInPlan({ calendarBooking: 'true' })).toBe(false);
    expect(isCalendarBookingInPlan({ calendarBooking: 1 })).toBe(false);
    expect(isCalendarBookingInPlan({ bookingLink: true })).toBe(false);
    expect(isCalendarBookingInPlan(null)).toBe(false);
    expect(isCalendarBookingInPlan([true])).toBe(false);
  });
});

describe('loadCalendarForBot', () => {
  it('con las tres puertas abiertas devuelve la agenda', async () => {
    db.connFindUnique.mockResolvedValue({ ...ROW, clientProduct: PREMIUM_CP });
    expect(await loadCalendarForBot(prisma, 'cp_1')).toMatchObject({
      connectionId: 'conn_1',
      clientProductId: 'cp_1',
      clientId: 'c1',
      calendarId: 'primary',
      defaultDurationMinutes: 30,
    });
  });

  it.each([
    ['sin conexión', null],
    ['interruptor apagado', { ...ROW, enabled: false, clientProduct: PREMIUM_CP }],
    ['token rechazado', { ...ROW, status: 'error', clientProduct: PREMIUM_CP }],
    ['contratación cancelada', { ...ROW, clientProduct: { ...PREMIUM_CP, status: 'cancelled' } }],
    ['tarifa sin agenda (Pro)', { ...ROW, clientProduct: { ...PREMIUM_CP, product: { code: 'chatbot', features: { bookingLink: true } } } }],
    ['otro producto', { ...ROW, clientProduct: { ...PREMIUM_CP, product: { code: 'seo', features: { calendarBooking: true } } } }],
  ])('%s → null', async (_name, row) => {
    db.connFindUnique.mockResolvedValue(row);
    expect(await loadCalendarForBot(prisma, 'cp_1')).toBeNull();
  });

  it('un fallo de la base de datos no rompe el turno', async () => {
    db.connFindUnique.mockRejectedValue(new Error('db down'));
    expect(await loadCalendarForBot(prisma, 'cp_1')).toBeNull();
  });
});

describe('markCalendarTokenRejected', () => {
  it('apaga el uso de la agenda y lo audita, sin lanzar', async () => {
    await markCalendarTokenRejected(prisma, { connectionId: 'conn_1', clientProductId: 'cp_1', clientId: 'c1' });
    expect(db.connUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { status: 'error', lastError: 'invalid_grant' } });
    expect(db.auditCreate.mock.calls[0][0].data).toMatchObject({ action: 'token_rejected', actorId: 'system' });

    db.connUpdate.mockRejectedValue(new Error('db down'));
    await expect(markCalendarTokenRejected(prisma, { connectionId: 'conn_1', clientProductId: 'cp_1', clientId: 'c1' })).resolves.toBeUndefined();
  });
});

describe('getCalendarPanelState', () => {
  it('en Premium enseña la conexión sin el token', async () => {
    db.cpFindUnique.mockResolvedValue({ ...PREMIUM_CP, chatbotCalendarConnection: ROW });
    const state = await getCalendarPanelState(prisma, 'cp_1');
    expect(state.allowed).toBe(true);
    expect(state.connection).toMatchObject({ enabled: true, calendarId: 'primary', status: 'active', connectedAt: '2026-12-04T10:00:00.000Z' });
    expect(JSON.stringify(state)).not.toContain('refreshToken');
  });

  it('fuera de Premium no se enseña la agenda', async () => {
    db.cpFindUnique.mockResolvedValue({ ...PREMIUM_CP, product: { code: 'chatbot', features: {} }, chatbotCalendarConnection: ROW });
    expect(await getCalendarPanelState(prisma, 'cp_1')).toEqual({ allowed: false, connection: null });
  });
});

describe('saveCalendarConnection', () => {
  const input = {
    clientId: 'c1',
    clientProductId: 'cp_1',
    refreshToken: '1//secreto',
    scopes: ['https://www.googleapis.com/auth/calendar.events', 'openid'],
    calendarId: 'primary',
    calendarName: 'Mi agenda',
    googleAccountEmail: 'yo@clinica.example',
  };

  it('nace apagada, cifrada, y la auditoría no lleva el token', async () => {
    db.connFindUnique.mockResolvedValue(null);
    await saveCalendarConnection(prisma, input);
    const upsert = db.connUpsert.mock.calls[0][0];
    expect(upsert.create).not.toHaveProperty('enabled');
    expect(upsert.create.refreshTokenCiphertext).toEqual(Buffer.from('CT'));
    expect(JSON.stringify(upsert)).not.toContain('1//secreto');

    const audit = db.auditCreate.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      action: 'connected',
      after: { reconnected: false, scopes: ['https://www.googleapis.com/auth/calendar.events'] },
    });
    expect(JSON.stringify(audit)).not.toContain('1//secreto');
    expect(JSON.stringify(audit)).not.toContain('CT');
  });

  it('reconectar cambia el token y conserva los ajustes del negocio', async () => {
    db.connFindUnique.mockResolvedValue({ id: 'conn_1', calendarId: 'equipo' });
    await saveCalendarConnection(prisma, input);
    const upsert = db.connUpsert.mock.calls[0][0];
    expect(upsert.update).toMatchObject({ status: 'active', lastError: null });
    expect(upsert.update).not.toHaveProperty('calendarId');
    expect(upsert.update).not.toHaveProperty('enabled');
    expect(db.auditCreate.mock.calls[0][0].data.after).toMatchObject({ reconnected: true, calendarId: 'equipo' });
  });
});

describe('ajustes', () => {
  it('validCalendarSettings pone techo y suelo', () => {
    expect(validCalendarSettings({ defaultDurationMinutes: 45, horizonDays: 30 })).toBe(true);
    expect(validCalendarSettings({ defaultDurationMinutes: 0 })).toBe(false);
    expect(validCalendarSettings({ horizonDays: 365 })).toBe(false);
    expect(validCalendarSettings({ leadMinutes: 1.5 })).toBe(false);
    expect(validCalendarSettings({ calendarId: '' })).toBe(false);
  });

  it('guarda solo lo que cambia y lo audita con antes y después', async () => {
    db.connFindUnique.mockResolvedValue(ROW);
    const r = await saveCalendarSettings(prisma, {
      clientId: 'c1',
      clientProductId: 'cp_1',
      settings: { enabled: false, defaultDurationMinutes: 30, leadMinutes: 60 },
    });
    expect(r).toEqual({ ok: true, changed: true });
    expect(db.connUpdate).toHaveBeenCalledWith({ where: { id: 'conn_1' }, data: { enabled: false, leadMinutes: 60 } });
    expect(db.auditCreate.mock.calls[0][0].data).toMatchObject({
      action: 'settings_changed',
      before: { enabled: true, leadMinutes: 120 },
      after: { enabled: false, leadMinutes: 60 },
    });
  });

  it('sin cambios no escribe nada', async () => {
    db.connFindUnique.mockResolvedValue(ROW);
    expect(await saveCalendarSettings(prisma, { clientId: 'c1', clientProductId: 'cp_1', settings: { enabled: true } })).toEqual({
      ok: true,
      changed: false,
    });
    expect(db.connUpdate).not.toHaveBeenCalled();
    expect(db.auditCreate).not.toHaveBeenCalled();
  });

  it('la conexión de otro cliente no se toca', async () => {
    db.connFindUnique.mockResolvedValue({ ...ROW, clientId: 'otro' });
    expect(await saveCalendarSettings(prisma, { clientId: 'c1', clientProductId: 'cp_1', settings: { enabled: false } })).toEqual({
      ok: false,
      error: 'not_connected',
    });
  });

  it('valores fuera de rango ni siquiera consultan la base', async () => {
    expect(await saveCalendarSettings(prisma, { clientId: 'c1', clientProductId: 'cp_1', settings: { horizonDays: 0 } })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(db.connFindUnique).not.toHaveBeenCalled();
  });
});

describe('disconnectCalendar', () => {
  it('revoca, borra la fila y audita sin el token', async () => {
    db.connFindUnique.mockResolvedValue(ROW);
    expect(await disconnectCalendar(prisma, { clientId: 'c1', clientProductId: 'cp_1' })).toEqual({ ok: true });
    expect(g.revokeCalendarToken).toHaveBeenCalledTimes(1);
    expect(db.connDelete).toHaveBeenCalledWith({ where: { id: 'conn_1' } });
    const audit = db.auditCreate.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: 'disconnected', after: { revokedAtGoogle: true } });
    expect(JSON.stringify(audit)).not.toContain('CT');
  });

  it('si Google no revoca, se desconecta igual', async () => {
    db.connFindUnique.mockResolvedValue(ROW);
    g.revokeCalendarToken.mockResolvedValue(false);
    expect(await disconnectCalendar(prisma, { clientId: 'c1', clientProductId: 'cp_1' })).toEqual({ ok: true });
    expect(db.connDelete).toHaveBeenCalled();
  });

  it('la de otro cliente no', async () => {
    db.connFindUnique.mockResolvedValue({ ...ROW, clientId: 'otro' });
    expect(await disconnectCalendar(prisma, { clientId: 'c1', clientProductId: 'cp_1' })).toEqual({ ok: false });
    expect(db.connDelete).not.toHaveBeenCalled();
  });
});

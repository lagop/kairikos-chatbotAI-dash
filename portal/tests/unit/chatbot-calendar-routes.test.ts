// =============================================================================
// Citas, fase A — las rutas finas del paso 12 y de la pantalla de citas:
//   /api/portal/chatbot/calendar            (GET/PATCH/DELETE)
//   /api/portal/chatbot/calendar/oauth/*    (start/callback)
//   /api/portal/chatbot/bookings/:id        (POST decisión)
//
// Lo que se prueba es que cada puerta está donde debe: sesión, tarifa,
// conexión sana para encender, CSRF del OAuth y que el cliente sale de la
// sesión, nunca de la petición.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  requireInstance: vi.fn(),
  requireClient: vi.fn(),
  getCalendarPanelState: vi.fn(),
  saveCalendarSettings: vi.fn(),
  disconnectCalendar: vi.fn(),
  saveCalendarConnection: vi.fn(),
  calendarOAuthAvailability: vi.fn(),
  calendarProvider: vi.fn(),
  isConfigured: vi.fn(),
  buildAuthorizationUrl: vi.fn(),
  exchangeCode: vi.fn(),
  missingScopes: vi.fn(),
  accountEmail: vi.fn(),
  listWritableCalendars: vi.fn(),
  getCalendarAccess: vi.fn(),
  decideBooking: vi.fn(),
  connFindUnique: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: { chatbotCalendarConnection: { findUnique: (...a: unknown[]) => m.connFindUnique(...a) } },
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
vi.mock('@/lib/portal-chatbot-instance', () => ({
  requirePortalChatbotInstance: (...a: unknown[]) => m.requireInstance(...a),
  requirePortalChatbotClient: (...a: unknown[]) => m.requireClient(...a),
}));
vi.mock('@/lib/chatbot-calendar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-calendar')>()),
  getCalendarPanelState: (...a: unknown[]) => m.getCalendarPanelState(...a),
  saveCalendarSettings: (...a: unknown[]) => m.saveCalendarSettings(...a),
  disconnectCalendar: (...a: unknown[]) => m.disconnectCalendar(...a),
  saveCalendarConnection: (...a: unknown[]) => m.saveCalendarConnection(...a),
  getCalendarAccess: (...a: unknown[]) => m.getCalendarAccess(...a),
}));
// Fase B — las rutas solo hablan con el registro de proveedores. El proveedor
// falso registra para cuál se pidió (calendarProvider) y lo que se le llamó.
vi.mock('@/lib/calendar-provider', () => ({
  calendarOAuthAvailability: (...a: unknown[]) => m.calendarOAuthAvailability(...a),
  calendarProvider: (name: string) => {
    m.calendarProvider(name);
    return {
      name,
      isConfigured: (...a: unknown[]) => m.isConfigured(...a),
      buildAuthorizationUrl: (...a: unknown[]) => m.buildAuthorizationUrl(...a),
      exchangeCode: (...a: unknown[]) => m.exchangeCode(...a),
      missingScopes: (...a: unknown[]) => m.missingScopes(...a),
      accountEmail: (...a: unknown[]) => m.accountEmail(...a),
      listWritableCalendars: (...a: unknown[]) => m.listWritableCalendars(...a),
    };
  },
}));
vi.mock('@/lib/chatbot-bookings', () => ({
  decideBooking: (...a: unknown[]) => m.decideBooking(...a),
  listBookingsForClient: vi.fn(),
}));

import * as calendarRoute from '@/app/api/portal/chatbot/calendar/route';
import * as startRoute from '@/app/api/portal/chatbot/calendar/oauth/start/route';
import * as callbackRoute from '@/app/api/portal/chatbot/calendar/oauth/callback/route';
import * as msCallbackRoute from '@/app/api/portal/chatbot/calendar/oauth/microsoft/callback/route';
import * as decideRoute from '@/app/api/portal/chatbot/bookings/[id]/route';
import { encodeOAuthState } from '@/lib/seo-oauth-state';
import { CALENDAR_OAUTH_STATE_COOKIE } from '@/lib/calendar-common';

const SCOPES = ['s1', 's2', 's3'];

const ORIGIN = 'https://portal.example';
const CONNECTION = {
  provider: 'google',
  bookingMode: 'solicitud',
  enabled: false,
  calendarId: 'primary',
  calendarName: null,
  defaultDurationMinutes: 30,
  leadMinutes: 120,
  bufferMinutes: 0,
  horizonDays: 14,
  status: 'active',
  accountEmail: 'yo@clinica.example',
  connectedAt: '2026-12-04T10:00:00.000Z',
};

function jsonReq(path: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', ORIGIN);
  for (const fn of Object.values(m)) fn.mockReset();
  m.requireInstance.mockResolvedValue({ clientId: 'c1', clientProductId: 'cp1' });
  m.requireClient.mockResolvedValue({ clientId: 'c1' });
  m.getCalendarPanelState.mockResolvedValue({ allowed: true, connection: CONNECTION });
  m.saveCalendarSettings.mockResolvedValue({ ok: true, changed: true });
  m.disconnectCalendar.mockResolvedValue({ ok: true });
  m.calendarOAuthAvailability.mockResolvedValue({ google: true, microsoft: false });
  m.isConfigured.mockResolvedValue(true);
  m.buildAuthorizationUrl.mockResolvedValue('https://accounts.google.com/o/oauth2/v2/auth?x=1');
  m.missingScopes.mockImplementation((granted: string[]) => SCOPES.filter((sc) => !granted.includes(sc)));
  m.accountEmail.mockResolvedValue('yo@clinica.example');
  m.listWritableCalendars.mockResolvedValue({
    ok: true,
    calendars: [{ id: 'yo@clinica.example', name: 'yo@clinica.example', primary: true, timeZone: null }],
  });
});

// ---------------------------------------------------------------------------

describe('/api/portal/chatbot/calendar', () => {
  it('sin sesión del cliente (o con un chatbot ajeno), 403 en los tres métodos', async () => {
    m.requireInstance.mockResolvedValue(null);
    expect((await calendarRoute.GET(jsonReq('/api/portal/chatbot/calendar?clientProductId=ajeno', 'GET'))).status).toBe(403);
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { enabled: true }))).status).toBe(403);
    expect((await calendarRoute.DELETE(jsonReq('/api/portal/chatbot/calendar', 'DELETE'))).status).toBe(403);
    expect(m.requireInstance).toHaveBeenCalledWith('ajeno');
  });

  it('GET: estado del panel y calendarios, sin token en la respuesta', async () => {
    m.connFindUnique.mockResolvedValue({ id: 'conn_1', provider: 'microsoft', refreshTokenCiphertext: Buffer.from('CT') });
    m.getCalendarAccess.mockResolvedValue({ ok: true, accessToken: 'tok' });
    const res = await calendarRoute.GET(jsonReq('/api/portal/chatbot/calendar', 'GET'));
    const body = await res.json();
    expect(body).toMatchObject({
      allowed: true,
      oauthConfigured: { google: true, microsoft: false },
      calendars: [{ id: 'yo@clinica.example', primary: true }],
    });
    // Los calendarios se piden al proveedor de la conexión, con el acceso
    // que guarda el token rotado.
    expect(m.calendarProvider).toHaveBeenCalledWith('microsoft');
    expect(m.getCalendarAccess).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ connectionId: 'conn_1' }));
    expect(JSON.stringify(body)).not.toContain('refreshToken');
    expect(JSON.stringify(body)).not.toContain('tok');
  });

  it('PATCH: guarda con el cliente de la sesión', async () => {
    const res = await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { enabled: true, leadMinutes: 60 }));
    expect(res.status).toBe(200);
    expect(m.saveCalendarSettings).toHaveBeenCalledWith(expect.anything(), {
      clientId: 'c1',
      clientProductId: 'cp1',
      settings: { enabled: true, leadMinutes: 60 },
    });
  });

  it('PATCH: el modo de reserva (fase B) solo admite solicitud o directa', async () => {
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { bookingMode: 'directa' }))).status).toBe(200);
    expect(m.saveCalendarSettings.mock.calls[0][1].settings).toEqual({ bookingMode: 'directa' });
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { bookingMode: 'auto' }))).status).toBe(400);
  });

  it('PATCH: el recordatorio (fase C) solo admite 2, 24, 48 o null', async () => {
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { reminderHours: 48 }))).status).toBe(200);
    expect(m.saveCalendarSettings.mock.calls[0][1].settings).toEqual({ reminderHours: 48 });
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { reminderHours: null }))).status).toBe(200);
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { reminderHours: 12 }))).status).toBe(400);
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { reminderHours: '24' }))).status).toBe(400);
  });

  it('PATCH: rechaza campos de más (un clientId incluido) y valores fuera de rango', async () => {
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { clientId: 'otro' }))).status).toBe(400);
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { horizonDays: 365 }))).status).toBe(400);
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { defaultDurationMinutes: 2 }))).status).toBe(400);
    expect(m.saveCalendarSettings).not.toHaveBeenCalled();
  });

  it('PATCH: encender exige tarifa y conexión sana; apagar se deja siempre', async () => {
    m.getCalendarPanelState.mockResolvedValue({ allowed: false, connection: CONNECTION });
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { enabled: true }))).status).toBe(403);
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { enabled: false }))).status).toBe(200);

    m.getCalendarPanelState.mockResolvedValue({ allowed: true, connection: { ...CONNECTION, status: 'error' } });
    const res = await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { enabled: true }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'reconnect_required' });
  });

  it('PATCH sin conexión, 409', async () => {
    m.getCalendarPanelState.mockResolvedValue({ allowed: true, connection: null });
    expect((await calendarRoute.PATCH(jsonReq('/api/portal/chatbot/calendar', 'PATCH', { leadMinutes: 60 }))).status).toBe(409);
  });

  it('DELETE desconecta ESE chatbot', async () => {
    expect((await calendarRoute.DELETE(jsonReq('/api/portal/chatbot/calendar', 'DELETE'))).status).toBe(200);
    expect(m.disconnectCalendar).toHaveBeenCalledWith(expect.anything(), { clientId: 'c1', clientProductId: 'cp1' });
  });
});

// ---------------------------------------------------------------------------

describe('OAuth: start', () => {
  const start = (provider?: string) =>
    startRoute.GET(
      new NextRequest(`${ORIGIN}/api/portal/chatbot/calendar/oauth/start?clientProductId=cp1${provider ? `&provider=${provider}` : ''}`),
    );

  it('redirige a Google con el nonce y deja el chatbot en la cookie httpOnly', async () => {
    const res = await start();
    expect(res.headers.get('location')).toBe('https://accounts.google.com/o/oauth2/v2/auth?x=1');
    // Sin ?provider, Google (como en la fase A).
    expect(m.calendarProvider).toHaveBeenCalledWith('google');
    const nonce = m.buildAuthorizationUrl.mock.calls[0][0] as string;
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    const cookie = res.cookies.get(CALENDAR_OAUTH_STATE_COOKIE);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.path).toBe('/api/portal/chatbot/calendar/oauth');
  });

  it('fuera de la tarifa o sin cliente OAuth, vuelve al paso 12 con el motivo', async () => {
    m.getCalendarPanelState.mockResolvedValue({ allowed: false, connection: null });
    expect((await start()).headers.get('location')).toBe(
      `${ORIGIN}/portal/wizard/chatbot/12?calendar_error=not_in_plan&clientProductId=cp1`,
    );
    m.getCalendarPanelState.mockResolvedValue({ allowed: true, connection: null });
    m.isConfigured.mockResolvedValue(false);
    expect((await start()).headers.get('location')).toContain('calendar_error=not_configured');
  });

  it('fase B: ?provider=microsoft va a Microsoft; un proveedor desconocido no va a ninguno', async () => {
    m.buildAuthorizationUrl.mockResolvedValue('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1');
    expect((await start('microsoft')).headers.get('location')).toContain('login.microsoftonline.com');
    expect(m.calendarProvider).toHaveBeenCalledWith('microsoft');
    m.calendarProvider.mockClear();
    expect((await start('yahoo')).headers.get('location')).toContain('calendar_error=unknown_provider');
    expect(m.calendarProvider).not.toHaveBeenCalled();
  });

  it('sin sesión, al login', async () => {
    m.requireInstance.mockResolvedValue(null);
    expect((await start()).headers.get('location')).toContain('/portal/login');
  });
});

describe('OAuth: callback', () => {
  const NONCE = 'n'.repeat(64);
  function callback(query: string, cookieCp: string | null = 'cp1', route = callbackRoute) {
    return route.GET(
      new NextRequest(`${ORIGIN}/api/portal/chatbot/calendar/oauth/callback?${query}`, {
        headers: cookieCp ? { cookie: `${CALENDAR_OAUTH_STATE_COOKIE}=${encodeOAuthState(NONCE, cookieCp)}` } : {},
      }),
    );
  }

  it('guarda la conexión con el calendario principal y vuelve conectado', async () => {
    m.exchangeCode.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', scopes: SCOPES });
    const res = await callback(`code=abc&state=${NONCE}`);
    expect(res.headers.get('location')).toBe(`${ORIGIN}/portal/wizard/chatbot/12?calendar=connected&clientProductId=cp1`);
    expect(m.requireInstance).toHaveBeenCalledWith('cp1');
    expect(m.saveCalendarConnection).toHaveBeenCalledWith(expect.anything(), {
      clientId: 'c1',
      clientProductId: 'cp1',
      provider: 'google',
      refreshToken: 'rt',
      scopes: SCOPES,
      calendarId: 'yo@clinica.example',
      calendarName: 'yo@clinica.example',
      accountEmail: 'yo@clinica.example',
    });
    // La cookie de estado se borra al volver.
    expect(res.cookies.get(CALENDAR_OAUTH_STATE_COOKIE)?.value).toBe('');
  });

  it('fase B: la vuelta de Microsoft guarda una conexión de Microsoft', async () => {
    m.exchangeCode.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', scopes: SCOPES });
    m.listWritableCalendars.mockResolvedValue({
      ok: true,
      calendars: [{ id: 'AAMkAD', name: 'Calendario', primary: true, timeZone: null }],
    });
    m.accountEmail.mockResolvedValue('duena@clinica.onmicrosoft.com');
    const res = await callback(`code=abc&state=${NONCE}`, 'cp1', msCallbackRoute);
    expect(res.headers.get('location')).toContain('calendar=connected');
    expect(m.calendarProvider).toHaveBeenCalledWith('microsoft');
    expect(m.saveCalendarConnection.mock.calls[0][1]).toMatchObject({
      provider: 'microsoft',
      calendarId: 'AAMkAD',
      calendarName: 'Calendario',
      accountEmail: 'duena@clinica.onmicrosoft.com',
    });
  });

  it('un state que no coincide con la cookie es CSRF', async () => {
    expect((await callback('code=abc&state=otro')).headers.get('location')).toContain('calendar_error=csrf');
    expect((await callback(`code=abc&state=${NONCE}`, null)).headers.get('location')).toContain('calendar_error=csrf');
    expect(m.exchangeCode).not.toHaveBeenCalled();
  });

  it('el negocio canceló en la pantalla del proveedor', async () => {
    expect((await callback('error=access_denied')).headers.get('location')).toContain('calendar_error=denied');
  });

  it('el chatbot de la cookie se vuelve a comprobar contra la sesión', async () => {
    m.requireInstance.mockResolvedValue(null);
    expect((await callback(`code=abc&state=${NONCE}`, 'ajeno')).headers.get('location')).toContain('calendar_error=forbidden');
    expect(m.saveCalendarConnection).not.toHaveBeenCalled();
  });

  it('sin refresh token o con permisos desmarcados no se guarda nada', async () => {
    m.exchangeCode.mockResolvedValue({ accessToken: 'at', refreshToken: null, scopes: SCOPES });
    expect((await callback(`code=abc&state=${NONCE}`)).headers.get('location')).toContain('calendar_error=token_exchange_failed');
    m.exchangeCode.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', scopes: [SCOPES[0]] });
    expect((await callback(`code=abc&state=${NONCE}`)).headers.get('location')).toContain('calendar_error=missing_scopes');
    expect(m.saveCalendarConnection).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------

describe('POST /api/portal/chatbot/bookings/:id', () => {
  const ID = '0b6c0e1e-6c55-4a43-9a5c-3f2a1e0d9b11';
  const decide = (id: string, body: unknown) =>
    decideRoute.POST(jsonReq(`/api/portal/chatbot/bookings/${id}`, 'POST', body), { params: Promise.resolve({ id }) });

  it('decide con el cliente de la sesión', async () => {
    m.decideBooking.mockResolvedValue({ ok: true, status: 'confirmada', calendarSynced: true });
    const res = await decide(ID, { decision: 'confirm' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'confirmada', calendarSynced: true });
    expect(m.decideBooking).toHaveBeenCalledWith(expect.anything(), { clientId: 'c1', bookingId: ID, decision: 'confirm' });
  });

  it('ajena o inexistente: 404; transición imposible: 409', async () => {
    m.decideBooking.mockResolvedValue({ ok: false, error: 'not_found' });
    expect((await decide(ID, { decision: 'confirm' })).status).toBe(404);
    m.decideBooking.mockResolvedValue({ ok: false, error: 'invalid_transition' });
    expect((await decide(ID, { decision: 'confirm' })).status).toBe(409);
  });

  it('id que no es uuid o decisión desconocida, sin tocar nada', async () => {
    expect((await decide('no-uuid', { decision: 'confirm' })).status).toBe(404);
    expect((await decide(ID, { decision: 'borrar' })).status).toBe(400);
    expect(m.decideBooking).not.toHaveBeenCalled();
  });

  it('sin sesión, 403', async () => {
    m.requireClient.mockResolvedValue(null);
    expect((await decide(ID, { decision: 'confirm' })).status).toBe(403);
  });
});

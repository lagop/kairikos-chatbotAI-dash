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
  isCalendarOAuthConfigured: vi.fn(),
  buildCalendarAuthorizationUrl: vi.fn(),
  exchangeCalendarCode: vi.fn(),
  listWritableCalendars: vi.fn(),
  getCalendarAccessToken: vi.fn(),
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
}));
vi.mock('@/lib/google-calendar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/google-calendar')>()),
  isCalendarOAuthConfigured: (...a: unknown[]) => m.isCalendarOAuthConfigured(...a),
  buildCalendarAuthorizationUrl: (...a: unknown[]) => m.buildCalendarAuthorizationUrl(...a),
  exchangeCalendarCode: (...a: unknown[]) => m.exchangeCalendarCode(...a),
  listWritableCalendars: (...a: unknown[]) => m.listWritableCalendars(...a),
  getCalendarAccessToken: (...a: unknown[]) => m.getCalendarAccessToken(...a),
}));
vi.mock('@/lib/chatbot-bookings', () => ({
  decideBooking: (...a: unknown[]) => m.decideBooking(...a),
  listBookingsForClient: vi.fn(),
}));

import * as calendarRoute from '@/app/api/portal/chatbot/calendar/route';
import * as startRoute from '@/app/api/portal/chatbot/calendar/oauth/start/route';
import * as callbackRoute from '@/app/api/portal/chatbot/calendar/oauth/callback/route';
import * as decideRoute from '@/app/api/portal/chatbot/bookings/[id]/route';
import { encodeOAuthState } from '@/lib/seo-oauth-state';
import { CALENDAR_OAUTH_STATE_COOKIE, CALENDAR_SCOPES } from '@/lib/google-calendar';

const ORIGIN = 'https://portal.example';
const CONNECTION = {
  enabled: false,
  calendarId: 'primary',
  calendarName: null,
  defaultDurationMinutes: 30,
  leadMinutes: 120,
  bufferMinutes: 0,
  horizonDays: 14,
  status: 'active',
  googleAccountEmail: 'yo@clinica.example',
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
  m.isCalendarOAuthConfigured.mockResolvedValue(true);
  m.buildCalendarAuthorizationUrl.mockResolvedValue('https://accounts.google.com/o/oauth2/v2/auth?x=1');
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
    m.connFindUnique.mockResolvedValue({ refreshTokenCiphertext: Buffer.from('CT') });
    m.getCalendarAccessToken.mockResolvedValue({ ok: true, accessToken: 'tok' });
    const res = await calendarRoute.GET(jsonReq('/api/portal/chatbot/calendar', 'GET'));
    const body = await res.json();
    expect(body).toMatchObject({ allowed: true, oauthConfigured: true, calendars: [{ id: 'yo@clinica.example', primary: true }] });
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
  const start = () => startRoute.GET(new NextRequest(`${ORIGIN}/api/portal/chatbot/calendar/oauth/start?clientProductId=cp1`));

  it('redirige a Google con el nonce y deja el chatbot en la cookie httpOnly', async () => {
    const res = await start();
    expect(res.headers.get('location')).toBe('https://accounts.google.com/o/oauth2/v2/auth?x=1');
    const nonce = m.buildCalendarAuthorizationUrl.mock.calls[0][0] as string;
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
    m.isCalendarOAuthConfigured.mockResolvedValue(false);
    expect((await start()).headers.get('location')).toContain('calendar_error=not_configured');
  });

  it('sin sesión, al login', async () => {
    m.requireInstance.mockResolvedValue(null);
    expect((await start()).headers.get('location')).toContain('/portal/login');
  });
});

describe('OAuth: callback', () => {
  const NONCE = 'n'.repeat(64);
  function callback(query: string, cookieCp: string | null = 'cp1') {
    return callbackRoute.GET(
      new NextRequest(`${ORIGIN}/api/portal/chatbot/calendar/oauth/callback?${query}`, {
        headers: cookieCp ? { cookie: `${CALENDAR_OAUTH_STATE_COOKIE}=${encodeOAuthState(NONCE, cookieCp)}` } : {},
      }),
    );
  }

  it('guarda la conexión con el calendario principal y vuelve conectado', async () => {
    m.exchangeCalendarCode.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', scopes: [...CALENDAR_SCOPES] });
    const res = await callback(`code=abc&state=${NONCE}`);
    expect(res.headers.get('location')).toBe(`${ORIGIN}/portal/wizard/chatbot/12?calendar=connected&clientProductId=cp1`);
    expect(m.requireInstance).toHaveBeenCalledWith('cp1');
    expect(m.saveCalendarConnection).toHaveBeenCalledWith(expect.anything(), {
      clientId: 'c1',
      clientProductId: 'cp1',
      refreshToken: 'rt',
      scopes: [...CALENDAR_SCOPES],
      calendarId: 'yo@clinica.example',
      calendarName: 'yo@clinica.example',
      googleAccountEmail: 'yo@clinica.example',
    });
    // La cookie de estado se borra al volver.
    expect(res.cookies.get(CALENDAR_OAUTH_STATE_COOKIE)?.value).toBe('');
  });

  it('un state que no coincide con la cookie es CSRF', async () => {
    expect((await callback('code=abc&state=otro')).headers.get('location')).toContain('calendar_error=csrf');
    expect((await callback(`code=abc&state=${NONCE}`, null)).headers.get('location')).toContain('calendar_error=csrf');
    expect(m.exchangeCalendarCode).not.toHaveBeenCalled();
  });

  it('el negocio canceló en Google', async () => {
    expect((await callback('error=access_denied')).headers.get('location')).toContain('calendar_error=denied');
  });

  it('el chatbot de la cookie se vuelve a comprobar contra la sesión', async () => {
    m.requireInstance.mockResolvedValue(null);
    expect((await callback(`code=abc&state=${NONCE}`, 'ajeno')).headers.get('location')).toContain('calendar_error=forbidden');
    expect(m.saveCalendarConnection).not.toHaveBeenCalled();
  });

  it('sin refresh token o con permisos desmarcados no se guarda nada', async () => {
    m.exchangeCalendarCode.mockResolvedValue({ accessToken: 'at', refreshToken: null, scopes: [...CALENDAR_SCOPES] });
    expect((await callback(`code=abc&state=${NONCE}`)).headers.get('location')).toContain('calendar_error=token_exchange_failed');
    m.exchangeCalendarCode.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', scopes: [CALENDAR_SCOPES[0]] });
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

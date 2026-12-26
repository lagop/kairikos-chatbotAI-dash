// =============================================================================
// Citas, fase B — lib/microsoft-calendar.ts (Outlook / Microsoft 365 por
// Graph). Lo que distingue a Microsoft de Google y no puede fallar en
// silencio: el refresh token ROTA y hay que devolverlo para guardarlo; un
// evento con hora fuera de UTC o una paginación sin fin no se leen como
// «libre»; y el nextLink de Graph no puede llevarse el token a otro sitio.
//
// SIN PROBAR CONTRA MICROSOFT: las formas salen de la documentación de Graph
// v1.0 y de la plataforma de identidad v2.0. Hay que probarlo en producción.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const creds = vi.hoisted(() => ({ clientId: 'ms-client' as string | null, secret: 'ms-secret' as string | null }));
vi.mock('@/lib/integration-credentials', () => ({
  resolveIntegrationClientId: async (key: string) => (key === 'microsoft_calendar' ? creds.clientId : null),
  resolveIntegrationSecret: async (key: string) => (key === 'microsoft_calendar' ? creds.secret : null),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  MICROSOFT_CALENDAR_SCOPES,
  buildMicrosoftAuthorizationUrl,
  buildMicrosoftEventBody,
  deleteMicrosoftEvent,
  exchangeMicrosoftCode,
  getMicrosoftAccessToken,
  insertMicrosoftEvent,
  isMicrosoftCalendarConfigured,
  microsoftCalendarProvider,
  missingMicrosoftScopes,
  parseCalendarViewPage,
  parseMicrosoftCalendarList,
  queryMicrosoftBusy,
} from '@/lib/microsoft-calendar';
import { encryptCalendarRefreshToken } from '@/lib/calendar-common';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  creds.clientId = 'ms-client';
  creds.secret = 'ms-secret';
  vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', 'b'.repeat(64));
  vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://portal.example');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function stored(token = 'M.R3_viejo') {
  const enc = encryptCalendarRefreshToken(token);
  return { refreshTokenCiphertext: enc.ciphertext, refreshTokenIv: enc.iv, refreshTokenTag: enc.tag };
}

describe('OAuth', () => {
  it('configurado = app de Integraciones + clave de cifrado', async () => {
    expect(await isMicrosoftCalendarConfigured()).toBe(true);
    creds.clientId = null;
    expect(await isMicrosoftCalendarConfigured()).toBe(false);
  });

  it('la URL va a la autoridad común, con su redirección y los tres permisos', async () => {
    const url = new URL((await buildMicrosoftAuthorizationUrl('nonce'))!);
    expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(url.searchParams.get('client_id')).toBe('ms-client');
    expect(url.searchParams.get('redirect_uri')).toBe('https://portal.example/api/portal/chatbot/calendar/oauth/microsoft/callback');
    expect(url.searchParams.get('state')).toBe('nonce');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual([...MICROSOFT_CALENDAR_SCOPES]);
  });

  it('cambia el código por tokens con la misma redirección', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { access_token: 'at', refresh_token: 'rt', scope: 'https://graph.microsoft.com/Calendars.ReadWrite User.Read' }),
    );
    expect(await exchangeMicrosoftCode('code1')).toEqual({
      accessToken: 'at',
      refreshToken: 'rt',
      scopes: ['https://graph.microsoft.com/Calendars.ReadWrite', 'User.Read'],
    });
    const body = fetchMock.mock.calls[0][1].body as URLSearchParams;
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('redirect_uri')).toBe('https://portal.example/api/portal/chatbot/calendar/oauth/microsoft/callback');
  });

  it('los permisos se comparan sin prefijo ni mayúsculas; sin escribir en el calendario no vale', () => {
    expect(missingMicrosoftScopes(['https://graph.microsoft.com/Calendars.ReadWrite'])).toEqual([]);
    expect(missingMicrosoftScopes(['calendars.readwrite', 'openid'])).toEqual([]);
    expect(missingMicrosoftScopes(['Calendars.Read', 'User.Read'])).toEqual(['calendars.readwrite']);
  });
});

describe('getMicrosoftAccessToken', () => {
  it('devuelve el refresh token rotado para que se guarde', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { access_token: 'at', refresh_token: 'M.R3_nuevo' }));
    expect(await getMicrosoftAccessToken(stored())).toEqual({ ok: true, accessToken: 'at', rotatedRefreshToken: 'M.R3_nuevo' });
    const body = fetchMock.mock.calls[0][1].body as URLSearchParams;
    expect(body.get('refresh_token')).toBe('M.R3_viejo');
    expect(body.get('grant_type')).toBe('refresh_token');
  });

  it('si no rota (o devuelve el mismo), no hay nada que guardar', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { access_token: 'at', refresh_token: 'M.R3_viejo' }));
    expect(await getMicrosoftAccessToken(stored())).toEqual({ ok: true, accessToken: 'at' });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { access_token: 'at' }));
    expect(await getMicrosoftAccessToken(stored())).toEqual({ ok: true, accessToken: 'at' });
  });

  it('invalid_grant es rechazo; un 503 no', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: 'invalid_grant', error_description: 'AADSTS70000' }));
    expect(await getMicrosoftAccessToken(stored())).toEqual({ ok: false, error: 'invalid_grant', tokenRejected: true });
    fetchMock.mockResolvedValueOnce(jsonResponse(503, {}));
    expect(await getMicrosoftAccessToken(stored())).toEqual({ ok: false, error: 'token_http_503' });
  });
});

describe('calendarios', () => {
  it('solo los editables, el predeterminado primero', () => {
    expect(
      parseMicrosoftCalendarList({
        value: [
          { id: 'festivos', name: 'Festivos de España', canEdit: false },
          { id: 'equipo', name: 'Equipo', canEdit: true, isDefaultCalendar: false },
          { id: 'AAMkAD', name: 'Calendario', canEdit: true, isDefaultCalendar: true },
          { name: 'sin id', canEdit: true },
        ],
      }),
    ).toEqual([
      { id: 'AAMkAD', name: 'Calendario', primary: true, timeZone: null },
      { id: 'equipo', name: 'Equipo', primary: false, timeZone: null },
    ]);
    expect(parseMicrosoftCalendarList({})).toEqual([]);
  });

  it('el correo sale de /me (mail, o el UPN si no tiene buzón con mail)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { mail: null, userPrincipalName: 'duena@clinica.onmicrosoft.com' }));
    expect(await microsoftCalendarProvider.accountEmail('at', [])).toBe('duena@clinica.onmicrosoft.com');
    expect(fetchMock.mock.calls[0][0]).toBe(`${GRAPH}/me?$select=mail,userPrincipalName`);
  });
});

describe('ocupado (calendarView)', () => {
  const ev = (start: string, end: string, extra: Record<string, unknown> = {}) => ({
    showAs: 'busy',
    isCancelled: false,
    start: { dateTime: start, timeZone: 'UTC' },
    end: { dateTime: end, timeZone: 'UTC' },
    ...extra,
  });

  it('todo lo que no es libre ni cancelado ocupa, con las fechas de Graph en UTC', () => {
    const page = parseCalendarViewPage({
      value: [
        ev('2026-12-07T09:00:00.0000000', '2026-12-07T10:00:00.0000000'),
        ev('2026-12-07T11:00:00.0000000', '2026-12-07T11:30:00.0000000', { showAs: 'tentative' }),
        ev('2026-12-07T12:00:00.0000000', '2026-12-07T13:00:00.0000000', { showAs: 'free' }),
        ev('2026-12-07T15:00:00.0000000', '2026-12-07T16:00:00.0000000', { isCancelled: true }),
        ev('2026-12-07T17:00:00.0000000', '2026-12-07T18:00:00.0000000', { showAs: 'oof' }),
      ],
    });
    expect(page).toEqual({
      next: null,
      busy: [
        { start: new Date('2026-12-07T09:00:00Z'), end: new Date('2026-12-07T10:00:00Z') },
        { start: new Date('2026-12-07T11:00:00Z'), end: new Date('2026-12-07T11:30:00Z') },
        { start: new Date('2026-12-07T17:00:00Z'), end: new Date('2026-12-07T18:00:00Z') },
      ],
    });
  });

  it('una fecha que no viene en UTC hace fallar la página entera, no se adivina', () => {
    expect(
      parseCalendarViewPage({
        value: [{ showAs: 'busy', start: { dateTime: '2026-12-07T09:00:00', timeZone: 'Pacific Standard Time' }, end: { dateTime: '2026-12-07T10:00:00', timeZone: 'UTC' } }],
      }),
    ).toBeNull();
    expect(parseCalendarViewPage({})).toBeNull();
  });

  it('sigue la paginación y pide las horas en UTC sin leer títulos', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          value: [ev('2026-12-07T09:00:00.0000000', '2026-12-07T10:00:00.0000000')],
          '@odata.nextLink': `${GRAPH}/me/calendars/AAMkAD/calendarView?$skip=200`,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { value: [ev('2026-12-08T09:00:00.0000000', '2026-12-08T10:00:00.0000000')] }));
    const r = await queryMicrosoftBusy('at', 'AAMkAD', new Date('2026-12-07T00:00:00Z'), new Date('2026-12-21T00:00:00Z'));
    expect(r).toEqual({
      ok: true,
      busy: [
        { start: new Date('2026-12-07T09:00:00Z'), end: new Date('2026-12-07T10:00:00Z') },
        { start: new Date('2026-12-08T09:00:00Z'), end: new Date('2026-12-08T10:00:00Z') },
      ],
    });
    const first = new URL(fetchMock.mock.calls[0][0] as string);
    expect(first.pathname).toBe('/v1.0/me/calendars/AAMkAD/calendarView');
    expect(first.searchParams.get('$select')).toBe('showAs,isCancelled,start,end');
    expect(fetchMock.mock.calls[0][1].headers.prefer).toBe('outlook.timezone="UTC"');
  });

  it('un nextLink fuera de Graph no se sigue: se llevaría el token', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { value: [], '@odata.nextLink': 'https://evil.example/steal' }));
    expect(await queryMicrosoftBusy('at', 'AAMkAD', new Date(), new Date())).toEqual({
      ok: false,
      error: 'calendar_view_bad_next_link',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('una paginación sin fin es un fallo, no una agenda libre', async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(200, { value: [], '@odata.nextLink': `${GRAPH}/me/calendars/AAMkAD/calendarView?$skip=1` }),
    );
    expect(await queryMicrosoftBusy('at', 'AAMkAD', new Date(), new Date())).toEqual({
      ok: false,
      error: 'calendar_view_too_many_pages',
    });
  });
});

describe('eventos', () => {
  const input = {
    summary: 'Cita · Limpieza',
    description: 'd',
    start: new Date('2026-12-09T09:00:00Z'),
    end: new Date('2026-12-09T09:30:00Z'),
    timezone: 'Atlantic/Canary',
    bookingId: 'bk_1',
    confirmed: false,
  };

  it('provisional en solicitud, ocupado en directa, y el id de la cita como transactionId', () => {
    expect(buildMicrosoftEventBody(input)).toEqual({
      subject: 'Cita · Limpieza',
      body: { contentType: 'text', content: 'd' },
      start: { dateTime: '2026-12-09T09:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-12-09T09:30:00', timeZone: 'UTC' },
      showAs: 'tentative',
      transactionId: 'bk_1',
    });
    expect(buildMicrosoftEventBody({ ...input, confirmed: true }).showAs).toBe('busy');
  });

  it('crea el evento en el calendario elegido', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, { id: 'ev_ms' }));
    expect(await insertMicrosoftEvent('at', 'AAMkAD==', input)).toEqual({ ok: true, eventId: 'ev_ms' });
    expect(fetchMock.mock.calls[0][0]).toBe(`${GRAPH}/me/calendars/AAMkAD%3D%3D/events`);
  });

  it('borrar uno que ya no existe cuenta como hecho', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await deleteMicrosoftEvent('at', 'AAMkAD', 'ev_ms')).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][0]).toBe(`${GRAPH}/me/events/ev_ms`);
  });

  it('Microsoft no deja revocar un token suelto: desconectar dice false', async () => {
    expect(await microsoftCalendarProvider.revokeToken({ ciphertext: Buffer.alloc(1), iv: Buffer.alloc(1), tag: Buffer.alloc(1) })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

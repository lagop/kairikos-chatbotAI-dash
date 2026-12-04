// =============================================================================
// Citas, fase A — lib/google-calendar.ts. Lo puro (parseo de free/busy y de la
// lista de calendarios, cuerpo del evento) y el trato con la red: nunca lanza,
// un calendario con error NUNCA se lee como «todo libre», y un refresh token
// rechazado se distingue de un fallo pasajero.
//
// Ojo: nada de esto se ha probado contra Google de verdad (no hay cliente
// OAuth todavía). Estos tests fijan lo que esperamos de la API según su
// documentación; el día que haya cliente, hay que probarlo en producción.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const creds = vi.hoisted(() => ({ clientId: 'cid' as string | null, secret: 'csecret' as string | null }));
vi.mock('@/lib/integration-credentials', () => ({
  resolveIntegrationClientId: async () => creds.clientId,
  resolveIntegrationSecret: async () => creds.secret,
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import {
  CALENDAR_SCOPES,
  buildCalendarAuthorizationUrl,
  buildEventBody,
  deleteEvent,
  getCalendarAccessToken,
  googleCalendarProvider,
  insertEvent,
  isCalendarOAuthConfigured,
  missingCalendarScopes,
  parseCalendarList,
  parseFreeBusy,
  queryBusy,
} from '@/lib/google-calendar';
import { encryptCalendarRefreshToken } from '@/lib/calendar-common';

const KEY = 'a'.repeat(64);
const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  creds.clientId = 'cid';
  creds.secret = 'csecret';
  vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', KEY);
  vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://portal.example/');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('parseFreeBusy', () => {
  it('lee los intervalos ocupados del calendario pedido', () => {
    const busy = parseFreeBusy(
      { calendars: { primary: { busy: [{ start: '2026-12-07T09:00:00Z', end: '2026-12-07T10:00:00Z' }] } } },
      'primary',
    );
    expect(busy).toEqual([{ start: new Date('2026-12-07T09:00:00Z'), end: new Date('2026-12-07T10:00:00Z') }]);
  });

  it('un calendario con errores es null, nunca «todo libre»', () => {
    expect(parseFreeBusy({ calendars: { primary: { errors: [{ reason: 'notFound' }] } } }, 'primary')).toBeNull();
    expect(parseFreeBusy({ calendars: {} }, 'primary')).toBeNull();
    expect(parseFreeBusy({}, 'primary')).toBeNull();
    expect(parseFreeBusy(null, 'primary')).toBeNull();
  });

  it('sin busy es un calendario vacío, y descarta intervalos rotos', () => {
    expect(parseFreeBusy({ calendars: { primary: {} } }, 'primary')).toEqual([]);
    expect(
      parseFreeBusy(
        {
          calendars: {
            primary: {
              busy: [
                { start: 'no', end: '2026-12-07T10:00:00Z' },
                { start: '2026-12-07T10:00:00Z', end: '2026-12-07T09:00:00Z' },
                { start: 1, end: 2 },
              ],
            },
          },
        },
        'primary',
      ),
    ).toEqual([]);
  });
});

describe('parseCalendarList', () => {
  it('solo los que se pueden escribir, la principal primero y con su nombre', () => {
    const list = parseCalendarList({
      items: [
        { id: 'festivos', summary: 'Festivos', accessRole: 'reader' },
        { id: 'equipo', summary: 'Equipo', summaryOverride: 'Agenda del equipo', accessRole: 'writer' },
        { id: 'yo@clinica.example', summary: 'yo@clinica.example', accessRole: 'owner', primary: true, timeZone: 'Atlantic/Canary' },
        { id: '', accessRole: 'owner' },
        { summary: 'sin id', accessRole: 'owner' },
      ],
    });
    expect(list).toEqual([
      { id: 'yo@clinica.example', name: 'yo@clinica.example', primary: true, timeZone: 'Atlantic/Canary' },
      { id: 'equipo', name: 'Agenda del equipo', primary: false, timeZone: null },
    ]);
  });

  it('una respuesta sin items es una lista vacía', () => {
    expect(parseCalendarList({})).toEqual([]);
    expect(parseCalendarList(null)).toEqual([]);
  });
});

describe('buildEventBody', () => {
  it('provisional, ocupando el hueco y marcado como nuestro', () => {
    const body = buildEventBody({
      summary: 'Solicitud de cita · Limpieza',
      description: 'desc',
      start: new Date('2026-12-09T09:00:00Z'),
      end: new Date('2026-12-09T09:30:00Z'),
      timezone: 'Atlantic/Canary',
      bookingId: 'bk_1',
      confirmed: false,
    });
    expect(body).toMatchObject({
      status: 'tentative',
      transparency: 'opaque',
      start: { dateTime: '2026-12-09T09:00:00.000Z', timeZone: 'Atlantic/Canary' },
      end: { dateTime: '2026-12-09T09:30:00.000Z', timeZone: 'Atlantic/Canary' },
      extendedProperties: { private: { kairikosBookingId: 'bk_1' } },
    });
  });
});

describe('buildEventBody — reserva directa (fase B)', () => {
  it('confirmado desde el principio', () => {
    expect(
      buildEventBody({
        summary: 'Cita',
        description: 'd',
        start: new Date('2026-12-09T09:00:00Z'),
        end: new Date('2026-12-09T09:30:00Z'),
        timezone: 'Atlantic/Canary',
        bookingId: 'bk_1',
        confirmed: true,
      }),
    ).toMatchObject({ status: 'confirmed', transparency: 'opaque' });
  });
});

describe('googleCalendarProvider', () => {
  it('el correo de la cuenta es el id del calendario principal', async () => {
    const calendars = [
      { id: 'equipo', name: 'Equipo', primary: false, timeZone: null },
      { id: 'yo@clinica.example', name: 'yo', primary: true, timeZone: null },
    ];
    expect(await googleCalendarProvider.accountEmail('tok', calendars)).toBe('yo@clinica.example');
    expect(await googleCalendarProvider.accountEmail('tok', [])).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('missingCalendarScopes', () => {
  it('dice qué permiso desmarcó el negocio', () => {
    expect(missingCalendarScopes([...CALENDAR_SCOPES])).toEqual([]);
    expect(missingCalendarScopes([CALENDAR_SCOPES[0]])).toEqual(CALENDAR_SCOPES.slice(1));
  });
});

describe('configuración OAuth', () => {
  it('hace falta la clave de cifrado Y el cliente guardado en Integraciones', async () => {
    expect(await isCalendarOAuthConfigured()).toBe(true);
    creds.secret = null;
    expect(await isCalendarOAuthConfigured()).toBe(false);
    creds.secret = 'csecret';
    vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', '');
    expect(await isCalendarOAuthConfigured()).toBe(false);
  });

  it('la URL de autorización pide acceso offline, consentimiento y los tres permisos', async () => {
    const url = new URL((await buildCalendarAuthorizationUrl('nonce123'))!);
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('redirect_uri')).toBe('https://portal.example/api/portal/chatbot/calendar/oauth/callback');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('nonce123');
    expect(url.searchParams.get('scope')!.split(' ')).toEqual([...CALENDAR_SCOPES]);
  });

  it('sin cliente OAuth no hay URL', async () => {
    creds.clientId = null;
    expect(await buildCalendarAuthorizationUrl('x')).toBeNull();
  });
});

describe('getCalendarAccessToken', () => {
  function stored() {
    const enc = encryptCalendarRefreshToken('1//refresh');
    return { refreshTokenCiphertext: enc.ciphertext, refreshTokenIv: enc.iv, refreshTokenTag: enc.tag };
  }

  it('cambia el refresh token descifrado por un access token', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { access_token: 'ya29.x' }));
    expect(await getCalendarAccessToken(stored())).toEqual({ ok: true, accessToken: 'ya29.x' });
    const body = fetchMock.mock.calls[0][1].body as URLSearchParams;
    expect(body.get('refresh_token')).toBe('1//refresh');
    expect(body.get('grant_type')).toBe('refresh_token');
  });

  it('invalid_grant es un token rechazado (el negocio revocó el acceso)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: 'invalid_grant' }));
    expect(await getCalendarAccessToken(stored())).toEqual({ ok: false, error: 'invalid_grant', tokenRejected: true });
  });

  it('un 500 o un fallo de red NO es un token rechazado', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, {}));
    expect(await getCalendarAccessToken(stored())).toEqual({ ok: false, error: 'token_http_500' });
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    expect(await getCalendarAccessToken(stored())).toEqual({ ok: false, error: 'token_request_failed' });
  });

  it('un ciphertext que no descifra no llega a llamar a Google', async () => {
    const s = stored();
    s.refreshTokenTag = Buffer.alloc(16);
    expect(await getCalendarAccessToken(s)).toEqual({ ok: false, error: 'decrypt_failed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('red: free/busy y eventos', () => {
  it('queryBusy devuelve lo ocupado del calendario', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { calendars: { primary: { busy: [{ start: '2026-12-07T09:00:00Z', end: '2026-12-07T10:00:00Z' }] } } }),
    );
    const r = await queryBusy('tok', 'primary', new Date('2026-12-07T00:00:00Z'), new Date('2026-12-08T00:00:00Z'));
    expect(r).toEqual({ ok: true, busy: [{ start: new Date('2026-12-07T09:00:00Z'), end: new Date('2026-12-07T10:00:00Z') }] });
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe('Bearer tok');
  });

  it('queryBusy con error del calendario es un fallo, no una agenda libre', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { calendars: { primary: { errors: [{ reason: 'notFound' }] } } }));
    expect(await queryBusy('tok', 'primary', new Date(), new Date())).toEqual({ ok: false, error: 'freebusy_calendar_error' });
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    expect(await queryBusy('tok', 'primary', new Date(), new Date())).toEqual({ ok: false, error: 'freebusy_failed' });
  });

  it('insertEvent devuelve el id del evento y escapa el calendario en la URL', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: 'ev_1' }));
    const r = await insertEvent('tok', 'yo@clinica.example', {
      summary: 's',
      description: 'd',
      start: new Date('2026-12-09T09:00:00Z'),
      end: new Date('2026-12-09T09:30:00Z'),
      timezone: 'Atlantic/Canary',
      bookingId: 'bk_1',
      confirmed: false,
    });
    expect(r).toEqual({ ok: true, eventId: 'ev_1' });
    expect(fetchMock.mock.calls[0][0]).toContain('/calendars/yo%40clinica.example/events');
  });

  it('borrar un evento que ya no existe cuenta como hecho', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 410 }));
    expect(await deleteEvent('tok', 'primary', 'ev_1')).toEqual({ ok: true });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(await deleteEvent('tok', 'primary', 'ev_1')).toEqual({ ok: false, error: 'event_delete_http_403' });
  });
});

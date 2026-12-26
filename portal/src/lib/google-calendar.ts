import 'server-only';
import { logError } from './observability';
import { resolveIntegrationClientId, resolveIntegrationSecret } from './integration-credentials';
import type { BusyInterval } from './booking-slots';
import type { EncryptedBuffer } from './operator-crypto';
import {
  decryptCalendarRefreshToken,
  hasCalendarEncryptionKey,
  portalBaseUrl,
  storedTokenParts,
  timedFetch,
  type CalendarAccessToken,
  type CalendarEventInput,
  type CalendarListEntry,
  type CalendarProviderApi,
  type CalendarResult,
  type CalendarTokens,
  type StoredCalendarToken,
} from './calendar-common';

// =============================================================================
// Citas, fase A (04/12/2026) — el Google Calendar del negocio, para que el
// chatbot ofrezca huecos libres de verdad y apunte las citas. Plan en
// docs/plan-citas-chatbot.md. Desde la fase B es uno de los dos proveedores
// (el otro, microsoft-calendar.ts) detrás de CalendarProviderApi.
//
// Cuarta copia del patrón de Google del portal (google-business.ts,
// google-search-console.ts, google-analytics.ts): un cliente OAuth propio para
// este propósito y el refresh token cifrado en Postgres con su propia clave,
// CALENDAR_TOKEN_ENCRYPTION_KEY (calendar-common.ts).
//
// Diferencia a propósito con las otras tres: el par del cliente OAuth SOLO se
// lee de Ajustes → Integraciones ('google_calendar'), sin variable de entorno
// de respaldo. Cada variable nueva son cuatro sitios (deploy.yml incluido) y
// el respaldo por entorno no lo usa nadie desde que existe la pantalla.
//
// Permisos pedidos, los mínimos:
//   - calendar.events: crear el evento, confirmarlo, borrarlo;
//   - calendar.freebusy: saber qué está ocupado SIN leer los eventos (ni
//     títulos ni asistentes: solo inicio y fin);
//   - calendar.calendarlist.readonly: dejar elegir en qué calendario.
// No se pide `calendar` entero ni `calendar.readonly`. Los tres son
// «sensibles» para Google: la app tiene que pasar su verificación, que tarda
// semanas. Mientras tanto, modo prueba: hasta 100 usuarios de prueba y tokens
// que caducan a los 7 días.
//
// SIN PROBAR CONTRA GOOGLE: no existe aún el cliente OAuth (lo crea el
// propietario). Las formas de las peticiones y respuestas salen de la
// documentación pública de Calendar API v3 (freeBusy.query,
// calendarList.list, events.insert/patch/delete), igual que las otras tres
// copias se escribieron antes de tener credenciales.
//
// Nada aquí lanza: cada llamada devuelve un resultado tipado, y
// `tokenRejected: true` cuando Google dice `invalid_grant` (el negocio quitó
// el acceso o el token de modo prueba caducó): quien llama marca la conexión
// para volver a conectar.
// =============================================================================

const TOOL_KEY = 'google_calendar';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const API = 'https://www.googleapis.com/calendar/v3';

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
] as const;

async function resolveClientCredentials(): Promise<{ clientId: string | null; clientSecret: string | null }> {
  try {
    const [clientId, clientSecret] = await Promise.all([
      resolveIntegrationClientId(TOOL_KEY),
      resolveIntegrationSecret(TOOL_KEY),
    ]);
    return { clientId: clientId ?? null, clientSecret: clientSecret ?? null };
  } catch (err) {
    logError('google_calendar.credentials_failed', err, {}, 'warn');
    return { clientId: null, clientSecret: null };
  }
}

/** ¿Se puede conectar una agenda de Google? Cliente OAuth guardado y clave de
 *  cifrado puesta. Si no, el paso 12 lo dice en vez de enseñar un botón roto. */
export async function isCalendarOAuthConfigured(): Promise<boolean> {
  if (!hasCalendarEncryptionKey()) return false;
  const { clientId, clientSecret } = await resolveClientCredentials();
  return Boolean(clientId && clientSecret);
}

function getRedirectUri(): string {
  return `${portalBaseUrl()}/api/portal/chatbot/calendar/oauth/callback`;
}

export async function buildCalendarAuthorizationUrl(state: string): Promise<string | null> {
  const { clientId } = await resolveClientCredentials();
  if (!clientId) return null;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: 'code',
    scope: CALENDAR_SCOPES.join(' '),
    access_type: 'offline',
    // Sin `consent`, Google no vuelve a dar refresh token a quien ya autorizó.
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export async function exchangeCalendarCode(code: string): Promise<CalendarTokens | null> {
  const { clientId, clientSecret } = await resolveClientCredentials();
  if (!clientId || !clientSecret) return null;
  try {
    const res = await timedFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: getRedirectUri(),
        grant_type: 'authorization_code',
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string };
    if (!json.access_token) return null;
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      scopes: json.scope ? json.scope.split(' ') : [],
    };
  } catch (err) {
    logError('google_calendar.exchange_code', err, {}, 'warn');
    return null;
  }
}

/** Faltan permisos si el negocio desmarcó alguno en la pantalla de Google
 *  (Google deja hacerlo casilla a casilla). */
export function missingCalendarScopes(granted: readonly string[]): string[] {
  return CALENDAR_SCOPES.filter((s) => !granted.includes(s));
}

export async function revokeCalendarToken(parts: EncryptedBuffer): Promise<boolean> {
  try {
    const token = decryptCalendarRefreshToken(parts);
    const res = await timedFetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
    return res.ok;
  } catch (err) {
    logError('google_calendar.revoke_token', err, {}, 'warn');
    return false;
  }
}

/** Un access token nuevo a partir del refresh token guardado. Google no rota
 *  el refresh token: nunca hay `rotatedRefreshToken`. */
export async function getCalendarAccessToken(stored: StoredCalendarToken): Promise<CalendarResult<CalendarAccessToken>> {
  let refreshToken: string;
  try {
    refreshToken = decryptCalendarRefreshToken(storedTokenParts(stored));
  } catch (err) {
    logError('google_calendar.decrypt_refresh_token', err, {}, 'warn');
    return { ok: false, error: 'decrypt_failed' };
  }
  const { clientId, clientSecret } = await resolveClientCredentials();
  if (!clientId || !clientSecret) return { ok: false, error: 'oauth_not_configured' };
  try {
    const res = await timedFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!res.ok || !json.access_token) {
      if (json.error === 'invalid_grant') return { ok: false, error: 'invalid_grant', tokenRejected: true };
      return { ok: false, error: `token_http_${res.status}` };
    }
    return { ok: true, accessToken: json.access_token };
  } catch (err) {
    logError('google_calendar.refresh_token', err, {}, 'warn');
    return { ok: false, error: 'token_request_failed' };
  }
}

function authHeaders(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };
}

// ---------------------------------------------------------------------------
// Calendarios
// ---------------------------------------------------------------------------

export function parseCalendarList(json: unknown): CalendarListEntry[] {
  const items = (json as { items?: unknown })?.items;
  if (!Array.isArray(items)) return [];
  const out: CalendarListEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id) continue;
    if (item.accessRole !== 'owner' && item.accessRole !== 'writer') continue;
    const name =
      (typeof item.summaryOverride === 'string' && item.summaryOverride) ||
      (typeof item.summary === 'string' && item.summary) ||
      item.id;
    out.push({
      id: item.id,
      name,
      primary: item.primary === true,
      timeZone: typeof item.timeZone === 'string' ? item.timeZone : null,
    });
  }
  // La principal primero: es la que casi todos van a querer.
  return out.sort((a, b) => Number(b.primary) - Number(a.primary));
}

export async function listWritableCalendars(accessToken: string): Promise<CalendarResult<{ calendars: CalendarListEntry[] }>> {
  try {
    const res = await timedFetch(`${API}/users/me/calendarList?minAccessRole=writer&maxResults=100`, {
      headers: authHeaders(accessToken),
    });
    if (!res.ok) return { ok: false, error: `calendar_list_http_${res.status}` };
    return { ok: true, calendars: parseCalendarList(await res.json()) };
  } catch (err) {
    logError('google_calendar.calendar_list', err, {}, 'warn');
    return { ok: false, error: 'calendar_list_failed' };
  }
}

// ---------------------------------------------------------------------------
// Ocupado
// ---------------------------------------------------------------------------

/**
 * Pura: los intervalos ocupados de UN calendario en la respuesta de
 * freeBusy.query. Si Google devuelve `errors` para ese calendario (no
 * encontrado, sin permiso), es un fallo, NO una agenda vacía: tratarlo como
 * «todo libre» haría que el bot ofreciera huecos que no lo están.
 */
export function parseFreeBusy(json: unknown, calendarId: string): BusyInterval[] | null {
  const calendars = (json as { calendars?: Record<string, unknown> })?.calendars;
  if (!calendars || typeof calendars !== 'object') return null;
  const entry = calendars[calendarId] as { busy?: unknown; errors?: unknown } | undefined;
  if (!entry || typeof entry !== 'object') return null;
  if (Array.isArray(entry.errors) && entry.errors.length > 0) return null;
  if (!Array.isArray(entry.busy)) return [];
  const out: BusyInterval[] = [];
  for (const raw of entry.busy) {
    const { start, end } = (raw ?? {}) as { start?: unknown; end?: unknown };
    if (typeof start !== 'string' || typeof end !== 'string') continue;
    const s = new Date(start);
    const e = new Date(end);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) continue;
    out.push({ start: s, end: e });
  }
  return out;
}

export async function queryBusy(
  accessToken: string,
  calendarId: string,
  timeMin: Date,
  timeMax: Date,
): Promise<CalendarResult<{ busy: BusyInterval[] }>> {
  try {
    const res = await timedFetch(`${API}/freeBusy`, {
      method: 'POST',
      headers: authHeaders(accessToken),
      body: JSON.stringify({
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        items: [{ id: calendarId }],
      }),
    });
    if (!res.ok) return { ok: false, error: `freebusy_http_${res.status}` };
    const busy = parseFreeBusy(await res.json(), calendarId);
    if (!busy) return { ok: false, error: 'freebusy_calendar_error' };
    return { ok: true, busy };
  } catch (err) {
    logError('google_calendar.freebusy', err, {}, 'warn');
    return { ok: false, error: 'freebusy_failed' };
  }
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

/** Pura: el cuerpo de events.insert. Provisional (`tentative`) en modo
 *  solicitud, confirmado en reserva directa; ocupando (`opaque`) siempre,
 *  para que el propio hueco deje de salir libre. */
export function buildEventBody(input: CalendarEventInput): Record<string, unknown> {
  return {
    summary: input.summary,
    description: input.description,
    start: { dateTime: input.start.toISOString(), timeZone: input.timezone },
    end: { dateTime: input.end.toISOString(), timeZone: input.timezone },
    status: input.confirmed ? 'confirmed' : 'tentative',
    transparency: 'opaque',
    extendedProperties: { private: { kairikosBookingId: input.bookingId } },
  };
}

export async function insertEvent(
  accessToken: string,
  calendarId: string,
  input: CalendarEventInput,
): Promise<CalendarResult<{ eventId: string }>> {
  try {
    const res = await timedFetch(`${API}/calendars/${encodeURIComponent(calendarId)}/events`, {
      method: 'POST',
      headers: authHeaders(accessToken),
      body: JSON.stringify(buildEventBody(input)),
    });
    if (!res.ok) return { ok: false, error: `event_insert_http_${res.status}` };
    const json = (await res.json()) as { id?: unknown };
    if (typeof json.id !== 'string' || !json.id) return { ok: false, error: 'event_insert_no_id' };
    return { ok: true, eventId: json.id };
  } catch (err) {
    logError('google_calendar.event_insert', err, {}, 'warn');
    return { ok: false, error: 'event_insert_failed' };
  }
}

export async function confirmEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  summary: string,
): Promise<CalendarResult<Record<never, never>>> {
  try {
    const res = await timedFetch(
      `${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: 'PATCH', headers: authHeaders(accessToken), body: JSON.stringify({ status: 'confirmed', summary }) },
    );
    if (!res.ok) return { ok: false, error: `event_patch_http_${res.status}` };
    return { ok: true };
  } catch (err) {
    logError('google_calendar.event_patch', err, {}, 'warn');
    return { ok: false, error: 'event_patch_failed' };
  }
}

/** Borrar un evento que ya no existe (404/410) cuenta como hecho: el
 *  negocio pudo borrarlo a mano desde su calendario. */
export async function deleteEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
): Promise<CalendarResult<Record<never, never>>> {
  try {
    const res = await timedFetch(
      `${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: 'DELETE', headers: authHeaders(accessToken) },
    );
    if (!res.ok && res.status !== 404 && res.status !== 410) return { ok: false, error: `event_delete_http_${res.status}` };
    return { ok: true };
  } catch (err) {
    logError('google_calendar.event_delete', err, {}, 'warn');
    return { ok: false, error: 'event_delete_failed' };
  }
}

export const googleCalendarProvider: CalendarProviderApi = {
  name: 'google',
  label: 'Google Calendar',
  isConfigured: isCalendarOAuthConfigured,
  buildAuthorizationUrl: buildCalendarAuthorizationUrl,
  exchangeCode: exchangeCalendarCode,
  missingScopes: missingCalendarScopes,
  // En Google, el id del calendario principal ES el correo de la cuenta.
  accountEmail: async (_accessToken, calendars) => {
    const primary = calendars.find((c) => c.primary);
    return primary && primary.id.includes('@') ? primary.id : null;
  },
  getAccessToken: getCalendarAccessToken,
  listWritableCalendars,
  queryBusy,
  insertEvent,
  confirmEvent,
  deleteEvent,
  revokeToken: revokeCalendarToken,
};

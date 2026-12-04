import 'server-only';
import { logError } from './observability';
import { resolveIntegrationClientId, resolveIntegrationSecret } from './integration-credentials';
import type { BusyInterval } from './booking-slots';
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
// Citas, fase B (04/12/2026) — Outlook / Microsoft 365 como segundo proveedor
// de agenda, por Microsoft Graph. Mismo contrato que google-calendar.ts
// (CalendarProviderApi, calendar-common.ts): nada lanza, `tokenRejected` con
// `invalid_grant`.
//
// El par del cliente OAuth es una «app registration» de Microsoft Entra
// (multiinquilino + cuentas personales, autoridad `common`), pegada en
// Ajustes → Integraciones ('microsoft_calendar'), sin respaldo por entorno,
// igual que la de Google.
//
// Permisos (delegados): Calendars.ReadWrite (ver ocupado, crear, confirmar y
// borrar eventos), User.Read (el correo de la cuenta, solo para enseñarlo) y
// offline_access (el refresh token). No hay permiso «solo ocupado» que valga
// para crear eventos: Calendars.ReadWrite deja leer los eventos, pero aquí
// solo se piden `showAs`, `isCancelled`, `start` y `end` ($select), nunca el
// título ni los asistentes.
//
// Cuatro diferencias con Google que importan:
//   1. Microsoft ROTA el refresh token en cada uso. El nuevo llega en la
//      respuesta y hay que guardarlo (`rotatedRefreshToken`; lo persiste
//      getCalendarAccess en chatbot-calendar.ts), o la conexión muere a los
//      90 días aunque se use a diario.
//   2. No hay endpoint para revocar UN refresh token (revokeSignInSessions
//      cierra todas las sesiones del usuario: demasiado). Al desconectar se
//      borra el token y el negocio quita el permiso desde su cuenta
//      (myapps.microsoft.com o account.live.com/consent/Manage).
//   3. No hay freeBusy por calendario: se usa calendarView del calendario
//      elegido y cuenta como ocupado todo lo que no sea `showAs: free` ni esté
//      cancelado. Con más de PAGE_LIMIT páginas se da por fallo, no por libre.
//   4. LIMITACIÓN ACEPTADA: los eventos de día completo llegan como 00:00–
//      00:00 en UTC (Prefer: outlook.timezone="UTC"), así que en Canarias en
//      verano o en la península bloquean el día con 1–2 h de desfase en los
//      bordes. Con el horario normal de un negocio (de día) no se nota.
//
// Verificación: una app multiinquilino SIN «publisher verification» no puede
// recibir el consentimiento de usuarios de otras organizaciones (Microsoft 365
// de empresa) salvo que su administrador lo permita; las cuentas personales
// (outlook.com, hotmail) sí. La verificación la pide el propietario.
//
// SIN PROBAR CONTRA MICROSOFT: no existe aún la app registration. Las formas
// salen de la documentación pública de Graph v1.0 (calendarView, calendars,
// events) y de la plataforma de identidad v2.0.
// =============================================================================

const TOOL_KEY = 'microsoft_calendar';
const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const GRAPH_SCOPE_PREFIX = 'https://graph.microsoft.com/';

export const MICROSOFT_CALENDAR_SCOPES = [
  'offline_access',
  'https://graph.microsoft.com/Calendars.ReadWrite',
  'https://graph.microsoft.com/User.Read',
] as const;

/** Lo imprescindible: sin esto la agenda no sirve. User.Read solo da el
 *  correo, y offline_access no siempre aparece en `scope` aunque se conceda
 *  (llega el refresh token y basta). */
const REQUIRED_SCOPES = ['calendars.readwrite'];

/** calendarView a 200 por página: 10 páginas son 2.000 eventos en el
 *  horizonte (como mucho 60 días). Más que eso no es una agenda normal. */
const PAGE_SIZE = 200;
const PAGE_LIMIT = 10;

async function resolveClientCredentials(): Promise<{ clientId: string | null; clientSecret: string | null }> {
  try {
    const [clientId, clientSecret] = await Promise.all([
      resolveIntegrationClientId(TOOL_KEY),
      resolveIntegrationSecret(TOOL_KEY),
    ]);
    return { clientId: clientId ?? null, clientSecret: clientSecret ?? null };
  } catch (err) {
    logError('microsoft_calendar.credentials_failed', err, {}, 'warn');
    return { clientId: null, clientSecret: null };
  }
}

export async function isMicrosoftCalendarConfigured(): Promise<boolean> {
  if (!hasCalendarEncryptionKey()) return false;
  const { clientId, clientSecret } = await resolveClientCredentials();
  return Boolean(clientId && clientSecret);
}

function getRedirectUri(): string {
  return `${portalBaseUrl()}/api/portal/chatbot/calendar/oauth/microsoft/callback`;
}

export async function buildMicrosoftAuthorizationUrl(state: string): Promise<string | null> {
  const { clientId } = await resolveClientCredentials();
  if (!clientId) return null;
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: getRedirectUri(),
    response_mode: 'query',
    scope: MICROSOFT_CALENDAR_SCOPES.join(' '),
    // Que elija la cuenta: es fácil tener abierta la personal y querer la del negocio.
    prompt: 'select_account',
    state,
  });
  return `${AUTHORITY}/authorize?${params.toString()}`;
}

function parseScopes(scope: unknown): string[] {
  return typeof scope === 'string' ? scope.split(' ').filter(Boolean) : [];
}

export async function exchangeMicrosoftCode(code: string): Promise<CalendarTokens | null> {
  const { clientId, clientSecret } = await resolveClientCredentials();
  if (!clientId || !clientSecret) return null;
  try {
    const res = await timedFetch(`${AUTHORITY}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: getRedirectUri(),
        grant_type: 'authorization_code',
        scope: MICROSOFT_CALENDAR_SCOPES.join(' '),
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string };
    if (!json.access_token) return null;
    return { accessToken: json.access_token, refreshToken: json.refresh_token ?? null, scopes: parseScopes(json.scope) };
  } catch (err) {
    logError('microsoft_calendar.exchange_code', err, {}, 'warn');
    return null;
  }
}

/** Pura. Microsoft devuelve los permisos unas veces con el prefijo de Graph y
 *  otras sin él, y sin respetar mayúsculas: se comparan normalizados. */
export function missingMicrosoftScopes(granted: readonly string[]): string[] {
  const have = new Set(granted.map((s) => s.toLowerCase().replace(GRAPH_SCOPE_PREFIX, '')));
  return REQUIRED_SCOPES.filter((s) => !have.has(s));
}

export async function getMicrosoftAccessToken(stored: StoredCalendarToken): Promise<CalendarResult<CalendarAccessToken>> {
  let refreshToken: string;
  try {
    refreshToken = decryptCalendarRefreshToken(storedTokenParts(stored));
  } catch (err) {
    logError('microsoft_calendar.decrypt_refresh_token', err, {}, 'warn');
    return { ok: false, error: 'decrypt_failed' };
  }
  const { clientId, clientSecret } = await resolveClientCredentials();
  if (!clientId || !clientSecret) return { ok: false, error: 'oauth_not_configured' };
  try {
    const res = await timedFetch(`${AUTHORITY}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
        scope: MICROSOFT_CALENDAR_SCOPES.join(' '),
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string };
    if (!res.ok || !json.access_token) {
      // invalid_grant: el negocio quitó el permiso, cambió la contraseña con
      // cierre de sesiones, o el token caducó por no usarse en 90 días.
      if (json.error === 'invalid_grant') return { ok: false, error: 'invalid_grant', tokenRejected: true };
      return { ok: false, error: `token_http_${res.status}` };
    }
    const rotated = json.refresh_token && json.refresh_token !== refreshToken ? json.refresh_token : undefined;
    return { ok: true, accessToken: json.access_token, ...(rotated ? { rotatedRefreshToken: rotated } : {}) };
  } catch (err) {
    logError('microsoft_calendar.refresh_token', err, {}, 'warn');
    return { ok: false, error: 'token_request_failed' };
  }
}

function authHeaders(accessToken: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', ...extra };
}

async function accountEmail(accessToken: string): Promise<string | null> {
  try {
    const res = await timedFetch(`${GRAPH}/me?$select=mail,userPrincipalName`, { headers: authHeaders(accessToken) });
    if (!res.ok) return null;
    const json = (await res.json()) as { mail?: unknown; userPrincipalName?: unknown };
    const email = typeof json.mail === 'string' && json.mail ? json.mail : json.userPrincipalName;
    return typeof email === 'string' && email.includes('@') ? email : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Calendarios
// ---------------------------------------------------------------------------

/** Pura: GET /me/calendars. Solo los editables; el predeterminado primero. */
export function parseMicrosoftCalendarList(json: unknown): CalendarListEntry[] {
  const items = (json as { value?: unknown })?.value;
  if (!Array.isArray(items)) return [];
  const out: CalendarListEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id) continue;
    if (item.canEdit !== true) continue;
    out.push({
      id: item.id,
      name: typeof item.name === 'string' && item.name ? item.name : 'Calendario',
      primary: item.isDefaultCalendar === true,
      timeZone: null,
    });
  }
  return out.sort((a, b) => Number(b.primary) - Number(a.primary));
}

export async function listMicrosoftCalendars(accessToken: string): Promise<CalendarResult<{ calendars: CalendarListEntry[] }>> {
  try {
    const res = await timedFetch(`${GRAPH}/me/calendars?$select=id,name,canEdit,isDefaultCalendar&$top=100`, {
      headers: authHeaders(accessToken),
    });
    if (!res.ok) return { ok: false, error: `calendar_list_http_${res.status}` };
    return { ok: true, calendars: parseMicrosoftCalendarList(await res.json()) };
  } catch (err) {
    logError('microsoft_calendar.calendar_list', err, {}, 'warn');
    return { ok: false, error: 'calendar_list_failed' };
  }
}

// ---------------------------------------------------------------------------
// Ocupado
// ---------------------------------------------------------------------------

/** «2026-12-07T09:00:00.0000000» en UTC → Date. Otra zona = null: se pidió
 *  UTC, y si no llega UTC no se adivina. */
function parseGraphDateTime(value: unknown): Date | null {
  if (!value || typeof value !== 'object') return null;
  const { dateTime, timeZone } = value as { dateTime?: unknown; timeZone?: unknown };
  if (typeof dateTime !== 'string' || timeZone !== 'UTC') return null;
  const d = new Date(`${dateTime.slice(0, 23)}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Pura: una página de calendarView. null si la respuesta no se entiende o
 * trae una fecha que no está en UTC: mejor «no puedo consultar la agenda»
 * que ofrecer un hueco que no está libre.
 */
export function parseCalendarViewPage(json: unknown): { busy: BusyInterval[]; next: string | null } | null {
  const page = json as { value?: unknown; '@odata.nextLink'?: unknown } | null;
  if (!page || !Array.isArray(page.value)) return null;
  const busy: BusyInterval[] = [];
  for (const raw of page.value) {
    if (!raw || typeof raw !== 'object') continue;
    const ev = raw as Record<string, unknown>;
    if (ev.isCancelled === true || ev.showAs === 'free') continue;
    const start = parseGraphDateTime(ev.start);
    const end = parseGraphDateTime(ev.end);
    if (!start || !end) return null;
    if (end > start) busy.push({ start, end });
  }
  const next = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : null;
  return { busy, next };
}

export async function queryMicrosoftBusy(
  accessToken: string,
  calendarId: string,
  from: Date,
  to: Date,
): Promise<CalendarResult<{ busy: BusyInterval[] }>> {
  try {
    const params = new URLSearchParams({
      startDateTime: from.toISOString(),
      endDateTime: to.toISOString(),
      $select: 'showAs,isCancelled,start,end',
      $top: String(PAGE_SIZE),
    });
    let url: string | null = `${GRAPH}/me/calendars/${encodeURIComponent(calendarId)}/calendarView?${params.toString()}`;
    const busy: BusyInterval[] = [];
    for (let i = 0; url; i++) {
      if (i >= PAGE_LIMIT) return { ok: false, error: 'calendar_view_too_many_pages' };
      // La paginación de Graph solo puede llevar a Graph: un nextLink a otro
      // sitio se lleva el token, así que se corta.
      if (!url.startsWith(`${GRAPH}/`)) return { ok: false, error: 'calendar_view_bad_next_link' };
      const res: Response = await timedFetch(url, {
        headers: authHeaders(accessToken, { prefer: 'outlook.timezone="UTC"' }),
      });
      if (!res.ok) return { ok: false, error: `calendar_view_http_${res.status}` };
      const page = parseCalendarViewPage(await res.json());
      if (!page) return { ok: false, error: 'calendar_view_unparseable' };
      busy.push(...page.busy);
      url = page.next;
    }
    return { ok: true, busy };
  } catch (err) {
    logError('microsoft_calendar.calendar_view', err, {}, 'warn');
    return { ok: false, error: 'calendar_view_failed' };
  }
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

/** Pura: el cuerpo de POST /me/calendars/{id}/events. `showAs: tentative`
 *  en modo solicitud, `busy` en reserva directa; las dos ocupan el hueco.
 *  `transactionId` = id de la cita: Graph no crea dos eventos con el mismo,
 *  así que un reintento no duplica. */
export function buildMicrosoftEventBody(input: CalendarEventInput): Record<string, unknown> {
  const utc = (d: Date) => d.toISOString().slice(0, 19);
  return {
    subject: input.summary,
    body: { contentType: 'text', content: input.description },
    start: { dateTime: utc(input.start), timeZone: 'UTC' },
    end: { dateTime: utc(input.end), timeZone: 'UTC' },
    showAs: input.confirmed ? 'busy' : 'tentative',
    transactionId: input.bookingId,
  };
}

export async function insertMicrosoftEvent(
  accessToken: string,
  calendarId: string,
  input: CalendarEventInput,
): Promise<CalendarResult<{ eventId: string }>> {
  try {
    const res = await timedFetch(`${GRAPH}/me/calendars/${encodeURIComponent(calendarId)}/events`, {
      method: 'POST',
      headers: authHeaders(accessToken),
      body: JSON.stringify(buildMicrosoftEventBody(input)),
    });
    if (!res.ok) return { ok: false, error: `event_insert_http_${res.status}` };
    const json = (await res.json()) as { id?: unknown };
    if (typeof json.id !== 'string' || !json.id) return { ok: false, error: 'event_insert_no_id' };
    return { ok: true, eventId: json.id };
  } catch (err) {
    logError('microsoft_calendar.event_insert', err, {}, 'warn');
    return { ok: false, error: 'event_insert_failed' };
  }
}

/** El id de un evento de Graph vale en /me/events sin el calendario. */
export async function confirmMicrosoftEvent(
  accessToken: string,
  _calendarId: string,
  eventId: string,
  summary: string,
): Promise<CalendarResult<Record<never, never>>> {
  try {
    const res = await timedFetch(`${GRAPH}/me/events/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      headers: authHeaders(accessToken),
      body: JSON.stringify({ showAs: 'busy', subject: summary }),
    });
    if (!res.ok) return { ok: false, error: `event_patch_http_${res.status}` };
    return { ok: true };
  } catch (err) {
    logError('microsoft_calendar.event_patch', err, {}, 'warn');
    return { ok: false, error: 'event_patch_failed' };
  }
}

export async function deleteMicrosoftEvent(
  accessToken: string,
  _calendarId: string,
  eventId: string,
): Promise<CalendarResult<Record<never, never>>> {
  try {
    const res = await timedFetch(`${GRAPH}/me/events/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
      headers: authHeaders(accessToken),
    });
    if (!res.ok && res.status !== 404 && res.status !== 410) return { ok: false, error: `event_delete_http_${res.status}` };
    return { ok: true };
  } catch (err) {
    logError('microsoft_calendar.event_delete', err, {}, 'warn');
    return { ok: false, error: 'event_delete_failed' };
  }
}

export const microsoftCalendarProvider: CalendarProviderApi = {
  name: 'microsoft',
  label: 'Outlook / Microsoft 365',
  isConfigured: isMicrosoftCalendarConfigured,
  buildAuthorizationUrl: buildMicrosoftAuthorizationUrl,
  exchangeCode: exchangeMicrosoftCode,
  missingScopes: missingMicrosoftScopes,
  accountEmail: (accessToken) => accountEmail(accessToken),
  getAccessToken: getMicrosoftAccessToken,
  listWritableCalendars: listMicrosoftCalendars,
  queryBusy: queryMicrosoftBusy,
  insertEvent: insertMicrosoftEvent,
  confirmEvent: confirmMicrosoftEvent,
  deleteEvent: deleteMicrosoftEvent,
  // Ver la cabecera: Microsoft no deja revocar un refresh token suelto.
  revokeToken: async () => false,
};

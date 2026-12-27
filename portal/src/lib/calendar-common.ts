import 'server-only';
import { encryptBuffer, decryptBuffer, parseHexKey, type EncryptedBuffer } from './operator-crypto';
import type { BusyInterval } from './booking-slots';
import { portalBaseUrl as basePortal } from './portal-base-url';

// =============================================================================
// Citas, fase B (04/12/2026) — lo común a los dos proveedores de agenda
// (google-calendar.ts y microsoft-calendar.ts): los tipos que comparten y el
// cifrado del refresh token. El registro de proveedores está en
// calendar-provider.ts.
//
// Una sola clave, CALENDAR_TOKEN_ENCRYPTION_KEY, para los refresh tokens de
// Google y de Microsoft: es la MISMA clase de secreto (el acceso a la agenda
// de un negocio, guardado en la misma columna de la misma tabla), y la regla
// de la casa es una clave por clase, no por proveedor. Separarlas obligaría
// a una variable más (cuatro sitios, deploy.yml incluido) sin aislar nada:
// quien tiene una tiene la tabla entera.
// =============================================================================

export const CALENDAR_PROVIDERS = ['google', 'microsoft'] as const;
export type CalendarProviderName = (typeof CALENDAR_PROVIDERS)[number];

export function isCalendarProviderName(value: unknown): value is CalendarProviderName {
  return typeof value === 'string' && (CALENDAR_PROVIDERS as readonly string[]).includes(value);
}

export type CalendarResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; tokenRejected?: true };

export interface StoredCalendarToken {
  refreshTokenCiphertext: Buffer | Uint8Array;
  refreshTokenIv: Buffer | Uint8Array;
  refreshTokenTag: Buffer | Uint8Array;
}

export interface CalendarTokens {
  accessToken: string;
  refreshToken: string | null;
  scopes: string[];
}

export interface CalendarAccessToken {
  accessToken: string;
  /** Microsoft rota el refresh token en cada uso: si viene uno nuevo, hay
   *  que guardarlo, o la conexión muere cuando caduque el original. Google
   *  no lo hace nunca. */
  rotatedRefreshToken?: string;
}

export interface CalendarListEntry {
  id: string;
  name: string;
  primary: boolean;
  timeZone: string | null;
}

export interface CalendarEventInput {
  summary: string;
  description: string;
  start: Date;
  end: Date;
  timezone: string;
  /** Se guarda en el evento: así se reconoce como nuestro sin depender del
   *  título, que el negocio puede cambiar. */
  bookingId: string;
  /** false = provisional (modo solicitud); true = confirmada (reserva directa). */
  confirmed: boolean;
}

export interface CalendarProviderApi {
  readonly name: CalendarProviderName;
  /** «Google Calendar», «Outlook / Microsoft 365»: lo que lee el negocio. */
  readonly label: string;
  isConfigured(): Promise<boolean>;
  buildAuthorizationUrl(state: string): Promise<string | null>;
  exchangeCode(code: string): Promise<CalendarTokens | null>;
  missingScopes(granted: readonly string[]): string[];
  /** El correo de la cuenta que autorizó, o null si no se sabe. */
  accountEmail(accessToken: string, calendars: readonly CalendarListEntry[]): Promise<string | null>;
  getAccessToken(stored: StoredCalendarToken): Promise<CalendarResult<CalendarAccessToken>>;
  listWritableCalendars(accessToken: string): Promise<CalendarResult<{ calendars: CalendarListEntry[] }>>;
  queryBusy(accessToken: string, calendarId: string, from: Date, to: Date): Promise<CalendarResult<{ busy: BusyInterval[] }>>;
  insertEvent(accessToken: string, calendarId: string, input: CalendarEventInput): Promise<CalendarResult<{ eventId: string }>>;
  confirmEvent(accessToken: string, calendarId: string, eventId: string, summary: string): Promise<CalendarResult<Record<never, never>>>;
  deleteEvent(accessToken: string, calendarId: string, eventId: string): Promise<CalendarResult<Record<never, never>>>;
  /** true si el proveedor confirma que el token ya no vale. */
  revokeToken(parts: EncryptedBuffer): Promise<boolean>;
}

export const CALENDAR_OAUTH_STATE_COOKIE = 'chatbot_calendar_oauth_state';
export const CALENDAR_OAUTH_COOKIE_PATH = '/api/portal/chatbot/calendar/oauth';

/** Un tope por petición: el widget web contesta en la misma petición HTTP y
 *  no puede quedarse colgado esperando al proveedor. */
const REQUEST_TIMEOUT_MS = 6_000;

export async function timedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

export function hasCalendarEncryptionKey(): boolean {
  return Boolean(process.env.CALENDAR_TOKEN_ENCRYPTION_KEY);
}

function getTokenEncryptionKey(): Buffer {
  return parseHexKey('CALENDAR_TOKEN_ENCRYPTION_KEY', process.env.CALENDAR_TOKEN_ENCRYPTION_KEY);
}

export function encryptCalendarRefreshToken(plaintext: string): EncryptedBuffer {
  return encryptBuffer(plaintext, getTokenEncryptionKey());
}

export function decryptCalendarRefreshToken(parts: EncryptedBuffer): string {
  return decryptBuffer(parts, getTokenEncryptionKey());
}

export function storedTokenParts(stored: StoredCalendarToken): EncryptedBuffer {
  return {
    ciphertext: Buffer.from(stored.refreshTokenCiphertext),
    iv: Buffer.from(stored.refreshTokenIv),
    tag: Buffer.from(stored.refreshTokenTag),
  };
}

export function portalBaseUrl(): string {
  return basePortal('http://localhost:3000');
}

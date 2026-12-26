import 'server-only';
import { googleCalendarProvider } from './google-calendar';
import { microsoftCalendarProvider } from './microsoft-calendar';
import { CALENDAR_PROVIDERS, type CalendarProviderApi, type CalendarProviderName } from './calendar-common';

// =============================================================================
// Citas, fase B (04/12/2026) — el registro de proveedores de agenda. Todo lo
// que habla con una agenda (chatbot-calendar.ts, chatbot-bookings.ts, las
// rutas del paso 12) pasa por aquí y nunca importa un proveedor concreto,
// para que añadir un tercero sea escribir su módulo y una línea en este mapa.
// =============================================================================

const PROVIDERS: Record<CalendarProviderName, CalendarProviderApi> = {
  google: googleCalendarProvider,
  microsoft: microsoftCalendarProvider,
};

/** Un valor desconocido en la columna `provider` (texto libre) cae en Google,
 *  que es lo que significaba antes de la fase B. */
export function calendarProvider(name: string): CalendarProviderApi {
  return PROVIDERS[name as CalendarProviderName] ?? googleCalendarProvider;
}

export type CalendarOAuthAvailability = Record<CalendarProviderName, boolean>;

/** Qué botones de «Conectar» puede enseñar el paso 12. */
export async function calendarOAuthAvailability(): Promise<CalendarOAuthAvailability> {
  const entries = await Promise.all(
    CALENDAR_PROVIDERS.map(async (name) => [name, await PROVIDERS[name].isConfigured()] as const),
  );
  return Object.fromEntries(entries) as CalendarOAuthAvailability;
}

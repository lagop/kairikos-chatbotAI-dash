import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { logError } from './observability';

// =============================================================================
// 26/12/2026 — en qué zona horaria está un cliente.
//
// RecallSubscription y ConversationDigestSchedule nacen con 'Europe/Madrid' por
// el valor por defecto del esquema, y nadie lo cambiaba. Los clientes son de
// Canarias, así que todos los avisos con hora salían una hora antes de lo que
// decía la pantalla, y «¿está abierto ahora?» se equivocaba en los bordes.
//
// Se decide con lo que el negocio ya nos ha dicho, de lo más seguro a lo menos:
//   1. La zona que puso él en el paso 5 del chatbot (el horario).
//   2. La dirección de su web: código postal 35xxx o 38xxx, o el nombre de la
//      isla.
//   3. El teléfono fijo de su web: 928/828 y 922/822 son de Canarias. Un móvil
//      no dice nada.
//   4. Madrid.
//
// Las filas que ya existen no se tocan. Y al pagar muchas veces todavía no se
// sabe nada de esto, así que Madrid sigue siendo posible en un alta recién
// pagada: es una limitación conocida.
// =============================================================================

export const DEFAULT_CLIENT_TIMEZONE = 'Europe/Madrid';
export const CANARY_TIMEZONE = 'Atlantic/Canary';

// «La Palma» sola no está: hay una en Huelva y otra en Murcia. «Las Palmas» sí.
const CANARY_NAMES =
  /\b(canarias|gran canaria|las palmas|tenerife|lanzarote|fuerteventura|la gomera|el hierro|santa cruz de la palma)\b/;

/** Pura. null cuando la dirección no dice dónde está. */
export function timezoneFromPlace(place: { address?: string | null; city?: string | null; phone?: string | null }): string | null {
  const text = `${place.address ?? ''} ${place.city ?? ''}`;
  const postal = text.match(/\b(?:0[1-9]|[1-4]\d|5[0-2])\d{3}\b/g)?.at(-1);
  if (postal) return /^(35|38)/.test(postal) ? CANARY_TIMEZONE : DEFAULT_CLIENT_TIMEZONE;

  const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (CANARY_NAMES.test(plain)) return CANARY_TIMEZONE;

  const digits = (place.phone ?? '').replace(/\D/g, '').replace(/^(00)?34(?=\d{9}$)/, '');
  return /^[89]2[28]\d{6}$/.test(digits) ? CANARY_TIMEZONE : null;
}

export function isValidTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Nunca lanza: no saber la hora no puede impedir una activación ya cobrada. */
export async function resolveClientTimezone(
  prisma: PrismaClient,
  params: { clientId: string; clientProductId?: string | null },
): Promise<string> {
  try {
    const steps = await prisma.chatbotConfigStep.findMany({
      where: { clientId: params.clientId, productCode: 'chatbot', stepKey: '5' },
      orderBy: { updatedAt: 'desc' },
      select: { clientProductId: true, payload: true },
    });
    // Primero su propio chatbot; si no lo tiene, el de otro negocio del cliente.
    const own = steps.filter((s) => s.clientProductId === params.clientProductId);
    for (const step of [...own, ...steps]) {
      const timezone = (step.payload as { timezone?: unknown } | null)?.timezone;
      if (isValidTimezone(timezone)) return timezone;
    }

    const websites = await prisma.clientWebsite.findMany({
      where: { clientId: params.clientId },
      orderBy: { updatedAt: 'desc' },
      select: { address: true, city: true, phone: true },
    });
    for (const site of websites) {
      const timezone = timezoneFromPlace(site);
      if (timezone) return timezone;
    }
  } catch (err) {
    logError('client_timezone.resolve_failed', err, { clientId: params.clientId }, 'warn');
  }
  return DEFAULT_CLIENT_TIMEZONE;
}

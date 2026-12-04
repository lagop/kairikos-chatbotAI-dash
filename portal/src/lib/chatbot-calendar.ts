import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { logError } from './observability';
import {
  CALENDAR_SCOPES,
  encryptCalendarRefreshToken,
  revokeCalendarToken,
  type StoredCalendarToken,
} from './google-calendar';

// =============================================================================
// Citas, fase A (04/12/2026) — la agenda conectada de UN chatbot y sus ajustes.
// Plan en docs/plan-citas-chatbot.md; el turno del bot está en
// chatbot-bookings.ts y chatbot-conversation.ts.
//
// Tres puertas, las tres cerradas por defecto, y el bot solo usa la agenda si
// están abiertas a la vez:
//   1. la tarifa: Product.features.calendarBooking === true (solo Premium);
//   2. una conexión con Google en buen estado (status 'active');
//   3. el interruptor del negocio (`enabled`), que nace apagado: conectar no
//      basta, primero revisa duración y antelación.
// Además, el chatbot tiene que tener horario y zona horaria (paso 5): sin
// ellos no hay forma de saber qué es un hueco, y el bot sigue como siempre.
//
// Nada de esto lanza hacia el turno del bot: si algo falla, el bot responde
// exactamente como antes de que existiera la agenda.
// =============================================================================

const CHATBOT_PRODUCT_CODE = 'chatbot';

/** Solo un `true` literal abre la puerta. Ni `"true"` ni `1`. */
export function isCalendarBookingInPlan(features: Prisma.JsonValue | null | undefined): boolean {
  if (!features || typeof features !== 'object' || Array.isArray(features)) return false;
  return (features as Record<string, unknown>).calendarBooking === true;
}

// Límites de los ajustes. Holgados, pero con techo: un horizonte de un año
// es una consulta enorme a Google en cada turno, y una duración de 0 minutos
// no es una cita.
export const CALENDAR_SETTINGS_LIMITS = {
  defaultDurationMinutes: { min: 5, max: 480 },
  leadMinutes: { min: 0, max: 7 * 24 * 60 },
  bufferMinutes: { min: 0, max: 240 },
  horizonDays: { min: 1, max: 60 },
} as const;

export interface CalendarSettings {
  enabled: boolean;
  calendarId: string;
  calendarName: string | null;
  defaultDurationMinutes: number;
  leadMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
}

export interface CalendarForBot extends StoredCalendarToken {
  connectionId: string;
  clientProductId: string;
  clientId: string;
  calendarId: string;
  defaultDurationMinutes: number;
  leadMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
}

/**
 * La agenda que puede usar ESTE chatbot en este turno, o null. Nunca lanza.
 * Se lee en cada turno a propósito (como el enlace de la fase 0): apagar el
 * interruptor o desconectar surte efecto en el siguiente mensaje.
 */
export async function loadCalendarForBot(prisma: PrismaClient, clientProductId: string): Promise<CalendarForBot | null> {
  try {
    const row = await prisma.chatbotCalendarConnection.findUnique({
      where: { clientProductId },
      include: {
        clientProduct: { select: { status: true, product: { select: { code: true, features: true } } } },
      },
    });
    if (!row || !row.enabled || row.status !== 'active') return null;
    const cp = row.clientProduct;
    if (cp.status !== 'active' || cp.product.code !== CHATBOT_PRODUCT_CODE) return null;
    if (!isCalendarBookingInPlan(cp.product.features)) return null;
    return {
      connectionId: row.id,
      clientProductId: row.clientProductId,
      clientId: row.clientId,
      calendarId: row.calendarId,
      defaultDurationMinutes: row.defaultDurationMinutes,
      leadMinutes: row.leadMinutes,
      bufferMinutes: row.bufferMinutes,
      horizonDays: row.horizonDays,
      refreshTokenCiphertext: row.refreshTokenCiphertext,
      refreshTokenIv: row.refreshTokenIv,
      refreshTokenTag: row.refreshTokenTag,
    };
  } catch (err) {
    logError('chatbot_calendar.load_failed', err, { clientProductId }, 'warn');
    return null;
  }
}

/** Google dijo invalid_grant: el negocio quitó el acceso o el token de modo
 *  prueba caducó. El bot deja de usar la agenda (status 'error') y el paso 12
 *  pide volver a conectar. Nunca lanza. */
export async function markCalendarTokenRejected(
  prisma: PrismaClient,
  connection: { connectionId: string; clientProductId: string; clientId: string },
): Promise<void> {
  try {
    await prisma.$transaction([
      prisma.chatbotCalendarConnection.update({
        where: { id: connection.connectionId },
        data: { status: 'error', lastError: 'invalid_grant' },
      }),
      prisma.chatbotCalendarAudit.create({
        data: {
          clientProductId: connection.clientProductId,
          clientId: connection.clientId,
          action: 'token_rejected',
          actorId: 'system',
        },
      }),
    ]);
  } catch (err) {
    logError('chatbot_calendar.mark_rejected_failed', err, { connectionId: connection.connectionId }, 'warn');
  }
}

// ---------------------------------------------------------------------------
// Lo que ve y guarda el negocio (paso 12)
// ---------------------------------------------------------------------------

export interface CalendarPanelState {
  /** La tarifa lo incluye. Sin esto, el paso 12 no enseña la agenda. */
  allowed: boolean;
  connection: null | (CalendarSettings & {
    status: string;
    googleAccountEmail: string | null;
    connectedAt: string;
  });
}

/** Para pintar el paso 12. Nunca lanza: ante un fallo, «no incluido». */
export async function getCalendarPanelState(prisma: PrismaClient, clientProductId: string): Promise<CalendarPanelState> {
  try {
    const cp = await prisma.clientProduct.findUnique({
      where: { id: clientProductId },
      select: {
        status: true,
        product: { select: { code: true, features: true } },
        chatbotCalendarConnection: true,
      },
    });
    if (!cp || cp.product.code !== CHATBOT_PRODUCT_CODE || !isCalendarBookingInPlan(cp.product.features)) {
      return { allowed: false, connection: null };
    }
    const row = cp.chatbotCalendarConnection;
    return {
      allowed: true,
      connection: row
        ? {
            enabled: row.enabled,
            calendarId: row.calendarId,
            calendarName: row.calendarName,
            defaultDurationMinutes: row.defaultDurationMinutes,
            leadMinutes: row.leadMinutes,
            bufferMinutes: row.bufferMinutes,
            horizonDays: row.horizonDays,
            status: row.status,
            googleAccountEmail: row.googleAccountEmail,
            connectedAt: row.connectedAt.toISOString(),
          }
        : null,
    };
  } catch (err) {
    logError('chatbot_calendar.panel_state_failed', err, { clientProductId }, 'warn');
    return { allowed: false, connection: null };
  }
}

/** Al volver de Google. Reconectar sobre una conexión existente conserva los
 *  ajustes del negocio (y el interruptor) y solo cambia el token. */
export async function saveCalendarConnection(
  prisma: PrismaClient,
  input: {
    clientId: string;
    clientProductId: string;
    refreshToken: string;
    scopes: string[];
    calendarId: string;
    calendarName: string | null;
    googleAccountEmail: string | null;
  },
): Promise<void> {
  const encrypted = encryptCalendarRefreshToken(input.refreshToken);
  const token = {
    refreshTokenCiphertext: encrypted.ciphertext,
    refreshTokenIv: encrypted.iv,
    refreshTokenTag: encrypted.tag,
  };
  await prisma.$transaction(async (tx) => {
    const existing = await tx.chatbotCalendarConnection.findUnique({
      where: { clientProductId: input.clientProductId },
      select: { id: true, calendarId: true },
    });
    await tx.chatbotCalendarConnection.upsert({
      where: { clientProductId: input.clientProductId },
      create: {
        clientProductId: input.clientProductId,
        clientId: input.clientId,
        calendarId: input.calendarId,
        calendarName: input.calendarName,
        googleAccountEmail: input.googleAccountEmail,
        scopes: input.scopes,
        ...token,
      },
      update: {
        ...token,
        scopes: input.scopes,
        status: 'active',
        lastError: null,
        googleAccountEmail: input.googleAccountEmail,
      },
    });
    await tx.chatbotCalendarAudit.create({
      data: {
        clientProductId: input.clientProductId,
        clientId: input.clientId,
        action: 'connected',
        // Metadatos, nunca el token: ver «Nunca metas un secreto en la auditoría».
        after: {
          googleAccountEmail: input.googleAccountEmail,
          calendarId: existing?.calendarId ?? input.calendarId,
          scopes: input.scopes.filter((s) => (CALENDAR_SCOPES as readonly string[]).includes(s)),
          reconnected: Boolean(existing),
        },
        actorId: `client:${input.clientId}`,
      },
    });
  });
}

export type SaveCalendarSettingsInput = Partial<CalendarSettings>;

export type SaveCalendarSettingsResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: 'not_connected' | 'invalid' };

function clampOk(value: number | undefined, limits: { min: number; max: number }): boolean {
  return value === undefined || (Number.isInteger(value) && value >= limits.min && value <= limits.max);
}

/** Pura: ¿son válidos estos ajustes? (La ruta ya valida con Zod; esto es la
 *  misma regla en el lib, para que ningún otro llamante se la salte.) */
export function validCalendarSettings(input: SaveCalendarSettingsInput): boolean {
  const L = CALENDAR_SETTINGS_LIMITS;
  if (input.calendarId !== undefined && (typeof input.calendarId !== 'string' || !input.calendarId || input.calendarId.length > 300)) {
    return false;
  }
  if (input.calendarName !== undefined && input.calendarName !== null && input.calendarName.length > 300) return false;
  return (
    clampOk(input.defaultDurationMinutes, L.defaultDurationMinutes) &&
    clampOk(input.leadMinutes, L.leadMinutes) &&
    clampOk(input.bufferMinutes, L.bufferMinutes) &&
    clampOk(input.horizonDays, L.horizonDays)
  );
}

const SETTING_KEYS = [
  'enabled',
  'calendarId',
  'calendarName',
  'defaultDurationMinutes',
  'leadMinutes',
  'bufferMinutes',
  'horizonDays',
] as const;

export async function saveCalendarSettings(
  prisma: PrismaClient,
  input: { clientId: string; clientProductId: string; settings: SaveCalendarSettingsInput },
): Promise<SaveCalendarSettingsResult> {
  if (!validCalendarSettings(input.settings)) return { ok: false, error: 'invalid' };
  return prisma.$transaction(async (tx) => {
    const row = await tx.chatbotCalendarConnection.findUnique({ where: { clientProductId: input.clientProductId } });
    if (!row || row.clientId !== input.clientId) return { ok: false as const, error: 'not_connected' as const };

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const data: Record<string, unknown> = {};
    for (const key of SETTING_KEYS) {
      const value = input.settings[key];
      if (value === undefined || value === row[key]) continue;
      before[key] = row[key];
      after[key] = value;
      data[key] = value;
    }
    if (Object.keys(data).length === 0) return { ok: true as const, changed: false };

    await tx.chatbotCalendarConnection.update({ where: { id: row.id }, data });
    await tx.chatbotCalendarAudit.create({
      data: {
        clientProductId: input.clientProductId,
        clientId: input.clientId,
        action: 'settings_changed',
        before: before as Prisma.InputJsonValue,
        after: after as Prisma.InputJsonValue,
        actorId: `client:${input.clientId}`,
      },
    });
    return { ok: true as const, changed: true };
  });
}

/** Quita la conexión: revoca el token en Google (si puede) y borra la fila.
 *  Las solicitudes ya creadas se quedan, y sus eventos siguen en el
 *  calendario del negocio, que es suyo. */
export async function disconnectCalendar(
  prisma: PrismaClient,
  input: { clientId: string; clientProductId: string },
): Promise<{ ok: boolean }> {
  const row = await prisma.chatbotCalendarConnection.findUnique({ where: { clientProductId: input.clientProductId } });
  if (!row || row.clientId !== input.clientId) return { ok: false };
  // Antes de borrar, y sin esperar a que salga bien: si Google no contesta,
  // el token se queda sin usar y el negocio puede quitar el acceso desde su
  // cuenta de Google.
  const revoked = await revokeCalendarToken({
    ciphertext: Buffer.from(row.refreshTokenCiphertext),
    iv: Buffer.from(row.refreshTokenIv),
    tag: Buffer.from(row.refreshTokenTag),
  });
  await prisma.$transaction([
    prisma.chatbotCalendarConnection.delete({ where: { id: row.id } }),
    prisma.chatbotCalendarAudit.create({
      data: {
        clientProductId: input.clientProductId,
        clientId: input.clientId,
        action: 'disconnected',
        before: { googleAccountEmail: row.googleAccountEmail, calendarId: row.calendarId, enabled: row.enabled },
        after: { revokedAtGoogle: revoked },
        actorId: `client:${input.clientId}`,
      },
    }),
  ]);
  return { ok: true };
}

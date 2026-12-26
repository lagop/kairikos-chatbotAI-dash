import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { requirePortalChatbotInstance } from '@/lib/portal-chatbot-instance';
import {
  BOOKING_MODES,
  CALENDAR_SETTINGS_LIMITS as L,
  REMINDER_HOURS_OPTIONS,
  disconnectCalendar,
  getCalendarAccess,
  getCalendarPanelState,
  saveCalendarSettings,
} from '@/lib/chatbot-calendar';
import { calendarOAuthAvailability, calendarProvider } from '@/lib/calendar-provider';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Citas, fase A (04/12/2026) — /api/portal/chatbot/calendar
//
//   GET    estado del paso 12 (y, con conexión, los calendarios elegibles)
//   PATCH  ajustes: calendario, duración, antelación, margen, horizonte,
//          modo (solicitud | directa, fase B) e interruptor
//   DELETE desconectar (revoca en Google si puede y borra el token)
//
// Del propio negocio, sin revisión de operador (igual que el enlace de la
// fase 0). Todo se audita en chatbot_calendar_audit. Ver lib/chatbot-calendar.ts.
// =============================================================================

const int = (limits: { min: number; max: number }) => z.number().int().min(limits.min).max(limits.max);

const PatchSchema = z
  .object({
    enabled: z.boolean(),
    calendarId: z.string().trim().min(1).max(300),
    calendarName: z.string().trim().max(300).nullable(),
    defaultDurationMinutes: int(L.defaultDurationMinutes),
    leadMinutes: int(L.leadMinutes),
    bufferMinutes: int(L.bufferMinutes),
    horizonDays: int(L.horizonDays),
    bookingMode: z.enum(BOOKING_MODES),
    reminderHours: z
      .number()
      .int()
      .refine((h) => (REMINDER_HOURS_OPTIONS as readonly number[]).includes(h))
      .nullable(),
  })
  .partial()
  .strict();

export async function GET(req: NextRequest) {
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  const auth = await requirePortalChatbotInstance(req.nextUrl.searchParams.get('clientProductId'));
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const [panel, oauthConfigured] = await Promise.all([
    getCalendarPanelState(prisma, auth.clientProductId),
    calendarOAuthAvailability(),
  ]);

  // Los calendarios, solo con una conexión sana: con un token rechazado,
  // pedirlos sería otro error más que enseñar.
  let calendars: Array<{ id: string; name: string; primary: boolean }> | null = null;
  if (panel.connection?.status === 'active') {
    const row = await prisma.chatbotCalendarConnection.findUnique({ where: { clientProductId: auth.clientProductId } });
    if (row) {
      const token = await getCalendarAccess(prisma, { ...row, connectionId: row.id });
      if (token.ok) {
        const list = await calendarProvider(row.provider).listWritableCalendars(token.accessToken);
        if (list.ok) calendars = list.calendars.map(({ id, name, primary }) => ({ id, name, primary }));
      }
    }
  }
  return NextResponse.json({ ...panel, oauthConfigured, calendars });
}

export async function PATCH(req: NextRequest) {
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  const auth = await requirePortalChatbotInstance(req.nextUrl.searchParams.get('clientProductId'));
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = PatchSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });

  const panel = await getCalendarPanelState(prisma, auth.clientProductId);
  if (!panel.connection) return NextResponse.json({ error: 'not_connected' }, { status: 409 });
  // Encender exige tarifa y una conexión sana; apagar se deja siempre (quien
  // bajó de tarifa tiene que poder apagarla).
  if (body.data.enabled === true) {
    if (!panel.allowed) return NextResponse.json({ error: 'not_in_plan' }, { status: 403 });
    if (panel.connection.status !== 'active') return NextResponse.json({ error: 'reconnect_required' }, { status: 409 });
  }

  try {
    const result = await saveCalendarSettings(prisma, {
      clientId: auth.clientId,
      clientProductId: auth.clientProductId,
      settings: body.data,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.error === 'invalid' ? 400 : 409 });
    }
    return NextResponse.json({ ok: true, changed: result.changed });
  } catch (err) {
    logError('portal.chatbot_calendar.settings_failed', err, { clientProductId: auth.clientProductId });
    return NextResponse.json({ error: 'save_failed' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  const auth = await requirePortalChatbotInstance(req.nextUrl.searchParams.get('clientProductId'));
  if (!auth) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const result = await disconnectCalendar(prisma, auth);
    if (!result.ok) return NextResponse.json({ error: 'not_connected' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    logError('portal.chatbot_calendar.disconnect_failed', err, { clientProductId: auth.clientProductId });
    return NextResponse.json({ error: 'disconnect_failed' }, { status: 500 });
  }
}

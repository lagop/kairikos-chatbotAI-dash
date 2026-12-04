import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';
import { ensureBookingTemplatesSubmitted, sendDueBookingReminders } from '@/lib/chatbot-booking-notices';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Citas, fase C (04/12/2026) — GET /api/cron/chatbot-bookings-tick
 *
 * Dos trabajos, cada uno en su try para que el fallo de uno no se lleve el
 * otro:
 *   - someter a Meta las plantillas de aviso de cita en los WhatsApp de los
 *     chatbots con la agenda encendida (ensureBookingTemplatesSubmitted);
 *   - mandar los recordatorios que tocan (sendDueBookingReminders).
 *
 * Idempotente: el scheduler la llama cada 5 minutos y la lógica de «¿toca
 * ya?» es reminderDecision (chatbot-booking-notices.ts), no la cadencia.
 * Añadida a scripts/scheduler.sh en el mismo commit: sin eso no correría
 * nunca (trampa nº 1 de CLAUDE.md).
 */
export async function GET(req: NextRequest) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }

  const now = new Date();
  const out: Record<string, unknown> = {};
  try {
    out.templates = await ensureBookingTemplatesSubmitted(prisma, { now });
  } catch (err) {
    logError('cron.chatbot_bookings_tick.templates_failed', err);
    out.templates = { error: 'failed' };
  }
  try {
    out.reminders = await sendDueBookingReminders(prisma, { now });
  } catch (err) {
    logError('cron.chatbot_bookings_tick.reminders_failed', err);
    out.reminders = { error: 'failed' };
  }
  return NextResponse.json(out);
}

import { prisma } from '@/lib/prisma';
import { cronRoute } from '@/lib/cron-route';
import { dueEvery } from '@/lib/tick-cadence';
import { ensureBookingTemplatesSubmitted, sendDueBookingReminders } from '@/lib/chatbot-booking-notices';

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
 * Idempotente: el scheduler la llama cada minuto y la lógica de «¿toca
 * ya?» es reminderDecision (chatbot-booking-notices.ts), no la cadencia.
 * Añadida a scripts/scheduler.sh en el mismo commit: sin eso no correría
 * nunca (trampa nº 1 de CLAUDE.md).
 */
export const GET = cronRoute('chatbot-bookings-tick', async (cron) => {
  const now = new Date();
  const out: Record<string, unknown> = {};
  // Los recordatorios, cada minuto; someter plantillas a Meta, cada cinco: hay
  // un límite de creación y la que falla se reintentaría cinco veces más.
  try {
    if (dueEvery('booking-templates', 5)) out.templates = await ensureBookingTemplatesSubmitted(prisma, { now });
  } catch (err) {
    cron.fail('templates', err);
    out.templates = { error: 'failed' };
  }
  try {
    out.reminders = await sendDueBookingReminders(prisma, { now });
  } catch (err) {
    cron.fail('reminders', err);
    out.reminders = { error: 'failed' };
  }
  return out;
});

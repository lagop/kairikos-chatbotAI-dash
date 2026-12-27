import { prisma } from '@/lib/prisma';
import { sweepPendingTranscriptions } from '@/lib/recall-transcription';
import { purgeExpiredRecordings } from '@/lib/recall-retention';
import { notifyStuckOnboardings } from '@/lib/recall-stuck-alerts';
import { sweepPendingNotifications, sweepDueCallbackReminders } from '@/lib/recall-messaging';
import { sendDailyDigests, sweepReviewReminders } from '@/lib/recall-reviews';
import { sendMonthlyReports, rollUpUsage } from '@/lib/recall-reports';
import { syncTemplateStatuses, warnExpiringTokens } from '@/lib/whatsapp-health';
import { advanceSubscriptionsWithApprovedTemplates, ensureRecallTemplatesSubmitted } from '@/lib/recall-templates';
import { sweepDueNumberAssignments } from '@/lib/recall-numbers';
import { resolveActiveTwilioCredentials } from '@/lib/twilio-credentials';
import { dueEvery } from '@/lib/tick-cadence';
import { cronRoute } from '@/lib/cron-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * GET /api/cron/recall-tick
 *
 * The single endpoint the `scheduler` container calls. Everything the
 * 'recall' product needs to happen on a schedule is dispatched from here.
 *
 * ONE endpoint rather than one per job, deliberately: the alternative is
 * a crontab with an entry per job, which means scheduling logic lives in
 * a shell file nobody can unit-test and everybody forgets to update when
 * a job is added. Here the caller is dumb — it ticks — and the
 * application decides what that tick implies, in TypeScript, under test.
 *
 * Every job must therefore be safe to call MORE OFTEN than its work
 * actually needs, because that is exactly what will happen. Each one
 * re-checks its own due-ness (the isDigestDue pattern from
 * conversation-digest.ts), so a coarse or missed tick delays work rather
 * than skipping it.
 *
 * Same auth as the three cron routes that predate this one:
 * `Authorization: Bearer <CRON_SECRET>`, failing closed when unset.
 *
 * Jobs run sequentially and each is isolated: one failing job reports its
 * error and the rest still run. A 200 with a `failed` entry is the normal
 * way a job reports trouble — the response is telemetry the scheduler
 * logs, not a control signal. (Since 26/12/2026 a failed job also emails the
 * operator, once a day: lib/cron-alerts.ts.)
 *
 * 26/12/2026 — se llama cada minuto y no cada cinco (scripts/scheduler.sh), por
 * los avisos. Lo que no tiene a nadie esperando va detrás de dueEvery y sigue
 * yendo cada cinco: a cada minuto serían cinco veces más llamadas a Meta y a
 * Twilio para el mismo resultado.
 */

type JobOutcome = { ok: true; result: unknown } | { ok: false; error: string };

export const GET = cronRoute('recall-tick', async (cron) => {
  const twilioAuth = await resolveActiveTwilioCredentials();

  const jobs: Record<string, JobOutcome | { skipped: string }> = {};

  const housekeeping = dueEvery('recall-housekeeping', 5);

  // 1. Retention. First on purpose: it is the one job with a legal
  //    deadline attached, and a tick that runs out of time should have
  //    spent it here rather than on a transcription backlog.
  if (housekeeping) {
    jobs.purgeRecordings = twilioAuth
      ? await cron.task('purgeRecordings', () => purgeExpiredRecordings(prisma, twilioAuth))
      : { skipped: 'twilio_not_configured' };
  }

  // 2. Catch up anything the inline transcription path missed because
  //    Whisper was down or slow when the recording landed.
  jobs.transcriptions = await cron.task('transcriptions', () =>
    sweepPendingTranscriptions(prisma, twilioAuth ? { auth: twilioAuth } : {}),
  );

  // 3. The outbound messages a missed call owes: one to the person who
  //    rang and one to the owner. This is the job the product is sold
  //    on, and the reason the tick cadence matters — the caller message
  //    waits 90 seconds deliberately, so "due" is a query answered here
  //    rather than a timer that would not survive a restart.
  jobs.notifications = await cron.task('notifications', () => sweepPendingNotifications(prisma));

  // 3b. Fase 3 — el recordatorio de las devoluciones que el propio cliente
  //     eligió. Va aquí y no en otro cron porque es el único trabajo del
  //     producto con hora fijada por un tercero: si el tick no corre, la
  //     hora pasa y el aviso ya no sirve. Su ventana de gracia es lo que
  //     acota los reintentos — ver sweepDueCallbackReminders.
  jobs.callbackReminders = await cron.task('callbackReminders', () => sweepDueCallbackReminders(prisma));

  if (!housekeeping) return { ok: true, jobs };

  // 4. The review half. The digest closes the owner's day and the
  //    reminder chases a link nobody opened; both re-check their own
  //    due-ness, so a coarse or missed tick delays them rather than
  //    skipping them.
  jobs.dailyDigests = await cron.task('dailyDigests', () => sendDailyDigests(prisma));
  jobs.reviewReminders = await cron.task('reviewReminders', () => sweepReviewReminders(prisma));

  // 5. The monthly report is what stops a client cancelling in month
  //    two: recovered calls are invisible by nature, so nothing tells
  //    him it worked unless we do. The roll-up beside it is not billing
  //    — the pack is flat rate — but the early warning that one client
  //    has stopped consuming like the others.
  jobs.monthlyReports = await cron.task('monthlyReports', () => sendMonthlyReports(prisma));
  jobs.usageRollup = await cron.task('usageRollup', () => rollUpUsage(prisma));

  // 6. Push stalled altas at an operator. Deduped per (client, day) by
  //    operator-notify, so running this every tick is safe.
  jobs.stuckAlerts = await cron.task('stuckAlerts', () => notifyStuckOnboardings(prisma));

  // 6b. Fase 6 — "asignar número virtual" era pura mecánica: el primer
  //     número libre por orden de aprovisionamiento, con
  //     compare-and-swap contra la carrera entre dos operadores. Nadie
  //     decidía nada, así que ya no hace falta que nadie lo pulse. Va
  //     ANTES de templateSync/templateApproval a propósito: una
  //     suscripción que consigue número en este mismo tick puede llegar
  //     a templates_approved en el mismo tick también, si sus plantillas
  //     ya estaban aprobadas esperando el número.
  jobs.numberAssignment = await cron.task('numberAssignment', () => sweepDueNumberAssignments(prisma));

  // 7. Meta changes state without telling us. A token that dies at 60
  //    days and a template Meta paused for quality both fail silently —
  //    the product keeps looking fine until a client's messages stop
  //    arriving. These two jobs are how that gets noticed in advance.
  jobs.tokenExpiry = await cron.task('tokenExpiry', () => warnExpiringTokens(prisma));
  jobs.templateSync = await cron.task('templateSync', () => syncTemplateStatuses(prisma));
  // Fase 0 bis — envía a Meta las plantillas que le falten a negocios YA
  // conectados (p. ej. las _v2 con aviso de oposición). Después del sync y
  // no antes: así compara contra lo que Meta tiene de verdad ahora mismo, y
  // no reenvía algo que ya existe pero aún no estaba en el espejo.
  jobs.templateSubmission = await cron.task('templateSubmission', () => ensureRecallTemplatesSubmitted(prisma));
  // Reads what templateSync just wrote — must run after it, same tick,
  // so a client whose last template got approved this very minute
  // advances immediately rather than waiting for the next one.
  jobs.templateApproval = await cron.task('templateApproval', () => advanceSubscriptionsWithApprovedTemplates(prisma));

  return { ok: true, jobs };
});

import 'server-only';
import { prisma } from './prisma';
import { logError } from './observability';
import {
  escapeOperatorHtml,
  operatorEmailShell,
  parseKindsAllowlist,
  sendOperatorNotification,
  utcDayKey,
} from './operator-notify';
import { getOperatorAlertRecipients } from './operator-alert-settings';

// =============================================================================
// 26/12/2026 — un cron que falla se lo dice a alguien.
//
// Hasta hoy un trabajo caído dejaba una línea en `docker logs` y nada más. Los
// fallos que ha tenido este repo (el correo que nunca salió, el disco lleno, el
// webhook de n8n apagado una semana) se parecen en eso: había rastro y nadie lo
// miraba.
//
// UN correo por cron y día. Los ticks corren cada uno o cinco minutos, así que
// sin ese freno un fallo serían cientos de correos. La marca es una fila de
// OperatorNotification con stepId `cron:<nombre>`: esa tabla ya tiene un índice
// único parcial (stepId, kind, day), así que dos pasadas a la vez tampoco lo
// mandan dos veces. Si el correo no sale, la marca se quita.
//
// NUNCA LANZA: se llama desde un camino que ya está fallando.
// =============================================================================

export interface CronFailure {
  /** Qué parte del cron ha fallado; 'tick' si ha sido entero. */
  task: string;
  error: unknown;
}

/** Con la base caída no hay dónde apuntar la marca, y fallan los 26 a la vez.
 *  Un solo correo al día para todos, recordado en el proceso. */
let databaseDownAlertedOn: string | null = null;

/** El motivo, corto. Los errores de Prisma traen dentro la consulta entera; lo
 *  que ha pasado va en la última línea. */
export function describeCronError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const lines = message.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? 'sin detalle').slice(0, 300);
}

export function renderCronFailed(cron: string, failures: readonly CronFailure[]) {
  const items = failures.map((f) => `${f.task}: ${describeCronError(f.error)}`);
  const closing =
    'El scheduler lo sigue intentando solo. Si mañana vuelve a fallar, llegará otro correo; hoy no llegan más de este.';
  return {
    subject: `[Kairikos] Falla una tarea automática: ${cron}`,
    text: ['Hola,', '', `La tarea automática "${cron}" ha fallado:`, ...items.map((i) => `· ${i}`), '', closing, 'Detalle: docker logs kairikos-portal-app', '', '— Kairikos Ops'].join('\n'),
    html: operatorEmailShell(
      'Falla una tarea automática',
      `<p>La tarea automática <strong>${escapeOperatorHtml(cron)}</strong> ha fallado:</p>
     <ul>${items.map((i) => `<li>${escapeOperatorHtml(i)}</li>`).join('')}</ul>
     <p>${closing}</p>
     <p style="color: #6b7280; font-size: 13px;">Detalle: <code>docker logs kairikos-portal-app</code></p>`,
    ),
  };
}

export type CronAlertOutcome = 'sent' | 'already_alerted' | 'no_recipients' | 'not_sent';

export async function alertCronFailure(
  cron: string,
  failures: readonly CronFailure[],
  now: Date = new Date(),
): Promise<CronAlertOutcome> {
  try {
    if (failures.length === 0) return 'not_sent';
    const allowlist = parseKindsAllowlist(process.env.KAIRIKOS_NOTIFY_KINDS);
    if (allowlist && !allowlist.has('cron-failed')) return 'not_sent';
    const to = await getOperatorAlertRecipients();
    if (to.length === 0) return 'no_recipients';

    const day = utcDayKey(now);
    const mail = renderCronFailed(cron, failures);

    let claimId: string | null = null;
    try {
      const row = await prisma.operatorNotification.create({
        data: {
          kind: 'cron-failed',
          day,
          stepId: `cron:${cron}`,
          subject: mail.subject,
          context: JSON.stringify(failures.map((f) => ({ task: f.task, error: describeCronError(f.error) }))),
        },
        select: { id: true },
      });
      claimId = row.id;
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') return 'already_alerted';
      if (databaseDownAlertedOn === day) return 'already_alerted';
      databaseDownAlertedOn = day;
      logError('cron_alerts.claim_failed', err, { cron }, 'warn');
    }

    const sent = await sendOperatorNotification({ kind: 'cron-failed', to, ...mail });
    if (sent.ok && !('skipped' in sent)) return 'sent';

    // Que no salga no gasta el aviso de hoy: la pasada siguiente lo intenta.
    if (claimId) await prisma.operatorNotification.delete({ where: { id: claimId } });
    else databaseDownAlertedOn = null;
    if (!sent.ok) logError('cron_alerts.send_failed', new Error(sent.error), { cron }, 'warn');
    return 'not_sent';
  } catch (err) {
    logError('cron_alerts.failed', err, { cron }, 'warn');
    return 'not_sent';
  }
}

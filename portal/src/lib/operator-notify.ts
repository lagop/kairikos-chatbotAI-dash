// =============================================================================
// KAIA-1061 — operator smart notifications: Resend client + templates.
//
// Owns the Resend SDK wrapper used by POST /api/internal/notify-operator
// and the three notification templates (stuck / execution-failed /
// escalation). The route handler does not call the Resend SDK directly —
// it goes through `sendOperatorNotification` so:
//
//   * The SDK is loaded behind a runtime `require` (see the comment in
//     auth-email.ts) so the Edge runtime bundle does not have to resolve
//     the optional `@react-email/render` peer.
//   * Templates live next to the SDK call, not inlined in the route —
//     makes the next template change a one-file edit.
//   * `null`-safe defaults: the route must not crash if `RESEND_API_KEY`
//     is unset in dev; it logs and returns a typed "skipped" result.
//
// The operator's `Kairikos Ops` from-address is overridable via
// `OPERATOR_NOTIFY_FROM`. In dev with no Resend key, the helper returns
// `{ ok: true, skipped: true, messageId: null }` so the route can still
// persist the dedup row (the operator would otherwise get a flood of
// duplicate alerts when the local dev loop re-fires the same trigger).
// =============================================================================

import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { notifyFromAddress } from './email-sender';
import { portalBaseUrl } from './portal-base-url';

// =============================================================================
// 04/10/2026 — «ya se mandó hoy» para los resúmenes al operador que no son de
// un cliente concreto (la salud de clientes, la lista de llamadas).
//
// sendOperatorNotification NO deduplica: solo envía. El dedupe por
// (cliente, kind, día) vive en la ruta /api/internal/notify-operator, y el
// barrido de salud de clientes creía tenerlo sin pasar por ella. Resultado: con
// un solo cliente en riesgo, el mismo correo habría salido cada 5 minutos (288
// al día). No llegó a pasar porque aún no había ninguno.
//
// Se apunta en OperatorNotification con clientId null. El índice único de esa
// tabla no lo protege (Postgres trata los null como distintos), así que es
// buscar y crear: dos pasadas del scheduler están a 5 minutos, no a la vez.
// =============================================================================

/** Reclama el envío de hoy. true = es tuyo, mándalo; false = ya se mandó. */
export async function claimDailyOperatorDigest(
  prisma: PrismaClient,
  input: { kind: NotificationKind; day: string; subject: string },
): Promise<{ claimed: true; id: string } | { claimed: false }> {
  const existing = await prisma.operatorNotification.findFirst({
    where: { clientId: null, kind: input.kind, day: input.day },
    select: { id: true },
  });
  if (existing) return { claimed: false };
  const row = await prisma.operatorNotification.create({
    data: { kind: input.kind, day: input.day, subject: input.subject },
    select: { id: true },
  });
  return { claimed: true, id: row.id };
}

/** Si el envío falló, suelta la reclamación para que la próxima pasada lo
 *  reintente en vez de dar el día por cubierto. */
export async function releaseDailyOperatorDigest(prisma: PrismaClient, id: string): Promise<void> {
  await prisma.operatorNotification.delete({ where: { id } }).catch(() => {});
}

const FROM_ADDRESS = notifyFromAddress();

// KAIA-1177 (KAIA-1172 / AU-2): the two review-overdue kinds extend the
// original three. They share the same Resend dispatch path and the same
// (clientId, kind, day) dedup but render a different template and add the
// CEO email to the recipient list at escalation severity.
//
// WP-11: 'help-request' (POST /api/portal/operator) and 'go-live-ready'
// (handleGoLiveReady in onboarding-actions.ts) both already called
// sendOperatorNotification with these kinds via a `@ts-expect-error` —
// this is that debt paid off, not new behavior.
export type NotificationKind =
  | 'stuck'
  | 'execution-failed'
  | 'escalation'
  | 'review-overdue-warning'
  | 'review-overdue-escalation'
  | 'help-request'
  | 'go-live-ready'
  // WP-XX (Fase 11) — a recall client whose consumption stopped
  // resembling the others. Its own kind rather than reusing 'stuck',
  // because the dedup key is (clientId, kind, day): sharing a kind
  // would let one alert silence the other for that client that day.
  | 'usage-spike'
  // 2026-09-15 — Meta invalidó el token de un negocio. Ver
  // renderConnectionLost.
  | 'connection-lost'
  // A8/A6 (24/09/2026) — el barrido de salud de clientes: quién está a punto
  // de irse y a quién conviene ofrecerle algo. Kind propio y no 'stuck'
  // porque el dedupe es por (cliente, kind, día) y compartir kind haría que
  // un aviso silenciara al otro ese día.
  | 'churn-risk'
  // 04/10/2026 — la lista diaria de prospectos a los que llamar
  // (lib/daily-call-list.ts).
  | 'daily-call-list'
  // 09/11/2026 — alguien ha pedido un presupuesto de Web Premium.
  | 'premium-quote'
  // 25/11/2026 — un paso 10 del chat pide guardar las conversaciones menos
  // de 30 días y no se aplica (lib/chat-retention.ts).
  | 'chat-retention-short'
  // 26/11/2026 — la baja automática de los datos de un cliente se ha parado
  // en algo que el cron no resuelve solo (lib/client-data-exit-auto.ts).
  | 'client-data-exit'
  | 'email-undelivered'
  // 26/12/2026 — una tarea automática ha fallado (lib/cron-alerts.ts).
  | 'cron-failed'
  // 29/12/2026 — alguien quiere que le avisemos de un lanzamiento (lib/launch.ts).
  | 'launch-interest';

export const ALLOWED_KINDS: ReadonlySet<NotificationKind> = new Set([
  'stuck',
  'execution-failed',
  'escalation',
  'review-overdue-warning',
  'review-overdue-escalation',
  'help-request',
  'go-live-ready',
  'usage-spike',
  'connection-lost',
  'churn-risk',
  'daily-call-list',
  'premium-quote',
  'chat-retention-short',
  'client-data-exit',
  'email-undelivered',
  'cron-failed',
  'launch-interest',
]);

// Severity → NotificationKind. Used by review-overdue/fire so the route
// can pass the kind as a string for dedup without carrying the
// 'review-overdue-' prefix through the request body.
export type ReviewOverdueSeverity = 'warning' | 'escalation';
export function reviewOverdueKind(severity: ReviewOverdueSeverity): NotificationKind {
  return severity === 'escalation'
    ? 'review-overdue-escalation'
    : 'review-overdue-warning';
}

export interface OperatorRecipient {
  email: string;
  // Resolved client display name for template personalization. Optional —
  // the route falls back to the clientId when missing.
  clientName?: string | null;
}

export interface SendOperatorNotificationInput {
  kind: NotificationKind;
  to: OperatorRecipient[];
  subject: string;
  text: string;
  html: string;
}

export type SendOperatorNotificationResult =
  | { ok: true; messageId: string }
  | { ok: true; skipped: true; messageId: null; reason: 'no_api_key' | 'no_recipients' }
  | { ok: false; error: string };

/**
 * Send an email to the operator recipients via Resend. Returns a typed
 * result so the caller can persist the right `resendMessageId` and
 * `OperatorNotification` row.
 *
 * The function never throws — Resend errors are mapped to
 * `{ ok: false, error }` so the route can decide whether to alert.
 */
export async function sendOperatorNotification(
  input: SendOperatorNotificationInput,
): Promise<SendOperatorNotificationResult> {
  if (input.to.length === 0) {
    return { ok: true, skipped: true, messageId: null, reason: 'no_recipients' };
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    // Dev path. The route still dedupes and persists a row, but the
    // Resend message id is null.
    return { ok: true, skipped: true, messageId: null, reason: 'no_api_key' };
  }

  // Same dynamic-require trick as auth-email.ts to keep the SDK out of
  // the Edge bundle. Webpack's static analyser can't follow the computed
  // specifier, so it leaves the import as a runtime resolution.
  const { Resend } = await import('resend');
  const resend = new Resend(apiKey);

  try {
    const result = await resend.emails.send({
      from: FROM_ADDRESS,
      to: input.to.map((r) => r.email),
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    if (result.error) {
      return { ok: false, error: result.error.message };
    }
    const messageId = result.data?.id ?? null;
    return { ok: true, messageId: messageId ?? 'unknown' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    return { ok: false, error: message };
  }
}

// =============================================================================
// Templates
// =============================================================================

export interface StuckContext {
  clientId: string;
  clientName: string;
  milestone: string; // e.g. "T+3"
  hoursSince: number;
  portalUrl?: string;
}

export interface UsageSpikeContext {
  clientId: string;
  clientName: string;
  localMonth: string; // 'YYYY-MM' in the client's own timezone
  minutes: number;
  expectedMinutes: number;
  calls: number;
  portalUrl?: string;
}

export interface ExecutionFailedContext {
  clientId?: string | null;
  clientName?: string | null;
  executionId: string;
  workflowName: string;
  error: string;
  portalUrl?: string;
}

export interface EscalationContext {
  clientId: string;
  clientName: string;
  reason: string;
  status?: string | null;
  portalUrl?: string;
}

// KAIA-1177 (KAIA-1172 / AU-2) — review-overdue notification context.
// The wizard step sits in `submitted` (or `needs_revision` with a client
// response) past the 24h hábiles SLA. `businessHoursElapsed` is the
// authoritative number — the route computed it server-side in the
// operator's timezone so the operator sees the same figure here that
// the scan route returned. `ceoCopied` is true when this notification
// was also sent to the CEO (escalation severity only).
export interface ReviewOverdueContext {
  clientId: string;
  clientName: string;
  stepKey: string;
  stepVersion: number;
  stepStatus: string;
  businessHoursElapsed: number;
  severity: ReviewOverdueSeverity;
  ceoCopied: boolean;
  portalUrl?: string;
}

const PORTAL_BASE_URL = portalBaseUrl();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function portalLink(href: string | undefined, label: string): string {
  const url = escapeHtml(href ?? `${PORTAL_BASE_URL}/admin/operator`);
  return `<a href="${url}" style="color: #111827;">${escapeHtml(label)}</a>`;
}

function renderShell(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="es">
  <body style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #111;">
    <div style="border-bottom: 1px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 20px;">
      <p style="margin: 0; font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #6b7280;">Kairikos Ops</p>
      <h1 style="margin: 4px 0 0; font-size: 20px;">${escapeHtml(title)}</h1>
    </div>
    ${bodyHtml}
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 28px 0;" />
    <p style="font-size: 12px; color: #6b7280;">
      Esta alerta la envía el portal automáticamente. Solo recibirás otra si la situación cambia o si vuelven a pasar 24h.
    </p>
  </body>
</html>`;
}

/** El mismo marco y el mismo escapado, para los avisos que se escriben fuera de
 *  este archivo (cron-alerts.ts). */
export { renderShell as operatorEmailShell, escapeHtml as escapeOperatorHtml };

// ----- stuck ----------------------------------------------------------------

export function renderStuck(ctx: StuckContext): { subject: string; text: string; html: string } {
  const subject = `[Kairikos] Cliente atascado: ${ctx.clientName} (${ctx.milestone}, ${ctx.hoursSince}h)`;
  const text = [
    'Hola,',
    '',
    `El cliente "${ctx.clientName}" (${ctx.clientId}) lleva ${ctx.hoursSince} horas sin actividad en el milestone ${ctx.milestone}.`,
    '',
    'Acción: revisa el portal y contacta al cliente si lleva más de 24h.',
    `Portal: ${ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/operator`}`,
    '',
    '— Kairikos Ops',
  ].join('\n');
  const html = renderShell(
    'Cliente atascado',
    `<p>El cliente <strong>${escapeHtml(ctx.clientName)}</strong> (${escapeHtml(ctx.clientId)}) lleva <strong>${ctx.hoursSince} horas</strong> sin actividad en el milestone <strong>${escapeHtml(ctx.milestone)}</strong>.</p>
     <p style="margin: 24px 0;">${portalLink(ctx.portalUrl, 'Abrir en el portal')}</p>`,
  );
  return { subject, text, html };
}

// ----- usage-spike ----------------------------------------------------------
// WP-XX (Fase 11). The pack is flat rate, so this is not a bill — it is
// the early warning that one client is consuming unlike every other, in
// time to look at why before the provider invoice says so.
export function renderUsageSpike(ctx: UsageSpikeContext): { subject: string; text: string; html: string } {
  const subject = `[Kairikos] Consumo alto: ${ctx.clientName} — ${ctx.minutes} min en ${ctx.localMonth}`;
  const text = [
    'Hola,',
    '',
    `El cliente "${ctx.clientName}" (${ctx.clientId}) lleva ${ctx.minutes} minutos de llamadas en ${ctx.localMonth}, frente a los ~${ctx.expectedMinutes} habituales del Modo Recado (${ctx.calls} llamadas).`,
    '',
    'La tarifa es plana, así que esto no es un cargo: es para mirar si el desvío está bien configurado, si le está entrando spam, o si este cliente necesita otro tramo.',
    `Portal: ${ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/portal/recall`}`,
    '',
    '— Kairikos Ops',
  ].join('\n');
  const html = renderShell(
    'Consumo alto',
    `<p>El cliente <strong>${escapeHtml(ctx.clientName)}</strong> (${escapeHtml(ctx.clientId)}) lleva <strong>${ctx.minutes} minutos</strong> de llamadas en ${escapeHtml(ctx.localMonth)}, frente a los ~${ctx.expectedMinutes} habituales (${ctx.calls} llamadas).</p>
     <p>La tarifa es plana: esto no es un cargo, es para mirar si el desvío está bien configurado, si le está entrando spam, o si necesita otro tramo.</p>
     <p style="margin: 24px 0;">${portalLink(ctx.portalUrl, 'Abrir la cola de recall')}</p>`,
  );
  return { subject, text, html };
}

// ----- email-undelivered ----------------------------------------------------

export interface EmailUndeliveredContext {
  /** Null = la dirección es de alguien del equipo. */
  clientId: string | null;
  clientName: string | null;
  email: string;
  kind: 'bounced' | 'suppressed' | 'complained' | 'transient';
  reason: string | null;
}

export const EMAIL_PROBLEM_LABEL: Record<EmailUndeliveredContext['kind'], string> = {
  bounced: 'el servidor de destino rechazó el correo',
  suppressed: 'Resend tiene bloqueada la dirección y descarta lo que se le envía',
  complained: 'marcó un correo como spam y Resend deja de enviarle',
  transient: 'el correo ha rebotado de forma temporal (por ejemplo, buzón lleno)',
};

export function renderEmailUndelivered(ctx: EmailUndeliveredContext): { subject: string; text: string; html: string } {
  const who = ctx.clientName ?? 'el equipo';
  const url = ctx.clientId ? `${PORTAL_BASE_URL}/admin/portal/${ctx.clientId}` : `${PORTAL_BASE_URL}/admin/portal/settings/alerts`;
  const what = `Los correos a ${ctx.email} (${who}) no llegan: ${EMAIL_PROBLEM_LABEL[ctx.kind]}.`;
  const impact = 'Mientras siga así, esa dirección no recibe ningún aviso del portal.';
  const action =
    ctx.kind === 'complained'
      ? 'Acción: habla con esa persona antes de volver a escribirle. Si quiere los avisos, quita la dirección de resend.com → Emails → Suppressions.'
      : 'Acción: comprueba la dirección. Si está mal, corrígela en el portal. Si está bien y el buzón ya funciona, quítala de resend.com → Emails → Suppressions.';
  return {
    subject: `[Kairikos] No llegan los correos a ${who}`,
    text: ['Hola,', '', what, impact, ...(ctx.reason ? ['', `Detalle: ${ctx.reason}`] : []), '', action, `Portal: ${url}`, '', '— Kairikos Ops'].join('\n'),
    html: renderShell(
      'Correos que no llegan',
      `<p>${escapeHtml(what)} <strong>${impact}</strong></p>
     ${ctx.reason ? `<p style="color: #6b7280; font-size: 13px;">Detalle: ${escapeHtml(ctx.reason)}</p>` : ''}
     <p>${escapeHtml(action)}</p>
     <p style="margin: 24px 0;">${portalLink(url, 'Abrir en el portal')}</p>`,
    ),
  };
}

// ----- connection-lost ------------------------------------------------------
// 2026-09-15. Meta invalidó el token de un negocio (code 190) y la conexión
// pasó a needs_reconnect. Mientras no se reconecte, NINGÚN mensaje de
// WhatsApp de ese negocio sale — ni al que llamó ni al dueño —, así que es
// la alerta más urgente de las que manda el portal. En producción estuvo un
// día entero así sin que nadie lo supiera.
export interface ConnectionLostContext {
  clientId: string;
  clientName: string;
  channel: string;
  displayPhoneNumber: string | null;
  metaError: string;
  portalUrl?: string;
}

export function renderConnectionLost(ctx: ConnectionLostContext): { subject: string; text: string; html: string } {
  const number = ctx.displayPhoneNumber ? ` (${ctx.displayPhoneNumber})` : '';
  const subject = `[Kairikos] URGENTE: ${ctx.clientName} se ha quedado sin ${ctx.channel}${number}`;
  const text = [
    'Hola,',
    '',
    `Meta ha dejado de aceptar el acceso de "${ctx.clientName}" (${ctx.clientId}) a ${ctx.channel}${number}. Hasta que el cliente vuelva a conectar, no sale ningún mensaje de ese negocio.`,
    '',
    `Error de Meta: ${ctx.metaError}`,
    '',
    'Acción: pide al cliente que vuelva a conectar WhatsApp desde su portal.',
    `Portal: ${ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/portal/${ctx.clientId}`}`,
    '',
    '— Kairikos Ops',
  ].join('\n');
  const html = renderShell(
    'Conexión perdida',
    `<p>Meta ha dejado de aceptar el acceso de <strong>${escapeHtml(ctx.clientName)}</strong> (${escapeHtml(ctx.clientId)}) a ${escapeHtml(ctx.channel)}${escapeHtml(number)}. <strong>Hasta que el cliente vuelva a conectar, no sale ningún mensaje de ese negocio.</strong></p>
     <p style="color: #6b7280; font-size: 13px;">Error de Meta: ${escapeHtml(ctx.metaError)}</p>
     <p>Pide al cliente que vuelva a conectar WhatsApp desde su portal.</p>
     <p style="margin: 24px 0;">${portalLink(ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/portal/${ctx.clientId}`, 'Abrir el cliente')}</p>`,
  );
  return { subject, text, html };
}

// ----- execution-failed -----------------------------------------------------

export function renderExecutionFailed(
  ctx: ExecutionFailedContext,
): { subject: string; text: string; html: string } {
  const subject = `[Kairikos] Fallo de ejecución: ${ctx.workflowName}${ctx.clientName ? ` (${ctx.clientName})` : ''}`;
  const text = [
    'Hola,',
    '',
    `La ejecución ${ctx.executionId} del workflow "${ctx.workflowName}" ha fallado.`,
    ctx.clientName ? `Cliente: ${ctx.clientName} (${ctx.clientId ?? 'sin asignar'})` : 'Cliente: sin asignar',
    `Error: ${ctx.error}`,
    '',
    'Acción: revisa los logs de n8n y reintenta si procede.',
    `Portal: ${ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/operator`}`,
    '',
    '— Kairikos Ops',
  ].join('\n');
  const clientLine = ctx.clientName
    ? `<p>Cliente: <strong>${escapeHtml(ctx.clientName)}</strong> (${escapeHtml(ctx.clientId ?? 'sin asignar')})</p>`
    : '<p>Cliente: <em>sin asignar</em></p>';
  const html = renderShell(
    'Fallo de ejecución n8n',
    `<p>La ejecución <code>${escapeHtml(ctx.executionId)}</code> del workflow <strong>${escapeHtml(ctx.workflowName)}</strong> ha fallado.</p>
     ${clientLine}
     <pre style="background: #f3f4f6; padding: 12px; border-radius: 6px; font-size: 13px; overflow: auto; white-space: pre-wrap; word-break: break-word;">${escapeHtml(ctx.error)}</pre>
     <p style="margin: 24px 0;">${portalLink(ctx.portalUrl, 'Abrir en el portal')}</p>`,
  );
  return { subject, text, html };
}

// ----- escalation -----------------------------------------------------------

export function renderEscalation(
  ctx: EscalationContext,
): { subject: string; text: string; html: string } {
  const subject = `[Kairikos] Escalado a CEO: ${ctx.clientName}`;
  const text = [
    'Hola,',
    '',
    `El cliente "${ctx.clientName}" (${ctx.clientId}) necesita escalado al CEO.`,
    ctx.status ? `Estado actual: ${ctx.status}` : null,
    `Motivo: ${ctx.reason}`,
    '',
    'Acción: pasa el caso al CEO en el próximo standup.',
    `Portal: ${ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/operator`}`,
    '',
    '— Kairikos Ops',
  ]
    .filter((line) => line !== null)
    .join('\n');
  const statusLine = ctx.status
    ? `<p>Estado actual: <strong>${escapeHtml(ctx.status)}</strong></p>`
    : '';
  const html = renderShell(
    'Escalado al CEO',
    `<p>El cliente <strong>${escapeHtml(ctx.clientName)}</strong> (${escapeHtml(ctx.clientId)}) necesita escalado al CEO.</p>
     ${statusLine}
     <p>Motivo: ${escapeHtml(ctx.reason)}</p>
     <p style="margin: 24px 0;">${portalLink(ctx.portalUrl, 'Abrir en el portal')}</p>`,
  );
  return { subject, text, html };
}

// ----- review-overdue --------------------------------------------------------
// KAIA-1177 (KAIA-1172 / AU-2). Warning renders when the step has been
// waiting 24–48h hábiles; escalation at >=48h hábiles. The escalation
// subject explicitly tags the CEO so it's distinguishable from the
// regular operator alert in the inbox.
export function renderReviewOverdue(
  ctx: ReviewOverdueContext,
): { subject: string; text: string; html: string } {
  const ceoTag = ctx.ceoCopied ? ' [CEO]' : '';
  const subject = `[Kairikos]${ceoTag} Review-overdue: ${ctx.clientName} — Paso ${ctx.stepKey} (${ctx.businessHoursElapsed.toFixed(1)}h hábiles)`;
  const hours = ctx.businessHoursElapsed.toFixed(1);
  const action = ctx.severity === 'escalation'
    ? 'El paso lleva más de 48h hábiles esperando — escala al CEO en el próximo standup.'
    : 'El paso lleva más de 24h hábiles esperando revisión.';
  const text = [
    'Hola,',
    '',
    `El cliente "${ctx.clientName}" (${ctx.clientId}) tiene el Paso ${ctx.stepKey} (versión ${ctx.stepVersion}, estado "${ctx.stepStatus}") esperando revisión.`,
    `Horas hábiles transcurridas: ${hours} (severidad: ${ctx.severity}).`,
    '',
    action,
    ctx.ceoCopied ? 'Esta alerta también se ha enviado al CEO.' : null,
    `Portal: ${ctx.portalUrl ?? `${PORTAL_BASE_URL}/admin/operator`}`,
    '',
    '— Kairikos Ops',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
  const ceoLine = ctx.ceoCopied
    ? '<p style="color: #b91c1c;"><strong>Esta alerta también se ha enviado al CEO.</strong></p>'
    : '';
  const html = renderShell(
    ctx.severity === 'escalation' ? 'Review-overdue (escalado)' : 'Review-overdue',
    `<p>El cliente <strong>${escapeHtml(ctx.clientName)}</strong> (${escapeHtml(ctx.clientId)}) tiene el <strong>Paso ${escapeHtml(ctx.stepKey)}</strong> (versión ${ctx.stepVersion}, estado <code>${escapeHtml(ctx.stepStatus)}</code>) esperando revisión.</p>
     <p>Horas hábiles transcurridas: <strong>${hours}</strong> (severidad: <strong>${escapeHtml(ctx.severity)}</strong>).</p>
     ${ceoLine}
     <p style="margin: 24px 0;">${portalLink(ctx.portalUrl, 'Abrir en el portal')}</p>`,
  );
  return { subject, text, html };
}

// =============================================================================
// Allowlist + recipient helpers
// =============================================================================

/**
 * Parses `KAIRIKOS_NOTIFY_KINDS` (a comma-separated allowlist) into a Set.
 * Returns `null` when the env var is unset — the caller should treat that
 * as "all kinds allowed". An empty string after trimming is treated the
 * same as unset so dev with `KAIRIKOS_NOTIFY_KINDS=` doesn't silently
 * silence every alert.
 */
export function parseKindsAllowlist(
  raw: string | undefined,
): ReadonlySet<NotificationKind> | null {
  if (!raw) return null;
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0) as NotificationKind[];
  if (tokens.length === 0) return null;
  const filtered = tokens.filter((k) => ALLOWED_KINDS.has(k));
  if (filtered.length === 0) return null;
  return new Set(filtered);
}

/**
 * Resolves the operator recipient list from `KAIRIKOS_OPERATOR_EMAILS`.
 * Empty list → caller decides whether to skip or fail closed. The route
 * fails closed (returns a 5xx) because sending no email when the operator
 * was expecting one is the worse outcome.
 */
export function resolveOperatorRecipients(
  raw: string | undefined,
): OperatorRecipient[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((email) => ({ email }));
}

/**
 * Returns the current UTC date in YYYY-MM-DD form. Used as the `day`
 * column in `OperatorNotification` so the unique constraint is stable
 * across timezones.
 */
export function utcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

// KAIA-1177 (KAIA-1172 / AU-2): the review-overdue/fire route adds the
// CEO email to the recipient list at escalation severity. The CEO email
// is a single address (no list) and is sourced from `KAIRIKOS_CEO_EMAIL`.
// Empty / unset → caller fails closed (500 `ceo_not_configured`) so the
// operator immediately sees the missing-config issue in the same alert
// cycle, not silently 4 hours later when they wonder why the CEO never
// replied.
export function resolveCeoRecipient(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// =============================================================================
// WP-26 — in-process alert for a critical automated flow that failed.
//
// POST /api/internal/notify-operator is the n8n-facing entry point; this is
// the same dedup → render → send → persist sequence for code that's
// already running server-side in the same process (e.g. the Stripe
// webhook handler) and would rather call a function than round-trip an
// HTTP request to itself. Reuses 'execution-failed' — the existing kind
// and template already mean "an automated process failed, a human should
// look" — rather than inventing a parallel notification kind for
// "webhook failed" specifically.
//
// Deliberately fails OPEN, unlike the HTTP route: this runs inside an
// error-handling path, so a misconfigured KAIRIKOS_OPERATOR_EMAILS must
// not turn "the alert didn't send" into "the webhook handler itself
// threw a second error." The caller's own logError() call is the
// guaranteed-to-happen signal; this is best-effort on top of that.
// =============================================================================
export type NotifyOperatorOfExecutionFailureResult =
  | SendOperatorNotificationResult
  | { ok: true; skipped: true; messageId: null; reason: 'no_recipients' | 'kind_disabled' | 'deduped' };

export async function notifyOperatorOfExecutionFailure(
  ctx: ExecutionFailedContext,
): Promise<NotifyOperatorOfExecutionFailureResult> {
  const allowlist = parseKindsAllowlist(process.env.KAIRIKOS_NOTIFY_KINDS);
  if (allowlist && !allowlist.has('execution-failed')) {
    return { ok: true, skipped: true, messageId: null, reason: 'kind_disabled' };
  }

  // Import dinámico: operator-alert-settings importa este módulo.
  const { getOperatorAlertRecipients } = await import('./operator-alert-settings');
  const recipients = await getOperatorAlertRecipients();
  if (recipients.length === 0) {
    return { ok: true, skipped: true, messageId: null, reason: 'no_recipients' };
  }

  // Lazy import — this module otherwise has no Prisma dependency, and
  // most of its callers (template rendering, the HTTP route) don't need
  // one loaded for a call that never touches the DB.
  const { prisma } = await import('./prisma');

  const day = utcDayKey();
  // The (clientId, kind, day) unique constraint can't dedup on a real
  // NULL — SQL NULL never equals NULL, so two unassigned failures on the
  // same day would both insert instead of colliding. The HTTP route
  // (api/internal/notify-operator) already established the sentinel
  // string for exactly this reason; reuse it instead of null.
  const clientId = ctx.clientId ?? '__unassigned__';
  const existing = await prisma.operatorNotification.findUnique({
    where: { clientId_kind_day: { clientId, kind: 'execution-failed', day } },
    select: { id: true },
  });
  if (existing) {
    return { ok: true, skipped: true, messageId: null, reason: 'deduped' };
  }

  const { subject, text, html } = renderExecutionFailed(ctx);
  const sent = await sendOperatorNotification({ kind: 'execution-failed', to: recipients, subject, text, html });
  if (!sent.ok) {
    return sent;
  }

  await prisma.operatorNotification.upsert({
    where: { clientId_kind_day: { clientId, kind: 'execution-failed', day } },
    create: {
      clientId,
      kind: 'execution-failed',
      day,
      subject,
      context: JSON.stringify(ctx),
      resendMessageId: sent.ok && 'messageId' in sent ? sent.messageId : null,
      sentAt: new Date(),
    },
    update: {
      subject,
      context: JSON.stringify(ctx),
      sentAt: new Date(),
    },
  });

  return sent;
}

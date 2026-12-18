import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { Resend } from 'resend';
import { authFromAddress, notifyFromAddress } from './email-sender';
import { getOperatorAlertRecipients } from './operator-alert-settings';
import { renderEmailUndelivered, sendOperatorNotification } from './operator-notify';
import { logError } from './observability';

// =============================================================================
// 18/12/2026 — enterarse de los correos que no llegan.
//
// Cuando una dirección rebota, Resend la apunta en su lista de bloqueo y desde
// entonces descarta todo lo que se le manda, pero sigue contestando «ok» al
// portal. Las cuatro demos estuvieron un mes sin recibir avisos de sus chats y
// no quedó rastro en ningún log. Resend lo cuenta por webhook, y esto lo
// apunta en la ficha del cliente y avisa al operador.
//
// Solo se guardan direcciones de clientes y del equipo. Si rebota el correo de
// un huésped o de un prospecto no se apunta nada: sería guardar datos de
// terceros sin necesidad. Tampoco se guarda el asunto, que puede llevar nombres.
// =============================================================================

/** La clave de firma del webhook, pegada en Ajustes → Integraciones. */
export const RESEND_WEBHOOK_TOOL_KEY = 'resend_webhook';

export type EmailProblemKind = 'bounced' | 'suppressed' | 'complained' | 'transient';

export interface ResendDeliveryEvent {
  kind: EmailProblemKind | 'delivered';
  addresses: string[];
  reason: string | null;
  at: Date;
}

/** El cuerpo ya verificado, o null si la firma no vale o ha caducado. */
export function verifyResendWebhook(rawBody: string, headers: Headers, secret: string): unknown | null {
  try {
    // La clave de API no interviene en la firma, pero el constructor la exige.
    return new Resend('solo-verificar').webhooks.verify({
      payload: rawBody,
      headers: {
        id: headers.get('svix-id') ?? '',
        timestamp: headers.get('svix-timestamp') ?? '',
        signature: headers.get('svix-signature') ?? '',
      },
      webhookSecret: secret,
    });
  } catch {
    return null;
  }
}

function bareAddress(value: string): string {
  return (/<([^>]+)>\s*$/.exec(value)?.[1] ?? value).trim().toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** null = un aviso que no nos interesa. La cuenta de Resend la comparten otras
 *  webs, así que solo cuentan los correos enviados desde nuestro dominio. */
export function parseResendDeliveryEvent(body: unknown): ResendDeliveryEvent | null {
  if (!isRecord(body) || !isRecord(body.data) || typeof body.type !== 'string') return null;
  const { data } = body;

  const domain = typeof data.from === 'string' ? bareAddress(data.from).split('@')[1] : undefined;
  const ours = [notifyFromAddress(), authFromAddress()].map((from) => bareAddress(from).split('@')[1]);
  if (!domain || !ours.includes(domain)) return null;

  // El de fuera es cuándo pasó; `data.created_at`, cuándo se creó el correo.
  const at = new Date(typeof body.created_at === 'string' ? body.created_at : NaN);
  if (Number.isNaN(at.getTime())) return null;

  const to = Array.isArray(data.to) ? data.to : [data.to];
  const addresses = [...new Set(to.filter((a): a is string => typeof a === 'string').map(bareAddress))].filter((a) => a.includes('@'));
  if (addresses.length === 0) return null;

  const detail = body.type === 'email.bounced' ? data.bounce : data.suppressed;
  const reason = isRecord(detail) && typeof detail.message === 'string' ? detail.message.slice(0, 300) : null;

  switch (body.type) {
    case 'email.delivered':
      return { kind: 'delivered', addresses, reason: null, at };
    case 'email.suppressed':
      return { kind: 'suppressed', addresses, reason, at };
    case 'email.complained':
      return { kind: 'complained', addresses, reason: null, at };
    case 'email.bounced': {
      // Buzón lleno y similares: puede arreglarse solo. La documentación de
      // Resend lo llama «Transient» en un sitio y «Temporary» en otro.
      const type = isRecord(detail) ? detail.type : null;
      const temporary = type === 'Transient' || type === 'Temporary';
      return { kind: temporary ? 'transient' : 'bounced', addresses, reason, at };
    }
    default:
      return null;
  }
}

const sameEmail = (email: string) => ({ equals: email, mode: 'insensitive' as const });

async function findOwner(prisma: PrismaClient, email: string): Promise<string | null> {
  const client = await prisma.chatbotClient.findFirst({ where: { email: sameEmail(email) }, select: { id: true } });
  if (client) return client.id;
  const user = await prisma.chatbotClientUser.findFirst({ where: { nextAuthEmail: sameEmail(email) }, select: { clientId: true } });
  if (user) return user.clientId;
  const profile = await prisma.leadQualificationProfile.findFirst({ where: { emailAviso: sameEmail(email) }, select: { clientId: true } });
  if (profile) return profile.clientId;
  const villa = await prisma.villaRental.findFirst({ where: { ownerEmail: sameEmail(email) }, select: { clientId: true } });
  return villa?.clientId ?? null;
}

/**
 * Aplica un aviso. Se puede repetir sin efecto: Resend reintenta y no garantiza
 * el orden, así que manda la fecha del aviso, no la de llegada.
 * Lanza si falla algo pasajero, para que la ruta conteste 500 y Resend reintente.
 */
export async function recordDeliveryEvent(prisma: PrismaClient, event: ResendDeliveryEvent): Promise<void> {
  if (event.kind === 'delivered') {
    await prisma.emailDeliveryProblem.updateMany({
      where: { email: { in: event.addresses }, resolvedAt: null, lastAt: { lt: event.at } },
      data: { resolvedAt: event.at },
    });
    return;
  }
  for (const email of event.addresses) {
    await recordProblem(prisma, email, { ...event, kind: event.kind });
  }
}

async function recordProblem(
  prisma: PrismaClient,
  email: string,
  event: { kind: EmailProblemKind; reason: string | null; at: Date },
): Promise<void> {
  const recipients = await getOperatorAlertRecipients();
  const clientId = await findOwner(prisma, email);
  const isOperator = recipients.some((r) => r.email.toLowerCase() === email);
  if (!clientId && !isOperator) return;

  const existing = await prisma.emailDeliveryProblem.findUnique({ where: { email } });
  if (existing?.resolvedAt && existing.resolvedAt >= event.at) return;

  if (!existing || existing.resolvedAt) {
    const fresh = { clientId, kind: event.kind, reason: event.reason, since: event.at, lastAt: event.at, alertedAt: null, resolvedAt: null };
    await prisma.emailDeliveryProblem.upsert({ where: { email }, create: { email, ...fresh }, update: fresh });
  } else if (event.at > existing.lastAt) {
    // «Descartado» es la consecuencia de un rebote anterior: se conserva la
    // causa, que es lo que ayuda a arreglarlo.
    const keepCause = event.kind === 'suppressed' && existing.kind !== 'transient';
    await prisma.emailDeliveryProblem.update({
      where: { email },
      data: { clientId, lastAt: event.at, ...(keepCause ? {} : { kind: event.kind, reason: event.reason }) },
    });
  }

  if (event.kind !== 'transient') await alertOnce(prisma, email, clientId, event);
}

/** Un correo por problema, no uno por cada aviso descartado. */
async function alertOnce(
  prisma: PrismaClient,
  email: string,
  clientId: string | null,
  event: { kind: EmailProblemKind; reason: string | null },
): Promise<void> {
  // Nunca a la propia dirección que falla: rebotaría y volvería a empezar.
  const to = (await getOperatorAlertRecipients()).filter((r) => r.email.toLowerCase() !== email);
  if (to.length === 0) {
    logError('email_delivery.nobody_to_alert', new Error(`undelivered:${event.kind}`), { clientId });
    return;
  }

  const claimed = await prisma.emailDeliveryProblem.updateMany({
    where: { email, alertedAt: null, resolvedAt: null },
    data: { alertedAt: new Date() },
  });
  if (claimed.count === 0) return;

  const client = clientId
    ? await prisma.chatbotClient.findUnique({ where: { id: clientId }, select: { name: true, companyName: true } })
    : null;
  const sent = await sendOperatorNotification({
    kind: 'email-undelivered',
    to,
    ...renderEmailUndelivered({
      clientId,
      clientName: client ? client.companyName ?? client.name : null,
      email,
      kind: event.kind,
      reason: event.reason,
    }),
  });
  if (!sent.ok) {
    await prisma.emailDeliveryProblem.updateMany({ where: { email }, data: { alertedAt: null } });
    throw new Error(`operator alert failed: ${sent.error}`);
  }
}

export interface OpenEmailProblem {
  email: string;
  kind: EmailProblemKind;
  reason: string | null;
  since: Date;
}

/** Para la ficha: solo direcciones que el cliente sigue usando. Si el operador
 *  ya corrigió la dirección, la vieja deja de ser un problema. */
export async function getOpenEmailProblems(prisma: PrismaClient, clientId: string): Promise<OpenEmailProblem[]> {
  const rows = await prisma.emailDeliveryProblem.findMany({
    where: { clientId, resolvedAt: null },
    orderBy: { since: 'asc' },
    select: { email: true, kind: true, reason: true, since: true },
  });
  const owners = await Promise.all(rows.map((row) => findOwner(prisma, row.email)));
  return rows
    .filter((_, i) => owners[i] === clientId)
    .map((row) => ({ ...row, kind: row.kind as EmailProblemKind }));
}

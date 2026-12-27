import 'server-only';
import * as crypto from 'node:crypto';
import { notifyFromAddress } from './email-sender';
import type { GoogleBusinessConnection, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from './prisma';
import { getValidAccessToken, fetchLocationReviewUrl } from './google-business';
import { logError } from './observability';
import { sendTemplate } from './whatsapp-api';

// =============================================================================
// WP-22b — review-request campaigns. AC: "la misma invitación se envía a
// todos los clientes por igual" — this file has no concept of a
// recipient's satisfaction or prior experience; every recipient in a
// campaign gets the exact same email. Review gating (asking first,
// routing only happy customers to the public review link) violates
// Google's policies and is structurally impossible to express here.
//
// Email sending mirrors wizard-recovery-email.ts: dynamic `require` for
// the Resend SDK (keeps it out of the Edge bundle), never throws, and
// returns a typed result so the caller can persist the outcome per
// ReviewRequest row instead of aborting a whole batch on one failure.
// =============================================================================

const FROM_ADDRESS = notifyFromAddress();
// `||`, no `??`: vacía dejaría los enlaces del correo sin dominio.
const PORTAL_BASE_URL = process.env.NEXT_PUBLIC_PORTAL_URL || 'https://portal.kairikos.cloud';

export const MAX_RECIPIENTS_PER_CAMPAIGN = 200;

// ---------------------------------------------------------------------------
// 26/12/2026 — topes, bajas y nombres.
//
// Esto manda correo a direcciones que pega el cliente, con nuestro dominio.
// Hasta hoy el único límite eran 200 por campaña, sin tope de campañas: una
// cuenta robada (o un cliente entusiasta) podía mandar miles al día, repetir a
// la misma persona cuantas veces quisiera, y quien lo recibía no tenía cómo
// pararlo. Lo que se quema con eso es la reputación del dominio que también
// lleva los accesos y las facturas.
//
// Los topes viven aquí y no en la ruta para que valgan para las tres fuentes
// (formulario, leads convertidos y 'recall'). El del día es igual al de una
// campaña a propósito: el barrido de leads pide hasta 200 de una vez, y con un
// tope menor no le cabría nunca.
// ---------------------------------------------------------------------------
export const MAX_REQUESTS_PER_DAY = 200;
export const MAX_REQUESTS_PER_MONTH = 1000;
/** Una misma persona, una invitación por negocio cada 90 días. */
export const RECIPIENT_REPEAT_DAYS = 90;
export const MAX_RECIPIENT_NAME_LENGTH = 80;

const DAY_MS = 24 * 60 * 60 * 1000;

// Con o sin http: los clientes de correo convierten en enlace «gana.dinero.com»
// aunque nadie escriba el esquema. Lista corta de terminaciones, y no
// «cualquier cosa.con-punto», para no rechazar «Ma.Carmen» ni «J.Pérez».
const URL_LIKE =
  /https?:|www\.|\/\/|\b[a-z0-9-]+\.(?:com|net|org|es|eu|info|io|co|cloud|app|dev|xyz|top|site|online|shop|store|link|click|live|club|biz|page|web|ru|cn|me|ly|gl|cat|gal|eus)\b/i;

export function containsUrl(value: string): boolean {
  return URL_LIKE.test(value);
}

/** Un nombre que se puede poner en un correo nuestro: corto, en una línea y sin
 *  enlaces. Si no, null y el saludo queda en «Hola,» — los nombres de los leads
 *  los escribe quien rellena un formulario público. */
export function safeRecipientName(name: string | null | undefined): string | null {
  const clean = name?.replace(/\s+/g, ' ').trim() ?? '';
  if (!clean || clean.length > MAX_RECIPIENT_NAME_LENGTH || containsUrl(clean)) return null;
  return clean;
}

function newUnsubscribeToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function reviewUnsubscribeUrl(token: string): string {
  return `${PORTAL_BASE_URL}/api/public/baja-resenas/${token}`;
}

/** Apunta la baja. Devuelve si el testigo era bueno, para los registros: la
 *  página responde lo mismo en los dos casos. */
export async function optOutByReviewToken(prismaClient: PrismaClient, token: string): Promise<{ ok: boolean }> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return { ok: false };
  const request = await prismaClient.reviewRequest.findUnique({
    where: { unsubscribeToken: token },
    select: { recipient: true, campaign: { select: { clientId: true } } },
  });
  if (!request) return { ok: false };
  const key = { clientId: request.campaign.clientId, recipient: request.recipient };
  await prismaClient.reviewRequestOptOut.upsert({ where: { clientId_recipient: key }, create: key, update: {} });
  return { ok: true };
}

type Db = PrismaClient | Prisma.TransactionClient;

/** A quién no se le puede escribir ahora: se dio de baja, o ya se le invitó
 *  hace menos de RECIPIENT_REPEAT_DAYS. Un envío fallido no cuenta como
 *  invitación: esa persona no recibió nada. */
async function blockedRecipients(
  db: Db,
  clientId: string,
  recipients: string[],
  now: Date,
): Promise<{ optedOut: Set<string>; recent: Set<string> }> {
  const since = new Date(now.getTime() - RECIPIENT_REPEAT_DAYS * DAY_MS);
  const [optOuts, recent] = await Promise.all([
    db.reviewRequestOptOut.findMany({
      where: { clientId, recipient: { in: recipients } },
      select: { recipient: true },
    }),
    db.reviewRequest.findMany({
      where: {
        recipient: { in: recipients },
        campaign: { clientId },
        OR: [{ sentAt: { gte: since } }, { status: 'pending', createdAt: { gte: since } }],
      },
      select: { recipient: true },
    }),
  ]);
  return {
    optedOut: new Set(optOuts.map((o) => o.recipient)),
    recent: new Set(recent.map((r) => r.recipient)),
  };
}

export const CONSENT_BASES = ['customer_relationship', 'explicit_consent'] as const;
export type ConsentBasis = (typeof CONSENT_BASES)[number];

export function isConsentBasis(value: string): value is ConsentBasis {
  return (CONSENT_BASES as readonly string[]).includes(value);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildReviewRequestEmail(vars: {
  recipientName: string | null;
  businessName: string;
  trackingUrl: string;
  unsubscribeUrl?: string;
}): { subject: string; text: string; html: string } {
  const greetingName = safeRecipientName(vars.recipientName);
  const subject = `¿Nos dejas una reseña? — ${vars.businessName}`;
  const greeting = greetingName ? `Hola ${greetingName},` : 'Hola,';
  const text = [
    greeting,
    '',
    `Gracias por confiar en ${vars.businessName}. Si tienes un minuto, nos ayudaría mucho que compartieras tu experiencia en una reseña de Google:`,
    '',
    vars.trackingUrl,
    '',
    'Gracias de nuevo.',
    `— ${vars.businessName}`,
    ...(vars.unsubscribeUrl
      ? ['', '--', `Si no quieres recibir más correos de ${vars.businessName} pidiéndote una reseña: ${vars.unsubscribeUrl}`]
      : []),
  ].join('\n');
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>Gracias por confiar en ${escapeHtml(vars.businessName)}. Si tienes un minuto, nos ayudaría mucho que compartieras tu experiencia en una reseña de Google:</p>`,
    `<p><a href="${escapeHtml(vars.trackingUrl)}">Dejar una reseña</a></p>`,
    `<p>Gracias de nuevo.<br />— ${escapeHtml(vars.businessName)}</p>`,
    ...(vars.unsubscribeUrl
      ? [
          `<p style="font-size:12px;color:#6b7280">¿No quieres recibir más correos de ${escapeHtml(vars.businessName)} pidiéndote una reseña? <a href="${escapeHtml(vars.unsubscribeUrl)}">Date de baja</a>.</p>`,
        ]
      : []),
  ].join('\n');
  return { subject, text, html };
}

export type SendReviewRequestEmailResult =
  | { ok: true; messageId: string }
  | { ok: true; skipped: true; messageId: null; reason: 'no_api_key' | 'no_recipient' }
  // maybeSent: la petición salió y la respuesta no llegó. Puede haberse enviado,
  // así que no se repite.
  | { ok: false; error: string; maybeSent?: true };

export async function sendReviewRequestEmail(input: {
  to: string;
  recipientName: string | null;
  businessName: string;
  trackingUrl: string;
  unsubscribeUrl?: string;
}): Promise<SendReviewRequestEmailResult> {
  if (!input.to || !input.to.includes('@')) {
    return { ok: true, skipped: true, messageId: null, reason: 'no_recipient' };
  }
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    return { ok: true, skipped: true, messageId: null, reason: 'no_api_key' };
  }

  const rendered = buildReviewRequestEmail({
    recipientName: input.recipientName,
    businessName: input.businessName,
    trackingUrl: input.trackingUrl,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const { Resend } = await import('resend');
  const resend = new Resend(apiKey);

  try {
    const result = await resend.emails.send({
      from: FROM_ADDRESS,
      to: [input.to],
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      // RFC 8058: el botón «Cancelar suscripción» de Gmail y Yahoo hace un POST
      // a esta misma dirección, que es la que apunta la baja.
      ...(input.unsubscribeUrl
        ? {
            headers: {
              'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }
        : {}),
    });
    if (result.error) {
      return { ok: false, error: result.error.message };
    }
    return { ok: true, messageId: result.data?.id ?? 'unknown' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown error' };
  }
}

// ---------------------------------------------------------------------------
// WP-XX (Fase 10) — channel dispatch.
//
// The schema comment on ReviewRequest.channel always said a new channel
// "needs no schema change", and it was right: the campaign, the tracking
// link at /r/{id}, the pending|sent|failed machine and the retry are all
// channel-agnostic. Exactly three things were hard-wired to email — the
// literal channel value, the send call, and an includes('@') guard — and
// these are those three, parameterised.
//
// WhatsApp is for the 'recall' pack, whose clients live in WhatsApp and
// never open a panel. The standalone reviews product keeps using email.
// Both send the SAME invitation to every recipient; nothing here can
// branch on who the recipient is.
// ---------------------------------------------------------------------------

/** Lo que queda escrito de un envío que no ha ido bien. Uno dudoso se da por
 *  enviado: «Reintentar» solo coge los 'failed', y así nadie recibe dos. */
function failedOrUnknown(result: { error: string; maybeSent?: true }) {
  return result.maybeSent
    ? { status: 'sent', sentAt: new Date(), sendError: `maybe_sent:${result.error}`.slice(0, 500) }
    : { status: 'failed', sendError: result.error.slice(0, 500) };
}

export const REVIEW_CHANNELS = ['email', 'whatsapp'] as const;
export type ReviewChannel = (typeof REVIEW_CHANNELS)[number];

/** The approved template that carries a review invitation. Its single
 *  body parameter is the business name; the tracking link rides in the
 *  template's dynamic URL button, because a raw URL in a body parameter
 *  renders as plain text and Meta flags it. */
export const REVIEW_TEMPLATE = { name: 'recall_review_request', languageCode: 'es' } as const;

export interface WhatsAppSenderCredentials {
  token: string;
  phoneNumberId: string;
}

/** Is this recipient addressable on the given channel at all? Replaces
 *  the old inline includes('@'), which silently made every channel an
 *  email channel. */
export function isAddressable(channel: ReviewChannel, recipient: string): boolean {
  const value = recipient.trim();
  if (channel === 'email') return value.includes('@');
  // E.164. Not a strict validator — Twilio gave us this number, so the
  // job here is to reject an empty or obviously-not-a-number string, not
  // to re-derive numbering plans.
  return /^\+?\d{6,15}$/.test(value.replace(/[\s-]/g, ''));
}

export type SendReviewRequestResult = SendReviewRequestEmailResult;

/**
 * Send one invitation on whichever channel the campaign uses.
 *
 * Returns the email path's result shape unchanged so the caller's
 * bookkeeping — including the "skipped" convention that keeps the flow
 * demoable without provider credentials — stays identical for both.
 */
export async function dispatchReviewRequest(
  channel: ReviewChannel,
  input: {
    to: string;
    recipientName: string | null;
    businessName: string;
    trackingUrl: string;
    /** The tail of trackingUrl, for the template button. */
    trackingSuffix?: string;
    /** Solo correo: el pie y la cabecera de baja. */
    unsubscribeUrl?: string;
  },
  whatsapp?: WhatsAppSenderCredentials,
): Promise<SendReviewRequestResult> {
  if (channel === 'email') return sendReviewRequestEmail(input);

  if (!isAddressable('whatsapp', input.to)) {
    return { ok: true, skipped: true, messageId: null, reason: 'no_recipient' };
  }
  if (!whatsapp) {
    // Mirrors the email path with no RESEND_API_KEY: a missing sender is
    // a configuration gap, not a failed send, and must not mark the
    // request 'failed' and invite a retry that cannot work either.
    return { ok: true, skipped: true, messageId: null, reason: 'no_api_key' };
  }

  const result = await sendTemplate(whatsapp.token, whatsapp.phoneNumberId, input.to, {
    ...REVIEW_TEMPLATE,
    bodyParams: [input.businessName],
    buttonUrlSuffix: input.trackingSuffix ?? input.trackingUrl,
  });
  if (!result.ok) {
    return { ok: false, error: result.error, ...(result.maybeSent ? { maybeSent: true as const } : {}) };
  }
  return { ok: true, messageId: result.data.messages?.[0]?.id ?? 'unknown' };
}

export interface CampaignRecipientInput {
  /** An email address or an E.164 number, depending on the campaign
   *  channel. Named for what it is rather than for one channel's idea
   *  of it — the old `email` field was the reason a WhatsApp recipient
   *  had nowhere to go. */
  recipient: string;
  name?: string | null;
}

export interface CreateCampaignInput {
  connection: GoogleBusinessConnection;
  businessName: string;
  campaignName: string;
  consentBasis: ConsentBasis;
  recipients: CampaignRecipientInput[];
  /** Defaults to 'email', so every existing caller is unchanged. */
  channel?: ReviewChannel;
  /** Required for a whatsapp campaign; ignored otherwise. */
  whatsapp?: WhatsAppSenderCredentials;
}

export type CreateCampaignResult =
  | {
      ok: true;
      campaignId: string;
      sent: number;
      failed: number;
      skipped: number;
      /** Invitados hace menos de RECIPIENT_REPEAT_DAYS: no se les escribe. */
      skippedRecent: number;
      /** Pidieron no recibir más: no se les escribe nunca. */
      skippedOptedOut: number;
    }
  | { ok: false; error: 'no_review_url' | 'no_recipients' }
  | { ok: false; error: 'all_recipients_skipped'; skippedRecent: number; skippedOptedOut: number }
  | { ok: false; error: 'daily_limit' | 'monthly_limit'; limit: number; remaining: number };

/**
 * Ensures the connection's review link is cached, creates the campaign +
 * one ReviewRequest per (deduped) recipient, and sends each email
 * synchronously — acceptable for the capped recipient count
 * (MAX_RECIPIENTS_PER_CAMPAIGN) this route enforces. Each request's
 * status is persisted individually so a failure partway through never
 * loses track of what was actually sent.
 */
export async function createCampaignWithRequests(input: CreateCampaignInput): Promise<CreateCampaignResult> {
  const channel = input.channel ?? 'email';
  const deduped = new Map<string, CampaignRecipientInput>();
  for (const r of input.recipients) {
    // Lower-casing is right for an address and harmless for a number.
    const recipient = r.recipient.trim().toLowerCase();
    if (recipient) deduped.set(recipient, { recipient, name: safeRecipientName(r.name) });
  }
  if (deduped.size === 0) {
    return { ok: false, error: 'no_recipients' };
  }

  let reviewUrl = input.connection.reviewUrl;
  if (!reviewUrl) {
    const accessToken = await getValidAccessToken(input.connection);
    reviewUrl = accessToken
      ? await fetchLocationReviewUrl(accessToken, input.connection.locationId)
      : null;
    if (reviewUrl) {
      await prisma.googleBusinessConnection
        .update({ where: { id: input.connection.id }, data: { reviewUrl } })
        .catch(() => null);
    }
  }
  if (!reviewUrl) {
    return { ok: false, error: 'no_review_url' };
  }

  const reserved = await reserveRequests(input, channel, [...deduped.values()]);
  if (!reserved.ok) return reserved;
  const { campaignId, requests, skippedRecent, skippedOptedOut } = reserved;

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const request of requests) {
    const trackingUrl = `${PORTAL_BASE_URL}/r/${request.id}`;
    const result = await dispatchReviewRequest(
      channel,
      {
        to: request.recipient,
        recipientName: request.recipientName,
        businessName: input.businessName,
        trackingUrl,
        trackingSuffix: request.id,
        unsubscribeUrl: request.unsubscribeToken ? reviewUnsubscribeUrl(request.unsubscribeToken) : undefined,
      },
      input.whatsapp,
    );

    if (result.ok && !('skipped' in result)) {
      sent += 1;
      await prisma.reviewRequest.update({
        where: { id: request.id },
        data: { status: 'sent', resendMessageId: result.messageId, sentAt: new Date() },
      });
    } else if (result.ok) {
      // Dev no-op (no RESEND_API_KEY) — recorded as sent so the flow is
      // demoable without a real key, matching wizard-recovery-email.ts's
      // "skipped" convention. sendError notes the reason for operator
      // visibility.
      skipped += 1;
      await prisma.reviewRequest.update({
        where: { id: request.id },
        data: { status: 'sent', sentAt: new Date(), sendError: `skipped:${result.reason}` },
      });
    } else {
      failed += 1;
      logError('review_request_campaign.send_failed', new Error(result.error), {
        route: 'lib/review-request-campaign.ts',
        clientId: input.connection.clientId,
        campaignId,
      });
      await prisma.reviewRequest.update({
        where: { id: request.id },
        data: failedOrUnknown(result),
      });
    }
  }

  return { ok: true, campaignId, sent, failed, skipped, skippedRecent, skippedOptedOut };
}

interface ReservedRequest {
  id: string;
  recipient: string;
  recipientName: string | null;
  unsubscribeToken: string | null;
}

/**
 * Decide a quién se escribe y crea la campaña con TODAS sus filas antes de
 * mandar nada. En una transacción que bloquea la ficha del cliente: contar
 * primero y escribir después, sin cerrojo, dejaba pasar el doble del tope a dos
 * peticiones simultáneas. (NO KEY UPDATE y no UPDATE para no frenar los insert
 * de otras tablas que apuntan al cliente.)
 */
async function reserveRequests(
  input: CreateCampaignInput,
  channel: ReviewChannel,
  recipients: CampaignRecipientInput[],
): Promise<
  | { ok: true; campaignId: string; requests: ReservedRequest[]; skippedRecent: number; skippedOptedOut: number }
  | Extract<CreateCampaignResult, { ok: false }>
> {
  const { clientId, tenantId, id: connectionId } = input.connection;
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "ChatbotClient" WHERE id = ${clientId} FOR NO KEY UPDATE`;

    const { optedOut, recent } = await blockedRecipients(tx, clientId, recipients.map((r) => r.recipient), now);
    const eligible = recipients.filter((r) => !optedOut.has(r.recipient) && !recent.has(r.recipient));
    const skippedOptedOut = recipients.filter((r) => optedOut.has(r.recipient)).length;
    const skippedRecent = recipients.length - eligible.length - skippedOptedOut;
    if (eligible.length === 0) {
      return { ok: false, error: 'all_recipients_skipped', skippedRecent, skippedOptedOut } as const;
    }

    // Todas las filas, también las fallidas: cada una fue un intento de envío.
    const [today, month] = await Promise.all([
      tx.reviewRequest.count({ where: { campaign: { clientId }, createdAt: { gte: new Date(now.getTime() - DAY_MS) } } }),
      tx.reviewRequest.count({ where: { campaign: { clientId }, createdAt: { gte: new Date(now.getTime() - 30 * DAY_MS) } } }),
    ]);
    if (month + eligible.length > MAX_REQUESTS_PER_MONTH) {
      const remaining = Math.max(0, MAX_REQUESTS_PER_MONTH - month);
      return { ok: false, error: 'monthly_limit', limit: MAX_REQUESTS_PER_MONTH, remaining } as const;
    }
    if (today + eligible.length > MAX_REQUESTS_PER_DAY) {
      const remaining = Math.max(0, MAX_REQUESTS_PER_DAY - today);
      return { ok: false, error: 'daily_limit', limit: MAX_REQUESTS_PER_DAY, remaining } as const;
    }

    const campaign = await tx.reviewRequestCampaign.create({
      data: { connectionId, clientId, tenantId, name: input.campaignName },
      select: { id: true },
    });
    const requests: ReservedRequest[] = eligible.map((r) => ({
      id: crypto.randomUUID(),
      recipient: r.recipient,
      recipientName: r.name ?? null,
      unsubscribeToken: channel === 'email' ? newUnsubscribeToken() : null,
    }));
    await tx.reviewRequest.createMany({
      data: requests.map((r) => ({
        ...r,
        campaignId: campaign.id,
        channel,
        consentBasis: input.consentBasis,
        status: 'pending',
      })),
    });
    return { ok: true, campaignId: campaign.id, requests, skippedRecent, skippedOptedOut } as const;
  });
}

/**
 * Re-sends ONLY the requests currently in 'failed' status for a
 * campaign — the AC that a retry never re-sends an already-sent
 * invitation. Requires businessName (not stored on the campaign) to
 * build the email, same as creation.
 *
 * Desde el 26/12/2026 respeta también las bajas y los 90 días: entre el fallo y
 * el reintento, esa persona pudo darse de baja o recibir otra campaña.
 */
export async function retryFailedRequests(
  campaign: { id: string; clientId: string },
  businessName: string,
  whatsapp?: WhatsAppSenderCredentials,
): Promise<{ retried: number; sent: number; failed: number; skipped: number }> {
  const failedRequests = await prisma.reviewRequest.findMany({
    where: { campaignId: campaign.id, status: 'failed' },
  });
  if (failedRequests.length === 0) return { retried: 0, sent: 0, failed: 0, skipped: 0 };

  const { optedOut, recent } = await blockedRecipients(
    prisma,
    campaign.clientId,
    failedRequests.map((r) => r.recipient),
    new Date(),
  );

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const request of failedRequests) {
    if (optedOut.has(request.recipient) || recent.has(request.recipient)) {
      skipped += 1;
      continue;
    }
    // Reclamar la fila antes de enviar: dos clics seguidos en «Reintentar» no
    // pueden mandar la misma invitación dos veces.
    const unsubscribeToken =
      request.unsubscribeToken ?? (request.channel === 'whatsapp' ? null : newUnsubscribeToken());
    const claimed = await prisma.reviewRequest.updateMany({
      where: { id: request.id, status: 'failed' },
      data: { status: 'pending', unsubscribeToken },
    });
    if (claimed.count !== 1) {
      skipped += 1;
      continue;
    }
    const trackingUrl = `${PORTAL_BASE_URL}/r/${request.id}`;
    // The row records which channel it was sent on, so a retry cannot
    // silently switch a WhatsApp invitation to email.
    const result = await dispatchReviewRequest(
      request.channel === 'whatsapp' ? 'whatsapp' : 'email',
      {
        to: request.recipient,
        recipientName: request.recipientName,
        businessName,
        trackingUrl,
        trackingSuffix: request.id,
        unsubscribeUrl: unsubscribeToken ? reviewUnsubscribeUrl(unsubscribeToken) : undefined,
      },
      whatsapp,
    );
    if (result.ok) {
      sent += 1;
      await prisma.reviewRequest.update({
        where: { id: request.id },
        data: {
          status: 'sent',
          resendMessageId: 'skipped' in result ? null : result.messageId,
          sentAt: new Date(),
          sendError: 'skipped' in result ? `skipped:${result.reason}` : null,
        },
      });
    } else {
      failed += 1;
      await prisma.reviewRequest.update({
        where: { id: request.id },
        data: failedOrUnknown(result),
      });
    }
  }

  return { retried: failedRequests.length - skipped, sent, failed, skipped };
}

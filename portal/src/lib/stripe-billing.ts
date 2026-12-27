import 'server-only';
import { prisma } from './prisma';
import { getStripe, isStripeConfigured, StripeUnavailableError } from './stripe';
import { ensureRecallSubscription } from './recall-onboarding';
import {
  ensureSeoProfile,
  ensureProspectingCampaign,
  ensureLeadQualificationProfile,
  ensureConversationDigestSchedule,
} from './product-onboarding';
import { isProductContracted, isMultiInstanceProduct } from './client-product-access';
import { assignSiteToNewContract } from './client-site';
import { carryOverChatbotConfigOnActivation } from './chatbot-config-carryover';
import { createCustomCareOffer } from './custom-care';
import { LEADS_INCLUDED_CHATBOT_TIERS } from './lead-entitlement';
import { monthlyEquivalentCents, type BillingInterval } from './annual-billing';
import { logError } from './observability';
import { portalBaseUrl } from './portal-base-url';
import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';

/**
 * KAIA-4262 — Stripe service layer.
 *
 * Encapsulates all interactions with Stripe so the route handlers stay
 * declarative. Idempotent at the data layer:
 *
 *   * ChatbotClient <-> Stripe Customer: uno por negocio, en
 *     ChatbotClient.stripeCustomerId (ensureCustomerForClient).
 *     Tenant.stripe_customer_id es el compartido de antes del 26/12/2026.
 *   * ClientProduct <-> Stripe Subscription: linked via
 *     Subscription.stripe_id (UNIQUE) + Subscription.client_product_id
 *     (UNIQUE 1:1). syncSubscriptionFromStripe is upsert by stripe_id.
 *   * Stripe Invoice: linked via Invoice.stripe_id (UNIQUE).
 *     syncInvoiceFromStripe is upsert by stripe_id.
 *
 * Read paths (getBillingForClient, getOwnerOverview) live here too so
 * the route handlers are thin.
 */

function unavailable(): StripeUnavailableError {
  return new StripeUnavailableError();
}

function notConfiguredResponse() {
  return { error: 'service_unavailable' as const, detail: 'stripe_not_configured' };
}

// ---------------------------------------------------------------------------
// Customer
// ---------------------------------------------------------------------------

/**
 * El cliente de Stripe de UN negocio; lo crea la primera vez.
 *
 * Auditoría del 26/12/2026: hasta entonces el cliente de Stripe colgaba del
 * Tenant, y como todas las altas entran en DEFAULT_TENANT_ID, todos los
 * negocios compartían uno solo: correos, tarjetas, recibos y saldo mezclados.
 * Y como nada escribía ChatbotClient.stripeCustomerId, el botón del portal de
 * pago de Stripe no salía nunca.
 *
 * Las suscripciones anteriores siguen en el cliente antiguo (cada fila
 * Subscription guarda el suyo): Stripe no permite moverlas. Ver
 * `managedInPortal` en getBillingForClient.
 */
export async function ensureCustomerForClient(clientId: string): Promise<string | null> {
  if (!(await isStripeConfigured())) return null;
  const client = await prisma.chatbotClient.findUnique({
    where: { id: clientId },
    select: {
      id: true,
      email: true,
      name: true,
      companyName: true,
      tenantId: true,
      stripeCustomerId: true,
      tenant: { select: { stripeCustomerId: true } },
    },
  });
  if (!client) throw new Error(`client_not_found:${clientId}`);
  if (isOwnStripeCustomer(client)) return client.stripeCustomerId;

  const stripe = await getStripe();
  const created = await stripe.customers.create(
    {
      name: client.companyName?.trim() || client.name,
      email: client.email,
      preferred_locales: ['es'],
      metadata: { kairikos_client_id: client.id, kairikos_tenant_id: client.tenantId ?? '' },
    },
    // Dos compras a la vez no crean dos clientes.
    { idempotencyKey: `kairikos_client_customer:${client.id}` },
  );
  // Condicional sobre lo que se leyó: si otra petición lo escribió antes,
  // manda el suyo.
  const updated = await prisma.chatbotClient.updateMany({
    where: { id: client.id, stripeCustomerId: client.stripeCustomerId },
    data: { stripeCustomerId: created.id },
  });
  if (updated.count === 0) {
    const reread = await prisma.chatbotClient.findUnique({
      where: { id: client.id },
      select: { stripeCustomerId: true },
    });
    return reread?.stripeCustomerId ?? created.id;
  }
  return created.id;
}

/** El cliente de Stripe compartido por el tenant NO es de este negocio: con él,
 *  el portal de pago enseñaría (y dejaría cancelar) lo de todos los demás. */
function isOwnStripeCustomer(client: {
  stripeCustomerId: string | null;
  tenant?: { stripeCustomerId: string | null } | null;
}): boolean {
  return Boolean(client.stripeCustomerId) && client.stripeCustomerId !== (client.tenant?.stripeCustomerId ?? null);
}

// ---------------------------------------------------------------------------
// Subscription sync (called from webhook)
// ---------------------------------------------------------------------------

/**
 * Upsert a Subscription row from a Stripe subscription object. Resolves
 * the local ClientProduct via the Stripe subscription.metadata link —
 * the Checkout / billing flow stores kairikos_client_product_id there
 * when creating the Stripe Subscription.
 *
 * Idempotent: the Subscription.stripe_id UNIQUE constraint makes the
 * upsert naturally retry-safe.
 */
export async function syncSubscriptionFromStripe(s: Stripe.Subscription): Promise<void> {
  const metadataCpId = (s.metadata?.kairikos_client_product_id ?? null) as string | null;
  if (!metadataCpId) {
    throw new Error('stripe_subscription_missing_kairikos_client_product_id');
  }
  const known = await prisma.subscription.findUnique({
    where: { stripeId: s.id },
    select: { id: true, clientProductId: true, status: true },
  });
  // Cancelada es definitivo en Stripe: un `updated` que llega tarde, después
  // del `deleted`, no la resucita.
  if (known?.status === 'canceled' && s.status !== 'canceled') return;

  // La fila manda sobre el metadato: al cambiar de escalón la suscripción se
  // reengancha a la contratación nueva y el metadato sigue citando la vieja.
  const cpId = known?.clientProductId ?? metadataCpId;
  const clientProduct = await prisma.clientProduct.findUnique({
    where: { id: cpId },
    select: { id: true, clientId: true, tenantId: true },
  });
  if (!clientProduct) {
    throw new Error(`client_product_not_found:${cpId}`);
  }

  const item = s.items.data[0];
  const priceId = item?.price?.id ?? null;
  const amountCents = item?.price?.unit_amount ?? null;
  const currency = item?.price?.currency ?? 'eur';
  // Pago anual (01/10/2026): amountCents es el importe del PERIODO. Sin el
  // intervalo al lado, el MRR contaría un año entero como un mes.
  const billingInterval = item?.price?.recurring?.interval === 'year' ? 'year' : 'month';

  // WP-19 — ClientProduct.tenantId is still nullable pre-WP-09-for-
  // ClientProduct (see that column's own comment). `?? ''` used to
  // insert an empty string into a required @db.Uuid column, which
  // Postgres would reject as invalid UUID syntax anyway — but silently,
  // deep inside a webhook retry loop, instead of a clear error at the
  // one point that actually knows what's wrong. Fail explicitly here.
  if (!clientProduct.tenantId) {
    throw new Error(`client_product_missing_tenant_id:${clientProduct.id}`);
  }

  const period = subscriptionPeriod(s);
  const mirror = {
    status: s.status,
    currentPeriodStart: toDate(period.start),
    currentPeriodEnd: toDate(period.end),
    cancelAtPeriodEnd: Boolean(s.cancel_at_period_end),
    canceledAt: toDate(s.canceled_at ?? null),
    stripePriceId: priceId,
    amountCents,
    billingInterval,
    currency,
    metadata: s.metadata as Prisma.InputJsonValue,
  };
  const stripeCustomerId = typeof s.customer === 'string' ? s.customer : s.customer.id;

  // Volver a contratar tras una baja reaprovecha la contratación —de ella
  // cuelgan el perfil de SEO, la línea de Llamadas, la web…— y ya tiene la
  // fila de la suscripción anterior. `client_product_id` es único, así que
  // crear otra reventaba con P2002 en cada reintento (auditoría del
  // 26/12/2026): el cliente pagaba y el portal nunca se enteraba. La fila
  // pasa a reflejar la nueva; las facturas de la anterior siguen en Invoice.
  if (!known) {
    const previous = await prisma.subscription.findUnique({
      where: { clientProductId: clientProduct.id },
      select: { id: true, stripeId: true, status: true },
    });
    if (previous) {
      // Un evento atrasado de una suscripción ya sustituida: nada que hacer.
      if (SUBSCRIPTION_ENDED_STATUSES.has(s.status)) return;
      if (!SUBSCRIPTION_ENDED_STATUSES.has(previous.status) && previous.status !== 'incomplete') {
        await alertOperatorOfPayment(
          clientProduct.clientId,
          s.id,
          'suscripcion_duplicada',
          `La contratación ${clientProduct.id} ya tiene viva la suscripción ${previous.stripeId} y Stripe ha creado otra, ${s.id}. El cliente puede estar pagando dos veces: cancela una en Stripe.`,
        );
        return;
      }
      await prisma.subscription.update({
        where: { id: previous.id },
        data: { ...mirror, stripeId: s.id, stripeCustomerId, packCode: null, packAppliedAt: null },
      });
      return;
    }
  }

  await prisma.subscription.upsert({
    where: { stripeId: s.id },
    create: {
      tenantId: clientProduct.tenantId,
      clientId: clientProduct.clientId,
      clientProductId: clientProduct.id,
      stripeId: s.id,
      stripeCustomerId,
      ...mirror,
    },
    update: mirror,
  });

  if (SUBSCRIPTION_ENDED_STATUSES.has(s.status)) {
    await retireClientProductForEndedSubscription(clientProduct.id);
  } else if (known?.status === 'unpaid' && s.status === 'active') {
    await reactivateClientProductAfterPayment(clientProduct.id, clientProduct.clientId);
  }
}

/** Las versiones de la API de Stripe desde 2025-03-31 movieron el periodo de la
 *  suscripción a sus líneas. El endpoint del webhook fija SU versión, no la del
 *  SDK, así que se leen las dos formas. */
function subscriptionPeriod(s: Stripe.Subscription): { start: number | null; end: number | null } {
  type Period = { current_period_start?: number | null; current_period_end?: number | null };
  const top = s as unknown as Period;
  const line = s.items?.data?.[0] as unknown as Period | undefined;
  return {
    start: top.current_period_start ?? line?.current_period_start ?? null,
    end: top.current_period_end ?? line?.current_period_end ?? null,
  };
}

/** Un cobro que el portal no puede cuadrar solo. Best-effort: el aviso nunca
 *  tumba el webhook. */
async function alertOperatorOfPayment(clientId: string, reference: string, kind: string, detail: string): Promise<void> {
  logError(`stripe_billing.${kind}`, new Error(detail), { reference });
  try {
    const { notifyOperatorOfExecutionFailure } = await import('./operator-notify');
    await notifyOperatorOfExecutionFailure({ clientId, executionId: reference, workflowName: `cobros:${kind}`, error: detail });
  } catch {
    // logError ya lo ha dejado escrito.
  }
}

/**
 * Quien paga una suscripción que se dio por impagada recupera el producto.
 * Solo si lo apagó el propio impago ('system:stripe'): una baja del operador
 * no se deshace porque entre un pago.
 */
async function reactivateClientProductAfterPayment(clientProductId: string, clientId: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.clientProduct.updateMany({
        where: { id: clientProductId, status: 'cancelled', changedBy: 'system:stripe' },
        data: { status: 'active', cancelledAt: null, changedAt: new Date() },
      });
      if (count === 0) return;
      const cp = await tx.clientProduct.findUniqueOrThrow({
        where: { id: clientProductId },
        select: { clientId: true, productId: true, tenantId: true },
      });
      await tx.clientProductAudit.create({
        data: {
          clientProductId,
          ...cp,
          action: 'reactivate',
          statusBefore: 'cancelled',
          statusAfter: 'active',
          actorId: 'system:stripe',
        },
      });
    });
  } catch (err) {
    // El índice único: ya contrató otra vez el mismo producto.
    await alertOperatorOfPayment(
      clientId,
      clientProductId,
      'pago_sin_reactivar',
      `Se ha pagado una suscripción impagada pero no se pudo reactivar la contratación ${clientProductId}: ${err instanceof Error ? err.message : 'error'}`,
    );
  }
}

/**
 * Los estados de Stripe en los que la suscripción ya no se va a cobrar.
 * 'past_due' NO está: Stripe sigue reintentando el cobro, y cortar el
 * servicio al primer fallo de tarjeta sería castigar a quien solo tiene la
 * tarjeta caducada. Cuando se agotan los reintentos, Stripe la pasa a
 * 'canceled' o a 'unpaid' (según la configuración de la cuenta), y ahí sí.
 */
export const SUBSCRIPTION_ENDED_STATUSES: ReadonlySet<string> = new Set(['canceled', 'unpaid', 'incomplete_expired']);

/**
 * Apaga el producto cuando su suscripción de Stripe se ha terminado.
 *
 * Revisión de seguridad del 30/09/2026: hasta hoy, cancelar en Stripe solo
 * marcaba la fila Subscription como cancelada; el ClientProduct seguía
 * 'active', y el acceso (isProductContracted) mira ESE estado. Un cliente
 * que se daba de baja seguía usando el producto gratis, indefinidamente, y
 * nada lo avisaba.
 *
 * Hace lo mismo que la baja del operador (PATCH
 * /api/admin/portal/client-products/[id]): estado, fecha y una fila de
 * auditoría 'retire', con 'system:stripe' como autor. Idempotente: un
 * producto ya cancelado no se toca, así que los reintentos del webhook no
 * duplican la auditoría.
 */
export async function retireClientProductForEndedSubscription(clientProductId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const cp = await tx.clientProduct.findUnique({
      where: { id: clientProductId },
      select: { id: true, clientId: true, productId: true, tenantId: true, status: true },
    });
    if (!cp || cp.status === 'cancelled') return false;
    const now = new Date();
    await tx.clientProduct.update({
      where: { id: cp.id },
      data: { status: 'cancelled', cancelledAt: now, changedBy: 'system:stripe', changedAt: now },
    });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: cp.id,
        clientId: cp.clientId,
        productId: cp.productId,
        tenantId: cp.tenantId,
        action: 'retire',
        statusBefore: cp.status,
        statusAfter: 'cancelled',
        actorId: 'system:stripe',
      },
    });
    return true;
  });
}

/**
 * Delete a Subscription row when the Stripe subscription is removed
 * permanently (canceled + deleted). Soft delete is the safer default —
 * we leave the row for audit unless the caller asks for hard delete.
 *
 * Y apaga el producto (ver retireClientProductForEndedSubscription). Si la
 * fila Subscription no existe todavía, se busca el producto por el metadato
 * que el alta guarda en Stripe, que es el mismo vínculo que usa la sync.
 */
export async function deleteSubscriptionFromStripe(stripeId: string, metadataClientProductId?: string | null): Promise<void> {
  const row = await prisma.subscription
    .update({
      where: { stripeId },
      data: { status: 'canceled', canceledAt: new Date() },
      select: { clientProductId: true },
    })
    .catch(() => null);
  if (row) {
    await retireClientProductForEndedSubscription(row.clientProductId);
    return;
  }
  if (!metadataClientProductId) return;
  // Sin fila propia pero con otra suscripción en la contratación: esta es una
  // antigua ya sustituida (el cliente volvió a contratar). Apagar el producto
  // aquí le cortaría el servicio que sí está pagando.
  const current = await prisma.subscription.findUnique({
    where: { clientProductId: metadataClientProductId },
    select: { id: true },
  });
  if (current) return;
  await retireClientProductForEndedSubscription(metadataClientProductId);
}

/**
 * Corta el cobro en Stripe de una contratación que el operador da de baja.
 * Auditoría del 26/12/2026: la baja solo cambiaba el portal, y Stripe seguía
 * cobrando un servicio que ya no se prestaba.
 *
 * Se llama ANTES de tocar la base de datos: si Stripe no responde, la baja no
 * se hace y el operador lo ve, en vez de quedar a medias.
 */
export async function stopStripeBillingForClientProduct(
  clientProductId: string,
): Promise<{ ok: true; cancelledSubscription: boolean } | { ok: false; error: 'stripe_cancel_failed' }> {
  const cp = await prisma.clientProduct.findUnique({
    where: { id: clientProductId },
    select: { status: true, checkoutSessionId: true, subscription: { select: { id: true, stripeId: true, status: true } } },
  });
  if (!cp) return { ok: true, cancelledSubscription: false };

  if (cp.status === 'pending_payment' && cp.checkoutSessionId) {
    const closed = await closeCheckoutSession(cp.checkoutSessionId);
    if (closed !== 'closed') return { ok: false, error: 'stripe_cancel_failed' };
  }

  const sub = cp.subscription;
  // 'unpaid' sigue viva en Stripe aunque el portal ya la dé por terminada.
  if (!sub || sub.status === 'canceled' || sub.status === 'incomplete_expired') {
    return { ok: true, cancelledSubscription: false };
  }
  try {
    const stripe = await getStripe();
    await stripe.subscriptions.cancel(sub.stripeId);
  } catch (err) {
    // Ya no existe en Stripe (o ya estaba cancelada): no queda nada que cobrar.
    if ((err as { code?: string } | null)?.code !== 'resource_missing') {
      logError('stripe_billing.cancel_failed', err, { clientProductId });
      return { ok: false, error: 'stripe_cancel_failed' };
    }
  }
  await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'canceled', canceledAt: new Date() } });
  return { ok: true, cancelledSubscription: true };
}

/** Cierra una página de pago abierta. 'paid' = ya se completó: no hay que abrir
 *  otra. 'unknown' = Stripe no contestó, y ante la duda no se cobra dos veces. */
export async function closeCheckoutSession(sessionId: string): Promise<'closed' | 'paid' | 'unknown'> {
  try {
    const stripe = await getStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.status === 'complete') return 'paid';
    if (session.status === 'open') await stripe.checkout.sessions.expire(sessionId);
    return 'closed';
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'resource_missing') return 'closed';
    logError('stripe_billing.close_checkout_failed', err, { sessionId });
    return 'unknown';
  }
}

// ---------------------------------------------------------------------------
// Invoice sync
// ---------------------------------------------------------------------------

/** Igual que el periodo: desde la API 2025-03-31 la suscripción de una factura
 *  va en `parent.subscription_details`. */
function invoiceSubscriptionId(i: Stripe.Invoice): string | null {
  const nested = (i as unknown as { parent?: { subscription_details?: { subscription?: string | { id: string } } } }).parent
    ?.subscription_details?.subscription;
  const ref = i.subscription ?? nested ?? null;
  return typeof ref === 'string' ? ref : (ref?.id ?? null);
}

export async function syncInvoiceFromStripe(i: Stripe.Invoice): Promise<void> {
  // `invoice.upcoming` es una previsión y no tiene id: guardarla con '' haría
  // que las de todos los clientes compartieran la misma fila.
  if (!i.id) return;
  const subId = invoiceSubscriptionId(i);

  let tenantId: string;
  let clientId: string;
  let link: { subscriptionId: string; clientProductId: null } | { subscriptionId: null; clientProductId: string };

  if (subId) {
    const find = () =>
      prisma.subscription.findUnique({
        where: { stripeId: subId },
        select: { id: true, tenantId: true, clientId: true },
      });
    let subscription = await find();
    if (!subscription) {
      // Stripe no garantiza el orden: la factura puede llegar antes que su
      // suscripción. Antes se descartaba dándola por procesada, y la primera
      // factura del cliente no aparecía nunca. Se trae la suscripción y se
      // guarda primero; si no es nuestra, se ignora como siempre.
      const stripe = await getStripe();
      const remote = await stripe.subscriptions.retrieve(subId);
      if (!remote.metadata?.kairikos_client_product_id) return;
      await syncSubscriptionFromStripe(remote);
      subscription = await find();
      if (!subscription) return;
    }
    tenantId = subscription.tenantId;
    clientId = subscription.clientId;
    link = { subscriptionId: subscription.id, clientProductId: null };
  } else {
    // WP-19 — a one-time-purchase invoice (createOneTimeInvoice below)
    // has no Stripe subscription at all. Resolve the ClientProduct via
    // the same kairikos_client_product_id metadata link
    // syncSubscriptionFromStripe uses for subscriptions.
    const cpId = (i.metadata?.kairikos_client_product_id ?? null) as string | null;
    if (!cpId) {
      // Not a Kairikos-created invoice (e.g. a manual one from the
      // Stripe dashboard) — nothing to link it to.
      return;
    }
    const clientProduct = await prisma.clientProduct.findUnique({
      where: { id: cpId },
      select: { id: true, tenantId: true, clientId: true },
    });
    if (!clientProduct) return;
    if (!clientProduct.tenantId) {
      throw new Error(`client_product_missing_tenant_id:${clientProduct.id}`);
    }
    tenantId = clientProduct.tenantId;
    clientId = clientProduct.clientId;
    link = { subscriptionId: null, clientProductId: clientProduct.id };
  }

  await prisma.invoice.upsert({
    where: { stripeId: i.id },
    create: {
      tenantId,
      clientId,
      ...link,
      stripeId: i.id,
      status: i.status ?? 'draft',
      number: i.number ?? null,
      amountDueCents: i.amount_due ?? 0,
      amountPaidCents: i.amount_paid ?? 0,
      currency: i.currency ?? 'eur',
      issuedAt: toDate(i.created),
      dueAt: toDate(i.due_date ?? null),
      paidAt: toDate(i.status === 'paid' ? (i.status_transitions?.paid_at ?? i.created) : null),
      periodStart: toDate(i.period_start ?? null),
      periodEnd: toDate(i.period_end ?? null),
      hostInvoiceUrl: i.hosted_invoice_url ?? null,
      invoicePdfUrl: i.invoice_pdf ?? null,
      metadata: (i.metadata ?? {}) as Prisma.InputJsonValue,
      invoiceRole: (i.metadata?.kairikos_invoice_role ?? null) as string | null,
    },
    update: {
      status: i.status ?? 'draft',
      number: i.number ?? null,
      amountDueCents: i.amount_due ?? 0,
      amountPaidCents: i.amount_paid ?? 0,
      paidAt: toDate(i.status === 'paid' ? (i.status_transitions?.paid_at ?? i.created) : null),
      hostInvoiceUrl: i.hosted_invoice_url ?? null,
      invoicePdfUrl: i.invoice_pdf ?? null,
      invoiceRole: (i.metadata?.kairikos_invoice_role ?? null) as string | null,
    },
  });
}

/**
 * WP-19 — create + finalize a one-off Stripe Invoice for a one-time-
 * purchase product (no recurring price — e.g. the web platform's pago
 * único). Mirrors the existing subscription checkout's "payment
 * collected out-of-band" shape: `collection_method: 'send_invoice'`
 * makes Stripe email the customer a payment link and starts the invoice
 * as 'open' rather than auto-charging a stored payment method; the
 * `invoice.paid` webhook (already wired in stripe-webhook.ts's dispatch)
 * flips it to 'paid' via syncInvoiceFromStripe above once the client
 * pays.
 *
 * The `kairikos_client_product_id` metadata is what lets
 * syncInvoiceFromStripe resolve this invoice back to a ClientProduct
 * with no Subscription to go through.
 */
export async function createOneTimeInvoice(params: {
  clientProductId: string;
  stripeCustomerId: string;
  stripeSetupPriceId: string;
  metadata: Record<string, string>;
  idempotencyKey?: string;
}): Promise<Stripe.Invoice> {
  const stripe = await getStripe();
  const key = (step: string) => (params.idempotencyKey ? { idempotencyKey: `${params.idempotencyKey}:${step}` } : undefined);
  const draft = await createDraftInvoice(stripe, params.stripeCustomerId, params.metadata, key('draft'));
  await stripe.invoiceItems.create({
    customer: params.stripeCustomerId,
    invoice: draft.id,
    price: params.stripeSetupPriceId,
  }, key('item'));
  return stripe.invoices.finalizeInvoice(draft.id, {}, key('finalize'));
}

async function createDraftInvoice(
  stripe: Stripe,
  stripeCustomerId: string,
  metadata: Record<string, string>,
  requestOptions?: Stripe.RequestOptions,
  // 17/12/2026 — pie impreso en la factura (PDF y página de Stripe). Las de
  // presupuesto de web llevan ahí los datos de la transferencia.
  footer?: string,
): Promise<Stripe.Invoice> {
  return stripe.invoices.create(
    {
      customer: stripeCustomerId,
      collection_method: 'send_invoice',
      days_until_due: 14,
      auto_advance: false,
      metadata,
      ...(footer ? { footer } : {}),
    },
    requestOptions,
  );
}

// ---------------------------------------------------------------------------
// Web quote billing (WP-XX) — custom-priced 'web' invoices, no catalog
// Price object involved at all (amount decided per project, not per tier).
// ---------------------------------------------------------------------------

/**
 * WP-XX — invoice for an ACCEPTED WebQuote. Same draft→item→finalize
 * shape as createOneTimeInvoice, but the invoice item carries an ad-hoc
 * `amount`/`currency`/`description` instead of a `price` — confirmed
 * supported by the installed Stripe SDK's InvoiceItemCreateParams with
 * no Price/Product pre-provisioning required, because every 'web'
 * project has its own one-off amount, never a catalog tier.
 */
export async function createWebQuoteInvoice(params: {
  stripeCustomerId: string;
  amountCents: number;
  currency: string;
  description: string;
  metadata: Record<string, string>;
  // Revisión de seguridad del 22/09/2026 — dos clics seguidos en
  // "aceptar", o el cliente aceptando mientras un operador pulsa
  // "generar factura", creaban DOS facturas en Stripe: los dos llamantes
  // veían el presupuesto en 'accepted' antes de que ninguno lo moviera.
  // Con la misma clave, Stripe devuelve la factura ya creada (o rechaza
  // la llamada simultánea) en vez de crear otra. Stripe guarda la clave
  // 24 h, que es de sobra para esa carrera; un reintento días después de
  // un fallo real crea una factura nueva, que es lo correcto.
  idempotencyKey?: string;
  /** 17/12/2026 — los datos de la transferencia (lib/web-transfer.ts). */
  footer?: string;
}): Promise<Stripe.Invoice> {
  const stripe = await getStripe();
  const key = (step: string) => (params.idempotencyKey ? { idempotencyKey: `${params.idempotencyKey}:${step}` } : undefined);
  const draft = await createDraftInvoice(stripe, params.stripeCustomerId, params.metadata, key('draft'), params.footer);
  await stripe.invoiceItems.create(
    {
      customer: params.stripeCustomerId,
      invoice: draft.id,
      amount: params.amountCents,
      currency: params.currency,
      description: params.description,
    },
    key('item'),
  );
  return stripe.invoices.finalizeInvoice(draft.id!, {}, key('finalize'));
}

export type MarkInvoicePaidManuallyError =
  | { kind: 'invoice_not_found' }
  | { kind: 'already_paid' }
  | { kind: 'stripe_error'; detail: string };

/**
 * WP-XX — operator-initiated "this was paid by bank transfer / cash, not
 * through Stripe" action. Delegates the actual "mark paid" to Stripe
 * itself (`invoices.pay({paid_out_of_band: true})`) rather than writing
 * Invoice.status locally — that keeps syncInvoiceFromStripe the ONE
 * place that ever decides an invoice is paid (the resulting invoice.paid
 * webhook re-syncs status/paidAt/amountPaidCents exactly like an online
 * payment would).
 *
 * Writes paymentChannel/paymentReference/markedPaidBy* to Prisma BEFORE
 * calling Stripe, not after: stripe.invoices.pay() can cause Stripe to
 * deliver the invoice.paid webhook to our own endpoint while this
 * function is still running (it's a real network round trip, no
 * ordering guarantee with our own subsequent writes). Writing after
 * would leave a real window where the invoice already reads 'paid' via
 * the webhook but paymentChannel is still null — indistinguishable from
 * an online Stripe payment. Writing before closes that window entirely.
 */
export async function markInvoicePaidManually(params: {
  invoiceId: string;
  channel: 'transfer' | 'cash';
  reference: string;
  markedByOperatorId: string;
}): Promise<{ ok: true } | { ok: false; error: MarkInvoicePaidManuallyError }> {
  const invoice = await prisma.invoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice) return { ok: false, error: { kind: 'invoice_not_found' } };
  if (invoice.status === 'paid') return { ok: false, error: { kind: 'already_paid' } };

  const webQuote = await prisma.webQuote.findUnique({ where: { clientProductId: invoice.clientProductId ?? '' } });

  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        paymentChannel: params.channel,
        paymentReference: params.reference,
        markedPaidByOperatorId: params.markedByOperatorId,
        markedPaidAt: new Date(),
      },
    });
    if (webQuote) {
      await tx.webQuoteAudit.create({
        data: {
          webQuoteId: webQuote.id,
          action: 'mark_paid_started',
          actorType: 'operator',
          actorOperatorId: params.markedByOperatorId,
          metadata: { channel: params.channel, reference: params.reference },
        },
      });
    }
  });

  try {
    const stripe = await getStripe();
    await stripe.invoices.pay(invoice.stripeId, { paid_out_of_band: true });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown';
    if (webQuote) {
      await prisma.webQuoteAudit
        .create({
          data: {
            webQuoteId: webQuote.id,
            action: 'mark_paid_failed',
            actorType: 'operator',
            actorOperatorId: params.markedByOperatorId,
            metadata: { detail },
          },
        })
        .catch(() => {});
    }
    return { ok: false, error: { kind: 'stripe_error', detail } };
  }

  await prisma.invoice.update({ where: { id: invoice.id }, data: { paidOutOfBand: true } });
  if (webQuote) {
    await prisma.webQuoteAudit.create({
      data: {
        webQuoteId: webQuote.id,
        action: 'mark_paid_succeeded',
        actorType: 'operator',
        actorOperatorId: params.markedByOperatorId,
      },
    });
  }
  return { ok: true };
}

export type VoidWebQuoteInvoiceError =
  | { kind: 'invoice_not_found' }
  | { kind: 'already_paid' }
  | { kind: 'stripe_error'; detail: string };

/**
 * WebQuote v2 — voids a not-yet-paid invoice (draft/open), the Stripe
 * counterpart to "cancelar un presupuesto ya facturado". Stripe rejects
 * voidInvoice on a paid invoice (that needs a refund instead — out of
 * scope, see canVoidInvoice's comment), so this re-checks the local
 * Invoice.status as defense in depth before calling Stripe. On success,
 * syncs the local mirror immediately (same reasoning as invoice
 * creation: the operator UI shouldn't have to wait for the
 * invoice.voided webhook to see status='void').
 */
export async function voidWebQuoteInvoice(params: {
  invoiceId: string;
}): Promise<{ ok: true } | { ok: false; error: VoidWebQuoteInvoiceError }> {
  const invoice = await prisma.invoice.findUnique({ where: { id: params.invoiceId } });
  if (!invoice) return { ok: false, error: { kind: 'invoice_not_found' } };
  if (invoice.status === 'paid') return { ok: false, error: { kind: 'already_paid' } };

  try {
    const stripe = await getStripe();
    const voided = await stripe.invoices.voidInvoice(invoice.stripeId);
    await syncInvoiceFromStripe(voided);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown';
    return { ok: false, error: { kind: 'stripe_error', detail } };
  }

  return { ok: true };
}

/** Metadata de Stripe (siempre texto) → entero ≥ 1, o null. */
function parsePositiveInt(value: string | undefined | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}

/**
 * `invoice.paid` — the single entrypoint that reacts to a WebQuote invoice
 * being paid, by any channel (online via Stripe, or manually via
 * markInvoicePaidManually above — both converge on this same event).
 * Branches on invoice.metadata.kairikos_invoice_role (WebQuote v2 — deposit
 * + final):
 *   - 'deposit': only the deposit was paid. Flips WebQuote to
 *     'deposit_paid' but deliberately does NOT touch ClientProduct — per
 *     the confirmed design, the product only becomes 'active' once the
 *     FULL amount is collected, not on the deposit alone.
 *   - 'installment' (17/12/2026, pagos por transferencia): un pago
 *     intermedio (el 2 de 3). Igual que 'deposit', pero desde
 *     'invoiced_final'. Los dos anotan installmentsPaid con el
 *     kairikos_installment de la factura.
 *   - 'final' | 'full' | absent (old invoices with no role metadata):
 *     unchanged v1 behavior — flips ClientProduct to 'active' and
 *     WebQuote to 'paid' (y installmentsPaid = n, si la factura lo trae).
 * Doubly defensive either way: bails unless the ClientProduct is still
 * 'quote_pending' AND is actually a 'web' product, so this never touches
 * an unrelated ClientProduct if some future flow reuses the same
 * metadata key differently.
 */
export async function activateClientProductFromWebQuotePayment(invoice: Stripe.Invoice): Promise<void> {
  const cpId = (invoice.metadata?.kairikos_client_product_id ?? null) as string | null;
  if (!cpId) return;
  const cp = await prisma.clientProduct.findUnique({
    where: { id: cpId },
    select: { id: true, clientId: true, productId: true, tenantId: true, status: true, product: { select: { code: true } } },
  });
  if (!cp || cp.status !== 'quote_pending' || cp.product.code !== 'web') return;

  const webQuote = await prisma.webQuote.findUnique({ where: { clientProductId: cpId } });
  if (!webQuote) return;

  const role = (invoice.metadata?.kairikos_invoice_role ?? 'full') as 'full' | 'deposit' | 'installment' | 'final';
  // 17/12/2026 — pagos por transferencia: qué pago es esta factura y de
  // cuántos. Ausentes en las facturas anteriores (adelanto + saldo).
  const installment = parsePositiveInt(invoice.metadata?.kairikos_installment);
  const installments = parsePositiveInt(invoice.metadata?.kairikos_installments);

  // Un pago que no es el último: se apunta, pero la web NO se activa — solo
  // se activa con el importe completo cobrado. 'deposit' es el primero (desde
  // invoiced_deposit); 'installment', uno intermedio (desde invoiced_final).
  if (role === 'deposit' || role === 'installment') {
    const expectedStatus = role === 'deposit' ? 'invoiced_deposit' : 'invoiced_final';
    if (webQuote.status !== expectedStatus) return;
    const paidIndex =
      installment ?? (role === 'deposit' ? 1 : Math.max(1, webQuote.installmentsPaid) + 1);
    await prisma.$transaction(async (tx) => {
      await tx.webQuote.update({
        where: { id: webQuote.id },
        data: { status: 'deposit_paid', installmentsPaid: paidIndex },
      });
      await tx.webQuoteAudit.create({
        data: {
          webQuoteId: webQuote.id,
          action: 'deposit_paid',
          actorType: 'system',
          actorEmail: 'stripe:invoice.paid',
          metadata: { installment: paidIndex, installments },
        },
      });
    });
    return;
  }

  if (webQuote.status === 'paid') return;

  await prisma.$transaction(async (tx) => {
    const updated = await tx.clientProduct.update({
      where: { id: cpId },
      data: { status: 'active', subscribedAt: new Date() },
    });
    // Fase 4 multi-instancia — la contratación apunta a su negocio. Al
    // ACTIVARSE y no al crearse: un presupuesto que nunca se paga no debe
    // dejar un negocio huérfano. Ver lib/client-site.ts.
    const site = await assignSiteToNewContract(tx, {
      clientId: updated.clientId,
      tenantId: updated.tenantId,
      clientProductId: updated.id,
      productCode: 'web',
    });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: updated.id,
        clientId: updated.clientId,
        productId: updated.productId,
        tenantId: updated.tenantId,
        action: 'web_quote_paid',
        statusBefore: 'quote_pending',
        statusAfter: 'active',
        actorId: 'stripe:invoice.paid',
      },
    });
    await tx.webQuote.update({
      where: { id: webQuote.id },
      data: { status: 'paid', ...(installments ? { installmentsPaid: installments } : {}) },
    });
    await tx.webQuoteAudit.create({
      data: {
        webQuoteId: webQuote.id,
        action: 'paid',
        actorType: 'system',
        actorEmail: 'stripe:invoice.paid',
        ...(installments ? { metadata: { installment: installment ?? installments, installments } } : {}),
      },
    });
    // 11/11/2026 — el presupuesto traía cuota de mantenimiento: queda como
    // oferta en la página de la web, y el cliente la activa guardando su
    // tarjeta (lib/custom-care.ts). Aquí, y no al aceptar, porque hasta que
    // la web está pagada no tiene sitio, y el mantenimiento va por sitio.
    if (webQuote.monthlyCents) {
      const offer = await createCustomCareOffer(tx, {
        clientId: updated.clientId,
        tenantId: updated.tenantId,
        clientSiteId: site.clientSiteId,
        priceCents: webQuote.monthlyCents,
        trialMonths: webQuote.monthlyStartsAfterMonths,
        actorId: 'stripe:invoice.paid',
      });
      if (!offer.ok) {
        // No se deshace el pago de la web por esto: el operador ve la web sin
        // oferta y la crea a mano desde la ficha del cliente.
        logError('web_quote_paid.custom_care_offer_failed', new Error(offer.error), { webQuoteId: webQuote.id }, 'warn');
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Self-serve checkout (WP-30) — activate/expire a ClientProduct created in
// 'pending_payment' state by POST /api/portal/billing/checkout, driven by
// the Checkout Session's own lifecycle events.
// ---------------------------------------------------------------------------

/**
 * `checkout.session.completed` — flips the ClientProduct the checkout
 * route pre-created (status='pending_payment') to 'active'. Guarded on
 * the current status still being 'pending_payment' so a duplicate/
 * out-of-order webhook delivery, or a session that completes after an
 * operator has already changed the row some other way, is a no-op rather
 * than clobbering state. Not every Checkout Session is a Kairikos
 * self-serve one (there is exactly one caller today, but Stripe accounts
 * can have other sessions), so a missing `kairikos_client_product_id` is
 * silently ignored, not an error.
 */
export async function activateClientProductFromCheckout(session: Stripe.Checkout.Session): Promise<void> {
  const cpId = (session.metadata?.kairikos_client_product_id ?? null) as string | null;
  if (!cpId) return;
  const cp = await prisma.clientProduct.findUnique({
    where: { id: cpId },
    select: {
      status: true,
      checkoutSessionId: true,
      clientId: true,
      tenantId: true,
      product: { select: { code: true, tier: true } },
    },
  });
  if (!cp) return;
  // Con métodos lentos (domiciliación) la página se completa ANTES de cobrar:
  // el producto se activa cuando llega checkout.session.async_payment_succeeded.
  if (session.payment_status === 'unpaid') return;

  // Auditoría del 26/12/2026 — los pasos de después de activar (perfil de SEO,
  // línea de Llamadas, la web comprada…) se perdían si el proceso moría entre
  // medias: el reintento de Stripe veía 'active' y salía aquí. Ahora el
  // reintento de LA MISMA sesión los repite; todos son idempotentes.
  const isRetry = cp.status === 'active' && cp.checkoutSessionId === session.id;
  if (!isRetry && cp.status !== 'pending_payment') {
    if (cp.checkoutSessionId) {
      await alertOperatorOfPayment(
        cp.clientId,
        session.id,
        'pago_sin_activar',
        `Stripe ha cobrado la sesión ${session.id}, pero la contratación ${cpId} está en '${cp.status}'. Puede ser un segundo pago: revisa si hay que devolverlo o activar el producto.`,
      );
    }
    return;
  }

  if (!isRetry) await prisma.$transaction(async (tx) => {
    const updated = await tx.clientProduct.update({
      where: { id: cpId },
      data: { status: 'active', subscribedAt: new Date() },
    });
    // Fase 4 multi-instancia — la contratación apunta a su negocio. Al
    // ACTIVARSE y no al crearse: un pago abandonado deja la contratación en
    // pending_payment para siempre, y asignarle negocio al crearla dejaría
    // sitios huérfanos. Ver lib/client-site.ts.
    await assignSiteToNewContract(tx, {
      clientId: updated.clientId,
      tenantId: updated.tenantId,
      clientProductId: updated.id,
      productCode: cp.product.code,
    });
    // 03/12/2026 — mismo traspaso que el alta de operador: comprar Premium
    // tras dar de baja Pro (o volver a comprar el mismo escalón) trae la
    // configuración del chatbot cancelado del mismo negocio. Ver
    // lib/chatbot-config-carryover.ts.
    if (cp.product.code === 'chatbot') {
      await carryOverChatbotConfigOnActivation(tx, {
        clientProductId: updated.id,
        actorId: 'stripe:checkout.session.completed',
      });
    }
    await tx.clientProductAudit.create({
      data: {
        clientProductId: updated.id,
        clientId: updated.clientId,
        productId: updated.productId,
        tenantId: updated.tenantId,
        action: 'checkout_completed',
        statusBefore: 'pending_payment',
        statusAfter: 'active',
        actorId: 'stripe:checkout.session.completed',
      },
    });
  });

  // Fase 6 — 'recall' no arranca solo con el ClientProduct activo: su
  // onboarding entero vive en RecallSubscription, y nada más en el
  // repositorio crea esa fila. Corre DESPUÉS de que la transacción de
  // arriba confirme — anidar una transacción dentro de otra no es lo que
  // ensureRecallSubscription necesita, y esto no es parte de "cobrar",
  // es un efecto posterior (mismo criterio que el aviso config_complete
  // de wizard-review.ts).
  if (cp.product.code === 'recall') {
    await ensureRecallSubscription(
      prisma,
      { clientId: cp.clientId, clientProductId: cpId, tenantId: cp.tenantId },
      { type: 'system', source: 'stripe_checkout' },
    );
  }

  // Fase 6 — mismo hueco que 'recall' para los otros tres productos con
  // perfil propio: sin este hook, SeoProfile/ProspectingCampaign/
  // LeadQualificationProfile solo nacían cuando el cliente guardaba su
  // formulario por primera vez (ver product-onboarding.ts). Corre, igual
  // que ensureRecallSubscription arriba, DESPUÉS de que la transacción
  // que activa el ClientProduct confirme.
  if (cp.product.code === 'seo') {
    await ensureSeoProfile(
      prisma,
      { clientId: cp.clientId, clientProductId: cpId, tenantId: cp.tenantId },
      { type: 'system', source: 'stripe_checkout' },
    );
  }
  if (cp.product.code === 'prospecting') {
    await ensureProspectingCampaign(
      prisma,
      { clientId: cp.clientId, clientProductId: cpId, tenantId: cp.tenantId, tier: cp.product.tier },
      { type: 'system', source: 'stripe_checkout' },
    );
  }
  if (cp.product.code === 'leads') {
    await ensureLeadQualificationProfile(
      prisma,
      { clientId: cp.clientId, clientProductId: cpId, tenantId: cp.tenantId },
      { type: 'system', source: 'stripe_checkout' },
    );
  }
  // El resumen periódico de conversaciones, encendido desde el pago. Ver
  // ensureConversationDigestSchedule: es el único que nace activo.
  if (cp.product.code === 'chatbot') {
    await ensureConversationDigestSchedule(
      prisma,
      { clientId: cp.clientId, clientProductId: cpId, tenantId: cp.tenantId },
    );
  }
  // 25/10/2026 — una web comprada desde su borrador nace con ese contenido,
  // para que nadie tenga que buscar qué vio el cliente antes de pagar. Import
  // perezoso: web-self-serve arrastra la publicación por SFTP (ssh2), y este
  // módulo lo cargan casi todas las rutas de facturación.
  const draftToken = (session.metadata?.kairikos_web_draft_token ?? null) as string | null;
  if (cp.product.code === 'web' && draftToken) {
    const { resolveWebDraft, createClientWebsiteFromDraft } = await import('./web-self-serve');
    const seed = await resolveWebDraft(prisma, draftToken);
    if (seed) {
      const website = await createClientWebsiteFromDraft(prisma, {
        clientProductId: cpId,
        clientId: cp.clientId,
        tenantId: cp.tenantId,
        seed,
      });
      // No se lanza: Stripe reintentaría durante días un fallo que puede ser
      // permanente, y acabaría apagando el endpoint. Pero alguien ha pagado
      // una web que no existe, y eso no puede quedarse en un warn.
      if (!website.ok) {
        await alertOperatorOfPayment(cp.clientId, session.id, 'web_pagada_sin_crear', `La web de la contratación ${cpId} está pagada y no se pudo crear desde su borrador.`);
      }
    } else {
      logError('web_self_serve.draft_gone_after_payment', new Error('draft_not_found'), { clientProductId: cpId }, 'warn');
    }
  }
}

/**
 * `checkout.session.expired` — Stripe fires this when a session's payment
 * page is abandoned (no completion within its expiry window, ~24h by
 * default). Flips the pending ClientProduct to 'cancelled' rather than
 * leaving it stuck in 'pending_payment' forever — the AC this satisfies:
 * a failed/abandoned checkout must not leave the client in an ambiguous
 * half-activated state. `isProductContracted` (status='active' only)
 * already treats 'pending_payment' as "not contracted", so the client can
 * simply retry from /portal/productos without waiting for this event —
 * this is cleanup, not a blocker.
 */
export async function expireClientProductFromCheckout(session: Stripe.Checkout.Session): Promise<void> {
  const cpId = (session.metadata?.kairikos_client_product_id ?? null) as string | null;
  if (!cpId) return;
  const cp = await prisma.clientProduct.findUnique({ where: { id: cpId }, select: { status: true, customPriceCents: true, checkoutSessionId: true } });
  if (!cp || cp.status !== 'pending_payment') return;
  // Caduca una página de pago antigua, pero el cliente ya abrió otra: cancelar
  // aquí dejaría sin activar lo que está a punto de pagar.
  if (cp.checkoutSessionId && cp.checkoutSessionId !== session.id) return;
  // 11/11/2026 — una oferta de mantenimiento a medida (lib/custom-care.ts) la
  // creó un operador para este cliente, no el clic de comprar del cliente:
  // si abandona la página de pago, la oferta sigue ahí para reintentarlo.
  // Cancelarla le obligaría a pedir otra.
  if (cp.customPriceCents != null) return;

  await prisma.$transaction(async (tx) => {
    const updated = await tx.clientProduct.update({
      where: { id: cpId },
      data: { status: 'cancelled', cancelledAt: new Date() },
    });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: updated.id,
        clientId: updated.clientId,
        productId: updated.productId,
        tenantId: updated.tenantId,
        action: 'checkout_expired',
        statusBefore: 'pending_payment',
        statusAfter: 'cancelled',
        actorId: 'stripe:checkout.session.expired',
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Read paths — billing for client (single tenant) and overview for owner
// ---------------------------------------------------------------------------

export interface ClientBillingSummary {
  tenantId: string | null;
  customer: {
    stripeCustomerId: string | null;
    portalUrl: string | null;
  };
  subscriptions: Array<{
    id: string;
    clientProductId: string;
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    amountCents: number | null;
    billingInterval: string;
    // false: suscripción anterior al 26/12/2026, colgada del cliente de Stripe
    // compartido. El portal de pago de este cliente no la enseña.
    managedInPortal: boolean;
    product: { code: string; name: string; tier: string; priceCents: number; currency: string };
  }>;
  // WP-19 — a ClientProduct for a one-time-purchase product (no
  // recurring price) never gets a Subscription row, so it's invisible
  // in `subscriptions` above. Surfaced separately here so the client can
  // see and audit N ClientProducts total (recurring + one-time), not
  // just the recurring ones — AC: "la página de facturación los
  // desglosa".
  oneTimePurchases: Array<{
    clientProductId: string;
    product: { code: string; name: string; tier: string; setupFeeCents: number; currency: string };
    invoice: {
      status: string;
      amountDueCents: number;
      amountPaidCents: number;
      issuedAt: string | null;
      paidAt: string | null;
      invoicePdfUrl: string | null;
      hostInvoiceUrl: string | null;
    } | null;
  }>;
  upcomingInvoice: { amountDueCents: number; currency: string; dueAt: string | null } | null;
  recentInvoices: Array<{
    id: string;
    number: string | null;
    status: string;
    amountDueCents: number;
    amountPaidCents: number;
    currency: string;
    issuedAt: string | null;
    paidAt: string | null;
    invoicePdfUrl: string | null;
    hostInvoiceUrl: string | null;
  }>;
}

export async function getBillingForClient(clientId: string): Promise<ClientBillingSummary | null> {
  const client = await prisma.chatbotClient.findUnique({
    where: { id: clientId },
    select: {
      id: true,
      tenantId: true,
      stripeCustomerId: true,
      tenant: { select: { stripeCustomerId: true } },
      clientProducts: {
        where: { status: { in: ['active', 'paused', 'past_due'] } },
        orderBy: { subscribedAt: 'asc' },
        include: {
          product: { select: { code: true, name: true, tier: true, priceCents: true, setupFeeCents: true, currency: true } },
          subscription: true,
          // WP-19 — one-time-purchase ClientProducts have no
          // subscription; `take: 1` + newest-first picks the latest
          // attempt if a client somehow has more than one invoice here
          // (e.g. a failed one followed by a retry).
          invoices: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      },
    },
  });
  if (!client) return null;

  const stripeCustomerId = isOwnStripeCustomer(client) ? client.stripeCustomerId : null;
  const portalUrl = stripeCustomerId && (await isStripeConfigured())
    ? await getCustomerPortalUrl(stripeCustomerId)
    : null;

  const subscriptions = client.clientProducts
    .filter((cp) => cp.subscription)
    .map((cp) => ({
      id: cp.subscription!.id,
      clientProductId: cp.id,
      status: cp.subscription!.status,
      currentPeriodEnd: cp.subscription!.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: cp.subscription!.cancelAtPeriodEnd,
      amountCents: cp.subscription!.amountCents,
      billingInterval: cp.subscription!.billingInterval,
      managedInPortal: stripeCustomerId !== null && cp.subscription!.stripeCustomerId === stripeCustomerId,
      product: cp.product,
    }));

  // WP-19 — the complement of `subscriptions`: ClientProducts with no
  // Subscription row are, by construction, the one-time-purchase ones.
  const oneTimePurchases = client.clientProducts
    .filter((cp) => !cp.subscription)
    .map((cp) => {
      const invoice = cp.invoices[0];
      return {
        clientProductId: cp.id,
        product: cp.product,
        invoice: invoice
          ? {
              status: invoice.status,
              amountDueCents: invoice.amountDueCents,
              amountPaidCents: invoice.amountPaidCents,
              issuedAt: invoice.issuedAt?.toISOString() ?? null,
              paidAt: invoice.paidAt?.toISOString() ?? null,
              invoicePdfUrl: invoice.invoicePdfUrl,
              hostInvoiceUrl: invoice.hostInvoiceUrl,
            }
          : null,
      };
    });

  // La PRÓXIMA factura es la de la fecha más cercana. Antes se sumaban todas las
  // suscripciones y se enseñaba la fecha más lejana (auditoría del 26/12/2026).
  // Las que ya están de baja a fin de periodo no vuelven a cobrar.
  const due = subscriptions
    .filter((s) => (s.status === 'active' || s.status === 'trialing') && !s.cancelAtPeriodEnd)
    .map((s) => ({
      // 11/11/2026 — el importe real de la suscripción (precio pactado,
      // descuento o precio antiguo) manda sobre el del catálogo.
      amountDueCents: s.amountCents ?? s.product.priceCents,
      currency: s.product.currency,
      dueAt: s.currentPeriodEnd,
    }))
    .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'));
  const first = due[0];
  const upcoming = first
    ? {
        ...first,
        amountDueCents: due
          .filter((d) => d.dueAt?.slice(0, 10) === first.dueAt?.slice(0, 10))
          .reduce((sum, d) => sum + d.amountDueCents, 0),
      }
    : null;

  const recent = await prisma.invoice.findMany({
    where: { clientId: client.id },
    orderBy: { issuedAt: 'desc' },
    take: 12,
    select: { id: true, number: true, status: true, amountDueCents: true, amountPaidCents: true, currency: true, issuedAt: true, paidAt: true, invoicePdfUrl: true, hostInvoiceUrl: true },
  });

  return {
    tenantId: client.tenantId,
    customer: { stripeCustomerId, portalUrl },
    subscriptions,
    oneTimePurchases,
    upcomingInvoice: upcoming,
    recentInvoices: recent.map((i) => ({
      id: i.id,
      number: i.number,
      status: i.status,
      amountDueCents: i.amountDueCents,
      amountPaidCents: i.amountPaidCents,
      currency: i.currency,
      issuedAt: i.issuedAt?.toISOString() ?? null,
      paidAt: i.paidAt?.toISOString() ?? null,
      invoicePdfUrl: i.invoicePdfUrl,
      hostInvoiceUrl: i.hostInvoiceUrl,
    })),
  };
}

/**
 * MRR aggregation by product for the owner dashboard. Returns one row
 * per active Subscription, summed per product tier. Also returns the
 * subscriptions expiring in the next 14 days and the recent
 * cancellations.
 */
export interface OwnerBillingOverview {
  // WP-12 — keyed by Product.id, not by tier: tier is only unique WITHIN a
  // product's code now (Product.@@unique([code, tier])), so two different
  // products can share the same tier string (e.g. a hypothetical 'pro' on
  // both chatbot and web) without their MRR silently merging under one key.
  mrrByProductCents: Record<string, { productCode: string; productName: string; tier: string; mrrCents: number; activeSubscriptions: number }>;
  mrrTotalCents: number;
  expiringSoon: Array<{
    subscriptionId: string;
    clientId: string;
    clientName: string;
    productName: string;
    tier: string;
    currentPeriodEnd: string;
    amountCents: number | null;
  }>;
  recentCancellations: Array<{
    subscriptionId: string;
    clientId: string;
    clientName: string;
    productName: string;
    canceledAt: string;
  }>;
}

export async function getOwnerBillingOverview(): Promise<OwnerBillingOverview> {
  const now = new Date();
  const in14d = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

  const active = await prisma.subscription.findMany({
    where: { status: { in: ['active', 'trialing'] } },
    include: {
      client: { select: { id: true, name: true, companyName: true } },
      clientProduct: { include: { product: { select: { code: true, tier: true, name: true, priceCents: true } } } },
    },
  });

  const expiring = await prisma.subscription.findMany({
    where: {
      status: { in: ['active', 'trialing'] },
      currentPeriodEnd: { gte: now, lte: in14d },
    },
    orderBy: { currentPeriodEnd: 'asc' },
    include: {
      client: { select: { id: true, name: true, companyName: true } },
      clientProduct: { include: { product: { select: { code: true, tier: true, name: true, priceCents: true } } } },
    },
  });

  const recentCancellations = await prisma.subscription.findMany({
    where: { status: 'canceled', canceledAt: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) } },
    orderBy: { canceledAt: 'desc' },
    take: 20,
    include: {
      client: { select: { id: true, name: true, companyName: true } },
      clientProduct: { include: { product: { select: { code: true, tier: true, name: true } } } },
    },
  });

  const mrrByProductCents: OwnerBillingOverview['mrrByProductCents'] = {};
  let mrrTotalCents = 0;
  for (const s of active) {
    // Key by productId, not tier — WP-12 made tier unique only within a
    // product's code, so two different products can share a tier string.
    const key = s.clientProduct.productId;
    const { code, tier, name } = s.clientProduct.product;
    const amount =
      s.amountCents !== null ? monthlyEquivalentCents(s.amountCents, s.billingInterval) : s.clientProduct.product.priceCents;
    if (!mrrByProductCents[key]) {
      mrrByProductCents[key] = { productCode: code, productName: name, tier, mrrCents: 0, activeSubscriptions: 0 };
    }
    mrrByProductCents[key].mrrCents += amount;
    mrrByProductCents[key].activeSubscriptions += 1;
    mrrTotalCents += amount;
  }

  return {
    mrrByProductCents,
    mrrTotalCents,
    expiringSoon: expiring.map((s) => ({
      subscriptionId: s.id,
      clientId: s.clientId,
      clientName: s.client.companyName ?? s.client.name,
      productName: s.clientProduct.product.name,
      tier: s.clientProduct.product.tier,
      currentPeriodEnd: s.currentPeriodEnd?.toISOString() ?? '',
      amountCents: s.amountCents ?? s.clientProduct.product.priceCents,
    })),
    recentCancellations: recentCancellations.map((s) => ({
      subscriptionId: s.id,
      clientId: s.clientId,
      clientName: s.client.companyName ?? s.client.name,
      productName: s.clientProduct.product.name,
      canceledAt: s.canceledAt?.toISOString() ?? '',
    })),
  };
}

/**
 * Stripe-hosted Billing Portal URL for a Stripe customer. Used by the
 * client billing UI's "Manage payment method" button.
 */
async function getCustomerPortalUrl(stripeCustomerId: string): Promise<string | null> {
  if (!(await isStripeConfigured())) return null;
  const stripe = await getStripe();
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: `${portalBaseUrl()}/portal/billing`,
      locale: 'es',
    });
    return session.url;
  } catch (err) {
    logError('stripe_billing.portal_session_failed', err, {}, 'warn');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function toDate(epochSeconds: number | null | undefined): Date | null {
  if (epochSeconds == null) return null;
  return new Date(epochSeconds * 1000);
}

export { notConfiguredResponse, unavailable };

// ---------------------------------------------------------------------------
// Sesión de Checkout para un producto — punto de entrada compartido
// ---------------------------------------------------------------------------

export type CheckoutSessionError =
  | 'product_not_found'
  | 'product_requires_quote'
  | 'requires_chatbot'
  | 'included_in_plan'
  | 'annual_price_missing'
  | 'client_has_no_tenant'
  | 'already_contracted'
  | 'product_price_id_missing'
  | 'product_setup_price_id_missing'
  | 'stripe_not_configured'
  | 'stripe_customer_create_failed'
  | 'stripe_error';

export type CreateCheckoutSessionResult =
  /** clientProductId: la contratación pendiente que activará el pago. La usa
   *  quien tiene que atarla a algo antes de que llegue el webhook (la ficha
   *  de la Ficha gestionada, 01/10/2026). */
  | { ok: true; url: string; clientProductId?: string }
  | { ok: false; error: CheckoutSessionError; productId?: string };

/**
 * Crea una Checkout Session de Stripe para que `clientId` contrate
 * `productId`, dejando el ClientProduct en 'pending_payment' con su id
 * ya embebido en la metadata ANTES de llamar a Stripe (para que
 * activateClientProductFromCheckout lo resuelva sin casos especiales,
 * sea cual sea el origen de la llamada).
 *
 * Extraído de POST /api/portal/billing/checkout (WP-30), el primer
 * `stripe.checkout.sessions.create()` real de este repo. Segundo
 * llamante: el alta manual de operador (POST /api/admin/portal/clients)
 * puede generar un enlace de pago para un cliente que todavía no tiene
 * sesión propia — mismo camino, sin repetir sus ~80 líneas de creación
 * de sesión + reversión en caso de fallo.
 *
 * `actorId` sustituye al `client:<clientId>` que la ruta de autoservicio
 * tenía fijo — cada llamante deja su propio prefijo en
 * ClientProductAudit.actor_id ('client:…' o el id real del operador).
 */
export async function createProductCheckoutSession(params: {
  clientId: string;
  productId: string;
  actorId: string;
  /** Plan de precios del 01/10/2026: 'annual' cobra el año (10 meses) y sin
   *  alta. Ausente = mensual, que es lo que hacía siempre. */
  billing?: BillingInterval;
  /** El negocio/web al que pertenece la contratación nueva. Lo pasa quien ya
   *  sabe para qué web es (Cuidado de la web, 01/10/2026); sin él, la
   *  activación la asigna como siempre (assignSiteToNewContract). */
  clientSiteId?: string | null;
  /** Adónde vuelve el navegador desde Stripe. Por defecto, al portal. */
  returnPath?: string;
  /** 25/10/2026 — 'web' a precio cerrado, comprada desde su borrador. Solo lo
   *  pasa quien ya comprobó el borrador y el tope (getWebDraftPurchase en
   *  lib/web-self-serve.ts); sin él, 'web' sigue yendo por presupuesto. Viaja
   *  en la metadata para que la activación cree el sitio con ese contenido. */
  webDraft?: { kind: 'public' | 'prospecting'; token: string };
}): Promise<CreateCheckoutSessionResult> {
  const { clientId, productId, actorId } = params;
  const billing: BillingInterval = params.billing ?? 'monthly';

  if (!(await isStripeConfigured())) {
    return { ok: false, error: 'stripe_not_configured' };
  }

  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product || !product.isActive) {
    return { ok: false, error: 'product_not_found' };
  }
  // 'web' no vende a precio fijo de catálogo — va por presupuesto
  // (POST /api/portal/web-quote/request). Ver el mismo rechazo en la
  // ruta de autoservicio. La excepción (25/10/2026) es la compra desde su
  // borrador, donde el cliente ya vio lo que compra: ver lib/web-self-serve.ts.
  if (product.code === 'web' && !params.webDraft) {
    return { ok: false, error: 'product_requires_quote' };
  }
  // 'leads' clasifica ChatbotConversation — sin 'chatbot' activo nunca
  // hay nada que clasificar.
  if (product.code === 'leads') {
    const hasChatbot = await isProductContracted(prisma, clientId, 'chatbot');
    if (!hasChatbot) return { ok: false, error: 'requires_chatbot' };
    // Plan de precios del 01/10/2026 — Chatbot Premium ya la incluye.
    // Cobrarla aparte sería cobrar dos veces lo mismo, y el cliente no
    // tendría forma de saberlo hasta ver la factura.
    const premium = await prisma.clientProduct.findFirst({
      where: { clientId, status: 'active', product: { code: 'chatbot', tier: { in: [...LEADS_INCLUDED_CHATBOT_TIERS] } } },
      select: { id: true },
    });
    if (premium) return { ok: false, error: 'included_in_plan' };
  }

  const client = await prisma.chatbotClient.findUnique({ where: { id: clientId }, select: { id: true, tenantId: true } });
  if (!client || !client.tenantId) {
    return { ok: false, error: 'client_has_no_tenant' };
  }

  // Multi-instancia — los productos de MULTI_INSTANCE_PRODUCT_CODES se pueden
  // contratar varias veces, una por web/negocio del cliente. El resto sigue
  // siendo uno por cliente.
  //
  // Esta comprobación es la segunda de tres capas; la de verdad es el índice
  // único parcial de ClientProduct, cuyo predicado excluye exactamente los
  // mismos códigos. Si se añade uno aquí sin tocar el índice, el insert
  // reventará contra la base de datos — hay un test que vigila que las dos
  // listas no se separen.
  if (!isMultiInstanceProduct(product.code)) {
    const alreadyContracted = await isProductContracted(prisma, clientId, product.code);
    if (alreadyContracted) {
      return { ok: false, error: 'already_contracted' };
    }
  }

  const isOneTimeOnly = !product.stripeRecurringPriceId;
  if (isOneTimeOnly && product.setupFeeCents === 0) {
    return { ok: false, error: 'product_price_id_missing', productId: product.id };
  }
  // Pago anual: solo existe donde hay cuota mensual y el operador ya creó el
  // precio anual en Stripe. Se comprueba ANTES de crear la fila pendiente, igual
  // que los otros precios que faltan, para no dejar nada a medias.
  const isAnnual = billing === 'annual';
  if (isAnnual && (isOneTimeOnly || !product.stripeAnnualPriceId)) {
    return { ok: false, error: 'annual_price_missing', productId: product.id };
  }
  // Con el anual no hay alta que cobrar, así que no hace falta su precio.
  if (!isAnnual && product.setupFeeCents > 0 && !product.stripeSetupPriceId) {
    return { ok: false, error: 'product_setup_price_id_missing', productId: product.id };
  }

  const customerId = await ensureCustomerForClient(clientId);
  if (!customerId) {
    return { ok: false, error: 'stripe_customer_create_failed' };
  }

  // Qué fila se reaprovecha. Revisión de seguridad del 22/09/2026: esto
  // era `findFirst({clientId, productId})` sin mirar el estado, y en un
  // producto multi-instancia la primera fila es la línea que el cliente
  // YA paga. Comprar una segunda web de SEO o una segunda línea de recall
  // la pasaba a 'pending_payment' (el cliente perdía el acceso en el
  // acto) y, si abandonaba el pago, checkout.session.expired la dejaba en
  // 'cancelled' — mientras su suscripción de Stripe seguía cobrando.
  //
  // Solo se reaprovecha lo que ya no está vivo. En multi-instancia ni
  // siquiera un 'pending_payment': dos pagos abiertos a la vez para dos
  // líneas nuevas acabarían activando la misma fila dos veces.
  const reusableStatuses = isMultiInstanceProduct(product.code)
    ? ['cancelled']
    : ['cancelled', 'pending_payment'];
  const existing = await prisma.clientProduct.findFirst({
    // Con sitio, solo se reaprovecha una fila de ESE sitio: la cancelada de
    // otra web llevaría su sitio consigo y el contrato quedaría en la web
    // equivocada.
    where: {
      clientId,
      productId: product.id,
      status: { in: reusableStatuses },
      ...(params.clientSiteId ? { clientSiteId: params.clientSiteId } : {}),
    },
    orderBy: { subscribedAt: 'desc' },
    select: { id: true, status: true, cancelledAt: true, checkoutSessionId: true },
  });

  // Una sola página de pago viva por contratación. Con dos abiertas se podían
  // pagar las dos, o caducar la primera y dejar sin activar la segunda.
  if (existing?.status === 'pending_payment' && existing.checkoutSessionId) {
    const closed = await closeCheckoutSession(existing.checkoutSessionId);
    if (closed === 'paid') return { ok: false, error: 'already_contracted' };
    if (closed === 'unknown') return { ok: false, error: 'stripe_error' };
  }

  const cp = await prisma.$transaction(async (tx) => {
    const row = existing
      ? await tx.clientProduct.update({
          where: { id: existing.id },
          data: { status: 'pending_payment', cancelledAt: null },
        })
      : await tx.clientProduct.create({
          data: {
            clientId,
            productId: product.id,
            tenantId: client.tenantId!,
            status: 'pending_payment',
            ...(params.clientSiteId ? { clientSiteId: params.clientSiteId } : {}),
          },
        });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: row.id,
        clientId,
        productId: product.id,
        tenantId: client.tenantId,
        action: 'checkout_started',
        statusBefore: existing?.status ?? null,
        statusAfter: 'pending_payment',
        actorId,
      },
    });
    return row;
  });

  const origin = portalBaseUrl();
  const successUrl = params.returnPath
    ? `${origin}${params.returnPath}?checkout=success`
    : `${origin}/portal?checkout=success`;
  const cancelUrl = params.returnPath
    ? `${origin}${params.returnPath}?checkout=cancelled`
    : `${origin}/portal/productos?checkout=cancelled`;
  const metadata = {
    kairikos_tenant_id: client.tenantId,
    kairikos_client_id: clientId,
    kairikos_client_product_id: cp.id,
    kairikos_product_code: product.code,
    kairikos_product_tier: product.tier,
    kairikos_billing_interval: billing,
    ...(product.code === 'web' && params.webDraft
      ? { kairikos_web_draft_kind: params.webDraft.kind, kairikos_web_draft_token: params.webDraft.token }
      : {}),
  };

  try {
    const stripe = await getStripe();
    const session = isOneTimeOnly
      ? await stripe.checkout.sessions.create({
          mode: 'payment',
          customer: customerId,
          line_items: [{ price: product.stripeSetupPriceId!, quantity: 1 }],
          invoice_creation: { enabled: true, invoice_data: { metadata } },
          // 26/10/2026 — la casilla de código también en el pago único (la web
          // desde su borrador). Sin ella no había forma de hacer la compra
          // real de prueba sin pagar 799 € y perder la comisión al
          // reembolsar, ni de darle un descuento a un piloto. Un código de
          // Stripe solo se aplica al producto de su applies_to.
          allow_promotion_codes: true,
          metadata,
          success_url: successUrl,
          cancel_url: cancelUrl,
        })
      : await stripe.checkout.sessions.create({
          mode: 'subscription',
          customer: customerId,
          // Anual: el precio del año y nada más. Quien paga el año no paga
          // alta (plan de precios del 01/10/2026, lib/annual-billing.ts).
          line_items: isAnnual
            ? [{ price: product.stripeAnnualPriceId!, quantity: 1 }]
            : [
                { price: product.stripeRecurringPriceId!, quantity: 1 },
                ...(product.stripeSetupPriceId ? [{ price: product.stripeSetupPriceId, quantity: 1 }] : []),
              ],
          subscription_data: { metadata },
          // 2026-09-16 — muestra la casilla de código promocional en el pago.
          // Los códigos que anulan el alta de un tier se crean desde
          // /admin/portal/settings/billing (ver stripe-promotions.ts); el
          // cupón solo aplica al Stripe Product de ese tier.
          allow_promotion_codes: true,
          metadata,
          success_url: successUrl,
          cancel_url: cancelUrl,
        });

    if (!session.url) {
      throw new Error('stripe_checkout_session_missing_url');
    }
    const url = await claimCheckoutSession(cp.id, existing?.checkoutSessionId ?? null, { id: session.id, url: session.url });
    return { ok: true, url, clientProductId: cp.id };
  } catch (err) {
    // La Checkout Session nunca se abrió — revertir la fila pendiente en
    // vez de dejar un ClientProduct atascado en 'pending_payment' sin
    // nada contra lo que el cliente pueda reintentar. 'checkout_failed'
    // deja el intento visible en la auditoría en vez de deshacerlo en
    // silencio.
    await prisma.$transaction(async (tx) => {
      const row = await tx.clientProduct.update({
        where: { id: cp.id },
        data: existing
          ? { status: existing.status, cancelledAt: existing.cancelledAt }
          : { status: 'cancelled', cancelledAt: new Date() },
      });
      await tx.clientProductAudit.create({
        data: {
          clientProductId: row.id,
          clientId,
          productId: product.id,
          tenantId: client.tenantId,
          action: 'checkout_failed',
          statusBefore: 'pending_payment',
          statusAfter: row.status,
          actorId,
        },
      });
    });
    // eslint-disable-next-line no-console
    console.error('[createProductCheckoutSession] stripe session creation failed:', err);
    return { ok: false, error: 'stripe_error' };
  }
}

/**
 * Apunta en la contratación cuál es su página de pago. Si otra petición
 * simultánea (doble clic) apuntó la suya antes, se cierra esta y se devuelve
 * la que ganó: nunca quedan dos por pagar.
 */
export async function claimCheckoutSession(
  clientProductId: string,
  previousSessionId: string | null,
  session: { id: string; url: string },
): Promise<string> {
  // El estado se reafirma: al cerrar la página anterior, Stripe manda su
  // `expired`, y si llega antes que esta línea habrá dejado en 'cancelled' una
  // contratación que el cliente está a punto de pagar.
  const { count } = await prisma.clientProduct.updateMany({
    where: { id: clientProductId, checkoutSessionId: previousSessionId, status: { in: ['pending_payment', 'cancelled'] } },
    data: { checkoutSessionId: session.id, status: 'pending_payment', cancelledAt: null },
  });
  if (count === 1) return session.url;
  const winner = await prisma.clientProduct.findUnique({
    where: { id: clientProductId },
    select: { checkoutSessionId: true },
  });
  await closeCheckoutSession(session.id);
  const stripe = await getStripe();
  const open = winner?.checkoutSessionId ? await stripe.checkout.sessions.retrieve(winner.checkoutSessionId) : null;
  if (!open?.url) throw new Error('checkout_session_race_lost');
  return open.url;
}

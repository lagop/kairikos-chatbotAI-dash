import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { isDatabaseConfigured, prisma } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { getStripe, isStripeConfigured } from '@/lib/stripe';
import {
  ensureCustomerForClient,
  createOneTimeInvoice,
  syncInvoiceFromStripe,
  syncSubscriptionFromStripe,
} from '@/lib/stripe-billing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BodySchema = z.object({
  clientProductId: z.string().uuid(),
  // Optional: if absent, return the URL the operator should send the
  // client to (Checkout Session). When present, redirect the operator
  // straight into Stripe's hosted checkout.
  returnUrl: z.string().url().optional(),
  // Pago anual (01/10/2026): el precio anual del escalón (12 meses por 10) y
  // sin alta. Ausente = mensual, que es lo que hacía siempre.
  billing: z.enum(['monthly', 'annual']).optional(),
});

/**
 * KAIA-4262 / WP-19 — Bill a ClientProduct: subscription for a recurring
 * product, one-off Invoice for a one-time-purchase product.
 *
 * Route shape:
 *   POST /api/admin/portal/billing/checkout
 *   body: { clientProductId: UUID, returnUrl?: URL }
 *
 * Behaviour:
 *   1. Resolve the ClientProduct and its tenant.
 *   2. Ensure the Stripe Customer exists for the tenant
 *      (idempotent via Tenant.stripe_customer_id).
 *   3. Branch on whether the product has a recurring price:
 *        - Product.stripeRecurringPriceId set → create a Subscription
 *          directly (mode='subscription') rather than a Checkout
 *          Session — for an operator-initiated onboarding we do NOT
 *          want the operator to re-enter payment details; the owner
 *          collects payment details out of band and the subscription
 *          starts as 'incomplete' until the webhook flips it to
 *          'active'.
 *        - No recurring price (a one-time-purchase product, e.g. the
 *          web platform) → the product MUST have a setup fee with its
 *          Stripe price provisioned; create + finalize a one-off
 *          Invoice instead (send_invoice, no Subscription at all — see
 *          src/lib/stripe-billing.ts's createOneTimeInvoice). Its
 *          status starts 'open' and the invoice.paid webhook flips it
 *          to 'paid' once the client pays — same "collected out of
 *          band" shape as the subscription path, just without a
 *          recurring price backing it.
 *      For Fase 4 self-serve (WP-30), the same branching will run
 *      behind a Checkout Session instead of a direct create.
 *
 * Responses:
 *   201 { subscriptionId, stripeSubscriptionId, stripeCustomerId, status }
 *     (recurring product)
 *   201 { invoiceId, stripeInvoiceId, stripeCustomerId, status, hostInvoiceUrl }
 *     (one-time-purchase product)
 *   400 { error: 'invalid_body', details }
 *   401 { error: 'unauthorized' }
 *   403 { error: 'totp_step_up_required' }
 *   404 { error: 'client_product_not_found' | 'product_price_id_missing' | 'product_setup_price_id_missing' }
 *   503 { error: 'service_unavailable' }
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  // Crea un cobro a un cliente: segundo factor reciente, como el resto de
  // rutas que mueven dinero.
  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable', detail: 'database_not_configured' }, { status: 503 });
  }
  if (!(await isStripeConfigured())) {
    return NextResponse.json({ error: 'service_unavailable', detail: 'stripe_not_configured' }, { status: 503 });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  }
  const { clientProductId } = body.data;

  const cp = await prisma.clientProduct.findUnique({
    where: { id: clientProductId },
    include: {
      product: true,
      client: { select: { id: true, tenantId: true, email: true, name: true } },
    },
  });
  if (!cp) return NextResponse.json({ error: 'client_product_not_found' }, { status: 404 });
  // WP-19 — a product with no recurring price at all (e.g. the web
  // platform: pago único, sin cuota) never had a way to be billed
  // through this route; it always 404'd here. That's the "modelo actual
  // asume una suscripción por cliente-tier" gap this WP closes.
  const isOneTimeOnly = !cp.product.stripeRecurringPriceId;
  if (isOneTimeOnly && cp.product.setupFeeCents === 0) {
    return NextResponse.json({ error: 'product_price_id_missing', productId: cp.product.id, tier: cp.product.tier }, { status: 404 });
  }
  // WP-12 — a product can now carry a one-time setup fee alongside its
  // recurring price (e.g. chatbot: subscription + onboarding fee). If
  // there's a fee to charge, its Stripe price must be provisioned too —
  // otherwise the client is silently undercharged for a real cost. For
  // a one-time-only product the setup fee IS the whole charge, so the
  // same check applies unconditionally there.
  if (cp.product.setupFeeCents > 0 && !cp.product.stripeSetupPriceId) {
    return NextResponse.json(
      { error: 'product_setup_price_id_missing', productId: cp.product.id, tier: cp.product.tier },
      { status: 404 },
    );
  }
  if (!cp.client.tenantId) {
    return NextResponse.json({ error: 'client_product_not_found', detail: 'client_has_no_tenant' }, { status: 404 });
  }

  // Auditoría del 26/12/2026 — sin esto, dos clics creaban dos suscripciones (o
  // dos facturas) y al cliente se le cobraba dos veces.
  const [liveSubscription, liveInvoice] = await Promise.all([
    prisma.subscription.findUnique({ where: { clientProductId: cp.id }, select: { stripeId: true, status: true } }),
    isOneTimeOnly
      ? prisma.invoice.findFirst({
          where: { clientProductId: cp.id, status: { in: ['draft', 'open', 'paid'] } },
          select: { id: true },
        })
      : null,
  ]);
  if (liveSubscription && !['canceled', 'incomplete_expired'].includes(liveSubscription.status)) {
    return NextResponse.json({ error: 'already_billed', detail: 'subscription_exists' }, { status: 409 });
  }
  if (liveInvoice) {
    return NextResponse.json({ error: 'already_billed', detail: 'invoice_exists' }, { status: 409 });
  }

  const customerId = await ensureCustomerForClient(cp.client.id);
  if (!customerId) {
    return NextResponse.json({ error: 'service_unavailable', detail: 'stripe_customer_create_failed' }, { status: 503 });
  }

  const metadata = {
    kairikos_tenant_id: cp.client.tenantId,
    kairikos_client_id: cp.client.id,
    kairikos_client_product_id: cp.id,
    kairikos_product_code: cp.product.code,
    kairikos_product_tier: cp.product.tier,
  };

  if (isOneTimeOnly) {
    // setupFeeCents > 0 and stripeSetupPriceId provisioned — checked above.
    const invoice = await createOneTimeInvoice({
      clientProductId: cp.id,
      stripeCustomerId: customerId,
      stripeSetupPriceId: cp.product.stripeSetupPriceId!,
      metadata,
      idempotencyKey: `kairikos_operator_invoice:${cp.id}`,
    });
    // Persist synchronously so the operator UI gets an immediate id,
    // same reasoning as the subscription path below — syncInvoiceFromStripe
    // upserts on the UNIQUE stripe_id, so the webhook's later delivery
    // of invoice.created/finalized is a no-op on this row's existence.
    await syncInvoiceFromStripe(invoice);
    const created = await prisma.invoice.findUniqueOrThrow({ where: { stripeId: invoice.id ?? '' } });

    return NextResponse.json(
      {
        invoiceId: created.id,
        stripeInvoiceId: invoice.id,
        stripeCustomerId: customerId,
        status: created.status,
        hostInvoiceUrl: created.hostInvoiceUrl,
      },
      { status: 201 },
    );
  }

  const annual = body.data.billing === 'annual';
  if (annual && !cp.product.stripeAnnualPriceId) {
    return NextResponse.json({ error: 'annual_price_missing' }, { status: 400 });
  }
  const priceId = annual ? cp.product.stripeAnnualPriceId! : cp.product.stripeRecurringPriceId!;

  const stripe = await getStripe();
  const subscription = await stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: priceId }],
    // WP-12 — a one-time setup fee bills as an invoice item attached to
    // the subscription's first invoice, alongside the recurring price.
    // Pago anual: sin alta.
    ...(cp.product.stripeSetupPriceId && !annual
      ? { add_invoice_items: [{ price: cp.product.stripeSetupPriceId }] }
      : {}),
    // Payment is collected out-of-band for the operator flow; the
    // subscription starts incomplete and the webhook flips it to
    // active when Stripe confirms payment.
    payment_behavior: 'default_incomplete',
    payment_settings: { save_default_payment_method: 'on_subscription' },
    expand: ['latest_invoice.payment_intent'],
    metadata,
  }, {
    // Los dos clics simultáneos pasan la comprobación de arriba; con la misma
    // clave Stripe devuelve la misma suscripción.
    idempotencyKey: `kairikos_operator_subscription:${cp.id}:${annual ? 'year' : 'month'}:${liveSubscription?.stripeId ?? 'first'}`,
  });

  // Write the Subscription row synchronously so the operator UI gets
  // an immediate id. The webhook will upsert the same row when the
  // subscription state changes; the UNIQUE stripe_id constraint
  // guarantees the webhook is a no-op on this row's existence.
  // Por el mismo camino que el webhook: así una contratación recontratada
  // reutiliza su fila en vez de chocar con el índice único.
  await syncSubscriptionFromStripe(subscription);
  const created = await prisma.subscription.findUniqueOrThrow({
    where: { stripeId: subscription.id },
    select: { id: true, status: true },
  });

  return NextResponse.json(
    {
      subscriptionId: created.id,
      stripeSubscriptionId: subscription.id,
      stripeCustomerId: customerId,
      status: created.status,
    },
    { status: 201 },
  );
}

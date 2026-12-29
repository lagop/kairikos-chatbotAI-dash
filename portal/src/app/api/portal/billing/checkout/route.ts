import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveClientFromSession } from '@/lib/portal-session';
import { getSession } from '@/lib/session';
import { createProductCheckoutSession, type CheckoutSessionError } from '@/lib/stripe-billing';
import { getWebDraftPurchase } from '@/lib/web-self-serve';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// billing: pago anual (plan de precios del 01/10/2026). Ausente = mensual.
const BodySchema = z.object({
  productId: z.string().uuid(),
  billing: z.enum(['monthly', 'annual']).optional(),
  /** 25/10/2026 — solo para 'web': el testigo del borrador desde el que se compra. */
  webDraftToken: z.string().trim().min(1).max(200).optional(),
});

/**
 * WP-30 — client-facing self-serve checkout. Distinct from the operator
 * route at `api/admin/portal/billing/checkout` (which bills an EXISTING
 * ClientProduct and never creates one): this route creates the
 * ClientProduct itself, for a product the client doesn't have yet, and is
 * the first real `stripe.checkout.sessions.create()` call in the
 * codebase — every other billing path here collects payment "out of
 * band" (operator flow) rather than through Stripe's hosted page.
 *
 *   POST /api/portal/billing/checkout
 *   body: { productId: UUID, billing?: 'monthly' | 'annual' }
 *   200 { url: string }  — redirect the browser here
 *   400 { error: 'product_not_self_serve_eligible' } — the tier exists and
 *        is on sale, but not to a client buying it themselves; an operator
 *        still has to assign it by hand (e.g. 'recall', pending Meta
 *        template approval + the article 28 filing). Checked here, not
 *        just left to /portal/productos hiding the tile: this route is the
 *        real authorization boundary, since nothing stops a client from
 *        POSTing a productId the UI never showed them.
 *   401 { error: 'unauthorized' }
 *   409 { error: 'product_launch_pending' } — en lanzamiento (lib/launch.ts)
 *   404 { error: 'product_not_found' | 'product_price_id_missing' | 'product_setup_price_id_missing' }
 *   409 { error: 'already_contracted' }
 *   502 { error: 'stripe_error' }
 *   503 { error: 'service_unavailable', detail }
 *
 * Flow: the ClientProduct row is created up front, in a 'pending_payment'
 * state, with its id embedded in the Checkout Session's metadata (and, for
 * subscriptions, `subscription_data.metadata`) BEFORE the Stripe call —
 * not after. That ordering is what lets the existing webhook sync
 * functions (`syncSubscriptionFromStripe`/`syncInvoiceFromStripe`, both
 * written for the WP-19 operator flow) resolve `kairikos_client_product_id`
 * unchanged, with no special-casing for the self-serve origin.
 * `activateClientProductFromCheckout` (stripe-billing.ts) is what flips
 * 'pending_payment' → 'active' once `checkout.session.completed` arrives.
 * `isProductContracted` only ever matches `status: 'active'`, so a
 * pending or abandoned row never blocks (or falsely allows past) a retry.
 */
// Traduce el resultado de createProductCheckoutSession al mismo
// contrato HTTP que esta ruta ya tenía documentado arriba, sin que el
// llamante (esta ruta) tenga que conocer los códigos de error uno a uno
// dos veces.
const ERROR_STATUS: Record<CheckoutSessionError, number> = {
  product_not_found: 404,
  product_requires_quote: 400,
  requires_chatbot: 400,
  included_in_plan: 409,
  annual_price_missing: 400,
  client_has_no_tenant: 503,
  already_contracted: 409,
  product_price_id_missing: 404,
  product_setup_price_id_missing: 404,
  stripe_not_configured: 503,
  stripe_customer_create_failed: 503,
  stripe_error: 502,
};

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session.hasClientAccess) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const resolved = await resolveClientFromSession();
  if (!resolved) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured || resolved.source !== 'database') {
    return NextResponse.json({ error: 'service_unavailable', detail: 'not_available_in_dev_mode' }, { status: 503 });
  }

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  }

  // Same authorization gate as /api/public/self-serve-signup — this is
  // the OTHER client self-serve entry point (an already-logged-in
  // client adding a product, vs. a stranger signing up), and needs the
  // identical check: only a client themselves is gated by this flag.
  // The operator's own paths (activateClientProductForOperator,
  // createProductCheckoutSession called from the admin
  // checkout_link flow) never call this route, so they're unaffected.
  const product = await prisma.product.findUnique({
    where: { id: body.data.productId },
    select: { code: true, selfServeEligible: true, launchPending: true },
  });

  // 29/12/2026 — en lanzamiento: anunciado, pero todavía no se puede activar.
  // Va antes que todo lo demás: ningún camino del cliente lo cobra. El del
  // operador no pasa por aquí, así que un piloto se sigue pudiendo dar de alta.
  if (product?.launchPending) {
    return NextResponse.json({ error: 'product_launch_pending' }, { status: 409 });
  }

  // 25/10/2026 — 'web' no es de autoservicio (selfServeEligible=false, y así
  // sigue en kairikos.com), salvo comprada desde su borrador. Esta ruta es la
  // frontera de verdad: la página del borrador y /empezar solo deciden qué
  // botón enseñar, y el tope del mes se vuelve a mirar aquí, justo antes de
  // abrir el pago. Ver lib/web-self-serve.ts.
  let webDraft: { kind: 'public' | 'prospecting'; token: string } | undefined;
  if (product?.code === 'web' && body.data.webDraftToken) {
    const purchase = await getWebDraftPurchase(prisma, body.data.webDraftToken, new Date());
    if (!purchase.available) {
      return NextResponse.json({ error: 'web_self_serve_unavailable', reason: purchase.reason }, { status: 409 });
    }
    webDraft = { kind: purchase.seed.kind, token: purchase.seed.token };
  } else if (product && !product.selfServeEligible) {
    // A genuinely missing productId isn't handled here — that falls
    // through to createProductCheckoutSession below, which already
    // returns the correct product_not_found (404). Only short-circuit the
    // case this route is actually responsible for: a real product that
    // exists but isn't cleared for self-serve.
    return NextResponse.json({ error: 'product_not_self_serve_eligible' }, { status: 400 });
  }

  const result = await createProductCheckoutSession({
    clientId: resolved.clientId,
    productId: body.data.productId,
    billing: body.data.billing,
    actorId: `client:${resolved.clientId}`,
    webDraft,
  });

  if (!result.ok) {
    const status = ERROR_STATUS[result.error];
    const detail = status === 503 ? { detail: result.error } : {};
    return NextResponse.json({ error: result.error, ...detail, productId: result.productId }, { status });
  }

  return NextResponse.json({ url: result.url }, { status: 200 });
}

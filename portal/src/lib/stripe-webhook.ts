import 'server-only';
import { createHmac } from 'crypto';
import type Stripe from 'stripe';
import { prisma } from './prisma';
import { isStripeConfigured, getStripe } from './stripe';
import {
  syncSubscriptionFromStripe,
  syncInvoiceFromStripe,
  deleteSubscriptionFromStripe,
  activateClientProductFromCheckout,
  expireClientProductFromCheckout,
  activateClientProductFromWebQuotePayment,
} from './stripe-billing';
import { creditUsagePackFromCheckout, expireUsagePackFromCheckout } from './usage-packs';
import { logError } from './observability';
import { notifyOperatorOfExecutionFailure } from './operator-notify';

/**
 * KAIA-4262 — Stripe webhook event handler.
 *
 * Idempotency model (lens: Idempotent webhooks — required for every
 * Stripe webhook handler):
 *
 *   1. On every delivery, INSERT INTO StripeWebhookEvent with PK =
 *      event.id. ON CONFLICT DO NOTHING + RETURNING tells us whether
 *      this is a fresh delivery.
 *   2. If RETURNING returns 0 rows, the event has been seen — respond
 *      200 OK with `{ duplicate: true }` and short-circuit.
 *   3. If the insert is new, we run the actual handler logic. Any
 *      thrown error is caught and written back to the event row as
 *      'failed', and the route answers 500 so Stripe re-delivers.
 *   3b. A re-delivery of a 'failed' event (or of a 'pending' one whose
 *      worker died mid-run, older than STALE_PENDING_MS) is CLAIMED
 *      back with a conditional updateMany and processed again.
 *
 *      Revisión de seguridad del 22/09/2026: esto antes era "any retry
 *      stays a no-op" — pero el 500 le pedía a Stripe que reintentara,
 *      y el reintento chocaba con la fila 'failed' y se contestaba
 *      'duplicate'. Resultado: un fallo transitorio (Postgres caído
 *      diez segundos) dejaba para siempre sin activar a un cliente que
 *      había pagado. Los manejadores de `dispatch` son sincronizaciones
 *      idempotentes contra el estado de Stripe, así que reprocesar es
 *      seguro; el updateMany condicional evita que dos reintentos
 *      simultáneos lo procesen a la vez.
 *   4. The handler always returns 200 OK unless the signature itself
 *      is invalid — Stripe does not retry 4xx, so any auth failure is
 *      terminal.
 *
 * WP-19 — signature verification now goes through the Stripe SDK's own
 * `stripe.webhooks.constructEvent`, replacing a hand-rolled HMAC-SHA256 +
 * timing-safe-compare implementation. Same algorithm underneath (Stripe's
 * own code does exactly the header-parse + HMAC + timingSafeEqual dance
 * this file used to do by hand), but now it's Stripe's problem to keep in
 * sync with their own signing scheme — a hand-rolled copy is exactly the
 * kind of thing that quietly drifts the day Stripe changes a header
 * format detail.
 */

export interface WebhookResult {
  status: 'ok' | 'duplicate' | 'ignored' | 'signature_invalid' | 'missing_secret' | 'error';
  eventId?: string;
  eventType?: string;
  detail?: string;
}

export async function handleStripeEvent(
  rawBody: string,
  signatureHeader: string | null,
): Promise<{ statusCode: number; body: WebhookResult }> {
  if (!(await isStripeConfigured())) {
    return { statusCode: 503, body: { status: 'missing_secret', detail: 'STRIPE_SECRET_KEY not configured' } };
  }
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return { statusCode: 503, body: { status: 'missing_secret', detail: 'STRIPE_WEBHOOK_SECRET not configured' } };
  }
  if (!signatureHeader) {
    return { statusCode: 400, body: { status: 'signature_invalid', detail: 'Stripe-Signature header missing' } };
  }

  const event = await verifyAndParse(rawBody, signatureHeader, webhookSecret);
  if (!event) {
    return { statusCode: 400, body: { status: 'signature_invalid' } };
  }

  const payloadHash = hashBody(rawBody);

  // Idempotency insert. ON CONFLICT DO NOTHING + RETURNING is the
  // canonical Prisma upsert-on-PK pattern.
  const inserted = await prisma.stripeWebhookEvent
    .create({
      data: {
        eventId: event.id,
        eventType: event.type,
        payloadHash,
        status: 'pending',
        stripeApiVersion: event.api_version ?? null,
      },
      select: { eventId: true },
    })
    .then(() => true)
    .catch((err: unknown) => {
      // P2002 = unique constraint violation on PK — already processed.
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === 'P2002') {
        return false;
      }
      throw err;
    });

  if (!inserted && !(await claimForRetry(event.id))) {
    // Auditoría del 26/12/2026 — si otra entrega lo está procesando AHORA, no se
    // puede contestar 200: si ese proceso muere (un despliegue a mitad), Stripe
    // ya no insistiría y el pago se perdería. Con un 409 vuelve a intentarlo, y
    // para entonces estará procesado o se podrá recoger por abandonado.
    const row = await prisma.stripeWebhookEvent.findUnique({ where: { eventId: event.id }, select: { status: true } });
    if (row?.status === 'pending') {
      return { statusCode: 409, body: { status: 'error', eventId: event.id, eventType: event.type, detail: 'in_progress' } };
    }
    return { statusCode: 200, body: { status: 'duplicate', eventId: event.id, eventType: event.type } };
  }

  try {
    const appliedTo = await dispatch(event);
    await prisma.stripeWebhookEvent.update({
      where: { eventId: event.id },
      data: { status: 'processed', processedAt: new Date(), appliedTo },
    });
    return { statusCode: 200, body: { status: 'ok', eventId: event.id, eventType: event.type } };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown';
    await prisma.stripeWebhookEvent.update({
      where: { eventId: event.id },
      data: { status: 'failed', processedAt: new Date(), errorMessage: message.slice(0, 2000) },
    });
    // WP-26 — this used to write the failure to StripeWebhookEvent and
    // stop there; the comment above this block already said "then alert
    // on StripeWebhookEvent rows with status='failed'" as a TODO that
    // never happened. A failed webhook means a subscription or invoice
    // fell out of sync with what the customer is actually paying for —
    // exactly the "pago no conciliado" case the WP-26 spec names.
    logError('stripe.webhook_handler', err, {
      route: 'POST /api/stripe/webhook',
      stripeEventId: event.id,
      stripeEventType: event.type,
    });
    void notifyOperatorOfExecutionFailure({
      executionId: event.id,
      workflowName: `stripe_webhook:${event.type}`,
      error: message,
    }).catch(() => {
      // Best-effort — logError above already guarantees this isn't silent.
    });
    // Return 500 so Stripe retries; the retry claims the 'failed' row
    // back (claimForRetry) and runs the handler again.
    //
    // WP-19 — this used to report `status: 'ok'` on a 500, which is a
    // lie the moment anyone reads the response body without also
    // checking the HTTP status: the handler failed, nothing here is ok.
    return { statusCode: 500, body: { status: 'error', eventId: event.id, eventType: event.type, detail: 'handler_error' } };
  }
}

// A 'pending' row this old belongs to a worker that died mid-dispatch
// (container restart during a deploy): nothing will ever finish it.
// Generous on purpose — dispatch takes seconds, and a live run claimed
// twice would just re-sync the same Stripe state.
const STALE_PENDING_MS = 10 * 60 * 1000;

/**
 * Atomically takes back an already-recorded event for reprocessing.
 * Only one concurrent delivery can win: the WHERE matches the row's
 * current status, and the winner flips it to a fresh 'pending'.
 * `receivedAt` is bumped so the stale-pending clock restarts with the
 * new attempt.
 */
async function claimForRetry(eventId: string): Promise<boolean> {
  const now = new Date();
  const { count } = await prisma.stripeWebhookEvent.updateMany({
    where: {
      eventId,
      OR: [
        { status: 'failed' },
        { status: 'pending', receivedAt: { lt: new Date(now.getTime() - STALE_PENDING_MS) } },
      ],
    },
    data: { status: 'pending', receivedAt: now, processedAt: null, errorMessage: null },
  });
  return count === 1;
}

async function dispatch(event: Stripe.Event): Promise<string> {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
    case 'customer.subscription.trial_will_end': {
      const sub = event.data.object as Stripe.Subscription;
      // 05/10/2026 — una suscripción sin kairikos_client_product_id no es del
      // portal: los dos caminos que las crean (checkout del cliente y enlace
      // de pago del operador) ponen siempre ese metadato. Antes llegaba a
      // syncSubscriptionFromStripe, que lanza, y se contestaba 500: Stripe
      // reintentaba durante días y un endpoint que falla de forma sostenida
      // Stripe lo acaba desactivando — y con él, la activación de todos los
      // pagos reales. Pasó el 28/09 con tres suscripciones del modo de prueba.
      // Es el mismo trato que ya tienen las sesiones de checkout y las
      // facturas sin el metadato: se ignoran. Queda un warn por si algún día
      // una suscripción NUESTRA llega sin él.
      if (!sub.metadata?.kairikos_client_product_id) {
        logError(
          'stripe.webhook_foreign_subscription',
          new Error('subscription_without_kairikos_client_product_id'),
          { route: 'POST /api/stripe/webhook', stripeEventId: event.id, stripeEventType: event.type, stripeSubscriptionId: sub.id },
          'warn',
        );
        return 'ignored:foreign_subscription';
      }
      await syncSubscriptionFromStripe(sub);
      return 'subscription';
    }
    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription;
      await deleteSubscriptionFromStripe(sub.id, (sub.metadata?.kairikos_client_product_id as string | undefined) ?? null);
      return 'subscription';
    }
    // WP-XX — 'invoice.paid' additionally activates the ClientProduct
    // for a web-quote invoice (see activateClientProductFromWebQuotePayment) —
    // both an online Stripe payment AND an operator's manual
    // paid_out_of_band mark converge on this same event, so this is the
    // one place that flips a web quote's ClientProduct to 'active'. The
    // other invoice.* events only ever sync the local Invoice mirror.
    case 'invoice.paid': {
      const inv = event.data.object as Stripe.Invoice;
      await syncInvoiceFromStripe(inv);
      await activateClientProductFromWebQuotePayment(inv);
      return 'invoice';
    }
    case 'invoice.created':
    case 'invoice.finalized':
    case 'invoice.payment_failed':
    case 'invoice.updated':
    case 'invoice.upcoming':
    // WebQuote v2 — voidWebQuoteInvoice already syncs the local mirror
    // synchronously right after calling stripe.invoices.voidInvoice, so
    // this is redundant confirmation, not the primary path — same
    // reasoning as the synchronous sync after creating an invoice.
    case 'invoice.voided': {
      const inv = event.data.object as Stripe.Invoice;
      await syncInvoiceFromStripe(inv);
      return 'invoice';
    }
    // WP-30 — self-serve checkout (POST /api/portal/billing/checkout)
    // pre-creates a ClientProduct in 'pending_payment' state before
    // redirecting to Stripe's hosted Checkout page. These two events are
    // what confirm or abandon that flow.
    //
    // async_payment_succeeded: métodos que cobran días después (domiciliación).
    // La página se completa sin cobrar, y activar es cosa de este evento.
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      await activateClientProductFromCheckout(session);
      // Packs de uso (01/10/2026): una sesión es de un pack O de una
      // contratación, nunca de las dos; cada función ignora la que no es suya
      // por los metadatos.
      await creditUsagePackFromCheckout(session);
      return 'checkout_session';
    }
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      const session = event.data.object as Stripe.Checkout.Session;
      await expireClientProductFromCheckout(session);
      await expireUsagePackFromCheckout(session);
      return 'checkout_session';
    }
    // El dinero ha vuelto (o puede volver) al cliente. Qué hacer con el producto
    // lo decide una persona, pero tiene que enterarse.
    case 'charge.refunded':
    case 'charge.dispute.created': {
      await notifyPaymentReversal(event);
      return 'payment_reversal';
    }
    default:
      return 'ignored';
  }
}

async function notifyPaymentReversal(event: Stripe.Event): Promise<void> {
  const object = event.data.object as Stripe.Charge | Stripe.Dispute;
  const isDispute = event.type === 'charge.dispute.created';
  const cents = isDispute ? (object as Stripe.Dispute).amount : (object as Stripe.Charge).amount_refunded;
  const customer = isDispute ? null : (object as Stripe.Charge).customer;
  const customerId = typeof customer === 'string' ? customer : (customer?.id ?? null);
  const client = customerId
    ? await prisma.chatbotClient.findFirst({ where: { stripeCustomerId: customerId }, select: { id: true } })
    : null;
  await notifyOperatorOfExecutionFailure({
    ...(client ? { clientId: client.id } : {}),
    executionId: event.id,
    workflowName: isDispute ? 'cobros:disputa' : 'cobros:reembolso',
    error: `${isDispute ? 'Un cliente ha disputado un cobro' : 'Se ha devuelto un cobro'} de ${(cents / 100).toFixed(2)} ${object.currency.toUpperCase()} (${object.id}). El producto sigue activo: decide si hay que darlo de baja.`,
  });
}

async function verifyAndParse(rawBody: string, signatureHeader: string, secret: string): Promise<Stripe.Event | null> {
  try {
    // 300s tolerance matches Stripe's own default and the 5-minute
    // window the hand-rolled version enforced before this WP.
    const stripe = await getStripe();
    return stripe.webhooks.constructEvent(rawBody, signatureHeader, secret, 300);
  } catch {
    return null;
  }
}

function hashBody(rawBody: string): string {
  return createHmac('sha256', rawBody).digest('hex').slice(0, 64);
}

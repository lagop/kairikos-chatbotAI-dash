import 'server-only';
import type { PrismaClient, WebQuote, Invoice } from '@prisma/client';
import { ensureCustomerForTenant, createWebQuoteInvoice, syncInvoiceFromStripe } from './stripe-billing';
import {
  installmentLabel,
  invoiceRoleFor,
  nextInstallmentIndex,
  resolveInstallmentPercents,
  resolveInstallments,
} from './web-quote-installments';
import { getWebTransferDetails, transferInvoiceFooter } from './web-transfer';
import { sendWebQuoteInvoiceEmail } from './web-quote-email';
import { logError } from './observability';

// =============================================================================
// Fase 6 — la escritura compartida de "generar la factura".
//
// Extraída de POST .../generate-invoice cuando apareció un SEGUNDO
// llamante: la aceptación del cliente. "Genera la factura" es el paso
// que 'Cadena de entrega por producto' marcó automatizable — "un
// presupuesto aceptado puede llevar a una sesión de pago y facturarse
// solo" — y el precio ya no lo decide nadie en este momento: lo fijó un
// operador al redactar el presupuesto (canEditWebQuote ya bloquea editar
// el importe en cuanto el estado deja de ser draft/sent), y el cliente
// solo puede aceptar EXACTAMENTE lo que se le envió. Por eso el paso de
// TOTP del operador —pensado para proteger una sesión de operador
// comprometida creando facturas arbitrarias— no aplica aquí: no hay
// decisión de importe que proteger, solo la ejecución de una que ya se
// tomó y se comunicó.
//
// El propio comentario de /api/portal/web-quote/accept decía "per the
// confirmed design, acceptance does NOT auto-invoice" — una decisión
// consciente, no un descuido. Se revisa aquí a la luz de ese análisis:
// el resto de productos self-serve tampoco piden un paso de operador
// para cobrar un precio que un operador ya fijó de antemano en el
// catálogo, así que 'web' quedándose atrás en esto era la excepción, no
// la norma.
// =============================================================================

// =============================================================================
// 17/12/2026 — pagos por transferencia. Web Premium se cobra en varios pagos
// (50/25/25 por defecto, editable por presupuesto: installmentPercents). Cada
// pago tiene su propia factura; aquí se emite la del primero (al aceptar) y
// la de cada siguiente (generateNextWebQuoteInvoice, cuando el operador
// pulsa «Generar factura del pago 2 de 3»). Las dos comparten billInstallment
// para que importe, papel, metadata, pie y correo no puedan divergir.
// =============================================================================

export type GenerateWebQuoteInvoiceActor = { type: 'operator'; operatorId: string } | { type: 'system'; source: string };

export type GenerateWebQuoteInvoiceError =
  | 'web_quote_not_found'
  | 'not_accepted'
  | 'not_deposit_paid'
  | 'no_more_installments'
  | 'invalid_installments'
  | 'transfer_details_missing'
  | 'no_tenant'
  | 'stripe_customer_create_failed'
  | 'stripe_error';

export type GenerateWebQuoteInvoiceResult =
  | { ok: true; webQuote: WebQuote; invoice: Invoice | null }
  | { ok: false; error: GenerateWebQuoteInvoiceError };

/**
 * Genera (o reintenta generar) la factura del PRIMER pago de un presupuesto
 * ya aceptado: el importe completo si es pago único ('invoiced'), o el primer
 * pago del reparto ('invoiced_deposit'). Único punto de escritura para los
 * dos llamantes — la ruta del operador y el disparador automático al aceptar —
 * así que el comportamiento nunca puede divergir entre los dos.
 *
 * Nunca deja el presupuesto a medias: si Stripe falla (o faltan los datos de
 * la transferencia), el estado se queda en 'accepted' exactamente como
 * estaba, listo para que CUALQUIERA de los dos caminos lo reintente — el
 * automático en el siguiente intento del cliente (no hay uno hoy, ver la ruta
 * de accept) o el operador desde el panel, sin que haga falta ningún
 * mecanismo de reintento nuevo.
 */
export async function generateWebQuoteInvoice(
  prisma: PrismaClient,
  webQuoteId: string,
  actor: GenerateWebQuoteInvoiceActor,
): Promise<GenerateWebQuoteInvoiceResult> {
  const webQuote = await prisma.webQuote.findUnique({ where: { id: webQuoteId } });
  if (!webQuote) return { ok: false, error: 'web_quote_not_found' };
  if (webQuote.status !== 'accepted') return { ok: false, error: 'not_accepted' };
  const count = resolveInstallments(webQuote).length;
  return billInstallment(prisma, webQuote, 1, {
    fromStatus: 'accepted',
    nextStatus: count === 1 ? 'invoiced' : 'invoiced_deposit',
    actor,
  });
}

/**
 * La factura del pago siguiente («al aprobar el diseño», «antes de
 * publicar»). Solo desde 'deposit_paid' — el pago anterior ya cobrado —, y
 * siempre la del pago que toca (nextInstallmentIndex), nunca uno elegido por
 * quien llama: así no se puede facturar dos veces el mismo ni saltarse uno.
 * El estado pasa a 'invoiced_final', que desde hoy significa «hay facturado
 * un pago posterior al primero» (el último o uno intermedio: lo dice el papel
 * de la factura, ver activateClientProductFromWebQuotePayment).
 */
export async function generateNextWebQuoteInvoice(
  prisma: PrismaClient,
  webQuoteId: string,
  actor: GenerateWebQuoteInvoiceActor,
): Promise<GenerateWebQuoteInvoiceResult> {
  const webQuote = await prisma.webQuote.findUnique({ where: { id: webQuoteId } });
  if (!webQuote) return { ok: false, error: 'web_quote_not_found' };
  if (webQuote.status !== 'deposit_paid') return { ok: false, error: 'not_deposit_paid' };
  const index = nextInstallmentIndex(webQuote.installmentsPaid);
  if (index > resolveInstallments(webQuote).length) return { ok: false, error: 'no_more_installments' };
  return billInstallment(prisma, webQuote, index, { fromStatus: 'deposit_paid', nextStatus: 'invoiced_final', actor });
}

async function billInstallment(
  prisma: PrismaClient,
  webQuote: WebQuote,
  index: number,
  opts: { fromStatus: string; nextStatus: string; actor: GenerateWebQuoteInvoiceActor },
): Promise<GenerateWebQuoteInvoiceResult> {
  const { actor } = opts;
  const cents = resolveInstallments(webQuote);
  const count = cents.length;
  const amountCents = cents[index - 1];
  // Defensa: la API ya rechaza repartos con un pago de 0 € (installmentsError),
  // pero un presupuesto antiguo o editado a mano en la base no pasó por ahí.
  if (amountCents === undefined || amountCents < 0 || (count > 1 && amountCents === 0)) {
    return { ok: false, error: 'invalid_installments' };
  }

  // Antes que nada de Stripe: sin adónde transferir no hay factura que valga.
  const transfer = await getWebTransferDetails(prisma);
  if (!transfer) return { ok: false, error: 'transfer_details_missing' };

  const clientProduct = await prisma.clientProduct.findUnique({
    where: { id: webQuote.clientProductId },
    select: { id: true, tenantId: true },
  });
  if (!clientProduct || !clientProduct.tenantId) return { ok: false, error: 'no_tenant' };

  const stripeCustomerId = await ensureCustomerForTenant(clientProduct.tenantId);
  if (!stripeCustomerId) return { ok: false, error: 'stripe_customer_create_failed' };

  const role = invoiceRoleFor(index, count);
  const percent = resolveInstallmentPercents(webQuote)[index - 1];
  const description =
    count === 1 ? webQuote.description : `${webQuote.description} — ${installmentLabel(index, count)} (${percent} %)`;
  // Una sola factura por presupuesto y pago aunque aceptar y "generar
  // factura" corran a la vez (ver createWebQuoteInvoice). El primer pago
  // conserva las claves de siempre (:deposit / :full); los siguientes llevan
  // su número, para que el pago 3 no devuelva la factura del 2.
  const idempotencyKey =
    index === 1 ? `web_quote_invoice:${webQuote.id}:${role}` : `web_quote_invoice:${webQuote.id}:installment-${index}`;

  let stripeInvoiceId: string;
  try {
    const invoice = await createWebQuoteInvoice({
      stripeCustomerId,
      amountCents,
      currency: webQuote.currency,
      description,
      metadata: {
        kairikos_tenant_id: clientProduct.tenantId,
        kairikos_client_id: webQuote.clientId,
        kairikos_client_product_id: clientProduct.id,
        kairikos_web_quote_id: webQuote.id,
        kairikos_product_code: 'web',
        kairikos_invoice_role: role,
        kairikos_installment: String(index),
        kairikos_installments: String(count),
      },
      idempotencyKey,
      footer: transferInvoiceFooter(transfer),
    });
    // Se persiste el espejo del Invoice de forma síncrona (mismo patrón
    // que la ruta de checkout de operador) para que quien lea el
    // resultado tenga el número y el PDF ya mismo, sin esperar al webhook
    // invoice.created.
    await syncInvoiceFromStripe(invoice);
    stripeInvoiceId = invoice.id ?? '';
  } catch (err) {
    logError('web_quote_invoicing.stripe_call_failed', err, { webQuoteId: webQuote.id, actorType: actor.type, installment: index }, 'warn');
    return { ok: false, error: 'stripe_error' };
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.webQuote.update({ where: { id: webQuote.id }, data: { status: opts.nextStatus } });
    await tx.webQuoteAudit.create({
      data: {
        webQuoteId: row.id,
        action: opts.nextStatus,
        before: { status: opts.fromStatus },
        after: { status: opts.nextStatus, stripeInvoiceId, installment: index, installments: count },
        actorType: actor.type,
        actorOperatorId: actor.type === 'operator' ? actor.operatorId : null,
        actorEmail: actor.type === 'system' ? `system:${actor.source}` : null,
      },
    });
    return row;
  });

  const localInvoice = await prisma.invoice.findUnique({ where: { stripeId: stripeInvoiceId } });

  // Mejor esfuerzo — un fallo de correo nunca bloquea la respuesta: la
  // factura ya existe de verdad en Stripe, que es lo que importa.
  const client = await prisma.chatbotClient.findUnique({
    where: { id: updated.clientId },
    select: { email: true, companyName: true, name: true },
  });
  if (client) {
    const emailResult = await sendWebQuoteInvoiceEmail({
      to: client.email,
      businessName: client.companyName ?? client.name,
      amountCents,
      currency: updated.currency,
      installment: index,
      installments: count,
      invoiceNumber: localInvoice?.number ?? null,
      invoicePdfUrl: localInvoice?.invoicePdfUrl ?? null,
      transfer,
    });
    if (!emailResult.ok) {
      logError('web_quote_invoicing.email_failed', new Error(emailResult.error), { webQuoteId: updated.id }, 'warn');
    }
  }

  return { ok: true, webQuote: updated, invoice: localInvoice };
}

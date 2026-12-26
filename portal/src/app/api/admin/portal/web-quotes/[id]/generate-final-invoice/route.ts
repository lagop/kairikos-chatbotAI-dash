import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { isStripeConfigured } from '@/lib/stripe';
import { generateNextWebQuoteInvoice } from '@/lib/web-quote-invoicing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ERROR_STATUS: Record<string, number> = {
  web_quote_not_found: 404,
  not_deposit_paid: 409,
  no_more_installments: 409,
  invalid_installments: 409,
  transfer_details_missing: 409,
  no_tenant: 503,
  stripe_customer_create_failed: 503,
  stripe_error: 502,
};

/**
 * POST /api/admin/portal/web-quotes/[id]/generate-final-invoice
 *
 * La factura del pago siguiente. Nació (WebQuote v2) como la del saldo final
 * tras el adelanto; desde el 17/12/2026, con los pagos por transferencia
 * (50/25/25 por defecto), factura el pago que toca — el 2 de 3 «al aprobar el
 * diseño», el 3 de 3 «antes de publicar» — y se pulsa una vez por pago. La
 * ruta conserva el nombre para no romper enlaces ni pruebas.
 *
 * Solo desde 'deposit_paid' (el pago anterior ya cobrado). Pagar la factura
 * del último pago (papel 'final') es lo que activa la web — ver
 * activateClientProductFromWebQuotePayment. Requiere un TOTP fresco, igual
 * que generate-invoice. La escritura vive en generateNextWebQuoteInvoice
 * (lib/web-quote-invoicing.ts), compartida con la del primer pago.
 */
export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });

  if (!(await isStripeConfigured())) {
    return NextResponse.json({ error: 'service_unavailable', detail: 'stripe_not_configured' }, { status: 503 });
  }

  const result = await generateNextWebQuoteInvoice(prisma, params.id, { type: 'operator', operatorId: stepUp.operatorId });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: ERROR_STATUS[result.error] ?? 400 });
  }

  return NextResponse.json({ ok: true, webQuote: result.webQuote, invoice: result.invoice });
}

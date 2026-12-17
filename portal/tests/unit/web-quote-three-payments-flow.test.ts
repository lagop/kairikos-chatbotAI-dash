// =============================================================================
// 17/12/2026 — el recorrido completo de Web Premium en tres pagos por
// transferencia (50/25/25), con las piezas reales encadenadas:
//
//   generate-invoice (pago 1) → mark-paid → webhook invoice.paid →
//   generate-final-invoice (pago 2) → mark-paid → webhook →
//   generate-final-invoice (pago 3) → mark-paid → webhook → web activa.
//
// Solo se sustituyen los bordes: la base de datos (un almacén en memoria),
// Stripe (un doble que emite facturas numeradas), el correo, la sesión del
// operador y el TOTP. Las rutas, web-quote-invoicing, createWebQuoteInvoice,
// syncInvoiceFromStripe, markInvoicePaidManually y
// activateClientProductFromWebQuotePayment son los de verdad.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  webQuote: null as Row | null,
  clientProduct: null as Row | null,
  settings: null as Row | null,
  invoices: [] as Row[],
  audits: [] as Row[],
  seq: 0,
}));

const stripeState = vi.hoisted(() => ({
  invoices: new Map<string, Record<string, unknown>>(),
  createCalls: [] as { params: Record<string, unknown>; opts: { idempotencyKey?: string } | undefined }[],
  n: 0,
}));

const emailSpy = vi.hoisted(() => ({ sendWebQuoteInvoiceEmail: vi.fn() }));

vi.mock('@/lib/client-site', () => ({
  assignSiteToNewContract: vi.fn().mockResolvedValue({ clientSiteId: 'site_1' }),
  ensurePrimaryClientSite: vi.fn(),
}));
vi.mock('@/lib/custom-care', () => ({ createCustomCareOffer: vi.fn() }));
vi.mock('@/lib/web-quote-email', () => ({
  sendWebQuoteInvoiceEmail: (...args: unknown[]) => emailSpy.sendWebQuoteInvoiceEmail(...args),
}));
vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: async () => ({ ok: true, sessionId: 's1', operatorId: 'op_1' }),
}));
vi.mock('@/lib/operator-totp-stepup', () => ({
  requireTotpStepUp: async () => ({ ok: true, operatorId: 'op_1', sessionId: 's1' }),
}));
vi.mock('@/lib/stripe-billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stripe-billing')>();
  return { ...actual, ensureCustomerForTenant: async () => 'cus_1' };
});

vi.mock('@/lib/stripe', () => {
  const finalized = (id: string) => stripeState.invoices.get(id)!;
  return {
    isStripeConfigured: async () => true,
    StripeUnavailableError: class StripeUnavailableError extends Error {},
    getStripe: async () => ({
      invoices: {
        create: async (params: Record<string, unknown>, opts?: { idempotencyKey?: string }) => {
          stripeState.createCalls.push({ params, opts });
          stripeState.n += 1;
          const id = `in_${stripeState.n}`;
          stripeState.invoices.set(id, {
            id,
            status: 'draft',
            number: null,
            amount_due: 0,
            amount_paid: 0,
            currency: 'eur',
            created: 1_800_000_000 + stripeState.n,
            metadata: params.metadata,
            footer: params.footer,
            invoice_pdf: null,
            hosted_invoice_url: null,
          });
          return { id };
        },
        finalizeInvoice: async (id: string) => {
          const inv = finalized(id);
          Object.assign(inv, {
            status: 'open',
            number: `KAI-000${id.slice(3)}`,
            invoice_pdf: `https://pay.stripe.com/invoice/${id}/pdf`,
            hosted_invoice_url: `https://invoice.stripe.com/i/${id}`,
          });
          return { ...inv };
        },
        pay: async (id: string) => {
          const inv = finalized(id);
          Object.assign(inv, { status: 'paid', amount_paid: inv.amount_due, paid_out_of_band: true });
          return { ...inv };
        },
      },
      invoiceItems: {
        create: async (params: { invoice: string; amount: number; description: string }) => {
          const inv = finalized(params.invoice);
          inv.amount_due = params.amount;
          inv.description = params.description;
          return { id: `ii_${params.invoice}` };
        },
      },
    }),
  };
});

vi.mock('@/lib/prisma', () => {
  const copy = <T,>(v: T): T => (v ? { ...v } : v);
  const prisma: Record<string, unknown> = {
    webQuote: {
      findUnique: async ({ where }: { where: { id?: string; clientProductId?: string } }) => {
        const q = db.webQuote;
        if (!q) return null;
        if (where.id && where.id !== q.id) return null;
        if (where.clientProductId && where.clientProductId !== q.clientProductId) return null;
        return copy(q);
      },
      update: async ({ data }: { data: Row }) => {
        Object.assign(db.webQuote!, data);
        return copy(db.webQuote);
      },
    },
    webQuoteAudit: { create: async ({ data }: { data: Row }) => (db.audits.push(data), data) },
    clientProduct: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        db.clientProduct && where.id === db.clientProduct.id ? { ...db.clientProduct, product: { code: 'web' } } : null,
      update: async ({ data }: { data: Row }) => {
        Object.assign(db.clientProduct!, data);
        return copy(db.clientProduct);
      },
    },
    clientProductAudit: { create: async ({ data }: { data: Row }) => data },
    chatbotClient: {
      findUnique: async () => ({ email: 'cliente@example.com', companyName: 'Clínica Ejemplo', name: 'Ejemplo' }),
    },
    webSalesSettings: { findUnique: async () => copy(db.settings) },
    invoice: {
      upsert: async ({ where, create, update }: { where: { stripeId: string }; create: Row; update: Row }) => {
        const existing = db.invoices.find((i) => i.stripeId === where.stripeId);
        if (existing) return Object.assign(existing, update);
        db.seq += 1;
        const row = { id: `inv_${db.seq}`, createdAt: new Date(1_800_000_000_000 + db.seq), ...create };
        db.invoices.push(row);
        return row;
      },
      findUnique: async ({ where }: { where: { id?: string; stripeId?: string } }) =>
        copy(db.invoices.find((i) => (where.id ? i.id === where.id : i.stripeId === where.stripeId)) ?? null),
      findFirst: async ({ where }: { where: { clientProductId: string } }) =>
        copy(
          [...db.invoices]
            .filter((i) => i.clientProductId === where.clientProductId)
            .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())[0] ?? null,
        ),
      update: async ({ where, data }: { where: { id: string }; data: Row }) =>
        Object.assign(db.invoices.find((i) => i.id === where.id)!, data),
    },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  return { prisma, isDatabaseConfigured: true };
});

import { activateClientProductFromWebQuotePayment, syncInvoiceFromStripe } from '@/lib/stripe-billing';
import type Stripe from 'stripe';

const QUOTE_ID = 'wq_1';
const CP_ID = 'cp_1';

beforeEach(() => {
  db.webQuote = {
    id: QUOTE_ID,
    clientId: 'client_1',
    clientProductId: CP_ID,
    tenantId: 'tenant_1',
    status: 'accepted',
    amountCents: 285000,
    depositCents: null,
    installmentPercents: [50, 25, 25],
    installmentsPaid: 0,
    currency: 'eur',
    description: 'Web Premium',
    monthlyCents: null,
    monthlyStartsAfterMonths: 12,
  };
  db.clientProduct = { id: CP_ID, clientId: 'client_1', productId: 'prod_web', tenantId: 'tenant_1', status: 'quote_pending' };
  // IBAN de ejemplo estándar (no es una cuenta real).
  db.settings = { transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051332' };
  db.invoices = [];
  db.audits = [];
  db.seq = 0;
  stripeState.invoices.clear();
  stripeState.createCalls = [];
  stripeState.n = 0;
  emailSpy.sendWebQuoteInvoiceEmail.mockReset().mockResolvedValue({ ok: true, messageId: 'msg' });
});

const params = { params: Promise.resolve({ id: QUOTE_ID }) };

async function generateFirst() {
  const { POST } = await import('@/app/api/admin/portal/web-quotes/[id]/generate-invoice/route');
  return POST({} as NextRequest, params);
}

async function generateNext() {
  const { POST } = await import('@/app/api/admin/portal/web-quotes/[id]/generate-final-invoice/route');
  return POST({} as NextRequest, params);
}

/** El operador marca la transferencia recibida y llega el webhook invoice.paid. */
async function markPaidAndDeliverWebhook(reference: string) {
  const { POST } = await import('@/app/api/admin/portal/web-quotes/[id]/mark-paid/route');
  const res = await POST({ json: async () => ({ channel: 'transfer', reference }) } as unknown as NextRequest, params);
  expect(res.status).toBe(200);
  const paidStripeId = db.invoices[db.invoices.length - 1].stripeId as string;
  const paid = stripeState.invoices.get(paidStripeId)! as unknown as Stripe.Invoice;
  await syncInvoiceFromStripe(paid);
  await activateClientProductFromWebQuotePayment(paid);
}

describe('Web Premium en tres pagos por transferencia', () => {
  it('50/25/25: tres facturas, tres cobros, y la web se activa solo al cobrar el último', async () => {
    // Pago 1 de 3 — al firmar.
    expect((await generateFirst()).status).toBe(200);
    expect(db.webQuote!.status).toBe('invoiced_deposit');
    await markPaidAndDeliverWebhook('TRF-1');
    expect(db.webQuote).toMatchObject({ status: 'deposit_paid', installmentsPaid: 1 });
    expect(db.clientProduct!.status).toBe('quote_pending');

    // Pago 2 de 3 — al aprobar el diseño.
    expect((await generateNext()).status).toBe(200);
    expect(db.webQuote!.status).toBe('invoiced_final');
    await markPaidAndDeliverWebhook('TRF-2');
    expect(db.webQuote).toMatchObject({ status: 'deposit_paid', installmentsPaid: 2 });
    expect(db.clientProduct!.status).toBe('quote_pending');

    // Pago 3 de 3 — antes de publicar.
    expect((await generateNext()).status).toBe(200);
    expect(db.webQuote!.status).toBe('invoiced_final');
    await markPaidAndDeliverWebhook('TRF-3');
    expect(db.webQuote).toMatchObject({ status: 'paid', installmentsPaid: 3 });
    expect(db.clientProduct!.status).toBe('active');

    // Las tres facturas: importes, papeles, una clave de idempotencia por pago
    // y los datos de la transferencia en el pie.
    expect(db.invoices.map((i) => [i.amountDueCents, i.invoiceRole, i.status, i.paymentChannel, i.paymentReference])).toEqual([
      [142500, 'deposit', 'paid', 'transfer', 'TRF-1'],
      [71250, 'installment', 'paid', 'transfer', 'TRF-2'],
      [71250, 'final', 'paid', 'transfer', 'TRF-3'],
    ]);
    expect(stripeState.createCalls.map((c) => c.opts?.idempotencyKey)).toEqual([
      'web_quote_invoice:wq_1:deposit:draft',
      'web_quote_invoice:wq_1:installment-2:draft',
      'web_quote_invoice:wq_1:installment-3:draft',
    ]);
    for (const call of stripeState.createCalls) {
      expect(call.params.footer).toContain('IBAN ES91 2100 0418 4502 0005 1332');
    }
    expect(stripeState.invoices.get('in_2')!.description).toBe('Web Premium — Pago 2 de 3 (25 %)');

    // Un correo por factura, con su número como concepto.
    expect(emailSpy.sendWebQuoteInvoiceEmail.mock.calls.map((c) => [c[0].installment, c[0].installments, c[0].invoiceNumber])).toEqual([
      [1, 3, 'KAI-0001'],
      [2, 3, 'KAI-0002'],
      [3, 3, 'KAI-0003'],
    ]);

    // Ya pagado: no hay un cuarto pago que facturar.
    const extra = await generateNext();
    expect(extra.status).toBe(409);
    expect((await extra.json()).error).toBe('not_deposit_paid');
  });

  it('un webhook repetido del pago 2 no cuenta dos veces ni salta de estado', async () => {
    await generateFirst();
    await markPaidAndDeliverWebhook('TRF-1');
    await generateNext();
    await markPaidAndDeliverWebhook('TRF-2');
    await activateClientProductFromWebQuotePayment(stripeState.invoices.get('in_2') as unknown as Stripe.Invoice);
    expect(db.webQuote).toMatchObject({ status: 'deposit_paid', installmentsPaid: 2 });
  });

  it('sin la cuenta de la transferencia no factura nada y el presupuesto sigue aceptado', async () => {
    db.settings = { transferHolder: null, transferIban: null };
    const res = await generateFirst();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('transfer_details_missing');
    expect(stripeState.createCalls).toHaveLength(0);
    expect(db.webQuote!.status).toBe('accepted');
  });

  it('pago único: una factura «full» y la web se activa al cobrarla', async () => {
    db.webQuote!.installmentPercents = [100];
    await generateFirst();
    expect(db.webQuote!.status).toBe('invoiced');
    await markPaidAndDeliverWebhook('TRF-1');
    expect(db.webQuote).toMatchObject({ status: 'paid', installmentsPaid: 1 });
    expect(db.clientProduct!.status).toBe('active');
    expect(stripeState.createCalls[0].opts?.idempotencyKey).toBe('web_quote_invoice:wq_1:full:draft');
  });
});

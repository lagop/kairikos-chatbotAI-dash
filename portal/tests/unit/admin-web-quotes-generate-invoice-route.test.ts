// =============================================================================
// Unit tests for POST /api/admin/portal/web-quotes/[id]/generate-invoice.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  requireTotpStepUp: vi.fn(),
  isStripeConfigured: vi.fn(),
  findUniqueWebQuote: vi.fn(),
  findUniqueClientProduct: vi.fn(),
  findUniqueInvoice: vi.fn(),
  findUniqueChatbotClient: vi.fn(),
  ensureCustomerForTenant: vi.fn(),
  createWebQuoteInvoice: vi.fn(),
  syncInvoiceFromStripe: vi.fn(),
  webQuoteUpdate: vi.fn(),
  webQuoteAuditCreate: vi.fn(),
  sendWebQuoteInvoiceEmail: vi.fn(),
  findUniqueWebSalesSettings: vi.fn(),
}));

const mockTx = {
  webQuote: { update: (...args: unknown[]) => mockState.webQuoteUpdate(...args) },
  webQuoteAudit: { create: (...args: unknown[]) => mockState.webQuoteAuditCreate(...args) },
};

vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...args: unknown[]) => mockState.authenticateAdminRequest(...args),
}));

vi.mock('@/lib/operator-totp-stepup', () => ({
  requireTotpStepUp: (...args: unknown[]) => mockState.requireTotpStepUp(...args),
}));

vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: (...args: unknown[]) => mockState.isStripeConfigured(...args),
}));

vi.mock('@/lib/stripe-billing', () => ({
  ensureCustomerForTenant: (...args: unknown[]) => mockState.ensureCustomerForTenant(...args),
  createWebQuoteInvoice: (...args: unknown[]) => mockState.createWebQuoteInvoice(...args),
  syncInvoiceFromStripe: (...args: unknown[]) => mockState.syncInvoiceFromStripe(...args),
}));

vi.mock('@/lib/web-quote-email', () => ({
  sendWebQuoteInvoiceEmail: (...args: unknown[]) => mockState.sendWebQuoteInvoiceEmail(...args),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
    webQuote: { findUnique: (...args: unknown[]) => mockState.findUniqueWebQuote(...args) },
    clientProduct: { findUnique: (...args: unknown[]) => mockState.findUniqueClientProduct(...args) },
    invoice: { findUnique: (...args: unknown[]) => mockState.findUniqueInvoice(...args) },
    chatbotClient: { findUnique: (...args: unknown[]) => mockState.findUniqueChatbotClient(...args) },
    webSalesSettings: { findUnique: (...args: unknown[]) => mockState.findUniqueWebSalesSettings(...args) },
  },
  isDatabaseConfigured: true,
}));

const AUTH_OK = { ok: true, sessionId: 's1', operatorId: 'op_1' };
const STEP_UP_OK = { ok: true, operatorId: 'op_1', sessionId: 's1' };
const ACCEPTED_QUOTE = {
  id: 'wq_1',
  clientId: 'client_1',
  clientProductId: 'cp_1',
  status: 'accepted',
  amountCents: 99900,
  depositCents: null,
  installmentPercents: [] as number[],
  installmentsPaid: 0,
  currency: 'eur',
  description: 'Sitio web a medida',
};

beforeEach(() => {
  mockState.authenticateAdminRequest.mockReset().mockResolvedValue(AUTH_OK);
  mockState.requireTotpStepUp.mockReset().mockResolvedValue(STEP_UP_OK);
  mockState.isStripeConfigured.mockReset().mockResolvedValue(true);
  mockState.findUniqueWebQuote.mockReset().mockResolvedValue(ACCEPTED_QUOTE);
  mockState.findUniqueClientProduct.mockReset().mockResolvedValue({ id: 'cp_1', tenantId: 'tenant_1' });
  mockState.findUniqueInvoice.mockReset().mockResolvedValue({ id: 'inv_1', stripeId: 'in_1' });
  mockState.ensureCustomerForTenant.mockReset().mockResolvedValue('cus_1');
  mockState.createWebQuoteInvoice.mockReset().mockResolvedValue({ id: 'in_1', status: 'open' });
  mockState.syncInvoiceFromStripe.mockReset().mockResolvedValue(undefined);
  mockState.webQuoteUpdate.mockReset().mockResolvedValue({ ...ACCEPTED_QUOTE, status: 'invoiced' });
  mockState.webQuoteAuditCreate.mockReset().mockResolvedValue({});
  mockState.findUniqueChatbotClient.mockReset().mockResolvedValue({ email: 'aurora@example.com', companyName: 'Peluquería Aurora', name: 'Aurora' });
  mockState.sendWebQuoteInvoiceEmail.mockReset().mockResolvedValue({ ok: true, messageId: 'msg_1' });
  // IBAN de ejemplo estándar (no es una cuenta real).
  mockState.findUniqueWebSalesSettings
    .mockReset()
    .mockResolvedValue({ transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051332' });
});

async function callRoute() {
  const { POST } = await import('@/app/api/admin/portal/web-quotes/[id]/generate-invoice/route');
  return POST({} as NextRequest, { params: { id: 'wq_1' } });
}

describe('POST /api/admin/portal/web-quotes/[id]/generate-invoice', () => {
  it('403s without a fresh TOTP step-up', async () => {
    mockState.requireTotpStepUp.mockResolvedValueOnce({ ok: false, status: 403, error: 'totp_step_up_required' });
    const res = await callRoute();
    expect(res.status).toBe(403);
    expect(mockState.createWebQuoteInvoice).not.toHaveBeenCalled();
  });

  it('503s when Stripe is not configured', async () => {
    mockState.isStripeConfigured.mockResolvedValueOnce(false);
    const res = await callRoute();
    expect(res.status).toBe(503);
  });

  it('409s not_accepted when the quote is not in the accepted state', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ ...ACCEPTED_QUOTE, status: 'sent' });
    const res = await callRoute();
    expect(res.status).toBe(409);
    expect((await res.clone().json()).error).toBe('not_accepted');
    expect(mockState.createWebQuoteInvoice).not.toHaveBeenCalled();
  });

  it('creates the invoice with the quote amount/description and marks the quote invoiced', async () => {
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(mockState.createWebQuoteInvoice).toHaveBeenCalledWith(
      expect.objectContaining({
        stripeCustomerId: 'cus_1',
        amountCents: 99900,
        currency: 'eur',
        description: 'Sitio web a medida',
        metadata: expect.objectContaining({
          kairikos_web_quote_id: 'wq_1',
          kairikos_client_product_id: 'cp_1',
          kairikos_invoice_role: 'full',
        }),
      }),
    );
    expect(mockState.syncInvoiceFromStripe).toHaveBeenCalled();
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'invoiced' } }),
    );
  });

  it('503s no_tenant when the ClientProduct has no tenant', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({ id: 'cp_1', tenantId: null });
    const res = await callRoute();
    expect(res.status).toBe(503);
    expect((await res.clone().json()).error).toBe('no_tenant');
    expect(mockState.ensureCustomerForTenant).not.toHaveBeenCalled();
  });

  it('503s stripe_customer_create_failed when no Stripe customer can be resolved', async () => {
    mockState.ensureCustomerForTenant.mockResolvedValueOnce(null);
    const res = await callRoute();
    expect(res.status).toBe(503);
    expect((await res.clone().json()).error).toBe('stripe_customer_create_failed');
    expect(mockState.createWebQuoteInvoice).not.toHaveBeenCalled();
  });

  it('502s stripe_error when the Stripe call throws', async () => {
    mockState.createWebQuoteInvoice.mockRejectedValueOnce(new Error('stripe down'));
    const res = await callRoute();
    expect(res.status).toBe(502);
    expect(mockState.webQuoteUpdate).not.toHaveBeenCalled();
  });

  it('lleva los datos de la transferencia en el pie de la factura y en el correo', async () => {
    mockState.findUniqueInvoice.mockResolvedValueOnce({ id: 'inv_1', stripeId: 'in_1', number: 'KAI-0001', invoicePdfUrl: 'https://pay.stripe.com/pdf/1' });
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(mockState.createWebQuoteInvoice).toHaveBeenCalledWith(
      expect.objectContaining({
        footer: 'Pago por transferencia a Kairikos Ejemplo, IBAN ES91 2100 0418 4502 0005 1332. En el concepto, indica el número de esta factura.',
        metadata: expect.objectContaining({ kairikos_installment: '1', kairikos_installments: '1' }),
        idempotencyKey: 'web_quote_invoice:wq_1:full',
      }),
    );
    expect(mockState.sendWebQuoteInvoiceEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        installment: 1,
        installments: 1,
        invoiceNumber: 'KAI-0001',
        invoicePdfUrl: 'https://pay.stripe.com/pdf/1',
        transfer: { holder: 'Kairikos Ejemplo', iban: 'ES9121000418450200051332' },
      }),
    );
  });

  it.each([
    ['sin fila de ajustes', null],
    ['sin IBAN', { transferHolder: 'Kairikos Ejemplo', transferIban: null }],
    ['sin titular', { transferHolder: '  ', transferIban: 'ES9121000418450200051332' }],
  ])('409 transfer_details_missing %s, sin tocar Stripe ni el estado', async (_label, row) => {
    mockState.findUniqueWebSalesSettings.mockResolvedValueOnce(row);
    const res = await callRoute();
    expect(res.status).toBe(409);
    expect((await res.clone().json()).error).toBe('transfer_details_missing');
    expect(mockState.ensureCustomerForTenant).not.toHaveBeenCalled();
    expect(mockState.createWebQuoteInvoice).not.toHaveBeenCalled();
    expect(mockState.webQuoteUpdate).not.toHaveBeenCalled();
  });

  it('con 50/25/25, factura el pago 1 de 3 (50 %) y deja el presupuesto en invoiced_deposit', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ ...ACCEPTED_QUOTE, amountCents: 285000, installmentPercents: [50, 25, 25] });
    mockState.webQuoteUpdate.mockResolvedValueOnce({ ...ACCEPTED_QUOTE, status: 'invoiced_deposit' });

    const res = await callRoute();

    expect(res.status).toBe(200);
    expect(mockState.createWebQuoteInvoice).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 142500,
        description: 'Sitio web a medida — Pago 1 de 3 (50 %)',
        metadata: expect.objectContaining({
          kairikos_invoice_role: 'deposit',
          kairikos_installment: '1',
          kairikos_installments: '3',
        }),
        idempotencyKey: 'web_quote_invoice:wq_1:deposit',
      }),
    );
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'invoiced_deposit' } }),
    );
  });

  it('with a legacy depositCents set, invoices only the deposit and marks the quote invoiced_deposit', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ ...ACCEPTED_QUOTE, depositCents: 30000 });
    mockState.webQuoteUpdate.mockResolvedValueOnce({ ...ACCEPTED_QUOTE, depositCents: 30000, status: 'invoiced_deposit' });

    const res = await callRoute();

    expect(res.status).toBe(200);
    expect(mockState.createWebQuoteInvoice).toHaveBeenCalledWith(
      expect.objectContaining({
        amountCents: 30000,
        metadata: expect.objectContaining({ kairikos_invoice_role: 'deposit' }),
      }),
    );
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'invoiced_deposit' } }),
    );
  });

  it('still 200s when the notification email fails (best-effort, never blocks the response)', async () => {
    mockState.sendWebQuoteInvoiceEmail.mockResolvedValueOnce({ ok: false, error: 'resend down' });
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect((await res.clone().json()).ok).toBe(true);
  });
});

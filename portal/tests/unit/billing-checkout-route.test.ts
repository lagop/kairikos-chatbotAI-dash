// =============================================================================
// WP-12 / WP-19 — unit tests for POST /api/admin/portal/billing/checkout.
//
// WP-12 covered the setup-fee handling: a Product can now carry a
// one-time setupFeeCents alongside its recurring priceCents. If there's a
// fee to charge, the route must refuse to create a subscription unless the
// fee's Stripe price is provisioned (stripeSetupPriceId) — otherwise the
// client would be silently undercharged — and when it IS provisioned, the
// fee rides along as an `add_invoice_items` entry on the same subscription
// create call.
//
// WP-19 adds:
//   * A product with NO recurring price at all (stripeRecurringPriceId
//     null — e.g. the web platform's pago único) creates a one-off
//     Invoice instead of a Subscription.
//   * The current_period_start/end null-date fix: a fresh 'incomplete'
//     subscription has neither field populated by Stripe yet; the route
//     used to write `new Date(0)` (1970-01-01) via `?? 0`, now it writes
//     `null` via toDate() (imported for real — it's a pure function, no
//     need to mock it).
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  findUniqueClientProduct: vi.fn(),
  subscriptionFindUnique: vi.fn(),
  subscriptionFindUniqueOrThrow: vi.fn(),
  syncSubscriptionFromStripe: vi.fn(),
  invoiceFindFirst: vi.fn(),
  ensureCustomerForClient: vi.fn(),
  createOneTimeInvoice: vi.fn(),
  syncInvoiceFromStripe: vi.fn(),
  findUniqueOrThrowInvoice: vi.fn(),
  isStripeConfigured: vi.fn(),
  subscriptionsCreate: vi.fn(),
}));

vi.mock('@/lib/operator-totp-stepup', () => ({
  requireTotpStepUp: async () => ({ ok: true, operatorId: 'op_1', sessionId: 's' }),
}));
vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...args: unknown[]) => mockState.authenticateAdminRequest(...args),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    clientProduct: {
      findUnique: (...args: unknown[]) => mockState.findUniqueClientProduct(...args),
    },
    subscription: {
      findUnique: (...args: unknown[]) => mockState.subscriptionFindUnique(...args),
      findUniqueOrThrow: (...args: unknown[]) => mockState.subscriptionFindUniqueOrThrow(...args),
    },
    invoice: {
      findFirst: (...args: unknown[]) => mockState.invoiceFindFirst(...args),
      findUniqueOrThrow: (...args: unknown[]) => mockState.findUniqueOrThrowInvoice(...args),
    },
  },
  isDatabaseConfigured: true,
}));

vi.mock('@/lib/stripe-billing', () => ({
  ensureCustomerForClient: (...args: unknown[]) => mockState.ensureCustomerForClient(...args),
  createOneTimeInvoice: (...args: unknown[]) => mockState.createOneTimeInvoice(...args),
  syncInvoiceFromStripe: (...args: unknown[]) => mockState.syncInvoiceFromStripe(...args),
  syncSubscriptionFromStripe: (...args: unknown[]) => mockState.syncSubscriptionFromStripe(...args),
}));

vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: () => mockState.isStripeConfigured(),
  getStripe: () => ({
    subscriptions: { create: (...args: unknown[]) => mockState.subscriptionsCreate(...args) },
  }),
}));

function makeRequest(body: unknown) {
  return { json: async () => body } as unknown as Parameters<
    typeof import('@/app/api/admin/portal/billing/checkout/route').POST
  >[0];
}

const BASE_CLIENT_PRODUCT = {
  id: 'cp_1',
  client: { id: 'client_1', tenantId: 'tenant_1', email: 'a@b.com', name: 'Client' },
};

beforeEach(() => {
  mockState.authenticateAdminRequest.mockReset().mockResolvedValue({ ok: true, operatorId: 'op_1' });
  mockState.findUniqueClientProduct.mockReset();
  mockState.subscriptionFindUnique.mockReset().mockResolvedValue(null);
  mockState.subscriptionFindUniqueOrThrow.mockReset().mockResolvedValue({ id: 'sub_row_1', status: 'incomplete' });
  mockState.syncSubscriptionFromStripe.mockReset().mockResolvedValue(undefined);
  mockState.invoiceFindFirst.mockReset().mockResolvedValue(null);
  mockState.ensureCustomerForClient.mockReset().mockResolvedValue('cus_123');
  mockState.createOneTimeInvoice.mockReset();
  mockState.syncInvoiceFromStripe.mockReset().mockResolvedValue(undefined);
  mockState.findUniqueOrThrowInvoice.mockReset();
  mockState.isStripeConfigured.mockReset().mockReturnValue(true);
  mockState.subscriptionsCreate.mockReset().mockResolvedValue({
    id: 'sub_stripe_1',
    status: 'incomplete',
    cancel_at_period_end: false,
    metadata: {},
    // WP-19 — a fresh 'incomplete' subscription genuinely has neither
    // field yet; omitting them (not `= 0`) is what the old `?? 0` bug
    // masked.
  });
});

describe('POST /api/admin/portal/billing/checkout — setup fee handling (WP-12)', () => {
  it('refuses with 404 when the product has a setup fee but no Stripe setup price provisioned', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: {
        id: 'prod_1',
        tier: 'pro',
        stripeRecurringPriceId: 'price_recurring_1',
        stripeSetupPriceId: null,
        setupFeeCents: 39900,
        priceCents: 24900,
        currency: 'EUR',
      },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));
    const body = await res.clone().json();

    expect(res.status).toBe(404);
    expect(body.error).toBe('product_setup_price_id_missing');
    expect(mockState.subscriptionsCreate).not.toHaveBeenCalled();
  });

  it('includes add_invoice_items for the setup fee when its Stripe price IS provisioned', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: {
        id: 'prod_1',
        code: 'chatbot',
        tier: 'pro',
        stripeRecurringPriceId: 'price_recurring_1',
        stripeSetupPriceId: 'price_setup_1',
        setupFeeCents: 39900,
        priceCents: 24900,
        currency: 'EUR',
      },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));

    expect(res.status).toBe(201);
    expect(mockState.subscriptionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [{ price: 'price_recurring_1' }],
        add_invoice_items: [{ price: 'price_setup_1' }],
      }),
      { idempotencyKey: 'kairikos_operator_subscription:cp_1:month:first' },
    );
  });

  // Pago anual (01/10/2026) desde el operador: Llamadas va por aquí.
  it('anual: el precio del año, sin alta, y la suscripción apuntada como anual', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: {
        id: 'prod_1',
        code: 'recall',
        tier: 'solo',
        stripeRecurringPriceId: 'price_recurring_1',
        stripeAnnualPriceId: 'price_annual_1',
        stripeSetupPriceId: 'price_setup_1',
        setupFeeCents: 9900,
        priceCents: 12900,
        currency: 'EUR',
      },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111', billing: 'annual' }));

    expect(res.status).toBe(201);
    const call = mockState.subscriptionsCreate.mock.calls[0][0];
    expect(call.items).toEqual([{ price: 'price_annual_1' }]);
    expect(call).not.toHaveProperty('add_invoice_items');
  });

  it('anual sin precio anual en Stripe: lo rechaza sin tocar Stripe', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: {
        id: 'prod_1',
        code: 'recall',
        tier: 'solo',
        stripeRecurringPriceId: 'price_recurring_1',
        stripeAnnualPriceId: null,
        stripeSetupPriceId: null,
        setupFeeCents: 0,
        priceCents: 12900,
        currency: 'EUR',
      },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111', billing: 'annual' }));

    expect(res.status).toBe(400);
    expect(mockState.subscriptionsCreate).not.toHaveBeenCalled();
  });

  it('omits add_invoice_items entirely for a product with no setup fee', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: {
        id: 'prod_2',
        code: 'seo',
        tier: 'standard',
        stripeRecurringPriceId: 'price_seo_1',
        stripeSetupPriceId: null,
        setupFeeCents: 0,
        priceCents: 19900,
        currency: 'EUR',
      },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));

    expect(res.status).toBe(201);
    const call = mockState.subscriptionsCreate.mock.calls[0][0];
    expect(call).not.toHaveProperty('add_invoice_items');
  });
});

describe('POST /api/admin/portal/billing/checkout — no cobrar dos veces (26/12/2026)', () => {
  const RECURRING = {
    ...BASE_CLIENT_PRODUCT,
    product: {
      id: 'prod_1',
      code: 'chatbot',
      tier: 'pro',
      stripeRecurringPriceId: 'price_recurring_1',
      stripeSetupPriceId: null,
      setupFeeCents: 0,
      priceCents: 24900,
      currency: 'EUR',
    },
  };
  const post = async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce(RECURRING);
    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    return POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));
  };

  it('con una suscripción viva contesta 409 y no llama a Stripe', async () => {
    mockState.subscriptionFindUnique.mockResolvedValueOnce({ stripeId: 'sub_old', status: 'active' });
    const res = await post();
    expect(res.status).toBe(409);
    expect(mockState.subscriptionsCreate).not.toHaveBeenCalled();
  });

  it('tras una baja sí deja contratar, con otra clave, y guarda por el camino del webhook', async () => {
    mockState.subscriptionFindUnique.mockResolvedValueOnce({ stripeId: 'sub_old', status: 'canceled' });
    const res = await post();
    expect(res.status).toBe(201);
    expect(mockState.subscriptionsCreate.mock.calls[0][1]).toEqual({
      idempotencyKey: 'kairikos_operator_subscription:cp_1:month:sub_old',
    });
    expect(mockState.syncSubscriptionFromStripe).toHaveBeenCalledWith(expect.objectContaining({ id: 'sub_stripe_1' }));
  });
});

describe('POST /api/admin/portal/billing/checkout — one-time-purchase products (WP-19)', () => {
  const ONE_TIME_PRODUCT = {
    id: 'prod_web',
    code: 'web',
    tier: 'standard',
    stripeRecurringPriceId: null,
    stripeSetupPriceId: 'price_setup_web_1',
    setupFeeCents: 79900,
    priceCents: 0,
    currency: 'EUR',
  };

  it('creates a one-off Invoice, never a Subscription, for a product with no recurring price', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: ONE_TIME_PRODUCT,
    });
    mockState.createOneTimeInvoice.mockResolvedValueOnce({
      id: 'in_stripe_1',
      status: 'open',
      hosted_invoice_url: 'https://invoice.stripe.com/i/in_stripe_1',
    });
    mockState.findUniqueOrThrowInvoice.mockResolvedValueOnce({
      id: 'inv_row_1',
      status: 'open',
      hostInvoiceUrl: 'https://invoice.stripe.com/i/in_stripe_1',
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));
    const body = await res.clone().json();

    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      invoiceId: 'inv_row_1',
      stripeInvoiceId: 'in_stripe_1',
      stripeCustomerId: 'cus_123',
      status: 'open',
      hostInvoiceUrl: 'https://invoice.stripe.com/i/in_stripe_1',
    });
    expect(mockState.subscriptionsCreate).not.toHaveBeenCalled();
    expect(mockState.createOneTimeInvoice).toHaveBeenCalledWith({
      clientProductId: 'cp_1',
      stripeCustomerId: 'cus_123',
      stripeSetupPriceId: 'price_setup_web_1',
      metadata: expect.objectContaining({ kairikos_client_product_id: 'cp_1' }),
      idempotencyKey: 'kairikos_operator_invoice:cp_1',
    });
    expect(mockState.syncInvoiceFromStripe).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'in_stripe_1' }),
    );
  });

  it('refuses with 404 when a one-time-only product has neither a recurring price nor a setup fee', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: { ...ONE_TIME_PRODUCT, stripeSetupPriceId: null, setupFeeCents: 0 },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));
    const body = await res.clone().json();

    expect(res.status).toBe(404);
    expect(body.error).toBe('product_price_id_missing');
    expect(mockState.createOneTimeInvoice).not.toHaveBeenCalled();
    expect(mockState.subscriptionsCreate).not.toHaveBeenCalled();
  });

  it('refuses with 404 when a one-time-only product has a fee but no Stripe setup price provisioned', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      ...BASE_CLIENT_PRODUCT,
      product: { ...ONE_TIME_PRODUCT, stripeSetupPriceId: null },
    });

    const { POST } = await import('@/app/api/admin/portal/billing/checkout/route');
    const res = await POST(makeRequest({ clientProductId: '11111111-1111-1111-1111-111111111111' }));
    const body = await res.clone().json();

    expect(res.status).toBe(404);
    expect(body.error).toBe('product_setup_price_id_missing');
    expect(mockState.createOneTimeInvoice).not.toHaveBeenCalled();
  });
});

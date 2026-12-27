// =============================================================================
// createProductCheckoutSession (src/lib/stripe-billing.ts) — unit tests.
//
// Extraído de POST /api/portal/billing/checkout (WP-30) al refactorizar
// esa ruta para que sea un wrapper fino sobre esta función, con
// POST /api/admin/portal/clients como segundo llamante (alta manual de
// operador, enlace de pago para un cliente sin sesión propia). Este
// fichero hereda los fixtures y la mayoría de los casos de
// tests/unit/portal-billing-checkout-route.test.ts — esa suite ahora
// solo cubre lo que sigue siendo responsabilidad de la ruta (sesión,
// validación del body, mapeo de estado HTTP).
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  isProductContracted: vi.fn(),
  findUniqueProduct: vi.fn(),
  findUniqueClient: vi.fn(),
  findFirstClientProduct: vi.fn(),
  clientProductCreate: vi.fn(),
  clientProductUpdate: vi.fn(),
  clientProductAuditCreate: vi.fn(),
  isStripeConfigured: vi.fn(),
  checkoutSessionsCreate: vi.fn(),
  checkoutSessionsRetrieve: vi.fn(),
  checkoutSessionsExpire: vi.fn(),
  clientProductUpdateMany: vi.fn(),
  clientProductFindUnique: vi.fn(),
}));

const mockTx = {
  clientProduct: {
    create: (...args: unknown[]) => mockState.clientProductCreate(...args),
    update: (...args: unknown[]) => mockState.clientProductUpdate(...args),
  },
  clientProductAudit: {
    create: (...args: unknown[]) => mockState.clientProductAuditCreate(...args),
  },
};

vi.mock('@/lib/client-product-access', () => ({
  isProductContracted: (...args: unknown[]) => mockState.isProductContracted(...args),
  // Multi-instancia — el checkout solo aplica already_contracted a los
  // productos que NO son multi-instancia. Se usa la lista de verdad, no una
  // copia: si cambia, estos tests tienen que enterarse.
  MULTI_INSTANCE_PRODUCT_CODES: ['web', 'seo'],
  isMultiInstanceProduct: (code: string) => ['web', 'seo'].includes(code),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
    product: { findUnique: (...args: unknown[]) => mockState.findUniqueProduct(...args) },
    chatbotClient: { findUnique: (...args: unknown[]) => mockState.findUniqueClient(...args) },
    clientProduct: {
      findFirst: (...args: unknown[]) => mockState.findFirstClientProduct(...args),
      findUnique: (...args: unknown[]) => mockState.clientProductFindUnique(...args),
      updateMany: (...args: unknown[]) => mockState.clientProductUpdateMany(...args),
    },
    // ensureCustomerForClient vive en el MISMO módulo que la función
    // bajo prueba y createProductCheckoutSession la llama como
    // referencia local, no a través del objeto de exportaciones — un
    // vi.mock('@/lib/stripe-billing', ...) parcial nunca interceptaría
    // esa llamada interna. Se deja correr de verdad y se le da un
    // cliente con stripeCustomerId propio ya puesto para que tome su
    // atajo sin tocar Stripe.
  },
  isDatabaseConfigured: true,
}));

vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: () => mockState.isStripeConfigured(),
  getStripe: () => ({
    checkout: {
      sessions: {
        create: (...args: unknown[]) => mockState.checkoutSessionsCreate(...args),
        retrieve: (...args: unknown[]) => mockState.checkoutSessionsRetrieve(...args),
        expire: (...args: unknown[]) => mockState.checkoutSessionsExpire(...args),
      },
    },
  }),
  StripeUnavailableError: class StripeUnavailableError extends Error {},
}));

const RECURRING_PRODUCT = {
  id: '11111111-1111-1111-1111-111111111111',
  code: 'seo',
  tier: 'standard',
  isActive: true,
  stripeRecurringPriceId: 'price_recurring_1',
  stripeSetupPriceId: null,
  setupFeeCents: 0,
  priceCents: 19900,
  currency: 'EUR',
};
const ONE_TIME_PRODUCT = {
  id: '22222222-2222-2222-2222-222222222222',
  code: 'onetime-test',
  tier: 'standard',
  isActive: true,
  stripeRecurringPriceId: null,
  stripeSetupPriceId: 'price_setup_web_1',
  setupFeeCents: 79900,
  priceCents: 0,
  currency: 'EUR',
};

const ACTOR_ID = 'client:client_1';

beforeEach(() => {
  mockState.isProductContracted.mockReset().mockResolvedValue(false);
  mockState.findUniqueProduct.mockReset().mockResolvedValue(RECURRING_PRODUCT);
  mockState.findUniqueClient.mockReset().mockResolvedValue({ id: 'client_1', tenantId: 'tenant_1', stripeCustomerId: 'cus_123', tenant: { stripeCustomerId: 'cus_compartido' } });
  mockState.findFirstClientProduct.mockReset().mockResolvedValue(null);
  mockState.clientProductCreate.mockReset().mockResolvedValue({ id: 'cp_1' });
  mockState.clientProductUpdate.mockReset().mockResolvedValue({ id: 'cp_1', status: 'cancelled' });
  mockState.clientProductAuditCreate.mockReset();
  mockState.isStripeConfigured.mockReset().mockReturnValue(true);
  mockState.checkoutSessionsCreate.mockReset().mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.com/pay/cs_test_1' });
  mockState.checkoutSessionsRetrieve.mockReset();
  mockState.checkoutSessionsExpire.mockReset().mockResolvedValue({});
  mockState.clientProductUpdateMany.mockReset().mockResolvedValue({ count: 1 });
  mockState.clientProductFindUnique.mockReset();
});

describe('createProductCheckoutSession — guards', () => {
  it('rejects with already_contracted when the client already has a SINGLE-instance product active', async () => {
    // El fixture recurrente pasó a ser 'seo', que desde la fase 2 es
    // multi-instancia: para éste ya NO aplica already_contracted. Aquí se
    // usa uno de instancia única, que es lo que este caso quería probar.
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, code: 'reviews' });
    mockState.isProductContracted.mockResolvedValueOnce(true);
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toEqual({ ok: false, error: 'already_contracted' });
    expect(mockState.clientProductCreate).not.toHaveBeenCalled();
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('deja contratar OTRA VEZ un producto multi-instancia — una web más', async () => {
    // Fase 2 multi-instancia: 'seo' se vende por web, así que tener uno activo
    // no impide comprar el siguiente. Es el caso que abre la venta.
    mockState.isProductContracted.mockResolvedValue(true);
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toMatchObject({ ok: true });
    expect(mockState.clientProductCreate).toHaveBeenCalled();
  });

  it('rejects with requires_chatbot for leads when the client does not have chatbot active', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, code: 'leads' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toEqual({ ok: false, error: 'requires_chatbot' });
    expect(mockState.clientProductCreate).not.toHaveBeenCalled();
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  // Plan de precios del 01/10/2026 — Chatbot Premium ya incluye la captación.
  it('rechaza con included_in_plan la captación a quien tiene Chatbot Premium', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, code: 'leads' });
    mockState.isProductContracted.mockImplementation((_p: unknown, _c: unknown, code: string) =>
      Promise.resolve(code === 'chatbot'),
    );
    mockState.findFirstClientProduct.mockImplementation(async (args: { where: { product?: { code?: string } } }) =>
      args.where.product?.code === 'chatbot' ? { id: 'cp_premium' } : null,
    );
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toEqual({ ok: false, error: 'included_in_plan' });
    expect(mockState.findFirstClientProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ product: { code: 'chatbot', tier: { in: ['premium'] } } }),
      }),
    );
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('allows leads checkout when the client already has chatbot active', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, code: 'leads' });
    mockState.isProductContracted.mockImplementation((_p: unknown, _c: unknown, code: string) =>
      Promise.resolve(code === 'chatbot'),
    );
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(result.ok).toBe(true);
    expect(mockState.checkoutSessionsCreate).toHaveBeenCalled();
  });

  it('rejects with product_not_found for an inactive or missing product', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, isActive: false });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toEqual({ ok: false, error: 'product_not_found' });
  });

  it("rejects with product_requires_quote for code='web' — no longer sells at a fixed price", async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...ONE_TIME_PRODUCT, code: 'web' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: ONE_TIME_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toEqual({ ok: false, error: 'product_requires_quote' });
    expect(mockState.clientProductCreate).not.toHaveBeenCalled();
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  // 25/10/2026 — la excepción: comprada desde su borrador. Pago único y el
  // borrador en la metadata, para que la activación cree el sitio con él.
  it("cobra 'web' como pago único cuando viene de su borrador, con el borrador en la metadata", async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...ONE_TIME_PRODUCT, code: 'web' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const token = 'd'.repeat(64);
    const result = await createProductCheckoutSession({
      clientId: 'client_1',
      productId: ONE_TIME_PRODUCT.id,
      actorId: ACTOR_ID,
      webDraft: { kind: 'public', token },
    });
    expect(result.ok).toBe(true);
    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        metadata: expect.objectContaining({ kairikos_web_draft_kind: 'public', kairikos_web_draft_token: token }),
      }),
    );
  });

  it('rejects with product_price_id_missing when a one-time-only product has neither recurring price nor setup fee provisioned', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...ONE_TIME_PRODUCT, stripeSetupPriceId: null, setupFeeCents: 0 });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: ONE_TIME_PRODUCT.id, actorId: ACTOR_ID });
    expect(result).toMatchObject({ ok: false, error: 'product_price_id_missing' });
  });
});

describe('createProductCheckoutSession — ClientProduct pre-creation', () => {
  it('creates a pending_payment ClientProduct and writes a checkout_started audit row before calling Stripe', async () => {
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    expect(result.ok).toBe(true);
    expect(mockState.findFirstClientProduct).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clientId: 'client_1', productId: RECURRING_PRODUCT.id, status: { in: ['cancelled'] } },
      }),
    );
    expect(mockState.clientProductCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'pending_payment' }) }),
    );
    expect(mockState.clientProductAuditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientProductId: 'cp_1',
        action: 'checkout_started',
        statusAfter: 'pending_payment',
        actorId: ACTOR_ID,
      }),
    });
  });

  it('embeds kairikos_client_product_id in the Checkout Session metadata from creation, before Stripe is ever called', async () => {
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    const createCallIndex = mockState.clientProductCreate.mock.invocationCallOrder[0];
    const stripeCallIndex = mockState.checkoutSessionsCreate.mock.invocationCallOrder[0];
    expect(createCallIndex).toBeLessThan(stripeCallIndex);

    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ kairikos_client_product_id: 'cp_1' }),
        subscription_data: expect.objectContaining({
          metadata: expect.objectContaining({ kairikos_client_product_id: 'cp_1' }),
        }),
      }),
    );
  });
});

describe('createProductCheckoutSession — session mode branching', () => {
  it('creates a subscription-mode session with just the recurring line item when there is no setup fee', async () => {
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'subscription', line_items: [{ price: 'price_recurring_1', quantity: 1 }] }),
    );
  });

  // 2026-09-16 — sin esto, los códigos que anulan el alta
  // (stripe-promotions.ts) existen en Stripe pero el cliente no tiene
  // dónde escribirlos.
  it('muestra la casilla de código promocional en el pago de una suscripción', async () => {
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'subscription', allow_promotion_codes: true }),
    );
  });

  it('adds the one-time setup price as a second line item in subscription mode when present', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, stripeSetupPriceId: 'price_setup_1', setupFeeCents: 9900 });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'subscription',
        line_items: [
          { price: 'price_recurring_1', quantity: 1 },
          { price: 'price_setup_1', quantity: 1 },
        ],
      }),
    );
  });

  // Plan de precios del 01/10/2026 — el pago anual.
  it('anual: cobra solo el precio del año, sin la línea de alta, y lo deja en los metadatos', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({
      ...RECURRING_PRODUCT,
      stripeSetupPriceId: 'price_setup_1',
      setupFeeCents: 9900,
      stripeAnnualPriceId: 'price_annual_1',
    });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({
      clientId: 'client_1',
      productId: RECURRING_PRODUCT.id,
      actorId: ACTOR_ID,
      billing: 'annual',
    });

    expect(result.ok).toBe(true);
    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'subscription',
        line_items: [{ price: 'price_annual_1', quantity: 1 }],
        subscription_data: { metadata: expect.objectContaining({ kairikos_billing_interval: 'annual' }) },
      }),
    );
  });

  it('anual sin precio anual creado: lo rechaza ANTES de crear la fila pendiente', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, stripeAnnualPriceId: null });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({
      clientId: 'client_1',
      productId: RECURRING_PRODUCT.id,
      actorId: ACTOR_ID,
      billing: 'annual',
    });

    expect(result).toEqual({ ok: false, error: 'annual_price_missing', productId: RECURRING_PRODUCT.id });
    expect(mockState.clientProductCreate).not.toHaveBeenCalled();
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('anual de un pago único (la web): no existe', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...ONE_TIME_PRODUCT, stripeAnnualPriceId: 'price_x' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({
      clientId: 'client_1',
      productId: ONE_TIME_PRODUCT.id,
      actorId: ACTOR_ID,
      billing: 'annual',
    });
    expect(result).toEqual(expect.objectContaining({ ok: false, error: 'annual_price_missing' }));
  });

  it('sin billing sigue siendo mensual, con su alta', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({
      ...RECURRING_PRODUCT,
      stripeSetupPriceId: 'price_setup_1',
      setupFeeCents: 9900,
      stripeAnnualPriceId: 'price_annual_1',
    });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [
          { price: 'price_recurring_1', quantity: 1 },
          { price: 'price_setup_1', quantity: 1 },
        ],
        metadata: expect.objectContaining({ kairikos_billing_interval: 'monthly' }),
      }),
    );
  });

  it('creates a payment-mode session with invoice_creation enabled for a one-time-only product', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce(ONE_TIME_PRODUCT);
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: ONE_TIME_PRODUCT.id, actorId: ACTOR_ID });

    expect(result.ok).toBe(true);
    expect(mockState.checkoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        line_items: [{ price: 'price_setup_web_1', quantity: 1 }],
        allow_promotion_codes: true,
        invoice_creation: expect.objectContaining({
          enabled: true,
          invoice_data: expect.objectContaining({ metadata: expect.objectContaining({ kairikos_client_product_id: 'cp_1' }) }),
        }),
      }),
    );
  });
});

describe('createProductCheckoutSession — Stripe failure rollback', () => {
  it('reverts the ClientProduct and writes a checkout_failed audit row when session creation throws', async () => {
    mockState.checkoutSessionsCreate.mockRejectedValueOnce(new Error('stripe_down'));
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    const result = await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    expect(result).toEqual({ ok: false, error: 'stripe_error' });
    expect(mockState.clientProductUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cp_1' }, data: expect.objectContaining({ status: 'cancelled' }) }),
    );
    expect(mockState.clientProductAuditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'checkout_failed', statusBefore: 'pending_payment' }),
    });
  });

  it('restores the reused row exactly as it was (status and cancelledAt) when session creation throws', async () => {
    const cancelledAt = new Date('2026-08-01T10:00:00Z');
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, code: 'reviews' });
    mockState.findFirstClientProduct.mockResolvedValueOnce({ id: 'cp_1', status: 'pending_payment', cancelledAt: null });
    mockState.checkoutSessionsCreate.mockRejectedValueOnce(new Error('stripe_down'));
    mockState.clientProductUpdate.mockResolvedValueOnce({ id: 'cp_1', status: 'pending_payment' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });

    expect(mockState.clientProductUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { status: 'pending_payment', cancelledAt: null } }),
    );

    mockState.findFirstClientProduct.mockResolvedValueOnce({ id: 'cp_2', status: 'cancelled', cancelledAt });
    mockState.checkoutSessionsCreate.mockRejectedValueOnce(new Error('stripe_down'));
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(mockState.clientProductUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { status: 'cancelled', cancelledAt } }),
    );
  });
});

// Revisión de seguridad 22/09/2026 — comprar una segunda línea reaprovechaba
// la PRIMERA fila del producto aunque estuviera activa: la línea que el
// cliente ya pagaba pasaba a pending_payment y, si abandonaba el pago, a
// cancelled, con Stripe cobrándola igual.
describe('createProductCheckoutSession — which ClientProduct row is reused', () => {
  it('a multi-instance product only ever reuses a cancelled row, never a live or in-flight one', async () => {
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    const { where } = mockState.findFirstClientProduct.mock.calls[0][0];
    expect(where.status).toEqual({ in: ['cancelled'] });
  });

  it('a single-instance product may also reuse its own abandoned pending_payment row', async () => {
    mockState.findUniqueProduct.mockResolvedValueOnce({ ...RECURRING_PRODUCT, code: 'reviews' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    const { where } = mockState.findFirstClientProduct.mock.calls[0][0];
    expect(where.status).toEqual({ in: ['cancelled', 'pending_payment'] });
    expect(where.status.in).not.toContain('active');
    expect(where.status.in).not.toContain('paused');
    expect(where.status.in).not.toContain('past_due');
  });

  it('with an active line already in place, a new pending row is CREATED — the live one is never updated', async () => {
    mockState.isProductContracted.mockResolvedValue(true);
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    await createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
    expect(mockState.clientProductCreate).toHaveBeenCalledTimes(1);
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });
});

describe('createProductCheckoutSession — una sola página de pago viva', () => {
  const PENDING = { id: 'cp_1', status: 'pending_payment', cancelledAt: null, checkoutSessionId: 'cs_old' };
  const start = async () => {
    mockState.findUniqueProduct.mockResolvedValue({ ...RECURRING_PRODUCT, code: 'reviews' });
    mockState.findFirstClientProduct.mockResolvedValue(PENDING);
    mockState.clientProductUpdate.mockResolvedValue({ id: 'cp_1' });
    const { createProductCheckoutSession } = await import('@/lib/stripe-billing');
    return createProductCheckoutSession({ clientId: 'client_1', productId: RECURRING_PRODUCT.id, actorId: ACTOR_ID });
  };

  it('cierra la anterior antes de abrir otra', async () => {
    mockState.checkoutSessionsRetrieve.mockResolvedValue({ status: 'open' });
    expect(await start()).toMatchObject({ ok: true });
    expect(mockState.checkoutSessionsExpire).toHaveBeenCalledWith('cs_old');
  });

  it('si la anterior ya se pagó, no abre otra', async () => {
    mockState.checkoutSessionsRetrieve.mockResolvedValue({ status: 'complete' });
    expect(await start()).toEqual({ ok: false, error: 'already_contracted' });
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('si Stripe no contesta por la anterior, no se arriesga a cobrar dos veces', async () => {
    mockState.checkoutSessionsRetrieve.mockRejectedValue(new Error('timeout'));
    expect(await start()).toEqual({ ok: false, error: 'stripe_error' });
    expect(mockState.checkoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('doble clic: gana la primera página y la otra se cierra', async () => {
    mockState.checkoutSessionsRetrieve
      .mockResolvedValueOnce({ status: 'expired' })
      .mockResolvedValueOnce({ status: 'open' })
      .mockResolvedValueOnce({ status: 'open', url: 'https://checkout.stripe.com/pay/ganadora' });
    mockState.clientProductUpdateMany.mockResolvedValue({ count: 0 });
    mockState.clientProductFindUnique.mockResolvedValue({ checkoutSessionId: 'cs_ganadora' });
    expect(await start()).toMatchObject({ ok: true, url: 'https://checkout.stripe.com/pay/ganadora' });
    expect(mockState.checkoutSessionsExpire).toHaveBeenCalledWith('cs_test_1');
  });
});

describe('ensureCustomerForClient', () => {
  it('nunca devuelve el cliente de Stripe compartido por todos', async () => {
    mockState.findUniqueClient.mockResolvedValue({ stripeCustomerId: 'cus_compartido', tenant: { stripeCustomerId: 'cus_compartido' }, id: 'client_1', name: 'N', email: 'a@b.example', companyName: null, tenantId: 't' });
    const { ensureCustomerForClient } = await import('@/lib/stripe-billing');
    // Este getStripe no tiene customers.create: intentar crear uno nuevo es la prueba.
    await expect(ensureCustomerForClient('client_1')).rejects.toThrow();
  });
});

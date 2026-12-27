// =============================================================================
// KAIA-4262 / WP-19 — unit tests for src/lib/stripe-billing.ts.
//
// Covers the WP-19 additions specifically:
//   * syncSubscriptionFromStripe now throws explicitly instead of writing
//     an empty-string tenantId when ClientProduct.tenantId is null (the
//     audit's bug #2).
//   * syncInvoiceFromStripe now handles a one-time-purchase invoice (no
//     Stripe subscription at all) by resolving the ClientProduct via
//     metadata, same pattern syncSubscriptionFromStripe already used.
//   * createOneTimeInvoice's Stripe Invoicing API call shape.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Fase 4 multi-instancia — el sitio de cada contratación tiene sus propios
// tests (client-site.test.ts); aquí solo se comprueba que se pide.
const clientSiteMock = vi.hoisted(() => ({
  assignSiteToNewContract: vi.fn(),
  ensurePrimaryClientSite: vi.fn(),
}));
vi.mock('@/lib/client-site', () => clientSiteMock);

// 03/12/2026 — el traspaso de configuración entre chatbots tiene su propia
// suite (chatbot-config-carryover.test.ts); aquí solo que la activación lo pide.
const carryOverMock = vi.hoisted(() => ({
  carryOverChatbotConfigOnActivation: vi.fn().mockResolvedValue({ moved: false, reason: 'no_predecessor' }),
}));
vi.mock('@/lib/chatbot-config-carryover', () => carryOverMock);

// 25/10/2026 — la web comprada desde su borrador. Sus reglas tienen su propia
// suite (web-self-serve.test.ts); aquí solo que la activación las llama.
const webSelfServeMock = vi.hoisted(() => ({
  resolveWebDraft: vi.fn(),
  createClientWebsiteFromDraft: vi.fn(),
}));
vi.mock('@/lib/web-self-serve', () => webSelfServeMock);

const mockState = vi.hoisted(() => ({
  findUniqueClientProduct: vi.fn(),
  findUniqueSubscription: vi.fn(),
  subscriptionUpsert: vi.fn(),
  subscriptionUpdate: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
  checkoutRetrieve: vi.fn(),
  checkoutExpire: vi.fn(),
  notifyOperator: vi.fn(),
  clientProductUpdateMany: vi.fn(),
  invoiceUpsert: vi.fn(),
  invoicesCreate: vi.fn(),
  invoiceItemsCreate: vi.fn(),
  invoicesFinalize: vi.fn(),
  clientProductUpdate: vi.fn(),
  clientProductAuditCreate: vi.fn(),
  ensureRecallSubscription: vi.fn(),
  ensureSeoProfile: vi.fn(),
  ensureProspectingCampaign: vi.fn(),
  ensureLeadQualificationProfile: vi.fn(),
  ensureConversationDigestSchedule: vi.fn(),
}));

vi.mock('@/lib/operator-notify', () => ({
  notifyOperatorOfExecutionFailure: (...args: unknown[]) => mockState.notifyOperator(...args),
}));

vi.mock('@/lib/recall-onboarding', () => ({
  ensureRecallSubscription: (...args: unknown[]) => mockState.ensureRecallSubscription(...args),
}));

vi.mock('@/lib/product-onboarding', () => ({
  ensureSeoProfile: (...args: unknown[]) => mockState.ensureSeoProfile(...args),
  ensureProspectingCampaign: (...args: unknown[]) => mockState.ensureProspectingCampaign(...args),
  ensureLeadQualificationProfile: (...args: unknown[]) => mockState.ensureLeadQualificationProfile(...args),
  ensureConversationDigestSchedule: (...args: unknown[]) => mockState.ensureConversationDigestSchedule(...args),
}));

const mockTx = {
  clientProduct: {
    update: (...args: unknown[]) => mockState.clientProductUpdate(...args),
    updateMany: (...args: unknown[]) => mockState.clientProductUpdateMany(...args),
    findUniqueOrThrow: async () => ({ clientId: 'client_1', productId: 'prod_1', tenantId: 'tenant_1' }),
  },
  clientProductAudit: {
    create: (...args: unknown[]) => mockState.clientProductAuditCreate(...args),
  },
};

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
    clientProduct: {
      findUnique: (...args: unknown[]) => mockState.findUniqueClientProduct(...args),
    },
    subscription: {
      findUnique: (...args: unknown[]) => mockState.findUniqueSubscription(...args),
      upsert: (...args: unknown[]) => mockState.subscriptionUpsert(...args),
      update: (...args: unknown[]) => mockState.subscriptionUpdate(...args),
    },
    invoice: {
      upsert: (...args: unknown[]) => mockState.invoiceUpsert(...args),
    },
  },
}));

vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: () => true,
  getStripe: () => ({
    subscriptions: {
      retrieve: (...args: unknown[]) => mockState.subscriptionsRetrieve(...args),
      cancel: (...args: unknown[]) => mockState.subscriptionsCancel(...args),
    },
    checkout: {
      sessions: {
        retrieve: (...args: unknown[]) => mockState.checkoutRetrieve(...args),
        expire: (...args: unknown[]) => mockState.checkoutExpire(...args),
      },
    },
    invoices: {
      create: (...args: unknown[]) => mockState.invoicesCreate(...args),
      finalizeInvoice: (...args: unknown[]) => mockState.invoicesFinalize(...args),
    },
    invoiceItems: {
      create: (...args: unknown[]) => mockState.invoiceItemsCreate(...args),
    },
  }),
  StripeUnavailableError: class StripeUnavailableError extends Error {},
}));

import {
  syncSubscriptionFromStripe,
  syncInvoiceFromStripe,
  createOneTimeInvoice,
  toDate,
  activateClientProductFromCheckout,
  expireClientProductFromCheckout,
  deleteSubscriptionFromStripe,
  stopStripeBillingForClientProduct,
} from '@/lib/stripe-billing';

beforeEach(() => {
  mockState.findUniqueClientProduct.mockReset();
  mockState.findUniqueSubscription.mockReset();
  mockState.subscriptionUpsert.mockReset().mockResolvedValue({});
  mockState.subscriptionUpdate.mockReset().mockResolvedValue({});
  mockState.subscriptionsRetrieve.mockReset();
  mockState.subscriptionsCancel.mockReset().mockResolvedValue({});
  mockState.checkoutRetrieve.mockReset();
  mockState.checkoutExpire.mockReset().mockResolvedValue({});
  mockState.notifyOperator.mockReset().mockResolvedValue({ ok: true });
  mockState.clientProductUpdateMany.mockReset().mockResolvedValue({ count: 1 });
  mockState.invoiceUpsert.mockReset().mockResolvedValue({});
  mockState.invoicesCreate.mockReset();
  mockState.invoiceItemsCreate.mockReset();
  mockState.invoicesFinalize.mockReset();
  mockState.clientProductUpdate.mockReset().mockResolvedValue({
    id: 'cp_1',
    clientId: 'client_1',
    productId: 'prod_1',
    tenantId: 'tenant_1',
  });
  mockState.clientProductAuditCreate.mockReset();
  mockState.ensureRecallSubscription.mockReset().mockResolvedValue({ created: true, subscriptionId: 'sub_recall_1' });
  mockState.ensureSeoProfile.mockReset().mockResolvedValue({ created: true, id: 'seo_profile_1' });
  mockState.ensureProspectingCampaign.mockReset().mockResolvedValue({ created: true, id: 'campaign_1' });
  mockState.ensureLeadQualificationProfile.mockReset().mockResolvedValue({ created: true, id: 'lqp_1' });
  mockState.ensureConversationDigestSchedule.mockReset().mockResolvedValue({ created: true, id: 'digest_1' });
});

function makeStripeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub_1',
    status: 'active',
    customer: 'cus_1',
    items: { data: [{ price: { id: 'price_1', unit_amount: 24900, currency: 'eur' } }] },
    cancel_at_period_end: false,
    canceled_at: null,
    metadata: { kairikos_client_product_id: 'cp_1' },
    ...overrides,
  } as never;
}

describe('syncSubscriptionFromStripe — tenantId guard (WP-19 bug fix)', () => {
  it('throws explicitly instead of writing an empty-string tenantId when ClientProduct.tenantId is null', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      id: 'cp_1',
      clientId: 'client_1',
      tenantId: null,
      client: { stripeCustomerId: 'cus_1' },
    });

    await expect(syncSubscriptionFromStripe(makeStripeSubscription())).rejects.toThrow(
      'client_product_missing_tenant_id:cp_1',
    );
    expect(mockState.subscriptionUpsert).not.toHaveBeenCalled();
  });

  it('proceeds normally when tenantId is present', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      id: 'cp_1',
      clientId: 'client_1',
      tenantId: 'tenant_1',
      client: { stripeCustomerId: 'cus_1' },
    });

    await syncSubscriptionFromStripe(makeStripeSubscription());
    expect(mockState.subscriptionUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ tenantId: 'tenant_1' }),
      }),
    );
  });

  // Pago anual (01/10/2026): sin el intervalo, el MRR contaría el año como un mes.
  it('guarda el intervalo: year para una anual, month para el resto', async () => {
    const cp = { id: 'cp_1', clientId: 'client_1', tenantId: 'tenant_1', client: { stripeCustomerId: 'cus_1' } };
    mockState.findUniqueClientProduct.mockResolvedValueOnce(cp);
    await syncSubscriptionFromStripe(
      makeStripeSubscription({
        items: { data: [{ price: { id: 'price_y', unit_amount: 249000, currency: 'eur', recurring: { interval: 'year' } } }] },
      } as never),
    );
    expect(mockState.subscriptionUpsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ billingInterval: 'year', amountCents: 249000 }),
        update: expect.objectContaining({ billingInterval: 'year' }),
      }),
    );

    mockState.findUniqueClientProduct.mockResolvedValueOnce(cp);
    await syncSubscriptionFromStripe(makeStripeSubscription());
    expect(mockState.subscriptionUpsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ billingInterval: 'month' }) }),
    );
  });

  it('throws when the Stripe subscription has no kairikos_client_product_id metadata', async () => {
    await expect(
      syncSubscriptionFromStripe(makeStripeSubscription({ metadata: {} })),
    ).rejects.toThrow('stripe_subscription_missing_kairikos_client_product_id');
  });
});

describe('syncInvoiceFromStripe — subscription-linked path', () => {
  it('resolves tenantId/clientId via the Subscription row and writes subscriptionId', async () => {
    mockState.findUniqueSubscription.mockResolvedValueOnce({
      id: 'sub_row_1',
      tenantId: 'tenant_1',
      clientId: 'client_1',
    });

    await syncInvoiceFromStripe({
      id: 'in_1',
      status: 'paid',
      subscription: 'sub_1',
      amount_due: 24900,
      amount_paid: 24900,
      created: 1723600000,
    } as never);

    expect(mockState.invoiceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          tenantId: 'tenant_1',
          clientId: 'client_1',
          subscriptionId: 'sub_row_1',
          clientProductId: null,
        }),
      }),
    );
  });

  it('si la suscripción no es nuestra, ignora la factura', async () => {
    mockState.findUniqueSubscription.mockResolvedValue(null);
    mockState.subscriptionsRetrieve.mockResolvedValue({ id: 'sub_unknown', metadata: {} });
    await syncInvoiceFromStripe({ id: 'in_1', subscription: 'sub_unknown' } as never);
    expect(mockState.invoiceUpsert).not.toHaveBeenCalled();
  });

  it('si la factura llega antes que su suscripción, la trae de Stripe en vez de perderla', async () => {
    mockState.subscriptionsRetrieve.mockResolvedValue(makeStripeSubscription());
    mockState.findUniqueClientProduct.mockResolvedValue({ id: 'cp_1', clientId: 'client_1', tenantId: 'tenant_1' });
    let saved = false;
    mockState.subscriptionUpsert.mockImplementation(async () => { saved = true; return {}; });
    mockState.findUniqueSubscription.mockImplementation(async () => (saved ? { id: 'row_1', tenantId: 'tenant_1', clientId: 'client_1' } : null));
    // Forma nueva de la API: la suscripción va en parent.
    await syncInvoiceFromStripe({ id: 'in_1', status: 'paid', amount_due: 1, amount_paid: 1, created: 1, parent: { subscription_details: { subscription: 'sub_1' } } } as never);
    expect(mockState.invoiceUpsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ subscriptionId: 'row_1' }) }));
  });

  it('una previsión sin id (invoice.upcoming) no se guarda', async () => {
    await syncInvoiceFromStripe({ subscription: 'sub_1' } as never);
    expect(mockState.invoiceUpsert).not.toHaveBeenCalled();
  });
});

describe('syncInvoiceFromStripe — one-time-purchase path (WP-19)', () => {
  it('resolves tenantId/clientId via ClientProduct metadata when there is no subscription at all', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      id: 'cp_web_1',
      tenantId: 'tenant_1',
      clientId: 'client_1',
    });

    await syncInvoiceFromStripe({
      id: 'in_one_time_1',
      status: 'paid',
      amount_due: 79900,
      amount_paid: 79900,
      created: 1723600000,
      metadata: { kairikos_client_product_id: 'cp_web_1' },
    } as never);

    expect(mockState.findUniqueSubscription).not.toHaveBeenCalled();
    expect(mockState.invoiceUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          tenantId: 'tenant_1',
          clientId: 'client_1',
          subscriptionId: null,
          clientProductId: 'cp_web_1',
        }),
      }),
    );
  });

  it('skips a subscription-less invoice with no kairikos_client_product_id metadata (not ours)', async () => {
    await syncInvoiceFromStripe({ id: 'in_manual_1', status: 'open', metadata: {} } as never);
    expect(mockState.invoiceUpsert).not.toHaveBeenCalled();
    expect(mockState.findUniqueClientProduct).not.toHaveBeenCalled();
  });

  it('throws explicitly when the resolved ClientProduct has no tenantId', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      id: 'cp_web_1',
      tenantId: null,
      clientId: 'client_1',
    });

    await expect(
      syncInvoiceFromStripe({
        id: 'in_one_time_1',
        metadata: { kairikos_client_product_id: 'cp_web_1' },
      } as never),
    ).rejects.toThrow('client_product_missing_tenant_id:cp_web_1');
  });

  it('skips when the resolved ClientProduct no longer exists', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce(null);
    await syncInvoiceFromStripe({
      id: 'in_one_time_1',
      metadata: { kairikos_client_product_id: 'cp_gone' },
    } as never);
    expect(mockState.invoiceUpsert).not.toHaveBeenCalled();
  });
});

describe('createOneTimeInvoice', () => {
  it('creates a draft invoice with send_invoice collection, adds the setup-fee item, and finalizes', async () => {
    mockState.invoicesCreate.mockResolvedValueOnce({ id: 'in_draft_1' });
    mockState.invoiceItemsCreate.mockResolvedValueOnce({ id: 'ii_1' });
    mockState.invoicesFinalize.mockResolvedValueOnce({ id: 'in_draft_1', status: 'open' });

    const result = await createOneTimeInvoice({
      clientProductId: 'cp_web_1',
      stripeCustomerId: 'cus_1',
      stripeSetupPriceId: 'price_setup_web_1',
      metadata: { kairikos_client_product_id: 'cp_web_1' },
    });

    expect(mockState.invoicesCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: 'cus_1',
        collection_method: 'send_invoice',
        auto_advance: false,
        metadata: { kairikos_client_product_id: 'cp_web_1' },
      }),
      undefined, // sin clave de idempotencia: solo la usan las facturas de presupuesto
    );
    expect(mockState.invoiceItemsCreate).toHaveBeenCalledWith({
      customer: 'cus_1',
      invoice: 'in_draft_1',
      price: 'price_setup_web_1',
    }, undefined);
    expect(mockState.invoicesFinalize).toHaveBeenCalledWith('in_draft_1', {}, undefined);
    expect(result).toEqual({ id: 'in_draft_1', status: 'open' });
  });
});

describe('activateClientProductFromCheckout (WP-30)', () => {
  function makeSession(overrides: Record<string, unknown> = {}) {
    return { id: 'cs_1', metadata: { kairikos_client_product_id: 'cp_1' }, ...overrides } as never;
  }

  it('flips a pending_payment ClientProduct to active and writes a checkout_completed audit row', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      status: 'pending_payment',
      clientId: 'client_1',
      tenantId: 'tenant_1',
      product: { code: 'chatbot' },
    });

    await activateClientProductFromCheckout(makeSession());

    expect(mockState.clientProductUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cp_1' }, data: expect.objectContaining({ status: 'active' }) }),
    );
    expect(mockState.clientProductAuditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientProductId: 'cp_1',
        action: 'checkout_completed',
        statusBefore: 'pending_payment',
        statusAfter: 'active',
        actorId: 'stripe:checkout.session.completed',
      }),
    });
    // Fase 4 — el negocio se asigna al activarse, con el código del producto pagado.
    expect(clientSiteMock.assignSiteToNewContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ productCode: 'chatbot' }),
    );
  });

  it('una web pagada desde su borrador nace con ese contenido', async () => {
    const token = 'e'.repeat(64);
    const seed = { kind: 'public', token, businessName: 'Fontanería Pérez' };
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      status: 'pending_payment',
      clientId: 'client_1',
      tenantId: 'tenant_1',
      product: { code: 'web' },
    });
    webSelfServeMock.resolveWebDraft.mockResolvedValueOnce(seed);
    webSelfServeMock.createClientWebsiteFromDraft.mockResolvedValueOnce({ ok: true, websiteId: 'w_1' });

    await activateClientProductFromCheckout(
      makeSession({ metadata: { kairikos_client_product_id: 'cp_1', kairikos_web_draft_token: token } }),
    );

    expect(webSelfServeMock.resolveWebDraft).toHaveBeenCalledWith(expect.anything(), token);
    expect(webSelfServeMock.createClientWebsiteFromDraft).toHaveBeenCalledWith(expect.anything(), {
      clientProductId: 'cp_1',
      clientId: 'client_1',
      tenantId: 'tenant_1',
      seed,
    });
  });

  it('una web sin borrador en la metadata no crea sitio (el operador lo hace como siempre)', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({
      status: 'pending_payment',
      clientId: 'client_1',
      tenantId: 'tenant_1',
      product: { code: 'web' },
    });
    webSelfServeMock.createClientWebsiteFromDraft.mockClear();
    await activateClientProductFromCheckout(makeSession());
    expect(webSelfServeMock.createClientWebsiteFromDraft).not.toHaveBeenCalled();
  });

  it('is a no-op when the session has no kairikos_client_product_id metadata (not ours)', async () => {
    await activateClientProductFromCheckout(makeSession({ metadata: {} }));
    expect(mockState.findUniqueClientProduct).not.toHaveBeenCalled();
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });

  it('is a no-op when the ClientProduct is no longer pending_payment (idempotent against duplicate/late delivery)', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({ status: 'active', product: { code: 'chatbot' } });
    await activateClientProductFromCheckout(makeSession());
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });

  it('is a no-op when the ClientProduct row no longer exists', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce(null);
    await activateClientProductFromCheckout(makeSession());
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });

  // Fase 6 — el hueco: comprar 'recall' activaba el ClientProduct y ahí
  // se quedaba, sin ninguna RecallSubscription creada nunca.
  describe("Fase 6 — 'recall' arranca su RecallSubscription al activarse", () => {
    it("crea la RecallSubscription cuando el producto es 'recall'", async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({
        status: 'pending_payment',
        clientId: 'client_1',
        tenantId: 'tenant_1',
        product: { code: 'recall' },
      });

      await activateClientProductFromCheckout(makeSession());

      expect(mockState.ensureRecallSubscription).toHaveBeenCalledWith(
        expect.anything(),
        { clientId: 'client_1', clientProductId: 'cp_1', tenantId: 'tenant_1' },
        { type: 'system', source: 'stripe_checkout' },
      );
    });

    it('no la llama para ningún otro producto', async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({
        status: 'pending_payment',
        clientId: 'client_1',
        tenantId: 'tenant_1',
        product: { code: 'seo' },
      });
      await activateClientProductFromCheckout(makeSession());
      expect(mockState.ensureRecallSubscription).not.toHaveBeenCalled();
    });

    it('no la llama cuando la activación es un no-op (ya no está pending_payment)', async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({ status: 'active', product: { code: 'recall' } });
      await activateClientProductFromCheckout(makeSession());
      expect(mockState.ensureRecallSubscription).not.toHaveBeenCalled();
    });
  });

  // Fase 6 — mismo hueco que 'recall' para los otros tres productos con
  // perfil propio: comprar 'seo'/'prospecting'/'leads' activaba el
  // ClientProduct sin crear nunca su fila de perfil.
  describe("Fase 6 — 'seo', 'prospecting' y 'leads' arrancan su perfil al activarse", () => {
    it("crea el SeoProfile cuando el producto es 'seo'", async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({
        status: 'pending_payment',
        clientId: 'client_1',
        tenantId: 'tenant_1',
        product: { code: 'seo', tier: 'standard' },
      });

      await activateClientProductFromCheckout(makeSession());

      expect(mockState.ensureSeoProfile).toHaveBeenCalledWith(
        expect.anything(),
        { clientId: 'client_1', clientProductId: 'cp_1', tenantId: 'tenant_1' },
        { type: 'system', source: 'stripe_checkout' },
      );
      expect(mockState.ensureProspectingCampaign).not.toHaveBeenCalled();
      expect(mockState.ensureLeadQualificationProfile).not.toHaveBeenCalled();
    });

    it("crea la ProspectingCampaign con la tarifa contratada cuando el producto es 'prospecting'", async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({
        status: 'pending_payment',
        clientId: 'client_1',
        tenantId: 'tenant_1',
        product: { code: 'prospecting', tier: 'team' },
      });

      await activateClientProductFromCheckout(makeSession());

      expect(mockState.ensureProspectingCampaign).toHaveBeenCalledWith(
        expect.anything(),
        { clientId: 'client_1', clientProductId: 'cp_1', tenantId: 'tenant_1', tier: 'team' },
        { type: 'system', source: 'stripe_checkout' },
      );
      expect(mockState.ensureSeoProfile).not.toHaveBeenCalled();
      expect(mockState.ensureLeadQualificationProfile).not.toHaveBeenCalled();
    });

    it("crea el LeadQualificationProfile cuando el producto es 'leads'", async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({
        status: 'pending_payment',
        clientId: 'client_1',
        tenantId: 'tenant_1',
        product: { code: 'leads', tier: 'standard' },
      });

      await activateClientProductFromCheckout(makeSession());

      expect(mockState.ensureLeadQualificationProfile).toHaveBeenCalledWith(
        expect.anything(),
        { clientId: 'client_1', clientProductId: 'cp_1', tenantId: 'tenant_1' },
        { type: 'system', source: 'stripe_checkout' },
      );
      expect(mockState.ensureSeoProfile).not.toHaveBeenCalled();
      expect(mockState.ensureProspectingCampaign).not.toHaveBeenCalled();
    });

    // Un chatbot no tiene perfil propio, pero desde el 22/09/2026 estrena el
    // resumen periódico ya encendido — ver ensureConversationDigestSchedule.
    it('da de alta el resumen de conversaciones al pagar un chatbot', async () => {
      mockState.findUniqueClientProduct.mockResolvedValueOnce({
        status: 'pending_payment',
        clientId: 'client_1',
        tenantId: 'tenant_1',
        product: { code: 'chatbot', tier: 'standard' },
      });
      await activateClientProductFromCheckout(makeSession());
      expect(carryOverMock.carryOverChatbotConfigOnActivation).toHaveBeenCalledWith(expect.anything(), {
        clientProductId: 'cp_1',
        actorId: 'stripe:checkout.session.completed',
      });
      expect(mockState.ensureSeoProfile).not.toHaveBeenCalled();
      expect(mockState.ensureProspectingCampaign).not.toHaveBeenCalled();
      expect(mockState.ensureLeadQualificationProfile).not.toHaveBeenCalled();
      expect(mockState.ensureConversationDigestSchedule).toHaveBeenCalledWith(
        expect.anything(),
        { clientId: 'client_1', clientProductId: 'cp_1', tenantId: 'tenant_1' },
      );
    });
  });
});

describe('expireClientProductFromCheckout (WP-30)', () => {
  function makeSession(overrides: Record<string, unknown> = {}) {
    return { id: 'cs_1', metadata: { kairikos_client_product_id: 'cp_1' }, ...overrides } as never;
  }

  it('flips a pending_payment ClientProduct to cancelled and writes a checkout_expired audit row', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({ status: 'pending_payment' });

    await expireClientProductFromCheckout(makeSession());

    expect(mockState.clientProductUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cp_1' }, data: expect.objectContaining({ status: 'cancelled' }) }),
    );
    expect(mockState.clientProductAuditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'checkout_expired',
        statusBefore: 'pending_payment',
        statusAfter: 'cancelled',
        actorId: 'stripe:checkout.session.expired',
      }),
    });
  });

  it('11/11/2026 — no cancela una oferta de mantenimiento a medida: el cliente puede reintentar el pago', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({ status: 'pending_payment', customPriceCents: 8900 });
    await expireClientProductFromCheckout(makeSession());
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });

  it('does not touch a ClientProduct that already turned active (the completed event won the race)', async () => {
    mockState.findUniqueClientProduct.mockResolvedValueOnce({ status: 'active' });
    await expireClientProductFromCheckout(makeSession());
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });
});

describe('toDate', () => {
  it('returns null for null/undefined epoch seconds', () => {
    expect(toDate(null)).toBeNull();
    expect(toDate(undefined)).toBeNull();
  });

  it('converts a real epoch-seconds value to a Date', () => {
    expect(toDate(1723600000)).toEqual(new Date(1723600000 * 1000));
  });
});

// =============================================================================
// Auditoría del 26/12/2026 — cobros que se perdían o se duplicaban.
// =============================================================================
describe('volver a contratar tras una baja', () => {
  beforeEach(() => {
    mockState.findUniqueClientProduct.mockResolvedValue({ id: 'cp_1', clientId: 'client_1', tenantId: 'tenant_1' });
  });
  const rows = (previous: unknown) =>
    mockState.findUniqueSubscription.mockImplementation(async ({ where }: { where: { stripeId?: string } }) => (where.stripeId ? null : previous));

  it('reutiliza la fila de la suscripción anterior en vez de chocar con el índice único', async () => {
    rows({ id: 'row_old', stripeId: 'sub_old', status: 'canceled' });
    await syncSubscriptionFromStripe(makeStripeSubscription({ id: 'sub_new' }));
    expect(mockState.subscriptionUpsert).not.toHaveBeenCalled();
    expect(mockState.subscriptionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'row_old' }, data: expect.objectContaining({ stripeId: 'sub_new', status: 'active' }) }),
    );
  });

  it('dos suscripciones vivas para lo mismo: avisa y no pisa la que hay', async () => {
    rows({ id: 'row_old', stripeId: 'sub_old', status: 'active' });
    await syncSubscriptionFromStripe(makeStripeSubscription({ id: 'sub_new' }));
    expect(mockState.subscriptionUpdate).not.toHaveBeenCalled();
    expect(mockState.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'client_1', workflowName: 'cobros:suscripcion_duplicada' }));
  });

  it('el "deleted" atrasado de la antigua no apaga lo que ya paga con la nueva', async () => {
    rows({ id: 'row_1' });
    // La fila de la antigua ya no existe: refleja la nueva.
    mockState.subscriptionUpdate.mockRejectedValue(new Error('P2025'));
    await deleteSubscriptionFromStripe('sub_old', 'cp_1');
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
    expect(mockState.clientProductUpdateMany).not.toHaveBeenCalled();
  });
});

describe('eventos de suscripción fuera de orden', () => {
  beforeEach(() => {
    mockState.findUniqueClientProduct.mockResolvedValue({ id: 'cp_1', clientId: 'client_1', tenantId: 'tenant_1' });
  });

  it('un "updated" que llega después de la baja no la resucita', async () => {
    mockState.findUniqueSubscription.mockResolvedValue({ id: 'row_1', clientProductId: 'cp_1', status: 'canceled' });
    await syncSubscriptionFromStripe(makeStripeSubscription());
    expect(mockState.subscriptionUpsert).not.toHaveBeenCalled();
  });

  it('pagar una suscripción impagada devuelve el producto', async () => {
    mockState.findUniqueSubscription.mockResolvedValue({ id: 'row_1', clientProductId: 'cp_1', status: 'unpaid' });
    await syncSubscriptionFromStripe(makeStripeSubscription());
    expect(mockState.clientProductUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cp_1', status: 'cancelled', changedBy: 'system:stripe' },
        data: expect.objectContaining({ status: 'active' }),
      }),
    );
  });
});

describe('activar lo pagado', () => {
  const CP = { clientId: 'client_1', tenantId: 'tenant_1', product: { code: 'seo', tier: 'standard' } };
  const session = (extra = {}) => ({ id: 'cs_1', payment_status: 'paid', metadata: { kairikos_client_product_id: 'cp_1' }, ...extra }) as never;

  it('el reintento del mismo pago repite los pasos que faltaron, sin volver a activar', async () => {
    mockState.findUniqueClientProduct.mockResolvedValue({ ...CP, status: 'active', checkoutSessionId: 'cs_1' });
    await activateClientProductFromCheckout(session());
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
    expect(mockState.ensureSeoProfile).toHaveBeenCalledTimes(1);
  });

  it('un segundo pago de algo ya activo avisa al operador', async () => {
    mockState.findUniqueClientProduct.mockResolvedValue({ ...CP, status: 'active', checkoutSessionId: 'cs_otra' });
    await activateClientProductFromCheckout(session());
    expect(mockState.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({ workflowName: 'cobros:pago_sin_activar' }));
    expect(mockState.ensureSeoProfile).not.toHaveBeenCalled();
  });

  it('una página completada sin cobrar todavía no activa nada', async () => {
    mockState.findUniqueClientProduct.mockResolvedValue({ ...CP, status: 'pending_payment', checkoutSessionId: 'cs_1' });
    await activateClientProductFromCheckout(session({ payment_status: 'unpaid' }));
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });

  it('caduca una página vieja: no cancela la que el cliente tiene abierta', async () => {
    mockState.findUniqueClientProduct.mockResolvedValue({ status: 'pending_payment', customPriceCents: null, checkoutSessionId: 'cs_nueva' });
    await expireClientProductFromCheckout(session());
    expect(mockState.clientProductUpdate).not.toHaveBeenCalled();
  });
});

describe('stopStripeBillingForClientProduct', () => {
  const withSub = (status: string) => mockState.findUniqueClientProduct.mockResolvedValue({ status: 'active', checkoutSessionId: null, subscription: { id: 'row_1', stripeId: 'sub_1', status } });

  it('cancela en Stripe y lo apunta', async () => {
    withSub('active');
    expect(await stopStripeBillingForClientProduct('cp_1')).toEqual({ ok: true, cancelledSubscription: true });
    expect(mockState.subscriptionsCancel).toHaveBeenCalledWith('sub_1');
    expect(mockState.subscriptionUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) }));
  });

  it('si Stripe falla, lo dice y no apunta nada', async () => {
    withSub('active');
    mockState.subscriptionsCancel.mockRejectedValue(new Error('timeout'));
    expect(await stopStripeBillingForClientProduct('cp_1')).toEqual({ ok: false, error: 'stripe_cancel_failed' });
    expect(mockState.subscriptionUpdate).not.toHaveBeenCalled();
  });

  it('ya cancelada: nada que hacer', async () => {
    withSub('canceled');
    expect(await stopStripeBillingForClientProduct('cp_1')).toEqual({ ok: true, cancelledSubscription: false });
    expect(mockState.subscriptionsCancel).not.toHaveBeenCalled();
  });
});

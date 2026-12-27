// =============================================================================
// Auditoría del 26/12/2026 — lo que ve el cliente en Facturación
// (getBillingForClient). Los dos fallos que cubre: la próxima factura sumaba
// todas las suscripciones con la fecha más LEJANA, y el portal de pago se abría
// con el cliente de Stripe compartido por todos los negocios.
// =============================================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ client: vi.fn(), portal: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    chatbotClient: { findUnique: (...a: unknown[]) => state.client(...a) },
    invoice: { findMany: async () => [], findFirst: async () => null },
  },
  isDatabaseConfigured: true,
}));
vi.mock('@/lib/stripe', () => ({
  isStripeConfigured: async () => true,
  getStripe: async () => ({ billingPortal: { sessions: { create: (...a: unknown[]) => state.portal(...a) } } }),
}));

import { getBillingForClient } from '@/lib/stripe-billing';

const sub = (id: string, over: Record<string, unknown> = {}) => ({
  id: `cp_${id}`,
  product: { name: id, tier: 'pro', priceCents: 9900, setupFeeCents: 0, currency: 'EUR' },
  invoices: [],
  subscription: {
    id,
    status: 'active',
    currentPeriodEnd: new Date('2027-01-10T10:00:00Z'),
    cancelAtPeriodEnd: false,
    amountCents: 4900,
    billingInterval: 'month',
    stripeCustomerId: 'cus_propio',
    ...over,
  },
});
const client = (clientProducts: unknown[], stripeCustomerId: string | null = 'cus_propio') =>
  state.client.mockResolvedValue({ id: 'c1', tenantId: 't1', stripeCustomerId, tenant: { stripeCustomerId: 'cus_compartido' }, clientProducts });

beforeEach(() => {
  state.client.mockReset();
  state.portal.mockReset().mockResolvedValue({ url: 'https://billing.stripe.com/x' });
});

describe('getBillingForClient', () => {
  it('la próxima factura es la de la fecha más cercana, no la suma de todas', async () => {
    client([sub('anual', { currentPeriodEnd: new Date('2027-09-01T00:00:00Z'), amountCents: 99000 }), sub('mensual')]);
    const res = await getBillingForClient('c1');
    expect(res?.upcomingInvoice).toMatchObject({ amountDueCents: 4900, dueAt: '2027-01-10T10:00:00.000Z' });
  });

  it('suma las que cobran el mismo día y salta las que ya están de baja', async () => {
    client([
      sub('a'),
      sub('b', { currentPeriodEnd: new Date('2027-01-10T18:00:00Z') }),
      sub('c', { currentPeriodEnd: new Date('2027-01-02T00:00:00Z'), cancelAtPeriodEnd: true }),
    ]);
    expect((await getBillingForClient('c1'))?.upcomingInvoice?.amountDueCents).toBe(9800);
  });

  it('abre el portal de pago solo con el cliente de Stripe del negocio', async () => {
    client([sub('a')]);
    expect((await getBillingForClient('c1'))?.customer.portalUrl).toBe('https://billing.stripe.com/x');
    expect(state.portal).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_propio' }));
  });

  it('con el cliente compartido no lo abre jamás: enseñaría lo de los demás', async () => {
    client([sub('a', { stripeCustomerId: 'cus_compartido' })], 'cus_compartido');
    const res = await getBillingForClient('c1');
    expect(state.portal).not.toHaveBeenCalled();
    expect(res?.customer.portalUrl).toBeNull();
    expect(res?.subscriptions[0].managedInPortal).toBe(false);
  });
});

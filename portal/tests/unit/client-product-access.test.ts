// =============================================================================
// WP-16 — unit tests for src/lib/client-product-access.ts.
// =============================================================================

import { describe, it, expect, vi } from 'vitest';
import { isProductContracted, canAccessWebProduct, resolveInstanceForOperator } from '@/lib/client-product-access';

function makePrisma(clientProduct: { findFirst?: unknown; findMany?: unknown }) {
  return {
    clientProduct: {
      findFirst: vi.fn().mockResolvedValue(clientProduct.findFirst ?? null),
      findMany: vi.fn().mockResolvedValue(clientProduct.findMany ?? []),
    },
  } as never;
}

describe('isProductContracted', () => {
  it('returns true when an active ClientProduct row exists', async () => {
    const prisma = makePrisma({ findFirst: { id: 'cp1' } });
    await expect(isProductContracted(prisma, 'c1', 'chatbot')).resolves.toBe(true);
  });

  it('returns false when no active ClientProduct row exists', async () => {
    const prisma = makePrisma({ findFirst: null });
    await expect(isProductContracted(prisma, 'c1', 'web')).resolves.toBe(false);
  });

  it('scopes the query by clientId, status=active, and product.code', async () => {
    const prisma = makePrisma({ findFirst: null });
    await isProductContracted(prisma, 'c1', 'web');
    expect(prisma.clientProduct.findFirst).toHaveBeenCalledWith({
      where: { clientId: 'c1', status: 'active', product: { code: 'web' } },
      select: { id: true },
    });
  });
});

describe('canAccessWebProduct', () => {
  it('returns true when the web ClientProduct is quote_pending', async () => {
    const prisma = makePrisma({ findFirst: { id: 'cp1' } });
    await expect(canAccessWebProduct(prisma, 'c1')).resolves.toBe(true);
  });

  it('returns false when there is no web ClientProduct row at all', async () => {
    const prisma = makePrisma({ findFirst: null });
    await expect(canAccessWebProduct(prisma, 'c1')).resolves.toBe(false);
  });

  it('scopes the query by clientId, status in [quote_pending, active, paused], and product.code=web', async () => {
    const prisma = makePrisma({ findFirst: null });
    await canAccessWebProduct(prisma, 'c1');
    expect(prisma.clientProduct.findFirst).toHaveBeenCalledWith({
      where: { clientId: 'c1', status: { in: ['quote_pending', 'active', 'paused'] }, product: { code: 'web' } },
      select: { id: true },
    });
  });
});

// 03/12/2026 — tras un cambio de escalón quedan la cancelada y la nueva. La
// revisión del operador respondía 409 'chatbot_not_specified' a un cliente con
// un solo chatbot funcionando.
describe('resolveInstanceForOperator', () => {
  const row = (id: string, status: string, tier = 'pro') => ({ id, status, product: { tier } });
  const proCancelled = row('cp_pro', 'cancelled', 'pro');
  const premiumActive = row('cp_premium', 'active', 'premium');

  it('sin opción, una cancelada y una viva siguen siendo ambiguas (comportamiento de siempre)', async () => {
    const prisma = makePrisma({ findMany: [proCancelled, premiumActive] });
    await expect(resolveInstanceForOperator(prisma, 'c1', 'chatbot', null)).resolves.toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('con preferSoleLive, una cancelada y una viva resuelven a la viva', async () => {
    const prisma = makePrisma({ findMany: [proCancelled, premiumActive] });
    await expect(resolveInstanceForOperator(prisma, 'c1', 'chatbot', null, { preferSoleLive: true }))
      .resolves.toEqual({ ok: true, clientProductId: 'cp_premium', tier: 'premium' });
  });

  it('una pendiente de pago tampoco cuenta como viva', async () => {
    const prisma = makePrisma({ findMany: [proCancelled, row('cp_pend', 'pending_payment'), row('cp_paused', 'paused')] });
    await expect(resolveInstanceForOperator(prisma, 'c1', 'chatbot', null, { preferSoleLive: true }))
      .resolves.toMatchObject({ ok: true, clientProductId: 'cp_paused' });
  });

  it('dos vivas (dos negocios) siguen pidiendo elegir', async () => {
    const prisma = makePrisma({ findMany: [proCancelled, premiumActive, row('cp_2', 'active')] });
    await expect(resolveInstanceForOperator(prisma, 'c1', 'chatbot', null, { preferSoleLive: true }))
      .resolves.toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('todas canceladas siguen pidiendo elegir', async () => {
    const prisma = makePrisma({ findMany: [proCancelled, row('cp_old', 'cancelled')] });
    await expect(resolveInstanceForOperator(prisma, 'c1', 'chatbot', null, { preferSoleLive: true }))
      .resolves.toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('con id explícito se puede seguir revisando la cancelada', async () => {
    const prisma = makePrisma({ findMany: [proCancelled] });
    await expect(resolveInstanceForOperator(prisma, 'c1', 'chatbot', 'cp_pro', { preferSoleLive: true }))
      .resolves.toEqual({ ok: true, clientProductId: 'cp_pro', tier: 'pro' });
  });
});

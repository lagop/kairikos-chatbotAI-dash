// =============================================================================
// 03/12/2026 — POST /api/admin/portal/client-products/[id]/change-tier.
//
// La ruta es fina: autenticación de operador, validación, y delegar en
// changeChatbotTierForOperator (que tiene su propia suite,
// chatbot-config-carryover.test.ts). Aquí solo esas tres cosas, y que cada
// error del lib salga con un código HTTP que el panel pueda distinguir.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  changeChatbotTierForOperator: vi.fn(),
}));

vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...args: unknown[]) => mockState.authenticateAdminRequest(...args),
}));
// El segundo factor de estas rutas se prueba en admin-step-up-routes.test.ts.
vi.mock('@/lib/operator-totp-stepup', () => ({
  requireTotpStepUp: async () => ({ ok: true, operatorId: 'op_1', sessionId: 's_1' }),
}));
vi.mock('@/lib/chatbot-config-carryover', () => ({
  changeChatbotTierForOperator: (...args: unknown[]) => mockState.changeChatbotTierForOperator(...args),
}));
vi.mock('@/lib/prisma', () => ({ prisma: {}, isDatabaseConfigured: true }));

const CP_ID = '11111111-1111-1111-1111-111111111111';
const PRODUCT_ID = '22222222-2222-2222-2222-222222222222';

function call(id: string, body: unknown) {
  return import('@/app/api/admin/portal/client-products/[id]/change-tier/route').then(({ POST }) =>
    POST({ json: async () => body } as never, { params: Promise.resolve({ id }) }),
  );
}

beforeEach(() => {
  mockState.authenticateAdminRequest.mockReset().mockResolvedValue({ ok: true, operatorId: 'op_1' });
  mockState.changeChatbotTierForOperator.mockReset().mockResolvedValue({
    ok: true,
    clientProductId: 'cp_new',
    fromClientProductId: CP_ID,
    counts: {},
    oldSubscriptionStillBilling: false,
  });
});

describe('POST /api/admin/portal/client-products/[id]/change-tier', () => {
  it('sin sesión de operador: 401 y no toca nada', async () => {
    mockState.authenticateAdminRequest.mockResolvedValueOnce({ ok: false });
    const res = await call(CP_ID, { productId: PRODUCT_ID });
    expect(res.status).toBe(401);
    expect(mockState.changeChatbotTierForOperator).not.toHaveBeenCalled();
  });

  it('id o cuerpo inválidos: 400', async () => {
    expect((await call('no-uuid', { productId: PRODUCT_ID })).status).toBe(400);
    expect((await call(CP_ID, { productId: 'x' })).status).toBe(400);
    expect(mockState.changeChatbotTierForOperator).not.toHaveBeenCalled();
  });

  it('delega con el operador de la sesión y devuelve 201', async () => {
    const res = await call(CP_ID, { productId: PRODUCT_ID });
    expect(res.status).toBe(201);
    expect(mockState.changeChatbotTierForOperator).toHaveBeenCalledWith(
      expect.anything(),
      { clientProductId: CP_ID, productId: PRODUCT_ID },
      { operatorId: 'op_1' },
    );
    expect(await res.json()).toMatchObject({ clientProductId: 'cp_new' });
  });

  it.each([
    ['not_found', 404],
    ['unsupported_product', 400],
    ['not_changeable', 409],
    ['invalid_target', 400],
  ])('%s → %i', async (error, status) => {
    mockState.changeChatbotTierForOperator.mockResolvedValueOnce({ ok: false, error });
    const res = await call(CP_ID, { productId: PRODUCT_ID });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
  });
});

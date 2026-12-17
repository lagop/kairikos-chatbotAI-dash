// =============================================================================
// Unit tests for the non-TOTP WebQuote admin routes:
// POST   .../web-quotes            (create draft)
// PATCH  .../web-quotes/[id]        (edit draft/sent)
// POST   .../web-quotes/[id]/cancel
// POST   .../web-quotes/[id]/reset
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  findFirstClientProduct: vi.fn(),
  findUniqueWebQuote: vi.fn(),
  webQuoteCreate: vi.fn(),
  webQuoteUpdate: vi.fn(),
  webQuoteAuditCreate: vi.fn(),
}));

const mockTx = {
  webQuote: {
    create: (...args: unknown[]) => mockState.webQuoteCreate(...args),
    update: (...args: unknown[]) => mockState.webQuoteUpdate(...args),
  },
  webQuoteAudit: { create: (...args: unknown[]) => mockState.webQuoteAuditCreate(...args) },
};

vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...args: unknown[]) => mockState.authenticateAdminRequest(...args),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
    clientProduct: { findFirst: (...args: unknown[]) => mockState.findFirstClientProduct(...args) },
    webQuote: { findUnique: (...args: unknown[]) => mockState.findUniqueWebQuote(...args) },
  },
  isDatabaseConfigured: true,
}));

const AUTH_OK = { ok: true, sessionId: 's1', operatorId: 'op_1' };

function makeRequest(body: unknown) {
  return { json: async () => body } as unknown as NextRequest;
}

beforeEach(() => {
  mockState.authenticateAdminRequest.mockReset().mockResolvedValue(AUTH_OK);
  mockState.findFirstClientProduct.mockReset().mockResolvedValue({ id: 'cp_1', clientId: 'c1', tenantId: 't1', status: 'quote_pending' });
  mockState.findUniqueWebQuote.mockReset();
  mockState.webQuoteCreate.mockReset().mockResolvedValue({ id: 'wq_1', amountCents: 99900, currency: 'eur', description: 'x' });
  mockState.webQuoteUpdate.mockReset().mockResolvedValue({ id: 'wq_1' });
  mockState.webQuoteAuditCreate.mockReset().mockResolvedValue({});
});

describe('POST /api/admin/portal/web-quotes (create draft)', () => {
  async function callRoute(body: unknown) {
    const { POST } = await import('@/app/api/admin/portal/web-quotes/route');
    return POST(makeRequest(body));
  }

  it('401s without a real operator session', async () => {
    mockState.authenticateAdminRequest.mockResolvedValueOnce({ ok: false });
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, description: 'x' });
    expect(res.status).toBe(401);
  });

  it('404s when the client has no web ClientProduct yet', async () => {
    mockState.findFirstClientProduct.mockResolvedValueOnce(null);
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, description: 'x' });
    expect(res.status).toBe(404);
  });

  it('409s not_quote_pending when the ClientProduct is not in the quote flow', async () => {
    mockState.findFirstClientProduct.mockResolvedValueOnce({ id: 'cp_1', tenantId: 't1', status: 'active' });
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, description: 'x' });
    expect(res.status).toBe(409);
    expect((await res.clone().json()).error).toBe('not_quote_pending');
  });

  it('201s and creates the draft on the happy path', async () => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, description: 'Sitio web' });
    expect(res.status).toBe(201);
    expect(mockState.webQuoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amountCents: 99900, depositCents: null, description: 'Sitio web', createdByOperatorId: 'op_1' }),
      }),
    );
  });

  // 17/12/2026 — pagos por transferencia: el reparto va en % (installmentPercents).
  it('sin reparto, nace con 50/25/25 y sin adelanto en euros', async () => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 285000, description: 'Sitio web' });
    expect(res.status).toBe(201);
    expect(mockState.webQuoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ installmentPercents: [50, 25, 25], depositCents: null }) }),
    );
  });

  it('guarda el reparto que se le pasa (50/50, pago único)', async () => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, installmentPercents: [50, 50], description: 'Sitio web' });
    expect(res.status).toBe(201);
    expect(mockState.webQuoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ installmentPercents: [50, 50] }) }),
    );

    mockState.webQuoteCreate.mockClear();
    const single = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, installmentPercents: [100], description: 'Sitio web' });
    expect(single.status).toBe(201);
    expect(mockState.webQuoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ installmentPercents: [100] }) }),
    );
  });

  it.each([
    ['que no suman 100', [50, 25, 20]],
    ['con un 0', [100, 0]],
    ['de más de 4 pagos', [20, 20, 20, 20, 20]],
    ['con decimales', [50.5, 49.5]],
  ])('400 con porcentajes %s', async (_label, installmentPercents) => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, installmentPercents, description: 'Sitio web' });
    expect(res.status).toBe(400);
    expect(mockState.webQuoteCreate).not.toHaveBeenCalled();
  });

  it('400 invalid_installments si algún pago quedaría en 0 € (1 céntimo en tres pagos)', async () => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 1, description: 'Sitio web' });
    expect(res.status).toBe(400);
    expect((await res.clone().json()).error).toBe('invalid_installments');
    expect(mockState.webQuoteCreate).not.toHaveBeenCalled();
  });

  it('ignora un depositCents antiguo en el cuerpo: los presupuestos nuevos no tienen adelanto en euros', async () => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, depositCents: 30000, description: 'Sitio web' });
    expect(res.status).toBe(201);
    expect(mockState.webQuoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ depositCents: null, installmentPercents: [50, 25, 25] }) }),
    );
  });

  it("escribe el operador de la sesión en createdByOperatorId y en la auditoría", async () => {
    const res = await callRoute({ clientProductId: '11111111-1111-1111-1111-111111111111', amountCents: 99900, description: 'Sitio web' });
    expect(res.status).toBe(201);
    expect(mockState.webQuoteCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ createdByOperatorId: 'op_1' }) }),
    );
    expect(mockState.webQuoteAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ actorOperatorId: 'op_1' }) }),
    );
  });
});

describe('PATCH /api/admin/portal/web-quotes/[id] (edit)', () => {
  async function callRoute(body: unknown) {
    const { PATCH } = await import('@/app/api/admin/portal/web-quotes/[id]/route');
    return PATCH(makeRequest(body), { params: { id: 'wq_1' } });
  }

  it('404s when the quote does not exist', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce(null);
    const res = await callRoute({ amountCents: 100 });
    expect(res.status).toBe(404);
  });

  it('409s quote_locked when the quote is already accepted', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'accepted', amountCents: 99900, description: 'x' });
    const res = await callRoute({ amountCents: 100 });
    expect(res.status).toBe(409);
  });

  it('200s and updates the amount on a draft quote', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft', amountCents: 99900, depositCents: null, description: 'x' });
    const res = await callRoute({ amountCents: 120000 });
    expect(res.status).toBe(200);
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ amountCents: 120000 }) }),
    );
  });

  it('400 invalid_installments con un reparto que no suma 100', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft', amountCents: 99900, depositCents: null, installmentPercents: [50, 25, 25], description: 'x' });
    const res = await callRoute({ installmentPercents: [60, 25, 25] });
    expect(res.status).toBe(400);
    expect((await res.clone().json()).error).toBe('invalid_installments');
    expect(mockState.webQuoteUpdate).not.toHaveBeenCalled();
  });

  it('200 y guarda el reparto nuevo; un adelanto antiguo en euros se borra', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft', amountCents: 99900, depositCents: 30000, installmentPercents: [], description: 'x' });
    const res = await callRoute({ installmentPercents: [50, 50] });
    expect(res.status).toBe(200);
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ installmentPercents: [50, 50], depositCents: null }) }),
    );
  });

  it('revalida el reparto guardado al cambiar solo el importe (2 céntimos en 50/25/25 → 400)', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft', amountCents: 99900, depositCents: null, installmentPercents: [50, 25, 25], description: 'x' });
    const res = await callRoute({ amountCents: 2 });
    expect(res.status).toBe(400);
    expect((await res.clone().json()).error).toBe('invalid_installments');
    expect(mockState.webQuoteUpdate).not.toHaveBeenCalled();
  });

  it('sin reparto en el cuerpo, no toca ni los porcentajes ni el adelanto guardados', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft', amountCents: 99900, depositCents: null, installmentPercents: [50, 25, 25], description: 'x' });
    const res = await callRoute({ description: 'nuevo' });
    expect(res.status).toBe(200);
    const data = mockState.webQuoteUpdate.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('installmentPercents');
    expect(data).not.toHaveProperty('depositCents');
  });

  it("escribe el operador de la sesión en WebQuoteAudit.actorOperatorId", async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft', amountCents: 99900, depositCents: null, description: 'x' });
    const res = await callRoute({ amountCents: 120000 });
    expect(res.status).toBe(200);
    expect(mockState.webQuoteAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ actorOperatorId: 'op_1' }) }),
    );
  });
});

describe('POST /api/admin/portal/web-quotes/[id]/cancel', () => {
  async function callRoute() {
    const { POST } = await import('@/app/api/admin/portal/web-quotes/[id]/cancel/route');
    return POST({} as NextRequest, { params: { id: 'wq_1' } });
  }

  it('409s cannot_cancel when the quote is already invoiced', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'invoiced' });
    const res = await callRoute();
    expect(res.status).toBe(409);
    expect((await res.clone().json()).error).toBe('cannot_cancel');
  });

  it('200s and cancels a draft quote', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft' });
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'cancelled' }) }),
    );
  });

  it("escribe el operador de la sesión en WebQuoteAudit.actorOperatorId", async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft' });
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(mockState.webQuoteAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ actorOperatorId: 'op_1' }) }),
    );
  });
});

describe('POST /api/admin/portal/web-quotes/[id]/reset', () => {
  async function callRoute() {
    const { POST } = await import('@/app/api/admin/portal/web-quotes/[id]/reset/route');
    return POST({} as NextRequest, { params: { id: 'wq_1' } });
  }

  it('409s not_cancelled when the quote is not currently cancelled', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'draft' });
    const res = await callRoute();
    expect(res.status).toBe(409);
  });

  it('200s and resets a cancelled quote back to draft', async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'cancelled' });
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(mockState.webQuoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'draft', installmentsPaid: 0 }) }),
    );
  });

  it("escribe el operador de la sesión en WebQuoteAudit.actorOperatorId", async () => {
    mockState.findUniqueWebQuote.mockResolvedValueOnce({ id: 'wq_1', status: 'cancelled' });
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(mockState.webQuoteAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ actorOperatorId: 'op_1' }) }),
    );
  });
});

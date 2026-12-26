// =============================================================================
// 17/12/2026 — POST /api/admin/portal/settings/web: el tope de webs por
// autoservicio y, desde hoy, la cuenta de la transferencia (titular + IBAN).
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  findUniqueOperator: vi.fn(),
  upsertSettings: vi.fn(),
  findUniqueSettings: vi.fn(),
  requireTotpStepUp: vi.fn(),
}));

vi.mock("@/lib/operator-totp-stepup", () => ({
  requireTotpStepUp: (...args: unknown[]) => mockState.requireTotpStepUp(...args),
}));

vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...args: unknown[]) => mockState.authenticateAdminRequest(...args),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    operator: { findUnique: (...args: unknown[]) => mockState.findUniqueOperator(...args) },
    webSalesSettings: {
      upsert: (...args: unknown[]) => mockState.upsertSettings(...args),
      findUnique: (...args: unknown[]) => mockState.findUniqueSettings(...args),
    },
  },
  isDatabaseConfigured: true,
}));

function makeRequest(body: unknown) {
  return { json: async () => body } as unknown as NextRequest;
}

async function callPost(body: unknown) {
  const { POST } = await import('@/app/api/admin/portal/settings/web/route');
  return POST(makeRequest(body));
}

beforeEach(() => {
  mockState.authenticateAdminRequest.mockReset().mockResolvedValue({ ok: true, operatorId: 'op_1', sessionId: 's1' });
  mockState.findUniqueOperator.mockReset().mockResolvedValue({ email: 'op@example.com' });
  mockState.upsertSettings.mockReset().mockResolvedValue({});
  mockState.findUniqueSettings.mockReset().mockResolvedValue(null);
  mockState.requireTotpStepUp.mockReset().mockResolvedValue({ ok: true, operatorId: "op_1" });
});

describe('POST /api/admin/portal/settings/web — cuenta de la transferencia', () => {
  it('401 sin sesión de operador', async () => {
    mockState.authenticateAdminRequest.mockResolvedValueOnce({ ok: false });
    const res = await callPost({ transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051332' });
    expect(res.status).toBe(401);
    expect(mockState.upsertSettings).not.toHaveBeenCalled();
  });

  it('403 sin el código TOTP: cambiar la cuenta no se guarda', async () => {
    mockState.requireTotpStepUp.mockResolvedValueOnce({ ok: false, status: 403, error: 'totp_step_up_required' });
    const res = await callPost({ transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051332' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'totp_step_up_required' });
    expect(mockState.upsertSettings).not.toHaveBeenCalled();
  });

  it('guarda titular e IBAN normalizado, con quién lo cambió', async () => {
    const res = await callPost({ transferHolder: 'Kairikos Ejemplo', transferIban: 'es91 2100 0418 4502 0005 1332' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051332' });
    expect(mockState.upsertSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051332', updatedBy: 'op@example.com' },
      }),
    );
  });

  it('400 invalid_iban con un IBAN que no cuadra (módulo 97)', async () => {
    const res = await callPost({ transferHolder: 'Kairikos Ejemplo', transferIban: 'ES9121000418450200051333' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_iban');
    expect(mockState.upsertSettings).not.toHaveBeenCalled();
  });

  it('400 si llega el titular sin el IBAN (la cuenta va siempre entera)', async () => {
    const res = await callPost({ transferHolder: 'Kairikos Ejemplo' });
    expect(res.status).toBe(400);
    expect(mockState.upsertSettings).not.toHaveBeenCalled();
  });

  it('el tope se sigue guardando solo, sin tocar la cuenta', async () => {
    const res = await callPost({ selfServeMonthlyCap: 6 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, selfServeMonthlyCap: 6 });
    // El tope es un ajuste de capacidad: no pide el código TOTP.
    expect(mockState.requireTotpStepUp).not.toHaveBeenCalled();
    expect(mockState.upsertSettings).toHaveBeenCalledTimes(1);
    expect(mockState.upsertSettings.mock.calls[0][0].update).toEqual({ selfServeMonthlyCap: 6, updatedBy: 'op@example.com' });
  });

  it('400 con el cuerpo vacío', async () => {
    const res = await callPost({});
    expect(res.status).toBe(400);
  });
});

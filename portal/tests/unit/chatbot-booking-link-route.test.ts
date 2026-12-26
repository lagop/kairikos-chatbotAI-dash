// =============================================================================
// Citas, fase 0 (04/12/2026) — GET/PUT /api/portal/chatbot/booking-link.
//
// La ruta es fina: autenticación, permiso de la tarifa, validación y delegar.
// Lo que se prueba es que cada una de esas puertas está donde debe.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveClientFromSession: vi.fn(),
  isProductContracted: vi.fn(),
  resolveContractedInstance: vi.fn(),
  getBookingLinkSettings: vi.fn(),
  saveBookingLink: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/session', () => ({ getSession: (...a: unknown[]) => mockState.getSession(...a) }));
vi.mock('@/lib/portal-session', () => ({
  resolveClientFromSession: (...a: unknown[]) => mockState.resolveClientFromSession(...a),
}));
vi.mock('@/lib/client-product-access', () => ({
  isProductContracted: (...a: unknown[]) => mockState.isProductContracted(...a),
  resolveContractedInstance: (...a: unknown[]) => mockState.resolveContractedInstance(...a),
}));
vi.mock('@/lib/prisma', () => ({ isDatabaseConfigured: true, prisma: {} }));
vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => mockState.logError(...a) }));
// La validación es la real: es parte de lo que la ruta promete.
vi.mock('@/lib/chatbot-booking-link', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-booking-link')>()),
  getBookingLinkSettings: (...a: unknown[]) => mockState.getBookingLinkSettings(...a),
  saveBookingLink: (...a: unknown[]) => mockState.saveBookingLink(...a),
}));

import { GET, PUT } from '@/app/api/portal/chatbot/booking-link/route';

function req(body?: unknown, clientProductId?: string): NextRequest {
  const params = new URLSearchParams(clientProductId ? { clientProductId } : {});
  return { json: async () => body, nextUrl: { searchParams: params } } as unknown as NextRequest;
}

beforeEach(() => {
  mockState.getSession.mockReset().mockResolvedValue({ hasClientAccess: true });
  mockState.resolveClientFromSession.mockReset().mockResolvedValue({ clientId: 'c1', source: 'database' });
  mockState.isProductContracted.mockReset().mockResolvedValue(true);
  mockState.resolveContractedInstance.mockReset().mockResolvedValue({ clientProductId: 'cp1', clientId: 'c1' });
  mockState.getBookingLinkSettings.mockReset().mockResolvedValue({ allowed: true, url: null });
  mockState.saveBookingLink.mockReset().mockResolvedValue({ changed: true });
  mockState.logError.mockReset();
});

describe('GET', () => {
  it('devuelve el permiso y el enlace de ESE chatbot', async () => {
    mockState.getBookingLinkSettings.mockResolvedValue({ allowed: true, url: 'https://cal.com/clinica' });
    const res = await GET(req(undefined, 'cp1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ allowed: true, url: 'https://cal.com/clinica' });
    expect(mockState.resolveContractedInstance).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ clientId: 'c1', productCode: 'chatbot', clientProductId: 'cp1' }),
    );
  });

  it('sin sesión de cliente, 403', async () => {
    mockState.getSession.mockResolvedValue({ hasClientAccess: false });
    expect((await GET(req())).status).toBe(403);
  });
});

describe('PUT', () => {
  it('guarda el enlace normalizado, con el cliente como autor', async () => {
    const res = await PUT(req({ url: ' calendly.com/clinica ' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, url: 'https://calendly.com/clinica' });
    expect(mockState.saveBookingLink).toHaveBeenCalledWith(expect.anything(), {
      clientId: 'c1',
      clientProductId: 'cp1',
      url: 'https://calendly.com/clinica',
      actorId: 'client:c1',
    });
  });

  it('rechaza javascript: con un mensaje para el cliente, sin guardar', async () => {
    const res = await PUT(req({ url: 'javascript:alert(1)' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'not_https', message: expect.stringContaining('https://') });
    expect(mockState.saveBookingLink).not.toHaveBeenCalled();
  });

  it('si la tarifa no lo incluye, 403 not_in_plan', async () => {
    mockState.getBookingLinkSettings.mockResolvedValue({ allowed: false, url: null });
    const res = await PUT(req({ url: 'https://cal.com/clinica' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'not_in_plan' });
    expect(mockState.saveBookingLink).not.toHaveBeenCalled();
  });

  it('quitar el enlace se deja siempre, aunque la tarifa ya no lo incluya', async () => {
    mockState.getBookingLinkSettings.mockResolvedValue({ allowed: false, url: 'https://cal.com/clinica' });
    const res = await PUT(req({ url: null }));
    expect(res.status).toBe(200);
    expect(mockState.saveBookingLink).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ url: null }));
  });

  it('cuerpo mal formado, 400', async () => {
    expect((await PUT(req({ url: 42 }))).status).toBe(400);
  });

  it('con dos chatbots y sin decir cuál, 403 (no se adivina)', async () => {
    mockState.resolveContractedInstance.mockResolvedValue(null);
    expect((await PUT(req({ url: 'https://cal.com/clinica' }))).status).toBe(403);
  });
});

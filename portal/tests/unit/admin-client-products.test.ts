import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

vi.mock('server-only', () => ({}));

import { groupActiveProducts, loadActiveProductsByClient } from '@/lib/admin-client-products';

const row = (clientId: string, code: string, tier: string, name = code) => ({ clientId, product: { code, tier, name } });
const fakePrisma = (findMany: unknown) => ({ clientProduct: { findMany } }) as unknown as PrismaClient;

describe('groupActiveProducts', () => {
  it('separa por cliente y pone el escalón con el nombre que ve una persona', () => {
    const map = groupActiveProducts([row('a', 'chatbot', 'pro'), row('b', 'chatbot', 'starter')]);
    expect(map.get('a')?.map((p) => p.label)).toEqual(['Chatbot IA (Pro)']);
    expect(map.get('b')?.map((p) => p.label)).toEqual(['Chatbot IA (Web)']);
  });

  it('junta las contrataciones repetidas del mismo producto y escalón', () => {
    const list = groupActiveProducts([row('a', 'web', 'pro'), row('a', 'web', 'pro'), row('a', 'web', 'basic')]).get('a');
    expect(list?.map((p) => p.count)).toEqual([2, 1]);
  });

  it('usa el nombre del producto cuando no está en el catálogo, sin paréntesis si es estándar', () => {
    const map = groupActiveProducts([row('a', 'web_care', 'standard', 'Cuidado de la web')]);
    expect(map.get('a')?.[0].label).toBe('Cuidado de la web');
  });
});

describe('loadActiveProductsByClient', () => {
  it('pide solo lo activo de los clientes listados', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await loadActiveProductsByClient(fakePrisma(findMany), ['a']);
    expect(findMany.mock.calls[0][0].where).toEqual({ clientId: { in: ['a'] }, status: 'active' });
  });

  it('devuelve null, no un mapa vacío, si la consulta falla', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await loadActiveProductsByClient(fakePrisma(vi.fn().mockRejectedValue(new Error('x'))), ['a'])).toBeNull();
    spy.mockRestore();
  });
});

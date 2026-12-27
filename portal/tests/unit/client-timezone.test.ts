import { describe, it, expect, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import { resolveClientTimezone, timezoneFromPlace } from '@/lib/client-timezone';
import { ensureRecallSubscription } from '@/lib/recall-onboarding';
import { ensureConversationDigestSchedule } from '@/lib/product-onboarding';

const CANARY = 'Atlantic/Canary';
const MADRID = 'Europe/Madrid';

describe('timezoneFromPlace', () => {
  it.each([
    [{ address: 'C/ Triana 1, 35002' }, CANARY],
    [{ address: 'Av. Anaga 3', city: '38001 Santa Cruz' }, CANARY],
    [{ address: 'Gran Vía 1, 28013 Madrid', phone: '928123456' }, MADRID],
    [{ city: 'Las Palmas de Gran Canaria' }, CANARY],
    [{ city: 'Santa Cruz de Tenerife' }, CANARY],
    [{ city: 'La Palma del Condado' }, null],
    [{ city: 'Telde', phone: '+34 928 12 34 56' }, CANARY],
    [{ phone: '0034 822 123 456' }, CANARY],
    [{ phone: '600 123 456' }, null],
    [{ phone: '912 345 678' }, null],
    [{}, null],
  ])('%o → %s', (place, expected) => {
    expect(timezoneFromPlace(place)).toBe(expected);
  });
});

function db(steps: unknown[], websites: unknown[] = []) {
  const create = vi.fn(async (a: { data: object }) => ({ id: 'row', ...a.data }));
  const none = { findUnique: async () => null, create };
  const prisma = {
    chatbotConfigStep: { findMany: async () => steps },
    clientWebsite: { findMany: async () => websites },
    recallSubscription: none,
    recallSubscriptionAudit: { create: async () => ({}) },
    conversationDigestSchedule: none,
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prisma),
  } as unknown as PrismaClient;
  return { prisma, create };
}

describe('resolveClientTimezone', () => {
  const params = { clientId: 'c1', clientProductId: 'cp1' };

  it('manda lo que puso el cliente en su propio chatbot', async () => {
    const { prisma } = db(
      [
        { clientProductId: 'cp2', payload: { timezone: MADRID } },
        { clientProductId: 'cp1', payload: { timezone: CANARY } },
      ],
      [{ address: '28013 Madrid' }],
    );
    await expect(resolveClientTimezone(prisma, params)).resolves.toBe(CANARY);
  });

  it('una zona que no existe no vale; se mira la web', async () => {
    const { prisma } = db([{ clientProductId: 'cp1', payload: { timezone: 'Canarias' } }], [{ address: '35001' }]);
    await expect(resolveClientTimezone(prisma, params)).resolves.toBe(CANARY);
  });

  it('sin nada, o si la base falla, Madrid y sin lanzar', async () => {
    await expect(resolveClientTimezone(db([]).prisma, params)).resolves.toBe(MADRID);
    await expect(resolveClientTimezone({} as PrismaClient, params)).resolves.toBe(MADRID);
  });

  it('la línea de llamadas y los resúmenes nacen con ella', async () => {
    const { prisma, create } = db([], [{ address: '38001' }]);
    const row = { ...params, tenantId: null };
    await ensureRecallSubscription(prisma, row, { type: 'system', source: 'test' });
    await ensureConversationDigestSchedule(prisma, row);
    expect(create.mock.calls.map((c) => (c[0].data as { timezone: string }).timezone)).toEqual([CANARY, CANARY]);
  });
});

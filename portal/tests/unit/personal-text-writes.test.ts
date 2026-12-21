// =============================================================================
// Cifrar al escribir (PR 4, 21/12/2026): lo que se guarda va cifrado y lo que
// sale — correo, CRM — va en claro. El resto de escritores tiene su prueba
// junto a sus tests (conversación, resumen, citas, formulario, n8n).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

const m = vi.hoisted(() => ({
  logError: vi.fn(),
  sendNewLeadEmail: vi.fn(),
  deliverLeadToCrm: vi.fn(),
  safeFetch: vi.fn(),
}));

vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => m.logError(...a) }));
vi.mock('@/lib/leads-email', () => ({ sendNewLeadEmail: (...a: unknown[]) => m.sendNewLeadEmail(...a) }));
vi.mock('@/lib/lead-entitlement', () => ({ hasLeadsProduct: async () => true }));
vi.mock('@/lib/client-product-access', () => ({ isProductContracted: async () => true }));
vi.mock('@/lib/health-privacy', () => ({ omitPersonalDataInEmails: async () => false }));
vi.mock('@/lib/safe-fetch', () => ({
  safeFetch: (...a: unknown[]) => m.safeFetch(...a),
  BlockedUrlError: class extends Error {},
}));
vi.mock('@/lib/lead-webhook-crypto', () => ({
  decryptLeadWebhook: () => ({ url: 'https://crm.example/hook', secret: 's' }),
}));

import {
  assertCanSealPersonalText,
  isSealed,
  openJson,
  openText,
  personalTextWritesEnabled,
  sealJson,
  sealText,
} from '@/lib/personal-text-crypto';
import { keyVerdict } from '@/lib/personal-text-key-check';
import { ingestClassifiedLead } from '@/lib/leads';
import { deliverLeadToCrm } from '@/lib/lead-webhook';

const KEY = 'a1'.repeat(32);

beforeEach(() => {
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', KEY);
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', '');
  for (const fn of Object.values(m)) fn.mockReset();
  m.sendNewLeadEmail.mockResolvedValue({ ok: true });
  m.safeFetch.mockResolvedValue({ ok: true, status: 200, text: async () => '' });
});
afterEach(() => vi.unstubAllEnvs());

describe('el interruptor', () => {
  it('vacío o cualquier otro valor cifra; solo `off` guarda en claro', () => {
    for (const v of ['', 'on', 'true', 'cualquiera']) {
      vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', v);
      expect(personalTextWritesEnabled()).toBe(true);
      expect(isSealed(sealText('hola'))).toBe(true);
    }
    for (const v of ['off', ' OFF ']) {
      vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', v);
      expect(sealText('hola')).toBe('hola');
      expect(sealJson([{ a: 1 }])).toEqual([{ a: 1 }]);
    }
  });

  it('NULL sigue siendo NULL', () => {
    expect(sealText(null)).toBeNull();
  });

  it('una columna Json guarda una cadena cifrada que vuelve igual', () => {
    const turns = [{ role: 'user', content: 'hola', at: 'x' }];
    const stored = sealJson(turns);
    expect(typeof stored).toBe('string');
    expect(openJson(stored)).toEqual(turns);
  });
});

describe('sin clave no se guarda nada en claro', () => {
  it.each([['sin clave', ''], ['mal escrita', 'zz']])('%s: lanza y lo deja en el log', (_n, key) => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', key);
    expect(() => sealText('hola')).toThrow();
    expect(() => sealJson(['hola'])).toThrow();
    expect(() => assertCanSealPersonalText()).toThrow();
    expect(m.logError).toHaveBeenCalledWith('personal_text.seal_failed', expect.anything(), expect.anything());
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain('hola');
  });

  it('con el interruptor en off, sin clave, guarda en claro sin quejarse', () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'off');
    expect(sealText('hola')).toBe('hola');
    expect(() => assertCanSealPersonalText()).not.toThrow();
  });

  it('el despliegue falla si se cifra lo nuevo y falta la clave', () => {
    const missing = { status: 'missing', keyId: null, previous: { status: 'none', keyId: null } } as const;
    expect(keyVerdict(missing, {}, true)).toBe('broken');
    expect(keyVerdict(missing, {}, false)).toBe('not_configured');
  });
});

describe('solicitudes (Lead): se guardan cifradas, el correo y el CRM las llevan en claro', () => {
  const conversation = { id: 'conv_1', clientId: 'c1', tenantId: null };
  const input = {
    conversation,
    contactName: 'Ana',
    contactPhone: '600000000',
    contactEmail: null,
    summary: 'Quiere una limpieza',
    score: 80,
    scoreReason: 'Pide cita',
    channel: 'web',
    actorId: 'system:classifier',
  };
  let stored: Record<string, unknown>;
  const tx = {
    lead: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        stored = { id: 'lead_1', createdAt: new Date(), source: 'inbound', ...data };
        return stored;
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'lead_1', clientId: 'c1', ...data })),
    },
    leadAudit: { create: vi.fn() },
  };
  const delivery = vi.fn();
  const prisma = {
    lead: { findFirst: vi.fn() },
    $transaction: (fn: (t: unknown) => unknown) => fn(tx),
    chatbotClient: { findUnique: async () => ({ email: 'negocio@example.com', name: 'N', companyName: null }) },
    leadQualificationProfile: { findUnique: async () => null },
    leadWebhook: { findUnique: async () => ({ id: 'hook_1', enabled: true }), update: vi.fn() },
    channelWebhookDelivery: { create: delivery },
  } as unknown as PrismaClient;

  beforeEach(() => {
    prisma.lead.findFirst = vi.fn().mockResolvedValue(null) as never;
    delivery.mockReset();
    tx.lead.update.mockClear();
  });

  it('al crearla', async () => {
    await ingestClassifiedLead(prisma, input);
    expect(isSealed(stored.summary)).toBe(true);
    expect(isSealed(stored.scoreReason)).toBe(true);
    expect(openText(stored.summary as string)).toBe('Quiere una limpieza');
    expect(m.sendNewLeadEmail).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Quiere una limpieza', scoreReason: 'Pide cita' }),
    );
  });

  it('al refrescarla, lo nuevo se cifra y lo que no cambia queda como estaba', async () => {
    const old = sealText('Lo de antes');
    prisma.lead.findFirst = vi.fn().mockResolvedValue({ id: 'lead_1', summary: old, scoreReason: 'en claro de antes' }) as never;
    await ingestClassifiedLead(prisma, { ...input, scoreReason: null });
    const data = tx.lead.update.mock.calls[0][0].data;
    expect(openText(data.summary as string)).toBe('Quiere una limpieza');
    expect(data.scoreReason).toBe('en claro de antes');
  });

  it('el envío al CRM sale en claro y su copia se guarda cifrada', async () => {
    await deliverLeadToCrm(prisma, {
      id: 'lead_1', clientId: 'c1', createdAt: new Date(), contactName: 'Ana', contactPhone: null, contactEmail: null,
      source: 'inbound', channel: 'web', score: 80, scoreReason: 'Pide cita', summary: 'Quiere una limpieza',
    });
    const body = JSON.parse(m.safeFetch.mock.calls[0][1].body);
    expect(body.summary).toBe('Quiere una limpieza');
    const payload = delivery.mock.calls[0][0].data.payload;
    expect(isSealed(payload)).toBe(true);
    expect(openJson(payload)).toEqual(body);
  });
});

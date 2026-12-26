// =============================================================================
// «Necesito ayuda» (POST /api/portal/operator, JSON): desde la PR 6 del cifrado
// (22/12/2026) lo que escribe el cliente se guarda cifrado en SupportRequest,
// el correo al operador lo lleva en claro y OperatorNotification ya no guarda
// una segunda copia.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  supportCreate: vi.fn(),
  notifFindUnique: vi.fn(),
  notifUpsert: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: {
    chatbotClient: { findUnique: async () => ({ id: 'c1', name: 'Clínica', companyName: null, tenantId: null }) },
    supportRequest: { create: (...a: unknown[]) => m.supportCreate(...a) },
    operatorNotification: {
      findUnique: (...a: unknown[]) => m.notifFindUnique(...a),
      upsert: (...a: unknown[]) => m.notifUpsert(...a),
    },
  },
}));
vi.mock('@/lib/session', () => ({ getSession: async () => ({ hasClientAccess: true }) }));
vi.mock('@/lib/portal-session', () => ({ resolveClientFromSession: async () => ({ clientId: 'c1', source: 'session' }) }));
vi.mock('@/lib/operator-alert-settings', () => ({ getOperatorAlertRecipients: async () => ['operador@example.com'] }));
vi.mock('@/lib/operator-notify', () => ({
  sendOperatorNotification: (...a: unknown[]) => m.send(...a),
  utcDayKey: () => '2026-12-22',
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import { POST } from '@/app/api/portal/operator/route';
import { isSealed, openText } from '@/lib/personal-text-crypto';

const SUBJECT = 'Cambiar el horario';
const MESSAGE = 'Mi paciente Marta no puede venir los lunes por su tratamiento';
const req = () =>
  ({
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({ kind: 'help-request', subject: SUBJECT, message: MESSAGE }),
  }) as unknown as NextRequest;

beforeEach(() => {
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32));
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on');
  for (const fn of Object.values(m)) fn.mockReset();
  m.supportCreate.mockResolvedValue({ id: 'sr_1', createdAt: new Date() });
  m.notifFindUnique.mockResolvedValue(null);
  m.send.mockResolvedValue({ ok: true, messageId: 'msg_1' });
  m.notifUpsert.mockResolvedValue({ id: 'n1', sentAt: new Date(), resendMessageId: 'msg_1' });
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/portal/operator — Necesito ayuda', () => {
  it('guarda la petición cifrada y el correo la lleva en claro', async () => {
    expect((await POST(req())).status).toBe(200);
    const { data } = m.supportCreate.mock.calls[0][0];
    expect(isSealed(data.subject)).toBe(true);
    expect(isSealed(data.message)).toBe(true);
    expect(openText(data.message)).toBe(MESSAGE);
    const email = m.send.mock.calls[0][0];
    expect(email.subject).toContain(SUBJECT);
    expect(email.text).toContain(MESSAGE);
  });

  it('la fila de avisos ya no guarda una copia de lo que escribió', async () => {
    await POST(req());
    const stored = JSON.stringify(m.notifUpsert.mock.calls[0][0]);
    expect(stored).not.toContain(SUBJECT);
    expect(stored).not.toContain('Marta');
    expect(m.notifUpsert.mock.calls[0][0].create.context).toBe(JSON.stringify({ supportRequestId: 'sr_1' }));
  });
});

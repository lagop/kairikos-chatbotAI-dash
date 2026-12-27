// 26/12/2026 — tocar el acceso de un cliente deja rastro, y sin secretos.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { join } from 'node:path';

const s = vi.hoisted(() => ({ passwordHash: 'argon2' as string | null, audit: vi.fn(), send: vi.fn(), userUpdate: vi.fn(), tokenCreate: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: {
    chatbotClientUser: { findFirst: async () => ({ id: 'cu1', userId: 'u1' }) },
    user: { findUnique: async () => ({ id: 'u1', passwordHash: s.passwordHash }), update: s.userUpdate },
    passwordResetToken: { updateMany: async () => ({ count: 0 }), create: s.tokenCreate },
    operatorAction: { create: s.audit },
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
  },
}));
vi.mock('@/lib/operator-session', () => ({ authenticateAdminRequest: async () => ({ ok: true, sessionId: 's', operatorId: 'op_1' }) }));
vi.mock('@/lib/operator-totp-stepup', () => ({ requireTotpStepUp: async () => ({ ok: true, operatorId: 'op_1' }) }));
vi.mock('@/lib/auth-email', () => ({
  sendEmail: s.send,
  sendSetupPassword: s.send,
  buildResetAdminEmailHtml: () => '',
  SETUP_EMAIL_LINK_EXPIRY_DAYS: 7,
}));

const call = async (route: string, body: Record<string, unknown>) => {
  const mod = (await import(/* @vite-ignore */ join(process.cwd(), `src/app/api/admin/portal/clients/[id]/${route}/route.ts`))) as { POST: (r: NextRequest, p: unknown) => Promise<Response> };
  return mod.POST({ json: async () => body, headers: new Headers() } as unknown as NextRequest, { params: Promise.resolve({ id: 'c1' }) });
};

beforeEach(() => {
  s.passwordHash = 'argon2';
  for (const f of [s.audit, s.send, s.userUpdate, s.tokenCreate]) f.mockReset().mockResolvedValue({});
});

describe('auditoría del acceso de un cliente', () => {
  it.each([
    ['password', { email: 'A@b.es', password: 'contraseña-secreta' }, 'password_set', 'argon2'],
    ['trigger-password-reset', { email: 'A@b.es' }, 'password_reset_email', 'argon2'],
    ['send-setup-email', { email: 'A@b.es' }, 'setup_email', null],
  ])('%s deja su fila, sin contraseña ni token', async (route, body, field, hash) => {
    s.passwordHash = hash;
    expect((await call(route, body)).status).toBe(200);
    expect(s.audit).toHaveBeenCalledTimes(1);
    expect(s.audit).toHaveBeenCalledWith({
      data: { clientId: 'c1', actorType: 'operator', actorId: 'op_1', field, beforeValue: null, afterValue: 'a@b.es' },
    });
  });

  it('si no se puede apuntar, no se manda el correo', async () => {
    s.audit.mockRejectedValue(new Error('db'));
    await expect(call('trigger-password-reset', { email: 'a@b.es' })).rejects.toThrow();
    expect(s.send).not.toHaveBeenCalled();
  });
});

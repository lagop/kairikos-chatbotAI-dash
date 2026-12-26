import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const mock = vi.hoisted(() => ({ auth: vi.fn(), failure: vi.fn(), queryRaw: vi.fn() }));
vi.mock('@/lib/internal-auth', () => ({
  authenticateInternalRequest: (...a: unknown[]) => mock.auth(...a),
  internalAuthFailureResponse: (...a: unknown[]) => mock.failure(...a),
}));
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: (...a: unknown[]) => mock.queryRaw(...a) } }));

import { GET } from '@/app/api/internal/personal-text-key/route';
import { keyVerdict } from '@/lib/personal-text-key-check';
import { personalTextKeyStatus } from '@/lib/personal-text-crypto';

const KEY = 'a1'.repeat(32);
const req = {} as unknown as NextRequest;

beforeEach(() => {
  vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', KEY);
  mock.auth.mockReset().mockReturnValue({ ok: true });
  mock.failure.mockReset().mockReturnValue(null);
  mock.queryRaw.mockReset().mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('keyVerdict', () => {
  const none = { status: 'none', keyId: null } as const;
  const ok = { status: 'ok', keyId: 'aaaaaaaaaaaa', previous: none } as const;
  const missing = { status: 'missing', keyId: null, previous: none } as const;
  const invalid = { status: 'invalid', keyId: null, previous: none } as const;

  it('desplegar sin el secreto y sin nada cifrado no es un fallo', () => {
    expect(keyVerdict(missing, {})).toBe('not_configured');
  });
  it('sin clave y con filas cifradas, sí', () => {
    expect(keyVerdict(missing, { aaaaaaaaaaaa: 1 })).toBe('broken');
  });
  it('una clave mal escrita falla aunque no haya nada cifrado', () => {
    expect(keyVerdict(invalid, {})).toBe('broken');
  });
  it('con la clave buena, bien; con una sola fila de otra, mal', () => {
    expect(keyVerdict(ok, {})).toBe('ok');
    expect(keyVerdict(ok, { aaaaaaaaaaaa: 9 })).toBe('ok');
    expect(keyVerdict(ok, { aaaaaaaaaaaa: 9, bbbbbbbbbbbb: 1 })).toBe('broken');
  });
  it('durante un cambio de clave valen la actual y la anterior, y nada más', () => {
    const rotating = { ...ok, previous: { status: 'ok', keyId: 'bbbbbbbbbbbb' } } as const;
    expect(keyVerdict(rotating, { aaaaaaaaaaaa: 9, bbbbbbbbbbbb: 1 })).toBe('ok');
    expect(keyVerdict(rotating, { cccccccccccc: 1 })).toBe('broken');
  });
  it('una clave anterior mal escrita hace fallar el despliegue', () => {
    expect(keyVerdict({ ...ok, previous: { status: 'invalid', keyId: null } }, {})).toBe('broken');
  });
});

describe('GET /api/internal/personal-text-key', () => {
  it('suma las filas de las cinco columnas Json y no devuelve la clave', async () => {
    const { keyId } = personalTextKeyStatus();
    mock.queryRaw.mockResolvedValue([{ key_id: keyId, n: 2 }]);
    const res = await GET(req);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({
      verdict: 'ok', status: 'ok', keyId, previousKeyStatus: 'none', previousKeyId: null, writes: 'plain',
      sealedRows: { [keyId as string]: 10 },
    });
    expect(Object.keys(body.sealedRowsByField)).toHaveLength(19);
    expect(body.sealedRowsByField['SupportRequest.message']).toEqual({ [keyId as string]: 2 });
    expect(body.sealedRowsByField['Lead.summary']).toEqual({ [keyId as string]: 2 });
    expect(text).not.toContain(KEY);
  });

  it('dice qué clave anterior hay cargada, por su huella', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY_PREVIOUS', 'b2'.repeat(32));
    const body = await (await GET(req)).json();
    expect(body).toMatchObject({ previousKeyStatus: 'ok', previousKeyId: expect.stringMatching(/^[0-9a-f]{12}$/) });
    expect(JSON.stringify(body)).not.toContain('b2b2');
  });

  it('sin la clave interna no contesta ni mira la base', async () => {
    mock.failure.mockReturnValue(new Response(null, { status: 401 }));
    expect((await GET(req)).status).toBe(401);
    expect(mock.queryRaw).not.toHaveBeenCalled();
  });

  it('si la consulta falla responde 500: el despliegue no lo da por bueno', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mock.queryRaw.mockRejectedValue(new Error('db down'));
    const res = await GET(req);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'check_failed' });
  });
});

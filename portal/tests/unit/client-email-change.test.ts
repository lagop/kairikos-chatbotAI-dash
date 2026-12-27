// 26/12/2026 — confirmar el cambio de email de contacto (lib/client-email-change.ts).

import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { confirmClientEmailChange, requestClientEmailChange } from '@/lib/client-email-change';

const NOW = new Date('2026-12-26T10:00:00Z');

interface Row {
  id: string;
  clientId: string;
  previousEmail: string;
  newEmail: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

/** Un Postgres de juguete con lo justo: las filas de verdad cambian, así que
 *  «un solo uso» se comprueba usando el token dos veces. */
function fakeDb() {
  const changes: Row[] = [];
  const clients = [
    { id: 'c1', email: 'viejo@a.es' },
    { id: 'c2', email: 'cogido@b.es' },
  ];
  const logins = [{ nextAuthEmail: 'login-de-otro@b.es', clientId: 'c2' }];
  const audits: Record<string, unknown>[] = [];
  const db = {
    clientEmailChange: {
      updateMany: vi.fn(async ({ where, data }) => {
        const hit = changes.filter(
          (c) =>
            (where.id === undefined || c.id === where.id) &&
            (where.clientId === undefined || c.clientId === where.clientId) &&
            c.usedAt === null &&
            (!where.expiresAt || c.expiresAt > where.expiresAt.gt),
        );
        hit.forEach((c) => Object.assign(c, data));
        return { count: hit.length };
      }),
      create: vi.fn(async ({ data }) => {
        changes.push({ id: `ch${changes.length}`, usedAt: null, ...data });
      }),
      findUnique: vi.fn(async ({ where }) => {
        const found = changes.find((c) => c.tokenHash === where.tokenHash);
        return found ? { ...found } : null;
      }),
    },
    chatbotClient: {
      findUnique: vi.fn(async ({ where }) => clients.find((c) => c.email === where.email) ?? null),
      updateMany: vi.fn(async ({ where, data }) => {
        const hit = clients.filter((c) => c.id === where.id && c.email === where.email);
        hit.forEach((c) => Object.assign(c, data));
        return { count: hit.length };
      }),
    },
    chatbotClientUser: {
      findUnique: vi.fn(async ({ where }) => logins.find((l) => l.nextAuthEmail === where.nextAuthEmail) ?? null),
    },
    operatorAction: { create: vi.fn(async ({ data }) => audits.push(data)) },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { db: db as unknown as PrismaClient, raw: db, changes, clients, audits };
}

let f: ReturnType<typeof fakeDb>;
beforeEach(() => {
  f = fakeDb();
});

async function ask(newEmail = 'nuevo@a.es') {
  const r = await requestClientEmailChange(f.db, { clientId: 'c1', currentEmail: 'viejo@a.es', newEmail, now: NOW });
  if (r.kind !== 'link') throw new Error('esperaba un enlace');
  return r.token;
}

describe('cambio de email con confirmación', () => {
  it('guarda solo el hash y no toca la ficha hasta confirmar', async () => {
    const token = await ask();
    expect(f.changes[0].tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(f.clients[0].email).toBe('viejo@a.es');

    const res = await confirmClientEmailChange(f.db, token, NOW);
    expect(res).toEqual({ ok: true, previousEmail: 'viejo@a.es', newEmail: 'nuevo@a.es' });
    expect(f.clients[0].email).toBe('nuevo@a.es');
    expect(f.audits).toEqual([
      expect.objectContaining({ clientId: 'c1', actorType: 'client', field: 'email', beforeValue: 'viejo@a.es', afterValue: 'nuevo@a.es' }),
    ]);
  });

  it('el enlace solo sirve una vez', async () => {
    const token = await ask();
    await confirmClientEmailChange(f.db, token, NOW);
    expect(await confirmClientEmailChange(f.db, token, NOW)).toEqual({ ok: false, error: 'invalid_or_expired_token' });
    expect(f.audits).toHaveLength(1);
  });

  it('caduca a las 24 horas', async () => {
    const token = await ask();
    const late = new Date(NOW.getTime() + 24 * 60 * 60 * 1000 + 1);
    expect((await confirmClientEmailChange(f.db, token, late)).ok).toBe(false);
    expect(f.clients[0].email).toBe('viejo@a.es');
  });

  it('pedir otro cambio anula el enlace anterior', async () => {
    const first = await ask('uno@a.es');
    await ask('dos@a.es');
    expect((await confirmClientEmailChange(f.db, first, NOW)).ok).toBe(false);
  });

  it.each(['cogido@b.es', 'login-de-otro@b.es'])('%s, de otra cuenta, no da enlace', async (email) => {
    const r = await requestClientEmailChange(f.db, { clientId: 'c1', currentEmail: 'viejo@a.es', newEmail: email, now: NOW });
    expect(r).toEqual({ kind: 'taken' });
    expect(f.changes).toHaveLength(0);
  });

  it('si otro cogió la dirección entretanto, el enlace falla como cualquier enlace malo', async () => {
    const token = await ask();
    f.clients[1].email = 'nuevo@a.es';
    expect(await confirmClientEmailChange(f.db, token, NOW)).toEqual({ ok: false, error: 'invalid_or_expired_token' });
  });

  it('si soporte cambió el correo después de pedirlo, la petición ya no vale', async () => {
    const token = await ask();
    f.clients[0].email = 'puesto-por-soporte@a.es';
    expect((await confirmClientEmailChange(f.db, token, NOW)).ok).toBe(false);
    expect(f.clients[0].email).toBe('puesto-por-soporte@a.es');
  });

  it('la carrera contra el índice único acaba en enlace no válido, no en un 500', async () => {
    const token = await ask();
    f.raw.chatbotClient.updateMany.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    expect((await confirmClientEmailChange(f.db, token, NOW)).ok).toBe(false);
  });

  it.each([undefined, null, 42, '', 'x'.repeat(64), 'a'.repeat(63)])('un token que no lo es (%s) ni consulta la base', async (bad) => {
    expect((await confirmClientEmailChange(f.db, bad, NOW)).ok).toBe(false);
    expect(f.raw.clientEmailChange.findUnique).not.toHaveBeenCalled();
  });
});

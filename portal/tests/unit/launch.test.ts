import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  recipients: vi.fn(),
}));
vi.mock('@/lib/operator-notify', () => ({ sendOperatorNotification: (...a: unknown[]) => mocks.send(...a) }));
vi.mock('@/lib/operator-alert-settings', () => ({ getOperatorAlertRecipients: () => mocks.recipients() }));

import { isProductLaunched, registerLaunchInterest, renderLaunchInterest, setLaunchPending } from '@/lib/launch';

const INPUT = { productId: 'p1', email: ' Ana@Ejemplo.ES ', name: 'Ana', businessName: null, ipHash: null };

beforeEach(() => {
  mocks.send.mockReset().mockResolvedValue({ ok: true, messageId: 'm1' });
  mocks.recipients.mockReset().mockResolvedValue([{ email: 'op@kairikos.test' }]);
});

describe('isProductLaunched', () => {
  const db = (rows: { launchPending: boolean }[]) =>
    ({ product: { findMany: vi.fn().mockResolvedValue(rows) } }) as unknown as PrismaClient;

  it('no está a la venta si algún escalón sigue en lanzamiento, ni si no existe', async () => {
    expect(await isProductLaunched(db([{ launchPending: false }, { launchPending: true }]), 'chatbot')).toBe(false);
    expect(await isProductLaunched(db([]), 'recall')).toBe(false);
    expect(await isProductLaunched(db([{ launchPending: false }]), 'seo')).toBe(true);
  });
});

describe('setLaunchPending', () => {
  function db(rows: { id: string }[]) {
    const tx = {
      product: { findMany: vi.fn().mockResolvedValue(rows), updateMany: vi.fn() },
      stripeCatalogAudit: { createMany: vi.fn() },
    };
    return { tx, prisma: { $transaction: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as PrismaClient };
  }
  const actor = { operatorId: 'o1', operatorEmail: 'op@kairikos.test' };

  it('cambia y audita solo lo que cambia de verdad', async () => {
    const { tx, prisma } = db([{ id: 'p1' }]);
    expect(await setLaunchPending(prisma, ['p1', 'p2'], false, actor)).toBe(1);
    expect(tx.product.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['p1'] } }, data: { launchPending: false } });
    expect(tx.stripeCatalogAudit.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ productId: 'p1', after: { launchPending: false }, actorOperatorId: 'o1' }),
    ]);
  });

  it('repetir el clic no escribe nada', async () => {
    const { tx, prisma } = db([]);
    expect(await setLaunchPending(prisma, ['p1'], false, actor)).toBe(0);
    expect(tx.product.updateMany).not.toHaveBeenCalled();
    expect(tx.stripeCatalogAudit.createMany).not.toHaveBeenCalled();
  });
});

describe('registerLaunchInterest', () => {
  function db(product: unknown, create = vi.fn().mockResolvedValue({})) {
    return {
      create,
      prisma: { product: { findFirst: vi.fn().mockResolvedValue(product) }, launchInterest: { create } } as unknown as PrismaClient,
    };
  }

  it('guarda el correo normalizado y avisa', async () => {
    const { create, prisma } = db({ id: 'p1', name: 'Reseñas' });
    expect(await registerLaunchInterest(prisma, INPUT)).toBe('saved');
    expect(create.mock.calls[0][0].data.email).toBe('ana@ejemplo.es');
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('no guarda nada si el producto ya se puede contratar', async () => {
    const { create, prisma } = db(null);
    expect(await registerLaunchInterest(prisma, INPUT)).toBe('not_launching');
    expect(create).not.toHaveBeenCalled();
  });

  it('quien ya estaba no genera otro correo', async () => {
    const dup = new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
    const { prisma } = db({ id: 'p1', name: 'Reseñas' }, vi.fn().mockRejectedValue(dup));
    expect(await registerLaunchInterest(prisma, INPUT)).toBe('already_saved');
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('un correo que no sale no pierde el contacto', async () => {
    mocks.send.mockRejectedValue(new Error('resend caído'));
    const { prisma } = db({ id: 'p1', name: 'Reseñas' });
    expect(await registerLaunchInterest(prisma, INPUT)).toBe('saved');
  });
});

describe('renderLaunchInterest', () => {
  it('escapa lo que escribe el visitante', () => {
    const mail = renderLaunchInterest('Reseñas', { name: '<img src=x>', email: 'a@b.es', businessName: 'Bar "Paco"' });
    expect(mail.html).not.toContain('<img');
    expect(mail.html).toContain('&lt;img src=x&gt; (Bar &quot;Paco&quot;)');
  });
});

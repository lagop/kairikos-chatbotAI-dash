// 31/12/2026 — la caducidad de las reseñas que Google ya no renueva. Prisma va
// simulado: aquí se fija a quién se avisa y qué pasa si el correo no sale. Qué
// filas se borran de verdad lo comprueba tests/real/google-review-retention.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';

const isProductContracted = vi.hoisted(() => vi.fn());
vi.mock('@/lib/client-product-access', () => ({ isProductContracted }));

import { purgeExpiredGoogleReviews, renderReviewExpiryEmail, sendReviewExpiryNotices } from '@/lib/google-review-retention';

const NOW = new Date('2027-02-10T12:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

const findMany = vi.fn();
const updateMany = vi.fn();
const deleteMany = vi.fn();
const send = vi.fn();
const db = {
  googleBusinessConnection: { findMany, updateMany },
  googleReview: { deleteMany },
} as unknown as PrismaClient;

const connection = (id: string, clientId: string, staleDays: number) => ({
  id,
  clientId,
  locationName: `Local ${id}`,
  client: { email: `${clientId}@example.test`, name: clientId, companyName: null },
  reviews: [{ syncedAt: ago(staleDays) }],
});

beforeEach(() => {
  isProductContracted.mockReset().mockResolvedValue(true);
  findMany.mockReset().mockResolvedValue([]);
  updateMany.mockReset().mockResolvedValue({ count: 1 });
  deleteMany.mockReset().mockResolvedValue({ count: 4 });
  send.mockReset().mockResolvedValue({ ok: true, messageId: 'm1' });
});

describe('purgeExpiredGoogleReviews', () => {
  it('con más de 30 días sin renovar: las de fichas sin acceso y las retiradas de Google', async () => {
    expect(await purgeExpiredGoogleReviews(db, NOW)).toEqual({ reviewsDeleted: 4 });
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        syncedAt: { lt: new Date('2027-01-11T12:00:00.000Z') },
        OR: [{ connection: { status: { in: ['revoked', 'needs_reconnect'] } } }, { removedAt: { not: null } }],
      },
    });
  });

  it('un fallo de la base se propaga: la ruta tiene que responder 500', async () => {
    deleteMany.mockRejectedValue(new Error('db caída'));
    await expect(purgeExpiredGoogleReviews(db, NOW)).rejects.toThrow('db caída');
  });
});

describe('sendReviewExpiryNotices', () => {
  it('un correo por cliente con todas sus fichas, y la fecha de la primera que vence', async () => {
    findMany.mockResolvedValue([connection('1', 'a', 23), connection('2', 'a', 25), connection('3', 'b', 23)]);
    expect(await sendReviewExpiryNotices(db, NOW, { send })).toEqual({ noticesSent: 2 });
    expect(send).toHaveBeenCalledTimes(2);
    const [to, email] = send.mock.calls[0]!;
    expect(to).toBe('a@example.test');
    expect(email.text).toContain('Local 1, Local 2');
    expect(email.subject).toContain('15 de febrero');
  });

  it('si ya venció, dice hoy y no una fecha pasada', async () => {
    findMany.mockResolvedValue([connection('1', 'a', 45)]);
    await sendReviewExpiryNotices(db, NOW, { send });
    expect(send.mock.calls[0]![1].subject).toContain('10 de febrero');
  });

  it('marca antes de enviar, y si otra pasada ya lo reclamó no envía', async () => {
    findMany.mockResolvedValue([connection('1', 'a', 23)]);
    updateMany.mockResolvedValue({ count: 0 });
    expect(await sendReviewExpiryNotices(db, NOW, { send })).toEqual({ noticesSent: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('sin Reseñas contratado no se avisa ni se marca', async () => {
    isProductContracted.mockResolvedValue(false);
    findMany.mockResolvedValue([connection('1', 'a', 23)]);
    await sendReviewExpiryNotices(db, NOW, { send });
    expect(isProductContracted).toHaveBeenCalledWith(db, 'a', 'reviews');
    expect(updateMany).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('si un correo falla, quita su marca, avisa a los demás y lanza al final', async () => {
    findMany.mockResolvedValue([connection('1', 'a', 23), connection('2', 'b', 23)]);
    send.mockResolvedValueOnce({ ok: false, error: 'resend caído' });
    await expect(sendReviewExpiryNotices(db, NOW, { send })).rejects.toThrow('a: resend caído');
    expect(send).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['1'] }, status: 'needs_reconnect' },
      data: { reviewsExpiryNoticeAt: null },
    });
    expect(updateMany).toHaveBeenCalledTimes(3);
  });
});

describe('renderReviewExpiryEmail', () => {
  it('escapa lo que viene de fuera y enlaza al portal', () => {
    const email = renderReviewExpiryEmail({ businessName: 'Bar <b>', locationNames: ['Local & Co'], expiresAt: NOW });
    expect(email.html).toContain('Bar &lt;b&gt;');
    expect(email.html).toContain('Local &amp; Co');
    expect(email.html).toMatch(/<a href="https?:\/\/[^"]+\/portal\/resenas">/);
  });
});

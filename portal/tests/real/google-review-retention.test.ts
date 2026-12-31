// =============================================================================
// La caducidad de las reseñas (lib/google-review-retention.ts) contra un Postgres
// DE VERDAD: que el filtro por el estado de la conexión, la retirada y la fecha
// borre justo lo que debe, y que el aviso previo salga una sola vez.
//
// Se salta solo sin GOOGLE_REVIEW_RETENTION_TEST_DATABASE_URL, y se niega a
// correr contra algo que no sea localhost. Usa una base VACÍA de usar y tirar:
// borra lo vencido de todos los clientes. Cómo montarla: la cabecera de
// tests/real/chat-retention.test.ts, con esta variable en vez de la suya.
// =============================================================================

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { purgeExpiredGoogleReviews, sendReviewExpiryNotices } from '@/lib/google-review-retention';

const URL = process.env.GOOGLE_REVIEW_RETENTION_TEST_DATABASE_URL;
const isLocal = !!URL && /@(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL);

const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
const RUN = `rev${Date.now().toString(36)}`;
const TENANT = randomUUID();
const conn = { active: randomUUID(), needs_reconnect: randomUUID(), revoked: randomUUID() };

describe.skipIf(!isLocal)('caducidad de las reseñas contra Postgres', () => {
  const prisma = new PrismaClient({ datasourceUrl: URL });

  beforeAll(async () => {
    await prisma.tenant.create({ data: { id: TENANT, slug: RUN, name: RUN } });
    await prisma.chatbotClient.create({ data: { id: RUN, email: `${RUN}@example.test`, name: 'Cliente', tenantId: TENANT } });
    const product = await prisma.product.create({ data: { code: 'reviews', tier: RUN, name: 'Reseñas', priceCents: 0 } });
    await prisma.clientProduct.create({ data: { clientId: RUN, tenantId: TENANT, productId: product.id, status: 'active' } });
    for (const [status, id] of Object.entries(conn)) {
      await prisma.googleBusinessConnection.create({
        data: {
          id,
          clientId: RUN,
          tenantId: TENANT,
          googleAccountId: 'accounts/1',
          locationId: `locations/${status}`,
          locationName: status,
          refreshTokenCiphertext: Buffer.from('x'),
          refreshTokenIv: Buffer.from('x'),
          refreshTokenTag: Buffer.from('x'),
          status,
        },
      });
      // [días sin renovar, ¿retirada de Google?]
      for (const [days, removed] of [[29, false], [31, false], [29, true], [31, true]] as const) {
        await prisma.googleReview.create({
          data: {
            connectionId: id,
            clientId: RUN,
            tenantId: TENANT,
            googleReviewId: `${RUN}/${status}/${days}${removed ? 'r' : ''}`,
            starRating: 5,
            createTime: ago(400),
            updateTime: ago(400),
            syncedAt: ago(days),
            removedAt: removed ? ago(days) : null,
          },
        });
      }
    }
  });

  afterAll(async () => {
    await prisma.chatbotClient.deleteMany({ where: { id: RUN } });
    await prisma.product.deleteMany({ where: { tier: RUN } });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.$disconnect();
  });

  const remaining = async () =>
    (await prisma.googleReview.findMany({ where: { clientId: RUN }, select: { googleReviewId: true } }))
      .map((r) => r.googleReviewId.replace(`${RUN}/`, ''))
      .sort();

  it('avisa una vez de la ficha que pide reconectar, y otra si vuelve a caducar', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: 'm' });
    expect(await sendReviewExpiryNotices(prisma, NOW, { send })).toEqual({ noticesSent: 1 });
    expect(await sendReviewExpiryNotices(prisma, NOW, { send })).toEqual({ noticesSent: 0 });
    expect(send.mock.calls[0]![0]).toBe(`${RUN}@example.test`);
    expect(send.mock.calls[0]![1].text).toContain('needs_reconnect');

    // Lo que hace oauth/callback al reconectar.
    await prisma.googleBusinessConnection.update({ where: { id: conn.needs_reconnect }, data: { reviewsExpiryNoticeAt: null } });
    expect(await sendReviewExpiryNotices(prisma, NOW, { send })).toEqual({ noticesSent: 1 });
    // Con las reseñas recién renovadas, no.
    await prisma.googleBusinessConnection.update({ where: { id: conn.needs_reconnect }, data: { reviewsExpiryNoticeAt: null } });
    expect(await sendReviewExpiryNotices(prisma, ago(10), { send })).toEqual({ noticesSent: 0 });
  });

  it('borra las vencidas sin acceso o retiradas, y repetirlo no hace nada', async () => {
    expect(await purgeExpiredGoogleReviews(prisma, NOW)).toEqual({ reviewsDeleted: 5 });
    expect(await remaining()).toEqual([
      'active/29',
      'active/29r',
      'active/31',
      'needs_reconnect/29',
      'needs_reconnect/29r',
      'revoked/29',
      'revoked/29r',
    ]);
    expect(await purgeExpiredGoogleReviews(prisma, NOW)).toEqual({ reviewsDeleted: 0 });
  });

  it('si reconecta antes de que venza, solo caen las retiradas; la conexión nunca se borra', async () => {
    const later = new Date(NOW.getTime() + 10 * 24 * 60 * 60 * 1000);
    await prisma.googleBusinessConnection.updateMany({ where: { clientId: RUN }, data: { status: 'active' } });
    expect(await purgeExpiredGoogleReviews(prisma, later)).toEqual({ reviewsDeleted: 3 });
    expect(await remaining()).toEqual(['active/29', 'active/31', 'needs_reconnect/29', 'revoked/29']);
    expect(await prisma.googleBusinessConnection.count({ where: { clientId: RUN } })).toBe(3);
  });
});

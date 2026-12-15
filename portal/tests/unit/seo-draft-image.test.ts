// =============================================================================
// 15/12/2026 — src/lib/seo-draft-image.ts: buscar, elegir y quitar la foto
// destacada de un artículo del SEO. Pixabay y Prisma simulados.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';

const mockState = vi.hoisted(() => ({
  searchPixabayImages: vi.fn(),
  fetchPixabayImageById: vi.fn(),
  downloadPixabayImage: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/pixabay', () => ({
  searchPixabayImages: (...a: unknown[]) => mockState.searchPixabayImages(...a),
  fetchPixabayImageById: (...a: unknown[]) => mockState.fetchPixabayImageById(...a),
  downloadPixabayImage: (...a: unknown[]) => mockState.downloadPixabayImage(...a),
  RATE_LIMITED_DOWNLOAD_ERROR: 'download_failed:429',
}));
vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => mockState.logError(...a) }));

import {
  chooseDraftImage,
  isImageEditable,
  parseStoredCandidates,
  removeDraftImage,
  searchAndAttachDraftImage,
  summarizeDraftImage,
} from '@/lib/seo-draft-image';

function hit(id: number) {
  return {
    pixabayId: id,
    previewUrl: `https://cdn.pixabay.com/photo/${id}_150.jpg`,
    pageUrl: `https://pixabay.com/photos/${id}/`,
    largeImageUrl: `https://pixabay.com/get/${id}_1280.jpg`,
    author: `autor${id}`,
    tags: 'tag',
  };
}

const draftUpdate = vi.fn();
const draftFindUnique = vi.fn();
const imageUpsert = vi.fn();
const imageDeleteMany = vi.fn();
const prisma = {
  seoContentDraft: { update: draftUpdate, findUnique: draftFindUnique },
  seoContentDraftImage: { upsert: imageUpsert, deleteMany: imageDeleteMany },
} as unknown as PrismaClient;

beforeEach(() => {
  for (const m of Object.values(mockState)) m.mockReset();
  draftUpdate.mockReset().mockResolvedValue({});
  draftFindUnique.mockReset();
  imageUpsert.mockReset().mockResolvedValue({});
  imageDeleteMany.mockReset().mockResolvedValue({ count: 0 });
  mockState.downloadPixabayImage.mockResolvedValue({ ok: true, content: Buffer.from('img'), contentType: 'image/jpeg' });
});

describe('searchAndAttachDraftImage', () => {
  it('guarda las candidatas SIN la dirección que caduca y descarga la primera', async () => {
    mockState.searchPixabayImages.mockResolvedValue({ ok: true, hits: [hit(1), hit(2)] });
    const result = await searchAndAttachDraftImage(prisma, 'd1', 'electrician phone', 'en');

    expect(result).toEqual({ ok: true, pixabayId: 1, candidates: 2 });
    expect(mockState.searchPixabayImages).toHaveBeenCalledWith('electrician phone', 'en');
    const { data } = draftUpdate.mock.calls[0][0];
    expect(data.imageQuery).toBe('electrician phone');
    expect(data.imageCandidates).toHaveLength(2);
    expect(data.imageCandidates[0]).not.toHaveProperty('largeImageUrl');
    expect(mockState.downloadPixabayImage).toHaveBeenCalledWith('https://pixabay.com/get/1_1280.jpg');
    expect(imageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { draftId: 'd1' },
        create: expect.objectContaining({
          draftId: 'd1',
          source: 'pixabay',
          sourceId: '1',
          author: 'autor1',
          pageUrl: 'https://pixabay.com/photos/1/',
          contentType: 'image/jpeg',
          wordpressMediaId: null,
        }),
      }),
    );
  });

  it('si la primera no se deja descargar, prueba la siguiente', async () => {
    mockState.searchPixabayImages.mockResolvedValue({ ok: true, hits: [hit(1), hit(2)] });
    mockState.downloadPixabayImage
      .mockResolvedValueOnce({ ok: false, error: 'download_failed:404' })
      .mockResolvedValueOnce({ ok: true, content: Buffer.from('img'), contentType: 'image/jpeg' });

    expect(await searchAndAttachDraftImage(prisma, 'd1', 'x y', 'en')).toEqual({ ok: true, pixabayId: 2, candidates: 2 });
  });

  it('ante un 429 que sigue tras los reintentos NO prueba la siguiente: chocaría con el mismo límite', async () => {
    mockState.searchPixabayImages.mockResolvedValue({ ok: true, hits: [hit(1), hit(2), hit(3)] });
    mockState.downloadPixabayImage.mockResolvedValue({ ok: false, error: 'download_failed:429' });

    expect(await searchAndAttachDraftImage(prisma, 'd1', 'x y', 'en')).toEqual({ ok: true, pixabayId: null, candidates: 3 });
    expect(mockState.downloadPixabayImage).toHaveBeenCalledTimes(1);
    // Las candidatas quedan guardadas para elegir una más tarde.
    expect(draftUpdate.mock.calls[0][0].data.imageCandidates).toHaveLength(3);
  });

  it('sin resultados quita la foto que hubiera: no deja puesta la de una búsqueda anterior', async () => {
    mockState.searchPixabayImages.mockResolvedValue({ ok: true, hits: [] });
    expect(await searchAndAttachDraftImage(prisma, 'd1', 'nada', 'es')).toEqual({ ok: true, pixabayId: null, candidates: 0 });
    expect(imageDeleteMany).toHaveBeenCalledWith({ where: { draftId: 'd1' } });
    expect(imageUpsert).not.toHaveBeenCalled();
  });

  it('sin clave no toca el borrador', async () => {
    mockState.searchPixabayImages.mockResolvedValue({ ok: true, skipped: true, reason: 'no_api_key' });
    expect(await searchAndAttachDraftImage(prisma, 'd1', 'x y', 'en')).toEqual({ ok: true, skipped: true, reason: 'no_api_key' });
    expect(draftUpdate).not.toHaveBeenCalled();
  });

  it('un error de la base de datos se devuelve, no se lanza', async () => {
    mockState.searchPixabayImages.mockResolvedValue({ ok: true, hits: [hit(1)] });
    draftUpdate.mockRejectedValue(new Error('db down'));
    expect(await searchAndAttachDraftImage(prisma, 'd1', 'x y', 'en')).toEqual({ ok: false, error: 'db down' });
  });
});

describe('chooseDraftImage', () => {
  it('solo acepta una de las candidatas guardadas', async () => {
    draftFindUnique.mockResolvedValue({ imageCandidates: [hit(1)] });
    expect(await chooseDraftImage(prisma, 'd1', 999)).toEqual({ ok: false, error: 'not_a_candidate' });
    expect(mockState.fetchPixabayImageById).not.toHaveBeenCalled();
  });

  it('vuelve a pedir la foto por id (la dirección guardada caducó) y la descarga', async () => {
    draftFindUnique.mockResolvedValue({ imageCandidates: [hit(1), hit(2)] });
    mockState.fetchPixabayImageById.mockResolvedValue({ ok: true, hits: [{ ...hit(2), largeImageUrl: 'https://pixabay.com/get/fresh.jpg' }] });

    expect(await chooseDraftImage(prisma, 'd1', 2)).toEqual({ ok: true, pixabayId: 2, candidates: 2 });
    expect(mockState.fetchPixabayImageById).toHaveBeenCalledWith(2);
    expect(mockState.downloadPixabayImage).toHaveBeenCalledWith('https://pixabay.com/get/fresh.jpg');
    expect(imageUpsert.mock.calls[0][0].update.wordpressMediaId).toBeNull();
  });

  it('si Pixabay ya no la tiene, lo dice', async () => {
    draftFindUnique.mockResolvedValue({ imageCandidates: [hit(1)] });
    mockState.fetchPixabayImageById.mockResolvedValue({ ok: true, hits: [] });
    expect(await chooseDraftImage(prisma, 'd1', 1)).toEqual({ ok: false, error: 'image_no_longer_available' });
  });
});

describe('utilidades', () => {
  it('removeDraftImage borra solo la foto de ese borrador', async () => {
    await removeDraftImage(prisma, 'd1');
    expect(imageDeleteMany).toHaveBeenCalledWith({ where: { draftId: 'd1' } });
  });

  it('la foto solo se cambia antes de publicar', () => {
    expect(isImageEditable('drafted')).toBe(true);
    expect(isImageEditable('pending_client_review')).toBe(true);
    expect(isImageEditable('publish_failed')).toBe(true);
    expect(isImageEditable('publishing')).toBe(false);
    expect(isImageEditable('published')).toBe(false);
    expect(isImageEditable('rejected')).toBe(false);
  });

  it('parseStoredCandidates descarta lo que no tiene la forma esperada', () => {
    expect(parseStoredCandidates(null)).toEqual([]);
    expect(parseStoredCandidates([hit(1), { pixabayId: 'x' }, null])).toHaveLength(1);
  });

  it('summarizeDraftImage no expone bytes', () => {
    expect(summarizeDraftImage({ sourceId: '5', author: 'a', pageUrl: 'https://pixabay.com/p/' })).toEqual({
      pixabayId: 5,
      author: 'a',
      pageUrl: 'https://pixabay.com/p/',
    });
    expect(summarizeDraftImage(null)).toBeNull();
  });
});

// =============================================================================
// 15/12/2026 — las acciones image_* de
// PATCH /api/admin/portal/seo/[clientId]/content-drafts/[draftId] y la ruta
// que sirve la foto guardada. La lógica de la foto se prueba en
// seo-draft-image.test.ts; aquí, quién puede, cuándo y qué responde.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const mockState = vi.hoisted(() => ({
  authenticateAdminRequest: vi.fn(),
  draftFindFirst: vi.fn(),
  imageFindFirst: vi.fn(),
  searchAndAttachDraftImage: vi.fn(),
  chooseDraftImage: vi.fn(),
  removeDraftImage: vi.fn(),
}));

vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: (...a: unknown[]) => mockState.authenticateAdminRequest(...a),
}));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
vi.mock('@/lib/seo-content-review', () => ({ attemptPublishDraft: vi.fn(), approveDraft: vi.fn() }));
vi.mock('@/lib/seo-draft-image', async (importOriginal) => ({
  isImageEditable: (await importOriginal<typeof import('@/lib/seo-draft-image')>()).isImageEditable,
  searchAndAttachDraftImage: (...a: unknown[]) => mockState.searchAndAttachDraftImage(...a),
  chooseDraftImage: (...a: unknown[]) => mockState.chooseDraftImage(...a),
  removeDraftImage: (...a: unknown[]) => mockState.removeDraftImage(...a),
}));
vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: {
    operator: { findUnique: vi.fn() },
    seoContentDraft: { findFirst: (...a: unknown[]) => mockState.draftFindFirst(...a) },
    seoContentDraftImage: { findFirst: (...a: unknown[]) => mockState.imageFindFirst(...a) },
  },
}));

import { PATCH } from '@/app/api/admin/portal/seo/[clientId]/content-drafts/[draftId]/route';
import { GET } from '@/app/api/admin/portal/seo/[clientId]/content-drafts/[draftId]/image/route';

function patch(body: unknown) {
  return PATCH({ json: async () => body } as unknown as NextRequest, {
    params: Promise.resolve({ clientId: 'c1', draftId: 'd1' }),
  });
}

beforeEach(() => {
  for (const m of Object.values(mockState)) m.mockReset();
  mockState.authenticateAdminRequest.mockResolvedValue({ ok: true, operatorId: 'op1' });
  mockState.draftFindFirst.mockResolvedValue({ id: 'd1', status: 'pending_client_review' });
  mockState.searchAndAttachDraftImage.mockResolvedValue({ ok: true, pixabayId: 3, candidates: 6 });
  mockState.chooseDraftImage.mockResolvedValue({ ok: true, pixabayId: 4, candidates: 6 });
});

describe('PATCH image_*', () => {
  it('sin sesión de operador → 401 y no toca nada', async () => {
    mockState.authenticateAdminRequest.mockResolvedValue({ ok: false });
    expect((await patch({ action: 'image_remove' })).status).toBe(401);
    expect(mockState.removeDraftImage).not.toHaveBeenCalled();
  });

  it('busca con las palabras del operador, sobre el borrador de ESE cliente', async () => {
    const res = await patch({ action: 'image_search', query: '  fontanero cocina ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, draftId: 'd1', pixabayId: 3, candidates: 6 });
    expect(mockState.draftFindFirst.mock.calls[0][0].where).toEqual({ id: 'd1', clientId: 'c1' });
    expect(mockState.searchAndAttachDraftImage).toHaveBeenCalledWith(expect.anything(), 'd1', 'fontanero cocina', 'es');
  });

  it('elige otra candidata', async () => {
    await patch({ action: 'image_choose', pixabayId: 4 });
    expect(mockState.chooseDraftImage).toHaveBeenCalledWith(expect.anything(), 'd1', 4);
  });

  it('quita la foto', async () => {
    expect((await patch({ action: 'image_remove' })).status).toBe(200);
    expect(mockState.removeDraftImage).toHaveBeenCalledWith(expect.anything(), 'd1');
  });

  it('un artículo ya publicado no cambia de foto → 409', async () => {
    mockState.draftFindFirst.mockResolvedValue({ id: 'd1', status: 'published' });
    const res = await patch({ action: 'image_search', query: 'x y' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('image_not_editable');
    expect(mockState.searchAndAttachDraftImage).not.toHaveBeenCalled();
  });

  it('sin clave de Pixabay lo dice con su propio código', async () => {
    mockState.searchAndAttachDraftImage.mockResolvedValue({ ok: true, skipped: true, reason: 'no_api_key' });
    const res = await patch({ action: 'image_search', query: 'x y' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('no_pixabay_key');
  });

  it('un fallo de Pixabay → 502 con el detalle', async () => {
    mockState.chooseDraftImage.mockResolvedValue({ ok: false, error: 'not_a_candidate' });
    const res = await patch({ action: 'image_choose', pixabayId: 9 });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'image_failed', detail: 'not_a_candidate' });
  });

  it('valida la entrada', async () => {
    expect((await patch({ action: 'image_search', query: 'x' })).status).toBe(400);
    expect((await patch({ action: 'image_choose', pixabayId: -1 })).status).toBe(400);
  });
});

describe('GET …/image', () => {
  function get() {
    return GET({} as NextRequest, { params: Promise.resolve({ clientId: 'c1', draftId: 'd1' }) });
  }

  it('sirve los bytes guardados, del borrador de ESE cliente', async () => {
    mockState.imageFindFirst.mockResolvedValue({ content: Buffer.from('jpeg'), contentType: 'image/jpeg' });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('jpeg');
    expect(mockState.imageFindFirst.mock.calls[0][0].where).toEqual({ draftId: 'd1', draft: { clientId: 'c1' } });
  });

  it('sin foto → 404', async () => {
    mockState.imageFindFirst.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });

  it('sin sesión de operador → 401', async () => {
    mockState.authenticateAdminRequest.mockResolvedValue({ ok: false });
    expect((await get()).status).toBe(401);
    expect(mockState.imageFindFirst).not.toHaveBeenCalled();
  });
});

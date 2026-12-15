import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  downloadPixabayImage,
  fetchPixabayImageById,
  RATE_LIMITED_DOWNLOAD_ERROR,
  searchPixabayImages,
  type PixabayCandidate,
  type PixabayHit,
} from './pixabay';
import { logError } from './observability';

// =============================================================================
// 15/12/2026 — la imagen destacada de los artículos del SEO.
//
// Antes los artículos salían sin ninguna imagen: en el blog de kairikos.com
// la tarjeta del listado quedaba vacía y, al compartir el enlace, no había
// og:image propia. El tema ya pinta la imagen destacada en los tres sitios;
// solo faltaba mandarla.
//
// Cómo funciona:
//   1. Al generar el artículo (seo-content-generation.ts) se busca en
//      Pixabay con la `imageQuery` que propone la IA (en inglés, que es como
//      Pixabay etiqueta) o, sin ella, con la palabra clave en español. Se
//      guardan las candidatas en el borrador y se descarga la primera.
//   2. El operador la ve en su panel y puede elegir otra candidata, buscar
//      con otras palabras o quitarla (acciones image_* de la ruta del admin).
//   3. Al publicar en WordPress se sube a su biblioteca de medios y se pone
//      como destacada, con el crédito del autor al pie (wordpress-publish.ts).
//
// Best-effort de punta a punta: sin clave, sin resultados o con Pixabay
// caído, el artículo sigue exactamente igual que antes, sin imagen. Nada de
// esto puede impedir que se genere o se publique un artículo.
//
// LIMITACIÓN CONOCIDA: con una web hecha por Kairikos (cmsType 'kairikos',
// website-seo-publish.ts) la imagen no se usa todavía; esa entrada sale sin
// foto como hasta ahora. Hoy no hay ningún perfil SEO con ese destino.
// Tampoco hay respaldo con las fotos por oficio de trade-photos.ts: el
// perfil SEO no sabe a qué se dedica el negocio en esos términos.
// =============================================================================

/** Estados en los que la foto todavía se puede cambiar: después ya está publicada. */
export const IMAGE_EDITABLE_STATUSES = ['drafted', 'pending_client_review', 'publish_failed'] as const;

export function isImageEditable(status: string): boolean {
  return (IMAGE_EDITABLE_STATUSES as readonly string[]).includes(status);
}

export type DraftImageResult =
  | { ok: true; pixabayId: number | null; candidates: number }
  | { ok: true; skipped: true; reason: 'no_api_key' }
  | { ok: false; error: string };

function toCandidate(hit: PixabayHit): PixabayCandidate {
  return {
    pixabayId: hit.pixabayId,
    previewUrl: hit.previewUrl,
    pageUrl: hit.pageUrl,
    author: hit.author,
    tags: hit.tags,
  };
}

/** Lee lo guardado en imageCandidates sin fiarse de su forma. */
export function parseStoredCandidates(value: unknown): PixabayCandidate[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (c): c is PixabayCandidate =>
      !!c &&
      typeof c === 'object' &&
      typeof (c as PixabayCandidate).pixabayId === 'number' &&
      typeof (c as PixabayCandidate).previewUrl === 'string' &&
      typeof (c as PixabayCandidate).pageUrl === 'string' &&
      typeof (c as PixabayCandidate).author === 'string',
  );
}

async function storeImage(prisma: PrismaClient, draftId: string, hit: PixabayHit): Promise<{ ok: true } | { ok: false; error: string }> {
  const download = await downloadPixabayImage(hit.largeImageUrl);
  if (!download.ok) return download;
  const data = {
    source: 'pixabay',
    sourceId: String(hit.pixabayId),
    author: hit.author,
    pageUrl: hit.pageUrl,
    contentType: download.contentType,
    content: download.content,
    // Foto nueva: el adjunto que hubiera en WordPress era de la anterior.
    wordpressMediaId: null,
  };
  await prisma.seoContentDraftImage.upsert({
    where: { draftId },
    create: { draftId, ...data },
    update: { ...data, createdAt: new Date() },
  });
  return { ok: true };
}

/**
 * Busca, guarda las candidatas y se queda con la primera que se deje
 * descargar. Sin resultados, borra la foto que hubiera: una búsqueda nueva
 * del operador que no encuentra nada no debe dejar puesta la de antes.
 */
export async function searchAndAttachDraftImage(
  prisma: PrismaClient,
  draftId: string,
  query: string,
  lang: 'en' | 'es',
): Promise<DraftImageResult> {
  try {
    const search = await searchPixabayImages(query, lang);
    if (!search.ok) return search;
    if ('skipped' in search) return search;

    await prisma.seoContentDraft.update({
      where: { id: draftId },
      data: {
        imageQuery: query.trim().slice(0, 100),
        imageCandidates: search.hits.map(toCandidate) as unknown as Prisma.InputJsonValue,
      },
    });

    for (const hit of search.hits.slice(0, 3)) {
      const stored = await storeImage(prisma, draftId, hit);
      if (stored.ok) return { ok: true, pixabayId: hit.pixabayId, candidates: search.hits.length };
      logError('seo_draft_image.download_failed', new Error(stored.error), { draftId, pixabayId: hit.pixabayId }, 'warn');
      // Limitado tras los reintentos: la siguiente candidata chocaría con el
      // mismo límite y solo alargaría la espera (ver pixabay.ts). Las
      // candidatas quedan guardadas y el operador puede elegir una después.
      if (stored.error === RATE_LIMITED_DOWNLOAD_ERROR) break;
    }

    await prisma.seoContentDraftImage.deleteMany({ where: { draftId } });
    return { ok: true, pixabayId: null, candidates: search.hits.length };
  } catch (err) {
    logError('seo_draft_image.search_failed', err, { draftId }, 'warn');
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

/** Cambia a otra de las candidatas ya guardadas (nunca a una foto cualquiera). */
export async function chooseDraftImage(
  prisma: PrismaClient,
  draftId: string,
  pixabayId: number,
): Promise<DraftImageResult> {
  try {
    const draft = await prisma.seoContentDraft.findUnique({ where: { id: draftId }, select: { imageCandidates: true } });
    const candidates = parseStoredCandidates(draft?.imageCandidates);
    if (!candidates.some((c) => c.pixabayId === pixabayId)) return { ok: false, error: 'not_a_candidate' };

    // Las direcciones de la búsqueda original caducan a las 24 h: se pide
    // la foto otra vez por su id para tener una que funcione.
    const fresh = await fetchPixabayImageById(pixabayId);
    if (!fresh.ok) return fresh;
    if ('skipped' in fresh) return fresh;
    const hit = fresh.hits[0];
    if (!hit) return { ok: false, error: 'image_no_longer_available' };

    const stored = await storeImage(prisma, draftId, hit);
    if (!stored.ok) return stored;
    return { ok: true, pixabayId, candidates: candidates.length };
  } catch (err) {
    logError('seo_draft_image.choose_failed', err, { draftId, pixabayId }, 'warn');
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

export async function removeDraftImage(prisma: PrismaClient, draftId: string): Promise<void> {
  await prisma.seoContentDraftImage.deleteMany({ where: { draftId } });
}

/** Lo que el panel enseña de la foto elegida — sin los bytes. */
export interface DraftImageSummary {
  pixabayId: number | null;
  author: string;
  pageUrl: string;
}

export function summarizeDraftImage(
  image: { sourceId: string; author: string; pageUrl: string } | null | undefined,
): DraftImageSummary | null {
  if (!image) return null;
  const id = Number(image.sourceId);
  return { pixabayId: Number.isInteger(id) ? id : null, author: image.author, pageUrl: image.pageUrl };
}

import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { publishDraftToWordPress, hasWordPressCredentials } from './wordpress-publish';
import { publishSeoDraftToWebsite } from './website-seo-publish';
import { logError } from './observability';

// =============================================================================
// SEO con IA, Fase C/5/6 — la escritura compartida de las dos puertas de
// revisión de un borrador.
//
// Fase 6 añade una SEGUNDA puerta: aprobar ya no publica de inmediato.
// El operador aprueba (catches hallucinations/misalignment ANTES de que
// el cliente vea nada) y el borrador pasa a 'pending_client_review' —
// visible dentro del propio portal del cliente, no todavía en su
// WordPress real. Solo cuando el CLIENTE aprueba (o se queda callado
// pasada su propia ventana, ver seo-draft-auto-publish.ts) se llama de
// verdad a la API de WordPress. Dos aprobadores, dos ventanas de veto
// independientes — el operador ya no es quien decide que algo sale en
// vivo en el sitio del cliente, solo que no es basura.
//
// Extraído de la ruta del operador (content-drafts/[draftId]/route.ts)
// cuando apareció un SEGUNDO llamante que hace lo mismo: el barrido de
// aprobación automática (seo-draft-auto-approve.ts, Fase 5). Antes de
// esto vivía entero dentro del handler PATCH porque solo el operador lo
// llamaba.
//
// `reviewedBy`/`clientReviewedBy` son cadenas libres, no una FK — a
// diferencia del wizard de chatbot (ChatbotConfigStep.approvedByOperatorId,
// una FK real a Operator), aquí no hay ninguna columna que una
// aprobación automática tenga que dejar en NULL para no inventarse un
// operador. Un valor como 'system:auto_approve' es una fila
// perfectamente válida — mismo criterio para 'client:<clientId>'
// (convención ya establecida en el resto del repo) y
// 'system:auto_publish_client_timeout'.
// =============================================================================

/** Quien la ve en el panel del operador (SeoContentDraftsPanel) sabe que
 *  no la aprobó una persona. Exportado para que el barrido y sus tests
 *  compartan el mismo valor en vez de que cada uno lo escriba a mano. */
export const AUTO_APPROVE_REVIEWED_BY = 'system:auto_approve';

/** El equivalente para la segunda puerta: el cliente no reaccionó
 *  dentro de su propia ventana. Ver seo-draft-auto-publish.ts. */
export const AUTO_PUBLISH_REVIEWED_BY = 'system:auto_publish_client_timeout';

export type AttemptPublishResult =
  | { ok: true }
  | { ok: false; error: string }
  // Otra petición ya se llevó este borrador (o ya no está en un estado
  // publicable). No se tocó nada: ni WordPress ni la fila.
  | { ok: false; error: 'not_publishable'; notClaimed: true };

// Revisión de seguridad del 22/09/2026 — dos clics seguidos en "aprobar"
// (o el cliente aprobando justo cuando pasa el barrido de publicación
// automática) leían los dos 'pending_client_review' y los dos llamaban a
// WordPress: el artículo salía DOS veces en la web del cliente. Ahora la
// fila se reclama con un updateMany condicional antes de publicar, y solo
// una petición gana.
//
// Mientras dura la llamada a WordPress el borrador está en 'publishing' y
// `publishedAt` guarda cuándo EMPEZÓ el intento (al terminar bien se
// sobrescribe con la hora real; si falla, vuelve a NULL). Así un intento
// que murió a medias —un reinicio del contenedor en pleno deploy— no deja
// el borrador colgado para siempre: pasado este margen, retry_publish lo
// puede reclamar. Holgado a propósito: maxDuration de las rutas es 30 s.
const STALE_PUBLISHING_MS = 10 * 60 * 1000;

/**
 * Intenta publicar un borrador ya aprobado en WordPress. Nunca lanza:
 * cualquier fallo dvuelve `{ok:false}` y deja el borrador en
 * 'publish_failed' con el motivo, para que retry_publish pueda
 * reintentarlo sin tener que volver a aprobarlo.
 *
 * `fromStatus` es el estado desde el que el llamante tiene derecho a
 * publicar ('pending_client_review' al aprobar, 'publish_failed' al
 * reintentar); `claimData` se escribe en el mismo update que reclama la
 * fila (quién aprobó y cuándo), para que ese registro y el reclamo no
 * puedan separarse.
 */
export async function attemptPublishDraft(
  prisma: PrismaClient,
  draftId: string,
  clientId: string,
  options: { fromStatus: string; claimData?: Record<string, unknown> },
): Promise<AttemptPublishResult> {
  const now = new Date();
  const claimed = await prisma.seoContentDraft.updateMany({
    where: {
      id: draftId,
      OR: [
        { status: options.fromStatus },
        { status: 'publishing', publishedAt: { lt: new Date(now.getTime() - STALE_PUBLISHING_MS) } },
      ],
    },
    data: { ...options.claimData, status: 'publishing', publishedAt: now },
  });
  if (claimed.count === 0) {
    return { ok: false, error: 'not_publishable', notClaimed: true };
  }

  const draft = await prisma.seoContentDraft.findUnique({
    where: { id: draftId },
    select: { id: true, profileId: true, title: true, bodyHtml: true, metaDescription: true },
  });
  if (!draft || !draft.title || !draft.bodyHtml) {
    await markPublishFailed(prisma, draftId, 'draft_incomplete');
    return { ok: false, error: 'draft_incomplete' };
  }

  const profile = await prisma.seoProfile.findUnique({
    where: { id: draft.profileId },
    select: {
      wordpressUrl: true,
      wordpressUsername: true,
      wordpressAppPasswordCiphertext: true,
      wordpressAppPasswordIv: true,
      wordpressAppPasswordTag: true,
      cmsType: true,
      websiteId: true,
    },
  });

  // Entrega 6 de webs con IA: con una web de Kairikos el artículo se publica
  // como entrada de su blog (website-seo-publish.ts), no en WordPress. El
  // mismo reclamo de arriba evita las publicaciones dobles en los dos casos.
  if (profile?.cmsType === 'kairikos') {
    if (!profile.websiteId) {
      await markPublishFailed(prisma, draftId, 'missing_kairikos_website');
      return { ok: false, error: 'missing_kairikos_website' };
    }
    const site = await publishSeoDraftToWebsite(prisma, profile.websiteId, {
      id: draft.id,
      title: draft.title,
      bodyHtml: draft.bodyHtml,
      metaDescription: draft.metaDescription,
    });
    if (site.ok) {
      await prisma.seoContentDraft.update({
        where: { id: draftId },
        data: { status: 'published', publishedAt: new Date(), wordpressPostId: null, wordpressPostUrl: site.url, publishError: null },
      });
      return { ok: true };
    }
    logError('seo_content_review.website_publish_failed', new Error(site.error), { clientId, draftId }, 'warn');
    await markPublishFailed(prisma, draftId, site.error);
    return { ok: false, error: site.error };
  }

  if (!hasWordPressCredentials(profile)) {
    await markPublishFailed(prisma, draftId, 'missing_wordpress_credentials');
    return { ok: false, error: 'missing_wordpress_credentials' };
  }

  const image = await prisma.seoContentDraftImage.findUnique({
    where: { draftId },
    select: { content: true, contentType: true, author: true, pageUrl: true, wordpressMediaId: true },
  });

  const result = await publishDraftToWordPress(profile, {
    title: draft.title,
    bodyHtml: draft.bodyHtml,
    metaDescription: draft.metaDescription,
    featuredImage: image ? { ...image, content: Buffer.from(image.content) } : null,
  });

  // El adjunto subido se apunta aunque el post falle después: el reintento
  // lo reutiliza en vez de dejar otra copia en la biblioteca de medios. Si
  // lo que WordPress rechazó fue justo ese adjunto (lo borraron a mano), se
  // olvida, y el siguiente intento sube la foto de nuevo.
  if (image) {
    const staleMedia = !result.ok && /featured_media/i.test(result.error);
    const mediaId = staleMedia ? null : result.mediaId;
    if (mediaId !== image.wordpressMediaId) {
      await prisma.seoContentDraftImage.update({ where: { draftId }, data: { wordpressMediaId: mediaId } });
    }
  }
  if (result.ok && result.imageError) {
    logError('seo_content_review.published_without_image', new Error(result.imageError), { clientId, draftId }, 'warn');
  }

  if (result.ok) {
    await prisma.seoContentDraft.update({
      where: { id: draftId },
      data: {
        status: 'published',
        publishedAt: new Date(),
        wordpressPostId: result.postId,
        wordpressPostUrl: result.postUrl,
        publishError: null,
      },
    });
    return { ok: true };
  }

  logError('seo_content_review.publish_failed', new Error(result.error), { clientId, draftId }, 'warn');
  await markPublishFailed(prisma, draftId, result.error);
  return { ok: false, error: result.error };
}

async function markPublishFailed(prisma: PrismaClient, draftId: string, error: string): Promise<void> {
  await prisma.seoContentDraft.update({
    where: { id: draftId },
    data: { status: 'publish_failed', publishError: error.slice(0, 500), publishedAt: null },
  });
}

export interface ApproveDraftResult {
  status: 'pending_client_review';
}

/**
 * Marca un borrador 'pending_client_review' — el operador ya lo revisó,
 * pero YA NO publica en este paso (Fase 6): el segundo aprobador es el
 * cliente, no esta función. `reviewedBy` es quién decidió: el email de
 * un operador, o AUTO_APPROVE_REVIEWED_BY.
 *
 * No comprueba `status === 'drafted'` — eso es responsabilidad del
 * llamante (la ruta ya lo hacía antes de esta extracción; el barrido lo
 * hace en su propia query), porque el mensaje de error correcto en cada
 * caso es distinto (409 en la ruta, un simple "sáltate esta fila" en el
 * barrido).
 */
export async function approveDraft(
  prisma: PrismaClient,
  params: { draftId: string; clientId: string; reviewedBy: string },
): Promise<ApproveDraftResult> {
  await prisma.seoContentDraft.update({
    where: { id: params.draftId },
    data: {
      status: 'pending_client_review',
      reviewedBy: params.reviewedBy,
      reviewedAt: new Date(),
      rejectionReason: null,
      clientReviewRequestedAt: new Date(),
    },
  });
  return { status: 'pending_client_review' };
}

export interface PublishAfterClientReviewResult {
  // 'not_publishable': otra petición ya lo estaba publicando o ya no
  // esperaba la revisión del cliente. No se hizo nada.
  status: 'published' | 'publish_failed' | 'not_publishable';
  publishError?: string;
}

/**
 * El segundo "aprobar" — esta vez del cliente, o del barrido cuando el
 * cliente se queda callado pasada su ventana (AUTO_PUBLISH_REVIEWED_BY).
 * Deja constancia de quién decidió en el mismo update que reclama la
 * fila, antes de llamar a WordPress, para que quede registrado incluso si
 * la publicación falla.
 */
export async function publishAfterClientReview(
  prisma: PrismaClient,
  params: { draftId: string; clientId: string; clientReviewedBy: string },
): Promise<PublishAfterClientReviewResult> {
  const publishResult = await attemptPublishDraft(prisma, params.draftId, params.clientId, {
    fromStatus: 'pending_client_review',
    claimData: { clientReviewedBy: params.clientReviewedBy, clientReviewedAt: new Date() },
  });
  if (!publishResult.ok && 'notClaimed' in publishResult) {
    return { status: 'not_publishable' };
  }
  return {
    status: publishResult.ok ? 'published' : 'publish_failed',
    publishError: publishResult.ok ? undefined : publishResult.error,
  };
}

/**
 * El cliente pide cambios en vez de aprobar. A diferencia del rechazo
 * del operador (que sale de 'drafted'), este sale de
 * 'pending_client_review' — mismo status final ('rejected'), pero deja
 * su propio rastro en clientReviewedBy/clientReviewedAt en vez de
 * pisar reviewedBy/reviewedAt del operador, que sigue reflejando quién
 * lo aprobó a él en primer lugar.
 */
export async function rejectDraftByClient(
  prisma: PrismaClient,
  params: { draftId: string; clientId: string; rejectionReason: string },
): Promise<void> {
  await prisma.seoContentDraft.update({
    where: { id: params.draftId },
    data: {
      status: 'rejected',
      clientReviewedBy: `client:${params.clientId}`,
      clientReviewedAt: new Date(),
      rejectionReason: params.rejectionReason,
    },
  });
}

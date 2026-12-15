import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { attemptPublishDraft, approveDraft } from '@/lib/seo-content-review';
import { logError } from '@/lib/observability';
import { chooseDraftImage, isImageEditable, removeDraftImage, searchAndAttachDraftImage } from '@/lib/seo-draft-image';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

// =============================================================================
// SEO con IA, Fase C/6 — PATCH /api/admin/portal/seo/[clientId]/content-drafts/[draftId]
//
// The operator's approve/reject decision on an AI-drafted article.
// Fase 6: approving no longer publishes to WordPress in this request —
// it moves the draft to 'pending_client_review', where the CLIENT
// (POST /api/portal/seo/content-drafts/[draftId], a separate route)
// becomes the second and final gate before anything goes live. This
// route only ever produces 'pending_client_review' or 'rejected', never
// 'published'/'publish_failed' directly anymore — those only happen
// after the client's own approval or their silence past their own
// veto window (seo-draft-auto-publish.ts).
//
// `retry_publish` is the one action here that still touches WordPress
// directly: a publish that failed AFTER client approval (missing WP
// creds, the site unreachable, WordPress rejecting the request) is an
// operator-fixable problem (e.g. finish the Fase A technical setup),
// not something to bounce back to the client — same reasoning as
// before Fase 6, just reachable from a later point in the flow now.
//
// The approve write path is `approveDraft` (lib/seo-content-review.ts),
// not inline here — Fase 5's auto-approve sweep is a second caller of
// exactly the same step.
//
// The client never approves a draft THROUGH THIS route — same
// authenticateAdminRequest guard as every other operator route (audit
// route, technical-setup route). Two other
// reviewers exist, neither of them this route: the client themselves
// (the portal route above) and the system, past either party's veto
// window (seo-draft-auto-approve.ts, seo-draft-auto-publish.ts).
// =============================================================================

const BodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve') }),
  z.object({ action: z.literal('reject'), rejectionReason: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal('retry_publish') }),
  // 15/12/2026 — la foto destacada (lib/seo-draft-image.ts). Buscar con
  // otras palabras, elegir otra candidata o quitarla. Solo mientras el
  // artículo no se ha publicado: después la foto ya está en WordPress.
  z.object({ action: z.literal('image_search'), query: z.string().trim().min(2).max(100) }),
  z.object({ action: z.literal('image_choose'), pixabayId: z.number().int().positive() }),
  z.object({ action: z.literal('image_remove') }),
]);

export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ clientId: string; draftId: string }> }
) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'bad_request', details: body.error.flatten() }, { status: 400 });
  }

  const draft = await prisma.seoContentDraft.findFirst({
    where: { id: params.draftId, clientId: params.clientId },
    select: { id: true, status: true },
  });
  if (!draft) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  if (body.data.action === 'retry_publish') {
    // 'publishing' también pasa este filtro: un intento que murió a medias
    // se puede reintentar, y quien decide si de verdad está colgado (o sigue
    // en marcha) es el reclamo atómico de attemptPublishDraft.
    if (draft.status !== 'publish_failed' && draft.status !== 'publishing') {
      return NextResponse.json({ error: 'not_retryable', status: draft.status }, { status: 409 });
    }
    const publishResult = await attemptPublishDraft(prisma, draft.id, params.clientId, { fromStatus: 'publish_failed' });
    if (!publishResult.ok && 'notClaimed' in publishResult) {
      return NextResponse.json({ error: 'not_retryable', status: 'publishing' }, { status: 409 });
    }
    return NextResponse.json({ ok: publishResult.ok, draftId: draft.id, publishError: publishResult.ok ? undefined : publishResult.error });
  }

  if (body.data.action === 'image_search' || body.data.action === 'image_choose' || body.data.action === 'image_remove') {
    if (!isImageEditable(draft.status)) {
      return NextResponse.json({ error: 'image_not_editable', status: draft.status }, { status: 409 });
    }
    if (body.data.action === 'image_remove') {
      await removeDraftImage(prisma, draft.id);
      return NextResponse.json({ ok: true, draftId: draft.id });
    }
    // El operador escribe en español casi siempre; Pixabay entiende las dos.
    const result =
      body.data.action === 'image_search'
        ? await searchAndAttachDraftImage(prisma, draft.id, body.data.query, 'es')
        : await chooseDraftImage(prisma, draft.id, body.data.pixabayId);
    if (!result.ok) {
      return NextResponse.json({ error: 'image_failed', detail: result.error }, { status: 502 });
    }
    if ('skipped' in result) {
      return NextResponse.json({ error: 'no_pixabay_key' }, { status: 409 });
    }
    return NextResponse.json({ ok: true, draftId: draft.id, pixabayId: result.pixabayId, candidates: result.candidates });
  }

  if (draft.status !== 'drafted') {
    return NextResponse.json({ error: 'not_reviewable', status: draft.status }, { status: 409 });
  }

  const operator = await prisma.operator.findUnique({ where: { id: auth.operatorId }, select: { email: true } });
  const reviewedBy = operator?.email ?? auth.operatorId;

  try {
    if (body.data.action === 'reject') {
      const updated = await prisma.seoContentDraft.update({
        where: { id: draft.id },
        data: { status: 'rejected', reviewedBy, reviewedAt: new Date(), rejectionReason: body.data.rejectionReason },
      });
      return NextResponse.json({ ok: true, draftId: updated.id, status: updated.status });
    }

    // action === 'approve'
    const result = await approveDraft(prisma, { draftId: draft.id, clientId: params.clientId, reviewedBy });
    return NextResponse.json({ ok: true, draftId: draft.id, status: result.status });
  } catch (err) {
    logError('seo_content_review.update_failed', err, { clientId: params.clientId, draftId: params.draftId }, 'warn');
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}

export function GET() {
  return NextResponse.json({ error: 'method_not_allowed' }, { status: 405 });
}

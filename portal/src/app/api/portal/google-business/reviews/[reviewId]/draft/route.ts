import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { resolveClientFromSession } from '@/lib/portal-session';
import { getSession } from '@/lib/session';
import { hasGoogleBusinessConnectAccess } from '@/lib/google-business';
import { generateReviewReplyDraft } from '@/lib/review-reply-ai';
import { logError } from '@/lib/observability';
import { takeAiRequest, AI_RATE_LIMITED_RESPONSE } from '@/lib/ai-route-limits';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * WP-22c — POST /api/portal/google-business/reviews/[reviewId]/draft
 * Generates (or regenerates) an AI draft reply and stores it on the
 * review row. This alone never publishes anything — see .../publish.
 */
export async function POST(_req: NextRequest, props: { params: Promise<{ reviewId: string }> }) {
  const params = await props.params;
  const session = await getSession();
  if (!session.hasClientAccess) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const resolved = await resolveClientFromSession();
  if (!resolved) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured || resolved.source !== 'database') {
    return NextResponse.json({ error: 'service_unavailable', detail: 'not_available_in_dev_mode' }, { status: 503 });
  }

  const hasAccess = await hasGoogleBusinessConnectAccess(resolved.clientId);
  if (!hasAccess) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const review = await prisma.googleReview.findUnique({ where: { id: params.reviewId } });
  if (!review || review.clientId !== resolved.clientId) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // Cupo por cliente para las llamadas al modelo — lib/ai-route-limits.ts.
  if (!takeAiRequest('review_reply_draft', resolved.clientId)) {
    return NextResponse.json(AI_RATE_LIMITED_RESPONSE, { status: 429 });
  }

  const client = await prisma.chatbotClient.findUnique({
    where: { id: resolved.clientId },
    select: { companyName: true, name: true },
  });
  const businessName = client?.companyName ?? client?.name ?? 'Nuestro negocio';

  const result = await generateReviewReplyDraft({
    businessName,
    reviewerName: review.reviewerName,
    starRating: review.starRating,
    comment: review.comment,
  });

  if ('skipped' in result) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }
  if (!result.ok) {
    // El texto de la API de IA (hasta 300 caracteres suyos) iba tal cual al
    // navegador del cliente. Se registra; a él, un código fijo (26/12/2026).
    logError('review_reply.draft_failed', new Error(result.error), { reviewId: review.id }, 'warn');
    return NextResponse.json({ error: 'draft_generation_failed' }, { status: 502 });
  }

  await prisma.googleReview.update({
    where: { id: review.id },
    data: { aiDraftReply: result.draft, aiDraftGeneratedAt: new Date() },
  });

  return NextResponse.json({ draft: result.draft });
}

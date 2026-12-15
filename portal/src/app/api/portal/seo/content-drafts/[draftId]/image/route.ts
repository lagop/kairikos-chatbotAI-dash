import { NextResponse } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { getSession } from '@/lib/session';
import { resolveClientFromSession } from '@/lib/portal-session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// GET — la foto destacada de un artículo que el cliente tiene pendiente de
// revisar (SeoDraftReviewCard): la va a ver publicada en su web, así que la
// ve antes de aprobar. Solo de sus propios borradores y solo mientras están
// en su revisión; el cliente sale siempre de la sesión, nunca de la URL.
// =============================================================================

export async function GET(_req: Request, props: { params: Promise<{ draftId: string }> }) {
  const params = await props.params;
  const session = await getSession();
  if (!session.hasClientAccess) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const resolved = await resolveClientFromSession();
  if (!resolved) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const image = await prisma.seoContentDraftImage.findFirst({
    where: { draftId: params.draftId, draft: { clientId: resolved.clientId, status: 'pending_client_review' } },
    select: { content: true, contentType: true },
  });
  if (!image) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  return new NextResponse(Buffer.from(image.content), {
    headers: {
      'content-type': image.contentType,
      'cache-control': 'private, max-age=60',
      'x-content-type-options': 'nosniff',
    },
  });
}

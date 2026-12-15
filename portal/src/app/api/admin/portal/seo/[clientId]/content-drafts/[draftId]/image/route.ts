import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// GET — la foto destacada guardada de un artículo del SEO, para el panel del
// operador (SeoContentDraftsPanel). Se sirve desde aquí y no desde Pixabay:
// la dirección de Pixabay caduca a las 24 h (ver lib/pixabay.ts).
// La versión del cliente es /api/portal/seo/content-drafts/[draftId]/image.
// =============================================================================

export async function GET(req: NextRequest, props: { params: Promise<{ clientId: string; draftId: string }> }) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const image = await prisma.seoContentDraftImage.findFirst({
    where: { draftId: params.draftId, draft: { clientId: params.clientId } },
    select: { content: true, contentType: true },
  });
  if (!image) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  return new NextResponse(Buffer.from(image.content), {
    headers: {
      'content-type': image.contentType,
      // Privada y corta: al cambiar de foto, la misma dirección enseña otra.
      'cache-control': 'private, max-age=60',
      'x-content-type-options': 'nosniff',
    },
  });
}

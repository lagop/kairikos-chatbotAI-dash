import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { publishWebsite } from '@/lib/website-publish';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Subir dos archivos por SFTP a un alojamiento compartido lento puede pasar
// de los 10 segundos por defecto de Vercel/Next. El cliente SFTP ya corta a
// los 20 s por su cuenta.
export const maxDuration = 60;

/**
 * POST /api/admin/portal/websites/[websiteId]/publish
 *
 * Publica el sitio en el alojamiento del cliente. Con TOTP reciente desde el
 * 26/12/2026 (auditoría previa al lanzamiento): sobrescribe la web de un
 * tercero. El código vale cinco minutos, así que una tanda de correcciones se
 * publica con uno solo.
 *
 * Idempotente: sube los mismos archivos encima. Se puede pulsar dos veces
 * sin romper nada.
 */
export async function POST(req: NextRequest, props: { params: Promise<{ websiteId: string }> }) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const operator =
    await prisma.operator.findUnique({ where: { id: auth.operatorId }, select: { email: true } });

  const result = await publishWebsite(prisma, params.websiteId, {
    type: 'operator',
    operatorId: auth.operatorId,
    email: operator?.email ?? null,
  });

  if (!result.ok) {
    // Los tres casos se distinguen porque el remedio es distinto: falta la
    // credencial (pegar una), no existe el sitio (recargar), o falló la
    // subida (el mensaje del servidor del cliente, que es lo único útil).
    const status =
      result.error === 'website_not_found' ? 404 : result.error === 'credential_missing' ? 409 : 502;
    return NextResponse.json({ error: result.error }, { status });
  }

  return NextResponse.json({ ok: true, filesUploaded: result.filesUploaded });
}

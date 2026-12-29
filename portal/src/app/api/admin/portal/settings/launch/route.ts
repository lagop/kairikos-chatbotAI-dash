import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { setLaunchPending } from '@/lib/launch';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BodySchema = z.object({
  productIds: z.array(z.string().uuid()).min(1).max(100),
  pending: z.boolean(),
});

/**
 * POST /api/admin/portal/settings/launch — abre (pending: false) o cierra el
 * pago de los escalones que se le digan. Con segundo factor, como el resto de
 * lo que cambia qué se vende: abrirlo antes de tiempo cobra a gente a la que no
 * se le puede dar el servicio.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });

  const operator = await prisma.operator.findUnique({ where: { id: stepUp.operatorId }, select: { email: true } });
  const changed = await setLaunchPending(prisma, body.data.productIds, body.data.pending, {
    operatorId: stepUp.operatorId,
    operatorEmail: operator?.email ?? null,
  });
  return NextResponse.json({ ok: true, changed });
}

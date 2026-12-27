import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { stopStripeBillingForClientProduct } from '@/lib/stripe-billing';

const IdSchema = z.string().uuid();
const StatusSchema = z.enum(['active', 'paused', 'cancelled', 'past_due']);

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  if (!IdSchema.safeParse(params.id).success) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const body = z.object({ status: StatusSchema }).safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  const current = await prisma.clientProduct.findUnique({ where: { id: params.id } });
  if (!current) return NextResponse.json({ error: 'not_found' }, { status: 404 });

  const status = body.data.status;
  // Primero deja de cobrar y luego retira: si Stripe falla, no se toca nada y el
  // operador lo ve. Al revés quedaría un cliente pagando algo que ya no tiene.
  if (status === 'cancelled') {
    const stepUp = await requireTotpStepUp(req);
    if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
    const stopped = await stopStripeBillingForClientProduct(params.id);
    if (!stopped.ok) return NextResponse.json({ error: stopped.error }, { status: 502 });
  }
  // WP-18 — same atomicity requirement as the assign path (see
  // client-products/route.ts): retiring/changing a product's status and
  // recording the audit row happen in one transaction.
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.clientProduct.update({
      where: { id: params.id },
      data: {
        status,
        cancelledAt: status === 'cancelled' ? new Date() : null,
        changedBy: auth.operatorId,
      },
      include: { product: true, client: { select: { id: true, name: true, companyName: true, email: true } }, auditLogs: { orderBy: { changedAt: 'desc' }, take: 20 } },
    });
    await tx.clientProductAudit.create({
      data: {
        clientProductId: updated.id,
        clientId: updated.clientId,
        productId: updated.productId,
        tenantId: updated.tenantId,
        action: status === 'cancelled' ? 'retire' : 'status_change',
        statusBefore: current.status,
        statusAfter: status,
        actorId: auth.operatorId,
      },
    });
    return updated;
  });
  return NextResponse.json(row);
}

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

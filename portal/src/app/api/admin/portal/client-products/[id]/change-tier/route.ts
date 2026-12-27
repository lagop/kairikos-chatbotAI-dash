import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { changeChatbotTierForOperator } from '@/lib/chatbot-config-carryover';

// =============================================================================
// 03/12/2026 — cambiar de escalón un chatbot sin dejar su configuración
// huérfana en la contratación vieja. La lógica y el porqué viven en
// lib/chatbot-config-carryover.ts (changeChatbotTierForOperator).
// =============================================================================

const IdSchema = z.string().uuid();
const BodySchema = z.object({ productId: z.string().uuid() });

const ERROR_STATUS: Record<string, number> = {
  not_found: 404,
  unsupported_product: 400,
  not_changeable: 409,
  invalid_target: 400,
};

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const stepUp = await requireTotpStepUp(req);
  if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  if (!IdSchema.safeParse(params.id).success) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });

  const result = await changeChatbotTierForOperator(
    prisma,
    { clientProductId: params.id, productId: body.data.productId },
    { operatorId: auth.operatorId },
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: ERROR_STATUS[result.error] ?? 400 });
  }
  return NextResponse.json(result, { status: 201 });
}

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

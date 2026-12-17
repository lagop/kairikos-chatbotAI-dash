import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { authenticateAdminRequest } from '@/lib/operator-session';
import {
  countWebSelfServeUsage,
  getWebSelfServeMonthlyCap,
  updateWebSelfServeMonthlyCap,
  MIN_WEB_SELF_SERVE_MONTHLY_CAP,
  MAX_WEB_SELF_SERVE_MONTHLY_CAP,
} from '@/lib/web-self-serve';
import { getWebTransferSettings, updateWebTransferDetails, MAX_TRANSFER_HOLDER_LENGTH } from '@/lib/web-transfer';
import { requireTotpStepUp } from '@/lib/operator-totp-stepup';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// 25/10/2026 — GET/POST /api/admin/portal/settings/web
//
// El tope de webs vendidas al mes por autoservicio desde el borrador. Mismo
// molde que settings/seo: solo operador y sin TOTP, porque es un ajuste de
// capacidad, no una credencial — lo peor de un valor equivocado es vender
// más o menos webs de las que caben en la agenda.
//
// 17/12/2026 — también la cuenta de la transferencia (titular e IBAN) a la
// que el cliente paga las webs por presupuesto (lib/web-transfer.ts). A
// diferencia del tope, cambiarla pide el código TOTP del operador, como
// marcar un pago o generar una factura: con una sesión robada bastaría
// cambiar el IBAN para que las siguientes facturas mandaran el dinero a otra
// cuenta. Queda anotado quién la cambió en updatedBy. El IBAN se valida (ISO 13616, módulo 97) antes de
// guardarlo: un dígito mal copiado mandaría los pagos a ninguna parte.
// =============================================================================

export async function GET(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const [selfServeMonthlyCap, usage, transfer] = await Promise.all([
    getWebSelfServeMonthlyCap(prisma),
    countWebSelfServeUsage(prisma, new Date()),
    getWebTransferSettings(prisma),
  ]);
  return NextResponse.json({ selfServeMonthlyCap, ...usage, transferHolder: transfer.holder, transferIban: transfer.iban });
}

// Cada bloque del panel guarda lo suyo: el tope, o el titular con el IBAN
// (siempre juntos: una cuenta a medias no sirve para facturar).
const BodySchema = z
  .object({
    selfServeMonthlyCap: z.number().int().min(MIN_WEB_SELF_SERVE_MONTHLY_CAP).max(MAX_WEB_SELF_SERVE_MONTHLY_CAP).optional(),
    transferHolder: z.string().max(MAX_TRANSFER_HOLDER_LENGTH).optional(),
    transferIban: z.string().max(64).optional(),
  })
  .refine((v) => v.selfServeMonthlyCap !== undefined || v.transferHolder !== undefined || v.transferIban !== undefined, {
    message: 'at_least_one_field_required',
  })
  .refine((v) => (v.transferHolder === undefined) === (v.transferIban === undefined), {
    message: 'holder_and_iban_together',
  });

export async function POST(req: NextRequest) {
  const auth = await authenticateAdminRequest(req);
  if (!auth.ok) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: 'invalid_body', details: body.error.flatten() }, { status: 400 });
  }

  const { selfServeMonthlyCap, transferHolder, transferIban } = body.data;
  if (transferHolder !== undefined) {
    const stepUp = await requireTotpStepUp(req);
    if (!stepUp.ok) return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
  }
  let transfer: { holder: string; iban: string } | null = null;
  try {
    const operator = await prisma.operator.findUnique({ where: { id: auth.operatorId }, select: { email: true } });
    const actorEmail = operator?.email ?? null;
    if (transferHolder !== undefined && transferIban !== undefined) {
      const result = await updateWebTransferDetails(prisma, { holder: transferHolder, iban: transferIban }, actorEmail);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
      transfer = result.details;
    }
    if (selfServeMonthlyCap !== undefined) {
      await updateWebSelfServeMonthlyCap(prisma, selfServeMonthlyCap, actorEmail);
    }
  } catch (err) {
    logError('web_sales_settings.save_failed', err, {});
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    ...(selfServeMonthlyCap !== undefined ? { selfServeMonthlyCap } : {}),
    ...(transfer ? { transferHolder: transfer.holder, transferIban: transfer.iban } : {}),
  });
}

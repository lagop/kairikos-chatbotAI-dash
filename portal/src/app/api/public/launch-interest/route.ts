import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { registerLaunchInterest } from '@/lib/launch';
import { InMemoryRateLimiter } from '@/lib/operator-crypto';
import { clientIpFromHeaders } from '@/lib/client-ip';
import { hashIp } from '@/lib/ip-hash';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// POST /api/public/launch-interest — «avísame cuando se pueda contratar».
//
// Pública y sin sesión: la usa /empezar cuando el producto que traía el
// visitante está en lanzamiento (lib/launch.ts). Contesta igual si el correo ya
// estaba apuntado: decirlo contaría a cualquiera quién está en la lista.
// =============================================================================

const BodySchema = z.object({
  productId: z.string().uuid(),
  email: z.string().trim().email().max(200),
  name: z.string().trim().min(1).max(120),
  businessName: z.string().trim().max(200).optional(),
  /** Campo trampa, como en el alta. */
  website: z.string().max(0).optional().default(''),
});

const ipRateLimiter = new InMemoryRateLimiter(15 * 60 * 1000);
/** Cada contacto nuevo es un correo al operador: tope para todos juntos. */
const globalRateLimiter = new InMemoryRateLimiter(24 * 60 * 60 * 1000);

export async function POST(req: NextRequest) {
  if (!isDatabaseConfigured) return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: 'invalid_body' }, { status: 400 });

  const ip = clientIpFromHeaders(req.headers);
  if (!ipRateLimiter.check(`ip:${ip}`, 10) || !globalRateLimiter.check('todos', 300)) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }

  try {
    const result = await registerLaunchInterest(prisma, {
      productId: body.data.productId,
      email: body.data.email,
      name: body.data.name,
      businessName: body.data.businessName || null,
      ipHash: ip === 'unknown' ? null : hashIp(ip),
    });
    if (result === 'not_launching') return NextResponse.json({ error: 'already_on_sale' }, { status: 409 });
    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (err) {
    logError('launch_interest.save_failed', err, { productId: body.data.productId });
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }
}

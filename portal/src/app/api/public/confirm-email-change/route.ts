import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { confirmClientEmailChange } from '@/lib/client-email-change';
import { sendEmailChangeNotice } from '@/lib/auth-email';
import { InMemoryRateLimiter } from '@/lib/operator-crypto';
import { clientIpFromHeaders } from '@/lib/client-ip';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// POST /api/public/confirm-email-change { token } — aplica un cambio de email
// de contacto pedido desde «Mi perfil» (lib/client-email-change.ts).
//
// Pública: quien abre el enlace puede estar en otro dispositivo sin sesión; lo
// que autoriza es el token, que solo llegó al buzón nuevo. Solo POST, y la
// página pide pulsar un botón: los antivirus de correo abren los enlaces por su
// cuenta y un GET confirmaría la dirección sin que nadie la hubiera leído.
// =============================================================================

const ipRateLimiter = new InMemoryRateLimiter(15 * 60 * 1000);

export async function POST(req: NextRequest) {
  if (!isDatabaseConfigured) {
    return NextResponse.json({ error: 'service_unavailable' }, { status: 503 });
  }
  if (!ipRateLimiter.check(`ip:${clientIpFromHeaders(req.headers)}`, 20)) {
    return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
  }
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const result = await confirmClientEmailChange(prisma, body?.token);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

  void sendEmailChangeNotice({ to: result.previousEmail, stage: 'applied' }).catch((err) =>
    logError('email_change.applied_notice_failed', err, {}, 'warn'),
  );
  return NextResponse.json({ ok: true });
}

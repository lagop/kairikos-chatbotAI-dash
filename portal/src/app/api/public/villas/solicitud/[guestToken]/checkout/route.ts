import { NextResponse, type NextRequest } from 'next/server';
import { prisma, isDatabaseConfigured } from '@/lib/prisma';
import { startDepositCheckout } from '@/lib/villas/requests';
import { guestRequestUrl } from '@/lib/villas/emails';
import { InMemoryRateLimiter } from '@/lib/operator-crypto';
import { clientIpFromHeaders, rateLimitIpKey } from '@/lib/client-ip';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/public/villas/solicitud/[guestToken]/checkout — el botón «Pagar
 * el depósito» de la página del huésped (/reserva-villa/<token>).
 *
 * Un <form> normal, sin JavaScript: responde 303 a la página de Stripe
 * Checkout, o de vuelta a la página del huésped con ?pago=<error>. Solo se
 * puede pagar una solicitud ACEPTADA y dentro de plazo; el importe sale de la
 * solicitud guardada, nunca del formulario.
 */
const limiter = new InMemoryRateLimiter(60 * 1000);
// Por IP también (26/12/2026): con tokens inventados, el de arriba no salta
// nunca y cada intento es una consulta. Holgado: se cuentan solo los pagos.
const PER_IP_MINUTE = 20;

export async function POST(req: NextRequest, props: { params: Promise<{ guestToken: string }> }) {
  const { guestToken } = await props.params;
  const back = (code: string) => NextResponse.redirect(`${guestRequestUrl(guestToken)}?pago=${code}`, 303);
  if (!limiter.check(`ip:${rateLimitIpKey(clientIpFromHeaders(req.headers))}`, PER_IP_MINUTE)) return back('espera');
  if (!limiter.check(`villa-checkout:${guestToken}`, 10)) return back('espera');
  if (!isDatabaseConfigured) return back('error');

  const result = await startDepositCheckout(prisma, { guestToken });
  if (result.ok) return NextResponse.redirect(result.url, 303);
  if (result.error === 'not_found') return new NextResponse('Not found', { status: 404 });
  if (result.error === 'already_paid') return back('ok');
  if (result.error === 'not_payable') return back('fuera-de-plazo');
  return back('error');
}

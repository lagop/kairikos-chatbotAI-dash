import { NextResponse, type NextRequest } from 'next/server';
import * as crypto from 'node:crypto';
import { publicOrigin } from '@/lib/public-origin';
import { isDatabaseConfigured, prisma } from '@/lib/prisma';
import { requirePortalChatbotInstance } from '@/lib/portal-chatbot-instance';
import { encodeOAuthState } from '@/lib/seo-oauth-state';
import { getCalendarPanelState } from '@/lib/chatbot-calendar';
import { calendarProvider } from '@/lib/calendar-provider';
import { CALENDAR_OAUTH_COOKIE_PATH, CALENDAR_OAUTH_STATE_COOKIE, isCalendarProviderName } from '@/lib/calendar-common';
import { withChatbot } from '@/lib/wizard-url';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Citas, fase A (04/12/2026) — GET /api/portal/chatbot/calendar/oauth/start
//
// Se navega a ella (no se llama con fetch): todo acaba en una redirección.
// Mismo mecanismo que el OAuth de Search Console (seo/oauth/start): a Google
// solo viaja un nonce; el chatbot va en la cookie httpOnly junto al nonce
// (seo-oauth-state.ts), y el callback lo vuelve a resolver contra la sesión.
//
// Fase B: `?provider=google|microsoft` (sin él, Google, como en la fase A).
// Cada proveedor vuelve a su propia ruta de callback, así que la cookie no
// necesita decir de cuál viene.
// =============================================================================

const STEP_PATH = '/portal/wizard/chatbot/12';

export async function GET(req: NextRequest) {
  const back = (clientProductId: string | null, error: string) =>
    NextResponse.redirect(new URL(withChatbot(`${STEP_PATH}?calendar_error=${error}`, clientProductId), publicOrigin(req)));

  const requested = req.nextUrl.searchParams.get('clientProductId');
  const providerParam = req.nextUrl.searchParams.get('provider') ?? 'google';
  if (!isCalendarProviderName(providerParam)) return back(requested, 'unknown_provider');
  const provider = calendarProvider(providerParam);
  if (!isDatabaseConfigured) return back(requested, 'not_available_in_dev_mode');
  const auth = await requirePortalChatbotInstance(requested);
  if (!auth) return NextResponse.redirect(new URL(`/portal/login?next=${encodeURIComponent(STEP_PATH)}`, publicOrigin(req)));

  const panel = await getCalendarPanelState(prisma, auth.clientProductId);
  if (!panel.allowed) return back(auth.clientProductId, 'not_in_plan');
  if (!(await provider.isConfigured())) return back(auth.clientProductId, 'not_configured');

  const nonce = crypto.randomBytes(32).toString('hex');
  const url = await provider.buildAuthorizationUrl(nonce);
  if (!url) return back(auth.clientProductId, 'not_configured');

  const res = NextResponse.redirect(url);
  res.cookies.set(CALENDAR_OAUTH_STATE_COOKIE, encodeOAuthState(nonce, auth.clientProductId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: CALENDAR_OAUTH_COOKIE_PATH,
    maxAge: 600,
  });
  return res;
}

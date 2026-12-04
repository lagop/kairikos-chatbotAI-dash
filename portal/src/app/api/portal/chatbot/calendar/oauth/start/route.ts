import { NextResponse, type NextRequest } from 'next/server';
import * as crypto from 'node:crypto';
import { publicOrigin } from '@/lib/public-origin';
import { isDatabaseConfigured, prisma } from '@/lib/prisma';
import { requirePortalChatbotInstance } from '@/lib/portal-chatbot-instance';
import { encodeOAuthState } from '@/lib/seo-oauth-state';
import { getCalendarPanelState } from '@/lib/chatbot-calendar';
import {
  buildCalendarAuthorizationUrl,
  CALENDAR_OAUTH_COOKIE_PATH,
  CALENDAR_OAUTH_STATE_COOKIE,
  isCalendarOAuthConfigured,
} from '@/lib/google-calendar';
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
// =============================================================================

const STEP_PATH = '/portal/wizard/chatbot/12';

export async function GET(req: NextRequest) {
  const back = (clientProductId: string | null, error: string) =>
    NextResponse.redirect(new URL(withChatbot(`${STEP_PATH}?calendar_error=${error}`, clientProductId), publicOrigin(req)));

  const requested = req.nextUrl.searchParams.get('clientProductId');
  if (!isDatabaseConfigured) return back(requested, 'not_available_in_dev_mode');
  const auth = await requirePortalChatbotInstance(requested);
  if (!auth) return NextResponse.redirect(new URL(`/portal/login?next=${encodeURIComponent(STEP_PATH)}`, publicOrigin(req)));

  const panel = await getCalendarPanelState(prisma, auth.clientProductId);
  if (!panel.allowed) return back(auth.clientProductId, 'not_in_plan');
  if (!(await isCalendarOAuthConfigured())) return back(auth.clientProductId, 'not_configured');

  const nonce = crypto.randomBytes(32).toString('hex');
  const url = await buildCalendarAuthorizationUrl(nonce);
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

import { NextResponse, type NextRequest } from 'next/server';
import { publicOrigin } from '@/lib/public-origin';
import { isDatabaseConfigured, prisma } from '@/lib/prisma';
import { requirePortalChatbotInstance } from '@/lib/portal-chatbot-instance';
import { decodeOAuthState } from '@/lib/seo-oauth-state';
import { getCalendarPanelState, saveCalendarConnection } from '@/lib/chatbot-calendar';
import {
  CALENDAR_OAUTH_COOKIE_PATH,
  CALENDAR_OAUTH_STATE_COOKIE,
  exchangeCalendarCode,
  listWritableCalendars,
  missingCalendarScopes,
} from '@/lib/google-calendar';
import { withChatbot } from '@/lib/wizard-url';
import { logError } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// =============================================================================
// Citas, fase A (04/12/2026) — GET /api/portal/chatbot/calendar/oauth/callback
//
// Vuelta de Google. Cada salida redirige al paso 12 con `calendar=connected`
// o `calendar_error=<motivo>`. El chatbot sale de la cookie, pero se vuelve a
// resolver contra la sesión: la cookie es del navegador y la autorización es
// del servidor (mismo razonamiento que seo/oauth/callback).
//
// Al conectar se apunta el calendario principal; el negocio puede elegir otro
// en el paso 12. La conexión nace APAGADA (`enabled: false`): el bot no la usa
// hasta que el negocio revisa los ajustes y la enciende.
// =============================================================================

const STEP_PATH = '/portal/wizard/chatbot/12';

export async function GET(req: NextRequest) {
  const url = req.nextUrl;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const decoded = decodeOAuthState(req.cookies.get(CALENDAR_OAUTH_STATE_COOKIE)?.value ?? null);

  const redirectTo = (clientProductId: string | null, query: string) => {
    const res = NextResponse.redirect(new URL(withChatbot(`${STEP_PATH}?${query}`, clientProductId), publicOrigin(req)));
    res.cookies.set(CALENDAR_OAUTH_STATE_COOKIE, '', { path: CALENDAR_OAUTH_COOKIE_PATH, maxAge: 0 });
    return res;
  };

  // El negocio pulsó «Cancelar» en Google: vuelve sin más.
  if (url.searchParams.get('error')) return redirectTo(decoded?.clientProductId ?? null, 'calendar_error=denied');
  if (!code || !state || !decoded || state !== decoded.nonce) return redirectTo(null, 'calendar_error=csrf');
  if (!isDatabaseConfigured) return redirectTo(null, 'calendar_error=not_available_in_dev_mode');

  const auth = await requirePortalChatbotInstance(decoded.clientProductId);
  if (!auth) return redirectTo(null, 'calendar_error=forbidden');
  const panel = await getCalendarPanelState(prisma, auth.clientProductId);
  if (!panel.allowed) return redirectTo(auth.clientProductId, 'calendar_error=not_in_plan');

  const tokens = await exchangeCalendarCode(code);
  if (!tokens || !tokens.refreshToken) return redirectTo(auth.clientProductId, 'calendar_error=token_exchange_failed');
  // Google deja desmarcar permisos uno a uno: sin los tres, la agenda no sirve.
  if (missingCalendarScopes(tokens.scopes).length > 0) {
    return redirectTo(auth.clientProductId, 'calendar_error=missing_scopes');
  }

  // El principal es el que casi todos quieren; su id es el correo de la cuenta.
  const list = await listWritableCalendars(tokens.accessToken);
  const primary = list.ok ? list.calendars.find((c) => c.primary) ?? null : null;

  try {
    await saveCalendarConnection(prisma, {
      clientId: auth.clientId,
      clientProductId: auth.clientProductId,
      refreshToken: tokens.refreshToken,
      scopes: tokens.scopes,
      calendarId: primary?.id ?? 'primary',
      calendarName: primary?.name ?? null,
      googleAccountEmail: primary && primary.id.includes('@') ? primary.id : null,
    });
  } catch (err) {
    logError('portal.chatbot_calendar.save_failed', err, { clientProductId: auth.clientProductId });
    return redirectTo(auth.clientProductId, 'calendar_error=save_failed');
  }
  return redirectTo(auth.clientProductId, 'calendar=connected');
}

import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { publicOrigin } from './public-origin';
import { isDatabaseConfigured, prisma } from './prisma';
import { requirePortalChatbotInstance } from './portal-chatbot-instance';
import { decodeOAuthState } from './seo-oauth-state';
import { getCalendarPanelState, saveCalendarConnection } from './chatbot-calendar';
import { calendarProvider } from './calendar-provider';
import { CALENDAR_OAUTH_COOKIE_PATH, CALENDAR_OAUTH_STATE_COOKIE, type CalendarProviderName } from './calendar-common';
import { withChatbot } from './wizard-url';
import { logError } from './observability';

// =============================================================================
// Citas, fases A y B (04/12/2026) — la vuelta del OAuth de una agenda, común a
// los dos proveedores. Cada proveedor tiene su URI de redirección (la que se
// registra en su consola) y su ruta, que solo llama a esto:
//   Google     /api/portal/chatbot/calendar/oauth/callback
//   Microsoft  /api/portal/chatbot/calendar/oauth/microsoft/callback
//
// Cada salida redirige al paso 12 con `calendar=connected` o
// `calendar_error=<motivo>`. El chatbot sale de la cookie, pero se vuelve a
// resolver contra la sesión: la cookie es del navegador y la autorización es
// del servidor (mismo razonamiento que seo/oauth/callback).
//
// Al conectar se apunta el calendario principal; el negocio puede elegir otro
// en el paso 12. La conexión nace APAGADA (`enabled: false`): el bot no la usa
// hasta que el negocio revisa los ajustes y la enciende.
// =============================================================================

const STEP_PATH = '/portal/wizard/chatbot/12';

export async function handleCalendarOAuthCallback(req: NextRequest, providerName: CalendarProviderName): Promise<NextResponse> {
  const url = req.nextUrl;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const decoded = decodeOAuthState(req.cookies.get(CALENDAR_OAUTH_STATE_COOKIE)?.value ?? null);
  const provider = calendarProvider(providerName);

  const redirectTo = (clientProductId: string | null, query: string) => {
    const res = NextResponse.redirect(new URL(withChatbot(`${STEP_PATH}?${query}`, clientProductId), publicOrigin(req)));
    res.cookies.set(CALENDAR_OAUTH_STATE_COOKIE, '', { path: CALENDAR_OAUTH_COOKIE_PATH, maxAge: 0 });
    return res;
  };

  // El negocio pulsó «Cancelar» en la pantalla del proveedor: vuelve sin más.
  if (url.searchParams.get('error')) return redirectTo(decoded?.clientProductId ?? null, 'calendar_error=denied');
  if (!code || !state || !decoded || state !== decoded.nonce) return redirectTo(null, 'calendar_error=csrf');
  if (!isDatabaseConfigured) return redirectTo(null, 'calendar_error=not_available_in_dev_mode');

  const auth = await requirePortalChatbotInstance(decoded.clientProductId);
  if (!auth) return redirectTo(null, 'calendar_error=forbidden');
  const panel = await getCalendarPanelState(prisma, auth.clientProductId);
  if (!panel.allowed) return redirectTo(auth.clientProductId, 'calendar_error=not_in_plan');

  const tokens = await provider.exchangeCode(code);
  if (!tokens || !tokens.refreshToken) return redirectTo(auth.clientProductId, 'calendar_error=token_exchange_failed');
  // Los dos proveedores dejan desmarcar permisos: sin los necesarios, la
  // agenda no sirve.
  if (provider.missingScopes(tokens.scopes).length > 0) {
    return redirectTo(auth.clientProductId, 'calendar_error=missing_scopes');
  }

  // El principal es el que casi todos quieren.
  const list = await provider.listWritableCalendars(tokens.accessToken);
  const calendars = list.ok ? list.calendars : [];
  const primary = calendars.find((c) => c.primary) ?? null;
  const accountEmail = await provider.accountEmail(tokens.accessToken, calendars);

  try {
    await saveCalendarConnection(prisma, {
      clientId: auth.clientId,
      clientProductId: auth.clientProductId,
      provider: providerName,
      refreshToken: tokens.refreshToken,
      scopes: tokens.scopes,
      // Google acepta el alias 'primary'; Microsoft no tiene alias y, si no
      // se pudo leer la lista, se usa 'primary' igualmente y el paso 12 pide
      // elegir uno (la consulta fallaría y el bot no ofrecería huecos).
      calendarId: primary?.id ?? 'primary',
      calendarName: primary?.name ?? null,
      accountEmail,
    });
  } catch (err) {
    logError('portal.chatbot_calendar.save_failed', err, { clientProductId: auth.clientProductId, provider: providerName });
    return redirectTo(auth.clientProductId, 'calendar_error=save_failed');
  }
  return redirectTo(auth.clientProductId, 'calendar=connected');
}

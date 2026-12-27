import 'server-only';
import { encryptChannelCredential, decryptChannelCredential } from './channel-crypto';
import type { EncryptedBuffer } from './operator-crypto';
import { logError } from './observability';
import { resolveActiveMetaCredentials } from './meta-credentials';
import { recallSignupConfigId } from './meta-signup-extras';
import { parseDebugTokenResponse, type InspectedMetaToken } from './meta-token-expiry';
import { fetchApi } from './outbound-fetch';

// =============================================================================
// WP: conexión de canales — Meta (WhatsApp/Messenger/Instagram), Fase 3.
//
// NOT a plain redirect-based OAuth like google-business.ts — this backs
// WhatsApp Embedded Signup, the flow Meta recommends for SaaS platforms.
// The client-side JS SDK (MetaChannelCard.tsx) opens Meta's own popup
// using a Business Login "configuration" (META_CONFIG_ID, created in the
// Meta App Dashboard — external setup, not built by this repo) and
// returns an authorization `code` via a callback, not a URL redirect.
// This module's job starts from that `code`.
//
// UNVERIFIED AGAINST A REAL META APP — unlike google-business.ts (which
// was built and tested against real Google OAuth) and the Telegram
// connector (verified live against the real Bot API this same session),
// there is no META_APP_ID/META_CONFIG_ID configured anywhere accessible
// to this environment. The Graph API shapes below follow Meta's
// documented, stable endpoints as closely as possible, but the first
// real signup attempt against a live Meta App is the actual test this
// code hasn't had.
//
// Design mirror of google-business.ts kept deliberately close: same
// fetch-direct-no-SDK convention, same encrypt/decrypt wrapper shape
// (channel-crypto.ts's shared Telegram+Meta key, not a new one — see
// that module's comment on why they're one secret class), same
// "portal hands off the token, n8n does platform-specific activation"
// boundary as Telegram (n8n calls WhatsApp's subscribed_apps/register
// endpoints after receiving the token via the channel webhook bridge —
// this module does not; recall-meta.ts's coexistence connect is the one
// exception, since Coexistence's own rule — skip /register entirely — is
// unsafe to leave to a separate system that doesn't know which
// connections are coexistence-mode).
//
// 10/12/2026 — YA NO. Los flujos de Meta en n8n están apagados desde el
// 03/12 y nadie registraba los números nuevos: complete-signup suscribe la
// WABA y registra el número (registerPhoneNumber en whatsapp-api.ts, PIN en
// whatsapp-two-step-pin.ts). Coexistence y la conexión manual siguen sin
// registrar nunca.
//
// Fase 8 ('recall') — Coexistence. Confirmed against Meta's current
// (Aug 2026) published docs at developers.facebook.com/documentation/
// business-messaging/whatsapp/embedded-signup/onboarding-business-app-
// users/ — a step up from "written from training-data memory" but still
// NOT the same as a live signup against a real App: Meta's own docs
// there warn a completed FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING event
// "does not prove that every backend step succeeded". What that source
// confirms, that the rest of this file is built against:
//   - [CORREGIDO 2026-09-16] Esto decía que Coexistence se elige con una
//     SEGUNDA configuración (config_id). Es falso: se elige con
//     `extras.featureType = 'whatsapp_business_app_onboarding'` sobre la
//     misma configuración. Ver meta-signup-extras.ts.
//     META_COEXISTENCE_CONFIG_ID sigue existiendo, pero solo como anulación
//     opcional.
//   - The popup posts `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` instead
//     of `FINISH`, and — unlike FINISH — its payload carries ONLY
//     `waba_id`, no `phone_number_id`. recall-meta.ts resolves the phone
//     number id itself via GET /{waba_id}/phone_numbers, since a WABA
//     being onboarded this way has exactly one number: the one already
//     on the owner's phone.
//   - POST /{phone_number_id}/register is explicitly wrong to call here
//     ("skip the phone number registration step, as the number is
//     already registered") — the opposite of the standard flow, where
//     n8n calls it after connect. This is why isCoexistence exists on
//     MetaChannelConnection: it is the one bit downstream consumers need
//     to not break a client's number by registering it a second time.
// =============================================================================

function graphVersion(): string {
  return process.env.META_GRAPH_API_VERSION || 'v21.0';
}

// Exported so whatsapp-api.ts (and future Messenger/Instagram API
// modules) build Graph API URLs against the same version instead of
// hardcoding their own — one place controls what Graph API version
// this whole codebase targets.
export function graphUrl(path: string): string {
  return `https://graph.facebook.com/${graphVersion()}${path}`;
}

export async function isMetaSignupConfigured(): Promise<boolean> {
  const creds = await resolveActiveMetaCredentials();
  return Boolean(creds?.appId && creds.appSecret && creds.configId);
}

/** Si el alta de recall se puede abrir: app + una configuración (ver
 *  recallSignupConfigId en meta-signup-extras.ts). */
export async function isCoexistenceSignupConfigured(): Promise<boolean> {
  const creds = await resolveActiveMetaCredentials();
  return Boolean(creds?.appId && creds.appSecret && recallSignupConfigId(creds));
}

async function getAppCredentials(): Promise<{ appId: string; appSecret: string }> {
  const creds = await resolveActiveMetaCredentials();
  if (!creds?.appId || !creds.appSecret) {
    throw new Error('META_APP_ID/META_APP_SECRET not configured');
  }
  return { appId: creds.appId, appSecret: creds.appSecret };
}

export interface ExchangedMetaToken {
  accessToken: string;
  expiresIn: number | null;
}

/**
 * Exchanges the authorization `code` the client-side SDK returned for a
 * short-lived user access token. Embedded-Signup-initiated logins (via
 * config_id) do not use a redirect_uri in this exchange — the code is
 * bound to the app + the SDK session that produced it, not to a URL.
 */
export async function exchangeCodeForToken(code: string): Promise<ExchangedMetaToken | null> {
  const { appId, appSecret } = await getAppCredentials();
  const params = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
  try {
    const res = await fetchApi(`${graphUrl('/oauth/access_token')}?${params.toString()}`);
    if (!res.ok) {
      // 03/12/2026 — esto devolvía null sin más, y el primer alta real de
      // Messenger e Instagram falló con un `code_exchange_failed` que no decía
      // nada: hubo que canjear un code a mano para ver el 36008 (ver
      // verifyBrowserUserToken). El mensaje de Meta no lleva secretos.
      const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number; error_subcode?: number } } | null;
      logError(
        'meta_business.exchange_code_rejected',
        new Error(body?.error?.message ?? `HTTP ${res.status}`),
        { route: 'lib/meta-business.ts', status: res.status, code: body?.error?.code ?? null, subcode: body?.error?.error_subcode ?? null },
        'warn',
      );
      return null;
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return null;
    return { accessToken: json.access_token, expiresIn: json.expires_in ?? null };
  } catch (err) {
    logError('meta_business.exchange_code', err, { route: 'lib/meta-business.ts' }, 'warn');
    return null;
  }
}

/**
 * Short-lived (≈1-2h) → long-lived (≈60 days) token exchange. Meta has
 * no refresh-token concept here — a long-lived token that expires must
 * be re-obtained by asking the client to sign in again, which is why
 * `needs_reconnect` (mirroring Google's degraded-state handling) is the
 * right terminal state for an expired Meta connection, not a silent
 * background refresh.
 */
export async function exchangeForLongLivedToken(shortLivedToken: string): Promise<ExchangedMetaToken | null> {
  const { appId, appSecret } = await getAppCredentials();
  const params = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: shortLivedToken,
  });
  try {
    const res = await fetchApi(`${graphUrl('/oauth/access_token')}?${params.toString()}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return null;
    return { accessToken: json.access_token, expiresIn: json.expires_in ?? null };
  } catch (err) {
    logError('meta_business.exchange_long_lived', err, { route: 'lib/meta-business.ts' }, 'warn');
    return null;
  }
}

/**
 * Lo que Meta dice de un token: si es válido y cuándo caduca de verdad.
 * Ver meta-token-expiry.ts para por qué esto y no `expires_in`.
 *
 * Se autentica con el app token (`app_id|app_secret`), que es lo que
 * /debug_token pide para inspeccionar un token emitido por esta app. Nunca
 * lanza: devuelve null y el llamante cae al `expires_in` de siempre.
 */
export async function inspectAccessToken(token: string): Promise<InspectedMetaToken | null> {
  try {
    const { appId, appSecret } = await getAppCredentials();
    const params = new URLSearchParams({ input_token: token, access_token: `${appId}|${appSecret}` });
    const res = await fetchApi(`${graphUrl('/debug_token')}?${params.toString()}`);
    if (!res.ok) return null;
    return parseDebugTokenResponse(await res.json());
  } catch (err) {
    logError('meta_business.debug_token', err, { route: 'lib/meta-business.ts' }, 'warn');
    return null;
  }
}

/**
 * 03/12/2026 — por qué Messenger e Instagram llegan con un TOKEN y no con un
 * code.
 *
 * El primer alta real con la variación General (pagesConfigId, token de
 * usuario) falló al canjear el code: Meta respondió #100, subcódigo 36008,
 * «redirect_uri is identical to the one you used in the OAuth dialog». Con
 * un token de usuario, el code que da el SDK de JavaScript queda atado al
 * redirect_uri interno del propio SDK (staticxx.facebook.com/x/connect/
 * xd_arbiter/…, distinto en cada ventana): desde el servidor no hay forma de
 * repetirlo. Se probó sin redirect_uri y con uno vacío; las dos fallan igual.
 * El registro insertado de WhatsApp no tiene este problema porque Meta lo
 * trata aparte (su code se canjea sin redirect_uri).
 *
 * Así que ese flujo pide al SDK el token de usuario (FB.login sin
 * response_type: 'code') y lo manda aquí. Un token que llega del navegador
 * se comprueba antes de usarlo: debug_token con el token de la app, válido,
 * de tipo USER y emitido para ESTA app. Sin lo último, cualquiera podría
 * mandar un token de otra app para la que tenga permisos sobre una página.
 * Comprobado contra Meta el 03/12 con la página de Kairikos: el token de
 * usuario pasa esta comprobación y me/accounts devuelve el de la página.
 */
export function isBrowserUserTokenForApp(json: unknown, appId: string): boolean {
  if (!json || typeof json !== 'object') return false;
  const data = (json as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return false;
  const d = data as { app_id?: unknown; is_valid?: unknown; type?: unknown };
  return d.is_valid === true && d.type === 'USER' && String(d.app_id ?? '') === appId;
}

export async function verifyBrowserUserToken(token: string): Promise<boolean> {
  try {
    const { appId, appSecret } = await getAppCredentials();
    const params = new URLSearchParams({ input_token: token, access_token: `${appId}|${appSecret}` });
    const res = await fetchApi(`${graphUrl('/debug_token')}?${params.toString()}`);
    if (!res.ok) return false;
    return isBrowserUserTokenForApp(await res.json(), appId);
  } catch (err) {
    logError('meta_business.verify_browser_token', err, { route: 'lib/meta-business.ts' }, 'warn');
    return false;
  }
}

export interface MetaPageCandidate {
  pageId: string;
  pageName: string;
  /** Present only when this Page has a linked Instagram professional/business account. */
  instagramAccountId: string | null;
  /**
   * 02/12/2026 — el token DE LA PÁGINA (campo access_token de me/accounts).
   * Enviar por Messenger o Instagram (POST /{page-id}/messages,
   * /{ig-user-id}/messages) y suscribir la página (subscribed_apps) exigen
   * token de página; con el de usuario Meta responde #190/#210. Hasta esa
   * fecha el alta guardaba el de usuario para las tres superficies, y
   * Messenger solo se había probado con peticiones forjadas. Null si Meta no
   * lo devuelve (p. ej. el usuario no tiene la tarea de mensajería en la
   * página): quien llama cae entonces al token de usuario, como antes.
   */
  pageAccessToken: string | null;
}

/**
 * Every Facebook Page (Messenger surface) the token's user manages, each
 * enriched with its linked Instagram business account id when present —
 * a single Graph call sequence covers both discovered channels
 * (messenger from the page itself, instagram from the linked account),
 * since Instagram professional accounts are always tied to a Page.
 */
export async function fetchPagesWithInstagram(accessToken: string): Promise<MetaPageCandidate[]> {
  try {
    const params = new URLSearchParams({
      access_token: accessToken,
      fields: 'id,name,instagram_business_account,access_token',
    });
    const res = await fetchApi(`${graphUrl('/me/accounts')}?${params.toString()}`);
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{ id?: string; name?: string; instagram_business_account?: { id?: string }; access_token?: string }>;
    };
    return (json.data ?? [])
      .filter(
        (p): p is { id: string; name?: string; instagram_business_account?: { id?: string }; access_token?: string } =>
          Boolean(p.id),
      )
      .map((p) => ({
        pageId: p.id,
        pageName: p.name ?? p.id,
        instagramAccountId: p.instagram_business_account?.id ?? null,
        pageAccessToken: typeof p.access_token === 'string' && p.access_token ? p.access_token : null,
      }));
  } catch (err) {
    logError('meta_business.fetch_pages', err, { route: 'lib/meta-business.ts' }, 'warn');
    return [];
  }
}

/**
 * Best-effort revoke — Meta's closest equivalent to Google's /revoke is
 * dropping every permission the app was granted for this user
 * (`DELETE /me/permissions`), matching the "disconnect never leaves the
 * client stuck locally-connected-but-actually-revoked" intent, but also
 * matching Google's precedent of NOT being a precondition for local
 * disconnect to succeed — failure here is logged, never fatal.
 */
export async function revokeMetaAccess(accessToken: string): Promise<boolean> {
  try {
    const res = await fetchApi(`${graphUrl('/me/permissions')}?${new URLSearchParams({ access_token: accessToken }).toString()}`, {
      method: 'DELETE',
    });
    return res.ok;
  } catch (err) {
    logError('meta_business.revoke_access', err, { route: 'lib/meta-business.ts' }, 'warn');
    return false;
  }
}

export function encryptMetaToken(plaintext: string): EncryptedBuffer {
  return encryptChannelCredential(plaintext);
}

export function decryptMetaToken(parts: EncryptedBuffer): string {
  return decryptChannelCredential(parts);
}

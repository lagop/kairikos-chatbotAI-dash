'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { loadFacebookSdk, describeSdkLoadError, parseEmbeddedSignupMessage, type FBLoginResponse } from '@/lib/meta-embedded-signup-sdk';
import { metaConnectButtons, type MetaConnectFlow } from '@/lib/meta-connect-buttons';

// =============================================================================
// WP: conexión de canales — Fase 3. WhatsApp Embedded Signup + Meta
// Business Login for Messenger/Instagram, in one flow.
//
// UNVERIFIED AGAINST A REAL META APP — there is no META_APP_ID/
// META_CONFIG_ID configured anywhere this environment had access to, so
// this has never actually opened Meta's popup. Built to Meta's
// documented, stable SDK contract (window.FB.login with a config_id,
// the WA_EMBEDDED_SIGNUP postMessage event) as closely as possible —
// the first real signup attempt against a live Meta App is the real
// test this code hasn't had. Everything server-side of the `code` this
// component receives (channel-webhook.test.ts, channels-meta-
// routes.test.ts, meta-business.test.ts) IS covered by real tests.
//
// Why no npm SDK: Meta ships this as a plain <script> (connect.facebook.
// net/en_US/sdk.js) that exposes a global `window.FB` — there's no
// first-party npm package for it, matching the fetch-direct convention
// the rest of this portal's third-party integrations already use.
//
// 02/12/2026 — DOS botones, dos configuraciones (ver lib/meta-connect-
// buttons.ts): «Conectar WhatsApp» abre el registro insertado (configId) y
// espera el mensaje WA_EMBEDDED_SIGNUP con el número; «Conectar Messenger e
// Instagram» abre la variación General (pagesConfigId), que no manda ese
// mensaje, y el servidor saca las páginas de me/accounts. Los dos acaban en
// complete-signup con `flow`, para que cada alta toque solo sus canales.
//
// 03/12/2026 — y la General no pide un code: el SDK devuelve directamente el
// token de usuario, que el servidor comprueba (verifyBrowserUserToken). El
// code de esa variación queda atado al redirect_uri interno del SDK y Meta
// rechaza canjearlo desde el servidor (#100/36008); así falló la primera
// conexión real, la de Kairikos.
// =============================================================================

type MetaChannel = 'whatsapp' | 'messenger' | 'instagram';

export interface MetaConnectionSummary {
  id: string;
  channel: MetaChannel;
  externalId: string;
  label: string | null;
  status: 'active' | 'needs_reconnect' | 'revoked';
}

const CHANNEL_LABEL: Record<MetaChannel, string> = {
  whatsapp: 'WhatsApp',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

const ERROR_LABEL: Record<string, string> = {
  channel_not_in_plan: 'Ninguno de los canales de Meta está incluido en tu plan actual.',
  forbidden: 'Este producto no está disponible ahora mismo.',
  meta_api_error: 'No se pudo completar la conexión con Meta. Intenta de nuevo en un momento.',
  no_surfaces_connected: 'No se encontró ninguna Página o número que se pueda conectar con tu plan actual.',
  phone_not_in_waba: 'Ese número de WhatsApp no pertenece a la cuenta que acabas de autorizar en Meta. Vuelve a conectar eligiendo tu número.',
  whatsapp_number_in_use: 'Ese número de WhatsApp ya está conectado a otra cuenta. Escríbenos a soporte y lo movemos.',
  whatsapp_signup_incomplete:
    'Meta no nos dijo qué número elegiste. Vuelve a conectar y termina todos los pasos de la ventana de Meta.',
  no_pages_found:
    'No encontramos ninguna página de Facebook. En la ventana de Meta, marca la página (y su cuenta de Instagram) que quieres conectar.',
  invalid_user_token: 'Meta no confirmó la autorización. Vuelve a conectar y termina todos los pasos de la ventana.',
  not_configured: 'La conexión con Meta no está disponible ahora mismo.',
  service_unavailable: 'No disponible en este momento — contacta con soporte.',
  whatsapp_register_failed:
    'Tu número quedó dado de alta en Meta, pero Meta no dejó activarlo para enviar mensajes. Vuelve a conectar en unos minutos; si sigue fallando, escríbenos a soporte.',
};

const WHATSAPP_REGISTER_RATE_LIMITED =
  'Meta ha bloqueado durante 72 horas los intentos de activar este número por haberlo intentado muchas veces. Escríbenos a soporte y lo terminamos nosotros.';

export function MetaChannelCard({
  metaAppId,
  metaConfigId,
  metaPagesConfigId = null,
  connections,
  allowedChannels,
  clientProductId = null,
}: {
  metaAppId: string | null;
  /** WhatsApp — registro insertado. */
  metaConfigId: string | null;
  /** Messenger e Instagram — variación General. */
  metaPagesConfigId?: string | null;
  connections: MetaConnectionSummary[];
  allowedChannels: string[];
  /** Fase 4 multi-instancia — de qué chatbot es el canal. Null con uno
   *  solo: las llamadas son las de siempre. */
  clientProductId?: string | null;
}) {
  const router = useRouter();
  const listId = useId();
  // Qué alta está en curso: deshabilita los dos botones, rotula solo uno.
  const [busy, setBusy] = useState<MetaConnectFlow | 'disconnect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Captured from Meta's WA_EMBEDDED_SIGNUP postMessage event while the
  // popup is open — arrives before FB.login()'s own callback fires.
  const whatsappSignup = useRef<{ wabaId: string; phoneNumberId: string } | null>(null);
  // 10/12/2026 — el error que Meta cuenta dentro de su ventana (evento ERROR),
  // para enseñárselo al cliente en vez de un «se cerró la ventana».
  const whatsappSignupError = useRef<string | null>(null);

  const buttons = metaConnectButtons({
    allowedChannels,
    appId: metaAppId,
    whatsappConfigId: metaConfigId,
    pagesConfigId: metaPagesConfigId,
  });
  const metaAllowed = buttons.whatsapp !== 'not_in_plan' || buttons.pages !== 'not_in_plan';
  const configured = buttons.whatsapp === 'available' || buttons.pages === 'available';
  const active = connections.filter((c) => c.status === 'active');

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      // 10/12/2026 — como en la documentación de Meta: cualquier origen que
      // acabe en facebook.com (la ventana puede ser web. o business.). Antes
      // solo www., y en el ensayo no llegó ningún mensaje.
      if (!event.origin.endsWith('facebook.com')) return;
      const payload = parseEmbeddedSignupMessage(event.data);
      if (!payload) return;
      if (payload.event === 'FINISH' && payload.data?.waba_id && payload.data?.phone_number_id) {
        whatsappSignup.current = { wabaId: String(payload.data.waba_id), phoneNumberId: String(payload.data.phone_number_id) };
      } else if (payload.event === 'ERROR') {
        whatsappSignupError.current = payload.data?.error_message ? String(payload.data.error_message) : 'error sin descripción';
      }
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  async function connect(flow: MetaConnectFlow) {
    const configId = flow === 'whatsapp' ? metaConfigId : metaPagesConfigId;
    if (!metaAppId || !configId) return;
    setError(null);
    setBusy(flow);
    whatsappSignup.current = null;
    whatsappSignupError.current = null;
    try {
      await loadFacebookSdk(metaAppId);
      window.FB?.login(
        (response) => {
          void (async () => {
            try {
              const code = flow === 'whatsapp' ? response.authResponse?.code || undefined : undefined;
              // 10/12/2026 — en el registro insertado Meta devolvió un token y
              // no un code. Se manda solo si la ventana dijo FINISH: sin ese
              // aviso, un token suelto es el de una ventana cerrada a medias.
              const accessToken =
                flow === 'pages' || (!code && whatsappSignup.current)
                  ? response.authResponse?.accessToken || undefined
                  : undefined;
              if (!code && !accessToken) {
                setError(
                  whatsappSignupError.current
                    ? `Meta no pudo terminar el alta: ${whatsappSignupError.current}`
                    : 'No se pudo completar la conexión — se cerró la ventana antes de terminar.',
                );
                return;
              }
              const res = await fetch('/api/portal/channels/meta/complete-signup', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  code,
                  accessToken,
                  flow,
                  // Solo el registro insertado manda el número; la variación
                  // General no tiene ese paso.
                  whatsapp: flow === 'whatsapp' ? (whatsappSignup.current ?? undefined) : undefined,
                  clientProductId: clientProductId ?? undefined,
                }),
              });
              if (!res.ok) {
                const detail = await res.json().catch(() => null);
                setError(
                  detail?.error === 'whatsapp_register_failed' && detail?.detail === 'rate_limited'
                    ? WHATSAPP_REGISTER_RATE_LIMITED
                    : (ERROR_LABEL[detail?.error] ?? 'No se pudo conectar con Meta.'),
                );
                return;
              }
              router.refresh();
            } catch (err) {
              setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
            } finally {
              // router.refresh() re-fetches server data but doesn't unmount this
              // client component, so busy must be reset explicitly on success too.
              setBusy(null);
            }
          })();
        },
        flow === 'whatsapp'
          ? { config_id: configId, response_type: 'code', override_default_response_type: true }
          : { config_id: configId },
      );
    } catch (err) {
      setError(describeSdkLoadError(err));
      setBusy(null);
    }
  }

  async function disconnect(connectionId: string) {
    setError(null);
    setBusy('disconnect');
    try {
      const res = await fetch('/api/portal/channels/meta/disconnect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ connectionId }),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        setError(ERROR_LABEL[detail?.error] ?? 'No se pudo desconectar el canal.');
        return;
      }
      router.refresh();
    } catch (err) {
      setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
    } finally {
      setBusy(null);
    }
  }

  const title = buttons.planLabel || 'WhatsApp, Messenger e Instagram';
  const hasWhatsapp = active.some((c) => c.channel === 'whatsapp');
  const hasPages = active.some((c) => c.channel === 'messenger' || c.channel === 'instagram');
  // Canales que la tarifa incluye pero cuya configuración aún no está
  // guardada en Ajustes → Meta: se dice, en vez de esconderlos sin más.
  const unavailable = [
    buttons.whatsapp === 'not_configured' ? 'WhatsApp' : null,
    buttons.pages === 'not_configured' ? buttons.pagesLabel : null,
  ].filter((x): x is string => Boolean(x));

  return (
    <div className="card space-y-3" data-testid="meta-channel-card">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-kairikos-muted">
          Conecta tu chatbot a través de tu cuenta de Meta Business.
          {buttons.whatsapp === 'available' && buttons.pages === 'available'
            ? ` WhatsApp se conecta por un lado y ${buttons.pagesLabel} por otro: conecta solo lo que uses.`
            : ''}
        </p>
      </div>

      {!metaAllowed ? (
        <p className="text-sm text-kairikos-muted" data-testid="meta-locked">
          Ninguno de estos canales está incluido en tu plan actual. Contacta con soporte para ampliar tu plan de
          chatbot.
        </p>
      ) : !configured ? (
        <p className="text-sm text-kairikos-muted" data-testid="meta-not-configured">
          La conexión con Meta todavía no está disponible. Contacta con soporte.
        </p>
      ) : (
        <>
          {active.length > 0 ? (
            <ul className="space-y-2" id={listId} data-testid="meta-connections">
              {active.map((c) => (
                <li
                  key={c.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-kairikos-border px-3 py-2"
                  data-testid="meta-connection-item"
                  data-channel={c.channel}
                >
                  <span className="text-sm text-kairikos-text">
                    <span className="font-semibold">{CHANNEL_LABEL[c.channel]}</span> — {c.label ?? c.externalId}
                  </span>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => disconnect(c.id)}
                    disabled={busy !== null}
                    data-testid="meta-disconnect-button"
                  >
                    Desconectar
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {error ? (
            <p className="text-sm text-kairikos-danger" data-testid="meta-error">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {buttons.whatsapp === 'available' ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => connect('whatsapp')}
                disabled={busy !== null}
                data-testid="meta-connect-whatsapp-button"
              >
                {busy === 'whatsapp' ? 'Conectando…' : hasWhatsapp ? 'Conectar otro número de WhatsApp' : 'Conectar WhatsApp'}
              </button>
            ) : null}
            {buttons.pages === 'available' ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => connect('pages')}
                disabled={busy !== null}
                data-testid="meta-connect-pages-button"
              >
                {busy === 'pages'
                  ? 'Conectando…'
                  : hasPages
                    ? `Conectar otra página (${buttons.pagesLabel})`
                    : `Conectar ${buttons.pagesLabel}`}
              </button>
            ) : null}
          </div>
          {unavailable.length > 0 ? (
            <p className="text-xs text-kairikos-muted" data-testid="meta-partially-configured">
              {unavailable.join(' y ')}: todavía no disponible. Contacta con soporte.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

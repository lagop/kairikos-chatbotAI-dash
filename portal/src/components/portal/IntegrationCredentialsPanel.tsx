'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useStepUpFetch } from '@/components/portal/useStepUpFetch';
import { NETWORK_ERROR_TEXT } from '@/lib/error-text';

// =============================================================================
// /admin/portal/settings/integrations — the operator's own third-party API
// keys, stored encrypted in this DB (see integration-credentials.ts's
// header for why this is a different model from OperatorSettings).
// Deliberately not on /admin/portal/settings/billing — Google Places has
// nothing to do with Stripe or client billing. Same shape as
// StripeCatalogSettingsPanel's own credential form, without the
// test/live-mode duality or TOTP step-up (see the save routes' own
// headers for why these keys don't need step-up).
//
// Google Business/SEO/GA4 are OAuth CLIENT registrations (a public
// client_id + a secret), not a plain API key like Google Places — see
// SavedCredentialCard's `clientIdLabel` prop for the two-field variant.
// =============================================================================

export interface IntegrationCredentialStatus {
  configured: boolean;
  lastFour: string | null;
  savedAt: string | null;
  clientId: string | null;
}

const ERROR_LABEL: Record<string, string> = {
  invalid_body: 'Revisa que los campos están completos y se copiaron enteros.',
  unauthorized: 'Tu sesión expiró — vuelve a iniciar sesión.',
  service_unavailable: 'No disponible en este momento.',
  internal_error: 'Algo falló en el servidor. Si persiste, contacta con el equipo técnico.',
};

function errorLabel(code: string | undefined): string {
  return (code && ERROR_LABEL[code]) || 'No se pudo completar la operación.';
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(iso));
}

async function safeJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/** Single API-key tool, e.g. Google Places — one secret field. */
function ApiKeyCard({
  toolKey,
  title,
  description,
  endpoint,
  placeholder,
  initial,
}: {
  toolKey: string;
  title: string;
  description: string;
  endpoint: string;
  placeholder: string;
  initial: IntegrationCredentialStatus;
}) {
  const router = useRouter();
  const { stepUpFetch, stepUpModal } = useStepUpFetch();
  const [status, setStatus] = useState(initial);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setError(null);
    setSaved(false);
    if (!apiKey.trim()) return;
    setSaving(true);
    try {
      const res = await stepUpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });
      const body = await safeJson(res);
      if (!res.ok) {
        setError(errorLabel(body.error as string | undefined));
        return;
      }
      setStatus((s) => ({ ...s, configured: true, lastFour: body.lastFour as string, savedAt: new Date().toISOString() }));
      setApiKey('');
      setSaved(true);
      router.refresh();
    } catch {
      setError(NETWORK_ERROR_TEXT);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card space-y-4" aria-label={title} data-testid={`integration-${toolKey}-card`}>
      {stepUpModal}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <p className="font-semibold">{title}</p>
        {/* [overflow-wrap:anywhere]: el client ID es una sola palabra de 70 letras y
            ensanchaba la página en el móvil. */}
        <p className="min-w-0 text-sm text-kairikos-muted [overflow-wrap:anywhere]" data-testid={`integration-${toolKey}-status`}>
          {status.configured ? `•••• ${status.lastFour} — guardada ${formatDate(status.savedAt)}` : 'Sin configurar'}
        </p>
      </div>
      <p className="text-xs text-kairikos-muted [overflow-wrap:anywhere]">{description}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="password"
          className="input flex-1"
          aria-label={`${title}: clave`}
          placeholder={placeholder}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          data-testid={`integration-${toolKey}-input`}
          autoComplete="off"
        />
        <button
          type="button"
          className="btn-primary"
          disabled={!apiKey.trim() || saving}
          onClick={save}
          data-testid={`integration-${toolKey}-save`}
        >
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
      {error ? (
        <p className="text-sm text-kairikos-danger" data-testid={`integration-${toolKey}-error`}>
          {error}
        </p>
      ) : null}
      {saved && !error ? (
        <p className="text-sm text-kairikos-success" data-testid={`integration-${toolKey}-saved`}>
          Guardado.
        </p>
      ) : null}
    </section>
  );
}

/** OAuth-client tool (Google Business/SEO/GA4) — client_id (cleartext,
 *  shown once saved) + client_secret (masked, like ApiKeyCard's key). */
function OAuthClientCard({
  toolKey,
  title,
  description,
  endpoint,
  initial,
  clientIdPlaceholder = 'Client ID (…apps.googleusercontent.com)',
}: {
  toolKey: string;
  title: string;
  description: string;
  endpoint: string;
  initial: IntegrationCredentialStatus;
  clientIdPlaceholder?: string;
}) {
  const router = useRouter();
  const { stepUpFetch, stepUpModal } = useStepUpFetch();
  const [status, setStatus] = useState(initial);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setError(null);
    setSaved(false);
    if (!clientId.trim() || !clientSecret.trim()) return;
    setSaving(true);
    try {
      const res = await stepUpFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: clientId.trim(), clientSecret: clientSecret.trim() }),
      });
      const body = await safeJson(res);
      if (!res.ok) {
        setError(errorLabel(body.error as string | undefined));
        return;
      }
      setStatus((s) => ({
        ...s,
        configured: true,
        clientId: body.clientId as string,
        lastFour: body.lastFour as string,
        savedAt: new Date().toISOString(),
      }));
      setClientId('');
      setClientSecret('');
      setSaved(true);
      router.refresh();
    } catch {
      setError(NETWORK_ERROR_TEXT);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card space-y-4" aria-label={title} data-testid={`integration-${toolKey}-card`}>
      {stepUpModal}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <p className="font-semibold">{title}</p>
        {/* [overflow-wrap:anywhere]: el client ID es una sola palabra de 70 letras y
            ensanchaba la página en el móvil. */}
        <p className="min-w-0 text-sm text-kairikos-muted [overflow-wrap:anywhere]" data-testid={`integration-${toolKey}-status`}>
          {status.configured
            ? `${status.clientId} (•••• ${status.lastFour}) — guardada ${formatDate(status.savedAt)}`
            : 'Sin configurar'}
        </p>
      </div>
      <p className="text-xs text-kairikos-muted [overflow-wrap:anywhere]">{description}</p>
      <div className="flex flex-col gap-2">
        <input
          type="text"
          className="input"
          aria-label={`${title}: identificador de cliente (client ID)`}
          placeholder={clientIdPlaceholder}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          data-testid={`integration-${toolKey}-client-id-input`}
          autoComplete="off"
        />
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="password"
            className="input flex-1"
            aria-label={`${title}: secreto de cliente (client secret)`}
            placeholder="Client secret"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            data-testid={`integration-${toolKey}-client-secret-input`}
            autoComplete="off"
          />
          <button
            type="button"
            className="btn-primary"
            disabled={!clientId.trim() || !clientSecret.trim() || saving}
            onClick={save}
            data-testid={`integration-${toolKey}-save`}
          >
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>
      {error ? (
        <p className="text-sm text-kairikos-danger" data-testid={`integration-${toolKey}-error`}>
          {error}
        </p>
      ) : null}
      {saved && !error ? (
        <p className="text-sm text-kairikos-success" data-testid={`integration-${toolKey}-saved`}>
          Guardado.
        </p>
      ) : null}
    </section>
  );
}

export function IntegrationCredentialsPanel({
  initialGooglePlaces,
  initialGoogleBusiness,
  initialGoogleSeo,
  initialGoogleGa4,
  initialGoogleCalendar,
  initialMicrosoftCalendar,
  initialPixabay,
  initialResendWebhook,
}: {
  initialGooglePlaces: IntegrationCredentialStatus;
  initialGoogleBusiness: IntegrationCredentialStatus;
  initialGoogleSeo: IntegrationCredentialStatus;
  initialGoogleGa4: IntegrationCredentialStatus;
  initialGoogleCalendar: IntegrationCredentialStatus;
  initialMicrosoftCalendar: IntegrationCredentialStatus;
  initialPixabay: IntegrationCredentialStatus;
  initialResendWebhook: IntegrationCredentialStatus;
}) {
  return (
    <div className="space-y-4">
      <ApiKeyCard
        toolKey="google-places"
        title="Google Places"
        description="Usada por Prospección con IA para buscar negocios con la API de Google Places (New)."
        endpoint="/api/admin/portal/settings/integrations/google-places"
        placeholder="AIza..."
        initial={initialGooglePlaces}
      />
      <OAuthClientCard
        toolKey="google-business"
        title="Google Business (Reseñas/Recall)"
        description="Cliente OAuth con el que los clientes conectan su Google Business Profile — usado por Reseñas y por el bloque de reseñas de Recall."
        endpoint="/api/admin/portal/settings/integrations/google-business"
        initial={initialGoogleBusiness}
      />
      <OAuthClientCard
        toolKey="google-seo"
        title="Google Search Console (SEO)"
        description="Cliente OAuth con el que los clientes conectan su propiedad de Search Console — usado por SEO con IA, Fase B."
        endpoint="/api/admin/portal/settings/integrations/google-seo"
        initial={initialGoogleSeo}
      />
      <OAuthClientCard
        toolKey="google-ga4"
        title="Google Analytics (GA4, SEO)"
        description="Cliente OAuth con el que los clientes conectan su propiedad de GA4 — usado por SEO con IA."
        endpoint="/api/admin/portal/settings/integrations/google-ga4"
        initial={initialGoogleGa4}
      />
      <OAuthClientCard
        toolKey="google-calendar"
        title="Google Calendar (citas del chatbot)"
        description="Cliente OAuth con el que los negocios conectan su agenda para que el chatbot ofrezca huecos libres y apunte solicitudes de cita. Sin él, la opción del paso 12 sale como no disponible. URI de redirección: /api/portal/chatbot/calendar/oauth/callback."
        endpoint="/api/admin/portal/settings/integrations/google-calendar"
        initial={initialGoogleCalendar}
      />
      <OAuthClientCard
        toolKey="microsoft-calendar"
        title="Outlook / Microsoft 365 (citas del chatbot)"
        description="App registration de Microsoft Entra (multiinquilino y cuentas personales; permisos delegados Calendars.ReadWrite, User.Read y offline_access) con la que los negocios conectan su calendario de Outlook. Sin ella, el paso 12 no ofrece Outlook. URI de redirección (tipo Web): /api/portal/chatbot/calendar/oauth/microsoft/callback."
        endpoint="/api/admin/portal/settings/integrations/microsoft-calendar"
        initial={initialMicrosoftCalendar}
        clientIdPlaceholder="Application (client) ID"
      />
      <ApiKeyCard
        toolKey="pixabay"
        title="Pixabay (imágenes del SEO)"
        description="Con ella, cada artículo del SEO sale con una foto destacada de Pixabay, que se descarga y se sube al WordPress del cliente con el crédito del autor. Gratuita; se saca en pixabay.com/api/docs con la sesión iniciada. Sin ella, los artículos se publican sin imagen."
        endpoint="/api/admin/portal/settings/integrations/pixabay"
        placeholder="Clave de la API de Pixabay"
        initial={initialPixabay}
      />
      <ApiKeyCard
        toolKey="resend-webhook"
        title="Resend (avisos de entrega)"
        description="Con ella, el portal se entera de los correos que rebotan o que Resend descarta, lo apunta en la ficha del cliente y te avisa. En resend.com → Webhooks, crea uno hacia https://portal.kairikos.cloud/api/webhooks/resend con los eventos email.delivered, email.bounced, email.complained y email.suppressed, y pega aquí su «Signing secret»."
        endpoint="/api/admin/portal/settings/integrations/resend-webhook"
        placeholder="whsec_…"
        initial={initialResendWebhook}
      />
    </div>
  );
}

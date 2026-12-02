'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { TotpStepUpModal } from '@/components/portal/TotpStepUpModal';

// =============================================================================
// 02/12/2026 — conexión manual del WhatsApp de un chatbot, para el operador.
// Ver connectChatbotWhatsappManually (lib/chatbot-meta-manual.ts): para
// números que ya están en la Cloud API y que el registro insertado de Meta no
// deja elegir (error #3441090). Gemela de RecallManualMetaConnectCard.
//
// El token se envía una vez y se borra del formulario en cuanto la respuesta
// llega, salga bien o mal. Nunca se vuelve a mostrar.
// =============================================================================

const ERROR_LABEL: Record<string, string> = {
  chatbot_not_found: 'Este cliente no tiene ese chatbot activo (o tiene varios y hay que elegir uno arriba).',
  channel_not_in_plan: 'La tarifa de este chatbot no incluye WhatsApp.',
  token_not_verifiable: 'No se pudo comprobar el token con Meta. Inténtalo de nuevo en un momento.',
  token_invalid: 'Meta dice que ese token no es válido (caducado, revocado o mal copiado).',
  short_lived_token:
    'Ese token caduca en menos de 7 días. Usa un token de usuario del sistema (Business Manager → Usuarios del sistema), que no caduca.',
  missing_permissions: 'Al token le faltan permisos',
  waba_not_accessible:
    'Con ese token no se puede leer esa cuenta de WhatsApp. Revisa el ID y que el usuario del sistema tenga asignada la cuenta',
  phone_not_in_waba: 'Ese ID de número no pertenece a esa cuenta de WhatsApp.',
  whatsapp_number_in_use: 'Ese número ya está conectado, activo, a OTRO cliente. Desconéctalo allí primero.',
  number_used_by_recall:
    'Ese número es el de la línea de recuperación de llamadas de este cliente. Un número no puede servir a los dos productos.',
  invalid_body: 'Revisa los campos: los dos IDs son solo números y el token tiene que estar completo.',
  operator_session_required: 'Hace falta iniciar sesión como operador.',
  unauthorized: 'Tu sesión expiró — vuelve a iniciar sesión.',
  persist_failed: 'Meta lo aceptó pero no se pudo guardar. Inténtalo de nuevo.',
  internal_error: 'Algo falló en el servidor.',
};

async function safeJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export function ChatbotManualWhatsappCard({
  clientId,
  clientProductId,
  whatsappAllowed,
}: {
  clientId: string;
  /** El chatbot seleccionado en la ficha. Null con uno solo. */
  clientProductId: string | null;
  /** Si la tarifa de ese chatbot incluye WhatsApp. */
  whatsappAllowed: boolean;
}) {
  const router = useRouter();
  const [wabaId, setWabaId] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [stepUp, setStepUp] = useState<null | { onVerified: () => void; onCancel: () => void }>(null);

  const ready = /^\d{5,25}$/.test(wabaId.trim()) && /^\d{5,25}$/.test(phoneNumberId.trim()) && token.trim().length >= 20;

  async function submit() {
    setMessage(null);
    setBusy(true);
    let res: Response;
    try {
      res = await fetch(`/api/admin/portal/clients/${encodeURIComponent(clientId)}/chatbot-whatsapp-manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientProductId,
          wabaId: wabaId.trim(),
          phoneNumberId: phoneNumberId.trim(),
          accessToken: token.trim(),
        }),
      });
    } catch (err) {
      setBusy(false);
      setMessage({ kind: 'error', text: `Error de red: ${err instanceof Error ? err.message : 'desconocido'}` });
      return;
    }
    setBusy(false);
    const body = await safeJson(res);

    if (res.status === 403 && body.error === 'totp_step_up_required') {
      // El token se conserva solo mientras se verifica el segundo factor.
      setStepUp({
        onVerified: () => {
          setStepUp(null);
          void submit();
        },
        onCancel: () => setStepUp(null),
      });
      return;
    }

    setToken('');
    if (!res.ok) {
      const code = body.error as string;
      const base = ERROR_LABEL[code] ?? 'No se pudo conectar';
      const text = base.endsWith('.')
        ? base
        : typeof body.detail === 'string'
          ? `${base}: ${body.detail}`
          : `${base}.`;
      setMessage({ kind: 'error', text });
      return;
    }
    const number = typeof body.displayPhoneNumber === 'string' ? ` (${body.displayPhoneNumber})` : '';
    setMessage({
      kind: 'ok',
      text: `WhatsApp conectado al chatbot${number}. Manda un mensaje de prueba al número para comprobar que contesta.`,
    });
    router.refresh();
  }

  return (
    <details className="mt-4 rounded-xl border border-kairikos-border p-4" data-testid="chatbot-manual-whatsapp">
      <summary className="cursor-pointer text-sm font-semibold">Conectar WhatsApp a mano (número ya registrado en la API)</summary>

      <div className="mt-3 space-y-3">
        {!whatsappAllowed ? (
          <p className="text-sm text-kairikos-muted" data-testid="chatbot-manual-whatsapp-locked">
            La tarifa de este chatbot no incluye WhatsApp.
          </p>
        ) : (
          <>
            <p className="text-sm text-kairikos-muted">
              Para números que <strong>ya están en la Cloud API</strong> y que la ventana de Meta no deja elegir (error
              #3441090: el número está en otra cuenta de WhatsApp del portfolio). No se vuelve a registrar el número: solo
              se comprueba con Meta y se conecta a este chatbot.
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-xs text-kairikos-muted">
              <li>
                En el Business Manager: <strong>Usuarios del sistema</strong> → uno con la app <em>Kairikos_dashboard</em> y
                la cuenta de WhatsApp asignadas.
              </li>
              <li>
                <strong>Generar token</strong> → app <em>Kairikos_dashboard</em> → caducidad <strong>Nunca</strong> →
                permisos <code>whatsapp_business_management</code> y <code>whatsapp_business_messaging</code>.
              </li>
              <li>
                Los IDs están en la app, <strong>WhatsApp → Configuración de la API</strong>: «Identificador de la cuenta de
                WhatsApp Business» e «Identificador del número de teléfono».
              </li>
              <li>
                Si el cliente desconecta este número desde su portal, el token no se revoca: retíralo tú en Business
                Manager si ya no hace falta.
              </li>
            </ol>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="font-medium">ID de la cuenta de WhatsApp Business</span>
                <input
                  className="input w-full font-mono"
                  inputMode="numeric"
                  value={wabaId}
                  onChange={(e) => setWabaId(e.target.value)}
                  autoComplete="off"
                  data-testid="chatbot-manual-waba"
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">ID del número de teléfono</span>
                <input
                  className="input w-full font-mono"
                  inputMode="numeric"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                  autoComplete="off"
                  data-testid="chatbot-manual-phone"
                />
              </label>
            </div>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Token del usuario del sistema</span>
              <input
                type="password"
                className="input w-full font-mono"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                data-testid="chatbot-manual-token"
              />
              <span className="block text-xs text-kairikos-muted">
                Se guarda cifrado y no se vuelve a mostrar. Se pide verificación en dos pasos.
              </span>
            </label>

            <button
              type="button"
              className="btn-primary"
              disabled={!ready || busy}
              onClick={submit}
              data-testid="chatbot-manual-submit"
            >
              {busy ? 'Comprobando con Meta…' : 'Comprobar y conectar'}
            </button>
          </>
        )}

        {message ? (
          <p
            role="status"
            className={`text-sm ${message.kind === 'ok' ? 'text-kairikos-success' : 'text-kairikos-danger'}`}
            data-testid="chatbot-manual-message"
          >
            {message.text}
          </p>
        ) : null}
      </div>

      {stepUp ? <TotpStepUpModal onCancel={stepUp.onCancel} onVerified={stepUp.onVerified} /> : null}
    </details>
  );
}

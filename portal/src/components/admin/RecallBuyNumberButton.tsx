'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { TotpStepUpModal } from '@/components/portal/TotpStepUpModal';

// =============================================================================
// 21/12/2026 — comprar un número de Llamadas desde el portal.
//
// La ruta (POST /api/admin/portal/recall/numbers) existía desde septiembre,
// pero no había botón. Comprarlo desde aquí, y no en la consola de Twilio,
// hace dos cosas a la vez: lo compra con el paquete regulatorio guardado en
// Telefonía y le pone ya la URL del contestador, y lo deja en el pool del
// portal para poder asignarlo a un cliente.
//
// Uno cada vez y en dos pasos: cada número se cobra cada mes. La ruta pide
// además el código de doble factor reciente (TotpStepUpModal).
// =============================================================================

const ERROR_LABEL: Record<string, string> = {
  service_unavailable: 'La telefonía no está configurada: guarda antes la credencial en Ajustes → Telefonía.',
  provider_error: 'Twilio no ha devuelto números. Revisa la credencial y el paquete regulatorio.',
  invalid_body: 'El prefijo no es válido.',
  unauthorized: 'Tu sesión de operador ha caducado. Vuelve a entrar.',
};

interface StepUpPending {
  onVerified: () => void;
  onCancel: () => void;
}

export function RecallBuyNumberButton() {
  const router = useRouter();
  const [areaCode, setAreaCode] = useState('928');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState<StepUpPending | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const validAreaCode = /^\d{2,4}$/.test(areaCode);

  async function buy(): Promise<void> {
    setMessage(null);
    setBusy(true);
    let res: Response;
    try {
      res = await fetch('/api/admin/portal/recall/numbers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countryCode: 'ES', count: 1, areaCode }),
      });
    } catch (err) {
      setBusy(false);
      setMessage({ kind: 'error', text: `Error de red: ${err instanceof Error ? err.message : 'desconocido'}` });
      return;
    }
    setBusy(false);

    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      detail?: string;
      provisioned?: Array<{ e164: string }>;
      failed?: Array<{ e164: string; error: string }>;
    };

    if (res.status === 403 && body.error === 'totp_step_up_required') {
      setStepUp({
        onVerified: () => {
          setStepUp(null);
          void buy();
        },
        onCancel: () => setStepUp(null),
      });
      return;
    }
    if (!res.ok) {
      const base = ERROR_LABEL[body.error ?? ''] ?? 'No se pudo comprar. Inténtalo de nuevo.';
      setMessage({ kind: 'error', text: body.detail ? `${base} (${body.detail})` : base });
      return;
    }

    setConfirming(false);
    const bought = body.provisioned ?? [];
    if (bought.length > 0) {
      setMessage({ kind: 'ok', text: `Comprado: ${bought.map((n) => n.e164).join(', ')}. Ya está en el pool.` });
    } else if ((body.failed ?? []).length > 0) {
      setMessage({ kind: 'error', text: `Twilio no ha dejado comprarlo: ${body.failed![0].error}` });
    } else {
      setMessage({ kind: 'error', text: `Twilio no tiene ahora números libres con el prefijo ${areaCode}.` });
    }
    router.refresh();
  }

  return (
    <div className="space-y-2" data-testid="recall-buy-number">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm">
          <span className="block text-xs text-kairikos-muted">Prefijo</span>
          <input
            className="input w-24 font-mono"
            inputMode="numeric"
            value={areaCode}
            disabled={busy || confirming}
            onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
            data-testid="recall-buy-number-area-code"
          />
        </label>
        {confirming ? (
          <>
            <span className="text-xs text-kairikos-text">
              ¿Comprar un número {areaCode} en Twilio? Se cobra cada mes hasta que se libere.
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void buy()}
              data-testid="recall-buy-number-confirm"
            >
              {busy ? 'Comprando…' : 'Sí, comprar'}
            </button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirming(false)}>
              Cancelar
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn-primary"
            disabled={!validAreaCode}
            onClick={() => {
              setMessage(null);
              setConfirming(true);
            }}
            data-testid="recall-buy-number-button"
          >
            Comprar número
          </button>
        )}
      </div>
      {message ? (
        <p
          className={`text-xs ${message.kind === 'ok' ? 'text-kairikos-success' : 'text-kairikos-danger'}`}
          role={message.kind === 'error' ? 'alert' : 'status'}
          data-testid="recall-buy-number-message"
        >
          {message.text}
        </p>
      ) : null}
      {stepUp ? <TotpStepUpModal onCancel={stepUp.onCancel} onVerified={stepUp.onVerified} /> : null}
    </div>
  );
}

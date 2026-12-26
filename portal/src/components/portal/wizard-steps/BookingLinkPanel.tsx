'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { withChatbot } from '@/lib/wizard-url';

// =============================================================================
// Citas, fase 0 (04/12/2026) — el enlace de reservas en el asistente del
// chatbot (paso 12). Ver lib/chatbot-booking-link.ts y
// docs/plan-citas-chatbot.md.
//
// No pasa por la máquina de estados del asistente (borrador → enviado →
// aprobado): igual que Canales en el paso 8, este dato vive en su propia tabla
// y se guarda al momento. La validación de verdad es la del servidor; aquí solo
// se enseña su mensaje.
//
// El texto dice lo que hace Y lo que no hace a propósito: kairikos.com tuvo
// que retirar el 03/12/2026 la promesa de que el chatbot «agenda y confirma
// citas». Esta pantalla no puede volver a insinuarlo.
// =============================================================================

interface Props {
  clientProductId: string | null;
  initialUrl: string | null;
  isDatabaseConfigured: boolean;
}

export function BookingLinkPanel({ clientProductId, initialUrl, isDatabaseConfigured }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [value, setValue] = useState(initialUrl ?? '');
  const [saved, setSaved] = useState<string | null>(initialUrl);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function save(url: string | null) {
    if (!isDatabaseConfigured) {
      setMessage({ kind: 'error', text: 'El asistente está en modo de demostración. Los cambios no se guardan.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(withChatbot('/api/portal/chatbot/booking-link', clientProductId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string | null; message?: string; error?: string };
      if (!res.ok) {
        setMessage({
          kind: 'error',
          text:
            body.message ??
            (body.error === 'not_in_plan'
              ? 'Tu tarifa no incluye el enlace de reservas.'
              : 'No se ha podido guardar. Inténtalo de nuevo.'),
        });
        return;
      }
      const stored = body.url ?? null;
      setSaved(stored);
      setValue(stored ?? '');
      setMessage({
        kind: 'ok',
        text: stored ? 'Guardado. El chatbot ya lo ofrece cuando alguien pide cita.' : 'Enlace quitado. El chatbot vuelve a recoger las peticiones de cita.',
      });
      startTransition(() => router.refresh());
    } catch {
      setMessage({ kind: 'error', text: 'Error de red. Inténtalo de nuevo.' });
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || isPending;

  return (
    <div className="card space-y-5" data-testid="booking-link-panel">
      <div className="space-y-2 text-sm text-kairikos-muted">
        <p>
          Si ya usas una herramienta de reservas —Calendly, Cal.com, tu perfil de Doctoralia o similar—, pega aquí tu
          enlace. Cuando alguien le pida cita al chatbot, le invitará a reservar ahí y le dejará el enlace debajo de su
          mensaje.
        </p>
        <p>
          <strong className="text-kairikos-text">Lo que no hace:</strong> el chatbot no ve tu calendario ni tu
          herramienta de reservas. No sabe qué huecos tienes libres, no reserva por nadie y no da ninguna cita por
          confirmada: la reserva la hace la propia persona en tu herramienta, y la confirma esa herramienta o tú.
        </p>
        <p>
          Si lo dejas vacío, el chatbot sigue como hasta ahora: recoge la petición de cita y te la pasa para que la
          confirmes.
        </p>
        <p>
          El enlace se abre con un toque en WhatsApp, Instagram, Messenger, Telegram y el chat de tu web, donde se
          abre en otra pestaña para que la conversación no se pierda. Si pegaste el código del chat en tu web antes
          del 27/11/2026 y no lo has cambiado, ahí sale como texto para copiar: copia el código nuevo desde Canales →
          Web.
        </p>
      </div>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save(value.trim().length > 0 ? value : null);
        }}
      >
        <label className="block space-y-1.5">
          <span className="text-sm font-medium text-kairikos-text">Enlace de reservas</span>
          <input
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            maxLength={500}
            placeholder="https://calendly.com/tu-negocio"
            className="input w-full"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={disabled}
            data-testid="booking-link-input"
          />
          <span className="block text-xs text-kairikos-muted">
            Tiene que empezar por https://. Se aplica al momento, sin revisión.
          </span>
        </label>

        {message ? (
          <p
            role="status"
            aria-live="polite"
            className={`text-sm ${message.kind === 'ok' ? 'text-kairikos-success' : 'text-kairikos-danger'}`}
          >
            {message.text}
          </p>
        ) : null}

        <div className="flex flex-col gap-3 sm:flex-row">
          <button type="submit" className="btn-primary w-full sm:w-auto" disabled={disabled}>
            {busy ? 'Guardando…' : 'Guardar enlace'}
          </button>
          {saved ? (
            <button
              type="button"
              className="btn-ghost w-full sm:w-auto"
              disabled={disabled}
              onClick={() => void save(null)}
            >
              Quitar enlace
            </button>
          ) : null}
        </div>
      </form>
    </div>
  );
}

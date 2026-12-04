'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { withChatbot } from '@/lib/wizard-url';

// =============================================================================
// Citas, fase A (04/12/2026) — la agenda de Google en el paso 12 del asistente,
// debajo del enlace de reservas de la fase 0. Ver lib/chatbot-calendar.ts,
// lib/chatbot-bookings.ts y docs/plan-citas-chatbot.md.
//
// Mismo criterio que BookingLinkPanel: se guarda al momento, sin revisión, y
// el texto dice lo que NO hace con la misma claridad que lo que hace. La
// conexión nace apagada: el bot no la usa hasta que el negocio la enciende.
//
// Los límites de los números se repiten aquí (CALENDAR_SETTINGS_LIMITS vive en
// un lib server-only): la regla de la casa es repetirlos inline en el
// componente, no importar el lib. La validación de verdad es la de la ruta.
// =============================================================================

export interface CalendarBookingPanelConnection {
  enabled: boolean;
  calendarId: string;
  calendarName: string | null;
  defaultDurationMinutes: number;
  leadMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
  status: string;
  googleAccountEmail: string | null;
  connectedAt: string;
}

interface Props {
  clientProductId: string | null;
  oauthConfigured: boolean;
  connection: CalendarBookingPanelConnection | null;
  isDatabaseConfigured: boolean;
}

const LIMITS = {
  defaultDurationMinutes: { min: 5, max: 480 },
  leadMinutes: { min: 0, max: 7 * 24 * 60 },
  bufferMinutes: { min: 0, max: 240 },
  horizonDays: { min: 1, max: 60 },
} as const;

const CONNECT_ERRORS: Record<string, string> = {
  denied: 'Has cancelado la conexión en Google. No se ha cambiado nada.',
  csrf: 'La conexión ha caducado. Vuelve a intentarlo.',
  forbidden: 'No se ha podido comprobar tu sesión. Entra de nuevo y vuelve a intentarlo.',
  not_in_plan: 'Tu tarifa no incluye la agenda.',
  not_configured: 'La conexión con Google Calendar todavía no está disponible.',
  token_exchange_failed: 'Google no ha completado la conexión. Vuelve a intentarlo.',
  missing_scopes:
    'Hacen falta los tres permisos que pide Google (ver la disponibilidad, crear eventos y elegir el calendario). Vuelve a conectar y déjalos marcados.',
  save_failed: 'No se ha podido guardar la conexión. Vuelve a intentarlo.',
  not_available_in_dev_mode: 'El asistente está en modo de demostración.',
};

type NumberKey = keyof typeof LIMITS;

export function CalendarBookingPanel({ clientProductId, oauthConfigured, connection, isDatabaseConfigured }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(() => {
    if (searchParams?.get('calendar') === 'connected') {
      return { kind: 'ok', text: 'Agenda conectada. Revisa los ajustes y enciéndela cuando quieras.' };
    }
    const error = searchParams?.get('calendar_error');
    return error ? { kind: 'error', text: CONNECT_ERRORS[error] ?? 'No se ha podido conectar la agenda.' } : null;
  });
  const [calendars, setCalendars] = useState<Array<{ id: string; name: string; primary: boolean }> | null>(null);
  const [form, setForm] = useState(() => ({
    enabled: connection?.enabled ?? false,
    calendarId: connection?.calendarId ?? 'primary',
    defaultDurationMinutes: connection?.defaultDurationMinutes ?? 30,
    leadMinutes: connection?.leadMinutes ?? 120,
    bufferMinutes: connection?.bufferMinutes ?? 0,
    horizonDays: connection?.horizonDays ?? 14,
  }));

  const connected = connection !== null;
  const healthy = connection?.status === 'active';

  // La lista de calendarios sale de Google: se pide al abrir, no al pintar la
  // página, para que una Google lenta no retrase todo el asistente.
  useEffect(() => {
    if (!healthy || !isDatabaseConfigured) return;
    let cancelled = false;
    fetch(withChatbot('/api/portal/chatbot/calendar', clientProductId))
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { calendars?: Array<{ id: string; name: string; primary: boolean }> | null } | null) => {
        if (!cancelled && body?.calendars) setCalendars(body.calendars);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [healthy, isDatabaseConfigured, clientProductId]);

  async function call(method: 'PATCH' | 'DELETE', body?: Record<string, unknown>): Promise<boolean> {
    if (!isDatabaseConfigured) {
      setMessage({ kind: 'error', text: 'El asistente está en modo de demostración. Los cambios no se guardan.' });
      return false;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(withChatbot('/api/portal/chatbot/calendar', clientProductId), {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const text =
          json.error === 'reconnect_required'
            ? 'Google ha retirado el acceso. Vuelve a conectar la agenda antes de encenderla.'
            : json.error === 'not_in_plan'
              ? 'Tu tarifa no incluye la agenda.'
              : json.error === 'invalid_body' || json.error === 'invalid'
                ? 'Revisa los números: alguno está fuera de rango.'
                : 'No se ha podido guardar. Inténtalo de nuevo.';
        setMessage({ kind: 'error', text });
        return false;
      }
      startTransition(() => router.refresh());
      return true;
    } catch {
      setMessage({ kind: 'error', text: 'Error de red. Inténtalo de nuevo.' });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const chosen = calendars?.find((c) => c.id === form.calendarId);
    const ok = await call('PATCH', {
      ...form,
      ...(chosen ? { calendarName: chosen.name } : {}),
    });
    if (ok) {
      setMessage({
        kind: 'ok',
        text: form.enabled
          ? 'Guardado. El chatbot ya ofrece huecos de tu agenda a quien pide cita.'
          : 'Guardado. La agenda está apagada: el chatbot no la usa.',
      });
    }
  }

  async function disconnect() {
    if (!window.confirm('¿Desconectar la agenda? El chatbot dejará de ofrecer huecos. Las solicitudes que ya tienes se quedan.')) {
      return;
    }
    if (await call('DELETE')) setMessage({ kind: 'ok', text: 'Agenda desconectada.' });
  }

  const disabled = busy || isPending;
  const connectHref = withChatbot('/api/portal/chatbot/calendar/oauth/start', clientProductId);

  const numberField = (key: NumberKey, label: string, hint: string) => (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium text-kairikos-text">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={LIMITS[key].min}
        max={LIMITS[key].max}
        step={1}
        className="input w-full"
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: Number(e.target.value) }))}
        disabled={disabled}
        data-testid={`calendar-${key}`}
      />
      <span className="block text-xs text-kairikos-muted">{hint}</span>
    </label>
  );

  return (
    <div className="card space-y-5" data-testid="calendar-booking-panel">
      <div className="space-y-2 text-sm text-kairikos-muted">
        <h3 className="text-base font-semibold text-kairikos-text">Agenda de Google Calendar</h3>
        <p>
          Con la agenda conectada y encendida, cuando alguien pide cita el chatbot mira qué tienes ocupado en tu Google
          Calendar y le ofrece hasta tres huecos libres dentro de tu horario (paso 5). Cuando elige uno, lo apunta en tu
          calendario como <strong className="text-kairikos-text">evento provisional</strong> y te avisa por correo.
        </p>
        <p className="font-medium text-kairikos-text">Lo que no hace:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>No confirma la cita: queda como solicitud hasta que tú la confirmas o la rechazas en Citas.</li>
          <li>No avisa al cliente cuando la confirmas: escríbele o llámale tú (su contacto está en la conversación).</li>
          <li>No conoce tus festivos ni tus vacaciones: bloquéalos en el propio calendario y no los ofrecerá.</li>
          <li>No lee tus eventos: solo ve cuándo estás ocupado, sin títulos ni invitados.</li>
          <li>La lista de huecos y el aviso de que queda apuntada salen en español, aunque el cliente escriba en otro idioma.</li>
        </ul>
        {connected ? (
          <p>
            Ver y decidir las solicitudes:{' '}
            <a className="font-medium text-kairikos-accent underline" href="/portal/citas">
              Citas
            </a>
            .
          </p>
        ) : null}
      </div>

      {message ? (
        <p
          role="status"
          aria-live="polite"
          className={`text-sm ${message.kind === 'ok' ? 'text-kairikos-success' : 'text-kairikos-danger'}`}
        >
          {message.text}
        </p>
      ) : null}

      {!connected ? (
        oauthConfigured ? (
          <a className="btn-primary inline-block w-full text-center sm:w-auto" href={connectHref} data-testid="calendar-connect">
            Conectar Google Calendar
          </a>
        ) : (
          <p className="rounded-xl border border-kairikos-accent/20 bg-kairikos-accent/5 p-4 text-sm text-kairikos-muted">
            Todavía no está disponible: estamos terminando la conexión con Google. Mientras tanto, puedes usar el enlace de
            reservas de arriba.
          </p>
        )
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <p className="text-sm text-kairikos-muted">
            Conectada{connection.googleAccountEmail ? ` con ${connection.googleAccountEmail}` : ''}.
          </p>
          {!healthy ? (
            <div className="space-y-2 rounded-xl border border-kairikos-danger/30 bg-kairikos-danger/5 p-4 text-sm">
              <p className="text-kairikos-text">
                Google ha retirado el acceso a la agenda (o ha caducado). El chatbot ha dejado de ofrecer huecos hasta que
                la vuelvas a conectar.
              </p>
              {oauthConfigured ? (
                <a className="btn-primary inline-block" href={connectHref}>
                  Volver a conectar
                </a>
              ) : null}
            </div>
          ) : null}

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-kairikos-text">Calendario</span>
            <select
              className="input w-full"
              value={form.calendarId}
              onChange={(e) => setForm((f) => ({ ...f, calendarId: e.target.value }))}
              disabled={disabled || !calendars}
              data-testid="calendar-select"
            >
              {calendars ? (
                calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.primary ? ' (principal)' : ''}
                  </option>
                ))
              ) : (
                <option value={form.calendarId}>{connection.calendarName ?? 'Calendario principal'}</option>
              )}
            </select>
            <span className="block text-xs text-kairikos-muted">
              Donde se mira lo ocupado y donde se apuntan las solicitudes.
            </span>
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            {numberField(
              'defaultDurationMinutes',
              'Duración de una cita (minutos)',
              'Para los servicios del paso 3 que no tienen duración.',
            )}
            {numberField('leadMinutes', 'Antelación mínima (minutos)', 'Nada que empiece antes de esto desde ahora.')}
            {numberField('bufferMinutes', 'Margen entre citas (minutos)', 'Tiempo libre antes y después de lo ocupado.')}
            {numberField('horizonDays', 'Hasta cuántos días vista', 'Cuánto hacia delante se buscan huecos.')}
          </div>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={form.enabled}
              onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              disabled={disabled || (!healthy && !form.enabled)}
              data-testid="calendar-enabled"
            />
            <span>
              <span className="font-medium text-kairikos-text">Ofrecer huecos de mi agenda</span>
              <span className="block text-kairikos-muted">
                Apagado, el chatbot no mira la agenda y sigue como hasta ahora.
              </span>
            </span>
          </label>

          <div className="flex flex-col gap-3 sm:flex-row">
            <button type="submit" className="btn-primary w-full sm:w-auto" disabled={disabled}>
              {busy ? 'Guardando…' : 'Guardar'}
            </button>
            <button type="button" className="btn-ghost w-full sm:w-auto" disabled={disabled} onClick={() => void disconnect()}>
              Desconectar
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

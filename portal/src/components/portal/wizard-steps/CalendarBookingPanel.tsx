'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { withChatbot } from '@/lib/wizard-url';

// =============================================================================
// Citas, fase A (04/12/2026) — la agenda en el paso 12 del asistente, debajo
// del enlace de reservas de la fase 0. Ver lib/chatbot-calendar.ts,
// lib/chatbot-bookings.ts y docs/plan-citas-chatbot.md.
//
// Fase B: Google Calendar u Outlook / Microsoft 365 (un botón por proveedor
// configurado en Integraciones) y el modo de reserva: solicitud (la confirma
// el negocio, por defecto) o directa (queda confirmada al momento).
//
// Mismo criterio que BookingLinkPanel: se guarda al momento, sin revisión, y
// el texto dice lo que NO hace con la misma claridad que lo que hace. La
// conexión nace apagada: el bot no la usa hasta que el negocio la enciende.
//
// Los límites de los números se repiten aquí (CALENDAR_SETTINGS_LIMITS vive en
// un lib server-only): la regla de la casa es repetirlos inline en el
// componente, no importar el lib. La validación de verdad es la de la ruta.
// =============================================================================

export type CalendarProviderKey = 'google' | 'microsoft';

export interface CalendarBookingPanelConnection {
  provider: CalendarProviderKey;
  bookingMode: 'solicitud' | 'directa';
  /** Fase C: 2 | 24 | 48, o null sin recordatorio. */
  reminderHours: number | null;
  enabled: boolean;
  calendarId: string;
  calendarName: string | null;
  defaultDurationMinutes: number;
  leadMinutes: number;
  bufferMinutes: number;
  horizonDays: number;
  status: string;
  accountEmail: string | null;
  connectedAt: string;
}

interface Props {
  clientProductId: string | null;
  oauthConfigured: Record<CalendarProviderKey, boolean>;
  connection: CalendarBookingPanelConnection | null;
  isDatabaseConfigured: boolean;
}

const LIMITS = {
  defaultDurationMinutes: { min: 5, max: 480 },
  leadMinutes: { min: 0, max: 7 * 24 * 60 },
  bufferMinutes: { min: 0, max: 240 },
  horizonDays: { min: 1, max: 60 },
} as const;

// Fase C. Los valores son REMINDER_HOURS_OPTIONS de chatbot-calendar.ts
// (server-only), repetidos aquí por la misma regla que LIMITS.
const REMINDER_CHOICES = [
  { value: 'none', label: 'No recordar' },
  { value: '2', label: '2 horas antes' },
  { value: '24', label: 'El día antes (24 horas)' },
  { value: '48', label: 'Dos días antes (48 horas)' },
] as const;

const PROVIDER_LABELS: Record<CalendarProviderKey, string> = {
  google: 'Google Calendar',
  microsoft: 'Outlook / Microsoft 365',
};

const CONNECT_ERRORS: Record<string, string> = {
  denied: 'Has cancelado la conexión. No se ha cambiado nada.',
  csrf: 'La conexión ha caducado. Vuelve a intentarlo.',
  forbidden: 'No se ha podido comprobar tu sesión. Entra de nuevo y vuelve a intentarlo.',
  not_in_plan: 'Tu tarifa no incluye la agenda.',
  not_configured: 'Esa conexión todavía no está disponible.',
  unknown_provider: 'Esa conexión no existe.',
  token_exchange_failed: 'No se ha completado la conexión. Vuelve a intentarlo.',
  missing_scopes:
    'Hacen falta todos los permisos que se piden (ver la disponibilidad y crear eventos en tu calendario). Vuelve a conectar y déjalos marcados.',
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
    bookingMode: connection?.bookingMode ?? ('solicitud' as 'solicitud' | 'directa'),
    reminderHours: connection === null ? 24 : connection.reminderHours,
  }));

  const connected = connection !== null;
  const healthy = connection?.status === 'active';
  const providerLabel = connection ? PROVIDER_LABELS[connection.provider] : '';
  const anyConfigured = oauthConfigured.google || oauthConfigured.microsoft;

  // La lista de calendarios sale del proveedor: se pide al abrir, no al pintar
  // la página, para que un proveedor lento no retrase todo el asistente.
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
            ? 'Se ha retirado el acceso a la agenda. Vuelve a conectarla antes de encenderla.'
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
        text: !form.enabled
          ? 'Guardado. La agenda está apagada: el chatbot no la usa.'
          : form.bookingMode === 'directa'
            ? 'Guardado. El chatbot ya ofrece huecos de tu agenda y reserva directamente.'
            : 'Guardado. El chatbot ya ofrece huecos de tu agenda a quien pide cita.',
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
  const connectHref = (provider: CalendarProviderKey) =>
    withChatbot(`/api/portal/chatbot/calendar/oauth/start?provider=${provider}`, clientProductId);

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
        <h3 className="text-base font-semibold text-kairikos-text">Tu agenda: Google Calendar u Outlook</h3>
        <p>
          Con la agenda conectada y encendida, cuando alguien pide cita el chatbot mira qué tienes ocupado en tu
          calendario y le ofrece hasta tres huecos libres dentro de tu horario (paso 5). Cuando elige uno, según el modo
          que elijas, lo apunta como <strong className="text-kairikos-text">solicitud</strong> (un evento provisional
          que confirmas tú) o lo <strong className="text-kairikos-text">reserva directamente</strong>, y te avisa por
          correo.
        </p>
        {/* Hasta el 04/12/2026 el primer punto de «Lo que no hace» decía que el
            chatbot no avisaba al cliente al confirmar, rechazar o cancelar. Era
            verdad en la fase A; la fase C (#467) empezó a avisar y nadie cambió
            la frase, así que llegó a producción contradiciendo al selector de
            recordatorios de más abajo. Lo que queda sin avisar es la web. */}
        <p>
          Cuando confirmas, rechazas o cancelas una cita, el chatbot se lo dice al cliente por el mismo chat por el que
          la pidió: en Telegram siempre, en WhatsApp con plantillas que Meta tiene que aprobar, y en Messenger e
          Instagram solo si te escribió en las últimas 24 horas. Desde ese mismo chat, el cliente puede cancelar su
          cita o cambiarla de día.
        </p>
        <p className="font-medium text-kairikos-text">Lo que no hace:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>En el chat de tu web no puede avisar al cliente cuando confirmas, rechazas o cancelas: ahí escríbele o llámale tú (su contacto está en la conversación).</li>
          <li>No conoce tus festivos ni tus vacaciones: bloquéalos en el propio calendario y no los ofrecerá.</li>
          <li>Solo mira cuándo estás ocupado: no lee los títulos ni los invitados de tus eventos.</li>
          <li>La lista de huecos y el aviso de que queda apuntada salen en español, aunque el cliente escriba en otro idioma.</li>
        </ul>
        {connected ? (
          <p>
            Ver, confirmar o cancelar las citas:{' '}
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
        anyConfigured ? (
          <div className="flex flex-col gap-3 sm:flex-row">
            {(['google', 'microsoft'] as const)
              .filter((p) => oauthConfigured[p])
              .map((p) => (
                <a
                  key={p}
                  className="btn-primary inline-block w-full text-center sm:w-auto"
                  href={connectHref(p)}
                  data-testid={`calendar-connect-${p}`}
                >
                  Conectar {PROVIDER_LABELS[p]}
                </a>
              ))}
          </div>
        ) : (
          <p className="rounded-xl border border-kairikos-accent/20 bg-kairikos-accent/5 p-4 text-sm text-kairikos-muted">
            Todavía no está disponible: estamos terminando la conexión con los calendarios. Mientras tanto, puedes usar el
            enlace de reservas de arriba.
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
            {providerLabel} conectado{connection.accountEmail ? ` con ${connection.accountEmail}` : ''}. Para pasarte al
            otro calendario, desconecta y conecta el nuevo.
          </p>
          {!healthy ? (
            <div className="space-y-2 rounded-xl border border-kairikos-danger/30 bg-kairikos-danger/5 p-4 text-sm">
              <p className="text-kairikos-text">
                {providerLabel} ha retirado el acceso a la agenda (o ha caducado). El chatbot ha dejado de ofrecer huecos
                hasta que la vuelvas a conectar.
              </p>
              {oauthConfigured[connection.provider] ? (
                <a className="btn-primary inline-block" href={connectHref(connection.provider)}>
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
              Donde se mira lo ocupado y donde se apuntan las citas.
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

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-kairikos-text">Cuando el cliente elige un hueco</legend>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="radio"
                name="calendar-booking-mode"
                className="mt-1"
                checked={form.bookingMode === 'solicitud'}
                onChange={() => setForm((f) => ({ ...f, bookingMode: 'solicitud' }))}
                disabled={disabled}
                data-testid="calendar-mode-solicitud"
              />
              <span>
                <span className="font-medium text-kairikos-text">Lo apunta como solicitud y la confirmo yo</span>
                <span className="block text-kairikos-muted">
                  Queda como evento provisional. El cliente sabe que está pendiente hasta que la confirmes en Citas.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="radio"
                name="calendar-booking-mode"
                className="mt-1"
                checked={form.bookingMode === 'directa'}
                onChange={() => setForm((f) => ({ ...f, bookingMode: 'directa' }))}
                disabled={disabled}
                data-testid="calendar-mode-directa"
              />
              <span>
                <span className="font-medium text-kairikos-text">Reserva directamente</span>
                <span className="block text-kairikos-muted">
                  La cita queda confirmada en tu calendario y se lo dice al cliente en el momento. Si no se puede apuntar
                  en el calendario, se queda como solicitud y te lo avisamos. Puedes cancelarla en Citas.
                </span>
              </span>
            </label>
          </fieldset>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-kairikos-text">Recordar la cita al cliente</span>
            <select
              className="input w-full"
              value={form.reminderHours === null ? 'none' : String(form.reminderHours)}
              onChange={(e) =>
                setForm((f) => ({ ...f, reminderHours: e.target.value === 'none' ? null : Number(e.target.value) }))
              }
              disabled={disabled}
              data-testid="calendar-reminderHours"
            >
              {REMINDER_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <span className="block text-xs text-kairikos-muted">
              Por el mismo chat por el que pidió la cita. Telegram siempre; WhatsApp con una plantilla que Meta tiene
              que aprobar (se pide sola al encender la agenda); Messenger e Instagram solo si te escribió en las
              últimas 24 horas. En el chat de la web no se puede: ahí avisas tú.
            </span>
          </label>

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

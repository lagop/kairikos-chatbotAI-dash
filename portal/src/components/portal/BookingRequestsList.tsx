'use client';

import { useState } from 'react';
import Link from 'next/link';

// =============================================================================
// Citas, fase A (04/12/2026) — la lista de solicitudes con sus botones. La
// decisión la valida la ruta (/api/portal/chatbot/bookings/:id), que también
// cambia el evento en el calendario; aquí solo se pinta lo que contesta.
//
// Las transiciones permitidas se repiten inline (viven en un lib server-only,
// chatbot-bookings.ts): pendiente → confirmar / rechazar; confirmada → cancelar.
//
// Fase C: después de decidir, el portal avisa a la persona por su canal
// (chatbot-booking-notices.ts). Aquí se dice si le llegó o si tiene que avisar
// el negocio, con los mismos valores de NoticeOutcome repetidos inline.
//
// Cancelar desde el chat: una cancelada dice quién la canceló (`cancelledBy`,
// sacado de la auditoría). Si la canceló la propia persona, no se enseña el
// «Avísale tú» que pudiera quedar del aviso de la confirmación: ella ya lo sabe.
//
// Cambiar de día: la nueva dice a cuál sustituye (`replaces`) y la vieja sale
// como «Cambiada de día». Al confirmar la nueva, la ruta devuelve
// `replacedBookingId` y la vieja se marca aquí sin recargar.
// =============================================================================

export interface BookingRequestRow {
  id: string;
  status: string;
  serviceName: string | null;
  customerName: string | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  channel: string | null;
  conversationId: string | null;
  hasCalendarEvent: boolean;
  noticeOutcome: string | null;
  reminderOutcome: string | null;
  /** 'customer' | 'business' | 'rescheduled' | null — ver BookingListItem. */
  cancelledBy: string | null;
  /** Cambiar de día: la cita que esta sustituye. */
  replaces: { startsAt: string; timezone: string } | null;
}

const STATUS_LABEL: Record<string, string> = {
  solicitada: 'Pendiente',
  confirmada: 'Confirmada',
  rechazada: 'Rechazada',
  cancelada: 'Cancelada',
};

function statusLabel(row: BookingRequestRow): string {
  if (row.status === 'cancelada') {
    if (row.cancelledBy === 'customer') return 'Cancelada por el cliente';
    if (row.cancelledBy === 'business') return 'Cancelada por ti';
    if (row.cancelledBy === 'rescheduled') return 'Cambiada de día';
  }
  return STATUS_LABEL[row.status] ?? row.status;
}

const CHANNEL_LABEL: Record<string, string> = {
  web: 'Chat de la web',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  messenger: 'Messenger',
  instagram: 'Instagram',
};

function when(row: { startsAt: string; timezone: string }): string {
  const opts: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' };
  try {
    return new Intl.DateTimeFormat('es-ES', { ...opts, timeZone: row.timezone }).format(new Date(row.startsAt));
  } catch {
    return new Intl.DateTimeFormat('es-ES', opts).format(new Date(row.startsAt));
  }
}

/** Qué pasó con el aviso a la persona, dicho para el negocio. null = no hay
 *  nada que decir. */
function noticeText(outcome: string | null): { kind: 'ok' | 'error'; text: string } | null {
  switch (outcome) {
    case 'sent_text':
    case 'sent_template':
      return { kind: 'ok', text: 'Se lo hemos dicho al cliente por su chat.' };
    case 'skipped_no_channel':
    case 'skipped_no_recipient':
      return { kind: 'error', text: 'Avísale tú: por este chat no se le puede escribir. Su contacto está en la conversación.' };
    case 'skipped_outside_window':
      return {
        kind: 'error',
        text: 'Avísale tú: hace más de 24 horas que no escribe, y este canal no deja mandarle mensajes hasta que vuelva a hacerlo.',
      };
    case 'skipped_template_not_approved':
      return { kind: 'error', text: 'Avísale tú: Meta aún no ha aprobado el mensaje de aviso de citas para tu WhatsApp.' };
    case 'failed':
      return { kind: 'error', text: 'Avísale tú: el mensaje al cliente no ha salido.' };
    default:
      return null;
  }
}

const REMINDER_LABEL: Record<string, string> = {
  sent_text: 'Recordatorio enviado',
  sent_template: 'Recordatorio enviado',
  skipped_no_channel: 'Sin recordatorio: chat de la web',
  skipped_no_recipient: 'Sin recordatorio: sin destinatario',
  skipped_outside_window: 'Sin recordatorio: más de 24 h sin escribir',
  skipped_template_not_approved: 'Sin recordatorio: plantilla de WhatsApp sin aprobar',
  failed: 'El recordatorio no salió',
};

type Decision = 'confirm' | 'reject' | 'cancel';

export function BookingRequestsList({ initial }: { initial: BookingRequestRow[] }) {
  const [rows, setRows] = useState(initial);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, { kind: 'ok' | 'error'; text: string }>>({});

  async function decide(row: BookingRequestRow, decision: Decision) {
    if (decision !== 'confirm' && !window.confirm(decision === 'reject' ? '¿Rechazar esta solicitud?' : '¿Cancelar esta cita?')) {
      return;
    }
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/portal/chatbot/bookings/${row.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        status?: string;
        calendarSynced?: boolean;
        customerNotice?: string | null;
        replacedBookingId?: string | null;
        error?: string;
      };
      if (!res.ok || !body.status) {
        setNotes((n) => ({
          ...n,
          [row.id]: {
            kind: 'error',
            text: body.error === 'invalid_transition' ? 'Esta solicitud ya cambió de estado. Recarga la página.' : 'No se ha podido guardar.',
          },
        }));
        return;
      }
      setRows((all) =>
        all.map((r) =>
          r.id === row.id
            ? {
                ...r,
                status: body.status!,
                noticeOutcome: body.customerNotice ?? r.noticeOutcome,
                cancelledBy: body.status === 'cancelada' ? 'business' : r.cancelledBy,
              }
            : r.id === body.replacedBookingId
              ? { ...r, status: 'cancelada', cancelledBy: 'rescheduled' }
              : r,
        ),
      );
      const notice = noticeText(body.customerNotice ?? null);
      const calendarPart = body.calendarSynced
        ? 'Hecho.'
        : 'Guardado, pero no se ha podido cambiar el evento en tu calendario: hazlo a mano.';
      setNotes((n) => ({
        ...n,
        [row.id]: {
          kind: body.calendarSynced && notice?.kind !== 'error' ? 'ok' : 'error',
          text: notice ? `${calendarPart} ${notice.text}` : calendarPart,
        },
      }));
    } catch {
      setNotes((n) => ({ ...n, [row.id]: { kind: 'error', text: 'Error de red. Inténtalo de nuevo.' } }));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <ul className="space-y-3" data-testid="booking-requests">
      {rows.map((row) => {
        const note = notes[row.id];
        const busy = busyId === row.id;
        return (
          <li key={row.id} id={row.id} className="card space-y-3">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <p className="font-semibold text-kairikos-text first-letter:uppercase">{when(row)}</p>
              <span className="text-xs font-medium uppercase tracking-wide text-kairikos-muted">
                {statusLabel(row)}
              </span>
            </div>
            <p className="text-sm text-kairikos-muted">
              {[row.serviceName, row.customerName, row.channel ? CHANNEL_LABEL[row.channel] ?? row.channel : null]
                .filter(Boolean)
                .join(' · ') || 'Sin servicio ni nombre'}
              {!row.hasCalendarEvent && row.status !== 'rechazada' && row.status !== 'cancelada' ? ' · No está en tu calendario' : ''}
              {row.status === 'confirmada' && row.reminderOutcome && REMINDER_LABEL[row.reminderOutcome]
                ? ` · ${REMINDER_LABEL[row.reminderOutcome]}`
                : ''}
            </p>
            {row.conversationId ? (
              <Link href={`/portal/conversations/${row.conversationId}`} className="text-sm text-kairikos-accent2 hover:underline">
                Ver la conversación y el contacto →
              </Link>
            ) : null}
            {row.replaces ? (
              <p className="text-sm text-kairikos-muted">
                {row.status === 'solicitada'
                  ? `Cambio de la cita del ${when(row.replaces)}. Si la confirmas, esa se cancela sola; si la rechazas, sigue en pie.`
                  : `Sustituye a la cita del ${when(row.replaces)}.`}
              </p>
            ) : null}
            {!note && row.status === 'cancelada' && row.cancelledBy === 'customer' ? (
              <p className="text-sm text-kairikos-muted">La ha cancelado la propia persona desde el chat. No tienes que avisarle.</p>
            ) : null}
            {!note && row.status === 'cancelada' && row.cancelledBy === 'rescheduled' ? (
              <p className="text-sm text-kairikos-muted">La persona la cambió a otro día desde el chat. No tienes que avisarle.</p>
            ) : null}
            {!note &&
            row.status !== 'solicitada' &&
            row.cancelledBy !== 'customer' &&
            row.cancelledBy !== 'rescheduled' &&
            noticeText(row.noticeOutcome)?.kind === 'error' ? (
              <p className="text-sm text-kairikos-danger">{noticeText(row.noticeOutcome)!.text}</p>
            ) : null}
            {note ? (
              <p role="status" className={`text-sm ${note.kind === 'ok' ? 'text-kairikos-success' : 'text-kairikos-danger'}`}>
                {note.text}
              </p>
            ) : null}
            {row.status === 'solicitada' || row.status === 'confirmada' ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                {row.status === 'solicitada' ? (
                  <>
                    <button type="button" className="btn-primary" disabled={busy} onClick={() => void decide(row, 'confirm')}>
                      Confirmar
                    </button>
                    <button type="button" className="btn-ghost" disabled={busy} onClick={() => void decide(row, 'reject')}>
                      Rechazar
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn-ghost" disabled={busy} onClick={() => void decide(row, 'cancel')}>
                    Cancelar cita
                  </button>
                )}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

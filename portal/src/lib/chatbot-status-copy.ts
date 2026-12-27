import type { OnboardingStatus } from '@/types/portal';

// =============================================================================
// La frase bajo el título de la tarjeta de estado del chatbot.
//
// La etiqueta sale del estado del chatbot y la frase salía solo de la fecha de
// puesta en marcha. Son dos columnas que el operador cambia por separado, así
// que la misma tarjeta podía decir «En configuración» y, debajo, «En producción
// desde el 3 de octubre». Manda el estado; la fecha solo se enseña cuando dice
// lo mismo.
// =============================================================================

const DATE_FMT_LONG = new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'long', year: 'numeric' });

/** Estados en los que el chatbot ya se puso en marcha alguna vez. */
const LAUNCHED: ReadonlySet<OnboardingStatus> = new Set<OnboardingStatus>(['live', 'updating', 'paused']);

export function chatbotLaunchLine(status: OnboardingStatus, goLiveDate: string | null, now: Date = new Date()): string {
  const date = goLiveDate ? new Date(goLiveDate) : null;
  const valid = date && !Number.isNaN(date.getTime()) ? date : null;
  if (LAUNCHED.has(status)) {
    if (status === 'paused') return 'Está en pausa: ahora mismo no contesta.';
    return valid ? `En producción desde el ${DATE_FMT_LONG.format(valid)}` : 'Ya está contestando a tus clientes.';
  }
  if (status === 'cancelled' || status === 'archived') return 'Este chatbot ya no está activo.';
  if (valid && valid.getTime() > now.getTime()) return `Puesta en marcha prevista para el ${DATE_FMT_LONG.format(valid)}`;
  return 'Todavía lo estamos preparando.';
}

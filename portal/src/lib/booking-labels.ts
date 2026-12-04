// =============================================================================
// Citas, fase C (04/12/2026) — las fechas de una cita en la hora del negocio,
// en español: «hoy a las 17:30», «mañana (viernes 5) a las 9:00». Salieron de
// chatbot-bookings.ts para que los avisos a la persona
// (chatbot-booking-notices.ts) digan la cita exactamente igual que la lista de
// huecos, sin importar el lib de citas entero (que a su vez los usa a ellos).
// Puras.
// =============================================================================

export interface LocalParts {
  date: string;
  hour: number;
  minute: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

export function localParts(at: Date, timezone: string): LocalParts {
  let f = partsFormatters.get(timezone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      f = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }
    partsFormatters.set(timezone, f);
  }
  const parts = f.formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour') || '0') % 24,
    minute: Number(get('minute') || '0'),
  };
}

export function spanishDate(at: Date, timezone: string, withYear = false): string {
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(withYear ? { year: 'numeric' } : {}),
  };
  try {
    return new Intl.DateTimeFormat('es-ES', { ...options, timeZone: timezone }).format(at);
  } catch {
    return new Intl.DateTimeFormat('es-ES', { ...options, timeZone: 'UTC' }).format(at);
  }
}

/** «hoy a las 17:30», «mañana (viernes 5) a las 9:00», «martes, 9 de
 *  diciembre a las 10:00». Con fecha completa a partir de pasado mañana: con
 *  dos semanas de horizonte, «el martes» no dice cuál. */
export function formatBookingSlotLabel(start: Date, now: Date, timezone: string): string {
  const slot = localParts(start, timezone);
  const time = `${slot.hour}:${String(slot.minute).padStart(2, '0')}`;
  if (slot.date === localParts(now, timezone).date) return `hoy a las ${time}`;
  // Mañana es el día local siguiente: se compara por fecha, no sumando 24 h
  // a ciegas, que el día del cambio de hora no da el día siguiente.
  const tomorrow = localParts(new Date(now.getTime() + 24 * 60 * 60_000), timezone).date;
  if (slot.date === tomorrow) {
    const dayName = spanishDate(start, timezone).split(',')[0];
    const dayNumber = Number(slot.date.slice(8, 10));
    return `mañana (${dayName} ${dayNumber}) a las ${time}`;
  }
  return `${spanishDate(start, timezone)} a las ${time}`;
}

/** La línea de «hoy» para el prompt, para que el modelo pueda traducir «el
 *  martes que viene» a una fecha: «jueves, 4 de diciembre de 2026
 *  (2026-12-04)». */
export function bookingTodayLine(now: Date, timezone: string): string {
  return `${spanishDate(now, timezone, true)} (${localParts(now, timezone).date})`;
}

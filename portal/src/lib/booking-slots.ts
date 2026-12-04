import type { BusinessHours, DayKey } from './recall-hours';

// =============================================================================
// Citas desde el chatbot, fase A — el cálculo de huecos libres
// (docs/plan-citas-chatbot.md, «El código busca los huecos»).
//
// Es la pieza del diseño que no depende de ningún proveedor: recibe el
// horario del negocio, lo que el calendario dice que está ocupado, la
// duración del servicio, la antelación mínima y el margen entre citas, y
// devuelve los huecos en los que cabe una cita entera. El adaptador de
// Google (o de Outlook, o un iCal) solo tiene que traer los intervalos
// ocupados; esto no cambia con él.
//
// Pura y sin red, a propósito: es justo lo que un LLM hace mal (husos,
// cambios de hora, solapes) y lo que el plan deja en código —«el modelo
// nunca ve el calendario ni decide si un hueco está libre»—. Todavía no la
// llama nadie: el turno del bot no cambia con este archivo.
//
// Decisiones:
//
//   • Se recorre en instantes UTC y se mira la hora LOCAL de cada uno con
//     Intl (mismo método que recall-slots.ts). Así el cambio de hora de
//     marzo y octubre sale solo: el día de 23 o 25 horas no necesita casos
//     aparte, y una franja «10:00–14:00» sigue siendo de 10 a 14 en
//     reloj de pared.
//
//   • La cita tiene que caber ENTERA en una franja del horario, no basta con
//     que empiece dentro: una limpieza de 60 min no se ofrece a las 13:30 si
//     se cierra a las 14:00.
//
//   • El margen se aplica alrededor de lo ocupado, no de la cita propuesta:
//     es «necesito 15 minutos entre una cita y la siguiente», y es lo mismo
//     dicho desde el otro lado.
//
//   • Limitación aceptada: las franjas que cruzan medianoche (que el horario
//     sí admite para avisos de recall) no se usan para citas. Ninguna
//     consulta, peluquería o taller da citas a las 00:30; si aparece una,
//     se amplía aquí.
//
//   • Festivos y cierres: no hay campo en el asistente. Se respetan si el
//     negocio los tiene bloqueados en su propio calendario, porque llegan
//     como ocupados (limitación aceptada en el plan).
// =============================================================================

export interface BusyInterval {
  start: Date;
  end: Date;
}

export interface FindSlotsInput {
  hours: BusinessHours;
  /** IANA, p. ej. 'Europe/Madrid' o 'Atlantic/Canary'. */
  timezone: string;
  /** Lo ocupado según el calendario, en instantes absolutos. Puede venir
   *  desordenado y solapado: el proveedor no garantiza nada. */
  busy: readonly BusyInterval[];
  durationMinutes: number;
  now: Date;
  /** Antelación mínima: no se ofrece nada que empiece antes de now + esto. */
  leadMinutes?: number;
  /** Margen entre citas, a cada lado de lo ocupado. */
  bufferMinutes?: number;
  /** Cada cuánto puede empezar una cita (9:00, 9:30, 10:00…). */
  granularityMinutes?: number;
  /** Hasta dónde se mira, en días desde `now`. */
  horizonDays?: number;
  /** Cuántos huecos como mucho. */
  limit?: number;
}

export const DEFAULT_LEAD_MINUTES = 120;
export const DEFAULT_BUFFER_MINUTES = 0;
export const DEFAULT_GRANULARITY_MINUTES = 30;
export const DEFAULT_HORIZON_DAYS = 14;
export const DEFAULT_SLOT_LIMIT = 20;
/** Topes de cordura: una configuración absurda no puede convertir esto en un
 *  bucle de millones de vueltas dentro de un turno de chat. */
const MAX_HORIZON_DAYS = 60;
const MIN_GRANULARITY_MINUTES = 5;
const MAX_DURATION_MINUTES = 12 * 60;

export interface Slot {
  start: Date;
  end: Date;
}

const WEEKDAY_KEY: Readonly<Record<string, DayKey>> = {
  Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat',
};

interface LocalParts {
  date: string;
  day: DayKey;
  minutes: number;
}

/** Fecha, día de la semana y minutos desde la medianoche, en el huso del
 *  negocio. Un huso inválido cae a UTC en vez de lanzar, como recall-slots. */
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

/** Crear un Intl.DateTimeFormat cuesta mucho más que usarlo, y el bucle de
 *  findAvailableSlots lo pide dos veces por vuelta: uno por huso y reutilizado. */
function formatterFor(timezone: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(timezone);
  if (!f) {
    let resolved: Intl.DateTimeFormat;
    const options: Intl.DateTimeFormatOptions = {
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    };
    try {
      resolved = new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone });
    } catch {
      resolved = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
    }
    f = resolved;
    FORMATTERS.set(timezone, f);
  }
  return f;
}

function localParts(at: Date, timezone: string): LocalParts {
  const parts = formatterFor(timezone).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    day: WEEKDAY_KEY[get('weekday')] ?? 'mon',
    minutes: (Number(get('hour') || '0') % 24) * 60 + Number(get('minute') || '0'),
  };
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
function toMinutes(value: string): number | null {
  const m = TIME_RE.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** ¿Cabe [start, end) entera, en reloj local, dentro de una franja del día? */
function fitsBusinessHours(start: Date, end: Date, hours: BusinessHours, timezone: string): boolean {
  const a = localParts(start, timezone);
  // El último minuto de la cita, no el instante de fin: una cita que acaba
  // justo a las 14:00 cabe en una franja que cierra a las 14:00.
  const b = localParts(new Date(end.getTime() - 60_000), timezone);
  if (a.date !== b.date) return false;
  const endMinutes = b.minutes + 1;
  return (hours[a.day] ?? []).some(([from, to]) => {
    const f = toMinutes(from);
    const t = toMinutes(to);
    if (f === null || t === null || t <= f) return false; // cruza medianoche: ver cabecera
    return f <= a.minutes && endMinutes <= t;
  });
}

/** Ordena, amplía con el margen y funde lo ocupado. Pura y exportada para
 *  probar los solapes sin montar un horario. */
export function mergeBusy(busy: readonly BusyInterval[], bufferMinutes = 0): BusyInterval[] {
  const pad = Math.max(0, bufferMinutes) * 60_000;
  const sorted = busy
    .filter((b) => b.start instanceof Date && b.end instanceof Date && b.end.getTime() > b.start.getTime())
    .map((b) => ({ start: b.start.getTime() - pad, end: b.end.getTime() + pad }))
    .sort((x, y) => x.start - y.start);
  const out: { start: number; end: number }[] = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else out.push({ ...b });
  }
  return out.map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
}

/** Redondea hacia arriba al siguiente múltiplo de la granularidad en reloj
 *  LOCAL (9:00, 9:30…), no en UTC: en Canarias o con un huso de media hora,
 *  redondear en UTC daría citas a las 9:15. */
function ceilToLocalGrid(at: Date, timezone: string, granularity: number): Date {
  const base = new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
  const rem = localParts(base, timezone).minutes % granularity;
  return rem === 0 ? base : new Date(base.getTime() + (granularity - rem) * 60_000);
}

/**
 * Los huecos libres, en orden cronológico. Determinista: misma entrada, misma
 * salida, que es lo que permite volver a comprobar un hueco justo antes de
 * crear el evento (paso 4 del plan) y obtener la misma respuesta.
 */
export function findAvailableSlots(input: FindSlotsInput): Slot[] {
  const duration = Math.round(input.durationMinutes);
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION_MINUTES) return [];
  const granularity = Math.max(MIN_GRANULARITY_MINUTES, Math.round(input.granularityMinutes ?? DEFAULT_GRANULARITY_MINUTES));
  const horizonDays = Math.min(MAX_HORIZON_DAYS, Math.max(0, input.horizonDays ?? DEFAULT_HORIZON_DAYS));
  const lead = Math.max(0, input.leadMinutes ?? DEFAULT_LEAD_MINUTES);
  const limit = Math.max(0, input.limit ?? DEFAULT_SLOT_LIMIT);
  if (limit === 0) return [];

  const busy = mergeBusy(input.busy, input.bufferMinutes ?? DEFAULT_BUFFER_MINUTES);
  const horizonEnd = input.now.getTime() + horizonDays * 24 * 60 * 60_000;
  const step = granularity * 60_000;
  const slots: Slot[] = [];

  let cursor = ceilToLocalGrid(new Date(input.now.getTime() + lead * 60_000), input.timezone, granularity).getTime();
  let busyIdx = 0;
  for (; cursor < horizonEnd && slots.length < limit; cursor += step) {
    const start = new Date(cursor);
    const end = new Date(cursor + duration * 60_000);
    // Lo ocupado que ya terminó antes de este hueco no vuelve a importar.
    while (busyIdx < busy.length && busy[busyIdx].end.getTime() <= cursor) busyIdx++;
    // `busy` está ordenado y fundido: basta mirar desde busyIdx hasta el
    // primero que empieza después de que acabe este hueco.
    let overlaps = false;
    for (let i = busyIdx; i < busy.length && busy[i].start.getTime() < end.getTime(); i++) {
      if (busy[i].end.getTime() > cursor) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;
    if (!fitsBusinessHours(start, end, input.hours, input.timezone)) continue;
    slots.push({ start, end });
  }
  return slots;
}

/** ¿Sigue libre este hueco? La segunda comprobación del plan (paso 4), justo
 *  antes de crear el evento, con lo ocupado recién pedido al calendario. */
export function isSlotStillFree(
  slot: Slot,
  input: Omit<FindSlotsInput, 'durationMinutes' | 'limit' | 'horizonDays' | 'granularityMinutes'>,
): boolean {
  const lead = Math.max(0, input.leadMinutes ?? DEFAULT_LEAD_MINUTES);
  if (slot.start.getTime() < input.now.getTime() + lead * 60_000) return false;
  if (!fitsBusinessHours(slot.start, slot.end, input.hours, input.timezone)) return false;
  return !mergeBusy(input.busy, input.bufferMinutes ?? DEFAULT_BUFFER_MINUTES).some(
    (b) => b.start.getTime() < slot.end.getTime() && b.end.getTime() > slot.start.getTime(),
  );
}

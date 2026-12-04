// =============================================================================
// Citas, fase A — lib/booking-slots.ts: los huecos libres, sin red.
//
// Fechas de referencia (Europe/Madrid): el 7/12/2026 es lunes y en invierno
// Madrid va a UTC+1, así que las 09:00 locales son las 08:00Z. El 28/03/2027
// cambia la hora: el lunes 29/03/2027 ya va a UTC+2.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { findAvailableSlots, isSlotStillFree, mergeBusy } from '@/lib/booking-slots';
import type { BusinessHours } from '@/lib/recall-hours';

const LABORAL: BusinessHours = {
  mon: [['09:00', '14:00'], ['16:00', '19:00']],
  tue: [['09:00', '14:00'], ['16:00', '19:00']],
  wed: [['09:00', '14:00'], ['16:00', '19:00']],
  thu: [['09:00', '14:00'], ['16:00', '19:00']],
  fri: [['09:00', '14:00'], ['16:00', '19:00']],
  sat: [],
  sun: [],
};

const TZ = 'Europe/Madrid';
const at = (iso: string) => new Date(iso);
const starts = (slots: { start: Date }[]) => slots.map((s) => s.start.toISOString());

function base(overrides: Partial<Parameters<typeof findAvailableSlots>[0]> = {}) {
  return {
    hours: LABORAL,
    timezone: TZ,
    busy: [],
    durationMinutes: 60,
    now: at('2026-12-07T07:00:00Z'), // lunes, 08:00 en Madrid
    leadMinutes: 0,
    limit: 3,
    ...overrides,
  };
}

describe('findAvailableSlots', () => {
  it('ofrece los primeros huecos del horario, en reloj local', () => {
    expect(starts(findAvailableSlots(base()))).toEqual([
      '2026-12-07T08:00:00.000Z', // 09:00
      '2026-12-07T08:30:00.000Z',
      '2026-12-07T09:00:00.000Z',
    ]);
  });

  it('la cita tiene que caber entera: con 60 min no se ofrece a las 13:30 si se cierra a las 14:00', () => {
    const slots = findAvailableSlots(base({ now: at('2026-12-07T12:00:00Z'), limit: 2 }));
    expect(starts(slots)).toEqual([
      '2026-12-07T12:00:00.000Z', // 13:00–14:00, acaba justo al cerrar
      '2026-12-07T15:00:00.000Z', // 16:00, la tarde
    ]);
    expect(slots[0].end.toISOString()).toBe('2026-12-07T13:00:00.000Z');
  });

  it('salta lo ocupado, aunque solo se solape un rato', () => {
    // Ocupado de 09:15 a 10:15 locales.
    const busy = [{ start: at('2026-12-07T08:15:00Z'), end: at('2026-12-07T09:15:00Z') }];
    const slots = findAvailableSlots(base({ busy, durationMinutes: 30, limit: 1 }));
    expect(starts(slots)).toEqual(['2026-12-07T09:30:00.000Z']); // 10:30
  });

  it('el margen se aplica alrededor de lo ocupado', () => {
    // Ocupado de 09:00 a 10:00; con 15 min de margen, nada hasta las 10:15.
    const busy = [{ start: at('2026-12-07T08:00:00Z'), end: at('2026-12-07T09:00:00Z') }];
    const sinMargen = findAvailableSlots(base({ busy, durationMinutes: 30, limit: 1 }));
    const conMargen = findAvailableSlots(base({ busy, durationMinutes: 30, bufferMinutes: 15, limit: 1 }));
    expect(starts(sinMargen)).toEqual(['2026-12-07T09:00:00.000Z']); // 10:00
    expect(starts(conMargen)).toEqual(['2026-12-07T09:30:00.000Z']); // 10:30
  });

  it('respeta la antelación mínima', () => {
    const slots = findAvailableSlots(base({ now: at('2026-12-07T08:00:00Z'), leadMinutes: 120, limit: 1 }));
    expect(starts(slots)).toEqual(['2026-12-07T10:00:00.000Z']); // 11:00
  });

  it('salta el fin de semana', () => {
    // Viernes 11/12 a las 18:30: la cita de 60 min ya no cabe; el siguiente es el lunes.
    const slots = findAvailableSlots(base({ now: at('2026-12-11T17:30:00Z'), limit: 1 }));
    expect(starts(slots)).toEqual(['2026-12-14T08:00:00.000Z']);
  });

  it('el cambio de hora no mueve el horario: tras el 28/03/2027, las 09:00 son las 07:00Z', () => {
    // Viernes 26/03 a las 19:00 (18:00Z, aún UTC+1): ya cerrado hasta el lunes.
    const slots = findAvailableSlots(base({ now: at('2027-03-26T18:00:00Z'), limit: 1 }));
    expect(starts(slots)).toEqual(['2027-03-29T07:00:00.000Z']);
  });

  it('la rejilla es la local: en un huso de media hora, las citas empiezan en punto', () => {
    const hours: BusinessHours = { ...LABORAL, mon: [['09:00', '17:00']] };
    // 03:20Z son las 08:50 en Kolkata (UTC+5:30). Redondear en UTC daría las 09:30.
    const slots = findAvailableSlots(
      base({ hours, timezone: 'Asia/Kolkata', now: at('2026-12-07T03:20:00Z'), granularityMinutes: 60, limit: 1 }),
    );
    expect(starts(slots)).toEqual(['2026-12-07T03:30:00.000Z']); // 09:00 locales
  });

  it('las franjas que cruzan medianoche no se usan para citas (limitación aceptada)', () => {
    const hours: BusinessHours = { mon: [['22:00', '02:00']], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
    expect(findAvailableSlots(base({ hours, horizonDays: 7 }))).toEqual([]);
  });

  it('nunca devuelve más del límite ni pasa del horizonte', () => {
    expect(findAvailableSlots(base({ limit: 5 }))).toHaveLength(5);
    expect(findAvailableSlots(base({ horizonDays: 0 }))).toEqual([]);
  });

  it('entradas absurdas no lanzan: devuelven nada', () => {
    expect(findAvailableSlots(base({ durationMinutes: 0 }))).toEqual([]);
    expect(findAvailableSlots(base({ durationMinutes: Number.NaN }))).toEqual([]);
    expect(findAvailableSlots(base({ durationMinutes: 24 * 60 }))).toEqual([]);
    expect(findAvailableSlots(base({ limit: 0 }))).toEqual([]);
  });

  it('un huso inválido cae a UTC en vez de lanzar', () => {
    expect(() => findAvailableSlots(base({ timezone: 'Marte/Olympus' }))).not.toThrow();
  });

  it('es determinista: misma entrada, misma salida', () => {
    const input = base({ busy: [{ start: at('2026-12-07T09:00:00Z'), end: at('2026-12-07T10:00:00Z') }], limit: 10 });
    expect(starts(findAvailableSlots(input))).toEqual(starts(findAvailableSlots(input)));
  });
});

describe('mergeBusy', () => {
  it('ordena, funde los solapes y descarta los intervalos vacíos o al revés', () => {
    const merged = mergeBusy([
      { start: at('2026-12-07T10:00:00Z'), end: at('2026-12-07T11:00:00Z') },
      { start: at('2026-12-07T09:00:00Z'), end: at('2026-12-07T10:30:00Z') },
      { start: at('2026-12-07T12:00:00Z'), end: at('2026-12-07T13:00:00Z') },
      { start: at('2026-12-07T15:00:00Z'), end: at('2026-12-07T15:00:00Z') },
      { start: at('2026-12-07T17:00:00Z'), end: at('2026-12-07T16:00:00Z') },
    ]);
    expect(merged.map((b) => [b.start.toISOString(), b.end.toISOString()])).toEqual([
      ['2026-12-07T09:00:00.000Z', '2026-12-07T11:00:00.000Z'],
      ['2026-12-07T12:00:00.000Z', '2026-12-07T13:00:00.000Z'],
    ]);
  });

  it('con margen, dos citas separadas por menos del doble del margen se funden', () => {
    const merged = mergeBusy(
      [
        { start: at('2026-12-07T09:00:00Z'), end: at('2026-12-07T10:00:00Z') },
        { start: at('2026-12-07T10:20:00Z'), end: at('2026-12-07T11:00:00Z') },
      ],
      15,
    );
    expect(merged).toHaveLength(1);
  });
});

describe('isSlotStillFree — la segunda comprobación antes de crear el evento', () => {
  const slot = { start: at('2026-12-07T09:00:00Z'), end: at('2026-12-07T10:00:00Z') }; // 10:00–11:00
  const ctx = { hours: LABORAL, timezone: TZ, now: at('2026-12-07T07:00:00Z'), leadMinutes: 0 };

  it('libre si nada lo pisa', () => {
    expect(isSlotStillFree(slot, { ...ctx, busy: [] })).toBe(true);
  });

  it('ocupado si alguien lo reservó mientras tanto', () => {
    const busy = [{ start: at('2026-12-07T09:30:00Z'), end: at('2026-12-07T10:00:00Z') }];
    expect(isSlotStillFree(slot, { ...ctx, busy })).toBe(false);
  });

  it('no, si ya cae dentro de la antelación mínima', () => {
    expect(isSlotStillFree(slot, { ...ctx, busy: [], now: at('2026-12-07T08:30:00Z'), leadMinutes: 60 })).toBe(false);
  });

  it('no, si ya no cabe en el horario (el negocio lo cambió)', () => {
    const hours: BusinessHours = { ...LABORAL, mon: [['09:00', '10:30']] };
    expect(isSlotStillFree(slot, { ...ctx, hours, busy: [] })).toBe(false);
  });
});

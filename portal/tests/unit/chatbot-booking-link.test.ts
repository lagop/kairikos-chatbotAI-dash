// =============================================================================
// Citas, fase 0 (04/12/2026) — lib/chatbot-booking-link.ts.
//
// La validación del enlace que pega el negocio, el permiso por tarifa
// (Product.features.bookingLink, cerrado por defecto), el texto que llega a la
// persona y la lectura del turno, que nunca puede tumbar al bot.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock('@/lib/observability', () => ({
  logError: (...a: unknown[]) => mockState.logError(...a),
}));

import {
  normalizeBookingLink,
  isBookingLinkInPlan,
  withBookingLink,
  loadBookingLinkForBot,
  getBookingLinkSettings,
  saveBookingLink,
  MAX_BOOKING_LINK_CHARS,
} from '@/lib/chatbot-booking-link';

beforeEach(() => {
  mockState.logError.mockReset();
});

describe('normalizeBookingLink', () => {
  it('acepta los enlaces reales de las herramientas de reservas', () => {
    for (const url of [
      'https://calendly.com/clinica-orly/primera-visita',
      'https://cal.com/clinica-orly',
      'https://www.doctoralia.es/maria-perez/dentista/madrid',
    ]) {
      expect(normalizeBookingLink(url)).toEqual({ ok: true, url });
    }
  });

  it('quita espacios alrededor y completa https:// si no trae esquema', () => {
    expect(normalizeBookingLink('  calendly.com/clinica  ')).toEqual({ ok: true, url: 'https://calendly.com/clinica' });
  });

  it('solo https: rechaza javascript:, data:, http: y ftp:', () => {
    expect(normalizeBookingLink('javascript:alert(1)')).toEqual({ ok: false, error: 'not_https' });
    expect(normalizeBookingLink('JavaScript:alert(1)')).toEqual({ ok: false, error: 'not_https' });
    expect(normalizeBookingLink('data:text/html,hola')).toEqual({ ok: false, error: 'not_https' });
    expect(normalizeBookingLink('http://calendly.com/clinica')).toEqual({ ok: false, error: 'not_https' });
    // La trampa de completar el esquema: no puede acabar en https://ftp//…
    expect(normalizeBookingLink('ftp://archivos.example/reservas')).toEqual({ ok: false, error: 'not_https' });
  });

  it('rechaza vacío, demasiado largo, espacios dentro y URLs sin host público', () => {
    expect(normalizeBookingLink('   ')).toEqual({ ok: false, error: 'empty' });
    expect(normalizeBookingLink(`https://cal.com/${'a'.repeat(MAX_BOOKING_LINK_CHARS)}`)).toEqual({ ok: false, error: 'too_long' });
    expect(normalizeBookingLink('https://cal.com/mi clinica')).toEqual({ ok: false, error: 'invalid_url' });
    expect(normalizeBookingLink('//cal.com/clinica')).toEqual({ ok: false, error: 'invalid_url' });
    expect(normalizeBookingLink('https://localhost/reservas')).toEqual({ ok: false, error: 'host_not_allowed' });
    expect(normalizeBookingLink('https://192.168.1.10/reservas')).toEqual({ ok: false, error: 'host_not_allowed' });
    expect(normalizeBookingLink('https://reservas/')).toEqual({ ok: false, error: 'host_not_allowed' });
  });

  it('rechaza usuario y contraseña en la URL', () => {
    expect(normalizeBookingLink('https://yo:secreto@cal.com/clinica')).toEqual({ ok: false, error: 'has_credentials' });
  });
});

describe('isBookingLinkInPlan', () => {
  it('cierra por defecto: solo `bookingLink: true` literal cuenta', () => {
    expect(isBookingLinkInPlan({ channels: ['web'], bookingLink: true })).toBe(true);
    expect(isBookingLinkInPlan({ channels: ['web'] })).toBe(false);
    expect(isBookingLinkInPlan({ bookingLink: 'true' })).toBe(false);
    expect(isBookingLinkInPlan({ bookingLink: 1 })).toBe(false);
    expect(isBookingLinkInPlan(null)).toBe(false);
    expect(isBookingLinkInPlan([])).toBe(false);
  });
});

describe('withBookingLink', () => {
  const LINK = 'https://cal.com/clinica';

  it('pega el enlace en su propia línea, al final', () => {
    expect(withBookingLink('Puedes reservar en el enlace de abajo.', LINK)).toBe(`Puedes reservar en el enlace de abajo.\n\n${LINK}`);
  });

  it('si el modelo lo copió pese a la regla, no sale dos veces', () => {
    expect(withBookingLink(`Reserva aquí: ${LINK}\n\n¡Te esperamos!`, LINK)).toBe(`Reserva aquí:\n\n¡Te esperamos!\n\n${LINK}`);
  });

  it('una respuesta vacía queda en el enlace solo', () => {
    expect(withBookingLink('', LINK)).toBe(LINK);
  });
});

function prismaWith(row: unknown, opts: { throws?: boolean } = {}) {
  return {
    chatbotBookingLink: {
      findUnique: vi.fn(async () => {
        if (opts.throws) throw new Error('relation "chatbot_booking_link" does not exist');
        return row;
      }),
    },
  } as never;
}

const PREMIUM_ACTIVE = { status: 'active', product: { code: 'chatbot', features: { channels: ['web'], bookingLink: true } } };

describe('loadBookingLinkForBot', () => {
  it('devuelve el enlace si hay uno, la contratación está activa y la tarifa lo incluye', async () => {
    const prisma = prismaWith({ url: 'https://cal.com/clinica', clientProduct: PREMIUM_ACTIVE });
    expect(await loadBookingLinkForBot(prisma, 'cp1')).toBe('https://cal.com/clinica');
  });

  it('sin enlace guardado, o quitado (url NULL), nada', async () => {
    expect(await loadBookingLinkForBot(prismaWith(null), 'cp1')).toBeNull();
    expect(await loadBookingLinkForBot(prismaWith({ url: null, clientProduct: PREMIUM_ACTIVE }), 'cp1')).toBeNull();
  });

  it('la tarifa manda: con un enlace guardado pero sin el permiso, no se ofrece', async () => {
    const pro = { status: 'active', product: { code: 'chatbot', features: { channels: ['web', 'whatsapp'] } } };
    expect(await loadBookingLinkForBot(prismaWith({ url: 'https://cal.com/clinica', clientProduct: pro }), 'cp1')).toBeNull();
  });

  it('una contratación cancelada no ofrece enlace', async () => {
    const cancelled = { ...PREMIUM_ACTIVE, status: 'cancelled' };
    expect(await loadBookingLinkForBot(prismaWith({ url: 'https://cal.com/clinica', clientProduct: cancelled }), 'cp1')).toBeNull();
  });

  it('un enlace viejo que ya no pasa la validación deja de ofrecerse', async () => {
    const prisma = prismaWith({ url: 'http://cal.com/clinica', clientProduct: PREMIUM_ACTIVE });
    expect(await loadBookingLinkForBot(prisma, 'cp1')).toBeNull();
  });

  it('nunca lanza: con la consulta caída (p. ej. sin la migración) devuelve null y avisa', async () => {
    expect(await loadBookingLinkForBot(prismaWith(null, { throws: true }), 'cp1')).toBeNull();
    expect(mockState.logError).toHaveBeenCalledWith('chatbot_booking_link.load_failed', expect.any(Error), { clientProductId: 'cp1' }, 'warn');
  });
});

describe('getBookingLinkSettings', () => {
  it('dice si la tarifa lo incluye y qué enlace hay', async () => {
    const prisma = {
      clientProduct: { findUnique: vi.fn(async () => PREMIUM_ACTIVE) },
      chatbotBookingLink: { findUnique: vi.fn(async () => ({ url: 'https://cal.com/clinica' })) },
    } as never;
    expect(await getBookingLinkSettings(prisma, 'cp1')).toEqual({ allowed: true, url: 'https://cal.com/clinica' });
  });

  it('nunca lanza: si falla, el asistente se pinta como siempre', async () => {
    const prisma = {
      clientProduct: { findUnique: vi.fn(async () => PREMIUM_ACTIVE) },
      chatbotBookingLink: { findUnique: vi.fn(async () => { throw new Error('boom'); }) },
    } as never;
    expect(await getBookingLinkSettings(prisma, 'cp1')).toEqual({ allowed: false, url: null });
  });
});

describe('saveBookingLink', () => {
  function makeDb(existing: { id: string; url: string | null } | null) {
    const audits: unknown[] = [];
    const tx = {
      chatbotBookingLink: {
        findUnique: vi.fn(async () => existing),
        create: vi.fn(async () => ({ id: 'bl_new' })),
        update: vi.fn(async () => ({ id: existing?.id })),
      },
      chatbotBookingLinkAudit: { create: vi.fn(async ({ data }: { data: unknown }) => audits.push(data)) },
    };
    const prisma = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as never;
    return { prisma, tx, audits };
  }
  const INPUT = { clientId: 'c1', clientProductId: 'cp1', actorId: 'client:c1' };

  it('crea la fila y deja rastro de quién y qué', async () => {
    const { prisma, tx, audits } = makeDb(null);
    expect(await saveBookingLink(prisma, { ...INPUT, url: 'https://cal.com/clinica' })).toEqual({ changed: true });
    expect(tx.chatbotBookingLink.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { clientProductId: 'cp1', clientId: 'c1', url: 'https://cal.com/clinica' } }),
    );
    expect(audits).toEqual([
      { bookingLinkId: 'bl_new', clientId: 'c1', action: 'set', before: null, after: 'https://cal.com/clinica', actorId: 'client:c1' },
    ]);
  });

  it('quitarlo pone url a NULL sin borrar la fila (la auditoría cuelga de ella)', async () => {
    const { prisma, tx, audits } = makeDb({ id: 'bl1', url: 'https://cal.com/clinica' });
    await saveBookingLink(prisma, { ...INPUT, url: null });
    expect(tx.chatbotBookingLink.update).toHaveBeenCalledWith(expect.objectContaining({ data: { url: null } }));
    expect(audits).toEqual([expect.objectContaining({ action: 'cleared', before: 'https://cal.com/clinica', after: null })]);
  });

  it('guardar lo mismo otra vez no escribe nada', async () => {
    const { prisma, tx, audits } = makeDb({ id: 'bl1', url: 'https://cal.com/clinica' });
    expect(await saveBookingLink(prisma, { ...INPUT, url: 'https://cal.com/clinica' })).toEqual({ changed: false });
    expect(tx.chatbotBookingLink.update).not.toHaveBeenCalled();
    expect(audits).toEqual([]);
  });
});

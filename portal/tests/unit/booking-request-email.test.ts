// =============================================================================
// Citas, fase A — el aviso al negocio de una solicitud nueva. Qué dice (que
// NO está confirmada, que el chatbot no avisa a la persona, y si el evento
// llegó a Google) y que degrada sin clave ni destinatario.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildBookingRequestEmail, sendBookingRequestEmail } from '@/lib/booking-request-email';

const VARS = {
  businessName: 'Clínica <Orly>',
  label: 'martes, 9 de diciembre a las 10:00',
  service: 'Limpieza',
  customerName: 'Ana',
  channel: 'whatsapp',
  conversationId: 'conv_1',
  calendarEventCreated: true,
};

afterEach(() => vi.unstubAllEnvs());

describe('buildBookingRequestEmail', () => {
  it('cuándo, qué, quién, por dónde y los dos enlaces', () => {
    const { subject, text, html } = buildBookingRequestEmail(VARS);
    expect(subject).toBe('Nueva solicitud de cita: martes, 9 de diciembre a las 10:00');
    expect(text).toContain('solicitud de cita de Ana por WhatsApp: martes, 9 de diciembre a las 10:00 (Limpieza)');
    expect(text).toContain('/portal/citas');
    expect(text).toContain('/portal/conversations/conv_1');
    expect(text).toContain('evento provisional');
    expect(text).toContain('El chatbot NO le avisa');
    // El nombre del negocio va escapado en el HTML.
    expect(html).toContain('Clínica &lt;Orly&gt;');
    expect(html).not.toContain('<Orly>');
  });

  it('si el calendario no aceptó el evento, pide apuntarla a mano', () => {
    const { text } = buildBookingRequestEmail({ ...VARS, calendarEventCreated: false, customerName: null, service: null });
    expect(text).toContain('no se pudo apuntar en tu calendario');
    expect(text).toContain('solicitud de cita por WhatsApp: martes, 9 de diciembre a las 10:00.');
  });
});

describe('sendBookingRequestEmail', () => {
  it('sin destinatario o sin clave, se salta sin fallar', async () => {
    expect(await sendBookingRequestEmail({ ...VARS, to: '' })).toEqual({
      ok: true, skipped: true, messageId: null, reason: 'no_recipient',
    });
    vi.stubEnv('RESEND_API_KEY', '');
    expect(await sendBookingRequestEmail({ ...VARS, to: 'duena@clinica.example' })).toEqual({
      ok: true, skipped: true, messageId: null, reason: 'no_api_key',
    });
  });
});

describe('fase B — reserva directa', () => {
  it('confirmada: es un aviso, no una petición, y recuerda que no avisa si se cancela', () => {
    const { subject, text } = buildBookingRequestEmail({ ...VARS, confirmed: true });
    expect(subject).toBe('Nueva cita confirmada: martes, 9 de diciembre a las 10:00');
    expect(text).toContain('Ya está confirmada.');
    expect(text).toContain('Ya está en tu calendario');
    expect(text).toContain('NO le avisa si la cancelas');
    expect(text).toContain('Ver o cancelar:');
    expect(text).not.toContain('Confirmar o rechazar');
  });

  it('directa que se quedó en solicitud: explica por qué hay que confirmarla', () => {
    const { subject, text } = buildBookingRequestEmail({ ...VARS, calendarEventCreated: false, directModeFellBack: true });
    expect(subject).toBe('Nueva solicitud de cita: martes, 9 de diciembre a las 10:00');
    expect(text).toContain('Tienes activada la reserva directa, pero no se pudo apuntar en tu calendario');
    expect(text).toContain('Confirmar o rechazar:');
  });
});

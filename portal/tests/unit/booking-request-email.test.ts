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
  omitPersonalData: false,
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
    // Fase C: el chatbot avisa a la persona por su chat cuando puede.
    expect(text).toContain('el chatbot se lo dice por su chat si el canal lo permite');
    expect(text).not.toContain('NO le avisa');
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

describe('la persona cancela desde el chat', () => {
  const CANCELLED = { ...VARS, cancelledByCustomer: true, calendarEventDeleted: true };

  it('dice quién canceló, cuándo era y que el evento ya no está', () => {
    const { subject, text, html } = buildBookingRequestEmail(CANCELLED);
    expect(subject).toBe('Cita cancelada por el cliente: martes, 9 de diciembre a las 10:00');
    expect(text).toContain('Se ha cancelado desde WhatsApp la cita de Ana: martes, 9 de diciembre a las 10:00 (Limpieza).');
    expect(text).toContain('La hemos quitado de tu calendario.');
    expect(text).toContain('No tienes que hacer nada más.');
    expect(text).toContain('Ver tus citas:');
    expect(html).toContain('Clínica &lt;Orly&gt;');
  });

  it('si el evento no se pudo quitar, pide borrarlo a mano', () => {
    const { text } = buildBookingRequestEmail({ ...CANCELLED, calendarEventDeleted: false });
    expect(text).toContain('no se ha podido quitar de tu calendario. Bórrala a mano.');
    expect(text).toContain('el chatbot no ofrecerá ese hueco');
  });

  it('sin evento ni conversación: nada que borrar y sin enlace roto', () => {
    const { text, html } = buildBookingRequestEmail({ ...CANCELLED, calendarEventCreated: false, conversationId: '' });
    expect(text).toContain('No estaba en tu calendario.');
    expect(text).not.toContain('/portal/conversations/');
    expect(html).not.toContain('Ver la conversación');
  });
});

describe('fase B — reserva directa', () => {
  it('confirmada: es un aviso, no una petición', () => {
    const { subject, text } = buildBookingRequestEmail({ ...VARS, confirmed: true });
    expect(subject).toBe('Nueva cita confirmada: martes, 9 de diciembre a las 10:00');
    expect(text).toContain('Ya está confirmada.');
    expect(text).toContain('Ya está en tu calendario');
    expect(text).toContain('Si la cancelas, el chatbot se lo dice por su chat');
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

describe('la persona cambia su cita de día', () => {
  const FROM = 'lunes, 8 de diciembre a las 10:00';

  it('en solicitud: de X a Y, y qué pasa al confirmar o rechazar', () => {
    const { subject, text } = buildBookingRequestEmail({ ...VARS, rescheduleFrom: FROM });
    expect(subject).toBe('Solicitud de cambio de cita: martes, 9 de diciembre a las 10:00');
    expect(text).toContain(`una solicitud para cambiar la cita de Ana de ${FROM} a martes, 9 de diciembre a las 10:00 (Limpieza).`);
    expect(text).toContain(`Si la confirmas, la de ${FROM} se cancela sola; si la rechazas, sigue en pie.`);
    expect(text).toContain('Confirmar o rechazar:');
  });

  it('ya confirmada: la anterior se quitó del calendario, o hay que borrarla a mano', () => {
    const ok = buildBookingRequestEmail({ ...VARS, rescheduleFrom: FROM, confirmed: true, replacedCalendar: 'deleted' });
    expect(ok.subject).toBe('Cita cambiada: martes, 9 de diciembre a las 10:00');
    expect(ok.text).toContain('La nueva ya está confirmada.');
    expect(ok.text).toContain('La nueva ya está en tu calendario y la anterior se ha quitado.');
    const mal = buildBookingRequestEmail({ ...VARS, rescheduleFrom: FROM, confirmed: true, replacedCalendar: 'failed' });
    expect(mal.text).toContain('la anterior no se ha podido quitar; bórrala a mano.');
  });

  it('sin rescheduleFrom, el correo de cita nueva no cambia', () => {
    expect(buildBookingRequestEmail(VARS).subject).toBe('Nueva solicitud de cita: martes, 9 de diciembre a las 10:00');
  });
});

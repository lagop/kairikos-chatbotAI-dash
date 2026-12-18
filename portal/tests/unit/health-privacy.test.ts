// =============================================================================
// Los avisos por correo a un negocio de salud no llevan datos de la persona
// (src/lib/health-privacy.ts). Aquí se comprueban las dos mitades: quién
// cuenta como salud —y que la duda cae del lado de no enviar datos— y que
// ninguno de los seis correos deja escapar un dato, ni en el asunto.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

const logError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/observability', () => ({ logError: (...a: unknown[]) => logError(...a) }));

import { isHealthProfile, omitPersonalDataInEmails } from '@/lib/health-privacy';
import { buildNewLeadEmail, buildStaleLeadEmail } from '@/lib/leads-email';
import { buildHandoffAlertEmail, buildWidgetContactEmail } from '@/lib/handoff-alert-email';
import { buildConversationDigestEmail } from '@/lib/conversation-digest-email';
import { buildBookingRequestEmail } from '@/lib/booking-request-email';

describe('isHealthProfile', () => {
  it('el sector «clinica» siempre', () => {
    expect(isHealthProfile({ vertical: 'clinica', nombre_comercial: 'Alisio' })).toBe(true);
  });

  it.each(['Fisioterapia Norte', 'Fisio Vegueta', 'Psicóloga Ana Ruiz', 'Podología Sur', 'Medicina Estética Luz', 'Dental Orly', 'Centro Médico Mar'])(
    'con otro sector, por el nombre: %s',
    (name) => expect(isHealthProfile({ vertical: 'otro', nombre_comercial: name })).toBe(true),
  );

  it.each([
    ['otro', 'Sombra Buena · Hotel de campo y villas'],
    ['otro', 'Kairikos'],
    ['otro', 'Peluquería y estética Aurora'],
    ['inmobiliaria', 'Alféizar · Inmobiliaria'],
    ['abogado', 'Accidentes y Seguros Abogados'],
    ['gestoria', 'Gestoría Mediterránea'],
  ])('no lo es: %s, %s', (vertical, name) => {
    expect(isHealthProfile({ vertical, nombre_comercial: name })).toBe(false);
  });

  it.each([null, undefined, [], 'x', {}, { vertical: '' }, { nombre_comercial: 'Taller' }])('sin sector conocido, se trata como salud: %j', (payload) => {
    expect(isHealthProfile(payload)).toBe(true);
  });
});

describe('omitPersonalDataInEmails', () => {
  const findMany = vi.fn();
  const prisma = { chatbotConfigStep: { findMany } } as unknown as Parameters<typeof omitPersonalDataInEmails>[0];
  const HOTEL = { payload: { vertical: 'otro', nombre_comercial: 'Hotel Mar' } };
  const CLINICA = { payload: { vertical: 'clinica', nombre_comercial: 'Orly' } };

  beforeEach(() => {
    findMany.mockReset();
    logError.mockReset();
  });

  it('mira solo el paso 1 aprobado de ese cliente', async () => {
    findMany.mockResolvedValue([HOTEL]);
    expect(await omitPersonalDataInEmails(prisma, 'c1')).toBe(false);
    expect(findMany.mock.calls[0][0].where).toEqual({ clientId: 'c1', productCode: 'chatbot', stepKey: '1', activeForBot: true });
  });

  it('con varios chatbots, basta uno de salud', async () => {
    findMany.mockResolvedValue([HOTEL, CLINICA]);
    expect(await omitPersonalDataInEmails(prisma, 'c1')).toBe(true);
  });

  it('sin paso 1 aprobado, sin datos', async () => {
    findMany.mockResolvedValue([]);
    expect(await omitPersonalDataInEmails(prisma, 'c1')).toBe(true);
  });

  it('si la consulta falla no lanza: sin datos, y queda en el log', async () => {
    findMany.mockRejectedValue(new Error('db caída'));
    expect(await omitPersonalDataInEmails(prisma, 'c1')).toBe(true);
    expect(logError).toHaveBeenCalledTimes(1);
  });
});

describe('los correos de un negocio de salud', () => {
  const SECRETS = ['Marta', '+34600111222', 'marta@example.com', 'encías', 'embarazada', 'Endodoncia', '91'];
  const businessName = 'Clínica Orly';
  const booking = {
    businessName, label: 'martes, 9 de diciembre a las 10:00', service: 'Endodoncia', customerName: 'Marta',
    channel: 'web', conversationId: 'conv_1', calendarEventCreated: true, omitPersonalData: true,
  };
  const lead = {
    businessName, contactName: 'Marta', contactPhone: '+34600111222', contactEmail: 'marta@example.com',
    summary: 'Le sangran las encías', score: 91, scoreReason: 'Está embarazada', channel: 'web', leadId: 'lead_x', omitPersonalData: true,
  };
  const widget = {
    businessName, conversationId: 'conv_1', visitorName: 'Marta', contact: '+34600111222',
    lastMessage: 'Me sangran las encías', omitPersonalData: true,
  };

  const MAILS: Array<[string, { subject: string; text: string; html: string }, string]> = [
    ['solicitud nueva', buildNewLeadEmail(lead), '/portal/leads#solicitud-lead_x'],
    ['solicitudes paradas', buildStaleLeadEmail({
      businessName, omitPersonalData: true,
      leads: [{ description: 'Marta (prioridad 91)', status: 'nuevo', days: 3, thresholdDays: 2 }],
    }), '/portal/leads'],
    ['derivación', buildHandoffAlertEmail({
      businessName, conversationId: 'conv_1', channel: 'whatsapp', lastMessage: 'Me sangran las encías', reason: 'Está embarazada', omitPersonalData: true,
    }), '/portal/conversations/conv_1'],
    ['contacto del widget', buildWidgetContactEmail(widget), '/portal/conversations/conv_1'],
    ['resumen', buildConversationDigestEmail({
      businessName, totalConversations: 4, escalatedCount: 1, summaryText: 'Marta preguntó por sus encías', highlights: ['Llamar a +34600111222'], omitPersonalData: true,
    }), '/portal/conversations'],
    ['cita nueva', buildBookingRequestEmail(booking), '/portal/citas'],
    ['cita cancelada', buildBookingRequestEmail({ ...booking, cancelledByCustomer: true, calendarEventDeleted: true }), '/portal/citas'],
    ['cita cambiada', buildBookingRequestEmail({ ...booking, rescheduleFrom: 'lunes, 8 de diciembre a las 10:00' }), '/portal/citas'],
  ];

  it.each(MAILS)('%s: ningún dato en asunto, texto ni HTML, y el enlace sí', (_name, mail, link) => {
    for (const part of [mail.subject, mail.text, mail.html]) {
      for (const secret of SECRETS) expect(part).not.toContain(secret);
    }
    expect(mail.text).toContain(link);
    expect(mail.html).toContain(link);
  });

  it('la cita conserva el día y la hora, que solos no dicen de quién es', () => {
    expect(buildBookingRequestEmail(booking).subject).toContain('martes, 9 de diciembre a las 10:00');
  });

  it('el resumen conserva los recuentos', () => {
    expect(MAILS[4][1].text).toContain('Conversaciones: 4. Derivadas a una persona: 1.');
  });
});

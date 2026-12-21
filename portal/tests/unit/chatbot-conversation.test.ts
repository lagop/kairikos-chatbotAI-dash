// =============================================================================
// Fase 1.2 — unit tests para src/lib/chatbot-conversation.ts.
//
// Lo importante aquí no es la respuesta del modelo (eso se prueba en
// chatbot-reply-ai.test.ts) sino qué queda escrito: los dos turnos una sola
// vez, el del cliente también cuando la IA falla, y la derivación reflejada
// en el `outcome` de la conversación.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  buildChatbotContext: vi.fn(),
  generateBotReply: vi.fn(),
  retrieveKnowledge: vi.fn(),
  consumeMessageAllowance: vi.fn(),
  clientFindUnique: vi.fn(),
  sendHandoffAlertEmail: vi.fn(),
  loadBookingLinkForBot: vi.fn(),
  loadCalendarForBot: vi.fn(),
  offerCalendarSlots: vi.fn(),
  requestCalendarBooking: vi.fn(),
  offerCancellation: vi.fn(),
  cancelBookingFromChat: vi.fn(),
  offerReschedule: vi.fn(),
  offerSlotsToReplace: vi.fn(),
  resolveReplacement: vi.fn(),
}));

// El aviso de "tienes a alguien esperando". Aquí interesa CUÁNDO se manda,
// no qué dice (eso está en handoff-alert-email.test.ts).
vi.mock('@/lib/handoff-alert-email', () => ({
  sendHandoffAlertEmail: (...a: unknown[]) => mockState.sendHandoffAlertEmail(...a),
}));

vi.mock('@/lib/chatbot-config', () => ({
  buildChatbotContext: (...a: unknown[]) => mockState.buildChatbotContext(...a),
}));

vi.mock('@/lib/chatbot-reply-ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-reply-ai')>()),
  generateBotReply: (...a: unknown[]) => mockState.generateBotReply(...a),
}));

// Fase 3 — la base de conocimiento se consulta en cada turno. Aquí se
// mockea para que estos tests sigan siendo sobre qué queda escrito, no
// sobre la recuperación (que tiene los suyos en chatbot-knowledge.test.ts).
vi.mock('@/lib/chatbot-knowledge', () => ({
  retrieveKnowledge: (...a: unknown[]) => mockState.retrieveKnowledge(...a),
}));

// El tope de mensajes del mes. Por defecto deja pasar: estos tests son sobre
// qué queda escrito, no sobre el tope (que tiene los suyos en
// chatbot-usage.test.ts).
vi.mock('@/lib/chatbot-usage', () => ({
  consumeMessageAllowance: (...a: unknown[]) => mockState.consumeMessageAllowance(...a),
}));

// Citas, fase 0 — la lectura del enlace se mockea (por defecto, sin enlace:
// el caso de todos los chatbots de hoy); withBookingLink es la real, porque lo
// que se prueba es el texto que llega a la persona.
vi.mock('@/lib/chatbot-booking-link', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-booking-link')>()),
  loadBookingLinkForBot: (...a: unknown[]) => mockState.loadBookingLinkForBot(...a),
}));

// Citas, fase A — la agenda. Por defecto, sin agenda (el caso de todos los
// chatbots de hoy). Las funciones que hablan con Google se mockean; el resto
// de chatbot-bookings.ts es el real (textos, oferta guardada, servicios).
vi.mock('@/lib/chatbot-calendar', () => ({
  loadCalendarForBot: (...a: unknown[]) => mockState.loadCalendarForBot(...a),
}));
vi.mock('@/lib/chatbot-bookings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-bookings')>()),
  offerCalendarSlots: (...a: unknown[]) => mockState.offerCalendarSlots(...a),
  requestCalendarBooking: (...a: unknown[]) => mockState.requestCalendarBooking(...a),
}));

// Cancelación desde el chat — sus reglas están en chatbot-booking-cancel.test.ts;
// aquí, cuándo se pide cada paso y qué queda en el turno. cancelScopeFor y
// findLatestCancelOffer son los de verdad.
vi.mock('@/lib/chatbot-booking-cancel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chatbot-booking-cancel')>()),
  offerCancellation: (...a: unknown[]) => mockState.offerCancellation(...a),
  cancelBookingFromChat: (...a: unknown[]) => mockState.cancelBookingFromChat(...a),
}));

// Cambiar de día — sus reglas están en chatbot-booking-reschedule.test.ts;
// aquí, cuándo se pide y qué viaja a la reserva.
vi.mock('@/lib/chatbot-booking-reschedule', () => ({
  offerReschedule: (...a: unknown[]) => mockState.offerReschedule(...a),
  offerSlotsToReplace: (...a: unknown[]) => mockState.offerSlotsToReplace(...a),
  resolveReplacement: (...a: unknown[]) => mockState.resolveReplacement(...a),
}));

import { replyToIncomingMessage, readTranscriptTurns, dropDanglingRetry, ReservedSessionIdError, calendarTurnContext, containsWholeUrl } from '@/lib/chatbot-conversation';
import { isReservedSessionId } from '@/lib/conversation-session-id';
import { sealJson, isSealed, openJson } from '@/lib/personal-text-crypto';

const prismaMock = {
  chatbotConversation: {
    findUnique: (...a: unknown[]) => mockState.findUnique(...a),
    findFirst: (...a: unknown[]) => mockState.findFirst(...a),
    create: (...a: unknown[]) => mockState.create(...a),
    update: (...a: unknown[]) => mockState.update(...a),
  },
  chatbotClient: {
    findUnique: (...a: unknown[]) => mockState.clientFindUnique(...a),
  },
} as unknown as Parameters<typeof replyToIncomingMessage>[0];

const NOW = new Date('2026-09-07T10:00:00Z');

const BASE = {
  clientId: 'c1',
  tenantId: 't1',
  channel: 'whatsapp',
  key: { kind: 'inactivity' as const, sessionPrefix: 'whatsapp-34600-' },
  message: 'quiero pedir cita',
  now: NOW,
  // El camino de siempre, por cliente: correcto con un solo chatbot. Los
  // casos del camino por chatbot están al final del archivo.
  instance: null,
};

function transcriptOf(call: { data: { transcript: unknown } }) {
  return call.data.transcript as Array<{ role: string; content: string }>;
}

beforeEach(() => {
  mockState.findUnique.mockReset().mockResolvedValue(null);
  mockState.findFirst.mockReset().mockResolvedValue(null);
  mockState.create.mockReset().mockResolvedValue({ id: 'conv_new' });
  mockState.update.mockReset().mockResolvedValue({ id: 'conv_existing' });
  mockState.consumeMessageAllowance.mockReset().mockResolvedValue({ allowed: true, used: 1, cap: 2000 });
  mockState.buildChatbotContext.mockReset().mockResolvedValue({
    businessName: 'Clínica Orly',
    welcomeMessage: 'Hola',
    farewellMessage: null,
    suggestedPrompts: [],
    config: { configVersion: 'v1', tier: 'pro' },
  });
  mockState.retrieveKnowledge.mockReset().mockResolvedValue([]);
  mockState.generateBotReply.mockReset().mockResolvedValue({
    ok: true, reply: 'Claro, ¿qué día te viene bien?', escalate: false, escalateReason: null,
  });
  mockState.clientFindUnique.mockReset().mockResolvedValue({ email: 'duena@clinica.example' });
  mockState.sendHandoffAlertEmail.mockReset().mockResolvedValue({ ok: true, messageId: 'msg_1' });
  mockState.loadBookingLinkForBot.mockReset().mockResolvedValue(null);
  mockState.loadCalendarForBot.mockReset().mockResolvedValue(null);
  mockState.offerCalendarSlots.mockReset();
  mockState.requestCalendarBooking.mockReset();
  mockState.offerCancellation.mockReset();
  mockState.cancelBookingFromChat.mockReset();
  mockState.offerReschedule.mockReset();
  mockState.offerSlotsToReplace.mockReset();
  mockState.resolveReplacement.mockReset().mockResolvedValue(null);
});

describe('readTranscriptTurns', () => {
  it('lee los turnos válidos e ignora la basura', () => {
    expect(readTranscriptTurns([
      { role: 'user', content: 'hola', at: 'x' },
      { role: 'system', content: 'no cuenta' },
      { role: 'assistant', content: 'buenas' },
      'suelto',
      { role: 'user' },
    ] as never)).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'assistant', content: 'buenas' },
    ]);
  });

  it('tolera un transcript nulo o que no sea lista', () => {
    expect(readTranscriptTurns(null)).toEqual([]);
    expect(readTranscriptTurns({ foo: 1 } as never)).toEqual([]);
  });
});

describe('replyToIncomingMessage — qué queda escrito', () => {
  it('escribe los dos turnos, en orden, en una sola operación', async () => {
    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(result).toMatchObject({ ok: true, conversationId: 'conv_new', reply: 'Claro, ¿qué día te viene bien?' });
    expect(mockState.create).toHaveBeenCalledTimes(1);
    expect(mockState.update).not.toHaveBeenCalled();

    const transcript = transcriptOf(mockState.create.mock.calls[0][0]);
    expect(transcript).toHaveLength(2);
    expect(transcript[0]).toMatchObject({ role: 'user', content: 'quiero pedir cita' });
    expect(transcript[1]).toMatchObject({ role: 'assistant', content: 'Claro, ¿qué día te viene bien?' });
  });

  it('guarda el turno del cliente aunque la IA falle — el portal es el registro', async () => {
    mockState.generateBotReply.mockResolvedValue({ ok: false, error: 'anthropic_api_error:529' });

    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(result).toMatchObject({ ok: false, error: 'anthropic_api_error:529', conversationId: 'conv_new' });
    const transcript = transcriptOf(mockState.create.mock.calls[0][0]);
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ role: 'user', content: 'quiero pedir cita' });
  });

  it('guarda el turno del cliente aunque no haya clave de IA configurada', async () => {
    mockState.generateBotReply.mockResolvedValue({ ok: true, skipped: true, reason: 'no_api_key' });

    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(result).toMatchObject({ ok: true, skipped: true, reason: 'no_api_key' });
    expect(transcriptOf(mockState.create.mock.calls[0][0])).toHaveLength(1);
  });

  it('marca la conversación como derivada cuando el motor lo pide', async () => {
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Te paso con una persona del equipo.', escalate: true, escalateReason: 'pregunta médica',
    });

    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(result).toMatchObject({ escalate: true, escalateReason: 'pregunta médica' });
    expect(mockState.create.mock.calls[0][0].data.outcome).toBe('escalated');
  });

  it('no toca el outcome cuando no hay derivación', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.create.mock.calls[0][0].data.outcome).toBeNull();
  });
});

// Encontrado probando en real: tras un fallo del modelo, el turno del
// cliente queda guardado, y el reintento de n8n con el mismo mensaje lo
// duplicaba en el transcript.
describe('reintentos tras un fallo del modelo', () => {
  it('dropDanglingRetry quita el turno colgado solo si es idéntico y nadie lo contestó', () => {
    const colgado = [{ role: 'user', content: 'sí' }];
    expect(dropDanglingRetry(colgado, 'sí')).toEqual([]);
    expect(dropDanglingRetry(colgado, 'otra cosa')).toEqual(colgado);

    // Ya contestado: un "sí" repetido es un mensaje nuevo de verdad.
    const contestado = [{ role: 'user', content: 'sí' }, { role: 'assistant', content: '¿cuándo?' }];
    expect(dropDanglingRetry(contestado, 'sí')).toEqual(contestado);
    expect(dropDanglingRetry([], 'sí')).toEqual([]);
  });

  it('el reintento no duplica el turno del cliente en el transcript', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: new Date('2026-09-07T09:59:00Z'),
      duration: 30,
      outcome: null,
      // Lo que dejó el intento fallido: el turno del cliente, sin respuesta.
      transcript: [{ role: 'user', content: 'quiero pedir cita', at: 'x' }],
    });

    await replyToIncomingMessage(prismaMock, BASE);

    const transcript = transcriptOf(mockState.update.mock.calls[0][0]);
    expect(transcript).toHaveLength(2);
    expect(transcript.filter((t) => t.role === 'user')).toHaveLength(1);
  });

  it('el turno colgado tampoco se le manda dos veces al modelo', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: new Date('2026-09-07T09:59:00Z'),
      duration: 30,
      outcome: null,
      transcript: [{ role: 'assistant', content: 'hola', at: 'x' }, { role: 'user', content: 'quiero pedir cita', at: 'x' }],
    });

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.generateBotReply).toHaveBeenCalledWith(
      expect.objectContaining({ history: [{ role: 'assistant', content: 'hola' }] }),
    );
  });
});

describe('replyToIncomingMessage — continuidad de la conversación', () => {
  const openConversation = {
    id: 'conv_existing',
    startedAt: new Date('2026-09-07T09:30:00Z'),
    duration: 60,
    outcome: null,
    transcript: [{ role: 'user', content: 'hola', at: 'x' }, { role: 'assistant', content: '¿en qué te ayudo?', at: 'x' }],
  };

  it('continúa la conversación abierta y le pasa el historial al motor', async () => {
    mockState.findFirst.mockResolvedValue(openConversation);

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.generateBotReply).toHaveBeenCalledWith(
      expect.objectContaining({
        history: [{ role: 'user', content: 'hola' }, { role: 'assistant', content: '¿en qué te ayudo?' }],
        message: 'quiero pedir cita',
      }),
    );
    expect(mockState.update).toHaveBeenCalledTimes(1);
    expect(mockState.create).not.toHaveBeenCalled();
    expect(transcriptOf(mockState.update.mock.calls[0][0])).toHaveLength(4);
  });

  it('abre una conversación nueva pasadas las 6 horas de inactividad', async () => {
    mockState.findFirst.mockResolvedValue({
      ...openConversation,
      startedAt: new Date('2026-09-07T02:00:00Z'),
      duration: 60,
    });

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.create).toHaveBeenCalledTimes(1);
    expect(mockState.update).not.toHaveBeenCalled();
    // Historial en blanco: es una conversación distinta, no la de esta madrugada.
    expect(mockState.generateBotReply).toHaveBeenCalledWith(expect.objectContaining({ history: [] }));
  });

  it('el widget web se identifica por su propio sessionId, no por inactividad', async () => {
    mockState.findUnique.mockResolvedValue(null);

    await replyToIncomingMessage(prismaMock, {
      ...BASE,
      channel: 'web',
      key: { kind: 'exact', externalSessionId: 'sess_abc' },
    });

    expect(mockState.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clientId_externalSessionId: { clientId: 'c1', externalSessionId: 'sess_abc' } },
      }),
    );
    expect(mockState.findFirst).not.toHaveBeenCalled();
    expect(mockState.create.mock.calls[0][0].data.externalSessionId).toBe('sess_abc');
  });

  it('la sesión nueva de un canal de mensajería lleva el prefijo del canal', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.create.mock.calls[0][0].data.externalSessionId).toMatch(/^whatsapp-34600-\d+$/);
  });

  // Fase 1.5 — sin esto, los leads que crea el clasificador salían con
  // channel:null y el cliente veía "sin canal".
  it('guarda el canal de origen en la conversación nueva', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.create.mock.calls[0][0].data.channel).toBe('whatsapp');
  });

  it('también lo rellena al continuar una conversación abierta antes de que existiera el campo', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: new Date('2026-09-07T09:30:00Z'),
      duration: 60,
      outcome: null,
      transcript: [],
    });
    await replyToIncomingMessage(prismaMock, { ...BASE, channel: 'instagram' });
    expect(mockState.update.mock.calls[0][0].data.channel).toBe('instagram');
  });
});

// =============================================================================
// Fase 3 — traspaso a humano y base de conocimiento.
// =============================================================================

describe('replyToIncomingMessage — el bot se calla cuando hay un humano', () => {
  const takenConversation = {
    id: 'conv_existing',
    startedAt: new Date('2026-09-07T09:30:00Z'),
    duration: 60,
    outcome: 'escalated',
    transcript: [{ role: 'user', content: 'quiero hablar con alguien', at: 'x' }],
    handoffRequestedAt: new Date('2026-09-07T09:40:00Z'),
    handoffTakenAt: new Date('2026-09-07T09:45:00Z'),
    handoffClosedAt: null,
  };

  it('no llama al modelo, pero SÍ guarda lo que dijo el cliente', async () => {
    mockState.findFirst.mockResolvedValue(takenConversation);

    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.generateBotReply).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, skipped: true, reason: 'human_handoff', conversationId: 'conv_existing' });

    const transcript = transcriptOf(mockState.update.mock.calls[0][0]);
    expect(transcript).toHaveLength(2);
    expect(transcript[1]).toMatchObject({ role: 'user', content: 'quiero pedir cita' });
  });

  it('mientras solo está PENDIENTE, el bot sigue contestando', async () => {
    // Nadie la ha tomado: callar al bot dejaría al cliente hablando solo.
    mockState.findFirst.mockResolvedValue({ ...takenConversation, handoffTakenAt: null });

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.generateBotReply).toHaveBeenCalled();
  });

  it('devuelta al bot, vuelve a responder', async () => {
    mockState.findFirst.mockResolvedValue({
      ...takenConversation,
      handoffTakenAt: null,
      handoffClosedAt: new Date('2026-09-07T09:50:00Z'),
    });

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.generateBotReply).toHaveBeenCalled();
  });
});

describe('replyToIncomingMessage — cuándo se estampa la derivación', () => {
  it('marca el momento en que el bot pide ayuda por primera vez', async () => {
    mockState.generateBotReply.mockResolvedValue({
      ok: true,
      reply: 'Te paso con una persona.',
      escalate: true,
      escalateReason: 'reclamación',
    });

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.create.mock.calls[0][0].data).toMatchObject({
      outcome: 'escalated',
      handoffRequestedAt: NOW,
    });
  });

  it('no reescribe la marca en cada turno: la bandeja ordena por cuánto lleva esperando', async () => {
    const requestedAt = new Date('2026-09-07T09:31:00Z');
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: new Date('2026-09-07T09:30:00Z'),
      duration: 60,
      outcome: 'escalated',
      transcript: [],
      handoffRequestedAt: requestedAt,
      handoffTakenAt: null,
      handoffClosedAt: null,
    });
    mockState.generateBotReply.mockResolvedValue({
      ok: true,
      reply: 'Sigo esperando a un compañero.',
      escalate: true,
      escalateReason: 'reclamación',
    });

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.update.mock.calls[0][0].data.handoffRequestedAt).toEqual(requestedAt);
  });

  it('una conversación normal no queda marcada como derivada', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.create.mock.calls[0][0].data.handoffRequestedAt).toBeNull();
  });
});

describe('replyToIncomingMessage — base de conocimiento', () => {
  it('busca material con el mensaje del cliente y se lo pasa al motor', async () => {
    mockState.retrieveKnowledge.mockResolvedValue([
      { documentTitle: 'Tarifas', content: 'El corte de caballero son 18 euros.' },
    ]);

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.retrieveKnowledge).toHaveBeenCalledWith(prismaMock, 'c1', 'quiero pedir cita', undefined, null);
    expect(mockState.generateBotReply).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledge: [{ documentTitle: 'Tarifas', content: 'El corte de caballero son 18 euros.' }],
      }),
    );
  });

  it('sin material, el motor recibe una lista vacía y responde igual', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.generateBotReply).toHaveBeenCalledWith(expect.objectContaining({ knowledge: [] }));
  });
});

// =============================================================================
// Fase 4 multi-instancia — con un chatbot concreto, las tres cosas que antes
// iban por cliente van por él. Con dos chatbots, cada una de ellas se habría
// mezclado:
//
//   - la conversación: la clave de sesión de WhatsApp es el teléfono de quien
//     escribe, no el número del negocio;
//   - la configuración y la tarifa del bot;
//   - la base de conocimiento que consulta.
// =============================================================================
describe('replyToIncomingMessage — un chatbot concreto', () => {
  const INSTANCE = { clientProductId: 'cp_clinica', tier: 'premium', clientSiteId: 'site_clinica' };
  const WITH_INSTANCE = { ...BASE, instance: INSTANCE };

  it('busca la conversación abierta de ESE chatbot, no la del cliente', async () => {
    mockState.findFirst.mockResolvedValue(null);
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ clientId: 'c1', clientProductId: 'cp_clinica' }),
      }),
    );
  });

  it('la conversación nueva nace atribuida a su chatbot', async () => {
    mockState.findFirst.mockResolvedValue(null);
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ clientProductId: 'cp_clinica' }) }),
    );
  });

  it('pide la configuración de ESE chatbot (pasos y tarifa)', async () => {
    mockState.findFirst.mockResolvedValue(null);
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.buildChatbotContext).toHaveBeenCalledWith(prismaMock, 'c1', INSTANCE);
  });

  it('consulta la base de conocimiento de ESE chatbot', async () => {
    mockState.findFirst.mockResolvedValue(null);
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.retrieveKnowledge).toHaveBeenCalledWith(prismaMock, 'c1', 'quiero pedir cita', undefined, 'cp_clinica');
  });

  it('sin chatbot conocido, no filtra por ninguno: el comportamiento de siempre', async () => {
    mockState.findFirst.mockResolvedValue(null);
    await replyToIncomingMessage(prismaMock, BASE);
    const where = mockState.findFirst.mock.calls[0][0].where;
    expect(where).not.toHaveProperty('clientProductId');
    expect(mockState.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ clientProductId: null }) }),
    );
  });
});

describe('el tope de mensajes del mes', () => {
  const CON_CHATBOT = {
    ...BASE,
    instance: { clientProductId: 'cp_a', tier: 'starter', clientSiteId: null },
  };

  it('agotado: no llama al modelo, guarda el turno del cliente y lo dice', async () => {
    mockState.consumeMessageAllowance.mockResolvedValue({ allowed: false, used: 2000, cap: 2000 });
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await replyToIncomingMessage(prismaMock, CON_CHATBOT);

    expect(res).toEqual({ ok: true, skipped: true, reason: 'monthly_cap_reached', conversationId: 'conv_new' });
    expect(mockState.generateBotReply).not.toHaveBeenCalled();
    // El turno del cliente sí queda guardado: perder lo que escribió alguien
    // porque su chatbot agotó el mes sería el peor de los fallos.
    const guardado = transcriptOf(mockState.create.mock.calls[0][0]);
    expect(guardado).toEqual([expect.objectContaining({ role: 'user', content: 'quiero pedir cita' })]);
    spy.mockRestore();
  });

  it('se cuenta contra SU chatbot y con la tarifa de SU contratación', async () => {
    await replyToIncomingMessage(prismaMock, CON_CHATBOT);
    expect(mockState.consumeMessageAllowance).toHaveBeenCalledWith(
      prismaMock,
      { clientProductId: 'cp_a', clientId: 'c1', tenantId: 't1', tier: 'starter' },
      NOW,
    );
  });

  it('no se cuenta cuando una persona tiene la conversación: ese turno no gasta modelo', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: NOW,
      duration: 10,
      outcome: 'escalated',
      transcript: [],
      handoffRequestedAt: NOW,
      handoffTakenAt: NOW,
      handoffClosedAt: null,
    });
    const res = await replyToIncomingMessage(prismaMock, CON_CHATBOT);
    expect('skipped' in res && res.reason).toBe('human_handoff');
    expect(mockState.consumeMessageAllowance).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Seguridad (22/09/2026) — un canal no puede tocar la conversación de otro.
//
// El id de sesión del widget web lo elige el navegador. Antes de este
// arreglo, desde el widget público de un negocio se podía abrir una
// conversación con id `whatsapp-<teléfono>-x` que la ruta de WhatsApp
// tomaba luego como la conversación abierta de esa persona, y pedir por
// clave exacta una conversación de WhatsApp. Ver conversation-session-id.ts.
// =============================================================================

describe('replyToIncomingMessage — aislamiento entre canales', () => {
  it('la búsqueda por inactividad filtra por el canal, no solo por el prefijo', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.findFirst.mock.calls[0][0].where).toMatchObject({
      externalSessionId: { startsWith: 'whatsapp-34600-' },
      channel: 'whatsapp',
    });
  });

  it('el widget no puede usar un id de sesión con forma de otro canal', async () => {
    for (const externalSessionId of ['whatsapp-34600111222-x', 'WhatsApp-34600-1', 'telegram-99-1', ' messenger-1-2', 'instagram-5-5']) {
      mockState.findUnique.mockClear();
      await expect(
        replyToIncomingMessage(prismaMock, { ...BASE, channel: 'web', key: { kind: 'exact', externalSessionId } }),
      ).rejects.toThrow(ReservedSessionIdError);
      expect(mockState.findUnique).not.toHaveBeenCalled();
    }
    expect(mockState.create).not.toHaveBeenCalled();
    expect(mockState.generateBotReply).not.toHaveBeenCalled();
  });

  it('una fila de otro canal nunca se devuelve por clave exacta, aunque coincida', async () => {
    mockState.findUnique.mockResolvedValue({
      id: 'conv_whatsapp',
      startedAt: new Date('2026-09-07T09:30:00Z'),
      duration: 60,
      outcome: null,
      transcript: [{ role: 'user', content: 'mi DNI es 12345678Z', at: '2026-09-07T09:30:00Z' }],
      handoffRequestedAt: null,
      handoffTakenAt: null,
      handoffClosedAt: null,
      channel: 'whatsapp',
    });
    await expect(
      replyToIncomingMessage(prismaMock, { ...BASE, channel: 'web', key: { kind: 'exact', externalSessionId: 'sess_x' } }),
    ).rejects.toThrow(ReservedSessionIdError);
    expect(mockState.generateBotReply).not.toHaveBeenCalled();
    expect(mockState.update).not.toHaveBeenCalled();
  });

  it('una fila web anterior a que existiera el campo channel sigue funcionando', async () => {
    mockState.findUnique.mockResolvedValue({
      id: 'conv_old_web',
      startedAt: new Date('2026-09-07T09:30:00Z'),
      duration: 60,
      outcome: null,
      transcript: [],
      handoffRequestedAt: null,
      handoffTakenAt: null,
      handoffClosedAt: null,
      channel: null,
    });
    const res = await replyToIncomingMessage(prismaMock, {
      ...BASE, channel: 'web', key: { kind: 'exact', externalSessionId: 'sess_old' },
    });
    expect(res.ok).toBe(true);
    expect(mockState.update.mock.calls[0][0].where).toEqual({ id: 'conv_old_web' });
  });
});

describe('isReservedSessionId', () => {
  it('reconoce los prefijos de los cuatro canales de mensajería', () => {
    expect(isReservedSessionId('whatsapp-34600-1')).toBe(true);
    expect(isReservedSessionId('telegram-1-1')).toBe(true);
    expect(isReservedSessionId('messenger-1-1')).toBe(true);
    expect(isReservedSessionId('instagram-1-1')).toBe(true);
    expect(isReservedSessionId('  WHATSAPP-1')).toBe(true);
  });

  it('deja pasar los ids que genera el widget', () => {
    expect(isReservedSessionId('sess_4f2c9a1b')).toBe(false);
    expect(isReservedSessionId('9b1d-whatsapp-')).toBe(false);
    expect(isReservedSessionId('web-abc')).toBe(false);
  });
});

// El aviso inmediato al negocio. Antes de esto, la conversación se quedaba
// esperando en la bandeja y nadie se enteraba salvo que entrara a mirar.
describe('replyToIncomingMessage — aviso al negocio cuando el bot deriva', () => {
  const derivando = {
    ok: true,
    reply: 'Te paso con una persona del equipo.',
    escalate: true,
    escalateReason: 'pregunta médica',
  };

  it('manda el aviso en la primera derivación, con el mensaje y el motivo', async () => {
    mockState.generateBotReply.mockResolvedValue(derivando);

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.sendHandoffAlertEmail).toHaveBeenCalledTimes(1);
    expect(mockState.sendHandoffAlertEmail.mock.calls[0][0]).toMatchObject({
      to: 'duena@clinica.example',
      businessName: 'Clínica Orly',
      conversationId: 'conv_new',
      channel: 'whatsapp',
      lastMessage: 'quiero pedir cita',
      reason: 'pregunta médica',
    });
  });

  it('no repite el aviso mientras la misma conversación sigue esperando', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: new Date('2026-09-07T09:30:00Z'),
      duration: 60,
      outcome: 'escalated',
      transcript: [],
      handoffRequestedAt: new Date('2026-09-07T09:31:00Z'),
      handoffTakenAt: null,
      handoffClosedAt: null,
    });
    mockState.generateBotReply.mockResolvedValue(derivando);

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.sendHandoffAlertEmail).not.toHaveBeenCalled();
  });

  it('no manda nada cuando el bot resuelve sin derivar', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.sendHandoffAlertEmail).not.toHaveBeenCalled();
  });

  it('un email que falla no rompe el turno: la respuesta sale igual', async () => {
    mockState.generateBotReply.mockResolvedValue(derivando);
    mockState.sendHandoffAlertEmail.mockRejectedValue(new Error('resend caído'));

    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(result).toMatchObject({ ok: true, reply: 'Te paso con una persona del equipo.' });
  });

  it('sin email del cliente no intenta mandar nada', async () => {
    mockState.clientFindUnique.mockResolvedValue({ email: null });
    mockState.generateBotReply.mockResolvedValue(derivando);

    await replyToIncomingMessage(prismaMock, BASE);

    expect(mockState.sendHandoffAlertEmail).not.toHaveBeenCalled();
  });
});

// Widget v2 — el contexto de la visita llega al motor para ESTE turno y a
// ningún sitio más: no es algo que haya dicho la persona.
describe('replyToIncomingMessage — contexto de la visita (widget v2)', () => {
  const LINEA = 'El visitante está en la página «/implantes».';

  it('se lo pasa al motor', async () => {
    await replyToIncomingMessage(prismaMock, { ...BASE, visitorContext: LINEA });
    expect(mockState.generateBotReply).toHaveBeenCalledWith(expect.objectContaining({ visitorContext: LINEA }));
  });

  it('no entra en el transcript', async () => {
    await replyToIncomingMessage(prismaMock, { ...BASE, visitorContext: LINEA });
    const transcript = transcriptOf(mockState.create.mock.calls[0][0]);
    expect(JSON.stringify(transcript)).not.toContain('/implantes');
    expect(transcript[0]).toMatchObject({ role: 'user', content: 'quiero pedir cita' });
  });

  it('sin él, el motor no recibe la clave', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.generateBotReply.mock.calls[0][0]).not.toHaveProperty('visitorContext');
  });
});

// 26/11/2026 — encargo del tratamiento: el aviso de privacidad cuando se
// piden o llegan datos de contacto ya no depende del modelo (contact-notice.ts).
describe('replyToIncomingMessage — aviso de los datos de contacto', () => {
  const CONFIG = {
    configVersion: 'v1',
    tier: 'pro',
    captacion: { texto_consentimiento: 'He leído y acepto la política de privacidad de la clínica.' },
  };
  beforeEach(() => {
    mockState.buildChatbotContext.mockResolvedValue({
      businessName: 'Clínica Orly',
      welcomeMessage: 'Hola',
      farewellMessage: null,
      suggestedPrompts: [],
      config: CONFIG,
    });
  });

  const OPEN = {
    id: 'conv_existing',
    startedAt: new Date('2026-09-07T09:30:00Z'),
    duration: 60,
    outcome: null,
    transcript: [{ role: 'user', content: 'hola', at: 'x' }],
  };

  const askingReply = {
    ok: true, reply: '¿Me dejas un teléfono para que te llamen?', escalate: false, escalateReason: null, askContact: true,
  };

  it('WhatsApp: si el bot pide los datos, el servidor añade el aviso y guarda cuándo', async () => {
    mockState.generateBotReply.mockResolvedValue(askingReply);
    const result = await replyToIncomingMessage(prismaMock, BASE);

    expect(result).toMatchObject({ ok: true, askContact: false });
    const reply = (result as { reply: string }).reply;
    expect(reply.startsWith('¿Me dejas un teléfono para que te llamen?\n\n')).toBe(true);
    expect(reply).toContain('Clínica Orly');
    expect(reply).toContain('«He leído y acepto la política de privacidad de la clínica.»');

    const data = mockState.create.mock.calls[0][0].data;
    expect(data.contactNoticeShownAt).toEqual(NOW);
    // El texto exacto que leyó la persona queda en el transcript, en ese turno.
    expect(transcriptOf(mockState.create.mock.calls[0][0])[1].content).toBe(reply);
  });

  it('WhatsApp: si la persona escribe su teléfono sin que el bot lo pida, también', async () => {
    const result = await replyToIncomingMessage(prismaMock, { ...BASE, message: 'llamadme al 600 12 34 56' });
    expect((result as { reply: string }).reply).toContain('Sobre tus datos');
    expect(mockState.create.mock.calls[0][0].data.contactNoticeShownAt).toEqual(NOW);
  });

  it('una sola vez por conversación', async () => {
    mockState.findFirst.mockResolvedValue({ ...OPEN, contactNoticeShownAt: new Date('2026-09-07T09:00:00Z') });
    mockState.generateBotReply.mockResolvedValue(askingReply);
    const result = await replyToIncomingMessage(prismaMock, BASE);
    expect((result as { reply: string }).reply).toBe('¿Me dejas un teléfono para que te llamen?');
    expect(mockState.update.mock.calls[0][0].data).not.toHaveProperty('contactNoticeShownAt');
  });

  it('sin petición ni datos, nada', async () => {
    const result = await replyToIncomingMessage(prismaMock, BASE);
    expect((result as { reply: string }).reply).toBe('Claro, ¿qué día te viene bien?');
    expect(mockState.create.mock.calls[0][0].data).not.toHaveProperty('contactNoticeShownAt');
  });

  it('sin texto de consentimiento aprobado, un aviso genérico, no nada', async () => {
    mockState.buildChatbotContext.mockResolvedValue({
      businessName: 'Clínica Orly', welcomeMessage: 'Hola', farewellMessage: null, suggestedPrompts: [],
      config: { configVersion: 'v1', tier: 'pro' },
    });
    mockState.generateBotReply.mockResolvedValue(askingReply);
    const result = await replyToIncomingMessage(prismaMock, BASE);
    expect((result as { reply: string }).reply).toContain('solo para gestionar tu consulta');
  });

  it('web (formulario): el texto no se toca y se pide el formulario', async () => {
    mockState.generateBotReply.mockResolvedValue({ ...askingReply, reply: 'Déjanos tus datos en el formulario.' });
    const result = await replyToIncomingMessage(prismaMock, { ...BASE, channel: 'web', contactCapture: 'form' });
    expect(result).toMatchObject({ ok: true, reply: 'Déjanos tus datos en el formulario.', askContact: true });
    expect(mockState.create.mock.calls[0][0].data).not.toHaveProperty('contactNoticeShownAt');
    expect(mockState.generateBotReply).toHaveBeenCalledWith(expect.objectContaining({ contactCapture: 'form' }));
  });

  it('web: si deriva, o si la persona escribe su correo en el texto, también sale el formulario', async () => {
    mockState.generateBotReply.mockResolvedValue({ ok: true, reply: 'Te paso con el equipo.', escalate: true, escalateReason: 'x', askContact: false });
    const derived = await replyToIncomingMessage(prismaMock, { ...BASE, channel: 'web', contactCapture: 'form' });
    expect(derived).toMatchObject({ askContact: true });

    mockState.generateBotReply.mockResolvedValue({ ok: true, reply: 'Gracias.', escalate: false, escalateReason: null, askContact: false });
    const typed = await replyToIncomingMessage(prismaMock, { ...BASE, channel: 'web', contactCapture: 'form', message: 'soy ana@correo.example' });
    expect(typed).toMatchObject({ askContact: true, reply: 'Gracias.' });
  });
});

// =============================================================================
// Citas, fase 0 (04/12/2026) — el enlace de reservas.
//
// Lo primero que se prueba es lo que NO cambia: un chatbot sin enlace (todos
// los de hoy, incluida la cuenta interna que usa el revisor de Meta) llama al
// modelo exactamente igual y contesta exactamente lo mismo, aunque el modelo
// marque `offerBookingLink` por su cuenta.
// =============================================================================

describe('replyToIncomingMessage — enlace de reservas (citas, fase 0)', () => {
  const INSTANCE = { clientProductId: 'cp_clinica', tier: 'premium', clientSiteId: 'site_clinica' };
  const WITH_INSTANCE = { ...BASE, instance: INSTANCE };
  const LINK = 'https://cal.com/clinica-orly';

  it('sin enlace: el modelo se llama sin `bookingLink` y la respuesta no cambia', async () => {
    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

    expect(mockState.loadBookingLinkForBot).toHaveBeenCalledWith(prismaMock, 'cp_clinica');
    expect(mockState.generateBotReply.mock.calls[0][0]).not.toHaveProperty('bookingLink');
    expect(result).toMatchObject({ ok: true, reply: 'Claro, ¿qué día te viene bien?' });
    // Sin enlace, el resultado ni siquiera lleva la clave (el widget no cambia).
    expect(result).not.toHaveProperty('bookingLink');
    expect(transcriptOf(mockState.create.mock.calls[0][0])[1].content).toBe('Claro, ¿qué día te viene bien?');
  });

  it('sin enlace: si el modelo marca la oferta igualmente, no se añade nada', async () => {
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Puedes reservar en el enlace.', escalate: false, escalateReason: null, askContact: false, offerBookingLink: true,
    });
    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect((result as { reply: string }).reply).toBe('Puedes reservar en el enlace.');
    expect(result).not.toHaveProperty('bookingLink');
  });

  it('sin chatbot conocido (el camino por cliente) ni siquiera se busca', async () => {
    await replyToIncomingMessage(prismaMock, BASE);
    expect(mockState.loadBookingLinkForBot).not.toHaveBeenCalled();
    expect(mockState.generateBotReply.mock.calls[0][0]).not.toHaveProperty('bookingLink');
  });

  it('con enlace: el modelo lo sabe, y si ofrece reservar el SERVIDOR pega la URL', async () => {
    mockState.loadBookingLinkForBot.mockResolvedValue(LINK);
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Puedes reservar tú mismo en el enlace de abajo.', escalate: false, escalateReason: null, askContact: false, offerBookingLink: true,
    });

    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

    expect(mockState.generateBotReply).toHaveBeenCalledWith(expect.objectContaining({ bookingLink: LINK }));
    const reply = (result as { reply: string }).reply;
    expect(reply).toBe(`Puedes reservar tú mismo en el enlace de abajo.\n\n${LINK}`);
    // Y aparte, para que el widget web haga clicable ESA URL y ninguna otra.
    expect(result).toMatchObject({ bookingLink: LINK });
    // Lo que leyó la persona es lo que queda en el transcript.
    expect(transcriptOf(mockState.create.mock.calls[0][0])[1].content).toBe(reply);
  });

  it('con enlace: si el modelo no ofrece reservar, la respuesta va tal cual', async () => {
    mockState.loadBookingLinkForBot.mockResolvedValue(LINK);
    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect((result as { reply: string }).reply).toBe('Claro, ¿qué día te viene bien?');
    // No se ofreció en este turno: no hay nada que hacer clicable.
    expect(result).not.toHaveProperty('bookingLink');
  });

  it('con enlace: si el modelo copia la URL guardada sin marcar la oferta, se da por ofrecida y no se mueve', async () => {
    // Lo que pasó con la cuenta Kairikos el 04/12/2026: la URL estaba en sus
    // preguntas frecuentes y el modelo la escribió en mitad de la frase.
    mockState.loadBookingLinkForBot.mockResolvedValue(LINK);
    const text = `Puedes reservar una demo en ${LINK}, o escribirnos por WhatsApp.`;
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: text, escalate: false, escalateReason: null, askContact: false,
    });
    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect((result as { reply: string }).reply).toBe(text);
    expect(result).toMatchObject({ bookingLink: LINK });
  });

  it('containsWholeUrl: la URL entera, no como prefijo de otra', () => {
    expect(containsWholeUrl(`en ${LINK}, o por WhatsApp`, LINK)).toBe(true);
    expect(containsWholeUrl(`reserva: ${LINK}`, LINK)).toBe(true);
    expect(containsWholeUrl(`(${LINK}).`, LINK)).toBe(true);
    expect(containsWholeUrl(`en ${LINK}-2 o en ${LINK}/otra`, LINK)).toBe(false);
    expect(containsWholeUrl(`en ${LINK}-2 y también ${LINK}.`, LINK)).toBe(true);
    expect(containsWholeUrl('sin enlace', LINK)).toBe(false);
  });

  it('con enlace: otra URL que escriba el modelo no se da por ofrecida', async () => {
    mockState.loadBookingLinkForBot.mockResolvedValue(LINK);
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Reserva en https://cal.com/otra-cosa.', escalate: false, escalateReason: null, askContact: false,
    });
    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(result).not.toHaveProperty('bookingLink');
  });

  it('el enlace va antes del aviso de los datos de contacto, que es siempre lo último', async () => {
    mockState.loadBookingLinkForBot.mockResolvedValue(LINK);
    mockState.buildChatbotContext.mockResolvedValue({
      businessName: 'Clínica Orly',
      welcomeMessage: 'Hola',
      farewellMessage: null,
      suggestedPrompts: [],
      config: { configVersion: 'v1', tier: 'premium', captacion: { texto_consentimiento: 'Acepto la política de privacidad.' } },
    });
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Reserva aquí o déjame un teléfono.', escalate: false, escalateReason: null, askContact: true, offerBookingLink: true,
    });

    const reply = ((await replyToIncomingMessage(prismaMock, WITH_INSTANCE)) as { reply: string }).reply;
    expect(reply.startsWith(`Reserva aquí o déjame un teléfono.\n\n${LINK}\n\n`)).toBe(true);
    expect(reply).toContain('Acepto la política de privacidad.');
  });
});

// =============================================================================
// Citas, fase A — la agenda conectada en el turno. La lista de huecos y el
// acuse los escribe el servidor debajo del texto del modelo; la oferta se
// guarda en el turno del bot y «el 2» se resuelve contra ELLA.
// =============================================================================

describe('replyToIncomingMessage — agenda conectada (citas, fase A)', () => {
  const INSTANCE = { clientProductId: 'cp_clinica', tier: 'premium', clientSiteId: 'site_clinica' };
  const WITH_INSTANCE = { ...BASE, instance: INSTANCE };
  const LINK = 'https://cal.com/clinica-orly';
  const CALENDAR = {
    connectionId: 'conn_1', clientProductId: 'cp_clinica', clientId: 'c1', calendarId: 'primary',
    defaultDurationMinutes: 30, leadMinutes: 120, bufferMinutes: 0, horizonDays: 14,
    refreshTokenCiphertext: Buffer.alloc(1), refreshTokenIv: Buffer.alloc(1), refreshTokenTag: Buffer.alloc(1),
  };
  const CONFIG = {
    configVersion: 'v1',
    tier: 'premium',
    horario: { timezone: 'Atlantic/Canary', horario: [{ dias: ['lunes', 'martes'], hora_inicio: '09:00', hora_fin: '14:00' }] },
    servicios: { servicios: [{ nombre: 'Limpieza dental', duracion_min: 45 }, { nombre: 'Revisión' }] },
  };
  const OFFER = {
    service: 'Limpieza dental',
    durationMinutes: 45,
    createdAt: NOW.toISOString(),
    slots: [
      { start: '2026-09-07T12:00:00.000Z', end: '2026-09-07T12:45:00.000Z', label: 'hoy a las 12:00' },
      { start: '2026-09-08T09:00:00.000Z', end: '2026-09-08T09:45:00.000Z', label: 'mañana (martes 8) a las 9:00' },
    ],
  };

  beforeEach(() => {
    mockState.loadCalendarForBot.mockResolvedValue(CALENDAR);
    mockState.buildChatbotContext.mockResolvedValue({
      businessName: 'Clínica Orly', welcomeMessage: 'Hola', farewellMessage: null, suggestedPrompts: [], config: CONFIG,
    });
  });

  it('calendarTurnContext: sin zona horaria o sin horario, no hay agenda', () => {
    expect(calendarTurnContext(null, CONFIG as never, NOW)).toBeNull();
    expect(calendarTurnContext(CALENDAR, { ...CONFIG, horario: { horario: CONFIG.horario.horario } } as never, NOW)).toBeNull();
    expect(calendarTurnContext(CALENDAR, { ...CONFIG, horario: { timezone: 'Atlantic/Canary', horario: [] } } as never, NOW)).toBeNull();
    expect(calendarTurnContext(CALENDAR, CONFIG as never, NOW)).toMatchObject({ timezone: 'Atlantic/Canary', now: NOW });
  });

  it('sin agenda el modelo se llama exactamente como antes', async () => {
    mockState.loadCalendarForBot.mockResolvedValue(null);
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.loadCalendarForBot).toHaveBeenCalledWith(prismaMock, 'cp_clinica');
    expect(mockState.generateBotReply.mock.calls[0][0]).not.toHaveProperty('calendarBooking');
  });

  it('sin agenda, un `cita` del modelo se ignora', async () => {
    mockState.loadCalendarForBot.mockResolvedValue(null);
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Te miro huecos.', escalate: false, escalateReason: null, askContact: false,
      cita: { servicio: 'Revisión', desde: null, franja: null },
    });
    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect((result as { reply: string }).reply).toBe('Te miro huecos.');
    expect(mockState.offerCalendarSlots).not.toHaveBeenCalled();
    expect(transcriptOf(mockState.create.mock.calls[0][0])[1]).not.toHaveProperty('bookingOffer');
  });

  it('agenda sin horario en el paso 5: el turno es el de siempre', async () => {
    mockState.buildChatbotContext.mockResolvedValue({
      businessName: 'Clínica Orly', welcomeMessage: 'Hola', farewellMessage: null, suggestedPrompts: [],
      config: { ...CONFIG, horario: {} },
    });
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.generateBotReply.mock.calls[0][0]).not.toHaveProperty('calendarBooking');
  });

  it('con agenda: el modelo recibe los servicios y la fecha de hoy', async () => {
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.generateBotReply.mock.calls[0][0].calendarBooking).toEqual({
      services: ['Limpieza dental', 'Revisión'],
      today: 'lunes, 7 de septiembre de 2026 (2026-09-07)',
    });
  });

  it('`cita`: el servidor añade los huecos y guarda la oferta en el turno', async () => {
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Te miro huecos.', escalate: false, escalateReason: null, askContact: false,
      cita: { servicio: 'limpieza dental', desde: '2026-09-08', franja: 'manana' },
    });
    mockState.offerCalendarSlots.mockResolvedValue({ ok: true, text: 'LISTA DE HUECOS', offer: OFFER });

    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

    expect(mockState.offerCalendarSlots.mock.calls[0][2]).toEqual({
      service: { name: 'Limpieza dental', durationMinutes: 45 },
      preference: { desde: '2026-09-08', franja: 'manana' },
    });
    expect((result as { reply: string }).reply).toBe('Te miro huecos.\n\nLISTA DE HUECOS');
    const botEntry = transcriptOf(mockState.create.mock.calls[0][0])[1] as { content: string; bookingOffer?: unknown };
    expect(botEntry.content).toBe('Te miro huecos.\n\nLISTA DE HUECOS');
    expect(botEntry.bookingOffer).toEqual(OFFER);
  });

  it('`reservar` con oferta vigente: apunta la solicitud contra ESA oferta', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing',
      startedAt: new Date('2026-09-07T09:50:00Z'),
      duration: 60,
      outcome: null,
      transcript: [
        { role: 'user', content: 'quiero cita', at: 'x' },
        { role: 'assistant', content: 'Te miro huecos.\n\nLISTA', at: 'x', bookingOffer: OFFER },
      ],
    });
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Perfecto.', escalate: false, escalateReason: null, askContact: false,
      reservar: { hueco: 2, nombre: 'Ana' },
    });
    mockState.requestCalendarBooking.mockResolvedValue({ ok: true, text: 'APUNTADA', bookingId: 'bk_1', created: true });

    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

    expect(mockState.requestCalendarBooking.mock.calls[0][2]).toMatchObject({
      offer: OFFER, choice: 2, customerName: 'Ana', conversationId: 'conv_existing', channel: 'whatsapp', byForm: false,
      businessName: 'Clínica Orly',
    });
    expect((result as { reply: string }).reply).toBe('Perfecto.\n\nAPUNTADA');
    expect(mockState.offerCalendarSlots).not.toHaveBeenCalled();
  });

  it('`reservar` sin oferta previa NO apunta nada: ofrece huecos', async () => {
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Vale.', escalate: false, escalateReason: null, askContact: false,
      reservar: { hueco: 1, nombre: null },
    });
    mockState.offerCalendarSlots.mockResolvedValue({ ok: true, text: 'LISTA', offer: OFFER });
    await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
    expect(mockState.requestCalendarBooking).not.toHaveBeenCalled();
    expect(mockState.offerCalendarSlots).toHaveBeenCalledTimes(1);
  });

  describe('cancelar desde el chat', () => {
    const CANCEL_OFFER = { createdAt: NOW.toISOString(), items: [{ n: 1, bookingId: 'bk_1', label: 'mañana (martes 8) a las 9:00' }] };
    const cancelReply = (cita: number | null) => ({
      ok: true, reply: 'Vale.', escalate: false, escalateReason: null, askContact: false, cancelar: { cita },
    });

    it('primer paso: enseña sus citas (la persona sale de la clave del canal) y guarda la lista', async () => {
      mockState.generateBotReply.mockResolvedValue(cancelReply(null));
      mockState.offerCancellation.mockResolvedValue({ ok: true, text: 'TUS CITAS', offer: CANCEL_OFFER });

      const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

      expect(mockState.offerCancellation).toHaveBeenCalledWith(prismaMock, {
        clientProductId: 'cp_clinica',
        scope: { kind: 'person', channel: 'whatsapp', recipient: '34600', sessionPrefix: 'whatsapp-34600-' },
        now: NOW,
      });
      expect((result as { reply: string }).reply).toBe('Vale.\n\nTUS CITAS');
      expect(transcriptOf(mockState.create.mock.calls[0][0])[1]).toMatchObject({ cancelOffer: CANCEL_OFFER });
      expect(mockState.cancelBookingFromChat).not.toHaveBeenCalled();
      expect(mockState.offerCalendarSlots).not.toHaveBeenCalled();
    });

    it('«el 1» sin una lista enseñada antes NO cancela nada: enseña la lista', async () => {
      mockState.generateBotReply.mockResolvedValue(cancelReply(1));
      mockState.offerCancellation.mockResolvedValue({ ok: true, text: 'TUS CITAS', offer: CANCEL_OFFER });
      await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
      expect(mockState.cancelBookingFromChat).not.toHaveBeenCalled();
      expect(mockState.offerCancellation).toHaveBeenCalledTimes(1);
    });

    it('segundo paso: cancela contra ESA lista', async () => {
      mockState.findFirst.mockResolvedValue({
        id: 'conv_existing', startedAt: new Date('2026-09-07T09:50:00Z'), duration: 60, outcome: null,
        transcript: [{ role: 'assistant', content: 'TUS CITAS', at: 'x', cancelOffer: CANCEL_OFFER }],
      });
      mockState.generateBotReply.mockResolvedValue(cancelReply(1));
      mockState.cancelBookingFromChat.mockResolvedValue({ ok: true, text: 'CANCELADA', bookingId: 'bk_1', calendarSynced: true });

      const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

      expect(mockState.cancelBookingFromChat.mock.calls[0][1]).toMatchObject({
        clientId: 'c1', clientProductId: 'cp_clinica', offer: CANCEL_OFFER, choice: 1, channel: 'whatsapp', businessName: 'Clínica Orly',
        scope: { kind: 'person', recipient: '34600' },
      });
      expect((result as { reply: string }).reply).toBe('Vale.\n\nCANCELADA');
      expect(transcriptOf(mockState.update.mock.calls[0][0]).at(-1)).not.toHaveProperty('cancelOffer');
    });

    it('sin agenda, `cancelar` se ignora', async () => {
      mockState.loadCalendarForBot.mockResolvedValue(null);
      mockState.generateBotReply.mockResolvedValue(cancelReply(null));
      const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
      expect((result as { reply: string }).reply).toBe('Vale.');
      expect(mockState.offerCancellation).not.toHaveBeenCalled();
    });

    it('en la web, solo las citas de esta conversación', async () => {
      mockState.findUnique.mockResolvedValue({
        id: 'conv_web', startedAt: new Date('2026-09-07T09:50:00Z'), duration: 60, outcome: null, channel: 'web', transcript: [],
      });
      mockState.generateBotReply.mockResolvedValue(cancelReply(null));
      mockState.offerCancellation.mockResolvedValue({ ok: false, reason: 'none', text: 'NINGUNA' });
      await replyToIncomingMessage(prismaMock, {
        ...WITH_INSTANCE, channel: 'web', key: { kind: 'exact', externalSessionId: 'sess-web-1' }, contactCapture: 'form',
      });
      expect(mockState.offerCancellation.mock.calls[0][1].scope).toEqual({ kind: 'conversation', conversationId: 'conv_web' });
    });
  });

  describe('cambiar de día desde el chat', () => {
    const REPLACES = { bookingId: 'bk_old', label: 'mañana (martes 8) a las 9:00' };
    const RESCHEDULE_OFFER = { ...OFFER, replaces: REPLACES };
    const changeReply = (cita: number | null, desde: string | null = null) => ({
      ok: true, reply: 'Claro.', escalate: false, escalateReason: null, askContact: false,
      cambiar: { cita, desde, franja: null },
    });

    it('`cambiar`: pide la oferta con la identidad del canal y guarda los huecos', async () => {
      mockState.generateBotReply.mockResolvedValue(changeReply(null, '2026-09-10'));
      mockState.offerReschedule.mockResolvedValue({ kind: 'slots', text: 'HUECOS', offer: RESCHEDULE_OFFER });

      const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

      expect(mockState.offerReschedule.mock.calls[0][2]).toEqual({
        scope: { kind: 'person', channel: 'whatsapp', recipient: '34600', sessionPrefix: 'whatsapp-34600-' },
        list: null,
        choice: null,
        preference: { desde: '2026-09-10', franja: null },
      });
      expect((result as { reply: string }).reply).toBe('Claro.\n\nHUECOS');
      expect(transcriptOf(mockState.create.mock.calls[0][0])[1]).toMatchObject({ bookingOffer: RESCHEDULE_OFFER });
      expect(mockState.requestCalendarBooking).not.toHaveBeenCalled();
      expect(mockState.offerCancellation).not.toHaveBeenCalled();
    });

    it('con varias citas guarda la lista, y el número siguiente va contra ella', async () => {
      const LIST = { createdAt: NOW.toISOString(), items: [{ n: 1, bookingId: 'bk_1', label: 'x' }, { n: 2, bookingId: 'bk_2', label: 'y' }] };
      mockState.generateBotReply.mockResolvedValue(changeReply(null));
      mockState.offerReschedule.mockResolvedValue({ kind: 'list', text: 'TUS CITAS', list: LIST });
      await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
      expect(transcriptOf(mockState.create.mock.calls[0][0])[1]).toMatchObject({ cancelOffer: LIST });

      mockState.findFirst.mockResolvedValue({
        id: 'conv_existing', startedAt: new Date('2026-09-07T09:50:00Z'), duration: 60, outcome: null,
        transcript: [{ role: 'assistant', content: 'TUS CITAS', at: 'x', cancelOffer: LIST }],
      });
      mockState.generateBotReply.mockResolvedValue(changeReply(2));
      mockState.offerReschedule.mockResolvedValue({ kind: 'slots', text: 'HUECOS', offer: RESCHEDULE_OFFER });
      await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
      expect(mockState.offerReschedule.mock.calls[1][2]).toMatchObject({ list: LIST, choice: 2 });
    });

    it('al elegir hueco, la reserva sustituye a la vieja si sigue siendo suya', async () => {
      mockState.findFirst.mockResolvedValue({
        id: 'conv_existing', startedAt: new Date('2026-09-07T09:50:00Z'), duration: 60, outcome: null,
        transcript: [{ role: 'assistant', content: 'HUECOS', at: 'x', bookingOffer: RESCHEDULE_OFFER }],
      });
      mockState.generateBotReply.mockResolvedValue({
        ok: true, reply: 'Hecho.', escalate: false, escalateReason: null, askContact: false, reservar: { hueco: 1, nombre: null },
      });
      mockState.resolveReplacement.mockResolvedValue({ bookingId: 'bk_old', label: 'mañana (martes 8) a las 9:00' });
      mockState.requestCalendarBooking.mockResolvedValue({ ok: true, text: 'CAMBIADA', bookingId: 'bk_new', created: true });

      const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

      expect(mockState.resolveReplacement.mock.calls[0][1]).toMatchObject({
        clientProductId: 'cp_clinica', bookingId: 'bk_old', scope: { kind: 'person', recipient: '34600' },
      });
      expect(mockState.requestCalendarBooking.mock.calls[0][2]).toMatchObject({
        choice: 1, replaces: { bookingId: 'bk_old', label: 'mañana (martes 8) a las 9:00' },
      });
      expect((result as { reply: string }).reply).toBe('Hecho.\n\nCAMBIADA');
    });

    it('«mejor el jueves» tras una oferta de cambio sigue siendo el cambio', async () => {
      mockState.findFirst.mockResolvedValue({
        id: 'conv_existing', startedAt: new Date('2026-09-07T09:50:00Z'), duration: 60, outcome: null,
        transcript: [{ role: 'assistant', content: 'HUECOS', at: 'x', bookingOffer: RESCHEDULE_OFFER }],
      });
      mockState.generateBotReply.mockResolvedValue({
        ok: true, reply: 'Miro el jueves.', escalate: false, escalateReason: null, askContact: false,
        cita: { servicio: 'Otra cosa', desde: '2026-09-10', franja: 'tarde' },
      });
      mockState.resolveReplacement.mockResolvedValue(REPLACES);
      mockState.offerSlotsToReplace.mockResolvedValue({ kind: 'slots', text: 'HUECOS JUEVES', offer: RESCHEDULE_OFFER });

      await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

      expect(mockState.offerSlotsToReplace.mock.calls[0][2]).toEqual({
        replaces: REPLACES,
        // El servicio y la duración son los de la cita vieja, no lo que diga el modelo.
        service: { name: 'Limpieza dental', durationMinutes: 45 },
        preference: { desde: '2026-09-10', franja: 'tarde' },
      });
      expect(mockState.offerCalendarSlots).not.toHaveBeenCalled();
    });

    it('sin agenda, `cambiar` se ignora', async () => {
      mockState.loadCalendarForBot.mockResolvedValue(null);
      mockState.generateBotReply.mockResolvedValue(changeReply(null));
      const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);
      expect((result as { reply: string }).reply).toBe('Claro.');
      expect(mockState.offerReschedule).not.toHaveBeenCalled();
    });
  });

  it('en el chat web, tras apuntarla se abre el formulario de contacto', async () => {
    mockState.findFirst.mockResolvedValue({
      id: 'conv_existing', startedAt: new Date('2026-09-07T09:50:00Z'), duration: 60, outcome: null,
      transcript: [{ role: 'assistant', content: 'LISTA', at: 'x', bookingOffer: OFFER }],
    });
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Perfecto.', escalate: false, escalateReason: null, askContact: false,
      reservar: { hueco: 1, nombre: null },
    });
    mockState.requestCalendarBooking.mockResolvedValue({ ok: true, text: 'APUNTADA', bookingId: 'bk_1', created: true });
    const result = await replyToIncomingMessage(prismaMock, { ...WITH_INSTANCE, channel: 'web', contactCapture: 'form' });
    expect(result).toMatchObject({ ok: true, askContact: true });
    expect(mockState.requestCalendarBooking.mock.calls[0][2]).toMatchObject({ byForm: true, channel: 'web' });
  });

  it('si la agenda falla y hay enlace de la fase 0, el respaldo es el enlace', async () => {
    mockState.loadBookingLinkForBot.mockResolvedValue(LINK);
    mockState.generateBotReply.mockResolvedValue({
      ok: true, reply: 'Te miro huecos.', escalate: false, escalateReason: null, askContact: false,
      cita: { servicio: null, desde: null, franja: null },
    });
    mockState.offerCalendarSlots.mockResolvedValue({ ok: false, text: 'NO PUEDO CONSULTAR' });

    const result = await replyToIncomingMessage(prismaMock, WITH_INSTANCE);

    expect((result as { reply: string }).reply).toBe(`Te miro huecos.\n\nNO PUEDO CONSULTAR\n\n${LINK}`);
    expect(result).toMatchObject({ bookingLink: LINK });
    // Con agenda, el modelo no recibe la regla del enlace (la pone el servidor).
    expect(mockState.generateBotReply.mock.calls[0][0]).toHaveProperty('calendarBooking');
  });
});

describe('replyToIncomingMessage — reserva directa (citas, fase B)', () => {
  const INSTANCE = { clientProductId: 'cp_clinica', tier: 'premium', clientSiteId: 'site_clinica' };
  const CONFIG = {
    configVersion: 'v1',
    tier: 'premium',
    horario: { timezone: 'Atlantic/Canary', horario: [{ dias: ['lunes'], hora_inicio: '09:00', hora_fin: '14:00' }] },
    servicios: { servicios: [{ nombre: 'Revisión' }] },
  };
  const CALENDAR = {
    connectionId: 'conn_1', clientProductId: 'cp_clinica', clientId: 'c1', provider: 'microsoft', calendarId: 'AAMkAD',
    defaultDurationMinutes: 30, leadMinutes: 120, bufferMinutes: 0, horizonDays: 14,
    refreshTokenCiphertext: Buffer.alloc(1), refreshTokenIv: Buffer.alloc(1), refreshTokenTag: Buffer.alloc(1),
  };

  beforeEach(() => {
    mockState.buildChatbotContext.mockResolvedValue({
      businessName: 'Clínica Orly', welcomeMessage: 'Hola', farewellMessage: null, suggestedPrompts: [], config: CONFIG,
    });
  });

  it('en directa el modelo recibe el modo; en solicitud, ni la clave', async () => {
    mockState.loadCalendarForBot.mockResolvedValue({ ...CALENDAR, bookingMode: 'directa' });
    await replyToIncomingMessage(prismaMock, { ...BASE, instance: INSTANCE });
    expect(mockState.generateBotReply.mock.calls[0][0].calendarBooking).toMatchObject({ mode: 'directa' });

    mockState.loadCalendarForBot.mockResolvedValue({ ...CALENDAR, bookingMode: 'solicitud' });
    await replyToIncomingMessage(prismaMock, { ...BASE, instance: INSTANCE });
    expect(mockState.generateBotReply.mock.calls[1][0].calendarBooking).not.toHaveProperty('mode');
  });
});

describe('replyToIncomingMessage — conversación cifrada', () => {
  const TURNS = [{ role: 'user', content: 'hola', at: 'x' }, { role: 'assistant', content: '¿en qué te ayudo?', at: 'x' }];
  const sealedRow = () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32)); vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on');
    return { id: 'conv_existing', startedAt: new Date('2026-09-07T09:30:00Z'), duration: 60, outcome: null, transcript: sealJson(TURNS) };
  };
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['por inactividad', BASE, mockState.findFirst],
    ['por sesión exacta (web)', { ...BASE, channel: 'web', key: { kind: 'exact' as const, externalSessionId: 's1' } }, mockState.findUnique],
  ])('la continúa con su historial: %s', async (_name, input, find) => {
    find.mockResolvedValue(sealedRow());
    await replyToIncomingMessage(prismaMock, input);
    expect(mockState.generateBotReply.mock.calls[0][0].history).toEqual(TURNS.map(({ role, content }) => ({ role, content })));
    const raw = mockState.update.mock.calls[0][0].data.transcript;
    expect(isSealed(raw)).toBe(true);
    const written = openJson(raw) as unknown[];
    expect(written).toHaveLength(4);
    expect(written.slice(0, 2)).toEqual(TURNS);
  });

  it('sin clave para cifrar contesta un error antes de leer, de llamar a la IA o de guardar', async () => {
    mockState.findFirst.mockResolvedValue(sealedRow());
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    expect(await replyToIncomingMessage(prismaMock, BASE)).toEqual({ ok: false, error: 'personal_text_key_unavailable', conversationId: '' });
    expect(mockState.findFirst).not.toHaveBeenCalled();
    expect(mockState.update).not.toHaveBeenCalled();
    expect(mockState.create).not.toHaveBeenCalled();
    expect(mockState.generateBotReply).not.toHaveBeenCalled();
  });

  it('con el interruptor en off y sin clave guarda en claro una conversación nueva', async () => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'off');
    await replyToIncomingMessage(prismaMock, BASE);
    expect(transcriptOf(mockState.create.mock.calls[0][0])).toHaveLength(2);
  });

  it('con otra clave falla y no toca lo guardado', async () => {
    mockState.findFirst.mockResolvedValue(sealedRow());
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'b2'.repeat(32));
    await expect(replyToIncomingMessage(prismaMock, BASE)).rejects.toThrow('unreadable_personal_text');
    expect(mockState.update).not.toHaveBeenCalled();
    expect(mockState.create).not.toHaveBeenCalled();
    expect(mockState.generateBotReply).not.toHaveBeenCalled();
  });
});

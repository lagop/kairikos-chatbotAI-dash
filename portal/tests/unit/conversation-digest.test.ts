// =============================================================================
// Canales Fase 7 — unit tests for src/lib/conversation-digest.ts.
//
// Covers: due-check logic for both presets (custom_interval and the
// morning/noon/evening slot boundaries), the zero-conversations skip
// (schedule still advances so the cron doesn't retry every tick until
// the next slot), deterministic aggregate counts vs. AI-generated
// summary/highlights, graceful degradation when the AI call fails or is
// skipped, best-effort email that never blocks digest persistence, and
// per-schedule error isolation in the sweep.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  conversationFindMany: vi.fn(),
  digestCreate: vi.fn(),
  scheduleUpdate: vi.fn(),
  scheduleFindMany: vi.fn(),
  clientFindUnique: vi.fn(),
  configStepFindMany: vi.fn(),
  generateConversationDigest: vi.fn(),
  sendConversationDigestEmail: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    chatbotConversation: { findMany: (...args: unknown[]) => mockState.conversationFindMany(...args) },
    conversationDigest: { create: (...args: unknown[]) => mockState.digestCreate(...args) },
    conversationDigestSchedule: {
      update: (...args: unknown[]) => mockState.scheduleUpdate(...args),
      findMany: (...args: unknown[]) => mockState.scheduleFindMany(...args),
    },
    chatbotClient: { findUnique: (...args: unknown[]) => mockState.clientFindUnique(...args) },
    chatbotConfigStep: { findMany: (...args: unknown[]) => mockState.configStepFindMany(...args) },
    // Fase 4 multi-instancia — el nombre del negocio de la cadencia sale del
    // sitio de su contratación.
    clientProduct: {
      findUnique: async () => ({ clientSite: { name: 'Fisio Sur' } }),
    },
  },
}));

vi.mock('@/lib/conversation-summary-ai', () => ({
  generateConversationDigest: (...args: unknown[]) => mockState.generateConversationDigest(...args),
}));

vi.mock('@/lib/conversation-digest-email', () => ({
  sendConversationDigestEmail: (...args: unknown[]) => mockState.sendConversationDigestEmail(...args),
}));

vi.mock('@/lib/observability', () => ({
  logError: (...args: unknown[]) => mockState.logError(...args),
}));

import { isDigestDue, mostRecentSlotBoundary, generateDigestForSchedule, generateDueDigests } from '@/lib/conversation-digest';
import { isSealed, openJson, openText } from '@/lib/personal-text-crypto';

function baseSchedule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sched_1',
    clientId: 'client_1',
    tenantId: 'tenant_1',
    enabled: true,
    preset: 'morning_noon_evening',
    intervalHours: null,
    timezone: 'UTC',
    lastGeneratedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as never;
}

beforeEach(() => {
  mockState.conversationFindMany.mockReset().mockResolvedValue([]);
  mockState.digestCreate.mockReset().mockResolvedValue({});
  mockState.scheduleUpdate.mockReset().mockResolvedValue({});
  mockState.scheduleFindMany.mockReset();
  mockState.clientFindUnique.mockReset().mockResolvedValue({ companyName: 'Clínica Orly', name: 'Orly', email: 'orly@example.com' });
  mockState.configStepFindMany.mockReset().mockResolvedValue([{ payload: { vertical: 'clinica' } }]);
  mockState.generateConversationDigest.mockReset().mockResolvedValue({ ok: true, summaryText: 'Resumen IA', highlights: ['Atender a Ana'] });
  mockState.sendConversationDigestEmail.mockReset().mockResolvedValue({ ok: true, messageId: 'm1' });
  mockState.logError.mockReset();
});

describe('mostRecentSlotBoundary', () => {
  it('finds the most recent slot within the same day', () => {
    const now = new Date('2026-08-19T10:00:00Z');
    const boundary = mostRecentSlotBoundary(now, [9, 13, 18], 'UTC');
    expect(boundary.toISOString()).toBe('2026-08-19T09:00:00.000Z');
  });

  it('falls back to the previous day\'s last slot when before the first slot today', () => {
    const now = new Date('2026-08-19T05:00:00Z');
    const boundary = mostRecentSlotBoundary(now, [9, 13, 18], 'UTC');
    expect(boundary.toISOString()).toBe('2026-08-18T18:00:00.000Z');
  });
});

describe('isDigestDue', () => {
  it('is never due when disabled, regardless of preset or lastGeneratedAt', () => {
    expect(isDigestDue(baseSchedule({ enabled: false, lastGeneratedAt: null }), new Date())).toBe(false);
  });

  it('custom_interval: due when never generated', () => {
    const schedule = baseSchedule({ preset: 'custom_interval', intervalHours: 4, lastGeneratedAt: null });
    expect(isDigestDue(schedule, new Date())).toBe(true);
  });

  it('custom_interval: not due within the configured interval', () => {
    const now = new Date('2026-08-19T12:00:00Z');
    const schedule = baseSchedule({ preset: 'custom_interval', intervalHours: 4, lastGeneratedAt: new Date('2026-08-19T10:00:00Z') });
    expect(isDigestDue(schedule, now)).toBe(false);
  });

  it('custom_interval: due once the configured interval has elapsed', () => {
    const now = new Date('2026-08-19T14:01:00Z');
    const schedule = baseSchedule({ preset: 'custom_interval', intervalHours: 4, lastGeneratedAt: new Date('2026-08-19T10:00:00Z') });
    expect(isDigestDue(schedule, now)).toBe(true);
  });

  it('morning_noon_evening: due when never generated', () => {
    const schedule = baseSchedule({ lastGeneratedAt: null });
    expect(isDigestDue(schedule, new Date('2026-08-19T10:00:00Z'))).toBe(true);
  });

  it('morning_noon_evening: not due when the last digest already covers the most recent slot', () => {
    const now = new Date('2026-08-19T10:00:00Z');
    const schedule = baseSchedule({ lastGeneratedAt: new Date('2026-08-19T09:30:00Z') });
    expect(isDigestDue(schedule, now)).toBe(false);
  });

  it('morning_noon_evening: due once a new slot boundary has passed since the last digest', () => {
    const now = new Date('2026-08-19T13:05:00Z');
    const schedule = baseSchedule({ lastGeneratedAt: new Date('2026-08-19T09:30:00Z') });
    expect(isDigestDue(schedule, now)).toBe(true);
  });
});

describe('generateDigestForSchedule', () => {
  it('does nothing and queries nothing when not due', async () => {
    const now = new Date('2026-08-19T10:00:00Z');
    const schedule = baseSchedule({ lastGeneratedAt: new Date('2026-08-19T09:30:00Z') });
    const result = await generateDigestForSchedule(schedule, now);
    expect(result).toEqual({ generated: false, reason: 'not_due' });
    expect(mockState.conversationFindMany).not.toHaveBeenCalled();
  });

  it('advances lastGeneratedAt but persists nothing when the window has zero conversations', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([]);
    const now = new Date('2026-08-19T10:00:00Z');
    const result = await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), now);
    expect(result).toEqual({ generated: false, reason: 'no_conversations' });
    expect(mockState.digestCreate).not.toHaveBeenCalled();
    expect(mockState.scheduleUpdate).toHaveBeenCalledWith({ where: { id: 'sched_1' }, data: { lastGeneratedAt: now } });
    expect(mockState.generateConversationDigest).not.toHaveBeenCalled();
    expect(mockState.sendConversationDigestEmail).not.toHaveBeenCalled();
  });

  it('computes deterministic aggregate counts from outcome, independent of the AI call', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([
      { startedAt: new Date(), outcome: 'resolved', duration: 60, transcript: null },
      { startedAt: new Date(), outcome: 'escalated', duration: 120, transcript: null },
      { startedAt: new Date(), outcome: 'escalated', duration: 90, transcript: null },
      { startedAt: new Date(), outcome: 'fallback', duration: 30, transcript: null },
    ]);
    const now = new Date('2026-08-19T10:00:00Z');
    const result = await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), now);
    expect(result).toEqual({ generated: true });
    expect(mockState.digestCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalConversations: 4,
          escalatedCount: 2,
          fallbackCount: 1,
          summaryText: 'Resumen IA',
          highlights: ['Atender a Ana'],
        }),
      }),
    );
  });

  describe('cuando falla la IA', () => {
    const at = (time: string) => new Date(`2026-08-19T${time}:00Z`);
    const CONVERSATION = { startedAt: new Date(), outcome: 'escalated', duration: 60, transcript: null };

    it('no escribe al cliente ni mueve el cursor: lo reintenta a los quince minutos', async () => {
      mockState.conversationFindMany.mockResolvedValue([CONVERSATION]);
      mockState.generateConversationDigest.mockResolvedValueOnce({ ok: false, error: 'anthropic_api_error:529:' });
      const schedule = baseSchedule({ id: 'reintenta' });

      await expect(generateDigestForSchedule(schedule, at('10:00'))).resolves.toEqual({ generated: false, reason: 'ai_retry_later' });
      await expect(generateDigestForSchedule(schedule, at('10:05'))).resolves.toEqual({ generated: false, reason: 'ai_retry_later' });
      expect(mockState.generateConversationDigest).toHaveBeenCalledTimes(1);
      expect(mockState.digestCreate).not.toHaveBeenCalled();
      expect(mockState.scheduleUpdate).not.toHaveBeenCalled();
      expect(mockState.sendConversationDigestEmail).not.toHaveBeenCalled();

      await expect(generateDigestForSchedule(schedule, at('10:15'))).resolves.toEqual({ generated: true });
      expect(mockState.digestCreate.mock.calls[0][0].data.summaryText).toBe('Resumen IA');
    });

    it('al tercer fallo deja de insistir y manda los recuentos, sin decir que no hay nada que atender', async () => {
      mockState.conversationFindMany.mockResolvedValue([CONVERSATION]);
      mockState.generateConversationDigest.mockResolvedValue({ ok: false, error: 'x' });
      const schedule = baseSchedule({ id: 'agotado' });
      await generateDigestForSchedule(schedule, at('10:00'));
      await generateDigestForSchedule(schedule, at('10:15'));
      await expect(generateDigestForSchedule(schedule, at('10:30'))).resolves.toEqual({ generated: true });

      expect(mockState.scheduleUpdate).toHaveBeenCalledTimes(1);
      expect(mockState.sendConversationDigestEmail).toHaveBeenCalledWith(
        expect.objectContaining({ escalatedCount: 1, highlights: ['Derivadas a una persona: 1. Míralas en el portal.'] }),
      );
    });
  });

  it('falls back to a degraded summaryText without logging an error when the AI is simply unconfigured', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([{ startedAt: new Date(), outcome: 'resolved', duration: 60, transcript: null }]);
    mockState.generateConversationDigest.mockResolvedValueOnce({ ok: true, skipped: true, reason: 'no_api_key' });
    const result = await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), new Date('2026-08-19T10:00:00Z'));
    expect(result).toEqual({ generated: true });
    expect(mockState.logError).not.toHaveBeenCalled();
  });

  it('sends a best-effort email to the client using the persisted counts', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([{ startedAt: new Date(), outcome: 'escalated', duration: 60, transcript: null }]);
    await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), new Date('2026-08-19T10:00:00Z'));
    expect(mockState.sendConversationDigestEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'orly@example.com', totalConversations: 1, escalatedCount: 1, omitPersonalData: true }),
    );
  });

  it('never sends an email when the client has no email on file', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([{ startedAt: new Date(), outcome: 'resolved', duration: 60, transcript: null }]);
    mockState.clientFindUnique.mockResolvedValueOnce({ companyName: 'X', name: 'X', email: null });
    await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), new Date('2026-08-19T10:00:00Z'));
    expect(mockState.sendConversationDigestEmail).not.toHaveBeenCalled();
  });

  it('a failing email send never throws or blocks the digest from being reported as generated', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([{ startedAt: new Date(), outcome: 'resolved', duration: 60, transcript: null }]);
    mockState.sendConversationDigestEmail.mockRejectedValueOnce(new Error('resend down'));
    const result = await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), new Date('2026-08-19T10:00:00Z'));
    expect(result).toEqual({ generated: true });
  });
});

describe('generateDueDigests', () => {
  it('only sweeps enabled schedules and isolates a per-client failure from the rest', async () => {
    mockState.scheduleFindMany.mockResolvedValueOnce([
      baseSchedule({ id: 'due_1', clientId: 'c1', lastGeneratedAt: null }),
      baseSchedule({ id: 'fails', clientId: 'c2', lastGeneratedAt: null }),
    ]);
    mockState.conversationFindMany
      .mockResolvedValueOnce([{ startedAt: new Date(), outcome: 'resolved', duration: 60, transcript: null }])
      .mockRejectedValueOnce(new Error('db down'));

    const result = await generateDueDigests();
    expect(result).toEqual({ swept: 2, generated: 1 });
    expect(mockState.logError).toHaveBeenCalledWith('conversation_digest.sweep_failed', expect.any(Error), expect.anything());
  });
});

// =============================================================================
// Fase 4 multi-instancia — una cadencia es de UN chatbot. Por cliente, el
// resumen del bot de un negocio habría incluido las conversaciones del otro.
// =============================================================================
describe('generateDigestForSchedule — un chatbot concreto', () => {
  const NOW = new Date('2026-08-19T10:00:00Z');
  const ONE = [{ startedAt: new Date(), outcome: 'resolved', duration: 60, transcript: null }];

  it('resume solo las conversaciones de SU chatbot', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce(ONE);
    await generateDigestForSchedule(baseSchedule({ clientProductId: 'cp_fisio' }), NOW);
    expect(mockState.conversationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ clientId: 'client_1', clientProductId: 'cp_fisio' }),
      }),
    );
  });

  it('guarda el resumen atribuido a su chatbot', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce(ONE);
    await generateDigestForSchedule(baseSchedule({ clientProductId: 'cp_fisio' }), NOW);
    expect(mockState.digestCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ clientProductId: 'cp_fisio' }) }),
    );
  });

  it('firma con el nombre del negocio de ese chatbot, no con el de la empresa', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce(ONE);
    await generateDigestForSchedule(baseSchedule({ clientProductId: 'cp_fisio' }), NOW);
    expect(mockState.generateConversationDigest).toHaveBeenCalledWith(
      expect.objectContaining({ businessName: 'Fisio Sur' }),
    );
  });

  it('una cadencia sin chatbot (anterior a la conversión) resume por cliente, como siempre', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce(ONE);
    await generateDigestForSchedule(baseSchedule({ clientProductId: null }), NOW);
    const where = mockState.conversationFindMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty('clientProductId');
    expect(mockState.generateConversationDigest).toHaveBeenCalledWith(
      expect.objectContaining({ businessName: 'Clínica Orly' }),
    );
  });
});

describe('generateDigestForSchedule — cifrado al guardar', () => {
  beforeEach(() => {
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32));
    vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('guarda el resumen cifrado y el correo lo lleva en claro', async () => {
    mockState.conversationFindMany.mockResolvedValueOnce([{ startedAt: new Date(), outcome: 'answered', duration: 60, transcript: null }]);
    await generateDigestForSchedule(baseSchedule({ lastGeneratedAt: null }), new Date('2026-08-19T10:00:00Z'));
    const { data } = mockState.digestCreate.mock.calls[0][0];
    expect(isSealed(data.summaryText)).toBe(true);
    expect(isSealed(data.highlights)).toBe(true);
    expect(openText(data.summaryText)).toBe('Resumen IA');
    expect(openJson(data.highlights)).toEqual(['Atender a Ana']);
    expect(mockState.sendConversationDigestEmail).toHaveBeenCalledWith(
      expect.objectContaining({ summaryText: 'Resumen IA', highlights: ['Atender a Ana'] }),
    );
  });
});

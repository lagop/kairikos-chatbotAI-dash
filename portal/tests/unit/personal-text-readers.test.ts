// =============================================================================
// Los lectores de textos de personas con la fila cifrada: los que reciben la
// base de datos como parámetro. Los del motor del chat, la bandeja, los avisos
// de cita y el formulario de contacto están en sus propios archivos de test.
// =============================================================================

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calendar = vi.hoisted(() => ({ confirmEvent: vi.fn() }));

vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
vi.mock('@/lib/calendar-provider', () => ({ calendarProvider: () => calendar }));
vi.mock('@/lib/chatbot-calendar', () => ({ getCalendarAccess: async () => ({ ok: true, accessToken: 'tok' }) }));

import { listEnquiriesForPanel } from '@/lib/cartera/enquiries';
import { listBookingsForClient, syncDecisionToCalendar } from '@/lib/chatbot-bookings';
import { listCancellableBookings } from '@/lib/chatbot-booking-cancel';
import { conversationPages } from '@/lib/chatbot-export';
import { loadLeadsForExport } from '@/lib/lead-export';
import { applyLeadEnrichment } from '@/lib/leads';
import { sealJson, sealText, UNREADABLE_TEXT, isSealed, openText } from '@/lib/personal-text-crypto';
import { listDigestCalls } from '@/lib/recall-digest';
import { callPages } from '@/lib/recall-export';
import { resolveDraftWithReply } from '@/lib/recall-voice-capture';
import { listSupportRequests } from '@/lib/support-requests';
import { addressFromLeadSummary } from '@/lib/web-draft-subject';

// Estos tests cifran: la configuración de vitest guarda en claro por defecto.
beforeEach(() => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_WRITES', 'on'));

const NOW = new Date('2026-12-18T10:00:00Z');
const db = (tables: Record<string, unknown>) => tables as unknown as PrismaClient;
const loseKey = () => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', '');

beforeEach(() => vi.stubEnv('PERSONAL_TEXT_ENCRYPTION_KEY', 'a1'.repeat(32)));
afterEach(() => vi.unstubAllEnvs());

describe('exportaciones: descifran, y sin clave fallan en vez de salir incompletas', () => {
  it('conversaciones', async () => {
    const turns = [{ role: 'user', content: 'Hola' }];
    const rows = [{ id: 'c', startedAt: NOW, transcript: sealJson(turns) }];
    const prisma = db({ chatbotConversation: { findMany: async () => rows } });
    expect((await conversationPages(prisma, 'c1').next()).value[0].transcript).toEqual(turns);
    loseKey();
    await expect(conversationPages(prisma, 'c1').next()).rejects.toThrow('unreadable_personal_text');
  });

  it('solicitudes, con las antiguas en claro', async () => {
    const rows = [
      { summary: sealText('Pide implante'), scoreReason: sealText('Urgente') },
      { summary: 'En claro', scoreReason: null },
    ];
    const prisma = db({ lead: { findMany: async () => rows } });
    expect(await loadLeadsForExport(prisma, 'c1')).toEqual([
      { summary: 'Pide implante', scoreReason: 'Urgente' },
      { summary: 'En claro', scoreReason: null },
    ]);
    loseKey();
    await expect(loadLeadsForExport(prisma, 'c1')).rejects.toThrow('unreadable_personal_text');
  });

  it('llamadas', async () => {
    const prisma = db({ callEvent: { findMany: async () => [{ id: 'x', startedAt: NOW, transcript: sealText('Llámame') }] } });
    expect((await callPages(prisma, 's1').next()).value[0].transcript).toBe('Llámame');
    loseKey();
    await expect(callPages(prisma, 's1').next()).rejects.toThrow('unreadable_personal_text');
  });
});

describe('pantallas y avisos: descifran, y sin clave lo dicen', () => {
  it('peticiones de ayuda', async () => {
    const row = {
      id: 's', clientId: 'c', subject: sealText('Asunto'), message: sealText('Mensaje'), status: 'open',
      resolvedByOperatorId: null, resolvedAt: null, createdAt: NOW, client: { name: 'N', companyName: null, email: 'e' },
    };
    const prisma = db({ supportRequest: { findMany: async () => [row] } });
    expect((await listSupportRequests(prisma))[0]).toMatchObject({ subject: 'Asunto', message: 'Mensaje' });
    loseKey();
    expect((await listSupportRequests(prisma))[0]).toMatchObject({ subject: UNREADABLE_TEXT, message: UNREADABLE_TEXT });
  });

  it('consultas de la cartera', async () => {
    const row = {
      id: 'e', kind: 'visit', refs: [], name: null, contact: 'x', lang: 'es', status: 'nuevo', createdAt: NOW, consentAt: NOW, leadId: null,
    };
    const payload = { message: 'Quiero verla' };
    const list = (p: unknown) =>
      listEnquiriesForPanel(db({ carteraEnquiry: { findMany: async () => [{ ...row, payload: p }] }, carteraHome: { findMany: async () => [] } }), 's');
    const sealed = sealJson(payload);
    expect((await list(sealed))[0].summary).toBe((await list(payload))[0].summary);
    loseKey();
    expect((await list(sealed))[0].summary).toBe(UNREADABLE_TEXT);
  });

  it('resumen diario de llamadas', async () => {
    const prisma = db({ callEvent: { findMany: async () => [{ id: 'x', transcript: sealText('Llámame') }, { id: 'y', transcript: null }] } });
    expect((await listDigestCalls(prisma, 's', NOW, NOW)).map((c) => c.transcript)).toEqual(['Llámame', null]);
  });

  it('citas en el portal', async () => {
    const row = {
      id: 'b', status: 'solicitada', serviceName: sealText('Implante'), customerName: sealText('Marta'), startsAt: NOW, endsAt: NOW,
      createdAt: NOW, audits: [], replacesBooking: null,
    };
    const [item] = await listBookingsForClient(db({ chatbotBooking: { findMany: async () => [row] } }), 'c', NOW);
    expect(item).toMatchObject({ serviceName: 'Implante', customerName: 'Marta' });
  });
});

describe('lo que sale hacia fuera no lleva nunca el aviso de ilegible', () => {
  it('las citas que el chat le enumera a la persona van sin servicio', async () => {
    const row = { id: 'b', serviceName: sealText('Implante'), customerName: null };
    const prisma = db({ chatbotBooking: { findMany: async () => [row] } });
    const ask = () => listCancellableBookings(prisma, { clientProductId: 'p', scope: { kind: 'conversation', conversationId: 'c' }, now: NOW });
    expect((await ask())[0].serviceName).toBe('Implante');
    loseKey();
    expect((await ask())[0].serviceName).toBeNull();
  });

  it('la dirección en el borrador de web de un prospecto', () => {
    const stored = sealText('Negocio encontrado en C. Mayor 1, España.');
    expect(addressFromLeadSummary(stored)).toBe('C. Mayor 1');
    loseKey();
    expect(addressFromLeadSummary(stored)).toBeNull();
  });

  it('confirmar una cita ilegible no toca el calendario del negocio', async () => {
    const booking = {
      id: 'b', clientProductId: 'p', calendarProvider: 'google', calendarId: 'c', externalEventId: 'ev', serviceName: sealText('Implante'), customerName: null,
    };
    const prisma = db({ chatbotCalendarConnection: { findUnique: async () => ({ id: 'cal', status: 'active', provider: 'google' }) } });
    calendar.confirmEvent.mockReset().mockResolvedValue({ ok: true });
    expect(await syncDecisionToCalendar(prisma, booking, 'confirmada')).toBe(true);
    expect(calendar.confirmEvent).toHaveBeenCalledWith('tok', 'c', 'ev', 'Cita · Implante');
    calendar.confirmEvent.mockClear();
    loseKey();
    expect(await syncDecisionToCalendar(prisma, booking, 'confirmada')).toBe(false);
    expect(calendar.confirmEvent).not.toHaveBeenCalled();
  });
});

describe('lo que lee para volver a guardar', () => {
  it('completar una solicitud: el mismo motivo no cuenta como cambio y lo guardado no se toca', async () => {
    const stored = { id: 'l', clientId: 'c', tenantId: null, status: 'nuevo', contactEmail: null, contactPhone: null, contactName: null, scoreReason: sealText('Urgente') };
    const update = vi.fn();
    const tx = { lead: { update }, leadAudit: { create: vi.fn() } };
    const prisma = db({ lead: { findUnique: async () => stored }, $transaction: async (fn: (t: unknown) => unknown) => fn(tx) });
    expect((await applyLeadEnrichment(prisma, 'l', { scoreReason: 'Urgente' }, 'x'))?.changed).toBe(false);
    expect((await applyLeadEnrichment(prisma, 'l', { scoreReason: 'Otro' }, 'x'))?.changed).toBe(true);
    loseKey();
    expect((await applyLeadEnrichment(prisma, 'l', { contactName: 'Ana' }, 'x'))?.changed).toBe(true);
    expect(update.mock.calls[2][0].data.scoreReason).toBe(stored.scoreReason);
  });

  it('una nota de voz confirmada crea el trabajo con lo dictado; ilegible, no crea nada', async () => {
    const draft = {
      id: 'd', clientId: 'c', tenantId: null, subscriptionId: 's', contactId: null, kind: 'job', createdAt: NOW,
      expiresAt: new Date(NOW.getTime() + 60_000),
      extracted: sealJson({ kind: 'job', serviceType: 'Caldera', amount: 80, currency: 'EUR', nextServiceMonths: null }),
      transcript: sealText('He revisado la caldera'),
    };
    const create = vi.fn(async (_args: { data: Record<string, unknown> }) => ({ id: 'j' }));
    const update = vi.fn();
    const prisma = db({ jobCaptureDraft: { findFirst: async () => draft, update }, job: { create } });
    const confirm = () => resolveDraftWithReply(prisma, { subscriptionId: 's', text: 'sí', now: NOW });
    expect(await confirm()).toMatchObject({ status: 'created' });
    const { data } = create.mock.calls[0][0];
    expect(data).toMatchObject({ serviceType: 'Caldera' });
    // Desde la PR 6 también se guarda cifrado.
    expect(isSealed(data.rawCapture)).toBe(true);
    expect(openText(data.rawCapture as string)).toBe('He revisado la caldera');
    create.mockClear();
    update.mockClear();
    loseKey();
    await expect(confirm()).rejects.toThrow('unreadable_personal_text');
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

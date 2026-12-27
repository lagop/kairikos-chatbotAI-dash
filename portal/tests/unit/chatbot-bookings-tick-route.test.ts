// =============================================================================
// Citas, fase C — GET /api/cron/chatbot-bookings-tick: CRON_SECRET delante, y
// el fallo de un trabajo no se lleva el otro.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  authorized: vi.fn(),
  ensureBookingTemplatesSubmitted: vi.fn(),
  sendDueBookingReminders: vi.fn(),
  dueEvery: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ prisma: {}, isDatabaseConfigured: true }));
vi.mock('@/lib/cron-auth', () => ({ isAuthorizedCronRequest: () => m.authorized() }));
vi.mock('@/lib/chatbot-booking-notices', () => ({
  ensureBookingTemplatesSubmitted: (...a: unknown[]) => m.ensureBookingTemplatesSubmitted(...a),
  sendDueBookingReminders: (...a: unknown[]) => m.sendDueBookingReminders(...a),
}));
vi.mock('@/lib/tick-cadence', () => ({ dueEvery: () => m.dueEvery() }));
vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));

import { GET } from '@/app/api/cron/chatbot-bookings-tick/route';

const req = () => new NextRequest('http://localhost/api/cron/chatbot-bookings-tick');

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.authorized.mockReturnValue(true);
  m.dueEvery.mockReturnValue(true);
  m.ensureBookingTemplatesSubmitted.mockResolvedValue({ connections: 0, submitted: 0, failed: 0 });
  m.sendDueBookingReminders.mockResolvedValue({ considered: 1, sent: 1, skipped: 0, failed: 0 });
});

describe('GET /api/cron/chatbot-bookings-tick', () => {
  it('sin CRON_SECRET, 401 y no hace nada', async () => {
    m.authorized.mockReturnValue(false);
    expect((await GET(req())).status).toBe(401);
    expect(m.sendDueBookingReminders).not.toHaveBeenCalled();
  });

  it('corre los dos trabajos y devuelve lo que hicieron', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      templates: { connections: 0, submitted: 0, failed: 0 },
      reminders: { considered: 1, sent: 1, skipped: 0, failed: 0 },
    });
  });

  it('entre medias solo van los recordatorios: a Meta no se le pregunta cada minuto', async () => {
    m.dueEvery.mockReturnValue(false);
    await GET(req());
    expect(m.sendDueBookingReminders).toHaveBeenCalledTimes(1);
    expect(m.ensureBookingTemplatesSubmitted).not.toHaveBeenCalled();
  });

  it('si las plantillas fallan, los recordatorios salen igual', async () => {
    m.ensureBookingTemplatesSubmitted.mockRejectedValue(new Error('meta caída'));
    const body = await (await GET(req())).json();
    expect(body.templates).toEqual({ error: 'failed' });
    expect(body.reminders.sent).toBe(1);
  });
});

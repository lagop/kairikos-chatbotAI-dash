// 26/12/2026 — las rutas del admin que desde la auditoría previa al lanzamiento
// piden TOTP reciente. Con una sesión válida pero sin él, ninguna puede llegar
// ni a leer la base de datos: el prisma de aquí revienta si se toca.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/prisma', () => ({
  isDatabaseConfigured: true,
  prisma: new Proxy(
    {},
    {
      get(_t, key) {
        // `then` lo mira el propio import dinámico.
        if (typeof key === 'symbol' || key === 'then') return undefined;
        throw new Error(`se ha tocado prisma.${key} sin segundo factor`);
      },
    },
  ),
}));
vi.mock('@/lib/operator-session', () => ({
  authenticateAdminRequest: async () => ({ ok: true, sessionId: 's', operatorId: 'op_1' }),
}));
vi.mock('@/lib/operator-totp-stepup', () => ({
  requireTotpStepUp: async () => ({ ok: false, status: 403, error: 'totp_step_up_required' }),
}));

const UUID = '11111111-1111-4111-8111-111111111111';
const ROUTES: [string, string, Record<string, string>][] = [
  ['recall/numbers/[id]/release', 'POST', { id: UUID }],
  ['billing/checkout', 'POST', {}],
  ['settings/promotions/[promotionCodeId]', 'DELETE', { promotionCodeId: 'promo_1' }],
  ['settings/meta/config-ids', 'POST', {}],
  ['settings/twilio/regulatory-ids', 'POST', {}],
  ['web/[clientProductId]/custom-care', 'POST', { clientProductId: UUID }],
  ['web/[clientProductId]/custom-care', 'DELETE', { clientProductId: UUID }],
  ['client-products/[id]/change-tier', 'POST', { id: UUID }],
  ['clients/[id]/trigger-password-reset', 'POST', { id: 'c1' }],
  ['clients/[id]/password', 'POST', { id: 'c1' }],
  ['websites/[websiteId]/publish', 'POST', { websiteId: UUID }],
  ['websites/[websiteId]/rollback', 'POST', { websiteId: UUID }],
  ['conversations/export', 'GET', {}],
  ['recall/[subscriptionId]/export', 'GET', { subscriptionId: UUID }],
  ['cartera/[siteId]/exportar', 'GET', { siteId: UUID }],
  ['villas/export', 'GET', {}],
];

describe('sin TOTP reciente', () => {
  it.each(ROUTES)('%s %s → 403 y no hace nada', async (route, method, params) => {
    const mod = (await import(/* @vite-ignore */ join(process.cwd(), `src/app/api/admin/portal/${route}/route.ts`))) as Record<string, (...a: unknown[]) => Promise<Response>>;
    const req = new NextRequest(`https://portal.test/api/admin/portal/${route}?clientId=c1&tipo=villas`, {
      method,
      ...(method === 'GET' ? {} : { body: '{}' }),
    });
    const res = await mod[method](req, { params: Promise.resolve(params) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'totp_step_up_required' });
  });
});

// La otra mitad: un botón que no sabe abrir el modal simplemente deja de
// funcionar. No hay arnés de componentes, así que se mira que la llamada pase
// por el hook que sí sabe.
describe('los botones que las llaman saben pedir el código', () => {
  const src = (path: string) => readFileSync(join(process.cwd(), 'src', path), 'utf8').replace(/\r\n/g, '\n');

  it.each([
    ['components/admin/RecallReleaseNumberButton.tsx', '/release`'],
    ['components/admin/PromotionCodesPanel.tsx', 'settings/promotions/${'],
    ['components/portal/MetaCredentialsPanel.tsx', 'settings/meta/config-ids'],
    ['components/portal/TwilioCredentialsPanel.tsx', 'settings/twilio/regulatory-ids'],
    ['components/admin/CustomCarePanel.tsx', '/custom-care`'],
    ['components/admin/ProductAssignment.tsx', '/change-tier`'],
    ['components/admin/ClientWebsitePanel.tsx', '/publish`'],
    ['components/portal/SiteContentEditor.tsx', '/publish`'],
  ])('%s llama con stepUpFetch y pinta el modal', (file, url) => {
    const code = src(file);
    const line = code.split('\n').find((l) => l.includes(url) && l.includes('etch('));
    expect(line, `no se encuentra la llamada a ${url}`).toBeDefined();
    expect(line).toContain('stepUpFetch(');
    expect(code).toContain('{stepUpModal}');
  });

  it('las exportaciones no se enlazan con un <a>: un 403 se guardaría como si fuera el CSV', () => {
    const page = src('app/admin/portal/[clientId]/page.tsx');
    expect(page).toContain('<StepUpDownloadLink');
    expect(page).not.toMatch(/<a\s[^>]*\/export\?/);
    expect(existsSync(join(process.cwd(), 'src/components/admin/StepUpDownloadLink.tsx'))).toBe(true);
  });
});

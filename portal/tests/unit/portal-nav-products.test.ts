import { beforeEach, describe, expect, it, vi } from 'vitest';

const access = vi.hoisted(() => ({
  isProductContracted: vi.fn(),
  canAccessWebProduct: vi.fn(),
  hasLeadsInboxAccess: vi.fn(),
  hasGoogleBusinessConnectAccess: vi.fn(),
}));
vi.mock('@/lib/client-product-access', () => ({
  isProductContracted: access.isProductContracted,
  canAccessWebProduct: access.canAccessWebProduct,
}));
vi.mock('@/lib/leads', () => ({ hasLeadsInboxAccess: access.hasLeadsInboxAccess }));
vi.mock('@/lib/google-business', () => ({ hasGoogleBusinessConnectAccess: access.hasGoogleBusinessConnectAccess }));

import { hasBookingsSection, loadPortalNavProducts } from '@/lib/portal-nav-access';
import { isPortalPageWithoutNav, portalNavFor } from '@/lib/portal-nav';
import { isAdminPageWithoutNav } from '@/lib/admin-nav';
import { adminLoginPathFor, afterAdminLoginPath } from '@/lib/login-return';

const hrefs = (options: Parameters<typeof portalNavFor>[0]) => portalNavFor(options).map((i) => i.href);

describe('portalNavFor con productos', () => {
  it('enseña lo contratado y deja el resto en «Añadir producto»', () => {
    const nav = hrefs({ products: ['recall'] });
    expect(nav).toContain('/portal/llamadas');
    expect(nav).toContain('/portal/productos');
    for (const hidden of ['/portal/status', '/portal/conversations', '/portal/canales', '/portal/web', '/portal/seo', '/portal/leads', '/portal/resenas']) {
      expect(nav).not.toContain(hidden);
    }
  });

  it('lo que no es de ningún producto sale siempre', () => {
    expect(hrefs({ products: [] })).toEqual(['/portal', '/portal/asistente', '/portal/productos', '/portal/billing', '/portal/support']);
  });

  it('sin saber qué tiene, salen todos', () => {
    expect(hrefs({ products: null })).toEqual(hrefs({}));
    expect(hrefs({})).toContain('/portal/llamadas');
  });

  it('Citas va detrás del grupo del chatbot, y villas sale aunque no tenga web', () => {
    const nav = hrefs({ products: ['chatbot'], citas: true, villas: true });
    expect(nav.indexOf('/portal/citas')).toBe(nav.indexOf('/portal/canales') + 1);
    expect(nav).toContain('/portal/villas');
    expect(hrefs({ products: ['chatbot'] })).not.toContain('/portal/citas');
  });
});

describe('loadPortalNavProducts', () => {
  const findMany = vi.fn();
  const prisma = { clientProduct: { findMany } } as never;

  beforeEach(() => {
    for (const fn of Object.values(access)) fn.mockReset().mockResolvedValue(false);
    findMany.mockReset().mockResolvedValue([]);
  });

  it('un producto en pausa sigue en el menú', async () => {
    access.isProductContracted.mockImplementation(async (_p: unknown, _c: string, code: string) => code === 'chatbot');
    findMany.mockResolvedValue([{ product: { code: 'recall' } }, { product: { code: 'prospecting' } }, { product: { code: 'web_care' } }]);
    expect((await loadPortalNavProducts(prisma, 'c1')).sort()).toEqual(['chatbot', 'leads', 'recall']);
  });

  it('si falla una consulta lanza, para que el layout enseñe todo', async () => {
    access.hasLeadsInboxAccess.mockRejectedValue(new Error('timeout'));
    await expect(loadPortalNavProducts(prisma, 'c1')).rejects.toThrow('timeout');
  });
});

describe('hasBookingsSection', () => {
  const db = (calendar: unknown, booking: unknown) =>
    ({
      chatbotCalendarConnection: { findFirst: vi.fn().mockResolvedValue(calendar) },
      chatbotBooking: { findFirst: vi.fn().mockResolvedValue(booking) },
    }) as never;

  it('con la agenda encendida o con alguna cita', async () => {
    expect(await hasBookingsSection(db({ id: '1' }, null), 'c')).toBe(true);
    expect(await hasBookingsSection(db(null, { id: '1' }), 'c')).toBe(true);
    expect(await hasBookingsSection(db(null, null), 'c')).toBe(false);
  });
});

describe('pantallas sin menú', () => {
  it('las de acceso, y no las que se les parecen', () => {
    for (const p of ['/portal/login', '/portal/reset-password', '/portal/verify-email', '/portal/setup-password/x']) expect(isPortalPageWithoutNav(p)).toBe(true);
    for (const p of ['/portal', '/portal/leads', '/portal/login-raro']) expect(isPortalPageWithoutNav(p)).toBe(false);
    expect(isAdminPageWithoutNav('/admin/login')).toBe(true);
    expect(isAdminPageWithoutNav('/admin/portal/clients')).toBe(false);
  });
});

describe('volver a la página del panel tras entrar', () => {
  it('recuerda la página pedida', () => {
    expect(adminLoginPathFor('/admin/portal/leads')).toBe('/admin/login?next=%2Fadmin%2Fportal%2Fleads');
    expect(afterAdminLoginPath('/admin/portal/leads?x=1')).toBe('/admin/portal/leads?x=1');
  });

  it('no saca del panel', () => {
    for (const next of ['https://malo.example', '//malo.example', '/portal/billing', '/admin/logout', '/admin/portalx', null]) {
      expect(afterAdminLoginPath(next)).toBe('/admin/portal/clients');
    }
    expect(adminLoginPathFor('//malo.example')).toBe('/admin/login?next=%2Fadmin%2Fportal%2Fclients');
  });
});

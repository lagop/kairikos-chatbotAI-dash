import { describe, it, expect, vi, beforeEach } from 'vitest';
import { afterLoginPath, loginPathFor } from '@/lib/login-return';

const mockState = vi.hoisted(() => ({ pathname: null as string | null }));

vi.mock('../../auth', () => ({ auth: async () => null }));
vi.mock('@/lib/prisma', () => ({ prisma: {}, isDatabaseConfigured: true }));
vi.mock('@/lib/portal-session', () => ({ isPortalDevMock: () => false }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: (name: string) => (name === 'x-pathname' ? mockState.pathname : null) }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
  unstable_rethrow: () => undefined,
}));

import { requirePortalSession } from '@/lib/session';

describe('volver a donde ibas después de iniciar sesión', () => {
  beforeEach(() => {
    mockState.pathname = null;
  });

  it('sin sesión, requirePortalSession recuerda la conversación del correo', async () => {
    mockState.pathname = '/portal/conversations/conv_1';
    await expect(requirePortalSession()).rejects.toThrow('redirect:/portal/login?next=%2Fportal%2Fconversations%2Fconv_1');
  });

  it('sin ruta conocida, va al acceso de siempre', async () => {
    await expect(requirePortalSession()).rejects.toThrow(/^redirect:\/portal\/login$/);
  });

  it('el ida y vuelta termina en la misma página', () => {
    const login = new URL(loginPathFor('/portal/conversations/conv_1'), 'https://portal.example');
    expect(afterLoginPath(login.searchParams.get('next'))).toBe('/portal/conversations/conv_1');
  });

  it('conserva el ancla de la solicitud', () => {
    expect(afterLoginPath('/portal/leads', '#solicitud-abc')).toBe('/portal/leads#solicitud-abc');
    expect(afterLoginPath('/portal/leads#a', '#b')).toBe('/portal/leads#a');
  });

  it.each([null, '', 'https://evil.example', '//evil.example', '/\\evil.example', '/admin/portal', '/portal/../admin/portal', '/portalfalso', '/portal/login?next=/portal/login', '/portal/sin-acceso'])(
    'con %j va a la portada',
    (next) => {
      expect(afterLoginPath(next, '#x')).toBe('/portal');
    },
  );
});

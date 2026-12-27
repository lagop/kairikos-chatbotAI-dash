import { createHash } from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@/lib/observability', () => ({ logError: vi.fn() }));
import { hashIp } from '@/lib/ip-hash';

afterEach(() => vi.unstubAllEnvs());

describe('hashIp', () => {
  it('la misma IP da el mismo hash, que es lo que permite contar', () => {
    expect(hashIp('88.1.2.3')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashIp('88.1.2.3')).toBe(hashIp('88.1.2.3'));
    expect(hashIp('88.1.2.3')).not.toBe(hashIp('88.1.2.4'));
  });

  // El caso de producción: la variable declarada y vacía.
  it('con la sal vacía o en blanco usa una clave derivada del secreto de sesión', () => {
    vi.stubEnv('AUTH_SECRET', 'secreto-uno');
    vi.stubEnv('PUBLIC_DRAFT_IP_SALT', '');
    const empty = hashIp('88.1.2.3');
    vi.stubEnv('PUBLIC_DRAFT_IP_SALT', '   ');
    expect(hashIp('88.1.2.3')).toBe(empty);
    // Quien robe la tabla no la deshace probando las IPv4 sin clave…
    const guesses = ['88.1.2.3', ':88.1.2.3', 'kairikos-public-draft:88.1.2.3'];
    for (const g of guesses) expect(createHash('sha256').update(g).digest('hex')).not.toBe(empty);
    // …porque depende de un secreto.
    vi.stubEnv('AUTH_SECRET', 'secreto-dos');
    expect(hashIp('88.1.2.3')).not.toBe(empty);
  });

  it('si la variable tiene algo, manda ella', () => {
    vi.stubEnv('AUTH_SECRET', 'secreto-uno');
    vi.stubEnv('PUBLIC_DRAFT_IP_SALT', 'sal-propia');
    const own = hashIp('88.1.2.3');
    vi.stubEnv('AUTH_SECRET', 'secreto-dos');
    expect(hashIp('88.1.2.3')).toBe(own);
  });

  it('cambiar de dirección dentro de la misma línea IPv6 no estrena cupo', () => {
    expect(hashIp('2001:db8:1:2::1')).toBe(hashIp('2001:db8:1:2:ffff::9'));
  });
});

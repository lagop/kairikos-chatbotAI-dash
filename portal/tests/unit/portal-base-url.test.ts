import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { portalBaseUrl } from '@/lib/portal-base-url';

const REAL = 'https://portal.kairikos.cloud';
afterEach(() => vi.unstubAllEnvs());

describe('portalBaseUrl', () => {
  it('vacía o con espacios cuenta como ausente, y sale sin barra final', () => {
    for (const empty of ['', '  ']) {
      vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', empty);
      expect(portalBaseUrl()).toBe(REAL);
    }
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://x.test/');
    expect(portalBaseUrl('http://localhost:3000')).toBe('https://x.test');
  });

  it('el servidor local solo vale fuera de producción', () => {
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', '');
    expect(portalBaseUrl('http://localhost:3000')).toBe('http://localhost:3000');
    vi.stubEnv('NODE_ENV', 'production');
    expect(portalBaseUrl('http://localhost:3000')).toBe(REAL);
  });

  it('nadie vuelve a escribir el dominio equivocado ni un valor de reserva con ??', () => {
    const offenders = ['lib', 'app/api'].flatMap((dir) => {
      const root = join(process.cwd(), 'src', dir);
      return (readdirSync(root, { recursive: true }) as string[])
        .filter((f) => /\.tsx?$/.test(f))
        .filter((f) => /portal\.kairikos\.com|NEXT_PUBLIC_PORTAL_URL\s*\?\?\s*['"]http/.test(readFileSync(join(root, f), 'utf8')));
    });
    expect(offenders).toEqual([]);
  });
});

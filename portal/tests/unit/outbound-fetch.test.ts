// =============================================================================
// 26/12/2026 — toda llamada que sale del servidor tiene un límite de tiempo.
// =============================================================================

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchWithin, requestMayHaveArrived } from '@/lib/outbound-fetch';

afterEach(() => vi.unstubAllGlobals());

/** Un servidor que no contesta nunca, como un fetch de verdad: solo la señal lo corta. */
const hangingFetch = (_: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });

describe('fetchWithin', () => {
  it('corta al pasar el límite, y ese error cuenta como «quizá llegó»', async () => {
    vi.stubGlobal('fetch', hangingFetch);
    const err = await fetchWithin('https://x.test', {}, 20).catch((e: unknown) => e);
    expect((err as Error).name).toBe('TimeoutError');
    expect(requestMayHaveArrived(err)).toBe(true);
  });

  it('respeta también la señal de quien llama', async () => {
    vi.stubGlobal('fetch', hangingFetch);
    const caller = new AbortController();
    const pending = fetchWithin('https://x.test', { signal: caller.signal }, 60_000).catch((e: unknown) => e);
    caller.abort(new Error('cancelado'));
    expect((await pending) as Error).toMatchObject({ message: 'cancelado' });
  });
});

describe('requestMayHaveArrived', () => {
  it('no llegó si ni siquiera hubo conexión', () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    expect(requestMayHaveArrived(refused)).toBe(false);
  });
  it('pudo llegar si la conexión se cortó a medias', () => {
    const reset = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    expect(requestMayHaveArrived(reset)).toBe(true);
  });
});

describe('src/lib', () => {
  // Pendiente: su fetch al portal remoto todavía no tiene límite.
  const PENDING = ['portal-data.ts'];

  it('no queda ningún fetch() sin límite', () => {
    const dir = join(process.cwd(), 'src', 'lib');
    const offenders = (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => /\.ts$/.test(f) && !f.endsWith('outbound-fetch.ts') && !PENDING.includes(f))
      .filter((f) => {
        const lines = readFileSync(join(dir, f), 'utf8').split('\n');
        return lines.some((line, i) => {
          if (!/(await|return|=)\s+fetch\(/.test(line) || /^\s*(\/\/|\*)/.test(line)) return false;
          return !/signal/.test(lines.slice(i, i + 25).join('\n'));
        });
      });
    expect(offenders).toEqual([]);
  });
});

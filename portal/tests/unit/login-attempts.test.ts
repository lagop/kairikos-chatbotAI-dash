import { describe, it, expect, vi, afterEach } from 'vitest';
import { LoginAttemptGuard } from '@/lib/login-attempts';
import { rateLimitIpKey } from '@/lib/client-ip';
import { verifyAgainstDummy } from '@/lib/operator-crypto';

const LIMITS = { perIp: 20, perEmailAndIp: 5, perEmailHourly: 30 };
const VICTIM = 'lucia@kairikos.com';

afterEach(() => vi.useRealTimers());

describe('LoginAttemptGuard', () => {
  it('quien prueba desde una IP se bloquea a sí mismo, no a la dueña de la cuenta', () => {
    const g = new LoginAttemptGuard(LIMITS);
    const attack = Array.from({ length: 200 }, () => g.take(VICTIM, '203.0.113.9'));
    expect(attack.filter(Boolean)).toHaveLength(5);
    expect(g.take(VICTIM, '198.51.100.1')).toBe(true);
  });

  it('repartir los intentos entre muchas IP choca con el tope por email', () => {
    const g = new LoginAttemptGuard(LIMITS);
    let passed = 0;
    for (let ip = 0; ip < 200; ip++) for (let n = 0; n < 5; n++) if (g.take(VICTIM, `10.0.${ip}.1`)) passed++;
    expect(passed).toBe(30);
  });

  it('y ni así deja fuera a quien ya había entrado desde su IP', () => {
    const g = new LoginAttemptGuard(LIMITS);
    expect(g.take(VICTIM, '198.51.100.1')).toBe(true);
    g.succeed(VICTIM, '198.51.100.1');
    for (let ip = 0; ip < 50; ip++) g.take(VICTIM, `10.0.${ip}.1`);
    expect(g.take(VICTIM, '198.51.100.2')).toBe(false);
    expect(g.take(VICTIM, '198.51.100.1')).toBe(true);
  });

  it('la IP conocida sigue teniendo su tope: no es barra libre', () => {
    const g = new LoginAttemptGuard(LIMITS);
    g.take(VICTIM, '198.51.100.1');
    g.succeed(VICTIM, '198.51.100.1');
    const tries = Array.from({ length: 20 }, () => g.take(VICTIM, '198.51.100.1'));
    expect(tries.filter(Boolean)).toHaveLength(5);
  });

  it('una IP sin identificar nunca se recuerda como conocida', () => {
    const g = new LoginAttemptGuard({ ...LIMITS, perEmailHourly: 1 });
    g.take(VICTIM, 'unknown');
    g.succeed(VICTIM, 'unknown');
    expect(g.take(VICTIM, 'unknown')).toBe(true);
    expect(g.take(VICTIM, 'unknown')).toBe(false);
  });

  it('entrar bien no gasta intentos', () => {
    const g = new LoginAttemptGuard(LIMITS);
    for (let i = 0; i < 100; i++) {
      expect(g.take(VICTIM, '198.51.100.1')).toBe(true);
      g.succeed(VICTIM, '198.51.100.1');
    }
  });

  it('el bloqueo por email + IP se levanta a los 15 minutos', () => {
    vi.useFakeTimers();
    const g = new LoginAttemptGuard(LIMITS);
    for (let i = 0; i < 6; i++) g.take(VICTIM, '203.0.113.9');
    expect(g.take(VICTIM, '203.0.113.9')).toBe(false);
    vi.advanceTimersByTime(15 * 60_000 + 1);
    expect(g.take(VICTIM, '203.0.113.9')).toBe(true);
  });
});

describe('rateLimitIpKey', () => {
  it('en IPv6 cuenta la línea (/64), no cada dirección', () => {
    expect(rateLimitIpKey('2001:db8:0:1::1')).toBe(rateLimitIpKey('2001:0DB8:0000:0001:aaaa:bbbb:cccc:dddd'));
    expect(rateLimitIpKey('2001:db8:0:1::1')).not.toBe(rateLimitIpKey('2001:db8:0:2::1'));
  });
  it('en IPv4, tal cual, también si llega dentro de una IPv6', () => {
    expect(rateLimitIpKey('203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitIpKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(rateLimitIpKey('unknown')).toBe('unknown');
  });
});

describe('verifyAgainstDummy', () => {
  it('hace el trabajo de un argon2 y nunca da por buena una contraseña', async () => {
    await verifyAgainstDummy('calentar');
    expect(await verifyAgainstDummy('lo-que-sea')).toBe(false);
  });
});

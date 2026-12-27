import { describe, it, expect } from 'vitest';
import { allowWrite, REQUESTS_PER_HOUR, REQUESTS_PER_IP_HOUR, REQUESTS_PER_IP_HOUR_ALL_SITES } from '@/lib/villas/public-http';

describe('allowWrite', () => {
  it('quien machaca el formulario se bloquea a sí mismo, no a la villa', () => {
    const attack = Array.from({ length: 500 }, () => allowWrite('vil_a', '203.0.113.9'));
    expect(attack.filter(Boolean)).toHaveLength(REQUESTS_PER_IP_HOUR);
    expect(allowWrite('vil_a', '198.51.100.1')).toBe(true);
  });

  it('repartirlo entre varias webs tampoco da cupo sin fin', () => {
    let ok = 0;
    for (let site = 0; site < 30; site++) for (let n = 0; n < 5; n++) if (allowWrite(`vil_s${site}`, '203.0.113.10')) ok++;
    expect(ok).toBe(REQUESTS_PER_IP_HOUR_ALL_SITES);
  });

  it('desde muchas IP sigue habiendo un tope por web', () => {
    let ok = 0;
    for (let ip = 0; ip < 200; ip++) if (allowWrite('vil_b', `10.1.${ip}.1`)) ok++;
    expect(ok).toBe(REQUESTS_PER_HOUR);
  });
});

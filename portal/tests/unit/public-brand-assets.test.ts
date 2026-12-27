import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const asset = (path: string) => readFileSync(join(process.cwd(), 'public', path));
const pngSize = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

describe('iconos y tarjeta para compartir', () => {
  it('favicon.ico es un ICO de verdad, con 16, 32 y 48', () => {
    const ico = asset('favicon.ico');
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 3]);
    let end = 6 + 16 * 3;
    [16, 32, 48].forEach((size, i) => {
      const at = 6 + 16 * i;
      const length = ico.readUInt32LE(at + 8);
      const offset = ico.readUInt32LE(at + 12);
      expect(ico[at]).toBe(size);
      expect(offset).toBe(end);
      expect(pngSize(ico.subarray(offset))).toEqual([size, size]);
      end += length;
    });
    expect(end).toBe(ico.length);
  });

  it('la calculadora lleva imagen al compartirla y no repite la marca en el título', async () => {
    const { metadata } = await import('@/app/calculadora/page');
    expect(metadata.title).toEqual({ absolute: '¿Cuánto te cuestan las llamadas que no contestas? — Kairikos' });
    const [image] = metadata.openGraph!.images as { url: string }[];
    expect(pngSize(asset(image.url))).toEqual([1200, 630]);
  });
});

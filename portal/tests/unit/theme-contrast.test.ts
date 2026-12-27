import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Contraste de los tokens de globals.css (WCAG 2.1: 4,5:1 en texto, 3:1 en el
// borde de un campo). Se calcula sobre el archivo de verdad: el placeholder al
// 70 % y el violeta del tema oscuro no llegaban y nadie lo veía a ojo.

type Rgb = [number, number, number];
const css = readFileSync(join(__dirname, '../../src/app/globals.css'), 'utf8');

function tokens(selector: string): Record<string, Rgb> {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries(
    [...block.matchAll(/--kairikos-([\w-]+):\s*(\d+) (\d+) (\d+);/g)].map((m) => [m[1], [+m[2], +m[3], +m[4]] as Rgb]),
  );
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha)) as Rgb;

const WHITE: Rgb = [255, 255, 255];
const BACKGROUNDS = ['bg', 'surface', 'surface2'];

describe.each([
  ['claro', ":root[data-theme='light']"],
  ['oscuro', ":root[data-theme='dark']"],
])('tema %s', (_name, selector) => {
  const t = tokens(selector);

  it.each(['text', 'muted', 'accent', 'accent2', 'success', 'warning', 'danger'])('texto «%s» sobre cualquier fondo', (token) => {
    for (const bg of BACKGROUNDS) expect(contrast(t[token], t[bg]), `${token} sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['success', 'warning', 'danger'])('etiqueta «%s»: el texto sobre su propio tinte al 10 %%', (token) => {
    for (const bg of BACKGROUNDS) expect(contrast(t[token], over(t[token], t[bg], 0.1)), `${token}/10 en ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it('botón principal, también al pasar por encima', () => {
    expect(contrast(WHITE, t['accent-solid'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(WHITE, over(t['accent-solid'], t.surface, 0.9))).toBeGreaterThanOrEqual(4.5);
  });

  it('borde de los campos', () => {
    for (const bg of BACKGROUNDS) expect(contrast(t.input, t[bg]), bg).toBeGreaterThanOrEqual(3);
  });
});

it('sin data-theme los colores son los del tema claro', () => {
  expect(tokens(':root')).toEqual(tokens(":root[data-theme='light']"));
});

it('el placeholder va sin transparencia', () => {
  expect(css).not.toMatch(/placeholder:text-kairikos-muted\/\d+/);
});

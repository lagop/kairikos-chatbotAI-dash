// =============================================================================
// El límite de Hostinger para las variables del despliegue (21/12/2026).
//
// hostinger/deploy-on-vps manda `environment-variables` de deploy.yml a la API
// de Hostinger, que rechaza con 422 cualquier valor de más de 8.192 caracteres
// («The environment field must not be greater than 8192 characters»). Cuenta
// TODO lo que hay dentro del bloque, comentarios incluidos: el 21/12/2026 la
// variable PERSONAL_TEXT_ENCRYPTION_KEY lo hizo rebasar y ningún despliegue
// pasaba, aunque las variables en sí ocupaban menos de la mitad (el resto eran
// 4.314 caracteres de comentarios). Las notas van ahora encima del bloque.
//
// Los valores reales de secretos y variables no se conocen aquí, así que se
// estima por lo alto: cada ${{ ... }} cuenta como 80 caracteres (las claves
// hex son 64; hoy el valor medio real ronda los 50). Si este test falla, el
// siguiente despliegue estará cerca del límite: recorta antes de añadir más.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const LIMITE_HOSTINGER = 8192;
const MARGEN = 1000;
const POR_SUSTITUCION = 80;

function bloqueDeVariables(): string[] {
  const lineas = readFileSync(join(process.cwd(), '..', '.github/workflows/deploy.yml'), 'utf8').replace(/\r\n/g, '\n').split('\n');
  const i = lineas.findIndex((l) => /^\s*environment-variables:\s*\|\s*$/.test(l));
  expect(i, 'deploy.yml tiene un bloque environment-variables').toBeGreaterThan(-1);
  const sangria = lineas[i + 1].match(/^\s*/)![0].length;
  const bloque: string[] = [];
  for (let j = i + 1; j < lineas.length; j++) {
    const l = lineas[j];
    if (l.trim() === '' || l.match(/^\s*/)![0].length < sangria) break;
    bloque.push(l.slice(sangria));
  }
  return bloque;
}

describe('las variables del despliegue caben en el límite de Hostinger', () => {
  it('no hay comentarios dentro del bloque: Hostinger también los cuenta', () => {
    expect(bloqueDeVariables().filter((l) => l.trimStart().startsWith('#'))).toEqual([]);
  });

  it('cada línea es NOMBRE=valor', () => {
    for (const l of bloqueDeVariables()) expect(l).toMatch(/^[A-Z0-9_]+=/);
  });

  it(`el tamaño estimado deja al menos ${MARGEN} caracteres de margen`, () => {
    const estimado = bloqueDeVariables()
      .map((l) => l.replace(/\$\{\{[^}]*\}\}/g, 'x'.repeat(POR_SUSTITUCION)))
      .join('\n').length;
    expect(estimado).toBeLessThan(LIMITE_HOSTINGER - MARGEN);
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 24/12/2026 — una plantilla solo puede llevar UN <script>, dentro del marco
// (site-template-validate.ts), y el de Hogaza junta cuatro cosas: GSAP y
// ScrollTrigger, la hogaza en WebGL y el comportamiento de la página. Escritas
// en un único archivo de 150 KB no se podrían ni leer ni comparar con las
// originales, así que cada una vive en el suyo y el marco las cita:
//
//   <script>
//   /*@incluir vendor/gsap.min.js*/
//   /*@incluir js/pagina.js*/
//   </script>
//
// Se juntan al cargar la plantilla (plantilla-a-mano.ts y su prueba): lo que
// se valida, se mide y se sube ya es el marco completo.

const INCLUIR_RE = /\/\*@incluir ((?:[a-z0-9-]+\/)*[A-Za-z0-9.-]+\.js)\*\//g;

export function incluirArchivos(marco: string, dir: string): string {
  return marco.replace(INCLUIR_RE, (_m, file: string) => {
    const code = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim();
    // Cerraría la etiqueta, o el motor lo tomaría por un hueco.
    if (/<\/script|\{\{/i.test(code)) throw new Error(`${file}: no puede llevar </script ni {{`);
    return code;
  });
}

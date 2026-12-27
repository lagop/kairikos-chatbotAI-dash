// =============================================================================
// Fase 1 multi-instancia — el trinquete.
//
// La regla, de docs/plan-multi-instancia-fase-1.md:
//
//   isProductContracted        decide QUÉ SE VE    (pestaña, mosaico, menú)
//   resolveContractedInstance  decide QUÉ SE TOCA  (toda escritura)
//
// Una ruta que ESCRIBE y resuelve la contratación por cliente —sea con
// isProductContracted, sea con un prisma.clientProduct.findFirst en línea—
// elige una instancia arbitraria en cuanto un cliente tenga dos. Hoy no se
// nota porque `already_contracted` impide la segunda; en cuanto se levante,
// se nota y no falla: la auditoría corre sobre una web y el artículo se
// publica en la otra.
//
// Este test NO exige que las 18 rutas de hoy estén convertidas: la fase 1
// deliberadamente no convierte ningún producto. Lo que hace es congelar la
// lista. Si aparece una ruta nueva que escribe y resuelve por cliente, falla.
// Según cada producto se convierta (fases 2-5), su ruta sale de PENDIENTES —
// y si alguien la saca sin convertirla, también falla.
//
// El findFirst en línea importa tanto como el helper: seo/profile no llama a
// isProductContracted en absoluto, resuelve a mano. Un guardia que solo
// mirase el helper habría dado luz verde al caso más claro del problema.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const PORTAL_API = join(process.cwd(), 'src', 'app', 'api', 'portal');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return name === 'route.ts' ? [full] : [];
  });
}

const stripComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const WRITES = /export async function (POST|PATCH|PUT|DELETE)\b/;
/** Resolver la contratación por cliente, de las dos formas que existen. Los
 *  helpers de captación cuentan igual: desde el 01/10/2026 resuelven por
 *  cliente entre el complemento y Chatbot Premium. */
const BY_CLIENT =
  /isProductContracted\(|hasLeadsInboxAccess\(|hasLeadsProduct\(|findLeadsEntitlement\(|hasGoogleBusinessConnectAccess\(|(prisma|tx)\.clientProduct\.findFirst/;

/**
 * Fase 4 multi-instancia — una ruta que RESUELVE la instancia está convertida
 * aunque siga llamando a isProductContracted: la regla es que ese helper
 * decide QUÉ SE VE y la resolución decide QUÉ SE TOCA, y una ruta puede
 * necesitar las dos (la del asistente comprueba primero si el cliente tiene el
 * producto y después de qué chatbot habla). Sin esto, el trinquete habría
 * seguido contando como deuda rutas que cumplen la regla al pie de la letra.
 */
const RESOLVES_INSTANCE =
  /resolveContractedInstance\(|resolveInstanceForOperator\(|resolveChatbotForChannel\(|resolveSoleChatbotInstance\(/;

/**
 * Rutas que escriben y hoy resuelven por cliente. NO es una lista de fallos:
 * es la deuda conocida, congelada. Cada fase vacía su parte.
 *
 * Vacía desde la fase 4: SEO (fase 2), Recall (fase 3) y el chatbot (fase 4)
 * están convertidos, y lo que quedaba aquí resultó no ser deuda — ver
 * CLIENT_SCOPED_BY_NATURE. Se deja el conjunto y su test para que el
 * próximo producto multi-instancia tenga dónde apuntar lo que le falte.
 */
const PENDING = new Set<string>([]);

/**
 * Rutas que resuelven por cliente Y ESTÁ BIEN QUE LO HAGAN, para siempre.
 * No hay instancia que resolver porque todavía no existe, porque la petición
 * no escribe nada de un producto ya contratado, o porque el producto se vende
 * con UN contrato por cliente por decisión (la regla del coste marginal, en
 * CLAUDE.md: "Cuando un cliente quiere dos de algo").
 */
const CLIENT_SCOPED_BY_NATURE = new Set([
  // Crea la contratación: antes de ella no hay instancia a la que apuntar.
  'web-quote/request/route.ts',
  // POST que no escribe: devuelve una propuesta y el cliente la confirma
  // con el PATCH de siempre (Fase A de Prospección).
  'prospecting/campaign/suggest/route.ts',
  // Reseñas: UN contrato con tope de fichas por tarifa. Varias fichas por
  // cliente ya existían (review-locations.ts) y estas rutas actúan sobre una
  // ficha concreta por su id, no sobre "la contratación". Recall, que sí es
  // multi-instancia, se ata a su ficha desde su propia ruta (review-location).
  'google-business/campaigns/route.ts',
  // 26/12/2026 — estas dos ganaron la comprobación de producto; actúan sobre
  // una campaña por su id, comprobando que es de este cliente.
  'google-business/campaigns/[id]/route.ts',
  'google-business/campaigns/[id]/retry-failed/route.ts',
  'google-business/campaigns/[id]/route.ts',
  'google-business/campaigns/[id]/retry-failed/route.ts',
  'google-business/reviews/[reviewId]/draft/route.ts',
  'google-business/reviews/[reviewId]/publish/route.ts',
  'google-business/sync/route.ts',
  // Prospección: UN contrato, porque TIER_LEAD_CAP ya ata el gasto y una
  // búsqueda más no nos cuesta nada. Varias búsquedas por contrato es su
  // Fase B, no multi-instancia.
  'prospecting/campaign/route.ts',
  'prospecting/campaign/consent/route.ts',
  // La bandeja de leads NO es multi-instancia: un cliente con dos negocios
  // quiere una bandeja con filtro por negocio, no dos bandejas.
  'leads/qualification/route.ts',
  'leads/webhook/route.ts',
]);

const offenders = walk(PORTAL_API)
  .filter((file) => {
    const src = stripComments(readFileSync(file, 'utf8'));
    return WRITES.test(src) && BY_CLIENT.test(src) && !RESOLVES_INSTANCE.test(src);
  })
  .map((file) => relative(PORTAL_API, file).replace(/\\/g, '/'));

describe('autorización por instancia en las rutas que escriben', () => {
  it('el guardia encuentra rutas (si no, no está mirando nada)', () => {
    // La guarda de la guarda: si un refactor moviera las rutas o cambiara la
    // forma de declarar los handlers, este test pasaría a no comprobar nada
    // y nadie se enteraría.
    expect(offenders.length).toBeGreaterThan(5);
    expect(offenders).toContain('google-business/sync/route.ts');
  });

  it('ninguna ruta nueva resuelve la contratación por cliente', () => {
    const unexpected = offenders.filter(
      (r) => !PENDING.has(r) && !CLIENT_SCOPED_BY_NATURE.has(r),
    );
    expect(unexpected).toEqual([]);
  });

  it('la lista de pendientes no se queda obsoleta', () => {
    // Si una ruta se convierte, hay que sacarla de PENDING. Si se borra o se
    // renombra, también. Un pendiente que ya no existe hace creer que queda
    // trabajo que no queda.
    const stale = [...PENDING].filter((r) => !offenders.includes(r));
    expect(stale).toEqual([]);
  });

  it('lo permitido para siempre sigue existiendo', () => {
    const stale = [...CLIENT_SCOPED_BY_NATURE].filter((r) => !offenders.includes(r));
    expect(stale).toEqual([]);
  });
});

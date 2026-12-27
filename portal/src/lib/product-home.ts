// =============================================================================
// La pantalla de cada producto en el portal, y su primer paso.
//
// Tres sitios tenían su propia tabla código → ruta y ninguna estaba completa:
// el resumen mandaba a /portal/recall y a /portal/prospecting, que no existen
// como pantallas, y las tarjetas de llamadas, captación, reseñas y prospección
// —productos pagados— decían «Próximamente» sin ningún enlace.
//
// Sin 'server-only': son datos, y los usan la página genérica y el resumen.
// =============================================================================

/** Los productos cuya carpeta no se llama como su código. El resto vive en
 *  `/portal/<código>` (web, seo, leads). */
export const PRODUCT_HOME_HREF: Readonly<Partial<Record<string, string>>> = Object.freeze({
  chatbot: '/portal/status',
  reviews: '/portal/resenas',
  recall: '/portal/llamadas',
  // Prospección y Captación comparten bandeja (hasLeadsInboxAccess).
  prospecting: '/portal/leads',
});

/**
 * Cómo se llama cada producto DENTRO del portal: el mismo nombre en el menú, en
 * el resumen y en «Añadir producto». Antes el de llamadas tenía cuatro
 * («Llamadas perdidas», «Llamadas recuperadas», «Recuperación de llamadas y
 * reseñas»…) y parecían cuatro productos.
 *
 * No se tocan las etiquetas de lib/catalogs: esas se publican en kairikos.com
 * por /api/public/catalogo, y cambiarlas aquí cambiaría la web sin querer.
 */
const PRODUCT_NAME: Readonly<Partial<Record<string, string>>> = Object.freeze({
  chatbot: 'Chatbot',
  web: 'Web',
  leads: 'Captación con IA',
  prospecting: 'Prospección con IA',
  seo: 'SEO con IA',
  reviews: 'Reseñas de Google',
  recall: 'Llamadas perdidas',
});

/** `catalogName` es Product.name («Recuperación de llamadas — Equipo»): de ahí
 *  solo se aprovecha el escalón. */
export function portalProductName(code: string, catalogName?: string | null): string {
  const name = PRODUCT_NAME[code] ?? catalogName ?? code;
  const tier = PRODUCT_NAME[code] ? catalogName?.split(' — ')[1]?.trim() : undefined;
  return tier ? `${name} — ${tier}` : name;
}

export function productHomeHref(productCode: string): string {
  return PRODUCT_HOME_HREF[productCode] ?? `/portal/${productCode}`;
}

export interface ProductStep {
  /** Lo que el cliente tiene que hacer para arrancar. */
  readonly pending: string;
  /** Lo que se le ofrece cuando eso ya está hecho. */
  readonly done: string;
}

const PRODUCT_STEP: Readonly<Partial<Record<string, ProductStep>>> = Object.freeze({
  web: { pending: 'Cuéntanos cómo quieres tu web', done: 'Ver tu web' },
  seo: { pending: 'Completa tu perfil de SEO', done: 'Ver tu SEO' },
  recall: { pending: 'Configura tus llamadas perdidas', done: 'Ver tus llamadas' },
  leads: { pending: 'Cuéntanos qué clientes buscas', done: 'Ver tus contactos' },
  prospecting: { pending: 'Elige a qué negocios quieres llegar', done: 'Ver los negocios encontrados' },
  reviews: { pending: 'Conecta tu ficha de Google', done: 'Ver tus reseñas' },
});

export function productStep(productCode: string): ProductStep {
  return PRODUCT_STEP[productCode] ?? { pending: 'Ver detalle', done: 'Ver detalle' };
}

/** El título de la tarjeta de un producto contratado. Nunca «Próximamente»:
 *  si tiene tarjeta es que lo ha pagado. */
export function productStateTitle(onboardingState: string): string {
  switch (onboardingState) {
    case 'live':
      return 'En producción';
    case 'updating':
      return 'Actualizando';
    case 'paused':
      return 'En pausa';
    case 'cancelled':
    case 'archived':
      return 'Archivado';
    default:
      return 'En configuración';
  }
}

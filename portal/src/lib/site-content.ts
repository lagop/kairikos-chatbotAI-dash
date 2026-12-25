import { z } from 'zod';
import { SITE_RICH_BLOCK_TYPES, parseVideoUrl } from './site-rich-blocks';

// =============================================================================
// Webs con IA, entrega 1 (27/10/2026) — el CONTENIDO de una web, separado de
// su diseño.
//
// Hasta hoy la web de un cliente era `ClientWebsite.copy` (WebDraftCopy:
// titular, subtítulo, servicios…) pintado por UNA plantilla escrita en código
// (web-draft-html.ts). Las pruebas del 26/10 con Fontanería Suárez dejaron
// claro el siguiente paso: la IA diseña una PLANTILLA con huecos y el
// contenido va aparte, como datos. Cambiar un precio no vuelve a llamar a la
// IA: rellenar la plantilla tarda un milisegundo. Ver «Diseño con IA» en el
// plan de negocio y site-template.ts.
//
// Por qué el esquema es FIJO y no lo inventa la IA en cada plantilla: es lo
// que edita el cliente. El editor (entrega 4) tiene que saber qué campos
// pintar, y una plantilla nueva no puede cambiarle el formulario a nadie.
// La plantilla elige CÓMO se ve cada sección, nunca QUÉ datos existen.
//
// Tres decisiones que vienen de las pruebas, escritas aquí para que no
// parezcan arbitrarias:
//
// 1. Páginas desde el principio. Hoy todas las webs son de una página, pero
//    el blog y el SEO sin WordPress (entregas 5 y 6) necesitan varias. Una
//    web de una página es simplemente `paginas` con un solo elemento.
// 2. Las secciones van en una LISTA ordenada y ocultable. Así el cliente
//    reordena, oculta o mete un bloque libre entre dos secciones sin tocar
//    el diseño. Qué se pinta lo decide el motor, no la plantilla: en la
//    prueba, la IA olvidaba envolver secciones opcionales y dejaba títulos
//    huérfanos y enlaces del menú a ninguna parte.
// 3. «ejemplos» marca lo INVENTADO. El borrador puede llevar precios, años o
//    garantías de muestra para que el dueño vea las posibilidades, pero cada
//    uno queda señalado (el motor lo envuelve en .dato-ejemplo) hasta que el
//    cliente lo confirma. Nunca reseñas, valoraciones ni nombres: eso no está
//    en este esquema y sale solo de Google o del producto reviews.
// =============================================================================

/** Las secciones que puede tener una página. El orden de esta lista es el
 *  orden por defecto de una web nueva. */
export const SITE_SECTION_TYPES = [
  'portada',
  'cifras',
  'servicios',
  'sobre',
  'proceso',
  'garantias',
  'precios',
  'opiniones',
  'faq',
  'zona',
  'llamada',
  'contacto',
] as const;
export type SiteSectionType = (typeof SITE_SECTION_TYPES)[number];

/** Las secciones con un título que pone la plantilla («En qué le podemos
 *  ayudar») y que el cliente puede cambiar por el suyo (29/10/2026). La
 *  plantilla lo marca con data-k-titulo-seccion y el motor pone ahí el del cliente
 *  (site-template.ts, sectionTitle). Las demás ya titulan con un dato: la
 *  portada con el titular, la llamada con llamada_accion; las cifras no
 *  llevan título. */
export const SITE_TITLED_SECTIONS = ['servicios', 'sobre', 'proceso', 'garantias', 'precios', 'opiniones', 'faq', 'zona', 'contacto'] as const satisfies readonly SiteSectionType[];
export type SiteTitledSection = (typeof SITE_TITLED_SECTIONS)[number];

/** Sin ningún título propio: todos los de la plantilla. */
export function emptySiteTitles(): Record<SiteTitledSection, string> {
  return Object.fromEntries(SITE_TITLED_SECTIONS.map((t) => [t, ''])) as Record<SiteTitledSection, string>;
}

/** Los bloques libres: lo que el cliente añade cuando quiere decir algo que no
 *  cabe en ninguna sección («Nuestra historia», «Cerrado en agosto»). Toda
 *  plantilla tiene que traer los cuatro diseñados, para que un bloque añadido
 *  nunca parezca pegado de otra web. */
export const SITE_BLOCK_TYPES = ['texto', 'texto_foto', 'lista', 'aviso'] as const;
export type SiteBlockType = (typeof SITE_BLOCK_TYPES)[number];

/** Topes del esquema. Son también los de las pruebas de contenido exagerado:
 *  una plantilla tiene que aguantar exactamente esto sin desbordar. */
export const SITE_LIMITS = {
  servicios: 12,
  cifras: 4,
  proceso: 6,
  preciosFilas: 12,
  garantias: 4,
  lugares: 12,
  faq: 8,
  horario: 7,
  bloques: 12,
  bloqueItems: 8,
  bloqueFotos: 24,
  bloqueProductos: 24,
  bloquePestanas: 6,
  bloqueFilas: 15,
  bloqueHitos: 12,
  bloquePlazos: 8,
  bloqueSituaciones: 4,
  sellos: 6,
  capitulos: 3,
  recogidas: 8,
  bloqueHornadas: 8,
  paginas: 20,
  seccionesPorPagina: 30,
  entradas: 200,
  entradaTexto: 20000,
} as const;

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).default('');
/** 03/11/2026 — los campos que llegaron con la landing de Circuito son
 *  opcionales también en el tipo: el contenido guardado y las muestras que no
 *  los traen siguen valiendo tal cual, y ausente cuenta como vacío. */
const extraText = (max: number) => text(max).optional();

/** Ruta de una página: '' es la portada; si no, minúsculas, números y guiones,
 *  con barras para anidar ('servicios/desatascos'). Sin puntos ni '..': la
 *  ruta acaba siendo un nombre de archivo en el servidor del cliente. */
export const PAGE_PATH_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)?$/;

/** Entrega 5: rutas que pone el motor y que una página del cliente no puede
 *  pisar. El blog vive en blog/ y blog/<entrada>/; las legales, en las suyas;
 *  fotos y tipografías, en assets/ y fuentes/. Una página «blog» del cliente
 *  sobrescribiría el archivo del motor sin que nadie se enterara. */
export const RESERVED_PAGE_ROOTS = ['blog', 'aviso-legal', 'privacidad', 'cookies', 'assets', 'fuentes'] as const;

/** Ids de bloque e iconos: lo mismo, sin barras. Acaban en atributos HTML
 *  (id="bloque-…", href="#i-…") y en rutas de ejemplo. */
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Dónde viven las imágenes que sube el cliente dentro de su web
 *  (site-uploads.ts). El nombre lo pone el servidor, nunca el cliente. */
export const SITE_UPLOAD_PATH_RE = /^assets\/subidas\/[a-f0-9]{18}\.(?:jpg|png|webp)$/;
/** Una foto de nuestro banco de muestra (public/web-draft/<carpeta>/…). */
export const STOCK_IMAGE_RE = /^\/web-draft\/[a-z0-9_-]+\/[a-z0-9_-]+\.(?:jpe?g|png|webp)$/;
const uploadPath = z.string().trim().max(60).refine((p) => p === '' || SITE_UPLOAD_PATH_RE.test(p), 'invalid_upload_path').default('');

/** Las subidas que cita el contenido: las únicas que viajan con la web al
 *  publicarla. Las demás (una foto cambiada por otra) se quedan en el
 *  portal hasta que se recojan. */
export function referencedUploads(content: {
  imagenes?: { logo: string; portada: string };
  bloques: { foto: string; fotos?: { foto: string }[]; productos?: { foto: string }[] }[];
  blog: { entradas: { foto: string }[] };
}): string[] {
  const all = [
    content.imagenes?.logo ?? '',
    content.imagenes?.portada ?? '',
    ...content.bloques.flatMap((b) => [b.foto, ...(b.fotos ?? []).map((f) => f.foto), ...(b.productos ?? []).map((p) => p.foto)]),
    ...content.blog.entradas.map((e) => e.foto),
  ];
  return [...new Set(all.filter((p) => SITE_UPLOAD_PATH_RE.test(p)))];
}

/** 30/10/2026 — la disposición elegida para la sección (site-section-variants.ts).
 *  Sin ella, la pieza propia de la plantilla. Una que no existe (se quitó) se
 *  acepta y se pinta como si no estuviera: no rompe un contenido guardado. */
const variantField = z.string().regex(SLUG_RE).max(30).optional();
const sectionRefSchema = z.union([
  z.object({ tipo: z.enum(SITE_SECTION_TYPES), oculta: z.boolean().optional(), variante: variantField }),
  z.object({ tipo: z.literal('bloque'), id: z.string().regex(SLUG_RE).max(40), oculta: z.boolean().optional(), variante: variantField }),
]);
export type SiteSectionRef = z.infer<typeof sectionRefSchema>;

const pageSchema = z.object({
  ruta: z.string().max(120).regex(PAGE_PATH_RE),
  /** Lo que sale en el menú. Corto a propósito: el menú de escritorio va en
   *  una línea, como mucho cinco enlaces de una o dos palabras. */
  titulo: text(30).min(1),
  /** <title> y meta description. Vacíos, el motor los compone con el nombre
   *  del negocio; el SEO (entrega 6) los rellena con lo que proponga. */
  metaTitulo: optionalText(70),
  metaDescripcion: optionalText(160),
  secciones: z.array(sectionRefSchema).max(SITE_LIMITS.seccionesPorPagina),
});
export type SitePage = z.infer<typeof pageSchema>;

/** Una foto de un bloque rico: una ruta de imagen dentro del sitio (las
 *  subidas, assets/subidas/…) o una de nuestro banco (/web-draft/…, la de
 *  los bloques de ejemplo por sector, site-sector-blocks.ts; al publicar
 *  viaja con la web, website-build.ts). Nunca una URL ajena, que la web
 *  pediría a un tercero en cada visita. */
const blockImagePath = z
  .string()
  .trim()
  .max(200)
  .refine((p) => p === '' || /^assets\/[a-z0-9/._-]+\.(?:jpe?g|png|webp)$/i.test(p) || STOCK_IMAGE_RE.test(p), 'invalid_image_path')
  .default('');

const blockSchema = z.object({
  id: z.string().regex(SLUG_RE).max(40),
  /** Los de siempre los pinta la plantilla (bloque_<tipo>); los ricos
   *  (galería, antes y después, catálogo), el motor (site-rich-blocks.ts). */
  tipo: z.enum([...SITE_BLOCK_TYPES, ...SITE_RICH_BLOCK_TYPES]),
  titulo: optionalText(90),
  /** Formato básico (site-markdown.ts): negrita, cursiva, listas, enlaces. */
  texto: optionalText(2000),
  /** Ruta relativa dentro del sitio ('assets/historia.jpg'). Solo texto_foto. */
  foto: optionalText(200),
  fotoAlt: optionalText(160),
  items: z.array(z.object({ texto: text(160).min(1), icono: optionalText(40) })).max(SITE_LIMITS.bloqueItems).default([]),
  /** 28/10/2026 — galería (todas) y antes y después (la 1.ª es el antes, la
   *  2.ª el después; `texto` es el pie, o la etiqueta del comparador). */
  fotos: z
    .array(z.object({ foto: blockImagePath, alt: optionalText(160), texto: optionalText(160) }))
    .max(SITE_LIMITS.bloqueFotos)
    .default([]),
  /** 28/10/2026 — el catálogo de modelos. Con dos categorías o más, la web
   *  enseña filtros. */
  productos: z
    .array(
      z.object({
        nombre: text(80).min(1),
        categoria: optionalText(40),
        foto: blockImagePath,
        alt: optionalText(160),
        descripcion: optionalText(300),
        caracteristicas: z.array(text(80).min(1)).max(8).default([]),
        precio: optionalText(40),
      }),
    )
    .max(SITE_LIMITS.bloqueProductos)
    .default([]),
  /** Tanda 2 (28/10/2026) — pestañas: cada una con su título, su texto (con
   *  formato básico) y, si quiere, una foto. */
  pestanas: z
    .array(z.object({ titulo: text(40).min(1), texto: optionalText(2000), foto: blockImagePath, alt: optionalText(160) }))
    .max(SITE_LIMITS.bloquePestanas)
    .default([]),
  /** Comparativa: columnas (las opciones) y filas (lo que se compara). Un
   *  valor «sí» o «no» se pinta como marca; lo demás, tal cual. `destacada` es
   *  la columna que se resalta (-1, ninguna). */
  comparativa: z
    .object({
      columnas: z.array(text(40).min(1)).max(4).default([]),
      destacada: z.number().int().min(-1).max(3).default(-1),
      filas: z
        .array(z.object({ concepto: text(120).min(1), valores: z.array(optionalText(60)).max(4).default([]) }))
        .max(SITE_LIMITS.bloqueFilas)
        .default([]),
    })
    .default({ columnas: [], destacada: -1, filas: [] }),
  /** Trayectoria: los hitos, en el orden en que salen. */
  hitos: z
    .array(z.object({ fecha: text(30).min(1), titulo: text(90).min(1), texto: optionalText(300) }))
    .max(SITE_LIMITS.bloqueHitos)
    .default([]),
  /** 02/11/2026 — Plazos: lo que tarda el negocio en cada caso («Corte de
   *  luz», «≤ 60 min»), de la landing de electricidad. Las barras las calcula
   *  el motor a partir del plazo (site-rich-blocks.ts), para no pedirle al
   *  dueño un número que no sabría poner. `nota` es el pie («Tiempo medio de
   *  los últimos 12 meses»). */
  plazos: z
    .object({
      filas: z.array(z.object({ concepto: text(120).min(1), plazo: text(30).min(1) })).max(SITE_LIMITS.bloquePlazos).default([]),
      nota: optionalText(160),
      /** 03/11/2026 — lo que hace el negocio en los casos más urgentes, al
       *  lado del título («Chispas u olor a quemado: desconexión general y
       *  revisión del cuadro en el momento»), como en la landing. */
      situaciones: z
        .array(z.object({ titulo: text(80).min(1), texto: optionalText(160), icono: optionalText(40) }))
        .max(SITE_LIMITS.bloqueSituaciones)
        .optional(),
    })
    .default({ filas: [], nota: '' }),
  /** 24/12/2026 — Hornadas: a qué hora sale cada cosa del horno, de la landing
   *  de panadería. Opcional en el tipo: los bloques guardados antes no lo traen. */
  hornadas: z
    .object({
      filas: z.array(z.object({ hora: text(20).min(1), productos: text(160).min(1) })).max(SITE_LIMITS.bloqueHornadas).default([]),
      nota: optionalText(160),
    })
    .optional(),
  /** Tanda 3 (28/10/2026) — el enlace a un vídeo de YouTube o Vimeo. La
   *  portada propia, si la hay, va en `foto`. */
  video: optionalText(300).refine((u) => u === '' || parseVideoUrl(u) !== null, 'invalid_video_url'),
});
export type SiteBlock = z.infer<typeof blockSchema>;

/**
 * Entrega 5 (27/10/2026) — una entrada del blog. La escribe el cliente desde
 * el editor («Nueva entrada») o, en la entrega 6, el producto SEO; las dos
 * acaban aquí y se publican igual. Cada una es una página propia
 * (blog/<slug>/) con su título y descripción para Google.
 */
const entrySchema = z.object({
  /** Su dirección: blog/<slug>/. No cambia al retocar el título, para que no
   *  se rompan los enlaces que ya apunten a ella. */
  slug: z.string().regex(SLUG_RE).max(80),
  titulo: text(120).min(1),
  metaTitulo: optionalText(70),
  metaDescripcion: optionalText(160),
  /** AAAA-MM-DD. La lista va de la más nueva a la más vieja. */
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Lo que sale en la lista del blog. Vacío, el motor corta el texto. */
  extracto: optionalText(300),
  /** Formato básico (site-markdown.ts). */
  texto: optionalText(SITE_LIMITS.entradaTexto),
  foto: optionalText(200),
  fotoAlt: optionalText(160),
  /** Una entrada sin publicar se guarda pero no sale en la web: el cliente
   *  puede escribirla en dos ratos. */
  publicada: z.boolean().default(true),
  /** Quién la escribió. 'seo' = la generó el producto SEO (entrega 6). */
  origen: z.enum(['cliente', 'seo']).default('cliente'),
  /** Entrega 6: el cuerpo de un artículo del SEO, que llega en HTML (lo
   *  escribe seo-content-ai.ts). Se limpia al guardarlo y OTRA VEZ al
   *  pintarlo (site-template.ts): este campo también puede venir del PATCH
   *  del cliente, y la web alojada se sirve desde el dominio del portal.
   *  Con html, `texto` no se usa. */
  html: optionalText(60000),
  /** El SeoContentDraft del que salió: reintentar una publicación actualiza
   *  esta entrada en vez de duplicarla. */
  seoDraftId: z.string().uuid().optional(),
});
export type SiteBlogEntry = z.infer<typeof entrySchema>;

const blogSchema = z
  .object({
    /** El rótulo del menú y el titular de la lista. */
    titulo: text(30).min(1).default('Blog'),
    intro: optionalText(300),
    entradas: z.array(entrySchema).max(SITE_LIMITS.entradas).default([]),
  })
  .default({ titulo: 'Blog', intro: '', entradas: [] });

/** Las entradas que salen en la web, de la más nueva a la más vieja. Sin
 *  ninguna, no hay blog: ni página, ni enlace en el menú. */
export function publishedEntries(content: { blog: { entradas: SiteBlogEntry[] } }): SiteBlogEntry[] {
  return content.blog.entradas.filter((e) => e.publicada).sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
}

/** «Desatascos en Telde» → 'desatascos-en-telde'. Para direcciones de
 *  entradas y páginas que crea el servidor (el editor, que es componente de
 *  cliente, tiene su propia copia). */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

/** http(s), con un host con punto, sin query ni ancla. Es la web del propio
 *  cliente y el servidor nunca va a pedirla, así que basta con que tenga
 *  forma. */
export function isPublicSiteUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.') && !url.search && !url.hash;
  } catch {
    return false;
  }
}

const datosSchema = z.object({
  titular: text(90).min(1),
  subtitulo: optionalText(220),
  /** Formato básico. */
  sobre: optionalText(1200),
  llamada_accion: optionalText(90),
  /** 02/11/2026 — el WhatsApp del negocio, si atiende por ahí. Lo escribe el
   *  cliente: el teléfono de Google no dice si tiene WhatsApp, y un botón que
   *  abre un chat con un fijo es peor que no tenerlo. Vacío = sin botón. */
  whatsapp: optionalText(30),
  /** 03/11/2026 — las palabras del titular que la plantilla resalta
   *  («Electricidad que *funciona* a la primera»). Tal cual están en el
   *  titular; si no aparecen, no se resalta nada. */
  titular_resalte: extraText(40),
  /** 03/11/2026 — el horario de urgencias, si es otro que el de siempre
   *  («24 h / 7 días»). Lo escribe el cliente: es una promesa suya. */
  guardia: extraText(40),
  /** 03/11/2026 — acreditaciones, carnés y seguros («Instalador autorizado»,
   *  «Seguro de responsabilidad civil»). Los escribe el cliente; la IA no
   *  los propone, porque solo él puede afirmarlos. */
  sellos: z.array(z.object({ texto: text(60).min(1) })).max(SITE_LIMITS.sellos).optional(),
  /** 24/12/2026 — los de la landing de panadería (plantillas/restauracion-hogaza),
   *  opcionales como los anteriores. `antetitulo` va encima del titular
   *  («Panadería de masa madre · Las Eras») y `lema`, en el pie. */
  antetitulo: extraText(60),
  lema: extraText(120),
  /** La historia que se cuenta al bajar por la portada, mientras la hogaza
   *  gira y se abre: «La corteza», «El greñado», «La miga». */
  capitulos: z
    .array(z.object({ rotulo: optionalText(40), titulo: text(90).min(1), texto: optionalText(300) }))
    .max(SITE_LIMITS.capitulos)
    .optional(),
  /** Las condiciones de los encargos: la nota bajo los botones de la portada,
   *  la letra pequeña del formulario y las horas de recogida que se ofrecen.
   *  Son promesas del negocio: las escribe él. */
  encargo: z
    .object({
      nota: optionalText(160),
      condiciones: optionalText(200),
      recogidas: z.array(z.object({ texto: text(60).min(1) })).max(SITE_LIMITS.recogidas).default([]),
    })
    .optional(),
  /** Los datos que rellenan los huecos {calle}, {amasa}, {hornea} y {desde}
   *  de `sobre` (site-bakery.ts, textoObrador). Vacíos, sale algo neutro. */
  obrador: z
    .object({ calle: optionalText(80), amasa: optionalText(40), hornea: optionalText(40), desde: optionalText(20) })
    .optional(),
  servicios: z
    .array(
      z.object({
        nombre: text(80).min(1),
        descripcion: optionalText(300),
        icono: optionalText(40),
        /** 02/11/2026 — «Desde 45 €», «Gratis», «Según obra»: texto libre,
         *  porque cada oficio cobra a su manera. Vacío = no se pinta. */
        precio: optionalText(40),
        /** 03/11/2026 — qué cubre ese precio, en pequeño debajo («vivienda
         *  de 2 hab.», «cuadro completo»). */
        precio_nota: extraText(40),
      }),
    )
    .min(1)
    .max(SITE_LIMITS.servicios),
  cifras: z.array(z.object({ valor: text(30).min(1), etiqueta: optionalText(90) })).max(SITE_LIMITS.cifras).default([]),
  /** 03/11/2026 — con icono por paso, para las plantillas que lo pintan. */
  proceso: z.array(z.object({ titulo: text(80).min(1), texto: optionalText(300), icono: extraText(40) })).max(SITE_LIMITS.proceso).default([]),
  precios: z
    .object({
      nota: optionalText(200),
      filas: z
        .array(z.object({ concepto: text(120).min(1), precio: text(40).min(1), detalle: optionalText(200) }))
        .max(SITE_LIMITS.preciosFilas)
        .default([]),
    })
    .default({ nota: '', filas: [] }),
  garantias: z.array(z.object({ titulo: text(80).min(1), texto: optionalText(300) })).max(SITE_LIMITS.garantias).default([]),
  zona: z
    .object({
      texto: optionalText(400),
      /** 03/11/2026 — `tiempo`: lo que tarda en llegar ahí («45 min»), para
       *  las plantillas que lo pintan (el plano de Circuito). */
      lugares: z.array(z.object({ nombre: text(60).min(1), tiempo: extraText(30) })).max(SITE_LIMITS.lugares).default([]),
    })
    .default({ texto: '', lugares: [] }),
  /** La respuesta lleva formato básico. */
  faq: z.array(z.object({ pregunta: text(160).min(1), respuesta: optionalText(1200) })).max(SITE_LIMITS.faq).default([]),
  /** El horario es del CLIENTE, no de Google: el de Places no se puede
   *  guardar (condiciones de Google Maps, ver places-retention.ts). */
  horario: z.array(z.object({ dias: text(40).min(1), horas: text(60).min(1) })).max(SITE_LIMITS.horario).default([]),
  /** Los títulos de sección del cliente. Vacío = el de la plantilla, que
   *  cambia con ella; uno escrito se queda aunque cambie de plantilla. */
  titulos: z
    .object({
      servicios: optionalText(90),
      sobre: optionalText(90),
      proceso: optionalText(90),
      garantias: optionalText(90),
      precios: optionalText(90),
      opiniones: optionalText(90),
      faq: optionalText(90),
      zona: optionalText(90),
      contacto: optionalText(90),
    } satisfies Record<SiteTitledSection, unknown>)
    .default({}),
});
export type SiteData = z.infer<typeof datosSchema>;

/** Quién es el titular de la web: lo que exige el art. 10 de la LSSI en el
 *  aviso legal y el RGPD en la política de privacidad. Sin titular, NIF,
 *  domicilio y correo no se publica (website-publish.ts). */
const legalSchema = z
  .object({
    titular: optionalText(160),
    nif: optionalText(20),
    domicilio: optionalText(300),
    email: optionalText(160),
    /** Solo sociedades: «Registro Mercantil de Las Palmas, tomo…». */
    registro: optionalText(300),
  })
  .default({ titular: '', nif: '', domicilio: '', email: '', registro: '' });
export type SiteLegal = z.infer<typeof legalSchema>;

export function legalDataMissing(legal: SiteLegal | undefined): string[] {
  const l = legal ?? { titular: '', nif: '', domicilio: '', email: '', registro: '' };
  return (['titular', 'nif', 'domicilio', 'email'] as const).filter((k) => !l[k].trim());
}

export const siteContentSchema = z
  .object({
    version: z.literal(2),
    paginas: z.array(pageSchema).min(1).max(SITE_LIMITS.paginas),
    datos: datosSchema,
    legal: legalSchema,
    blog: blogSchema,
    /** La dirección pública de la web ('https://fontaneriasuarez.es/'), para
     *  lo que Google necesita en absoluto: mapa del sitio, canónicas,
     *  tarjetas para redes y datos estructurados. Solo la escribe el cliente
     *  cuando la web está en SU servidor; en el nuestro sale del dominio o
     *  del slug (website-publish.ts). Vacía, eso no se genera. */
    urlPublica: optionalText(200).refine((u) => u === '' || isPublicSiteUrl(u), 'invalid_public_url'),
    /** Entrega 6: el código de la etiqueta de verificación de Search Console
     *  (<meta name="google-site-verification" content="…">). Lo pone el
     *  portal al conectar Search Console (google-site-verification.ts); el
     *  motor lo pinta en la portada publicada. */
    verificacionGoogle: z.string().trim().max(100).regex(/^[A-Za-z0-9_-]*$/).default(''),
    /** 27/10/2026 — el color y la tipografía del negocio sobre su plantilla
     *  (site-style.ts). Vacíos o ausentes, los de la plantilla. El color
     *  puede ser cualquiera: el motor ajusta su luminosidad hasta que se lea.
     *  La tipografía es el id de una pareja de la plantilla; si la plantilla
     *  cambia y no la tiene, se ignora. */
    estilo: z
      .object({
        acento: z.string().trim().toLowerCase().regex(/^(#[0-9a-f]{6})?$/).default(''),
        tipografia: z.string().trim().max(30).regex(/^[a-z0-9-]*$/).default(''),
      })
      .optional(),
    /** 28/10/2026 — las imágenes que sube el cliente (site-uploads.ts): su
     *  logo, que la plantilla pone en la cabecera en vez del nombre escrito,
     *  y su foto de portada, que sustituye a la de su oficio. Solo rutas de
     *  subidas: aquí no cabe una URL ajena que la web acabaría pidiendo a un
     *  tercero en cada visita. Vacías, lo de siempre. */
    imagenes: z
      .object({ logo: uploadPath, portada: uploadPath })
      .default({ logo: '', portada: '' }),
    bloques: z.array(blockSchema).max(SITE_LIMITS.bloques).default([]),
    /** Rutas de los valores inventados: 'precios.filas.2.precio',
     *  'bloques.historia.texto'. Ver EXAMPLE_PATH_RE. */
    ejemplos: z.array(z.string().max(80)).max(200).default([]),
    /** Secciones que el cliente ha revisado y da por buenas (entrega 4). Por
     *  sección y no por campo: en la prueba, la IA marcaba como ejemplo las
     *  cifras pero no afirmaciones sin número como «el desplazamiento va
     *  incluido». Revisar la sección entera es lo único que lo cubre. */
    seccionesConfirmadas: z.array(z.string().max(60)).max(60).default([]),
  })
  .superRefine((c, ctx) => {
    const rutas = new Set<string>();
    c.paginas.forEach((p, i) => {
      if (rutas.has(p.ruta)) ctx.addIssue({ code: 'custom', path: ['paginas', i, 'ruta'], message: 'duplicate_page_path' });
      rutas.add(p.ruta);
      if ((RESERVED_PAGE_ROOTS as readonly string[]).includes(p.ruta.split('/')[0])) {
        ctx.addIssue({ code: 'custom', path: ['paginas', i, 'ruta'], message: 'reserved_page_path' });
      }
    });
    const slugs = new Set<string>();
    c.blog.entradas.forEach((e, i) => {
      if (slugs.has(e.slug)) ctx.addIssue({ code: 'custom', path: ['blog', 'entradas', i, 'slug'], message: 'duplicate_entry_slug' });
      slugs.add(e.slug);
    });
    if (!rutas.has('')) ctx.addIssue({ code: 'custom', path: ['paginas'], message: 'missing_home_page' });
    const ids = new Set<string>();
    c.bloques.forEach((b, i) => {
      if (ids.has(b.id)) ctx.addIssue({ code: 'custom', path: ['bloques', i, 'id'], message: 'duplicate_block_id' });
      ids.add(b.id);
    });
    c.paginas.forEach((p, i) =>
      p.secciones.forEach((s, j) => {
        if (s.tipo === 'bloque' && !ids.has(s.id)) {
          ctx.addIssue({ code: 'custom', path: ['paginas', i, 'secciones', j, 'id'], message: 'unknown_block' });
        }
      }),
    );
    c.ejemplos.forEach((ruta, i) => {
      if (resolveContentPath(c, ruta) === undefined) {
        ctx.addIssue({ code: 'custom', path: ['ejemplos', i], message: 'unknown_example_path' });
      }
    });
  });
export type SiteContent = z.infer<typeof siteContentSchema>;

/**
 * El valor de texto al que apunta una ruta de ejemplo, o undefined si no
 * existe o no es texto. Las rutas de datos van por índice
 * ('precios.filas.2.precio'); las de bloques, por id y no por posición
 * ('bloques.historia.texto'), porque el cliente reordena bloques y una marca
 * por posición acabaría señalando el bloque equivocado.
 */
export function resolveContentPath(content: Pick<SiteContent, 'datos' | 'bloques'>, ruta: string): string | undefined {
  const parts = ruta.split('.');
  let value: unknown;
  if (parts[0] === 'bloques') {
    value = content.bloques.find((b) => b.id === parts[1]);
    parts.splice(0, 2);
  } else {
    value = content.datos;
  }
  for (const part of parts) {
    if (value == null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return typeof value === 'string' ? value : undefined;
}

/** La página de inicio de una web nueva: todas las secciones en el orden por
 *  defecto. Las que no tengan datos no se pintan (lo decide el motor). */
export function defaultHomePage(nombre = 'Inicio'): SitePage {
  return {
    ruta: '',
    titulo: nombre,
    metaTitulo: '',
    metaDescripcion: '',
    secciones: SITE_SECTION_TYPES.map((tipo) => ({ tipo })),
  };
}

export type SiteContentParseResult =
  | { ok: true; content: SiteContent }
  | { ok: false; issues: { path: string; message: string }[] };

/** Valida contenido que viene de fuera (la IA, el editor, una fila vieja). */
export function parseSiteContent(input: unknown): SiteContentParseResult {
  const parsed = siteContentSchema.safeParse(input);
  if (parsed.success) return { ok: true, content: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  };
}

import { textoObrador } from './site-bakery';
import {
  SITE_BLOCK_TYPES,
  SITE_SECTION_TYPES,
  SITE_TITLED_SECTIONS,
  publishedEntries,
  type SiteBlock,
  type SiteBlockType,
  type SiteBlogEntry,
  type SiteContent,
  type SitePage,
  type SiteSectionType,
  resolveContentPath,
} from './site-content';
import { renderSiteMarkdown } from './site-markdown';
import { BLOQUES_CSS, BLOQUES_JS, isRichBlockType, renderRichBlock, richBlockFrameView, richBlockHasContent, videoPlatformsIn, type SiteRichBlockPart } from './site-rich-blocks';
import { LEGAL_PAGES, legalPageMarkdown } from './site-legal';
import { localizeGoogleFonts, replaceGoogleFontFamilies } from './site-fonts';
import { resolveSiteStyle, siteStyleCss, type SiteTemplateStyle } from './site-style';
import { sanitizeArticleHtml, toPlainText } from './seo-article-html';
import { blockVariant, sectionVariant, variantPart } from './site-section-variants';
import { VARIANT_DEFAULT_TITLES, VARIANT_SOURCES, VARIANTES_JS, variantesCss } from './site-section-variants-markup';

// =============================================================================
// Webs con IA, entrega 1 (27/10/2026) — el motor que convierte una PLANTILLA
// (diseño) y un CONTENIDO (site-content.ts) en las páginas de una web.
//
// Una plantilla son piezas de Mustache: un MARCO (cabecera, menú, pie, estilos,
// el JavaScript de la plantilla) y una pieza por cada sección y por cada tipo
// de bloque libre. Las diseña la IA (entrega 2) o se escriben a mano
// (site-template-base.ts); este archivo solo las rellena.
//
// Lo que decide el MOTOR y no la plantilla, porque en las pruebas del 26/10 la
// IA lo hacía mal de formas que no rompen nada visible:
// - Qué secciones se pintan. Una sección oculta por el cliente o sin datos no
//   se pinta, sin que la plantilla tenga que envolverla en nada. Antes, la IA
//   olvidaba envolver tres de cada siete y dejaba títulos huérfanos; y
//   envolver una sección con {{#lista}} la REPETÍA una vez por elemento.
// - El menú. Lo compone el motor con las secciones que sí se pintan (o con
//   las páginas, si hay varias): nunca apunta a una sección vacía.
// - El envío del formulario. La plantilla dibuja el formulario con los
//   nombres de campo acordados; el JavaScript que lo envía lo pone el motor,
//   el mismo que ya funciona en web-draft-html.ts. Una plantilla generada no
//   puede romper el canal por el que le llegan los clientes al negocio.
// - Las marcas de ejemplo. Cada valor cuya ruta está en content.ejemplos sale
//   envuelto en .dato-ejemplo; la plantilla solo le da estilo.
//
// Subconjunto de Mustache, y ninguno más (las plantillas que traigan otra
// cosa no pasan site-template-validate.ts):
//   {{campo}}        texto escapado            {{{campo}}}  HTML ya hecho
//   {{#campo}}…{{/campo}}  lista: repite; texto u objeto: muestra si tiene algo
//   {{^campo}}…{{/campo}}  muestra si está vacío
//   Campos con punto ({{precios.nota}}) y {{#lista.length}} para «una vez si
//   tiene elementos».
// =============================================================================

/** Las piezas de una plantilla además del marco. */
export const SITE_BLOCK_PARTS = SITE_BLOCK_TYPES.map((t) => `bloque_${t}` as const);
/** Entrega 5: la lista del blog (blog/) y el artículo (blog/<slug>/). */
export const SITE_BLOG_PARTS = ['blog_lista', 'blog_articulo'] as const;
/** Entrega 5: la cabecera de una página interior (su <h1> con el título). La
 *  pone el motor en toda página que no sea la portada ni tenga la sección
 *  portada: sin ella, «Desatascos en Telde» no tenía h1 ni se veía su nombre. */
export const SITE_PAGE_PARTS = ['cabecera_pagina'] as const;
export type SiteTemplatePart =
  | SiteSectionType
  | (typeof SITE_BLOCK_PARTS)[number]
  | (typeof SITE_BLOG_PARTS)[number]
  | (typeof SITE_PAGE_PARTS)[number];
export const SITE_TEMPLATE_PARTS: readonly SiteTemplatePart[] = [...SITE_SECTION_TYPES, ...SITE_BLOCK_PARTS, ...SITE_BLOG_PARTS, ...SITE_PAGE_PARTS];

/** 30/10/2026 — la versión PROPIA de una variante de sección
 *  ('servicios@indice', site-section-variants.ts). Opcional: sin ella sale
 *  la del motor (site-section-variants-markup.ts). */
export type SiteVariantPart = `${SiteSectionType}@${string}`;

export interface SiteTemplateSource {
  marco: string;
  secciones: Partial<Record<SiteTemplatePart | SiteVariantPart | SiteRichBlockPart, string>>;
  /** Qué colores y tipografías puede cambiar cada negocio (site-style.ts).
   *  Sin esto, la plantilla se pinta siempre tal cual. */
  estilo?: SiteTemplateStyle | null;
}

// ---- Mustache: análisis --------------------------------------------------------

type MustacheNode =
  | string
  | { t: 'var'; name: string; raw: boolean }
  | { t: 'sec'; name: string; inverted: boolean; children: MustacheNode[] };

const TAG_RE = /\{\{(\{?)([#^/]?)\s*([a-zA-Z0-9_.]+)\s*\}?\}\}/g;

export class TemplateSyntaxError extends Error {}

export function parseMustache(source: string): MustacheNode[] {
  const root: MustacheNode[] = [];
  const stack: { name: string | null; children: MustacheNode[] }[] = [{ name: null, children: root }];
  let last = 0;
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(source))) {
    stack[stack.length - 1].children.push(source.slice(last, m.index));
    last = TAG_RE.lastIndex;
    const [, triple, sigil, name] = m;
    if (sigil === '#' || sigil === '^') {
      const node: MustacheNode = { t: 'sec', name, inverted: sigil === '^', children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push({ name, children: node.children });
    } else if (sigil === '/') {
      const top = stack.pop();
      if (!top || top.name !== name) {
        throw new TemplateSyntaxError(`{{/${name}}} cierra una sección que no está abierta (abierta: ${top?.name ?? 'ninguna'})`);
      }
    } else {
      stack[stack.length - 1].children.push({ t: 'var', name, raw: triple === '{' });
    }
  }
  stack[stack.length - 1].children.push(source.slice(last));
  if (stack.length !== 1) throw new TemplateSyntaxError(`{{#${stack[stack.length - 1].name}}} sin cerrar`);
  return root;
}

/** Todos los nombres que usa una plantilla, para el validador. */
export function collectTags(nodes: MustacheNode[], out: { name: string; raw: boolean; section: boolean }[] = []) {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (n.t === 'var') out.push({ name: n.name, raw: n.raw, section: false });
    else {
      out.push({ name: n.name, raw: false, section: true });
      collectTags(n.children, out);
    }
  }
  return out;
}

// ---- Mustache: pintado ---------------------------------------------------------

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Un contexto lleva su valor y su RUTA dentro del contenido, para saber si un
 *  valor es un dato de ejemplo ('precios.filas.2' + 'precio'). */
interface Ctx {
  value: unknown;
  path: string | null;
}

function lookup(stack: Ctx[], name: string): { value: unknown; path: string | null } {
  for (let i = stack.length - 1; i >= 0; i--) {
    let value = stack[i].value;
    let path = stack[i].path;
    let found = true;
    for (const key of name.split('.')) {
      if (value != null && typeof value === 'object' && key in (value as object)) {
        value = (value as Record<string, unknown>)[key];
        path = path === null ? null : path ? `${path}.${key}` : key;
      } else {
        found = false;
        break;
      }
    }
    if (found) return { value, path };
  }
  return { value: undefined, path: null };
}

function isEmpty(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.values(value as object).every(isEmpty);
  return false;
}

function renderNodes(nodes: MustacheNode[], stack: Ctx[], examples: Set<string>, edit?: (path: string) => boolean): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += node;
      continue;
    }
    const { value, path } = lookup(stack, node.name);
    if (node.t === 'var') {
      if (value == null || typeof value === 'object') continue;
      // Los *_html son la versión ya formateada de un campo de texto: la marca
      // de ejemplo es la del campo original, y va en bloque porque dentro hay
      // párrafos y listas.
      const base = path?.endsWith('_html') ? path.slice(0, -5) : path;
      const editable = Boolean(edit && base && edit(base));
      // En modo edición, nada del contenido puede colarse como una marca. Pero
      // solo se limpian los valores del contenido y los escapados: {{{secciones}}}
      // trae las secciones ya pintadas, CON sus marcas, y tienen que llegar.
      const raw = edit && (editable || !node.raw) ? String(value).replace(EDIT_MARK_CHARS, '') : String(value);
      let s = node.raw ? raw : esc(raw);
      if (base && examples.has(base)) {
        s = path !== base ? `<div class="dato-ejemplo dato-ejemplo-bloque">${s}</div>` : `<span class="dato-ejemplo">${s}</span>`;
      }
      // Modo edición (29/10/2026): el valor, entre marcas con su ruta. Si cae
      // en texto visible acabará en un <k-dato>; si cae en un atributo o en
      // <title>, se quitan (applyEditMarks).
      const photo = edit ? photoContentPath(path) : null;
      if (photo) out += `${MARK_PHOTO}${photo}${MARK_SEP}${s}${MARK_CLOSE}`;
      else out += editable && base ? `${path !== base ? MARK_BLOCK : MARK_OPEN}${base}${MARK_SEP}${s}${MARK_CLOSE}` : s;
      continue;
    }
    const empty = isEmpty(value);
    if (node.inverted) {
      if (empty) out += renderNodes(node.children, stack, examples, edit);
      continue;
    }
    if (empty) continue;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        out += renderNodes(node.children, [...stack, { value: item, path: path === null ? null : `${path}.${i}` }], examples, edit);
      });
    } else if (typeof value === 'object') {
      out += renderNodes(node.children, [...stack, { value, path }], examples, edit);
    } else {
      out += renderNodes(node.children, stack, examples, edit);
    }
  }
  return out;
}

// ---- Modo edición: qué dato es cada texto -----------------------------------------
//
// 29/10/2026 — para editar sobre la vista previa del editor, cada texto del
// contenido que se ve en la página va dentro de <k-dato data-k-ruta="…"> con
// su ruta ('titular', 'servicios.2.descripcion', 'bloques.historia.titulo').
// Un elemento propio y no un <span>: las plantillas dan estilo a los span de
// sus titulares (palabras resaltadas) y la vista dejaría de parecerse a la web.
//
// El motor no sabe al pintar un valor si está dentro de un atributo
// (alt="{{nombre}}") o de <title>, donde una etiqueta rompería la página. Por
// eso pinta marcas invisibles alrededor de cada valor y, al final, un repaso
// del HTML (applyEditMarks) las convierte en <k-dato> solo en el texto
// visible y las quita en lo demás. Nada de esto ocurre fuera del modo edición:
// lo que se publica sale idéntico (hay una prueba que lo compara).

const MARK_OPEN = '\uE000';
const MARK_BLOCK = '\uE003';
const MARK_SEP = '\uE001';
const MARK_CLOSE = '\uE002';
const EDIT_MARK_CHARS = /[\uE000-\uE004]/g;
/** Una foto (29/10/2026): va en src="…", así que no acaba en un <k-dato>
 *  sino en un data-k-foto del <img> que la contiene. */
const MARK_PHOTO = '\uE004';

/** El dato del contenido que guarda una foto de la plantilla, o null. La
 *  portada de muestra del oficio (sin foto propia) también es «la portada»:
 *  lo que se suba pulsándola pasa a ser la suya. Las de «equipo» y «trabajo»
 *  son de muestra y no tienen dato. */
function photoContentPath(path: string | null): string | null {
  if (path === 'logo') return 'imagenes.logo';
  if (path === 'fotos.portada') return 'imagenes.portada';
  if (path && /^bloques\.[^.]+\.foto$/.test(path)) return path;
  return null;
}

/** Elementos cuyo contenido no es HTML: una etiqueta dentro se vería escrita. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'title', 'textarea', 'noscript', 'iframe', 'xmp', 'option']);

/** Si un dato del contenido se edita como texto sobre la vista. Las rutas de
 *  fotos e iconos van en atributos y se cambian desde el formulario. */
export function isEditablePath(content: SiteContent, path: string): boolean {
  if (/\.(icono|foto|fotoAlt|alt)$/.test(path)) return false;
  return resolveContentPath(content, path) !== undefined;
}

/** Convierte las marcas en <k-dato> donde son texto visible y las quita donde
 *  no (atributos, comentarios, <title>, <script>…). Exportada para las pruebas. */
export function applyEditMarks(html: string): string {
  let out = '';
  let state: 'text' | 'tag' | 'comment' | 'raw' = 'text';
  let quote = '';
  let tagName = '';
  let rawTag = '';
  let photo = '';
  const closers: string[] = [];
  for (let i = 0; i < html.length; i++) {
    const ch = html[i];
    if (ch === MARK_OPEN || ch === MARK_BLOCK || ch === MARK_PHOTO) {
      const sep = html.indexOf(MARK_SEP, i);
      const ruta = sep > i ? html.slice(i + 1, sep) : '';
      i = sep > i ? sep : i;
      if (ch === MARK_PHOTO) {
        // Una foto: su ruta va en el <img> donde está, al cerrar la etiqueta.
        if (state === 'tag' && tagName === 'img' && ruta) photo = ruta;
        closers.push('');
      } else if (state === 'text' && ruta) {
        out += ch === MARK_BLOCK ? `<k-dato data-k-ruta="${esc(ruta)}" data-k-bloque style="display:block">` : `<k-dato data-k-ruta="${esc(ruta)}">`;
        closers.push('</k-dato>');
      } else closers.push('');
      continue;
    }
    if (ch === MARK_CLOSE) {
      out += closers.pop() ?? '';
      continue;
    }
    if (ch === MARK_SEP) continue;
    if (state === 'tag' && !quote && ch === '>' && photo) {
      const attr = ` data-k-foto="${esc(photo)}"`;
      out = out.endsWith('/') ? `${out.slice(0, -1)}${attr}/` : out + attr;
      photo = '';
    }
    out += ch;
    if (state === 'text') {
      if (ch === '<') {
        if (html.startsWith('!--', i + 1)) state = 'comment';
        else if (/[a-zA-Z/!]/.test(html[i + 1] ?? '')) {
          state = 'tag';
          photo = '';
          const m = /^\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(i + 1, i + 40));
          tagName = html[i + 1] === '/' ? '' : (m?.[1] ?? '').toLowerCase();
        }
      }
    } else if (state === 'tag') {
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') {
        state = RAW_TEXT_ELEMENTS.has(tagName) && html[i - 1] !== '/' ? 'raw' : 'text';
        rawTag = tagName;
      }
    } else if (state === 'comment') {
      if (ch === '>' && html.slice(i - 2, i) === '--') state = 'text';
    } else if (state === 'raw') {
      if (ch === '<' && html.slice(i + 1, i + 2 + rawTag.length).toLowerCase() === `/${rawTag}`) {
        state = 'tag';
        tagName = '';
      }
    }
  }
  return out;
}

// ---- El título de una sección ------------------------------------------------
//
// 29/10/2026 — «En qué le podemos ayudar», «Lo que más nos preguntan»: cada
// plantilla escribe los suyos, y hasta hoy el cliente no podía cambiarlos (no
// eran un dato, así que el editor no tenía nada que marcar). Para Google
// pesan, y el tono de una plantilla no siempre es el del negocio.
//
// La plantilla marca su título con data-k-titulo-seccion (<h2 data-k-titulo-seccion>…</h2>) y
// el motor pone dentro el del cliente (datos.titulos) si lo hay. Si no, queda
// el de la plantilla: así cada una conserva su texto por defecto y un cliente
// que cambia de plantilla conserva el suyo. El atributo no llega a la web.
// En el editor, el título va en un <k-dato> como cualquier texto; el de la
// plantilla, con data-k-defecto, porque lo que enseña no es el valor del dato
// (que está vacío) y la vista lo tiene que saber (SiteLivePreview).
//
// Se hace sobre el HTML ya pintado, no en Mustache: el título por defecto
// puede llevar huecos ({{nombre}} en «sobre») y lo que importa es lo que
// queda entre la etiqueta y su cierre. (No confundir con data-k-titulo, sin
// «-seccion»: es el de cada pestaña y cada vídeo de los bloques ricos.)

const TITLE_ATTR_RE = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*?)\s+data-k-titulo-seccion(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?(?=[\s/>])([^>]*)>/;

/** Quita las marcas del modo edición con su ruta: el título por defecto va
 *  entero en un <k-dato>, y uno dentro de otro no se podría editar. */
function stripEditMarks(html: string): string {
  return html.replace(new RegExp(`[${MARK_OPEN}${MARK_BLOCK}${MARK_PHOTO}][^${MARK_SEP}]*${MARK_SEP}`, 'g'), '').replace(new RegExp(MARK_CLOSE, 'g'), '');
}

/** El título de la sección `tipo`: el del cliente donde la plantilla marcó el
 *  suyo. Sin marca, la sección sale como la escribió la plantilla. Exportada
 *  para las pruebas. */
function titleSpan(html: string): { m: RegExpExecArray; start: number; end: number } | null {
  const m = TITLE_ATTR_RE.exec(html);
  if (!m) return null;
  const start = m.index + m[0].length;
  // Su cierre, contando las del mismo nombre que se abran dentro.
  const tags = new RegExp(`<(/?)${m[1]}(?=[\\s/>])[^>]*>`, 'gi');
  tags.lastIndex = start;
  let depth = 1;
  let end = -1;
  for (let t = tags.exec(html); t; t = tags.exec(html)) {
    depth += t[1] ? -1 : 1;
    if (depth === 0) {
      end = t.index;
      break;
    }
  }
  return { m, start, end };
}

/** Lo que pone el título marcado de una pieza ya pintada, o null. Con esto,
 *  una variante del motor lleva el título de la plantilla y no uno genérico. */
export function markedTitle(html: string): string | null {
  const t = titleSpan(html);
  return t && t.end >= 0 ? html.slice(t.start, t.end).trim() || null : null;
}

export function sectionTitle(html: string, tipo: SiteSectionType, titulos: Partial<Record<string, string>> | undefined, edit: boolean): string {
  const t = titleSpan(html);
  if (!t) return html;
  const { m, start, end } = t;
  const open = `<${m[1]}${m[2]}${m[3]}>`;
  const titled = (SITE_TITLED_SECTIONS as readonly string[]).includes(tipo);
  if (end < 0 || !titled) return html.slice(0, m.index) + open + html.slice(start);
  const own = (titulos?.[tipo] ?? '').trim();
  let inner = own ? esc(own) : html.slice(start, end);
  if (edit) {
    inner = own
      ? `<k-dato data-k-ruta="titulos.${tipo}">${inner}</k-dato>`
      : `<k-dato data-k-ruta="titulos.${tipo}" data-k-defecto>${stripEditMarks(inner)}</k-dato>`;
  }
  return html.slice(0, m.index) + open + inner + html.slice(end);
}

/** Pinta una pieza suelta. Exportado para el validador y las pruebas. */
export function renderMustache(source: string, view: object, examples: Iterable<string> = []): string {
  return renderNodes(parseMustache(source), [{ value: view, path: '' }], new Set(examples));
}

// ---- Qué se pinta --------------------------------------------------------------

/** Lo que aporta quien publica o enseña la web, no el contenido: los datos del
 *  negocio, las fotos, el formulario y, solo en el borrador, lo que viene de
 *  Google en vivo (que no se puede guardar; ver places-retention.ts). */
export interface SiteRenderContext {
  negocio: {
    nombre: string;
    telefono: string | null;
    direccion: string | null;
    mapsUrl: string | null;
    /** Solo con datos de verdad (reviews contratado, o Google en vivo en el
     *  borrador). Nunca una valoración inventada ni «0 reseñas». */
    valoracion: string | null;
    numResenas: string | null;
  };
  /** Rutas DENTRO del sitio ('assets/portada.jpg'); el motor les antepone
   *  lo que haga falta según la profundidad de cada página. */
  fotos: { portada: string | null; equipo: string | null; trabajo: string | null };
  /** URL del buzón del portal. Null = formulario de muestra (borrador). */
  formAction: string | null;
  /** Borrador: banda de propuesta, noindex y formulario de muestra. */
  borrador: boolean;
  bannerHtml?: string | null;
  /** Lo nuestro al final de la página (la oferta «La quiero» del borrador).
   *  Va con sus propios estilos en línea: es de Kairikos, no de su web. */
  footerHtml?: string | null;
  /** HTML ya hecho de Google en vivo, solo en el borrador. */
  resenasHtml?: string | null;
  citasHtml?: string | null;
  atribucionGoogleHtml?: string | null;
  /** Horario de Google en vivo (borrador); si no, el del contenido. */
  horario?: { dias: string; horas: string }[] | null;
  now?: Date;
  /** Web publicada (entrega 4): añade aviso legal, privacidad y cookies,
   *  y sus enlaces en el pie. El borrador no las lleva: no es una web. */
  legales?: boolean;
  /** Entrega 5: la dirección pública de la web, con barra final
   *  ('https://fontaneriasuarez.es/'). Con ella salen la canónica, el mapa del
   *  sitio y las URL absolutas de las tarjetas para redes y de los datos
   *  estructurados. Sin ella (o en el borrador), no. */
  siteUrl?: string | null;
  /** 26/12/2026 — las páginas viven SIN barra final («…/servicios»). Es lo que
   *  pasa en nuestro alojamiento: Next redirige «…/servicios/» a la versión sin
   *  barra, y una canónica o un sitemap que apuntan a una redirección le dicen a
   *  Google que esa no es la página. En el servidor del cliente es al revés: la
   *  página es una carpeta con su index.html y la dirección buena lleva barra. */
  sinBarraFinal?: boolean;
  /** 29/10/2026 — la vista previa del EDITOR (el contenido sin guardar, al
   *  lado del formulario). Nunca en lo que se publica: ver EDIT_MODE_HEAD. */
  edicion?: boolean;
}

/**
 * Lo que lleva la página en la vista previa del editor, al principio de
 * <head> para que llegue antes que los scripts de la plantilla. Las
 * plantillas esconden secciones hasta que entran en pantalla
 * (IntersectionObserver) y animan cifras y cintas: en un editor eso deja
 * huecos vacíos justo donde el cliente acaba de escribir, y cada vez que la
 * vista se repinta (con cada cambio) volvería a empezar. Así que aquí todo
 * «entra en pantalla» al momento y la página dice preferir menos movimiento.
 * Las cinco plantillas del 29/10 lo respetan en su JS, pero no lo exige el
 * validador: una que no lo haga se verá animada en el editor, sin más.
 */
export const EDIT_MODE_HEAD = `<script>(function(){var IO=function(cb){this.cb=cb;};IO.prototype.observe=function(el){var cb=this.cb,self=this;setTimeout(function(){var r=el.getBoundingClientRect();cb([{target:el,isIntersecting:true,intersectionRatio:1,boundingClientRect:r,intersectionRect:r,rootBounds:null,time:0}],self);},0);};IO.prototype.unobserve=function(){};IO.prototype.disconnect=function(){};IO.prototype.takeRecords=function(){return[];};window.IntersectionObserver=IO;var mm=window.matchMedia;window.matchMedia=function(q){if(/prefers-reduced-motion/.test(q)){return{matches:/reduce/.test(q),media:q,onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false;}};}return mm.call(window,q);};})();</script>`;

/** La leyenda de los datos de ejemplo. La pone el motor, igual en todas las
 *  webs; la plantilla solo le da estilo (.leyenda-ejemplos). */
export const EXAMPLE_LEGEND_HTML =
  '<p class="leyenda-ejemplos" role="note">Los datos marcados son de ejemplo: usted los cambia o los quita antes de publicar.</p>';

/** 02/11/2026 — el botón flotante de WhatsApp que pone el motor cuando el
 *  negocio tiene número y la plantilla no pinta el suyo (data-k-whatsapp en
 *  su marco, como Circuito, que lo empareja con el de llamar). Abajo a la
 *  DERECHA: la leyenda de ejemplos va abajo a la izquierda en todas. El verde
 *  es el de WhatsApp a propósito: es lo que el visitante reconoce, no un color
 *  de la plantilla. Estilos en línea para no depender de ninguna hoja. */
export function whatsappFloatHtml(href: string): string {
  return (
    `<a class="k-whatsapp" data-k-whatsapp href="${esc(href)}" target="_blank" rel="noopener" aria-label="Escribir por WhatsApp" title="Escribir por WhatsApp"` +
    ' style="position:fixed;right:16px;bottom:16px;z-index:65;display:grid;place-items:center;width:56px;height:56px;border-radius:50%;background:#25d366;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.25)">' +
    '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.7 13.6L3 21l4.5-1.2A9 9 0 1 0 12 3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
    '<path d="M9.3 7.6c.3-.1.6 0 .7.3l.8 1.8c.1.3 0 .6-.2.8l-.6.6c.6 1.2 1.6 2.2 2.8 2.8l.6-.6c.2-.2.5-.3.8-.2l1.8.8c.3.1.4.4.3.7l-.3 1c-.2.5-.7.8-1.2.8-3.6-.3-6.5-3.2-6.8-6.8 0-.5.3-1 .8-1.2z" fill="currentColor"/></svg></a>'
  );
}

/** El texto del menú de una web de una página, por sección. Las que no están
 *  aquí no salen en el menú. Orden = prioridad: caben cinco. */
const MENU_LABELS: Partial<Record<SiteSectionType, string>> = {
  servicios: 'Servicios',
  precios: 'Precios',
  opiniones: 'Opiniones',
  faq: 'Preguntas',
  sobre: 'Nosotros',
  zona: 'Zona',
  proceso: 'Cómo trabajamos',
};
export const MENU_MAX_LINKS = 5;

/** 24/12/2026 — una plantilla puede decidir su menú de una página: las
 *  secciones que llevan data-k-menu="Nuestros panes" en su marcado son las que
 *  salen, con ese texto y en el orden de la página. Es lo que hacía falta para
 *  que una landing convertida conserve el suyo («Nuestros panes · Cómo
 *  encargar · Horario y tienda») y no uno genérico. Sin ninguna marcada, el de
 *  siempre. Con varias páginas manda siempre la lista de páginas. */
const MENU_ATTR_RE = /\sdata-k-menu="([^"]+)"/;

type View = Record<string, unknown>;

function phoneHref(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d+]/g, '');
  if (digits.length < 9) return null;
  return digits.startsWith('+') ? digits : `+34${digits}`;
}

/** 03/11/2026 — la palabra resaltada del titular (datos.titular_resalte):
 *  se envuelve la primera vez que aparece en el texto del primer <h1> de la
 *  página, que en la portada es el titular. Va después de las marcas del
 *  editor: dentro de su <k-dato> el texto sigue siendo el titular entero, así
 *  que editarlo en la vista no pierde nada. Si no aparece tal cual, nada. */
export function resaltarTitular(html: string, resalte: string): string {
  const palabras = esc(resalte.trim());
  if (!palabras) return html;
  return html.replace(/(<h1\b[^>]*>)([\s\S]*?)(<\/h1>)/i, (todo, abre: string, dentro: string, cierra: string) => {
    let hecho = false;
    const nuevo = dentro.replace(/(^|>)([^<]*)/g, (trozo, mayor: string, texto: string) => {
      const i = hecho ? -1 : texto.indexOf(palabras);
      if (i < 0) return trozo;
      hecho = true;
      return `${mayor}${texto.slice(0, i)}<em class="k-resalte">${palabras}</em>${texto.slice(i + palabras.length)}`;
    });
    return hecho ? abre + nuevo + cierra : todo;
  });
}

/** El aspecto de partida de lo que llegó el 03/11/2026 (la palabra resaltada
 *  y la nota del precio). Antes de la hoja de la plantilla, que lo retoca.
 *  El resalte, subrayado en el acento y con el color del texto: el motor no
 *  sabe si la portada es clara u oscura, y un color de acento sobre una
 *  oscura no llegaba al contraste (Cercano y Señal en el laboratorio). */
const EXTRAS_CSS =
  '<style id="extras-kairikos">.k-resalte{font-style:normal;color:inherit;text-decoration:underline;text-decoration-color:var(--k-acento,currentColor);text-decoration-thickness:.09em;text-underline-offset:.14em;text-decoration-skip-ink:none}.precio-nota{display:block;font-size:.78em;font-weight:400;letter-spacing:0;text-transform:none}</style>';

/** El enlace de wa.me: solo cifras, con el prefijo del país (sin «+» ni el
 *  «00» de marcar desde fuera). Vacío si no hay número que valga. */
export function whatsappHref(phone: string): string {
  const tel = phoneHref(phone.replace(/^\s*00/, '+'));
  return tel ? `https://wa.me/${tel.slice(1)}` : '';
}

/** Lo que ve una plantilla. Los datos del contenido van en la raíz, con su
 *  ruta, para que las marcas de ejemplo funcionen tal cual. */
function buildView(content: SiteContent, ctx: SiteRenderContext, base: string): View {
  const d = content.datos;
  const horario = ctx.horario && ctx.horario.length ? ctx.horario : d.horario;
  const prefix = (p: string | null) => (p && !/^(https?:)?\/\//.test(p) ? base + p : p);
  return {
    ...d,
    horario,
    horario_resumen: horario.length === 1 ? `${horario[0].dias}, ${horario[0].horas}` : '',
    // 03/11/2026 — para que una plantilla pinte el plano con tiempos solo si
    // el negocio los ha escrito (Circuito).
    zona: { ...d.zona, con_tiempos: d.zona.lugares.some((l) => l.tiempo) },
    sobre_html: renderSiteMarkdown(textoObrador(d, ctx.negocio.direccion)),
    faq: d.faq.map((f) => ({ ...f, respuesta_html: renderSiteMarkdown(f.respuesta) })),
    nombre: ctx.negocio.nombre,
    telefono: ctx.negocio.telefono ?? '',
    telefono_href: phoneHref(ctx.negocio.telefono) ?? '',
    // 02/11/2026 — el WhatsApp lo escribe el cliente en sus datos (ver
    // site-content.ts). Sin un número que se pueda marcar, sin botón.
    whatsapp_href: whatsappHref(d.whatsapp),
    direccion: ctx.negocio.direccion ?? '',
    maps_url: ctx.negocio.mapsUrl ?? '',
    valoracion: ctx.negocio.valoracion ?? '',
    num_resenas: ctx.negocio.numResenas ?? '',
    resenas_html: ctx.resenasHtml ?? '',
    citas_html: ctx.citasHtml ?? '',
    atribucion_google_html: ctx.atribucionGoogleHtml ?? '',
    // 28/10/2026 — el logo que subió el cliente (site-uploads.ts). Vacío, la
    // plantilla escribe el nombre como siempre.
    logo: prefix(content.imagenes?.logo || null) ?? '',
    fotos: {
      portada: prefix(ctx.fotos.portada) ?? '',
      equipo: prefix(ctx.fotos.equipo) ?? '',
      trabajo: prefix(ctx.fotos.trabajo) ?? '',
    },
    formulario: { muestra: !ctx.formAction },
    // Para el «© año» del pie: la plantilla no puede escribir cifras.
    anio: String((ctx.now ?? new Date()).getFullYear()),
    legales: ctx.legales ? LEGAL_PAGES.map((p) => ({ titulo: p.titulo, href: `${base}${p.ruta}/` })) : [],
    // Entrega 5: para que el marco pueda enlazar al blog (en el pie, por
    // ejemplo). Vacío si no hay ninguna entrada publicada.
    blog: publishedEntries(content).length ? { titulo: content.blog.titulo, intro: content.blog.intro, href: `${base}blog/` } : '',
  };
}

/** Si una sección tiene algo que enseñar. Las fijas (portada, llamada,
 *  contacto) siempre: son las que llevan el teléfono. */
export function sectionHasContent(tipo: SiteSectionType, view: View): boolean {
  const d = view as unknown as SiteContent['datos'] & { valoracion: string; resenas_html: string };
  switch (tipo) {
    case 'portada':
    case 'llamada':
    case 'contacto':
      return true;
    case 'cifras':
      return d.cifras.length > 0;
    case 'servicios':
      return d.servicios.length > 0;
    case 'sobre':
      return d.sobre.trim() !== '';
    case 'proceso':
      return d.proceso.length > 0;
    case 'garantias':
      return d.garantias.length > 0;
    case 'precios':
      return d.precios.filas.length > 0;
    case 'opiniones':
      return Boolean(d.valoracion) || Boolean(d.resenas_html);
    case 'faq':
      return d.faq.length > 0;
    case 'zona':
      return d.zona.texto.trim() !== '' || d.zona.lugares.length > 0;
  }
}

/** La ruta del archivo de una página y lo que hay que anteponer a los enlaces
 *  relativos desde ella. */
export function pageFile(ruta: string): { path: string; base: string } {
  if (!ruta) return { path: 'index.html', base: '' };
  return { path: `${ruta}/index.html`, base: '../'.repeat(ruta.split('/').length) };
}

interface RenderedSection {
  kind: 'section' | 'block';
  anchor: string;
  tipo: SiteSectionType | 'bloque' | 'blog';
  html: string;
}

function blockView(block: SiteBlock, base: string): View {
  // La foto de un bloque es una ruta dentro del sitio: desde una página
  // anidada hay que subir de nivel, igual que con las fotos del negocio.
  const foto = block.foto && !/^(https?:)?\/\//.test(block.foto) ? base + block.foto : block.foto;
  return { ...block, foto, texto_html: renderSiteMarkdown(block.texto) };
}

/** Lo que necesitan algunas variantes del motor y no está en la vista: las
 *  fotos distintas que haya (el abanico de P3) y la de «quiénes somos» (la
 *  del equipo, la de un trabajo o, si no hay otra, la de portada). */
function variantExtras(view: View): View {
  const f = view.fotos as { portada: string; equipo: string; trabajo: string };
  return {
    kv_fotos: [...new Set([f.trabajo, f.portada, f.equipo].filter(Boolean))].map((src) => ({ src })),
    kv_foto_sobre: f.equipo || f.trabajo || f.portada,
  };
}

function renderSections(
  template: SiteTemplateSource,
  content: SiteContent,
  page: SitePage,
  view: View,
  edit?: (path: string) => boolean,
): RenderedSection[] {
  const examples = new Set(content.ejemplos);
  const rendered: RenderedSection[] = [];
  for (const ref of page.secciones) {
    if (ref.oculta) continue;
    if (ref.tipo === 'bloque') {
      const block = content.bloques.find((b) => b.id === ref.id);
      if (block && isRichBlockType(block.tipo)) {
        // 28/10/2026 — los ricos los pinta el motor, en cualquier plantilla
        // (site-rich-blocks.ts).
        const rich = { ...block, tipo: block.tipo };
        if (richBlockHasContent(rich)) {
          const ejemplo = content.ejemplos.some((e) => e.startsWith(`bloques.${block.id}.`));
          const base = pageFile(page.ruta).base;
          const variante = blockVariant(block.tipo, ref.variante)?.id;
          // 31/10/2026 — si la plantilla trae su marco (bloque_galeria), el
          // marco es suyo y el cuerpo sigue siendo del motor
          // (richBlockFrameView). Lo de ejemplo se marca entero con
          // .dato-ejemplo-bloque, como en el del motor: sin quitar sus rutas
          // de examples, el título saldría resaltado dos veces.
          const frame = template.secciones[`bloque_${block.tipo}`];
          const html = frame
            ? renderNodes(
                parseMustache(frame),
                [
                  { value: { ...view, ancla: `bloque-${block.id}` }, path: '' },
                  { value: { ...richBlockFrameView(rich, base, Boolean(edit), variante), ejemplo }, path: `bloques.${block.id}` },
                ],
                new Set([...examples].filter((e) => !e.startsWith(`bloques.${block.id}.`))),
                edit,
              )
            : renderRichBlock(rich, base, ejemplo, Boolean(edit), variante);
          rendered.push({ kind: 'block', anchor: `bloque-${block.id}`, tipo: 'bloque', html });
        }
        continue;
      }
      const source = block ? template.secciones[`bloque_${block.tipo as SiteBlockType}`] : undefined;
      if (!block || !source) continue;
      if (!block.titulo && !block.texto && block.items.length === 0) continue;
      const anchor = `bloque-${block.id}`;
      const stack: Ctx[] = [
        { value: { ...view, ancla: anchor }, path: '' },
        { value: blockView(block, pageFile(page.ruta).base), path: `bloques.${block.id}` },
      ];
      rendered.push({ kind: 'block', anchor, tipo: 'bloque', html: renderNodes(parseMustache(source), stack, examples, edit) });
      continue;
    }
    const own = template.secciones[ref.tipo];
    if (!own || !sectionHasContent(ref.tipo, view)) continue;
    // 30/10/2026 — la variante elegida: la de la plantilla si la trae, si no
    // la del motor. La del motor lleva el título que marca la pieza propia de
    // la plantilla, para que cambiar de disposición no cambie lo que dice.
    const variante = sectionVariant(ref.tipo, ref.variante);
    const ownVariant = variante ? template.secciones[variantPart(ref.tipo, variante.id)] : undefined;
    const engineVariant = variante && !ownVariant ? VARIANT_SOURCES[ref.tipo]?.[variante.id] : undefined;
    const source = ownVariant ?? engineVariant ?? own;
    const sectionView: View = { ...view, ancla: ref.tipo };
    if (engineVariant) {
      sectionView.kv_titulo =
        markedTitle(renderNodes(parseMustache(own), [{ value: sectionView, path: '' }], new Set())) ?? esc(VARIANT_DEFAULT_TITLES[ref.tipo] ?? '');
    }
    // Las fotos extra, también a la versión propia de la plantilla: la de
    // Sello del abanico (P3) las necesita igual que la del motor.
    if (variante) Object.assign(sectionView, variantExtras(view));
    rendered.push({
      kind: 'section',
      anchor: ref.tipo,
      tipo: ref.tipo,
      html: sectionTitle(renderNodes(parseMustache(source), [{ value: sectionView, path: '' }], examples, edit), ref.tipo, content.datos.titulos, Boolean(edit)),
    });
  }
  return rendered;
}

type MenuLink = { titulo: string; href: string; actual: boolean };

/**
 * El menú de `page`, con los enlaces relativos a ella.
 *
 * - Varias páginas: las páginas en el orden del cliente, menos la portada (la
 *   marca de la cabecera ya lleva a ella), hasta cinco.
 * - Una página: las secciones pintadas en la PORTADA (`homeRendered`), por
 *   prioridad, y Contacto siempre la última. Desde otra página (legales,
 *   blog) los anclas suben de nivel: ../#servicios.
 *
 * Entrega 5: si hay entradas publicadas, «Blog» entra siempre, delante de la
 * última página o de Contacto. Cabe porque se le quita sitio a otro enlace:
 * el menú de escritorio va en una línea y las comprobaciones lo miden.
 */
export function buildMenu(
  content: SiteContent,
  page: Pick<SitePage, 'ruta'>,
  homeRendered: (Pick<RenderedSection, 'kind' | 'tipo' | 'anchor'> & { html?: string })[],
): MenuLink[] {
  const { base } = pageFile(page.ruta);
  const blog: MenuLink[] = publishedEntries(content).length
    ? [{ titulo: content.blog.titulo, href: `${base}blog/`, actual: page.ruta === 'blog' || page.ruta.startsWith('blog/') }]
    : [];
  if (content.paginas.length > 1) {
    const pages = content.paginas
      .filter((p) => p.ruta !== '')
      .map((p) => ({ titulo: p.titulo, href: `${base}${p.ruta}/`, actual: p.ruta === page.ruta }))
      .slice(0, MENU_MAX_LINKS - blog.length);
    // Delante de la última solo si es la de contacto (lo habitual es que
    // cierre el menú); si no, al final.
    const last = content.paginas.filter((p) => p.ruta !== '').slice(0, pages.length).at(-1);
    const contactLast = Boolean(last?.secciones.some((s) => s.tipo === 'contacto' && !s.oculta));
    return blog.length && contactLast ? [...pages.slice(0, -1), ...blog, pages[pages.length - 1]] : [...pages, ...blog];
  }
  const propias = homeRendered.flatMap((r) => {
    const titulo = r.html?.match(MENU_ATTR_RE)?.[1];
    return titulo ? [{ titulo, href: `${base}#${r.anchor}`, actual: false }] : [];
  });
  if (propias.length) return [...propias.slice(0, MENU_MAX_LINKS - blog.length), ...blog];
  const present = new Set(homeRendered.filter((r) => r.kind === 'section').map((r) => r.tipo));
  const links = (Object.keys(MENU_LABELS) as SiteSectionType[])
    .filter((tipo) => present.has(tipo))
    .slice(0, MENU_MAX_LINKS - blog.length - (present.has('contacto') ? 1 : 0))
    .map((tipo) => ({ titulo: MENU_LABELS[tipo] as string, href: `${base}#${tipo}`, actual: false }));
  links.push(...blog);
  if (present.has('contacto')) links.push({ titulo: 'Contacto', href: `${base}#contacto`, actual: false });
  return links;
}

/**
 * Entrega 5 — los anclas a secciones que están en OTRA página. Una plantilla
 * escribe href="#contacto" en el botón de la portada sin saber si el
 * formulario está en la misma página o en «Contacto». El motor sí lo sabe:
 * lo apunta a la página que tiene esa sección; si no la tiene ninguna, al
 * teléfono (para «contacto») o lo deja (un ancla sin destino no hace nada).
 * Solo toca anclas de secciones y bloques: #contenido, #menu o los iconos
 * (#i-…) son del propio documento.
 */
function fixCrossPageAnchors(
  html: string,
  ruta: string,
  anchorsByPage: Map<string, Set<string>>,
  telHref: string | null,
): string {
  const here = anchorsByPage.get(ruta) ?? new Set<string>();
  const { base } = pageFile(ruta);
  const sections = new Set<string>(SITE_SECTION_TYPES);
  return html.replace(/(<a\b[^>]*?\shref=")#([a-z0-9-]+)"/g, (match, pre: string, anchor: string) => {
    if (!sections.has(anchor) && !anchor.startsWith('bloque-')) return match;
    if (here.has(anchor)) return match;
    for (const [other, anchors] of anchorsByPage) {
      if (anchors.has(anchor)) return `${pre}${base}${other ? `${other}/` : ''}#${anchor}"`;
    }
    return anchor === 'contacto' && telHref ? `${pre}tel:${telHref}"` : match;
  });
}

/** «20 de octubre de 2026». En UTC: la fecha es un día, no un instante. */
export function formatEntryDate(fecha: string): string {
  return new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${fecha}T00:00:00Z`));
}

/** El extracto de la lista: el que escribió el cliente o el principio del
 *  texto, sin marcas de formato y cortado en una palabra. */
export function entryExcerpt(entry: Pick<SiteBlogEntry, 'extracto' | 'texto'> & { html?: string }, max = 180): string {
  if (entry.extracto.trim()) return entry.extracto.trim();
  // Las del SEO traen HTML: se le quitan las etiquetas (toPlainText es la
  // misma limpieza que se usa para títulos).
  const plain = (entry.html ? toPlainText(entry.html.replace(/<\/(p|h[2-6]|li)>/g, ' ')) : entry.texto)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{2,3} +/gm, '')
    .replace(/^[-*] +|^\d{1,2}[.)] +/gm, '')
    .replace(/\*+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30)).trim()}…`;
}

function entryView(entry: SiteBlogEntry, base: string): View {
  const foto = entry.foto && !/^(https?:)?\/\//.test(entry.foto) ? base + entry.foto : entry.foto;
  return {
    titulo: entry.titulo,
    href: `${base}blog/${entry.slug}/`,
    fecha: formatEntryDate(entry.fecha),
    fecha_iso: entry.fecha,
    extracto: entryExcerpt(entry),
    foto,
    foto_alt: entry.fotoAlt,
    // El HTML del SEO se limpia al pintarlo además de al guardarlo: el campo
    // también lo puede mandar el editor del cliente, y una web alojada se
    // sirve desde el dominio del portal.
    texto_html: entry.html ? sanitizeArticleHtml(entry.html) : renderSiteMarkdown(entry.texto),
  };
}

/** Si la plantilla no trae las piezas del blog (las de antes de la entrega
 *  5), una versión sencilla con clases propias. Feo pero digno; las
 *  plantillas nuevas no pasan el validador sin las suyas. */
const BLOG_FALLBACK: Record<(typeof SITE_BLOG_PARTS)[number] | (typeof SITE_PAGE_PARTS)[number], string> = {
  cabecera_pagina: '<header id="{{ancla}}" style="max-width:72rem;margin:0 auto;padding:3rem 1rem 0"><h1>{{pagina.titulo}}</h1></header>',
  blog_lista: `<section id="{{ancla}}" style="max-width:46rem;margin:0 auto;padding:3rem 1rem"><h1>{{blog.titulo}}</h1>{{#blog.intro}}<p>{{blog.intro}}</p>{{/blog.intro}}{{#entradas}}<article style="margin-top:2rem"><h2><a href="{{href}}">{{titulo}}</a></h2><p><time datetime="{{fecha_iso}}">{{fecha}}</time></p><p>{{extracto}}</p></article>{{/entradas}}</section>`,
  blog_articulo: `<article id="{{ancla}}" style="max-width:46rem;margin:0 auto;padding:3rem 1rem;overflow-wrap:anywhere"><p><a href="{{blog.href}}">{{blog.titulo}}</a></p><h1>{{entrada.titulo}}</h1><p><time datetime="{{entrada.fecha_iso}}">{{entrada.fecha}}</time></p>{{#entrada.foto}}<img src="{{entrada.foto}}" alt="{{entrada.foto_alt}}" style="max-width:100%;height:auto">{{/entrada.foto}}{{{entrada.texto_html}}}</article>`,
};

function renderBlogPart(template: SiteTemplateSource, part: (typeof SITE_BLOG_PARTS)[number] | (typeof SITE_PAGE_PARTS)[number], view: View): string {
  return renderNodes(parseMustache(template.secciones[part] ?? BLOG_FALLBACK[part]), [{ value: view, path: '' }], new Set());
}

/** El envío del formulario: el mismo comportamiento que web-draft-html.ts, que
 *  es el que ya funciona en producción. Si el envío falla se enseña el
 *  teléfono: un formulario mudo es peor que no tenerlo.
 *
 *  30/10/2026 — P4 (portada con formulario, site-section-variants.ts) pone un
 *  segundo formulario en la página: además del de contacto (#kairikos-form,
 *  el que exige el validador a toda plantilla), cualquier <form
 *  data-kairikos-form> con su aviso dentro ([data-kairikos-form-note]). Los
 *  mismos campos y el mismo buzón.
 *
 *  03/11/2026 — una plantilla puede pedir más campos (zona, servicio, email;
 *  Circuito, como la landing). El buzón sigue aceptando solo nombre, contacto
 *  y mensaje, así que los demás viajan delante del mensaje, una línea cada
 *  uno con su data-k-etiqueta (o su name): «Zona: Chamberí». Los vacíos no
 *  se mandan.
 *
 *  24/12/2026 — la nota puede traer su propio aviso de recibido en
 *  data-k-enviado, para las plantillas que tutean. */
function formScript(action: string, phone: string | null, href: string | null): string {
  const fallback =
    phone && href
      ? `No hemos podido enviarlo. Llámenos al <a href="tel:${esc(href)}">${esc(phone)}</a>.`
      : 'No hemos podido enviarlo. Inténtelo de nuevo en un momento.';
  return `<script>
(function () {
  function conectar(form, note) {
    if (!form || !note) return;
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var data = new FormData(form);
      var extra = [];
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name || el.name === "name" || el.name === "contact" || el.name === "message") return;
        var value = String(el.value || "").trim();
        if (value) extra.push((el.getAttribute("data-k-etiqueta") || el.name) + ": " + value);
      });
      var message = String(data.get("message") || "");
      if (extra.length) message = extra.join("\\n") + (message ? "\\n\\n" + message : "");
      note.hidden = false;
      note.textContent = "Enviando…";
      fetch(${JSON.stringify(action)}, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: String(data.get("name") || ""),
          contact: String(data.get("contact") || ""),
          message: message.slice(0, 2000)
        })
      })
        .then(function (res) {
          if (!res.ok) throw new Error("bad_status");
          form.reset();
          note.textContent = note.getAttribute("data-k-enviado") || "Recibido. Le respondemos enseguida.";
        })
        .catch(function () { note.innerHTML = ${JSON.stringify(fallback)}; });
    });
  }
  conectar(document.getElementById("kairikos-form"), document.getElementById("kairikos-form-note"));
  document.querySelectorAll("form[data-kairikos-form]").forEach(function (form) {
    conectar(form, form.querySelector("[data-kairikos-form-note]"));
  });
})();
</script>`;
}

/** Pinta una página completa. `menu` lo fija quien pinta una página que no
 *  está en el contenido (las legales): enlaza a las secciones de la portada. */
export function renderSitePage(
  template: SiteTemplateSource,
  content: SiteContent,
  page: SitePage,
  ctx: SiteRenderContext,
  options: {
    menu?: ReturnType<typeof buildMenu>;
    /** Lo que va en {{{secciones}}} cuando la página no sale de la lista
     *  de secciones (la lista del blog, un artículo). */
    body?: RenderedSection[];
    /** Las secciones de cada página, para apuntar los anclas que viven en
     *  otra (fixCrossPageAnchors). Solo lo pasa renderSiteFiles. */
    anchorsByPage?: Map<string, Set<string>>;
    /** Datos estructurados (schema.org) propios de esta página. */
    jsonLd?: object[];
    ogType?: 'website' | 'article';
    ogImage?: string | null;
  } = {},
): string {
  ctx = withClientImages(content, ctx);
  const { base } = pageFile(page.ruta);
  const view = buildView(content, ctx, base);
  const edit = ctx.edicion ? (path: string) => isEditablePath(content, path) : undefined;
  const rendered = options.body ?? renderSections(template, content, page, view, edit);
  if (!options.body && page.ruta !== '' && !rendered.some((r) => r.tipo === 'portada')) {
    const html = renderBlogPart(template, 'cabecera_pagina', { ...view, ancla: 'cabecera', pagina: { titulo: page.titulo } });
    rendered.unshift({ kind: 'block', anchor: 'cabecera', tipo: 'bloque', html });
  }
  const menu = options.menu ?? buildMenu(content, page, rendered);
  const isHome = page.ruta === '';
  const metaTitulo =
    page.metaTitulo || (isHome ? content.datos.titular : `${page.titulo} · ${ctx.negocio.nombre}`) || ctx.negocio.nombre;
  const metaDescripcion = page.metaDescripcion || content.datos.subtitulo;
  let html = renderNodes(
    parseMustache(template.marco),
    [
      {
        value: {
          ...view,
          menu,
          secciones: rendered.map((r) => r.html).join('\n'),
          pagina: { titulo: page.titulo, ruta: page.ruta, meta_titulo: metaTitulo, meta_descripcion: metaDescripcion, inicio: base || './' },
        },
        path: '',
      },
    ],
    new Set(content.ejemplos),
    edit,
  );
  if (edit) html = applyEditMarks(html);

  // Lo que pone el motor en toda página, sin depender de que la plantilla se
  // acuerde: noindex en el borrador (es una propuesta sobre un negocio de
  // terceros), la banda de propuesta y el envío del formulario.
  if (ctx.borrador) {
    html = html.replace(/<\/head>/i, '<meta name="robots" content="noindex, nofollow">\n</head>');
    if (ctx.bannerHtml) html = html.replace(/(<body[^>]*>)/i, `$1\n${ctx.bannerHtml}`);
  }
  if (ctx.footerHtml) html = html.replace(/<\/body>/i, `${ctx.footerHtml}\n</body>`);
  // Los enlaces legales tienen que estar en toda página publicada. Si la
  // plantilla no los pinta en su pie ({{#legales}}), los pone el motor.
  if (ctx.legales && !template.marco.includes('{{#legales}}')) {
    const links = (view.legales as { titulo: string; href: string }[])
      .map((l) => `<a href="${esc(l.href)}" style="color:inherit">${esc(l.titulo)}</a>`)
      .join(' · ');
    html = html.replace(/<\/body>/i, `<nav class="legales" aria-label="Legal" style="text-align:center;font-size:13px;padding:16px">${links}</nav>\n</body>`);
  }
  if (/class="[^"]*\bdato-ejemplo/.test(html)) {
    html = html.replace(/<\/body>/i, `${EXAMPLE_LEGEND_HTML}\n</body>`);
  }
  const whatsapp = view.whatsapp_href as string;
  if (whatsapp && !html.includes('data-k-whatsapp')) {
    html = html.replace(/<\/body>/i, `${whatsappFloatHtml(whatsapp)}\n</body>`);
  }
  // Los bloques ricos: su aspecto base ANTES del de la plantilla (que gana si
  // retoca algo) y su comportamiento al final. Solo en las páginas que los
  // llevan.
  if (html.includes('class="k-bloque')) {
    html = html.replace(/<head>/i, `<head>\n${BLOQUES_CSS}`).replace(/<\/body>/i, `${BLOQUES_JS}\n</body>`);
  }
  // 30/10/2026 — y las variantes del motor (site-section-variants-markup.ts),
  // igual: su hoja antes de la de la plantilla, su script al final.
  if (html.includes('class="kv ')) {
    html = html.replace(/<head>/i, `<head>\n${variantesCss(template.estilo?.tipografias?.titulares)}`).replace(/<\/body>/i, `${VARIANTES_JS}\n</body>`);
  }
  if (content.datos.titular_resalte && rendered.some((r) => r.tipo === 'portada')) {
    html = resaltarTitular(html, content.datos.titular_resalte);
  }
  if (html.includes('class="k-resalte"') || html.includes('class="precio-nota"')) {
    html = html.replace(/<head>/i, `<head>\n${EXTRAS_CSS}`);
  }
  if (ctx.formAction && (rendered.some((r) => r.tipo === 'contacto') || html.includes('data-kairikos-form'))) {
    html = html.replace(/<\/body>/i, `${formScript(ctx.formAction, ctx.negocio.telefono, phoneHref(ctx.negocio.telefono))}\n</body>`);
  }
  if (options.anchorsByPage) {
    html = fixCrossPageAnchors(html, page.ruta, options.anchorsByPage, phoneHref(ctx.negocio.telefono));
  }
  if (!ctx.borrador) {
    html = html.replace(/<\/head>/i, `${headMeta(ctx, page, metaTitulo, metaDescripcion, { ...options, verificacion: page.ruta === '' ? content.verificacionGoogle : '' })}\n</head>`);
  }
  // El color y la tipografía del negocio (site-style.ts): una hoja después de
  // la de la plantilla y, si cambia la letra, el enlace a la familia nueva.
  const estilo = resolveSiteStyle(template.marco, template.estilo, content.estilo);
  if (estilo) {
    html = html.replace(/<\/head>/i, `${siteStyleCss(estilo.variables)}\n</head>`);
    html = replaceGoogleFontFamilies(html, estilo.familias);
  }
  if (ctx.edicion) html = html.replace(/<head>/i, `<head>\n${EDIT_MODE_HEAD}`);
  if (!ctx.borrador) html = templateAssetsToSite(html, base);
  // Tipografías desde la propia web, nunca desde Google (site-fonts.ts). El
  // borrador lo sirve siempre el portal; la web publicada lleva su copia.
  return localizeGoogleFonts(html, ctx.borrador ? '/' : base);
}

/** 24/12/2026 — los archivos PROPIOS de una plantilla: los que son parte del
 *  diseño y no del negocio (los 48 fotogramas de la hogaza de
 *  plantillas/restauracion-hogaza y la letra de sus titulares). Viven en public/web-draft/plantillas/<carpeta>/ y
 *  la plantilla las cita por esa ruta, que es la que sirve el portal en los
 *  borradores y en el laboratorio. En la web publicada viajan con ella
 *  (website-build.ts): no le pide nada al portal. */
const TEMPLATE_ASSET_RE = /\/web-draft\/plantillas\/([a-z0-9-]+)\/([a-z0-9-]+\.(?:webp|jpg|png|svg|woff2))/g;

function templateAssetsToSite(html: string, base: string): string {
  return html.replace(TEMPLATE_ASSET_RE, (_m, dir: string, file: string) => `${base}assets/plantilla/${dir}/${file}`);
}

/** Las que cita una plantilla: de dónde se leen (dentro de public/) y dónde
 *  quedan en la web. */
export function templateAssets(template: SiteTemplateSource): { source: string; path: string }[] {
  const found = new Map<string, string>();
  for (const part of [template.marco, ...Object.values(template.secciones)]) {
    for (const m of (part ?? '').matchAll(TEMPLATE_ASSET_RE)) found.set(m[0], `assets/plantilla/${m[1]}/${m[2]}`);
  }
  return Array.from(found, ([source, path]) => ({ source, path }));
}

export interface SiteFile {
  path: string;
  content: Buffer;
}

/** 28/10/2026 — la foto de portada que subió el cliente manda sobre la de su
 *  oficio, también en las tarjetas para redes. */
function withClientImages(content: SiteContent, ctx: SiteRenderContext): SiteRenderContext {
  const portada = content.imagenes?.portada;
  return portada ? { ...ctx, fotos: { ...ctx.fotos, portada } } : ctx;
}

/** Todas las páginas de la web: las del contenido, el blog (entrega 5), las
 *  legales y, publicada con dirección conocida, sitemap.xml y robots.txt. Las
 *  fotos y las tipografías las añade quien construye (website-build.ts). */
export function renderSiteFiles(template: SiteTemplateSource, content: SiteContent, ctx: SiteRenderContext): SiteFile[] {
  ctx = withClientImages(content, ctx);
  const file = (path: string, html: string): SiteFile => ({ path, content: Buffer.from(html, 'utf8') });
  const home = content.paginas.find((p) => p.ruta === '') ?? content.paginas[0];

  // Qué secciones acaba pintando cada página: para el menú de una web de una
  // página (sale de la portada) y para los anclas entre páginas.
  const anchorsByPage = new Map<string, Set<string>>();
  let homeRendered: RenderedSection[] = [];
  for (const page of content.paginas) {
    const rendered = renderSections(template, content, page, buildView(content, ctx, pageFile(page.ruta).base));
    anchorsByPage.set(page.ruta, new Set(rendered.map((r) => r.anchor)));
    if (page === home) homeRendered = rendered;
  }
  const menuFor = (ruta: string) => buildMenu(content, { ruta }, homeRendered);
  const published = !ctx.borrador;

  const files = content.paginas.map((page) =>
    file(
      pageFile(page.ruta).path,
      renderSitePage(template, content, page, ctx, {
        menu: menuFor(page.ruta),
        anchorsByPage,
        jsonLd: page === home && published ? [localBusinessLd(content, ctx)] : undefined,
      }),
    ),
  );

  // El blog: la lista y una página por entrada, cada una con la llamada final
  // debajo (quien lee un consejo es quien acaba llamando).
  const entries = publishedEntries(content);
  if (entries.length) {
    const nombre = ctx.negocio.nombre;
    const llamada = (ruta: string) =>
      renderSections(template, content, { ruta, titulo: '', metaTitulo: '', metaDescripcion: '', secciones: [{ tipo: 'llamada' }] }, buildView(content, ctx, pageFile(ruta).base));
    const listPage: SitePage = {
      ruta: 'blog',
      titulo: content.blog.titulo,
      metaTitulo: `${content.blog.titulo} · ${nombre}`,
      metaDescripcion: content.blog.intro || `Artículos y consejos de ${nombre}.`,
      secciones: [],
    };
    const listBase = pageFile('blog').base;
    const listView = { ...buildView(content, ctx, listBase), ancla: 'blog', entradas: entries.map((e) => entryView(e, listBase)) };
    files.push(
      file(
        'blog/index.html',
        renderSitePage(template, content, listPage, ctx, {
          menu: menuFor('blog'),
          anchorsByPage,
          body: [{ kind: 'section', anchor: 'blog', tipo: 'blog', html: renderBlogPart(template, 'blog_lista', listView) }, ...llamada('blog')],
        }),
      ),
    );
    for (const entry of entries) {
      const ruta = `blog/${entry.slug}`;
      const base = pageFile(ruta).base;
      const view = { ...buildView(content, ctx, base), ancla: 'articulo', entrada: entryView(entry, base) };
      const page: SitePage = {
        ruta,
        titulo: entry.titulo,
        // Con el nombre si cabe en los ~70 caracteres que enseña Google; si
        // no, solo el título: cortado a mitad de palabra queda peor.
        metaTitulo: entry.metaTitulo || (`${entry.titulo} · ${nombre}`.length <= 70 ? `${entry.titulo} · ${nombre}` : entry.titulo),
        metaDescripcion: entry.metaDescripcion || entryExcerpt(entry, 155),
        secciones: [],
      };
      files.push(
        file(
          pageFile(ruta).path,
          renderSitePage(template, content, page, ctx, {
            menu: menuFor(ruta),
            anchorsByPage,
            body: [{ kind: 'section', anchor: 'articulo', tipo: 'blog', html: renderBlogPart(template, 'blog_articulo', view) }, ...llamada(ruta)],
            jsonLd: published ? [blogPostingLd(entry, ctx)] : undefined,
            ogType: 'article',
            ogImage: entry.foto || undefined,
          }),
        ),
      );
    }
  }

  // Las páginas legales: el texto (site-legal.ts) como un bloque de texto de
  // la plantilla, para que se vean con su diseño; sin formulario ni datos de
  // ejemplo.
  if (ctx.legales) {
    for (const legal of LEGAL_PAGES) {
      // Con vídeos, cookies y privacidad lo explican (site-legal.ts).
      const { titulo, texto } = legalPageMarkdown(legal.ruta, content.legal, ctx.negocio.nombre, { videos: videoPlatformsIn(content.bloques) });
      const page: SitePage = { ruta: legal.ruta, titulo, metaTitulo: `${titulo} · ${ctx.negocio.nombre}`, metaDescripcion: '', secciones: [{ tipo: 'bloque', id: 'legal' }] };
      const legalContent: SiteContent = {
        ...content,
        // Sin título: el h1 lo pone la cabecera de la página.
        bloques: [{ id: 'legal', tipo: 'texto', titulo: '', texto, foto: '', fotoAlt: '', items: [], fotos: [], productos: [], pestanas: [], comparativa: { columnas: [], destacada: -1, filas: [] }, hitos: [], plazos: { filas: [], nota: '' }, video: '' }],
        ejemplos: [],
      };
      files.push(file(pageFile(legal.ruta).path, renderSitePage(template, legalContent, page, { ...ctx, formAction: null }, { menu: menuFor(legal.ruta), anchorsByPage })));
    }
  }

  // El mapa del sitio y robots.txt: solo publicada y sabiendo su dirección
  // (las URL de un sitemap son absolutas). Las legales no van: no son lo que
  // nadie busca, y Google las encuentra igual por el pie.
  if (published && ctx.siteUrl) {
    const urls: { ruta: string; lastmod?: string }[] = [
      ...content.paginas.map((p) => ({ ruta: p.ruta })),
      ...(entries.length ? [{ ruta: 'blog', lastmod: entries[0].fecha }, ...entries.map((e) => ({ ruta: `blog/${e.slug}`, lastmod: e.fecha }))] : []),
    ];
    const body = urls.map((u) => `  <url><loc>${esc(pageUrl(ctx, u.ruta)!)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n');
    files.push(file('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`));
    files.push(file('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${ctx.siteUrl}sitemap.xml\n`));
  }
  return files;
}

// ---- Lo que va en el <head> de una web publicada (entrega 5) ---------------

/** La dirección de una página ('' es la portada) tal como contesta 200. La
 *  raíz de un dominio lleva siempre barra. */
export function pageUrl(ctx: Pick<SiteRenderContext, 'siteUrl' | 'sinBarraFinal'>, ruta: string): string | null {
  if (!ctx.siteUrl) return null;
  const url = ruta ? `${ctx.siteUrl}${ruta}/` : ctx.siteUrl;
  if (!ctx.sinBarraFinal || new URL(url).pathname === '/') return url;
  return url.replace(/\/+$/, '');
}

/** Una ruta del sitio en absoluto, si se conoce la dirección de la web. */
function absoluteUrl(ctx: SiteRenderContext, path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  return ctx.siteUrl ? ctx.siteUrl + path.replace(/^\/+/, '') : null;
}

function ldScript(data: object): string {
  // «</script>» dentro de un texto del cliente cerraría la etiqueta.
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

/** La canónica, las tarjetas para redes (Open Graph) y los datos
 *  estructurados. Lo pone el motor, como el noindex del borrador: una
 *  plantilla que se olvidara no se notaría hasta mirar Search Console. */
function headMeta(
  ctx: SiteRenderContext,
  page: Pick<SitePage, 'ruta'>,
  title: string,
  description: string,
  options: { jsonLd?: object[]; ogType?: 'website' | 'article'; ogImage?: string | null; verificacion?: string },
): string {
  const url = pageUrl(ctx, page.ruta);
  const image = absoluteUrl(ctx, options.ogImage ?? ctx.fotos.portada);
  const lines = [
    url ? `<link rel="canonical" href="${esc(url)}">` : '',
    // Entrega 6: la verificación de Search Console, solo en la portada.
    options.verificacion ? `<meta name="google-site-verification" content="${esc(options.verificacion)}">` : '',
    `<meta property="og:type" content="${options.ogType ?? 'website'}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    description ? `<meta property="og:description" content="${esc(description)}">` : '',
    `<meta property="og:site_name" content="${esc(ctx.negocio.nombre)}">`,
    '<meta property="og:locale" content="es_ES">',
    url ? `<meta property="og:url" content="${esc(url)}">` : '',
    image ? `<meta property="og:image" content="${esc(image)}">\n<meta name="twitter:card" content="summary_large_image">` : '',
    ...(options.jsonLd ?? []).map(ldScript),
  ];
  return lines.filter(Boolean).join('\n');
}

/** El negocio para Google: nombre, teléfono, dirección, zona. Solo con lo
 *  que el cliente tiene escrito: un dato estructurado vacío o inventado es
 *  peor que ninguno. Sin valoración: Google no la admite de uno mismo. */
function localBusinessLd(content: SiteContent, ctx: SiteRenderContext): object {
  const tel = phoneHref(ctx.negocio.telefono);
  const lugares = content.datos.zona.lugares.map((l) => l.nombre);
  const image = absoluteUrl(ctx, ctx.fotos.portada);
  return {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: ctx.negocio.nombre,
    ...(content.datos.subtitulo ? { description: content.datos.subtitulo } : {}),
    ...(ctx.siteUrl ? { url: pageUrl(ctx, '') } : {}),
    ...(tel ? { telephone: tel } : {}),
    ...(ctx.negocio.direccion ? { address: { '@type': 'PostalAddress', streetAddress: ctx.negocio.direccion, addressCountry: 'ES' } } : {}),
    ...(image ? { image } : {}),
    ...(lugares.length ? { areaServed: lugares } : {}),
  };
}

function blogPostingLd(entry: SiteBlogEntry, ctx: SiteRenderContext): object {
  const url = pageUrl(ctx, `blog/${entry.slug}`);
  const image = absoluteUrl(ctx, entry.foto || ctx.fotos.portada);
  const autor = { '@type': 'Organization', name: ctx.negocio.nombre, ...(ctx.siteUrl ? { url: pageUrl(ctx, '') } : {}) };
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: entry.titulo.slice(0, 110),
    description: entryExcerpt(entry, 155),
    datePublished: entry.fecha,
    dateModified: entry.fecha,
    author: autor,
    publisher: autor,
    ...(url ? { mainEntityOfPage: url, url } : {}),
    ...(image ? { image } : {}),
  };
}

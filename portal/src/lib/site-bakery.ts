import { emptySiteTitles, type SiteBlock, type SiteContent } from './site-content';

// =============================================================================
// 24/12/2026 — panaderías: a quién le vale la plantilla «Hogaza» y con qué
// contenido salen sus borradores.
//
// La plantilla viene de una landing de panadería que pasó Orlando («Masa
// Lenta»), con una hogaza en 3D que gira y se abre al bajar. Pidió que se
// mantuviera igual, textos incluidos, solo para panaderías y con los datos
// cambiables por cada negocio. Por eso su borrador NO lleva el texto que
// escribe la IA (site-content-ai.ts) sino el de la landing: la portada cuenta
// una historia en cuatro partes medida para esa animación, y con un texto
// genérico deja de ser la misma web. Lo de verdad del negocio (nombre,
// teléfono, dirección, horario, reseñas) llega de Google como siempre.
//
// Dos cosas del original no están, a propósito:
// - Las tres reseñas de ejemplo con nombre. Nunca se inventan opiniones: salen
//   las de Google o no sale la sección.
// - Los nombres de los panaderos, en «El obrador»: puestos en el borrador de una
//   panadería real serían personas que no existen. Son huecos (textoObrador) que
//   rellena el dueño; la calle sale sola de su dirección. En la muestra de la
//   plantilla, sin negocio, sí están los del original (site-content-samples.ts).
//
// Todo lo que afirma algo concreto (36 horas, precios, horas, ingredientes)
// va marcado como ejemplo, así que no se puede publicar sin que el dueño lo
// confirme o lo cambie.
// =============================================================================

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Más estricta que foodPhotoSet (trade-photos.ts), que junta panaderías y
 *  pastelerías porque la foto les vale a las dos: aquí todo habla de pan, y a
 *  una dulcería no. Manda el nombre; el tipo de Google, solo si no dice nada. */
export function esPanaderia(businessName: string, primaryType: string | null): boolean {
  const name = normalize(businessName);
  if (/panader|panific|tahona|masa madre|\bpan(es)?\b/.test(name)) return true;
  if (/pasteler|reposter|dulceri|confiter|bolleri|churrer|cafe|coffee|pizz|heladeri|tartas|cake|cupcake|donut/.test(name)) return false;
  return primaryType === 'bakery';
}

/** Si una plantilla reservada (templateAudience) le vale a este negocio. Una
 *  reserva que no se conoce no le vale a nadie. */
export function audienceMatches(audience: string | null, negocio: { businessName: string; primaryType: string | null } | undefined): boolean {
  if (!audience) return true;
  if (!negocio) return false;
  return audience === 'panaderia' && esPanaderia(negocio.businessName, negocio.primaryType);
}

// La vía como la escribe Google («C. Triana, 12, 35002 …») o el dueño, y cómo se
// dice dentro de una frase.
const VIAS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:calle|c\/|c\.|cl\.)\s*/i, 'la calle'],
  [/^(?:avenida|avda?\.|av\.)\s*/i, 'la avenida'],
  [/^(?:plaza|plza\.|pl\.)\s*/i, 'la plaza'],
  [/^(?:paseo|p\.º|pº|p\.)\s*/i, 'el paseo'],
  [/^(?:camino|cam\.|cno\.)\s*/i, 'el camino'],
  [/^(?:carretera|ctra\.|carr\.)\s*/i, 'la carretera'],
  [/^rambla\s*/i, 'la rambla'],
];

/** «Calle del Horno, 12 · Las Eras» → «la calle del Horno». Si no se reconoce
 *  la vía (un centro comercial, un polígono), null: mejor nada que una frase mal
 *  construida. */
export function calleDe(direccion: string | null | undefined): string | null {
  const via = (direccion ?? '').split(/[,·]/)[0].trim();
  for (const [re, nombre] of VIAS) {
    if (!re.test(via)) continue;
    const resto = via.replace(re, '').replace(/\s+(?:n[º°.]\s*)?(?:\d+\s*[a-z]?|s\/n)$/i, '').trim();
    return resto ? `${nombre} ${resto}` : null;
  }
  return null;
}

/** El texto de «El obrador» con sus huecos rellenos: lo que haya escrito el
 *  dueño, la calle de su dirección o, si falta, algo que vale para cualquiera.
 *  Un texto sin huecos sale tal cual. */
export function textoObrador(d: Pick<SiteContent['datos'], 'sobre' | 'obrador'>, direccion: string | null | undefined): string {
  const o = d.obrador;
  const huecos: Record<string, string> = {
    calle: o?.calle || calleDe(direccion) || 'el obrador',
    amasa: o?.amasa || 'Uno',
    hornea: o?.hornea || 'otro',
    desde: o?.desde ? `en ${o.desde}` : 'hace años',
  };
  return d.sobre.replace(/\{(calle|amasa|hornea|desde)\}/g, (_m, k: string) => huecos[k]);
}

const HORNADAS_ID = 'hornadas';

const bloqueHornadas: SiteBlock = {
  id: HORNADAS_ID,
  tipo: 'hornadas',
  titulo: 'Cuatro hornadas al día. Siempre hay algo recién salido.',
  texto: 'Si lo quieres todavía tibio, ven a la hora de su hornada. O encárgalo la víspera y te lo guardamos con tu nombre.',
  foto: '',
  fotoAlt: '',
  items: [],
  fotos: [],
  productos: [],
  pestanas: [],
  comparativa: { columnas: [], destacada: -1, filas: [] },
  hitos: [],
  plazos: { filas: [], nota: '' },
  hornadas: {
    filas: [
      { hora: '06:30', productos: 'Hogaza de masa madre, barra rústica' },
      { hora: '08:00', productos: 'Croissants y rollos de canela' },
      { hora: '11:00', productos: 'Pan de centeno y de semillas' },
      { hora: '17:00', productos: 'Segunda hornada de barras' },
    ],
    nota: 'Los fines de semana se agota pronto. Reserva el tuyo y no hagas cola.',
  },
  video: '',
};

/** El contenido de la landing para una panadería. Función pura. Sin horario:
 *  en el borrador llega de Google en vivo. */
export function contenidoPanaderia(city: string | null): SiteContent {
  // «Las Palmas de Gran Canaria, Las Palmas» → solo lo primero, y sin él si
  // no cabe en la línea de encima del titular.
  const ciudad = (city ?? '').split(',')[0].trim();
  const conCiudad = ciudad.length > 0 && ciudad.length <= 30;
  const datos: SiteContent['datos'] = {
    antetitulo: conCiudad ? `Panadería de masa madre · ${ciudad}` : 'Panadería de masa madre',
    titular: 'Tu pan sale del horno antes de que suene tu despertador.',
    subtitulo: 'Masa madre, 36 horas de fermentación lenta y harina de molino de piedra. Encarga hoy antes de las 20:00 y recógelo mañana, todavía tibio.',
    llamada_accion: 'Encargar para mañana',
    lema: conCiudad ? `Pan de masa madre hecho cada día en ${ciudad}.` : 'Pan de masa madre hecho cada día.',
    capitulos: [
      {
        rotulo: 'La corteza',
        titulo: 'Cruje antes de que la toques.',
        texto: 'Horneada a 250 °C sobre piedra y con vapor. Una corteza oscura y gruesa que protege la miga y la mantiene tierna durante días.',
      },
      {
        rotulo: 'El greñado',
        titulo: 'Un corte a mano, uno por hogaza.',
        texto: 'Antes de entrar al horno, cada pan se abre con una cuchilla. Por ahí respira, crece y se forma la oreja crujiente que distingue a un buen pan.',
      },
      {
        rotulo: 'La miga',
        titulo: 'Dentro, 36 horas de paciencia.',
        texto: 'Húmeda, con alveolos irregulares y un punto ácido. Así queda cuando la masa madre trabaja a su ritmo y nadie la apura.',
      },
    ],
    encargo: {
      nota: 'Sin pago por adelantado. Pagas al recoger.',
      condiciones: 'Pagas al recoger. Puedes cancelar hasta las 20:00 sin coste.',
      recogidas: [
        { texto: 'Mañana, de 07:30 a 09:00' },
        { texto: 'Mañana, de 09:00 a 12:00' },
        { texto: 'Mañana, de 12:00 a 15:00' },
        { texto: 'Mañana, de 17:00 a 20:00' },
      ],
    },
    whatsapp: '',
    sellos: ['Masa madre viva', 'Horneado cada mañana', 'Harina de molino de piedra', '36 horas de fermentación', 'Sin aditivos', 'Hecho a mano'].map((texto) => ({ texto })),
    garantias: [
      { titulo: '36 horas de fermentación', texto: 'Más sabor, corteza crujiente y un pan que aguanta tierno varios días.' },
      { titulo: 'Harina de molino de piedra', texto: 'Trigo, centeno y espelta de productores cercanos, molidos despacio.' },
      { titulo: 'Tres ingredientes, nada más', texto: 'Harina, agua y sal. Sin mejorantes, sin conservantes, sin prisas.' },
    ],
    servicios: [
      { nombre: 'Hogaza de masa madre', descripcion: 'Corteza oscura que cruje y miga húmeda con alveolos grandes. Dura tierna cuatro días.', icono: 'hogaza', precio: '5,80 €', precio_nota: 'La favorita' },
      { nombre: 'Barra rústica', descripcion: 'La de todos los días, con fermentación larga. Para bocadillos que no se desmigan.', icono: 'barra', precio: '1,60 €', precio_nota: 'Dos hornadas al día' },
      { nombre: 'Centeno con semillas', descripcion: 'Denso, aromático y saciante. Con lino, girasol y calabaza tostados en casa.', icono: 'centeno', precio: '6,20 €', precio_nota: 'Integral 100 %' },
      { nombre: 'Croissant de mantequilla', descripcion: 'Tres días de trabajo y 27 capas. Mantequilla de verdad, hojaldre que se rompe al morder.', icono: 'croissant', precio: '1,90 €', precio_nota: 'Sale a las 08:00' },
      { nombre: 'Rollo de canela', descripcion: 'Masa brioche, canela recién molida y un glaseado ligero. Pide dos, hazte ese favor.', icono: 'canela', precio: '2,80 €', precio_nota: 'Solo fines de semana' },
      { nombre: 'Pan de espelta', descripcion: 'Sabor suave con un punto dulce. El que piden quienes buscan un pan más ligero.', icono: 'espelta', precio: '5,40 €', precio_nota: 'Fácil de digerir' },
    ],
    obrador: { calle: '', amasa: '', hornea: '', desde: '2016' },
    sobre:
      'A las tres de la mañana ya hay luz en {calle}. {amasa} amasa, {hornea} hornea, y la masa madre que empezamos {desde} sigue viva en cada hogaza. No hay obrador industrial detrás: lo que ves en el mostrador se ha hecho a seis metros de ti.',
    cifras: [
      { valor: '2016', etiqueta: 'Nace nuestra masa madre' },
      { valor: '36 h', etiqueta: 'De la amasadora al horno' },
      { valor: '0', etiqueta: 'Aditivos o mejorantes' },
    ],
    proceso: [
      { titulo: 'Elige tu pan', texto: 'Añade a tu encargo lo que te apetezca: una hogaza, media docena de croissants o las dos cosas.' },
      { titulo: 'Confirma antes de las 20:00', texto: 'Esa misma noche preparamos tu masa. No pagas nada hasta que lo tienes en la mano.' },
      { titulo: 'Recógelo tibio', texto: 'Desde las 07:30, con tu nombre en la bolsa. Entras, saludas y te vas. Sin cola.' },
    ],
    precios: { nota: '', filas: [] },
    zona: { texto: '', lugares: [] },
    faq: [],
    horario: [],
    titulos: emptySiteTitles(),
  };
  const n = <T>(list: readonly T[] | undefined, ruta: (i: number) => string[]) => (list ?? []).flatMap((_, i) => ruta(i));
  return {
    version: 2,
    paginas: [
      {
        ruta: '',
        titulo: 'Inicio',
        metaTitulo: '',
        metaDescripcion: '',
        secciones: [
          { tipo: 'portada' },
          { tipo: 'garantias' },
          { tipo: 'bloque', id: HORNADAS_ID },
          { tipo: 'servicios' },
          { tipo: 'sobre' },
          { tipo: 'proceso' },
          { tipo: 'opiniones' },
          { tipo: 'contacto' },
        ],
      },
    ],
    datos,
    bloques: [structuredClone(bloqueHornadas)],
    ejemplos: [
      'antetitulo',
      'subtitulo',
      'encargo.nota',
      'encargo.condiciones',
      ...n(datos.encargo?.recogidas, (i) => [`encargo.recogidas.${i}.texto`]),
      ...n(datos.capitulos, (i) => [`capitulos.${i}.texto`]),
      ...n(datos.sellos, (i) => [`sellos.${i}.texto`]),
      ...n(datos.garantias, (i) => [`garantias.${i}.texto`]),
      `bloques.${HORNADAS_ID}.titulo`,
      ...n(datos.servicios, (i) => [`servicios.${i}.descripcion`, `servicios.${i}.precio`, `servicios.${i}.precio_nota`]),
      'sobre',
      // Aparte de 'sobre': quien solo retoca el texto no ha confirmado el año.
      'obrador.desde',
      ...n(datos.cifras, (i) => [`cifras.${i}.valor`]),
      'proceso.1.titulo',
      'proceso.2.texto',
      'lema',
    ],
    legal: { titular: '', nif: '', domicilio: '', email: '', registro: '' },
    seccionesConfirmadas: [],
    blog: { titulo: 'Blog', intro: '', entradas: [] },
    urlPublica: '',
    verificacionGoogle: '',
    imagenes: { logo: '', portada: '' },
  };
}

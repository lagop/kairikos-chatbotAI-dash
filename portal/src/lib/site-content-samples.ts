import { contenidoPanaderia } from './site-bakery';
import { defaultHomePage, emptySiteTitles, SITE_TITLED_SECTIONS, type SiteContent } from './site-content';
import type { SiteRenderContext } from './site-template';
import { renderCitasHtml, renderResenasHtml, SAMPLE_DRAFT_MARKUP } from './site-draft-markup';

// =============================================================================
// Webs con IA, entrega 1 (27/10/2026) — contenidos de muestra para probar una
// plantilla antes de que pinte la web de nadie.
//
// Los tres de las pruebas del 26/10, que fueron los que encontraron los
// fallos:
// - normal: lo que escribiría la IA para un negocio real.
// - exagerado: lo peor que puede escribir un dueño dentro de los topes del
//   esquema (12 servicios, títulos de tres líneas, precios largos). Una
//   plantilla que no lo aguante se rompe el día que el cliente edite.
// - minimo: lo poco que pondría un dueño con prisa. Con uno o dos elementos,
//   las filas no pueden quedarse arrinconadas con media pantalla en blanco.
//
// Negocio inventado («Fontanería Ejemplo»): nada de esto debe parecer un
// cliente real.
// =============================================================================

export const SAMPLE_RENDER_CONTEXT: SiteRenderContext = {
  negocio: {
    nombre: 'Fontanería Ejemplo',
    telefono: '600 00 00 00',
    direccion: 'Calle de Muestra, 1, Las Palmas de Gran Canaria',
    mapsUrl: 'https://maps.google.com/',
    valoracion: '4,9',
    numResenas: '32',
  },
  fotos: { portada: 'assets/portada.jpg', equipo: null, trabajo: null },
  formAction: null,
  borrador: true,
  bannerHtml: null,
  // 27/10/2026 — con las citas y reseñas pintadas: sin ellas ninguna
  // comprobación vería si la plantilla les da estilo, y el borrador real
  // las lleva casi siempre.
  ...SAMPLE_DRAFT_MARKUP,
};

const normal: SiteContent = {
  version: 2,
  paginas: [defaultHomePage()],
  datos: {
    titular: 'Localizamos la avería sin romperle la casa',
    titular_resalte: 'sin romperle la casa',
    guardia: 'Urgencias 24 h',
    sellos: [{ texto: 'Instalador autorizado' }, { texto: 'Seguro de responsabilidad civil' }, { texto: 'Garantía por escrito' }],
    subtitulo: 'Fugas, desatascos, grifería y termos. Le explicamos qué pasa antes de tocar nada y dejamos todo limpio.',
    sobre:
      'Somos un fontanero de barrio que trabaja con **puntualidad** y explica cada paso.\n\nVamos preparados para resolver en la primera visita:\n- Detector de fugas\n- Cámara de inspección',
    llamada_accion: 'Llame y le decimos cuándo podemos ir',
    whatsapp: '600 00 00 00',
    servicios: [
      { nombre: 'Detección de fugas', descripcion: 'Encontramos el origen sin abrir de más.', icono: 'herramienta', precio: 'Desde 45 €', precio_nota: 'diagnóstico incluido' },
      { nombre: 'Desatascos', descripcion: 'Fregaderos, baños y bajantes.', icono: 'check', precio: 'Desde 60 €' },
      { nombre: 'Termos y calentadores', descripcion: 'Reparación y sustitución.', icono: 'reloj', precio: 'Según modelo' },
      { nombre: 'Grifería y sanitarios', descripcion: 'Cambio de grifos, cisternas e inodoros.', icono: 'casa', precio: '' },
    ],
    cifras: [
      { valor: 'Mismo día', etiqueta: 'en urgencias, siempre que se pueda' },
      { valor: '15 años', etiqueta: 'de oficio en la ciudad' },
    ],
    proceso: [
      { titulo: 'Nos llama', texto: 'Nos cuenta qué pasa y le orientamos por teléfono.', icono: 'telefono' },
      { titulo: 'Diagnóstico', texto: 'Localizamos el problema antes de tocar nada.', icono: 'lupa' },
      { titulo: 'Reparación', texto: 'Hacemos el trabajo y dejamos todo limpio.' },
    ],
    precios: {
      nota: 'Precios orientativos; el presupuesto se cierra antes de empezar.',
      filas: [
        { concepto: 'Visita y diagnóstico', precio: 'Desde 40 €', detalle: '' },
        { concepto: 'Desatasco', precio: 'Desde 60 €', detalle: 'Sin obra en la mayoría de casos.' },
        { concepto: 'Cambio de grifo', precio: 'Desde 45 €', detalle: 'El grifo se presupuesta aparte.' },
      ],
    },
    garantias: [
      { titulo: 'Trabajo garantizado', texto: 'Cada reparación queda cubierta por escrito durante tres meses.' },
      { titulo: 'Presupuesto cerrado', texto: 'Le decimos el precio antes de empezar.' },
    ],
    zona: { texto: 'Atendemos la ciudad y los municipios cercanos.', lugares: [{ nombre: 'Telde', tiempo: '30 min' }, { nombre: 'Arucas', tiempo: '45 min' }, { nombre: 'Santa Brígida' }] },
    faq: [
      { pregunta: '¿Cobran el desplazamiento?', respuesta: 'Va incluido en el presupuesto que le damos antes de empezar.' },
      { pregunta: '¿Trabajan los fines de semana?', respuesta: 'Sí, **todos los días** en el horario indicado.' },
    ],
    horario: [{ dias: 'Todos los días', horas: '8:00 – 20:00' }],
    titulos: emptySiteTitles(),
  },
  bloques: [
    { id: 'historia', tipo: 'texto', titulo: 'Nuestra historia', texto: 'Empezamos con una furgoneta y muchas ganas.', foto: '', fotoAlt: '', items: [], fotos: [], productos: [], pestanas: [], comparativa: { columnas: [], destacada: -1, filas: [] }, hitos: [], plazos: { filas: [], nota: '' }, video: '' },
    { id: 'agosto', tipo: 'aviso', titulo: 'Agosto', texto: 'Cerrado del 10 al 20 de agosto.', foto: '', fotoAlt: '', items: [], fotos: [], productos: [], pestanas: [], comparativa: { columnas: [], destacada: -1, filas: [] }, hitos: [], plazos: { filas: [], nota: '' }, video: '' },
    // 02/11/2026 — sin sitio en la portada normal: está para las plantillas cuya
    // estructura propia lo nombra (Circuito), y así su vista «como en sus
    // borradores» lo enseña.
    {
      id: 'plazos', tipo: 'plazos', titulo: 'Urgencias: cuánto tardamos', texto: 'Le decimos la hora de llegada al coger el teléfono.', foto: '', fotoAlt: '', items: [], fotos: [], productos: [], pestanas: [], comparativa: { columnas: [], destacada: -1, filas: [] }, hitos: [],
      plazos: { filas: [{ concepto: 'Corte de agua en casa', plazo: '≤ 60 min' }, { concepto: 'Fuga o avería urgente', plazo: '≤ 2 h' }, { concepto: 'Presupuesto en casa', plazo: '24 h' }, { concepto: 'Obra programada', plazo: '48-72 h' }], nota: 'Tiempos medios del último año en el área metropolitana.',
        situaciones: [{ titulo: 'Se ha quedado sin agua', texto: 'Le orientamos por teléfono mientras vamos.', icono: 'gota' }, { titulo: 'Fuga que no para', texto: 'Cierre la llave de paso; llegamos en menos de dos horas.', icono: 'llave' }] },
      video: '',
    },
  ],
  ejemplos: [
    'cifras.0.valor',
    'cifras.1.valor',
    'precios.filas.0.precio',
    'precios.filas.1.precio',
    'precios.filas.2.precio',
    'garantias.0.texto',
    'bloques.agosto.texto',
  ],
  legal: { titular: 'Fontanería Ejemplo S.L.', nif: 'B00000000', domicilio: 'Calle de Muestra, 1, Las Palmas de Gran Canaria', email: 'hola@fontaneria-ejemplo.invalid', registro: '' },
  seccionesConfirmadas: [],
  // Entrega 5: con blog, para que las comprobaciones con navegador prueben
  // también la lista y el artículo de cada plantilla.
  blog: {
    titulo: 'Blog',
    intro: 'Consejos de fontanería para casa, contados sin tecnicismos.',
    entradas: [
      {
        slug: 'como-detectar-una-fuga',
        titulo: 'Cómo saber si tiene una fuga de agua sin romper nada',
        metaTitulo: '',
        metaDescripcion: '',
        fecha: '2026-10-20',
        extracto: 'Tres comprobaciones que puede hacer usted mismo antes de llamar a nadie.',
        texto:
          'Una fuga pequeña puede pasar meses sin verse.\n\n## Mire el contador\n\nCierre todos los grifos y apunte la lectura. Si al cabo de una hora ha cambiado, hay una fuga.\n\n## Revise las juntas\n\n- Debajo del fregadero\n- Detrás del inodoro\n- En la toma de la lavadora\n\nSi no la encuentra, [escríbanos](mailto:hola@fontaneria-ejemplo.invalid).',
        foto: '',
        fotoAlt: '',
        publicada: true,
        origen: 'cliente',
        html: '',
      },
      {
        slug: 'termo-o-calentador',
        titulo: '¿Termo eléctrico o calentador de gas?',
        metaTitulo: '',
        metaDescripcion: '',
        fecha: '2026-09-02',
        extracto: '',
        texto: 'Depende de cuántos son en casa y de la instalación que ya tiene.\n\nUn termo es más barato de poner; un calentador gasta menos si se usa mucho.',
        foto: '',
        fotoAlt: '',
        publicada: true,
        origen: 'cliente',
        html: '',
      },
    ],
  },
  urlPublica: '',
  verificacionGoogle: '',
  imagenes: { logo: '', portada: '' },
};
normal.paginas[0].secciones.splice(4, 0, { tipo: 'bloque', id: 'historia' });
normal.paginas[0].secciones.unshift({ tipo: 'bloque', id: 'agosto' });

const repeat = (s: string, n: number) => Array.from({ length: n }, () => s).join(' ');

/** Un bloque con todos sus campos vacíos, para rellenar solo lo suyo. */
const bloqueVacio = (id: string, tipo: SiteContent['bloques'][number]['tipo']): SiteContent['bloques'][number] => ({
  id,
  tipo,
  titulo: '',
  texto: '',
  foto: '',
  fotoAlt: '',
  items: [],
  fotos: [],
  productos: [],
  pestanas: [],
  comparativa: { columnas: [], destacada: -1, filas: [] },
  hitos: [], plazos: { filas: [], nota: '' }, video: '',
});

const exagerado: SiteContent = {
  ...normal,
  // Entrega 5: varias páginas con el título más largo que admite el menú,
  // para que las comprobaciones midan el menú lleno y la cabecera de página.
  paginas: [
    defaultHomePage(),
    // 28/10/2026 — los bloques ricos (site-rich-blocks.ts), aquí para que el
    // laboratorio los mida en cada plantilla y cada ancho.
    {
      ruta: 'servicios',
      titulo: 'Servicios y precios completos',
      metaTitulo: '',
      metaDescripcion: '',
      secciones: [
        { tipo: 'servicios' },
        { tipo: 'bloque', id: 'catalogo' },
        { tipo: 'bloque', id: 'galeria' },
        { tipo: 'bloque', id: 'antes-despues' },
        { tipo: 'bloque', id: 'pestanas' },
        { tipo: 'bloque', id: 'comparativa' },
        { tipo: 'bloque', id: 'plazos' },
        { tipo: 'bloque', id: 'trayectoria' },
        { tipo: 'bloque', id: 'marcas' },
        { tipo: 'bloque', id: 'video' },
        { tipo: 'bloque', id: 'video-vimeo' },
        { tipo: 'precios' },
      ],
    },
    { ruta: 'empresa', titulo: 'Nuestra empresa y garantías', metaTitulo: '', metaDescripcion: '', secciones: [{ tipo: 'sobre' }, { tipo: 'proceso' }, { tipo: 'garantias' }] },
    { ruta: 'preguntas', titulo: 'Preguntas más frecuentes', metaTitulo: '', metaDescripcion: '', secciones: [{ tipo: 'faq' }] },
    { ruta: 'contacto', titulo: 'Contacto y zona de trabajo', metaTitulo: '', metaDescripcion: '', secciones: [{ tipo: 'contacto' }, { tipo: 'zona' }] },
  ],
  datos: {
    ...normal.datos,
    titular: 'Fontanería, desatascos, termos, calentadores y reformas de baño completas en toda la isla',
    // 03/11/2026 — los campos nuevos al tope: el resalte de cuarenta letras, la
    // guardia larga y seis acreditaciones de sesenta.
    titular_resalte: 'termos, calentadores y reformas de baño',
    guardia: 'Urgencias todos los días, también festivos'.slice(0, 40),
    sellos: Array.from({ length: 6 }, (_, i) => ({ texto: i % 2 ? 'Seguro' : repeat('Empresa instaladora autorizada por Industria', 2).slice(0, 60) })),
    subtitulo: repeat('Urgencias y trabajos programados con presupuesto cerrado antes de empezar,', 3).slice(0, 220),
    sobre: repeat('Somos una empresa familiar que trabaja con cuidado, explica cada paso y deja la casa limpia.', 12).slice(0, 1200),
    llamada_accion: 'Llámenos ahora y le decimos cuándo podemos ir a su casa sin compromiso',
    servicios: Array.from({ length: 12 }, (_, i) => ({
      nombre: i % 3 === 0 ? 'Instalaciones de fontanería completas para reformas integrales' : `Servicio número ${i + 1}`,
      descripcion: repeat('Descripción larga del servicio con detalles prácticos.', (i % 4) + 1).slice(0, 300),
      icono: i % 2 ? 'herramienta' : '',
      // El tope entero (40), para ver si la columna del precio empuja al resto.
      precio: i % 3 === 2 ? '' : 'Presupuesto cerrado desde 1.250 € por obra'.slice(0, 40),
      precio_nota: i % 2 ? 'vivienda de hasta tres habitaciones y baño'.slice(0, 40) : '',
    })),
    cifras: [
      { valor: '24/7', etiqueta: 'urgencias atendidas todos los días del año, también festivos' },
      { valor: '+1.500 clientes', etiqueta: 'en toda Gran Canaria' },
      { valor: '2 horas', etiqueta: 'de llegada media' },
      { valor: '100 %', etiqueta: 'de presupuestos cerrados' },
    ],
    proceso: Array.from({ length: 6 }, (_, i) => ({ titulo: `Paso ${i + 1}: ${repeat('revisión', (i % 3) + 1)}`, texto: repeat('Texto del paso con explicación.', 4), icono: i % 2 ? 'herramienta' : '' })),
    precios: {
      nota: 'Precios orientativos con impuestos incluidos; desplazamiento aparte fuera del área metropolitana y en festivos.',
      filas: Array.from({ length: 12 }, (_, i) => ({
        concepto: i % 2 ? `Concepto ${i + 1}` : 'Sustitución completa de termo eléctrico de cien litros con retirada del antiguo',
        precio: i % 3 ? `${30 + i * 5} €` : 'desde 1.250,00 €',
        detalle: repeat('Detalle del trabajo.', (i % 3) + 1),
      })),
    },
    garantias: Array.from({ length: 4 }, () => ({ titulo: 'Garantía por escrito de todos los trabajos', texto: repeat('Texto de la garantía bastante largo.', 4) })),
    zona: {
      texto: repeat('Trabajamos en toda la isla.', 8).slice(0, 400),
      lugares: ['Las Palmas de Gran Canaria', 'Telde', 'Arucas', 'Santa Brígida', 'Teror', 'Valsequillo de Gran Canaria', 'San Bartolomé de Tirajana', 'Mogán', 'Gáldar', 'Agaete', 'Ingenio', 'Agüimes'].map(
        (nombre, i) => ({ nombre, tiempo: i % 3 === 2 ? '' : i % 2 ? '45 min' : 'Entre una y dos horas, según el día'.slice(0, 30) }),
      ),
    },
    faq: Array.from({ length: 8 }, (_, i) => ({
      pregunta: i % 2 ? '¿Cuánto tarda?' : '¿Qué pasa si la avería es más grave de lo que parecía y hay que cambiar toda la instalación?',
      respuesta: repeat('Respuesta extensa con todos los detalles.', 10),
    })),
    horario: [
      { dias: 'Lunes a viernes', horas: '8:00 – 20:00' },
      { dias: 'Sábados', horas: '9:00 – 14:00' },
      { dias: 'Domingos y festivos', horas: 'Solo urgencias' },
    ],
    // 29/10/2026 — los títulos de sección los puede cambiar el cliente: la
    // plantilla tiene que aguantar uno de 90 caracteres donde puso «Precios».
    titulos: Object.fromEntries(
      SITE_TITLED_SECTIONS.map((t) => [t, 'Instalaciones de climatización y electrodomésticos en Las Palmas, Telde, Arucas y Gáldar']),
    ) as SiteContent['datos']['titulos'],
  },
  bloques: [
    { id: 'historia', tipo: 'texto_foto', titulo: 'Una historia larga de verdad, contada con calma y con muchos detalles', texto: repeat('Párrafo largo de la historia.', 40).slice(0, 2000), foto: 'assets/portada.jpg', fotoAlt: 'Foto', items: [], fotos: [], productos: [], pestanas: [], comparativa: { columnas: [], destacada: -1, filas: [] }, hitos: [], plazos: { filas: [], nota: '' }, video: '' },
    { id: 'agosto', tipo: 'lista', titulo: 'Por qué elegirnos', texto: '', foto: '', fotoAlt: '', items: Array.from({ length: 8 }, (_, i) => ({ texto: repeat('Motivo número', (i % 3) + 1) + ` ${i + 1}`, icono: '' })), fotos: [], productos: [], pestanas: [], comparativa: { columnas: [], destacada: -1, filas: [] }, hitos: [], plazos: { filas: [], nota: '' }, video: '' },
    {
      id: 'galeria',
      tipo: 'galeria',
      titulo: 'Trabajos recientes en viviendas, locales y comunidades de toda la isla',
      texto: repeat('Una selección de obras terminadas.', 4),
      foto: '',
      fotoAlt: '',
      items: [],
      pestanas: [],
      comparativa: { columnas: [], destacada: -1, filas: [] },
      hitos: [], plazos: { filas: [], nota: '' }, video: '',
      fotos: Array.from({ length: 13 }, (_, i) => ({ foto: 'assets/portada.jpg', alt: `Trabajo ${i + 1}`, texto: i % 3 ? '' : repeat('Pie de foto largo que explica el trabajo.', 3).slice(0, 160) })),
      productos: [],
    },
    {
      id: 'antes-despues',
      tipo: 'antes_despues',
      titulo: 'Así quedó el baño de la calle Triana después de la reforma completa',
      texto: '',
      foto: '',
      fotoAlt: '',
      items: [],
      pestanas: [],
      comparativa: { columnas: [], destacada: -1, filas: [] },
      hitos: [], plazos: { filas: [], nota: '' }, video: '',
      fotos: [
        { foto: 'assets/portada.jpg', alt: 'El baño antes', texto: 'Antes de la reforma' },
        { foto: 'assets/portada.jpg', alt: 'El baño después', texto: 'Después de la reforma' },
      ],
      productos: [],
    },
    {
      id: 'catalogo',
      tipo: 'catalogo',
      titulo: 'Modelos de ventanas, puertas y mamparas que instalamos',
      texto: repeat('Todos a medida.', 3),
      foto: '',
      fotoAlt: '',
      items: [],
      pestanas: [],
      comparativa: { columnas: [], destacada: -1, filas: [] },
      hitos: [], plazos: { filas: [], nota: '' }, video: '',
      fotos: [],
      productos: Array.from({ length: 9 }, (_, i) => ({
        nombre: i % 2 ? `Modelo ${i + 1}` : 'Ventana corredera de aluminio con rotura de puente térmico y doble vidrio',
        categoria: ['Ventanas', 'Puertas de entrada y de paso', 'Mamparas'][i % 3],
        foto: i === 4 ? '' : 'assets/portada.jpg',
        alt: `Modelo ${i + 1}`,
        descripcion: repeat('Descripción del modelo con sus ventajas.', (i % 3) + 1).slice(0, 300),
        caracteristicas: ['Rotura de puente térmico', 'Doble acristalamiento con cámara de aire', 'Herrajes de acero inoxidable'].slice(0, (i % 3) + 1),
        precio: i % 4 === 3 ? '' : i % 2 ? `desde ${300 + i * 50} €` : 'desde 1.250,00 € instalada',
      })),
    },
    // Tanda 2: pestañas, comparativa, trayectoria y marcas, al máximo.
    {
      ...bloqueVacio('pestanas', 'pestanas'),
      titulo: 'Soluciones para particulares, empresas y comunidades de propietarios',
      pestanas: Array.from({ length: 6 }, (_, i) => ({
        titulo: i % 2 ? `Pestaña ${i + 1}` : 'Comunidades de vecinos',
        texto: repeat('Texto largo de la pestaña con **negrita** y detalles.', 12).slice(0, 2000),
        foto: i % 3 ? 'assets/portada.jpg' : '',
        alt: 'Foto',
      })),
    },
    {
      ...bloqueVacio('comparativa', 'comparativa'),
      titulo: 'Aluminio con rotura de puente térmico frente a PVC y madera tratada',
      comparativa: {
        columnas: ['Aluminio RPT', 'PVC de alta gama', 'Madera tratada', 'Mixta'],
        destacada: 0,
        filas: Array.from({ length: 15 }, (_, i) => ({
          concepto: i % 2 ? `Característica ${i + 1}` : 'Aislamiento térmico y acústico en fachadas expuestas al viento',
          valores: ['sí', 'no', i % 3 ? 'Hasta 30 años con mantenimiento' : 'sí', ''],
        })),
      },
    },
    // 02/11/2026 — plazos al máximo: ocho filas, conceptos y plazos al tope,
    // uno que no se entiende (va sin barra) y la nota más larga.
    {
      ...bloqueVacio('plazos', 'plazos'),
      titulo: 'Tiempos de respuesta garantizados para cada tipo de aviso que recibimos',
      texto: repeat('Le decimos la hora de llegada antes de colgar.', 4).slice(0, 400),
      plazos: {
        filas: Array.from({ length: 8 }, (_, i) => ({
          concepto: i % 2 ? `Aviso ${i + 1}` : repeat('Atención de un caso urgente descrito con todo detalle', 3).slice(0, 120),
          plazo: ['Inmediato', '≤ 60 min', 'Según la zona y el día', '4 h', '24-48 h', 'Entre 3 y 5 días laborables', '1 semana', 'Mismo día'][i].slice(0, 30),
        })),
        nota: repeat('Tiempos medios del último año en toda la isla, sin contar festivos.', 3).slice(0, 160),
        situaciones: Array.from({ length: 4 }, (_, i) => ({
          titulo: repeat('Se ha quedado sin luz en toda la casa', 3).slice(0, 80),
          texto: i % 2 ? '' : repeat('Lo que hacemos nada más colgar el teléfono.', 4).slice(0, 160),
          icono: i % 3 ? 'rayo' : '',
        })),
      },
    },
    {
      ...bloqueVacio('trayectoria', 'trayectoria'),
      titulo: 'Más de treinta años trabajando en toda la isla',
      hitos: Array.from({ length: 12 }, (_, i) => ({
        fecha: i % 4 ? String(1990 + i * 3) : 'Primavera de 1994',
        titulo: i % 2 ? `Hito ${i + 1}` : 'Abrimos el primer taller en el polígono de El Sebadal',
        texto: repeat('Detalle del hito con algo de contexto.', (i % 3) + 1).slice(0, 300),
      })),
    },
    {
      ...bloqueVacio('marcas', 'marcas'),
      titulo: 'Trabajamos con las mejores marcas y certificaciones del sector',
      fotos: Array.from({ length: 9 }, (_, i) => ({ foto: 'assets/portada.jpg', alt: `Marca ${i + 1}`, texto: i % 2 ? 'Instalador oficial certificado' : '' })),
    },
    // Tanda 3: un vídeo con portada propia y otro sin ella. Son vídeos de
    // muestra de las propias plataformas; no se cargan si nadie los pulsa.
    {
      ...bloqueVacio('video', 'video'),
      titulo: 'Así instalamos una ventana corredera en una mañana, de principio a fin',
      texto: repeat('Un vídeo corto del trabajo.', 3),
      video: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
      foto: 'assets/portada.jpg',
      fotoAlt: 'Instalación de una ventana',
    },
    { ...bloqueVacio('video-vimeo', 'video'), titulo: 'Nuestro taller', video: 'https://vimeo.com/76979871' },
  ],
  ejemplos: [],
  blog: {
    titulo: 'Consejos y noticias',
    intro: repeat('Todo lo que conviene saber sobre la fontanería de su casa, explicado con calma.', 4).slice(0, 300),
    entradas: Array.from({ length: 12 }, (_, i) => ({
      slug: `entrada-${i + 1}`,
      titulo: i % 2 ? `Entrada ${i + 1}` : 'Todo lo que debe revisar en la instalación de agua de una vivienda antigua antes de comprarla o reformarla',
      metaTitulo: '',
      metaDescripcion: '',
      fecha: `2026-${String(10 - (i % 9)).padStart(2, '0')}-${String(28 - i).padStart(2, '0')}`,
      extracto: i % 3 ? repeat('Extracto largo de la entrada con bastante detalle.', 6).slice(0, 300) : '',
      texto: [
        repeat('Párrafo largo de la entrada.', 30),
        '## Un subtítulo largo que ocupa más de una línea en el móvil y en escritorio',
        repeat('Otro párrafo.', 40),
        '- Punto uno bastante largo para ver cómo parte la línea\n- Punto dos\n- Punto tres',
        'https://ejemplo.invalid/una-direccion-muy-larga-sin-espacios-que-no-debe-desbordar-el-ancho-de-la-pagina-en-movil',
      ].join('\n\n'),
      foto: i === 0 ? 'assets/portada.jpg' : '',
      fotoAlt: 'Foto',
      publicada: true,
      origen: 'cliente' as const,
      html: '',
    })),
  },
};

// 31/10/2026 — los bloques del exagerado, con las palabras de otro sector.
// Hasta hoy los cuatro sectores heredaban los de la fontanería, y la plantilla
// de restaurante salía en el laboratorio con «Así quedó el baño de la calle
// Triana». Cambian los textos, no las medidas: mismos títulos largos, mismo
// número de fotos, productos, pestañas, filas e hitos.
type TextosBloques = {
  galeria: string;
  antes: [titulo: string, antes: string, despues: string];
  catalogo: { titulo: string; producto: string; categorias: [string, string, string]; caracteristicas: [string, string, string]; precio: string };
  pestanas: [titulo: string, pestana: string];
  comparativa: { titulo: string; columnas: [string, string, string, string]; concepto: string };
  trayectoria: [titulo: string, hito: string];
  marcas: [titulo: string, pie: string];
  video: [titulo: string, alt: string];
};

function bloquesDe(t: TextosBloques): SiteContent['bloques'] {
  return exagerado.bloques.map((b) => {
    switch (b.id) {
      case 'galeria':
        return { ...b, titulo: t.galeria, texto: repeat('Una selección de lo que hacemos cada día.', 4) };
      case 'antes-despues':
        return { ...b, titulo: t.antes[0], fotos: [{ ...b.fotos[0], alt: t.antes[1], texto: t.antes[1] }, { ...b.fotos[1], alt: t.antes[2], texto: t.antes[2] }] };
      case 'catalogo':
        return {
          ...b,
          titulo: t.catalogo.titulo,
          productos: b.productos.map((p, i) => ({
            ...p,
            nombre: i % 2 ? p.nombre : t.catalogo.producto,
            categoria: t.catalogo.categorias[i % 3],
            caracteristicas: t.catalogo.caracteristicas.slice(0, p.caracteristicas.length),
            precio: p.precio && !(i % 2) ? t.catalogo.precio : p.precio,
          })),
        };
      case 'pestanas':
        return { ...b, titulo: t.pestanas[0], pestanas: b.pestanas.map((p, i) => ({ ...p, titulo: i % 2 ? p.titulo : t.pestanas[1] })) };
      case 'comparativa':
        return {
          ...b,
          titulo: t.comparativa.titulo,
          comparativa: { ...b.comparativa, columnas: t.comparativa.columnas, filas: b.comparativa.filas.map((f, i) => ({ ...f, concepto: i % 2 ? f.concepto : t.comparativa.concepto })) },
        };
      case 'trayectoria':
        return { ...b, titulo: t.trayectoria[0], hitos: b.hitos.map((h, i) => ({ ...h, titulo: i % 2 ? h.titulo : t.trayectoria[1] })) };
      case 'marcas':
        return { ...b, titulo: t.marcas[0], fotos: b.fotos.map((f, i) => ({ ...f, texto: i % 2 ? t.marcas[1] : '' })) };
      case 'video':
        return { ...b, titulo: t.video[0], fotoAlt: t.video[1] };
      case 'video-vimeo':
        return { ...b, titulo: 'Así trabajamos' };
      default:
        return b;
    }
  });
}

const minimo: SiteContent = {
  ...normal,
  datos: {
    ...normal.datos,
    sobre: '',
    servicios: normal.datos.servicios.slice(0, 1),
    cifras: normal.datos.cifras.slice(0, 1),
    proceso: normal.datos.proceso.slice(0, 1),
    precios: { nota: '', filas: normal.datos.precios.filas.slice(0, 1) },
    garantias: normal.datos.garantias.slice(0, 1),
    zona: { texto: '', lugares: normal.datos.zona.lugares.slice(0, 1) },
    faq: normal.datos.faq.slice(0, 1),
  },
  ejemplos: ['cifras.0.valor', 'precios.filas.0.precio'],
  blog: { titulo: 'Blog', intro: '', entradas: [{ ...normal.blog.entradas[1], extracto: '', texto: 'Una línea.' }] },
};

export const SITE_CONTENT_SAMPLES = { normal, exagerado, minimo } as const;
export type SiteContentSampleName = keyof typeof SITE_CONTENT_SAMPLES;

// -----------------------------------------------------------------------------
// 30/10/2026 — el contenido de muestra de cada sector. Hasta hoy todas las
// plantillas se veían en el laboratorio con «Fontanería Ejemplo»: con la de
// salud, Orlando vio un fontanero con colores de clínica («Localizamos la
// avería…» junto a un sillón de dentista) y no había forma de juzgarla. Ahora
// la vista previa y plantilla-a-mano.ts usan el del sector de la plantilla.
//
// SITE_CONTENT_SAMPLES se queda como estaba (lo usan muchas pruebas y es el de
// oficios). El «exagerado» de salud cambia los textos, no las medidas: los
// mismos topes, los mismos títulos de tres líneas.
// -----------------------------------------------------------------------------

const healthNormal: SiteContent = {
  ...normal,
  paginas: [defaultHomePage()],
  datos: {
    ...normal.datos,
    titular: 'Tu sonrisa en buenas manos, sin prisas y sin sustos',
    subtitulo: 'Revisiones, limpiezas, implantes y ortodoncia. Te explicamos cada tratamiento y su precio antes de empezar.',
    sobre:
      'Somos una clínica de barrio donde te atiende **siempre el mismo equipo** y te explicamos cada paso.\n\nEn la primera visita revisamos:\n- Dientes y encías, con radiografía si hace falta\n- Lo que te preocupa y las opciones que tienes',
    llamada_accion: 'Llámanos y te damos cita esta misma semana',
    servicios: [
      { nombre: 'Limpieza y revisión', descripcion: 'Una vez al año, para evitar problemas mayores.', icono: 'diente', precio: 'Gratis' },
      { nombre: 'Implantes', descripcion: 'Recupera la pieza que falta con un plan claro.', icono: 'escudo', precio: 'Desde 900 €' },
      { nombre: 'Ortodoncia', descripcion: 'Brackets o alineadores transparentes.', icono: 'chispa', precio: 'Desde 39 € al mes' },
      { nombre: 'Urgencias dentales', descripcion: 'Dolor, un golpe o una pieza rota: te vemos el mismo día.', icono: 'reloj', precio: '' },
    ],
    cifras: [
      { valor: 'Mismo día', etiqueta: 'en urgencias, siempre que se pueda' },
      { valor: '20 años', etiqueta: 'cuidando sonrisas en el barrio' },
    ],
    proceso: [
      { titulo: 'Pides cita', texto: 'Por teléfono o por el formulario, a la hora que te venga bien.' },
      { titulo: 'Primera visita', texto: 'Revisamos tu boca y te contamos qué vemos, sin compromiso.' },
      { titulo: 'Tu plan', texto: 'Te damos el tratamiento por escrito, con su precio y sus plazos.' },
    ],
    precios: {
      nota: 'Precios orientativos; el plan con su precio cerrado te lo damos en la primera visita.',
      filas: [
        { concepto: 'Primera visita y revisión', precio: 'Gratis', detalle: '' },
        { concepto: 'Limpieza dental', precio: 'Desde 45 €', detalle: 'Con pulido y revisión de encías.' },
        { concepto: 'Empaste', precio: 'Desde 50 €', detalle: 'Según la pieza y el tamaño.' },
      ],
    },
    garantias: [
      { titulo: 'Primera visita sin compromiso', texto: 'Te explicamos lo que vemos y las opciones, y decides con calma.' },
      { titulo: 'Financiación sin intereses', texto: 'Los tratamientos largos, en cómodos plazos.' },
    ],
    zona: { texto: 'Pacientes de toda la ciudad y de los municipios cercanos.', lugares: normal.datos.zona.lugares },
    faq: [
      { pregunta: '¿La primera visita tiene coste?', respuesta: 'No: la revisión y el presupuesto son **gratis** y sin compromiso.' },
      { pregunta: '¿Trabajáis con mutuas?', respuesta: 'Sí, con las principales aseguradoras. Pregúntanos por la tuya.' },
    ],
    horario: [
      { dias: 'Lunes a viernes', horas: '9:00 – 20:00' },
      { dias: 'Sábados', horas: '9:00 – 13:00' },
    ],
  },
  bloques: [
    { ...bloqueVacio('historia', 'texto'), titulo: 'Nuestra historia', texto: 'Abrimos en 2006 con un solo sillón y las mismas ganas que hoy.' },
    { ...bloqueVacio('agosto', 'aviso'), titulo: 'Agosto', texto: 'Cerrado del 10 al 20 de agosto. Para urgencias, llámanos y te indicamos.' },
  ],
  legal: { titular: 'Clínica Dental Ejemplo S.L.', nif: 'B00000000', domicilio: 'Calle de Muestra, 1, Las Palmas de Gran Canaria', email: 'hola@clinica-ejemplo.invalid', registro: '' },
  blog: {
    titulo: 'Blog',
    intro: 'Consejos para cuidar tus dientes, contados sin tecnicismos.',
    entradas: [
      {
        ...normal.blog.entradas[0],
        slug: 'cada-cuanto-una-limpieza',
        titulo: '¿Cada cuánto hay que hacerse una limpieza dental?',
        extracto: 'Depende de tus encías más que del calendario: te contamos cómo saberlo.',
        texto:
          'Para la mayoría basta con una al año.\n\n## Cuándo conviene antes\n\n- Si te sangran las encías al cepillarte\n- Si fumas\n- Si llevas ortodoncia\n\nSi tienes dudas, [escríbenos](mailto:hola@clinica-ejemplo.invalid).',
      },
      {
        ...normal.blog.entradas[1],
        slug: 'brackets-o-alineadores',
        titulo: 'Brackets o alineadores transparentes: cuál te conviene',
        texto: 'Los dos corrigen lo mismo; cambian la comodidad y el precio.\n\nLos alineadores se quitan para comer; los brackets no dependen de que te acuerdes de ponerlos.',
      },
    ],
  },
};
healthNormal.paginas[0].secciones.splice(4, 0, { tipo: 'bloque', id: 'historia' });
healthNormal.paginas[0].secciones.unshift({ tipo: 'bloque', id: 'agosto' });

const healthExagerado: SiteContent = {
  ...exagerado,
  datos: {
    ...exagerado.datos,
    titular: 'Odontología, implantes, ortodoncia invisible, periodoncia y estética dental en la isla',
    subtitulo: repeat('Primera visita y presupuesto sin compromiso, con financiación para tratamientos largos,', 3).slice(0, 220),
    sobre: repeat('Somos una clínica familiar que atiende con calma, explica cada tratamiento y cuida cada detalle.', 12).slice(0, 1200),
    llamada_accion: 'Llámanos ahora y te buscamos un hueco esta semana para tu primera visita sin compromiso',
    servicios: exagerado.datos.servicios.map((s, i) => ({
      ...s,
      nombre: i % 3 === 0 ? 'Implantología avanzada y rehabilitación oral completa con carga inmediata' : `Tratamiento número ${i + 1}`,
      icono: i % 2 ? 'diente' : '',
    })),
    precios: {
      ...exagerado.datos.precios,
      filas: exagerado.datos.precios.filas.map((f, i) => ({ ...f, concepto: i % 2 ? f.concepto : 'Implante dental de titanio con corona de zirconio y estudio radiológico incluido' })),
    },
    garantias: exagerado.datos.garantias.map((g) => ({ ...g, titulo: 'Garantía por escrito de todos los tratamientos' })),
    faq: exagerado.datos.faq.map((f, i) => ({ ...f, pregunta: i % 2 ? '¿Duele?' : '¿Qué pasa si en la primera visita vemos que el tratamiento es más largo de lo que esperabas?' })),
    titulos: Object.fromEntries(
      SITE_TITLED_SECTIONS.map((t) => [t, 'Tratamientos de implantología y ortodoncia invisible en Las Palmas, Telde, Arucas y Gáldar']),
    ) as SiteContent['datos']['titulos'],
  },
  legal: healthNormal.legal,
  bloques: bloquesDe({
    galeria: 'Nuestras instalaciones, gabinetes y sala de espera en el centro de la ciudad',
    antes: ['Así quedó la sonrisa de una paciente después del tratamiento de ortodoncia', 'Antes del tratamiento', 'Después del tratamiento'],
    catalogo: {
      titulo: 'Tratamientos de odontología, ortodoncia e implantología que ofrecemos',
      producto: 'Implante dental de titanio con corona de cerámica y revisiones incluidas',
      categorias: ['Implantes', 'Ortodoncia invisible y con brackets', 'Estética dental'],
      caracteristicas: ['Estudio con escáner 3D', 'Revisiones anuales incluidas durante cinco años', 'Financiación sin intereses'],
      precio: 'desde 1.250,00 € por pieza',
    },
    pestanas: ['Tratamientos para niños, adultos y pacientes con necesidades especiales', 'Odontopediatría'],
    comparativa: {
      titulo: 'Ortodoncia invisible frente a brackets metálicos, cerámicos y linguales',
      columnas: ['Invisible', 'Brackets metálicos', 'Brackets cerámicos', 'Lingual'],
      concepto: 'Comodidad y estética durante todo el tratamiento en el día a día',
    },
    trayectoria: ['Más de veinte años cuidando la sonrisa de toda la ciudad', 'Abrimos la primera consulta con un solo sillón en el centro'],
    marcas: ['Trabajamos con los mejores laboratorios y materiales del sector', 'Laboratorio dental certificado'],
    video: ['Así es una primera visita en la clínica, de la recepción a la revisión', 'Primera visita en la clínica'],
  }),
  blog: { ...exagerado.blog, intro: repeat('Todo lo que conviene saber para cuidar tu boca, explicado con calma.', 4).slice(0, 300) },
};

/** El «mínimo» de un sector, recortado de su «normal» igual que el de oficios. */
function minimoDe(n: SiteContent): SiteContent {
  return {
    ...n,
    datos: {
      ...n.datos,
      sobre: '',
      servicios: n.datos.servicios.slice(0, 1),
      cifras: n.datos.cifras.slice(0, 1),
      proceso: n.datos.proceso.slice(0, 1),
      precios: { nota: '', filas: n.datos.precios.filas.slice(0, 1) },
      garantias: n.datos.garantias.slice(0, 1),
      zona: { texto: '', lugares: n.datos.zona.lugares.slice(0, 1) },
      faq: n.datos.faq.slice(0, 1),
    },
    ejemplos: ['cifras.0.valor', 'precios.filas.0.precio'],
    blog: { titulo: 'Blog', intro: '', entradas: [{ ...n.blog.entradas[1], extracto: '', texto: 'Una línea.' }] },
  };
}

const healthMinimo = minimoDe(healthNormal);

const HEALTH_RENDER_CONTEXT: SiteRenderContext = {
  ...SAMPLE_RENDER_CONTEXT,
  negocio: { ...SAMPLE_RENDER_CONTEXT.negocio, nombre: 'Clínica Dental Ejemplo' },
  citasHtml: renderCitasHtml([
    { title: 'Te lo explican todo', quote: 'Me explicaron todo con mucha paciencia.', author: 'Paciente A.' },
    { title: 'Sin miedo', quote: 'Venía con miedo y no sentí nada.', author: 'Paciente B.' },
    { title: 'Trato cercano', quote: 'Un trato muy cercano y profesional.', author: 'Paciente C.' },
  ]),
  resenasHtml: renderResenasHtml([
    { ref: 'a', rating: 5, text: 'Me explicaron todo con mucha paciencia y sin prisas. Muy recomendable.', translated: false, author: 'Paciente A.', authorUri: null, relativeTime: 'Hace un año' },
    { ref: 'b', rating: 5, text: 'Venía con miedo después de una mala experiencia y no sentí nada. Un equipo encantador.', translated: false, author: 'Paciente B.', authorUri: null, relativeTime: 'Hace 10 meses' },
    { ref: 'c', rating: 4, text: 'Buen trato y puntuales con la cita; volveré.', translated: true, author: 'Paciente C.', authorUri: null, relativeTime: 'Hace 2 meses' },
  ]),
};

// Belleza (30/10/2026): Atelier y Estudio también se veían con la fontanería.
// Una peluquería, que es lo que son todos los prospectos del sector.
const beautyNormal: SiteContent = {
  ...normal,
  paginas: [defaultHomePage()],
  datos: {
    ...normal.datos,
    titular: 'Tu pelo como lo imaginas, sin prisas y sin sorpresas',
    subtitulo: 'Cortes, color, mechas y peinados. Te asesoramos antes de empezar y te decimos el precio de entrada.',
    sobre:
      'Somos un salón de barrio donde **escuchamos antes de cortar** y te explicamos qué le va a tu pelo.\n\nTrabajamos con:\n- Color sin amoniaco\n- Tratamientos para cabello dañado',
    llamada_accion: 'Pide tu cita y te buscamos hueco esta semana',
    servicios: [
      { nombre: 'Corte y peinado', descripcion: 'Para mujer, hombre y niños.', icono: 'tijeras', precio: 'Desde 18 €' },
      { nombre: 'Color y mechas', descripcion: 'Balayage, mechas y tinte sin amoniaco.', icono: 'gota', precio: 'Desde 45 €' },
      { nombre: 'Tratamientos', descripcion: 'Hidratación y keratina para recuperar el brillo.', icono: 'hoja', precio: '' },
      { nombre: 'Recogidos y novias', descripcion: 'Peinados para bodas y ocasiones especiales.', icono: 'chispa', precio: '' },
    ],
    cifras: [
      { valor: 'Sin esperas', etiqueta: 'trabajamos siempre con cita' },
      { valor: '12 años', etiqueta: 'cuidando melenas en el barrio' },
    ],
    proceso: [
      { titulo: 'Pides cita', texto: 'Por teléfono o por el formulario, a la hora que te venga bien.' },
      { titulo: 'Te asesoramos', texto: 'Vemos tu pelo y te proponemos lo que mejor te va.' },
      { titulo: 'Sales como querías', texto: 'Y con consejos para mantenerlo en casa.' },
    ],
    precios: {
      nota: 'Precios orientativos; según el largo te decimos el precio antes de empezar.',
      filas: [
        { concepto: 'Corte y peinado', precio: 'Desde 25 €', detalle: '' },
        { concepto: 'Color', precio: 'Desde 35 €', detalle: 'Raíz o completo, según el largo.' },
        { concepto: 'Mechas balayage', precio: 'Desde 70 €', detalle: 'Con matiz y peinado.' },
      ],
    },
    garantias: [
      { titulo: 'Asesoramiento sin compromiso', texto: 'Te decimos qué le va a tu pelo antes de empezar.' },
      { titulo: 'Productos profesionales', texto: 'Y te recomendamos los que te van para casa.' },
    ],
    zona: { texto: 'Clientes de toda la ciudad y de los municipios cercanos.', lugares: normal.datos.zona.lugares },
    faq: [
      { pregunta: '¿Hace falta cita?', respuesta: 'Sí, así **no esperas**. Llámanos o escríbenos.' },
      { pregunta: '¿Cortáis a niños?', respuesta: 'Sí, a partir de los dos años.' },
    ],
    horario: [
      { dias: 'Martes a viernes', horas: '9:30 – 19:30' },
      { dias: 'Sábados', horas: '9:00 – 14:00' },
    ],
  },
  bloques: [
    { ...bloqueVacio('historia', 'texto'), titulo: 'Nuestra historia', texto: 'Abrimos en 2014 con dos sillones y las mismas ganas que hoy.' },
    { ...bloqueVacio('agosto', 'aviso'), titulo: 'Agosto', texto: 'Cerrado del 10 al 20 de agosto.' },
  ],
  legal: { titular: 'Peluquería Ejemplo S.L.', nif: 'B00000000', domicilio: 'Calle de Muestra, 1, Las Palmas de Gran Canaria', email: 'hola@peluqueria-ejemplo.invalid', registro: '' },
  blog: {
    titulo: 'Blog',
    intro: 'Consejos para cuidar tu pelo entre visita y visita.',
    entradas: [
      {
        ...normal.blog.entradas[0],
        slug: 'cada-cuanto-cortar-las-puntas',
        titulo: '¿Cada cuánto hay que cortar las puntas?',
        extracto: 'Depende de tu pelo y de cómo lo lleves: te contamos cómo saberlo.',
        texto:
          'Para la mayoría, cada dos o tres meses.\n\n## Cuándo conviene antes\n\n- Si se te abren las puntas\n- Si usas plancha a diario\n- Si te has hecho mechas\n\nSi tienes dudas, [escríbenos](mailto:hola@peluqueria-ejemplo.invalid).',
      },
      {
        ...normal.blog.entradas[1],
        slug: 'mechas-o-balayage',
        titulo: 'Mechas o balayage: en qué se diferencian',
        texto: 'Las dos aclaran; cambia cómo se reparte el color.\n\nEl balayage se pinta a mano y crece sin que se note la raíz; las mechas marcan más.',
      },
    ],
  },
};
beautyNormal.paginas[0].secciones.splice(4, 0, { tipo: 'bloque', id: 'historia' });
beautyNormal.paginas[0].secciones.unshift({ tipo: 'bloque', id: 'agosto' });

const beautyExagerado: SiteContent = {
  ...exagerado,
  datos: {
    ...exagerado.datos,
    titular: 'Cortes, color, mechas balayage, keratina, recogidos y peinados de novia en toda la isla',
    subtitulo: repeat('Asesoramiento personalizado antes de empezar y precio cerrado según el largo de tu pelo,', 3).slice(0, 220),
    sobre: repeat('Somos un salón familiar que escucha antes de cortar, cuida cada melena y explica cada tratamiento.', 12).slice(0, 1200),
    llamada_accion: 'Llámanos ahora y te buscamos un hueco esta semana para tu corte, color o tratamiento',
    servicios: exagerado.datos.servicios.map((s, i) => ({
      ...s,
      nombre: i % 3 === 0 ? 'Alisado de keratina con tratamiento hidratante y peinado profesional incluido' : `Servicio número ${i + 1}`,
      icono: i % 2 ? 'tijeras' : '',
    })),
    precios: {
      ...exagerado.datos.precios,
      filas: exagerado.datos.precios.filas.map((f, i) => ({ ...f, concepto: i % 2 ? f.concepto : 'Mechas balayage con matiz, tratamiento reparador y peinado en melena muy larga' })),
    },
    garantias: exagerado.datos.garantias.map((g) => ({ ...g, titulo: 'Asesoramiento personalizado antes de cada servicio' })),
    faq: exagerado.datos.faq.map((f, i) => ({ ...f, pregunta: i % 2 ? '¿Cuánto tarda?' : '¿Qué pasa si el color no queda como esperabas después de la primera sesión en el salón?' })),
    titulos: Object.fromEntries(
      SITE_TITLED_SECTIONS.map((t) => [t, 'Peluquería, coloración y tratamientos capilares en Las Palmas, Telde, Arucas y Gáldar']),
    ) as SiteContent['datos']['titulos'],
  },
  legal: beautyNormal.legal,
  bloques: bloquesDe({
    galeria: 'Trabajos recientes de color, corte y peinado para bodas y eventos especiales',
    antes: ['Así quedó la melena de una clienta después del cambio de color completo', 'Antes del cambio de color', 'Después del cambio de color'],
    catalogo: {
      titulo: 'Productos de cuidado del cabello que usamos y recomendamos en el salón',
      producto: 'Mascarilla reparadora con aceite de argán para cabellos teñidos y dañados',
      categorias: ['Champús', 'Mascarillas y tratamientos', 'Peinado'],
      caracteristicas: ['Sin sulfatos ni parabenos', 'Para todo tipo de cabellos, también teñidos', 'Formato de salón de 500 ml'],
      precio: 'desde 24,90 € el bote',
    },
    pestanas: ['Servicios para mujer, hombre, niños y novias que preparan su gran día', 'Novias e invitadas'],
    comparativa: {
      titulo: 'Mechas tradicionales frente a balayage, babylights y tinte completo',
      columnas: ['Balayage', 'Mechas', 'Babylights', 'Tinte completo'],
      concepto: 'Cuánto se nota la raíz cuando el pelo crece entre visita y visita',
    },
    trayectoria: ['Más de diez años cuidando el pelo de todo el barrio', 'Abrimos el primer salón con dos sillones en la calle principal'],
    marcas: ['Trabajamos con las mejores marcas profesionales de color y cuidado', 'Salón con formación oficial'],
    video: ['Así hacemos un balayage en una mañana, del primer mechón al peinado final', 'Balayage en el salón'],
  }),
  blog: { ...exagerado.blog, intro: repeat('Todo lo que conviene saber para cuidar tu pelo, explicado con calma.', 4).slice(0, 300) },
};

const BEAUTY_RENDER_CONTEXT: SiteRenderContext = {
  ...SAMPLE_RENDER_CONTEXT,
  negocio: { ...SAMPLE_RENDER_CONTEXT.negocio, nombre: 'Peluquería Ejemplo' },
  citasHtml: renderCitasHtml([
    { title: 'Te escuchan', quote: 'Me escucharon antes de cortar.', author: 'Clienta A.' },
    { title: 'El color perfecto', quote: 'El color quedó justo como lo quería.', author: 'Clienta B.' },
    { title: 'Sin prisas', quote: 'Un sitio agradable donde no te meten prisa.', author: 'Cliente C.' },
  ]),
  resenasHtml: renderResenasHtml([
    { ref: 'a', rating: 5, text: 'Me escucharon antes de cortar y salí con el pelo que quería. Muy recomendable.', translated: false, author: 'Clienta A.', authorUri: null, relativeTime: 'Hace un año' },
    { ref: 'b', rating: 5, text: 'El color quedó justo como lo quería y me explicaron cómo cuidarlo en casa.', translated: false, author: 'Clienta B.', authorUri: null, relativeTime: 'Hace 10 meses' },
    { ref: 'c', rating: 4, text: 'Buen corte y buen ambiente; volveré.', translated: true, author: 'Cliente C.', authorUri: null, relativeTime: 'Hace 2 meses' },
  ]),
};

// 31/10/2026 — restauración y profesionales, para sus primeras plantillas.
// Hasta entonces esos dos sectores no tenían ninguna aprobada y sus borradores
// (también los de las casillas «Restaurante o bar» y «Asesoría o despacho» de
// kairikos.com) salían con el diseño antiguo. Mismo molde que los de arriba.

const foodNormal: SiteContent = {
  ...normal,
  paginas: [defaultHomePage()],
  datos: {
    ...normal.datos,
    titular: 'Cocina de mercado, con producto de la isla y sin prisas',
    subtitulo: 'Menú del día de lunes a viernes, carta de temporada y celebraciones. Reserva tu mesa o pásate a recoger.',
    sobre:
      'Somos un restaurante de barrio donde **cocinamos cada día con lo que trae el mercado**.\n\nLo que no falta:\n- Pescado del día\n- Postres caseros',
    llamada_accion: 'Reserva tu mesa y te la guardamos',
    servicios: [
      { nombre: 'Menú del día', descripcion: 'Primero, segundo, postre y bebida, de lunes a viernes.', icono: 'plato', precio: 'Desde 13,50 €' },
      { nombre: 'Carta de temporada', descripcion: 'Cambia con el mercado: pescado, carnes y verduras de aquí.', icono: 'hoja', precio: '' },
      { nombre: 'Celebraciones y grupos', descripcion: 'Cumpleaños, comidas de empresa y reuniones familiares.', icono: 'copa', precio: 'Desde 25 € por persona' },
      { nombre: 'Para llevar', descripcion: 'Encarga por teléfono y pásate a recogerlo.', icono: 'bolsa', precio: '' },
    ],
    cifras: [
      { valor: '14 €', etiqueta: 'el menú del día, con bebida y postre' },
      { valor: '25 años', etiqueta: 'dando de comer al barrio' },
    ],
    proceso: [
      { titulo: 'Reservas', texto: 'Por teléfono o por el formulario, para hoy o para otro día.' },
      { titulo: 'Te sentamos', texto: 'Con la mesa lista y la carta del día explicada.' },
      { titulo: 'Repites', texto: 'Que es lo que suele pasar.' },
    ],
    precios: {
      nota: 'Precios orientativos; la carta cambia con el mercado.',
      filas: [
        { concepto: 'Menú del día', precio: '14 €', detalle: 'De lunes a viernes, al mediodía.' },
        { concepto: 'Menú de grupo', precio: 'Desde 28 €', detalle: 'A partir de 10 personas, con entrantes para compartir.' },
        { concepto: 'Pescado del día', precio: 'Según mercado', detalle: '' },
      ],
    },
    garantias: [
      { titulo: 'Producto de aquí', texto: 'Pescado, verduras y quesos de productores de la isla.' },
      { titulo: 'Alérgenos a la vista', texto: 'Te decimos qué lleva cada plato y lo adaptamos si se puede.' },
    ],
    zona: { texto: 'Estamos a dos calles del mercado. Hacemos encargos para recoger.', lugares: normal.datos.zona.lugares },
    faq: [
      { pregunta: '¿Hace falta reservar?', respuesta: 'Para el mediodía, **mejor sí**: se llena pronto.' },
      { pregunta: '¿Tenéis opciones sin gluten?', respuesta: 'Sí, varias; pregúntanos al reservar.' },
    ],
    horario: [
      { dias: 'Lunes a viernes', horas: '12:30 – 16:30' },
      { dias: 'Viernes y sábados', horas: '20:00 – 23:30' },
    ],
  },
  bloques: [
    { ...bloqueVacio('historia', 'texto'), titulo: 'Nuestra historia', texto: 'Abrimos en 2001 con seis mesas y la receta de potaje de la abuela.' },
    { ...bloqueVacio('agosto', 'aviso'), titulo: 'Agosto', texto: 'Cerrado por vacaciones del 10 al 20 de agosto.' },
  ],
  legal: { titular: 'Restaurante Ejemplo S.L.', nif: 'B00000000', domicilio: 'Calle de Muestra, 1, Las Palmas de Gran Canaria', email: 'hola@restaurante-ejemplo.invalid', registro: '' },
  blog: {
    titulo: 'Blog',
    intro: 'Lo que pasa en la cocina: platos nuevos, temporada y recetas.',
    entradas: [
      {
        ...normal.blog.entradas[0],
        slug: 'que-pescado-hay-esta-semana',
        titulo: '¿Qué pescado hay esta semana?',
        extracto: 'Cada lunes vamos al mercado: esto es lo que hay y cómo lo cocinamos.',
        texto:
          'Esta semana ha llegado vieja y cherne.\n\n## Cómo lo hacemos\n\n- A la espalda, con mojo verde\n- Sancochado, con papas arrugadas\n- En caldo, los viernes\n\nSi quieres reservar, [escríbenos](mailto:hola@restaurante-ejemplo.invalid).',
      },
      {
        ...normal.blog.entradas[1],
        slug: 'la-receta-del-potaje',
        titulo: 'La receta del potaje de berros',
        texto: 'Es el plato que más nos piden en invierno.\n\nEl secreto es el tiempo: dos horas a fuego lento y los berros al final.',
      },
    ],
  },
};
foodNormal.paginas[0].secciones.splice(4, 0, { tipo: 'bloque', id: 'historia' });
foodNormal.paginas[0].secciones.unshift({ tipo: 'bloque', id: 'agosto' });

const foodExagerado: SiteContent = {
  ...exagerado,
  datos: {
    ...exagerado.datos,
    titular: 'Cocina canaria de mercado, menú del día, carta de temporada y celebraciones en la isla',
    subtitulo: repeat('Producto de productores locales, alérgenos señalados en cada plato y reserva sin esperas,', 3).slice(0, 220),
    sobre: repeat('Somos un restaurante familiar que cocina cada día con producto del mercado y recetas de siempre.', 12).slice(0, 1200),
    llamada_accion: 'Llámanos ahora y te guardamos mesa para hoy o para el fin de semana con tu grupo',
    servicios: exagerado.datos.servicios.map((s, i) => ({
      ...s,
      nombre: i % 3 === 0 ? 'Menú degustación de temporada con maridaje de vinos de bodegas de la isla' : `Servicio número ${i + 1}`,
      icono: i % 2 ? 'plato' : '',
    })),
    precios: {
      ...exagerado.datos.precios,
      filas: exagerado.datos.precios.filas.map((f, i) => ({ ...f, concepto: i % 2 ? f.concepto : 'Menú de celebración para grupos con entrantes, principal, postre y bebida incluida' })),
    },
    garantias: exagerado.datos.garantias.map((g) => ({ ...g, titulo: 'Producto fresco de productores de la isla' })),
    faq: exagerado.datos.faq.map((f, i) => ({ ...f, pregunta: i % 2 ? '¿Abrís domingos?' : '¿Podemos traer nuestra propia tarta para una celebración y que la sirváis vosotros en la mesa?' })),
    titulos: Object.fromEntries(
      SITE_TITLED_SECTIONS.map((t) => [t, 'Cocina canaria de mercado y celebraciones en Las Palmas, Telde, Arucas y Gáldar']),
    ) as SiteContent['datos']['titulos'],
  },
  legal: foodNormal.legal,
  bloques: bloquesDe({
    galeria: 'Platos de temporada, menús de celebración y nuestro comedor junto al mercado',
    antes: ['Así quedó nuestro comedor después de la reforma de la sala principal', 'El comedor antes de la reforma', 'El comedor después de la reforma'],
    catalogo: {
      titulo: 'Vinos de la isla y de otras denominaciones que servimos en la mesa',
      producto: 'Vino tinto joven de la isla con denominación de origen y crianza en barrica',
      categorias: ['Tintos', 'Blancos y rosados de la isla', 'Espumosos'],
      caracteristicas: ['Denominación de origen', 'Crianza de seis meses en barrica de roble', 'Botella de 75 cl'],
      precio: 'desde 18,00 € la botella',
    },
    pestanas: ['Menú del día, carta de temporada, celebraciones y comida para llevar', 'Menú del día'],
    comparativa: {
      titulo: 'Menú del día frente a menú degustación, carta y menú para grupos',
      columnas: ['Menú del día', 'Degustación', 'Carta', 'Grupos'],
      concepto: 'Primer plato, segundo plato, postre y bebida incluidos en el precio',
    },
    trayectoria: ['Más de veinte años cocinando con producto de la isla', 'Abrimos con seis mesas y la receta de potaje de la abuela'],
    marcas: ['Trabajamos con productores, bodegas y queserías de toda la isla', 'Productor local de confianza'],
    video: ['Así preparamos el pescado del día en la cocina, del mercado al plato', 'Preparando el pescado del día'],
  }),
  blog: { ...exagerado.blog, intro: repeat('Lo que pasa en nuestra cocina cada semana, contado con calma.', 4).slice(0, 300) },
};

const FOOD_RENDER_CONTEXT: SiteRenderContext = {
  ...SAMPLE_RENDER_CONTEXT,
  negocio: { ...SAMPLE_RENDER_CONTEXT.negocio, nombre: 'Restaurante Ejemplo' },
  citasHtml: renderCitasHtml([
    { title: 'Como en casa', quote: 'Se come como en casa.', author: 'Cliente A.' },
    { title: 'El pescado', quote: 'El pescado, fresquísimo.', author: 'Clienta B.' },
    { title: 'Buen trato', quote: 'Nos trataron de maravilla con el grupo.', author: 'Cliente C.' },
  ]),
  resenasHtml: renderResenasHtml([
    { ref: 'a', rating: 5, text: 'Se come como en casa y a buen precio. El menú del día, de diez.', translated: false, author: 'Cliente A.', authorUri: null, relativeTime: 'Hace un año' },
    { ref: 'b', rating: 5, text: 'El pescado fresquísimo y el trato muy cercano. Volveremos.', translated: false, author: 'Clienta B.', authorUri: null, relativeTime: 'Hace 10 meses' },
    { ref: 'c', rating: 4, text: 'Buena comida; los fines de semana, mejor reservar.', translated: true, author: 'Cliente C.', authorUri: null, relativeTime: 'Hace 2 meses' },
  ]),
};

const professionalNormal: SiteContent = {
  ...normal,
  paginas: [defaultHomePage()],
  datos: {
    ...normal.datos,
    titular: 'Tus impuestos y tus papeles en orden, sin sustos ni letra pequeña',
    subtitulo: 'Asesoría fiscal, laboral y contable para autónomos y pequeñas empresas. Te explicamos cada trámite y su coste antes de empezar.',
    sobre:
      'Somos una asesoría de barrio donde **te atiende siempre la misma persona** y te contesta el mismo día.\n\nTe llevamos:\n- Declaraciones trimestrales y renta\n- Nóminas y contratos',
    llamada_accion: 'Llámanos y te decimos cómo podemos ayudarte',
    servicios: [
      { nombre: 'Asesoría fiscal', descripcion: 'IVA, IRPF, IGIC y sociedades, presentados a tiempo.', icono: 'documento', precio: 'Desde 40 € al mes' },
      { nombre: 'Laboral', descripcion: 'Nóminas, altas, contratos y seguros sociales.', icono: 'personas', precio: 'Desde 15 € por nómina' },
      { nombre: 'Contabilidad', descripcion: 'Tus libros al día y tus cuentas claras cada trimestre.', icono: 'grafica', precio: '' },
      { nombre: 'Trámites y altas', descripcion: 'Te damos de alta como autónomo o constituimos tu empresa.', icono: 'balanza', precio: 'Consúltanos' },
    ],
    cifras: [
      { valor: 'Mismo día', etiqueta: 'te contestamos las dudas' },
      { valor: '18 años', etiqueta: 'asesorando a autónomos y pymes' },
    ],
    proceso: [
      { titulo: 'Nos cuentas', texto: 'Una primera charla, por teléfono o en el despacho, sin compromiso.' },
      { titulo: 'Te decimos el precio', texto: 'Una cuota mensual cerrada, por escrito.' },
      { titulo: 'Nos ocupamos', texto: 'Y te avisamos antes de cada plazo.' },
    ],
    precios: {
      nota: 'Precios orientativos; la cuota cerrada te la damos después de la primera charla.',
      filas: [
        { concepto: 'Autónomos', precio: 'Desde 45 €/mes', detalle: 'Fiscal y contable, con la renta incluida.' },
        { concepto: 'Sociedades', precio: 'Desde 120 €/mes', detalle: 'Según el volumen de facturas.' },
        { concepto: 'Nóminas', precio: 'Desde 12 €', detalle: 'Por trabajador y mes.' },
      ],
    },
    garantias: [
      { titulo: 'Primera consulta sin compromiso', texto: 'Te escuchamos y te decimos si podemos ayudarte.' },
      { titulo: 'Plazos vigilados', texto: 'Te avisamos antes de cada presentación; nada se pasa.' },
    ],
    zona: { texto: 'Atendemos en el despacho y a distancia a clientes de toda la isla.', lugares: normal.datos.zona.lugares },
    faq: [
      { pregunta: '¿Hace falta ir al despacho?', respuesta: 'No: casi todo se puede hacer **por correo y teléfono**.' },
      { pregunta: '¿Y si ya tengo otro gestor?', respuesta: 'Nos encargamos del cambio y de pedirle tu documentación.' },
    ],
    horario: [
      { dias: 'Lunes a jueves', horas: '9:00 – 14:00 y 16:00 – 19:00' },
      { dias: 'Viernes', horas: '9:00 – 14:00' },
    ],
  },
  bloques: [
    { ...bloqueVacio('historia', 'texto'), titulo: 'Nuestra historia', texto: 'Abrimos en 2008 para llevar los papeles de los negocios del barrio.' },
    { ...bloqueVacio('agosto', 'aviso'), titulo: 'Agosto', texto: 'En agosto, horario de mañana. Los plazos de julio, presentados antes del día 20.' },
  ],
  legal: { titular: 'Asesoría Ejemplo S.L.', nif: 'B00000000', domicilio: 'Calle de Muestra, 1, Las Palmas de Gran Canaria', email: 'hola@asesoria-ejemplo.invalid', registro: '' },
  blog: {
    titulo: 'Blog',
    intro: 'Plazos, cambios de normativa y trucos para autónomos, explicados sin jerga.',
    entradas: [
      {
        ...normal.blog.entradas[0],
        slug: 'que-gastos-puede-deducir-un-autonomo',
        titulo: '¿Qué gastos puede deducir un autónomo?',
        extracto: 'Los que están relacionados con tu actividad y puedes justificar: te contamos cuáles.',
        texto:
          'La regla es sencilla: el gasto tiene que estar ligado a tu actividad y tener factura.\n\n## Los más habituales\n\n- Material y herramientas\n- Cuota de autónomos\n- Parte de los suministros si trabajas en casa\n\nSi tienes dudas, [escríbenos](mailto:hola@asesoria-ejemplo.invalid).',
      },
      {
        ...normal.blog.entradas[1],
        slug: 'calendario-del-trimestre',
        titulo: 'El calendario del trimestre, en una hoja',
        texto: 'Los plazos que no se pueden pasar.\n\nDel 1 al 20 del mes siguiente al trimestre: IVA o IGIC y pagos a cuenta.',
      },
    ],
  },
};
professionalNormal.paginas[0].secciones.splice(4, 0, { tipo: 'bloque', id: 'historia' });
professionalNormal.paginas[0].secciones.unshift({ tipo: 'bloque', id: 'agosto' });

const professionalExagerado: SiteContent = {
  ...exagerado,
  datos: {
    ...exagerado.datos,
    titular: 'Asesoría fiscal, laboral, contable y jurídica para autónomos, pymes y comunidades en Telde',
    subtitulo: repeat('Cuota mensual cerrada por escrito, aviso antes de cada plazo y respuesta el mismo día,', 3).slice(0, 220),
    sobre: repeat('Somos una asesoría familiar que explica cada trámite, vigila cada plazo y contesta el mismo día.', 12).slice(0, 1200),
    llamada_accion: 'Llámanos y te explicamos sin compromiso cómo llevar tus papeles este trimestre',
    servicios: exagerado.datos.servicios.map((s, i) => ({
      ...s,
      nombre: i % 3 === 0 ? 'Constitución de sociedades limitadas con escritura, alta censal y registro' : `Servicio número ${i + 1}`,
      icono: i % 2 ? 'documento' : '',
    })),
    precios: {
      ...exagerado.datos.precios,
      filas: exagerado.datos.precios.filas.map((f, i) => ({ ...f, concepto: i % 2 ? f.concepto : 'Cuota mensual de sociedad limitada con contabilidad, impuestos y cuentas anuales' })),
    },
    garantias: exagerado.datos.garantias.map((g) => ({ ...g, titulo: 'Te avisamos antes de cada plazo de presentación' })),
    faq: exagerado.datos.faq.map((f, i) => ({ ...f, pregunta: i % 2 ? '¿Hacéis la renta?' : '¿Qué pasa si Hacienda me envía un requerimiento por un trimestre que me llevaba otro gestor?' })),
    titulos: Object.fromEntries(
      SITE_TITLED_SECTIONS.map((t) => [t, 'Asesoría fiscal, laboral y contable para autónomos en Las Palmas, Telde, Arucas y Gáldar']),
    ) as SiteContent['datos']['titulos'],
  },
  legal: professionalNormal.legal,
  bloques: bloquesDe({
    galeria: 'Nuestro despacho, la sala de reuniones y el equipo en el día a día',
    antes: ['Así quedó nuestro despacho después de la reforma de la oficina', 'El despacho antes de la reforma', 'El despacho después de la reforma'],
    catalogo: {
      titulo: 'Planes de asesoría para autónomos, sociedades y comunidades de vecinos',
      producto: 'Plan completo para sociedades limitadas con contabilidad, impuestos y nóminas',
      categorias: ['Autónomos', 'Sociedades y empresas familiares', 'Comunidades'],
      caracteristicas: ['Cuota mensual cerrada', 'Aviso antes de cada plazo de presentación', 'Asesor personal asignado'],
      precio: 'desde 120,00 € al mes',
    },
    pestanas: ['Servicios para autónomos, pequeñas empresas y comunidades de propietarios', 'Autónomos'],
    comparativa: {
      titulo: 'Autónomo frente a sociedad limitada, comunidad de bienes y cooperativa',
      columnas: ['Autónomo', 'Sociedad limitada', 'Comunidad de bienes', 'Cooperativa'],
      concepto: 'Responsabilidad con el patrimonio personal ante las deudas del negocio',
    },
    trayectoria: ['Más de veinte años asesorando a autónomos y pymes de la isla', 'Abrimos el despacho para llevar los papeles de los negocios del barrio'],
    marcas: ['Colaboramos con los principales colegios y asociaciones profesionales', 'Miembro colegiado'],
    video: ['Así preparamos la declaración trimestral de un autónomo, paso a paso', 'Preparando una declaración trimestral'],
  }),
  blog: { ...exagerado.blog, intro: repeat('Plazos, normativa y consejos para tu negocio, explicados con calma.', 4).slice(0, 300) },
};

const PROFESSIONAL_RENDER_CONTEXT: SiteRenderContext = {
  ...SAMPLE_RENDER_CONTEXT,
  negocio: { ...SAMPLE_RENDER_CONTEXT.negocio, nombre: 'Asesoría Ejemplo' },
  citasHtml: renderCitasHtml([
    { title: 'Te lo explican', quote: 'Por fin entiendo lo que pago.', author: 'Cliente A.' },
    { title: 'Siempre contestan', quote: 'Contestan el mismo día.', author: 'Clienta B.' },
    { title: 'Sin sustos', quote: 'Ni un plazo pasado en cinco años.', author: 'Cliente C.' },
  ]),
  resenasHtml: renderResenasHtml([
    { ref: 'a', rating: 5, text: 'Por fin entiendo lo que pago y por qué. Muy claros y muy cercanos.', translated: false, author: 'Cliente A.', authorUri: null, relativeTime: 'Hace un año' },
    { ref: 'b', rating: 5, text: 'Contestan el mismo día y me avisan antes de cada plazo. Un descanso.', translated: false, author: 'Clienta B.', authorUri: null, relativeTime: 'Hace 10 meses' },
    { ref: 'c', rating: 4, text: 'Buen servicio y buen precio; recomendables.', translated: true, author: 'Cliente C.', authorUri: null, relativeTime: 'Hace 2 meses' },
  ]),
};

// 24/12/2026 — panadería: la muestra de la plantilla Hogaza, que está reservada a
// ellas (site-template-structure.ts, soloPara). El contenido es el de su landing.
const panaderiaBase = contenidoPanaderia('Las Eras');
const panaderiaNormal: SiteContent = {
  ...panaderiaBase,
  // Sin marcas, como la verá publicada: las de ejemplo ya las mide la
  // exagerada, y así se compara con la landing original.
  ejemplos: [],
  datos: {
    ...panaderiaBase.datos,
    obrador: { calle: '', amasa: 'Lucía', hornea: 'Andrés', desde: '2016' },
    whatsapp: '600 000 000',
    horario: [
      { dias: 'Martes a sábado', horas: '07:30 a 20:00' },
      { dias: 'Domingo', horas: '08:00 a 14:00' },
      { dias: 'Lunes', horas: 'descansamos' },
    ],
  },
  legal: { titular: 'Panadería Ejemplo S.L.', nif: 'B00000000', domicilio: 'Calle del Horno, 12, Las Eras', email: 'hola@panaderia-ejemplo.invalid', registro: '' },
  blog: {
    titulo: 'Blog',
    intro: 'Lo que pasa en el obrador: harinas, hornadas y recetas con pan de ayer.',
    entradas: [
      {
        ...normal.blog.entradas[0],
        slug: 'como-guardar-el-pan',
        titulo: '¿Cómo se guarda una hogaza para que dure?',
        extracto: 'Ni en la nevera ni en plástico: lo que hacemos nosotros en casa.',
        texto: 'Una hogaza de masa madre aguanta varios días.\n\n## Lo que funciona\n\n- En una bolsa de tela\n- Con el corte hacia abajo\n- En rebanadas, al congelador\n\nSi tienes dudas, [escríbenos](mailto:hola@panaderia-ejemplo.invalid).',
      },
      {
        ...normal.blog.entradas[1],
        slug: 'que-es-la-masa-madre',
        titulo: '¿Qué es la masa madre?',
        texto: 'Harina, agua y tiempo.\n\nSe alimenta cada día, y cada obrador tiene la suya.',
      },
    ],
  },
};

const panaderiaExagerado: SiteContent = {
  ...foodExagerado,
  datos: {
    ...foodExagerado.datos,
    titular: 'Pan de masa madre de fermentación lenta, bollería artesana y encargos para toda la isla',
    subtitulo: repeat('Harina ecológica de molino de piedra, fermentación de dos días y horneado sobre solera,', 3).slice(0, 220),
    llamada_accion: 'Encarga ahora tu pan de mañana y recógelo recién hecho sin esperar la cola del sábado',
    antetitulo: 'Panadería, bollería y obrador artesano de masa madre · Telde'.slice(0, 60),
    lema: repeat('Pan y bollería de obrador propio, hechos cada madrugada', 3).slice(0, 120),
    capitulos: Array.from({ length: 3 }, (_, i) => ({
      rotulo: 'La fermentación lenta de cuarenta y ocho',
      titulo: 'Una corteza gruesa y crujiente que protege la miga y la mantiene tierna varios días',
      texto: i === 1 ? 'Corto.' : repeat('Cada pieza reposa en frío dos noches antes de entrar al horno de solera.', 5).slice(0, 300),
    })),
    encargo: {
      nota: repeat('Pagas al recoger, en efectivo o con tarjeta, sin adelantar nada', 3).slice(0, 160),
      condiciones: repeat('Puedes cancelar o cambiar tu encargo hasta las ocho de la tarde del día anterior', 3).slice(0, 200),
      recogidas: Array.from({ length: 8 }, () => ({ texto: 'Mañana por la tarde, de cinco a ocho, en la tienda de Telde' })),
    },
    sellos: Array.from({ length: 6 }, (_, i) => ({ texto: i % 2 ? 'Hecho a mano' : 'Harina ecológica de molino de piedra de productores cercanos' })),
    servicios: foodExagerado.datos.servicios.map((s, i) => ({
      ...s,
      nombre: i % 3 === 0 ? 'Hogaza grande de trigo, centeno y espelta con semillas tostadas en casa' : `Pan número ${i + 1}`,
      icono: ['hogaza', '', 'croissant', 'reloj'][i % 4],
    })),
  },
  bloques: [
    ...foodExagerado.bloques.filter((b) => b.id !== 'video-vimeo'),
    {
      ...panaderiaBase.bloques[0],
      titulo: 'Ocho hornadas al día, desde la madrugada hasta la tarde, todos los días del año',
      texto: repeat('Ven a la hora de tu hornada y llévatelo todavía tibio.', 5),
      hornadas: {
        filas: Array.from({ length: 8 }, (_, i) => ({ hora: i % 2 ? '06:30' : 'De 06:30 a 07:15', productos: i % 2 ? 'Barras' : 'Hogazas de masa madre, barras rústicas, panes de semillas y bollería de mantequilla recién hecha' })),
        nota: repeat('Los fines de semana se agota pronto: reserva el tuyo', 4).slice(0, 160),
      },
    },
  ],
};
// Las hornadas ocupan el sitio del segundo vídeo: el tope son doce bloques por
// web y con uno ya se mide.
panaderiaExagerado.paginas = foodExagerado.paginas.map((p) => ({
  ...p,
  secciones: p.secciones.map((s) => (s.tipo === 'bloque' && s.id === 'video-vimeo' ? { tipo: 'bloque' as const, id: 'hornadas' } : s)),
}));
panaderiaExagerado.ejemplos = foodExagerado.ejemplos.filter((e) => !e.startsWith('bloques.video-vimeo.')).concat('bloques.hornadas.titulo', 'capitulos.0.texto', 'encargo.nota');

const panaderiaMinimo: SiteContent = {
  ...minimoDe(panaderiaNormal),
  ejemplos: ['cifras.0.valor', 'servicios.0.precio'],
  bloques: [],
};
panaderiaMinimo.paginas = panaderiaNormal.paginas.map((p) => ({ ...p, secciones: p.secciones.filter((s) => s.tipo !== 'bloque') }));
panaderiaMinimo.datos = { ...panaderiaMinimo.datos, antetitulo: '', lema: '', sellos: [], capitulos: panaderiaNormal.datos.capitulos?.slice(0, 1), encargo: undefined, whatsapp: '' };

const PANADERIA_RENDER_CONTEXT: SiteRenderContext = {
  ...SAMPLE_RENDER_CONTEXT,
  negocio: { ...SAMPLE_RENDER_CONTEXT.negocio, nombre: 'Masa Lenta', telefono: '600 000 000', direccion: 'Calle del Horno, 12 · Las Eras' },
  citasHtml: null,
  resenasHtml: renderResenasHtml([
    { ref: 'a', rating: 5, text: 'La hogaza aguanta toda la semana y el viernes sigue estando buena. No he vuelto a comprar pan de molde.', translated: false, author: 'Cliente A.', authorUri: null, relativeTime: 'Hace un mes' },
    { ref: 'b', rating: 5, text: 'Encargo por la noche y a las ocho menos cuarto paso a por la bolsa de camino al trabajo. Dos minutos.', translated: false, author: 'Cliente B.', authorUri: null, relativeTime: 'Hace 2 meses' },
    { ref: 'c', rating: 5, text: 'El croissant cruje de verdad. Mis hijos ya distinguen los de aquí de los del súper.', translated: false, author: 'Clienta C.', authorUri: null, relativeTime: 'Hace 3 meses' },
  ]),
};

// La vista «normal» enseña la landing tal como la pasó Orlando, con sus tres
// reseñas de ejemplo y su etiqueta: es la plantilla sin negocio. Con uno
// asignado salen las suyas de Google o no sale la sección (web-draft-design.ts,
// website-build.ts): estas no llegan ahí. Las otras dos muestras llevan el
// marcado real de Google, para que el laboratorio lo siga midiendo.
const resenaEjemplo = (texto: string, autor: string, donde: string) =>
  `<figure class="resena"><span class="resena-ejemplo">Reseña de ejemplo</span><blockquote><p>${texto}</p></blockquote><figcaption><strong>${autor}</strong> · ${donde}</figcaption></figure>`;

const PANADERIA_ORIGINAL_CONTEXT: SiteRenderContext = {
  ...PANADERIA_RENDER_CONTEXT,
  negocio: { ...PANADERIA_RENDER_CONTEXT.negocio, valoracion: null, numResenas: null },
  atribucionGoogleHtml: null,
  resenasHtml: [
    resenaEjemplo('La hogaza aguanta toda la semana y el viernes sigue estando buena. No he vuelto a comprar pan de molde.', 'Marta R.', 'Google'),
    resenaEjemplo('Encargo por la noche y a las ocho menos cuarto paso a por la bolsa de camino al trabajo. Dos minutos.', 'Javier P.', 'Google'),
    resenaEjemplo('El croissant cruje de verdad. Mis hijos ya distinguen los de aquí de los del súper.', 'Elena G.', 'Instagram'),
  ].join('\n'),
};

/** La foto de muestra de un oficio con plantilla reservada: con la del sector,
 *  «El obrador» enseñaba un restaurante. */
export const AUDIENCE_SAMPLE_PHOTO: Readonly<Record<string, string>> = Object.freeze({ panaderia: '/web-draft/restauracion/obrador-5.jpg' });

const BY_SECTOR: Readonly<Record<string, { samples: Record<SiteContentSampleName, SiteContent>; context: SiteRenderContext }>> = {
  health: { samples: { normal: healthNormal, exagerado: healthExagerado, minimo: healthMinimo }, context: HEALTH_RENDER_CONTEXT },
  beauty: { samples: { normal: beautyNormal, exagerado: beautyExagerado, minimo: minimoDe(beautyNormal) }, context: BEAUTY_RENDER_CONTEXT },
  food: { samples: { normal: foodNormal, exagerado: foodExagerado, minimo: minimoDe(foodNormal) }, context: FOOD_RENDER_CONTEXT },
  panaderia: { samples: { normal: panaderiaNormal, exagerado: panaderiaExagerado, minimo: panaderiaMinimo }, context: PANADERIA_RENDER_CONTEXT },
  professional: { samples: { normal: professionalNormal, exagerado: professionalExagerado, minimo: minimoDe(professionalNormal) }, context: PROFESSIONAL_RENDER_CONTEXT },
};

/** Los contenidos de muestra y el contexto con los que se ve una plantilla de
 *  ese sector, o de ese oficio si está reservada a uno ('panaderia'). Un sector sin muestra propia usa la de oficios. */
export function sectorSamples(sector: string | null | undefined): { samples: Record<SiteContentSampleName, SiteContent>; context: SiteRenderContext } {
  return (sector && BY_SECTOR[sector]) || { samples: SITE_CONTENT_SAMPLES, context: SAMPLE_RENDER_CONTEXT };
}

/** El contexto con el que se ve cada muestra. Solo cambia en la «normal» de un
 *  oficio cuya landing original traía reseñas de ejemplo. */
export function sampleContext(sector: string | null | undefined, sample: SiteContentSampleName): SiteRenderContext {
  return sector === 'panaderia' && sample === 'normal' ? PANADERIA_ORIGINAL_CONTEXT : sectorSamples(sector).context;
}

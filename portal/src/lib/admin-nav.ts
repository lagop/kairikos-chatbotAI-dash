// Navegación lateral del panel de operador — fuente única, consumida por
// AdminSidebar (desktop y móvil comparten esta misma lista).
//
// Antes de esto, 9 de los ~14 destinos del panel solo eran alcanzables
// desde un cinturón de botones en /admin/portal/clients, y otros tres
// (flows, wizard-funnel, settings/security) no tenían NINGÚN enlace
// visible — solo escribiendo la URL a mano. Confirmado con
// `grep -rn` sobre todo src/app antes de escribir esta lista, no de
// memoria.
//
// Agrupado por el RITMO de uso, no por dónde vive el fichero: las
// bandejas se miran a diario (algo pendiente que resolver); la
// configuración se toca una vez y se queda.

export interface AdminNavItem {
  readonly href: string;
  readonly label: string;
}

export interface AdminNavGroup {
  readonly label: string;
  readonly items: readonly AdminNavItem[];
}

// Fuera de ADMIN_NAV a propósito, mismo motivo que PORTAL_PROFILE_ITEM
// en portal-nav.ts: no es una categoría, es el propio inicio del panel
// — se renderiza aparte, antes de los grupos.
export const ADMIN_HOME_ITEM: AdminNavItem = { href: '/admin/portal', label: 'Inicio' };

// 03/11/2026 — la barra contraída (solo iconos) se recuerda en esta cookie,
// que lee el layout del servidor: así la página llega ya pintada como la
// dejaste. Aquí y no en AdminSidebar: una constante exportada desde un
// módulo 'use client' llega al servidor como referencia, no como texto.
export const ADMIN_SIDEBAR_COOKIE = 'kairikos_admin_sidebar';

export const ADMIN_NAV: readonly AdminNavGroup[] = [
  {
    label: 'Clientes',
    items: [
      { href: '/admin/portal/clients', label: 'Todos los clientes' },
      { href: '/admin/portal/clients/new', label: 'Nuevo cliente' },
    ],
  },
  {
    label: 'Negocio',
    items: [
      // A9 — la revisión semanal de 15 minutos del plan, en una pantalla.
      { href: '/admin/portal/metricas', label: 'Métricas del negocio' },
      // A7 — la pantalla que se mira antes de pagar comisiones.
      { href: '/admin/portal/socios', label: 'Socios y referidos' },
    ],
  },
  {
    label: 'Bandejas de trabajo',
    items: [
      { href: '/admin/portal/recall', label: 'Altas de llamadas' },
      { href: '/admin/portal/leads', label: 'Leads sin cerrar' },
      { href: '/admin/portal/web-quotes', label: 'Presupuestos de web' },
      // A11 capa 3 — quien pide su borrador en kairikos.com deja su contacto:
      // es una cola de llamadas, no un archivo.
      { href: '/admin/portal/borradores', label: 'Borradores pedidos' },
      // Quien ha usado el presupuestador de Web Premium y deja su contacto.
      { href: '/admin/portal/presupuestos-premium', label: 'Presupuestos Web Premium' },
      { href: '/admin/portal/support', label: 'Solicitudes de ayuda' },
    ],
  },
  {
    label: 'Monitorización',
    items: [
      { href: '/admin/portal/flows', label: 'Salud de los flujos' },
      { href: '/admin/portal/wizard-funnel', label: 'Embudo de cohortes' },
    ],
  },
  {
    label: 'Configuración',
    items: [
      { href: '/admin/portal/settings/billing', label: 'Facturación' },
      // 29/12/2026 — abrir o cerrar el pago de lo que está en lanzamiento, y
      // quién ha pedido que le avisemos.
      { href: '/admin/portal/settings/launch', label: 'Lanzamiento' },
      { href: '/admin/portal/settings/telephony', label: 'Telefonía' },
      { href: '/admin/portal/settings/meta', label: 'Meta' },
      { href: '/admin/portal/settings/anthropic', label: 'IA (Anthropic)' },
      { href: '/admin/portal/settings/integrations', label: 'Integraciones' },
      { href: '/admin/portal/settings/seo', label: 'SEO con IA' },
      { href: '/admin/portal/settings/web', label: 'Webs' },
      { href: '/admin/portal/plantillas', label: 'Plantillas web' },
      { href: '/admin/portal/settings/presupuestador', label: 'Presupuestador' },
      { href: '/admin/portal/settings/chatbot', label: 'Chatbot' },
      { href: '/admin/portal/settings/alerts', label: 'Alertas' },
      { href: '/admin/portal/settings/security', label: 'Seguridad' },
    ],
  },
] as const;

/** Las pantallas de acceso del operador: sin barra lateral ni «Salir». */
const PAGES_WITHOUT_NAV: readonly string[] = [
  '/admin/login',
  '/admin/forgot-password',
  '/admin/reset-password',
  '/admin/setup-password',
];

export function isAdminPageWithoutNav(pathname: string): boolean {
  return PAGES_WITHOUT_NAV.some((page) => pathname === page || pathname.startsWith(`${page}/`));
}

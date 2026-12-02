// =============================================================================
// 02/12/2026 — qué botones de conexión enseña la tarjeta de Meta del chatbot
// (components/portal/MetaChannelCard.tsx). Puro y sin 'server-only': lo usa
// la tarjeta en el navegador y lo prueban los tests unitarios sin DOM.
//
// POR QUÉ DOS BOTONES: hasta esta fecha había uno solo, «Conectar con Meta»,
// que abría la configuración de registro insertado de WhatsApp para los tres
// canales. Ensayando con el cliente interno se comprobó que esa ventana
// obliga a dar de alta un número de WhatsApp antes de llegar a la página y a
// Instagram — un cliente con solo Messenger no podía conectarlo — y que no
// deja elegir un número ya registrado en otra cuenta de WhatsApp del
// portfolio (error #3441090; ese caso lo cubre la conexión manual del admin).
// Ahora:
//
//   «Conectar WhatsApp»               configId, registro insertado.
//   «Conectar Messenger e Instagram»  pagesConfigId, variación General de
//                                     Facebook Login for Business.
//
// Cada uno aparece solo si la tarifa de ESE chatbot incluye su canal y si su
// configuración está guardada en Ajustes → Meta. El texto del segundo nombra
// solo los canales que la tarifa tiene: una tarifa con Messenger y sin
// Instagram ve «Conectar Messenger», no una promesa que no puede cumplir.
// =============================================================================

export type MetaConnectFlow = 'whatsapp' | 'pages';

/** available = se pinta el botón; los otros dos explican por qué no. */
export type MetaConnectButtonState = 'available' | 'not_in_plan' | 'not_configured';

export interface MetaConnectButtonsInput {
  allowedChannels: readonly string[];
  appId: string | null;
  /** Ajustes → Meta, «Config ID (WhatsApp, registro insertado)». */
  whatsappConfigId: string | null;
  /** Ajustes → Meta, «Config ID (Messenger e Instagram)». */
  pagesConfigId: string | null;
}

export interface MetaConnectButtons {
  whatsapp: MetaConnectButtonState;
  pages: MetaConnectButtonState;
  /** Los canales de páginas que incluye la tarifa, en orden fijo. */
  pagesChannels: Array<'messenger' | 'instagram'>;
  /** «Messenger e Instagram», «Messenger» o «Instagram». Vacío sin ninguno. */
  pagesLabel: string;
  /** Los canales de Meta de la tarifa, para el título de la tarjeta. */
  planLabel: string;
}

const LABEL = { whatsapp: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' } as const;

/** «A», «A y B», «A, B e C»: «e» delante de i-, como pide la ortografía. */
export function joinSpanish(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  const last = items[items.length - 1];
  const conj = /^h?[iI]/.test(last) && !/^h?i[aeouáéóú]/i.test(last) ? 'e' : 'y';
  return `${items.slice(0, -1).join(', ')} ${conj} ${last}`;
}

function present(value: string | null | undefined): boolean {
  return Boolean(value && value.trim());
}

export function metaConnectButtons(input: MetaConnectButtonsInput): MetaConnectButtons {
  const allowed = new Set(input.allowedChannels);
  const hasApp = present(input.appId);

  const pagesChannels = (['messenger', 'instagram'] as const).filter((c) => allowed.has(c));

  const whatsapp: MetaConnectButtonState = !allowed.has('whatsapp')
    ? 'not_in_plan'
    : hasApp && present(input.whatsappConfigId)
      ? 'available'
      : 'not_configured';
  const pages: MetaConnectButtonState =
    pagesChannels.length === 0
      ? 'not_in_plan'
      : hasApp && present(input.pagesConfigId)
        ? 'available'
        : 'not_configured';

  const planChannels = (['whatsapp', 'messenger', 'instagram'] as const).filter((c) => allowed.has(c));

  return {
    whatsapp,
    pages,
    pagesChannels: [...pagesChannels],
    pagesLabel: joinSpanish(pagesChannels.map((c) => LABEL[c])),
    planLabel: joinSpanish(planChannels.map((c) => LABEL[c])),
  };
}

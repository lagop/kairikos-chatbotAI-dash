// =============================================================================
// Cómo se llama en pantalla el resultado de una conversación del chatbot.
//
// 17/12/2026 — el detalle de una conversación decía «Resultado: unknown». La
// columna ChatbotConversation.outcome es texto libre (resolved | escalated |
// abandoned | fallback | unknown, y lib/portal-data.ts convierte NULL en
// 'unknown'), pero el listado y el detalle tenían cada uno su mapa con solo
// tres valores y, si no encontraban el valor, enseñaban el valor interno en
// inglés. La exportación (lib/chatbot-export.ts) sí traducía los cinco.
//
// La regla ahora, en un solo sitio: los cinco valores conocidos tienen nombre
// en español, y cualquier otro (o ninguno) sale como «Sin resultado». El
// cliente nunca ve el valor interno.
//
// Sin 'server-only': es puro y lo usan tanto libs de servidor como páginas.
// =============================================================================

export const CONVERSATION_OUTCOME_LABEL: Readonly<Record<string, string>> = Object.freeze({
  resolved: 'Resuelta',
  escalated: 'Derivada',
  abandoned: 'Abandonada',
  fallback: 'Sin respuesta del bot',
  unknown: 'Sin resultado',
});

export function conversationOutcomeLabel(outcome: string | null | undefined): string {
  if (outcome && Object.prototype.hasOwnProperty.call(CONVERSATION_OUTCOME_LABEL, outcome)) {
    return CONVERSATION_OUTCOME_LABEL[outcome];
  }
  return CONVERSATION_OUTCOME_LABEL.unknown;
}

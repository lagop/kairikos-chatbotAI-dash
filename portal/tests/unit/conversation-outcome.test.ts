// =============================================================================
// 17/12/2026 — lib/conversation-outcome.ts.
//
// El detalle de una conversación decía «Resultado: unknown»: el listado y el
// detalle solo traducían tres de los cinco valores de outcome y, si no
// encontraban el valor, enseñaban el interno en inglés.
// =============================================================================

import { describe, it, expect } from 'vitest';
import { conversationOutcomeLabel, CONVERSATION_OUTCOME_LABEL } from '@/lib/conversation-outcome';

describe('conversationOutcomeLabel', () => {
  it.each([
    ['resolved', 'Resuelta'],
    ['escalated', 'Derivada'],
    ['abandoned', 'Abandonada'],
    ['fallback', 'Sin respuesta del bot'],
    ['unknown', 'Sin resultado'],
  ])('%s sale como «%s»', (outcome, label) => {
    expect(conversationOutcomeLabel(outcome)).toBe(label);
  });

  it.each([null, undefined, '', 'algo-nuevo', 'toString', '__proto__'])(
    'un valor desconocido o vacío (%s) sale como «Sin resultado», nunca el valor interno',
    (outcome) => {
      expect(conversationOutcomeLabel(outcome)).toBe('Sin resultado');
    },
  );

  it('ninguna etiqueta está en inglés ni repite la clave', () => {
    for (const [key, label] of Object.entries(CONVERSATION_OUTCOME_LABEL)) {
      expect(label).not.toBe(key);
      expect(label).not.toMatch(/unknown|resolved|escalated|abandoned|fallback/i);
    }
  });
});

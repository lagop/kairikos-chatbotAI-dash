import 'server-only';

// =============================================================================
// Utilidades compartidas para las respuestas JSON de los modelos.
//
// Extraído de lead-classification-ai.ts cuando chatbot-reply-ai.ts necesitó
// exactamente lo mismo: mejor una función con su motivo escrito una vez que
// dos copias que se arreglan por separado la próxima vez que un modelo
// cambie de costumbres.
// =============================================================================

/**
 * Quita la valla de código markdown que envuelve la respuesta.
 *
 * Encontrado en real contra la API de Anthropic (2026-09-06): pese a que el
 * prompt de sistema dice explícitamente "SOLO un objeto JSON, sin texto antes
 * ni después", Haiku envuelve el objeto en ```json con la frecuencia
 * suficiente como para que fallara el 100% de un barrido real de
 * clasificación de leads. La clasificación en sí era correcta siempre; lo
 * único que rompía era la valla.
 *
 * Devuelve el texto tal cual cuando no hay valla, así que es seguro llamarla
 * siempre antes de `JSON.parse`.
 *
 * Quita también una valla A MEDIAS, solo de apertura o solo de cierre.
 * Encontrado en real el 03/12/2026 en el chatbot de kairikos.com: con el
 * prefill «{» (chatbot-reply-ai.ts) el modelo no puede abrir la valla, pero a
 * veces la CIERRA — devuelve `{...}` seguido de una línea con ```. La regla de
 * arriba solo casaba con la valla entera, el JSON.parse fallaba y el visitante
 * recibía la respuesta genérica de reserva (`anthropic_api_invalid_json`) en
 * vez de la que el modelo había escrito bien. En la prueba de ese día, una de
 * cada cuatro respuestas. El plugin del cotizador de la portada ya lo toleraba.
 */
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1];
  return trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

/**
 * `JSON.parse` tolerante a la valla, que además garantiza que lo devuelto es
 * un objeto plano — ni null, ni array, ni un número suelto. Devuelve null en
 * vez de lanzar: el que llama decide si eso es un error o un caso degradado.
 *
 * Si el texto sin valla sigue sin ser JSON, se prueba una vez más con lo que
 * hay entre la primera «{» y la última «}»: cubre una frase suelta antes o
 * después del objeto. No arregla un JSON cortado (max_tokens) ni uno mal
 * escrito: eso sigue devolviendo null.
 */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const clean = stripCodeFence(text);
  const raw = tryParse(clean) ?? tryParse(outermostBraces(clean));
  if (raw === undefined || raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function tryParse(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function outermostBraces(text: string): string | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}

// =============================================================================
// 26/12/2026 — `fetch` hacia fuera, siempre con un límite de tiempo.
//
// `fetch` no trae ninguno útil: si Google, Meta, Twilio o Anthropic aceptan la
// conexión y no contestan, la promesa se queda colgada minutos. En una página
// eso es una pantalla en blanco; en un cron es peor, porque el barrido entero
// espera y el scheduler se rinde a los 120 s sin que el trabajo haya acabado.
// Unas 34 libs llamaban a `fetch` a pelo.
//
// Se usan igual que `fetch` y al vencer rechazan la promesa (TimeoutError),
// como un fallo de red: cada lib ya lo convierte en su `{ok:false, error}`, así
// que el contrato de «nunca lanza» no cambia.
//
// Tres límites y no uno por llamada, para que elegir sea nombrar qué se llama:
//   fetchApi    — una API que contesta datos. 15 s.
//   fetchAi     — una respuesta corta de un modelo. 90 s.
//   fetchLong   — miles de tokens de una vez (una web, un artículo) o un
//                 fichero. 4:40: por debajo de los 5 minutos en los que Node
//                 corta por su cuenta con un error que no dice por qué.
//
// fetchWithin deja poner el límite a mano; hoy solo lo usa la plantilla entera
// en streaming (site-template-ai.ts).
//
// Para una URL que escribe el cliente no es esto: es safeFetch, que además
// filtra el destino.
// =============================================================================

export const API_TIMEOUT_MS = 15_000;
export const AI_TIMEOUT_MS = 90_000;
export const LONG_TIMEOUT_MS = 280_000;

type FetchInput = Parameters<typeof fetch>[0];

export function fetchWithin(input: FetchInput, init: RequestInit | undefined, ms: number): Promise<Response> {
  const limit = AbortSignal.timeout(ms);
  // Si quien llama trae su propia señal, corta la que venza antes.
  const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
  return fetch(input, { ...init, signal });
}

export function fetchApi(input: FetchInput, init?: RequestInit): Promise<Response> {
  return fetchWithin(input, init, API_TIMEOUT_MS);
}

export function fetchAi(input: FetchInput, init?: RequestInit): Promise<Response> {
  return fetchWithin(input, init, AI_TIMEOUT_MS);
}

export function fetchLong(input: FetchInput, init?: RequestInit): Promise<Response> {
  return fetchWithin(input, init, LONG_TIMEOUT_MS);
}

const AMBIGUOUS_NAMES = new Set(['TimeoutError', 'AbortError']);
const AMBIGUOUS_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * ¿Pudo llegar la petición aunque no tengamos respuesta?
 *
 * Importa cuando la petición era mandarle un mensaje a alguien. «No se pudo
 * conectar» se reintenta sin miedo; «se cortó esperando la respuesta» no,
 * porque el mensaje puede haber salido y el reintento sería el segundo.
 */
export function requestMayHaveArrived(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (AMBIGUOUS_NAMES.has(err.name)) return true;
  const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && AMBIGUOUS_CODES.has(code);
}

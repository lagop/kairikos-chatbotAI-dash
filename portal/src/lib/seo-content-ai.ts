import 'server-only';
import { parseJsonObject } from './ai-json';
import { logError } from './observability';
import { resolveActiveAnthropicCredentials } from './anthropic-credentials';
import { fetchLong } from './outbound-fetch';

// =============================================================================
// Fase 1.3 — el redactor de artículos.
//
// Antes, seo-content-generation.ts reunía las señales y empujaba un evento
// `seo_content` a n8n, esperando que alguien devolviera el artículo por
// PATCH /api/internal/seo/content-drafts/[id]. Ese workflow no existía: el
// producto cobraba 199 €/mes por medir y publicar, pero nadie escribía.
// Aquí se escribe, con el mismo molde que el resto de integraciones de IA
// del portal (review-reply-ai.ts, lead-classification-ai.ts,
// chatbot-reply-ai.ts): fetch directo, nunca lanza, degrada sin clave, y
// el parseo aislado para poder testearlo sin red.
//
// La ruta del callback sigue existiendo y funcionando: si algún día vuelve
// a haber una fuente externa, no hay que reconstruir nada. Simplemente ya
// no es el camino principal.
//
// El formato de salida no es una decisión libre: lo fija el otro extremo.
// SeoContentDraft guarda `bodyHtml` y wordpress-publish.ts lo manda tal
// cual como `content` del post, así que el modelo escribe HTML de cuerpo
// —sin <html>, sin <h1>, que WordPress ya pone el título como encabezado
// principal— y no Markdown.
// =============================================================================

const ANTHROPIC_VERSION = '2023-06-01';

const MAX_TITLE_CHARS = 300;
const MAX_META_CHARS = 500;
const MAX_KEYWORD_CHARS = 200;
const MAX_BODY_CHARS = 200_000;
const MAX_IMAGE_QUERY_CHARS = 100;
/** Cuántas consultas de oportunidad viajan al prompt. seo-content-generation
 *  ya las trae ordenadas por impresiones, así que las primeras son las de
 *  más alcance. */
const MAX_OPPORTUNITIES_IN_PROMPT = 10;
/** Cuántos artículos anteriores viajan al prompt (ver previousArticles). */
export const MAX_PREVIOUS_ARTICLES_IN_PROMPT = 30;

export async function isSeoContentAIConfigured(): Promise<boolean> {
  return (await resolveActiveAnthropicCredentials()) !== null;
}

export interface QueryOpportunity {
  query: string;
  impressions: number;
  clicks: number;
  position: number;
}

export interface GenerateArticleInput {
  businessName: string;
  businessDescription: string | null;
  targetAudience: string | null;
  toneOfVoice: string | null;
  siteUrl: string | null;
  /** SeoAuditResult ya guardado (títulos, meta, encabezados…), tal cual. */
  siteAudit: unknown;
  queryOpportunities: QueryOpportunity[];
  /**
   * Lo que ya se escribió para esta web, del más reciente al más antiguo,
   * descartados incluidos. Sin esto el redactor no tenía memoria: cada
   * artículo se escribía desde cero con las mismas señales, y sin datos de
   * Search Console las señales son solo la descripción del negocio, que no
   * cambia. En kairikos.com salieron así 23 artículos casi idénticos sobre
   * «llamadas perdidas en la obra» entre el 06/10 y el 12/12/2026 (21 se
   * descartaron a mano el 15/12). Un descartado cuenta igual: si se
   * descartó por repetido, volver a escribirlo es el mismo error.
   */
  previousArticles?: PreviousArticle[];
}

export interface PreviousArticle {
  title: string;
  targetKeyword: string | null;
}

export interface ArticleDraft {
  title: string;
  metaDescription: string;
  targetKeyword: string;
  bodyHtml: string;
  /** 15/12/2026 — búsqueda en inglés para la foto destacada de Pixabay
   *  (seo-draft-image.ts). Vacía si el modelo no la dio: entonces se busca
   *  con la palabra clave, en español. */
  imageQuery: string;
}

export type GenerateArticleResult =
  | ({ ok: true } & ArticleDraft)
  | { ok: true; skipped: true; reason: 'no_api_key' }
  | { ok: false; error: string };

function buildSystemPrompt(input: GenerateArticleInput): string {
  const opportunities = input.queryOpportunities.slice(0, MAX_OPPORTUNITIES_IN_PROMPT);
  const previous = (input.previousArticles ?? []).slice(0, MAX_PREVIOUS_ARTICLES_IN_PROMPT);

  return [
    `Escribes un artículo para el blog de "${input.businessName}", un negocio pequeño. El objetivo es que ese artículo posicione en Google y traiga clientes reales, no tráfico suelto.`,
    '',
    'CONTEXTO DEL NEGOCIO (lo escribió el propio negocio en su alta):',
    `- Descripción: ${input.businessDescription ?? '(no la ha dado)'}`,
    `- A quién se dirige: ${input.targetAudience ?? '(no lo ha dicho)'}`,
    `- Tono que quiere: ${input.toneOfVoice ?? '(no lo ha dicho; usa un tono claro y cercano)'}`,
    `- Su web: ${input.siteUrl ?? '(no la ha dado)'}`,
    '',
    opportunities.length > 0
      ? [
          'CONSULTAS REALES POR LAS QUE SU WEB YA APARECE, sin llegar a posicionar (datos de Search Console):',
          ...opportunities.map(
            (o) => `- "${o.query}" — posición media ${o.position}, ${o.impressions} impresiones, ${o.clicks} clics`,
          ),
          '',
          'Elige UNA de esas consultas como objetivo del artículo: son búsquedas por las que Google ya considera relevante a esta web, así que son las que un artículo puede mover de verdad. Prefiere la que combine muchas impresiones con pocos clics.',
        ].join('\n')
      : 'No hay todavía datos de Search Console: elige tú un tema útil y buscable a partir de la descripción del negocio y de su público.',
    '',
    ...(previous.length > 0
      ? [
          'ARTÍCULOS QUE YA SE ESCRIBIERON PARA ESTA WEB (del más reciente al más antiguo, descartados incluidos):',
          ...previous.map((a) => `- "${a.title}"${a.targetKeyword ? ` — consulta: "${a.targetKeyword}"` : ''}`),
          '',
          'NO repitas ninguno de esos temas ni de esas consultas, tampoco con otras palabras ni con otro enfoque del mismo problema: dos artículos que responden a la misma búsqueda compiten entre sí en Google y el segundo no suma nada. Si una consulta de Search Console ya está cubierta por un artículo anterior, elige otra. Busca un tema claramente distinto: otro servicio del negocio, otra duda de su público, otra situación en la que le necesitan.',
          '',
        ]
      : []),
    'REGLAS:',
    '- Escribe en español, en el tono indicado, dirigiéndote al público descrito.',
    '- Entre 700 y 1000 palabras. Frases cortas, sin relleno ni introducciones vacías.',
    '- La consulta objetivo debe aparecer de forma natural en el título, en el primer párrafo y en algún subtítulo. Nada de repetirla forzadamente.',
    '- NUNCA inventes datos del negocio: ni precios, ni años de experiencia, ni número de clientes, ni certificaciones, ni ubicaciones que no estén en el contexto de arriba. Si hace falta un dato que no tienes, escribe alrededor de él.',
    '- Nada de estadísticas o estudios inventados. Si no puedes citar la fuente, no des la cifra.',
    '- Termina con una llamada a la acción sobria y coherente con lo que hace el negocio.',
    '',
    'FORMATO DEL CUERPO — HTML de cuerpo para WordPress:',
    '- Usa solo <h2>, <h3>, <p>, <ul>, <ol>, <li>, <strong> y <em>.',
    '- NO incluyas <h1> (WordPress ya pinta el título), ni <html>, <head>, <body>, ni estilos, ni scripts, ni imágenes.',
    '',
    'SALIDA — responde SOLO con un objeto JSON válido, sin texto antes ni después:',
    '{"title": string, "metaDescription": string, "targetKeyword": string, "imageQuery": string, "bodyHtml": string}',
    '- `title`: máximo 60 caracteres, sin comillas alrededor.',
    '- `metaDescription`: máximo 155 caracteres, que invite a hacer clic.',
    '- `targetKeyword`: la consulta que has elegido, tal cual.',
    '- `imageQuery`: 2 a 4 palabras EN INGLÉS para buscar una foto de banco de imágenes que acompañe al artículo. Describe una escena concreta y fotografiable (personas, objetos, lugares), no conceptos abstractos ni el nombre del negocio. Ej.: "electrician phone call", "dentist patient smiling".',
  ].join('\n');
}

/** Aislada para poder testear JSON malformado o incompleto sin red — mismo
 *  papel que parseLeadClassificationResponse y parseBotReplyResponse. */
export function parseArticleResponse(text: string): ArticleDraft | null {
  const obj = parseJsonObject(text);
  if (obj === null) return null;

  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

  const title = str(obj.title);
  const bodyHtml = str(obj.bodyHtml);
  const targetKeyword = str(obj.targetKeyword);
  const metaDescription = str(obj.metaDescription);
  const imageQuery = str(obj.imageQuery);

  // title y bodyHtml son obligatorios en el contrato del draft (ver la ruta
  // del callback): sin ellos no hay artículo que revisar.
  if (!title || !bodyHtml) return null;

  return {
    title: title.slice(0, MAX_TITLE_CHARS),
    bodyHtml: bodyHtml.slice(0, MAX_BODY_CHARS),
    targetKeyword: (targetKeyword ?? '').slice(0, MAX_KEYWORD_CHARS),
    metaDescription: (metaDescription ?? '').slice(0, MAX_META_CHARS),
    imageQuery: (imageQuery ?? '').slice(0, MAX_IMAGE_QUERY_CHARS),
  };
}

export async function generateArticleDraft(input: GenerateArticleInput): Promise<GenerateArticleResult> {
  const resolved = await resolveActiveAnthropicCredentials();
  if (!resolved) {
    return { ok: true, skipped: true, reason: 'no_api_key' };
  }
  const { apiKey, baseUrl } = resolved;

  const model = process.env.ANTHROPIC_SEO_CONTENT_MODEL ?? resolved.model;

  try {
    const res = await fetchLong(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model,
        // Un artículo de ~1000 palabras en HTML, dentro de un JSON.
        max_tokens: 6000,
        system: buildSystemPrompt(input),
        messages: [
          {
            role: 'user',
            content: `Escribe el artículo para "${input.businessName}". Incluye el audit técnico de su web solo como contexto de qué le falta al sitio, no como tema del artículo: ${JSON.stringify(input.siteAudit ?? null)}`,
          },
          // Prefill: fuerza que la respuesta sea el objeto JSON y no una
          // introducción en prosa. Misma técnica que chatbot-reply-ai.ts,
          // donde se descubrió que hacía falta.
          { role: 'assistant', content: '{' },
        ],
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return { ok: false, error: `anthropic_api_error:${res.status}:${detail.slice(0, 300)}` };
    }
    const json = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const text = json.content?.find((block) => block.type === 'text')?.text?.trim();
    if (!text) {
      return { ok: false, error: 'anthropic_api_empty_response' };
    }
    const parsed = parseArticleResponse(text.startsWith('{') || text.startsWith('```') ? text : `{${text}`);
    if (!parsed) {
      return { ok: false, error: 'anthropic_api_invalid_json' };
    }
    return { ok: true, ...parsed };
  } catch (err) {
    logError('seo_content_ai.generate', err, { route: 'lib/seo-content-ai.ts' }, 'warn');
    return { ok: false, error: err instanceof Error ? err.message : 'unknown error' };
  }
}

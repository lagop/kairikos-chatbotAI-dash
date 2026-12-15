import 'server-only';
import { resolveIntegrationSecret } from './integration-credentials';
import { logError } from './observability';

// =============================================================================
// 15/12/2026 — búsqueda de fotos en Pixabay para la imagen destacada de los
// artículos del SEO (quien la usa es seo-draft-image.ts).
//
// Por qué Pixabay y no otro banco (se miró el 15/12):
//   - Unsplash obliga a enlazar sus fotos desde su servidor (hotlinking),
//     y una imagen destacada de WordPress es un archivo subido a la
//     biblioteca de medios: no encaja.
//   - Pexels tenía parado el alta de claves nuevas.
//   - Pixabay pide justo lo contrario que Unsplash: descargar la foto a tu
//     servidor y no enlazar sus direcciones de forma permanente. Licencia
//     sin atribución obligatoria (la ponemos igual, ver wordpress-publish.ts).
//
// Condiciones de su API que este código respeta:
//   - Las direcciones de imagen que devuelve CADUCAN (24 h). Por eso la
//     foto se descarga al elegirla y se guarda en Postgres, y para cambiar
//     de foto días después se vuelve a pedir por `id` (fetchPixabayImageById).
//   - Hay que guardar las búsquedas 24 h en vez de repetirlas: las
//     candidatas se guardan en el borrador y no se vuelven a buscar solas.
//   - 100 peticiones por minuto: aquí hay una búsqueda por artículo
//     generado y otra por cada cambio a mano del operador.
//   - Hay que decir de dónde salen las imágenes cuando se enseñan
//     resultados: el panel del operador lo pone.
//
// Mismo contrato que las integraciones de IA: nunca lanza. Sin clave
// guardada devuelve `skipped`, y el artículo sigue su camino sin imagen.
// =============================================================================

export const PIXABAY_TOOL_KEY = 'pixabay';

const API_URL = 'https://pixabay.com/api/';
const REQUEST_TIMEOUT_MS = 15_000;
// La API acepta de 3 a 200; con 6 el operador tiene donde elegir sin que
// la tarjeta del borrador se convierta en una galería.
export const CANDIDATES_PER_SEARCH = 6;
const MAX_QUERY_CHARS = 100;
// Una foto destacada se ve a 1200 px de ancho como mucho (og:image incluida);
// por debajo de esto se vería pixelada.
const MIN_WIDTH = 1200;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Lo que se guarda de cada candidata en el borrador. Sin direcciones que
 *  caduquen: `previewUrl` es la miniatura de 150 px de su CDN, estable. */
export interface PixabayCandidate {
  pixabayId: number;
  previewUrl: string;
  pageUrl: string;
  author: string;
  tags: string;
}

/** Una foto recién pedida, con la dirección (temporal) para descargarla. */
export interface PixabayHit extends PixabayCandidate {
  largeImageUrl: string;
}

export type PixabaySearchResult =
  | { ok: true; hits: PixabayHit[] }
  | { ok: true; skipped: true; reason: 'no_api_key' }
  | { ok: false; error: string };

export type PixabayDownloadResult =
  | { ok: true; content: Buffer; contentType: string }
  | { ok: false; error: string };

// Las fotos solo se descargan de los servidores de Pixabay: la dirección
// sale de su respuesta, pero no por eso hay que fiarse de ella a ciegas.
function isPixabayUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'pixabay.com' || url.hostname.endsWith('.pixabay.com'));
  } catch {
    return false;
  }
}

/** Aislada para poder probar respuestas raras sin red. Descarta lo que no
 *  trae lo necesario o apunta fuera de Pixabay. */
export function parsePixabayResponse(json: unknown): PixabayHit[] {
  if (!json || typeof json !== 'object') return [];
  const hits = (json as { hits?: unknown }).hits;
  if (!Array.isArray(hits)) return [];
  const out: PixabayHit[] = [];
  for (const raw of hits) {
    if (!raw || typeof raw !== 'object') continue;
    const h = raw as Record<string, unknown>;
    const id = typeof h.id === 'number' && Number.isInteger(h.id) && h.id > 0 ? h.id : null;
    const previewUrl = typeof h.previewURL === 'string' ? h.previewURL : '';
    const pageUrl = typeof h.pageURL === 'string' ? h.pageURL : '';
    const largeImageUrl = typeof h.largeImageURL === 'string' ? h.largeImageURL : '';
    if (!id || !isPixabayUrl(previewUrl) || !isPixabayUrl(pageUrl) || !isPixabayUrl(largeImageUrl)) continue;
    out.push({
      pixabayId: id,
      previewUrl,
      pageUrl,
      largeImageUrl,
      author: typeof h.user === 'string' && h.user.trim() ? h.user.trim().slice(0, 100) : 'Pixabay',
      tags: typeof h.tags === 'string' ? h.tags.slice(0, 300) : '',
    });
  }
  return out;
}

async function callApi(params: Record<string, string>): Promise<PixabaySearchResult> {
  let apiKey: string | null;
  try {
    apiKey = await resolveIntegrationSecret(PIXABAY_TOOL_KEY);
  } catch (err) {
    logError('pixabay.key_resolve_failed', err, {}, 'warn');
    return { ok: false, error: 'key_resolve_failed' };
  }
  if (!apiKey) return { ok: true, skipped: true, reason: 'no_api_key' };

  const url = new URL(API_URL);
  url.searchParams.set('key', apiKey);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) {
      // Nunca la URL: lleva la clave en la query string.
      const body = await res.text().catch(() => '');
      return { ok: false, error: `pixabay_error:${res.status}:${body.slice(0, 200)}` };
    }
    return { ok: true, hits: parsePixabayResponse(await res.json()) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

/**
 * Fotos horizontales, de al menos 1200 px, con la búsqueda segura puesta.
 * `lang` es el idioma de la búsqueda: Pixabay etiqueta sobre todo en
 * inglés, así que la consulta buena es la `imageQuery` en inglés que
 * propone la IA; la palabra clave en español queda como respaldo.
 */
export async function searchPixabayImages(query: string, lang: 'en' | 'es'): Promise<PixabaySearchResult> {
  const q = query.trim().slice(0, MAX_QUERY_CHARS);
  if (!q) return { ok: true, hits: [] };
  return callApi({
    q,
    lang,
    image_type: 'photo',
    orientation: 'horizontal',
    safesearch: 'true',
    min_width: String(MIN_WIDTH),
    per_page: String(CANDIDATES_PER_SEARCH),
  });
}

/** La misma foto, con direcciones nuevas: las de una búsqueda de hace días ya caducaron. */
export async function fetchPixabayImageById(pixabayId: number): Promise<PixabaySearchResult> {
  return callApi({ id: String(pixabayId) });
}

/**
 * 15/12/2026 — la primera prueba real en producción falló con 429 en las tres
 * descargas, y la misma foto bajaba bien minutos después. Las cabeceras lo
 * explicaron: las descargas buenas eran `cf-cache-status: HIT`. Cuando la foto
 * no está en la caché de Cloudflare la petición llega al servidor de Pixabay,
 * que limita las descargas nuevas (no es el límite de 100/min de la API, que
 * es por clave y se cumplía de sobra). El 429 no traía Retry-After.
 *
 * Por eso se reintenta tras una espera, y por eso searchAndAttachDraftImage
 * no pasa a la siguiente candidata ante un 429: chocaría con el mismo límite.
 * Las esperas caben en los 30 s de la ruta del operador (5 + 15 s más tres
 * descargas, que tardan décimas).
 */
export const DOWNLOAD_RETRY_DELAYS_MS = [5_000, 15_000];

export const RATE_LIMITED_DOWNLOAD_ERROR = 'download_failed:429';

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function downloadPixabayImage(
  largeImageUrl: string,
  options: { retryDelaysMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<PixabayDownloadResult> {
  if (!isPixabayUrl(largeImageUrl)) return { ok: false, error: 'not_a_pixabay_url' };
  const delays = options.retryDelaysMs ?? DOWNLOAD_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  try {
    let res = await fetch(largeImageUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    for (const delay of delays) {
      if (res.status !== 429) break;
      await res.arrayBuffer().catch(() => null);
      await sleep(delay);
      res = await fetch(largeImageUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    }
    if (!res.ok) return { ok: false, error: `download_failed:${res.status}` };
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'image/jpeg' && contentType !== 'image/png' && contentType !== 'image/webp') {
      return { ok: false, error: `unexpected_content_type:${contentType || 'none'}` };
    }
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > MAX_IMAGE_BYTES) return { ok: false, error: 'image_too_large' };
    const content = Buffer.from(await res.arrayBuffer());
    if (content.length === 0) return { ok: false, error: 'empty_image' };
    if (content.length > MAX_IMAGE_BYTES) return { ok: false, error: 'image_too_large' };
    return { ok: true, content, contentType };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

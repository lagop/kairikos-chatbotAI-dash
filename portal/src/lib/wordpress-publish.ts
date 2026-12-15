import 'server-only';
import { decryptWordPressAppPassword, type EncryptedWordPressAppPassword } from './seo';
import { logError } from './observability';
import { safeFetch, BlockedUrlError } from './safe-fetch';
import { sanitizeArticleHtml, toPlainText } from './seo-article-html';

// =============================================================================
// SEO con IA, Fase C — the final publish step. WordPress via REST API is
// the v1 (and only) publish target — see SeoContentDraft's own schema
// comment and the PR that added it for why: SeoProfile already carries
// wordpressUrl/wordpressUsername/wordpressAppPassword from the Fase A
// operator technical setup, cabled explicitly for this. No generic
// multi-CMS publisher is built — there is exactly one real target.
//
// Auth: HTTP Basic (RFC 7617) — `Authorization: Basic
// base64(username:applicationPassword)` — WordPress's own Application
// Passwords feature, not a real user password. Endpoint/field names
// verified against WordPress's own REST API reference
// (developer.wordpress.org/rest-api/reference/posts/#create-a-post,
// fetched Sep 2026): POST /wp-json/wp/v2/posts with
// {title, content, status, excerpt}; response has {id, link}.
//
// UNVERIFIED AGAINST A REAL WORDPRESS SITE — same standing caveat as
// every external integration built this session with no reachable real
// credentials in this environment.
// =============================================================================

interface WordPressCredentials {
  wordpressUrl: string;
  wordpressUsername: string;
  wordpressAppPasswordCiphertext: Buffer;
  wordpressAppPasswordIv: Buffer;
  wordpressAppPasswordTag: Buffer;
}

/** 15/12/2026 — la foto destacada ya descargada (seo-draft-image.ts). */
export interface FeaturedImageToPublish {
  content: Buffer;
  contentType: string;
  author: string;
  pageUrl: string;
  /** El adjunto que ya se subió en un intento anterior que falló después. */
  wordpressMediaId: string | null;
}

interface DraftToPublish {
  title: string;
  bodyHtml: string;
  metaDescription: string | null;
  featuredImage?: FeaturedImageToPublish | null;
}

// `mediaId`: el adjunto subido (o reutilizado) en esta llamada, también
// cuando el post falla después, para que el reintento no lo suba otra vez.
// `imageError`: la foto no se pudo subir y el artículo salió sin ella.
export type PublishResult =
  | { ok: true; postId: string; postUrl: string; mediaId: string | null; imageError?: string }
  | { ok: false; error: string; mediaId: string | null };

/** True only when every field the operator's technical setup fills in
 *  (Fase A) is actually present — publishing is gated on this, content
 *  generation/approval is not (see seo-content-generation.ts's own
 *  comment on why drafting doesn't require WordPress creds). */
type NullablePartial<T> = { [K in keyof T]?: T[K] | null };

export function hasWordPressCredentials(
  profile: NullablePartial<WordPressCredentials> | null | undefined,
): profile is WordPressCredentials {
  return Boolean(
    profile?.wordpressUrl &&
      profile.wordpressUsername &&
      profile.wordpressAppPasswordCiphertext &&
      profile.wordpressAppPasswordIv &&
      profile.wordpressAppPasswordTag,
  );
}

function buildPostsUrl(wordpressUrl: string): string {
  return `${wordpressUrl.replace(/\/$/, '')}/wp-json/wp/v2/posts`;
}

function buildMediaUrl(wordpressUrl: string): string {
  return `${wordpressUrl.replace(/\/$/, '')}/wp-json/wp/v2/media`;
}

const IMAGE_EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Nombre del archivo en la biblioteca de medios: el título sin tildes ni
 *  signos. WordPress lo usa en la dirección de la imagen, que también cuenta
 *  para el SEO de imágenes. */
export function imageFileName(title: string, contentType: string): string {
  const base =
    toPlainText(title)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '') || 'articulo';
  return `${base}.${IMAGE_EXTENSION[contentType] ?? 'jpg'}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * El crédito al pie del artículo. La licencia de Pixabay no lo exige, pero
 * lo agradece y a nosotros no nos cuesta nada. Se añade DESPUÉS de limpiar
 * el HTML del modelo (sanitizeArticleHtml): este trozo lo escribimos
 * nosotros, con el autor y la dirección escapados.
 */
export function buildImageCredit(image: { author: string; pageUrl: string }): string {
  return `<p><em>Foto de <a href="${escapeHtml(image.pageUrl)}">${escapeHtml(image.author)}</a> en <a href="https://pixabay.com/">Pixabay</a>.</em></p>`;
}

/**
 * Sube la foto a la biblioteca de medios (POST /wp/v2/media con el archivo
 * tal cual en el cuerpo y su nombre en Content-Disposition, como documenta
 * la referencia de la API REST) y le pone el título como texto alternativo.
 * El texto alternativo es best-effort: sin él la foto sigue valiendo.
 */
async function uploadFeaturedImage(
  wordpressUrl: string,
  basicAuth: string,
  title: string,
  image: FeaturedImageToPublish,
): Promise<{ ok: true; mediaId: string } | { ok: false; error: string }> {
  try {
    const res = await safeFetch(buildMediaUrl(wordpressUrl), {
      method: 'POST',
      headers: {
        authorization: `Basic ${basicAuth}`,
        'content-type': image.contentType,
        'content-disposition': `attachment; filename="${imageFileName(title, image.contentType)}"`,
      },
      body: image.content,
      timeoutMs: 30_000,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `media_error:${res.status}:${body.slice(0, 200)}` };
    }
    const json = (await res.json()) as { id?: number };
    if (!json.id) return { ok: false, error: 'unexpected_media_response_shape' };
    const mediaId = String(json.id);

    await safeFetch(`${buildMediaUrl(wordpressUrl)}/${mediaId}`, {
      method: 'POST',
      headers: { authorization: `Basic ${basicAuth}`, 'content-type': 'application/json' },
      body: JSON.stringify({ alt_text: toPlainText(title) }),
    }).catch((err) => {
      logError('wordpress_publish.media_alt_failed', err, { url: buildMediaUrl(wordpressUrl) }, 'warn');
    });

    return { ok: true, mediaId };
  } catch (err) {
    if (err instanceof BlockedUrlError) return { ok: false, error: 'wordpress_url_not_allowed' };
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error' };
  }
}

export async function publishDraftToWordPress(
  profile: WordPressCredentials,
  draft: DraftToPublish,
): Promise<PublishResult> {
  let appPassword: string;
  try {
    appPassword = decryptWordPressAppPassword({
      ciphertext: profile.wordpressAppPasswordCiphertext,
      iv: profile.wordpressAppPasswordIv,
      tag: profile.wordpressAppPasswordTag,
    } satisfies EncryptedWordPressAppPassword);
  } catch (err) {
    logError('wordpress_publish.decrypt_failed', err, { url: buildPostsUrl(profile.wordpressUrl) });
    return { ok: false, error: 'credential_decrypt_failed', mediaId: draft.featuredImage?.wordpressMediaId ?? null };
  }

  const basicAuth = Buffer.from(`${profile.wordpressUsername}:${appPassword}`).toString('base64');

  // La foto va antes que el post porque el post la cita por id. Si no se
  // puede subir, el artículo sale igual, sin foto y sin crédito: una imagen
  // no vale un artículo sin publicar.
  let mediaId: string | null = draft.featuredImage?.wordpressMediaId ?? null;
  let imageError: string | undefined;
  if (draft.featuredImage && !mediaId) {
    const upload = await uploadFeaturedImage(profile.wordpressUrl, basicAuth, draft.title, draft.featuredImage);
    if (upload.ok) {
      mediaId = upload.mediaId;
    } else {
      imageError = upload.error;
      logError('wordpress_publish.media_upload_failed', new Error(upload.error), { url: buildMediaUrl(profile.wordpressUrl) }, 'warn');
    }
  }
  const content =
    sanitizeArticleHtml(draft.bodyHtml) + (mediaId && draft.featuredImage ? `\n${buildImageCredit(draft.featuredImage)}` : '');

  try {
    // wordpressUrl la escribe el cliente (a mano o en el callback de
    // conexión) y el error de abajo devuelve 300 bytes de la respuesta: sin
    // safeFetch, apuntarla a un servicio interno servía para leerlo.
    const res = await safeFetch(buildPostsUrl(profile.wordpressUrl), {
      method: 'POST',
      headers: { authorization: `Basic ${basicAuth}`, 'content-type': 'application/json' },
      // Limpio aquí, en el único punto de salida — ver seo-article-html.ts.
      body: JSON.stringify({
        title: toPlainText(draft.title),
        content,
        status: 'publish',
        ...(draft.metaDescription ? { excerpt: toPlainText(draft.metaDescription) } : {}),
        ...(mediaId ? { featured_media: Number(mediaId) } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `wordpress_error:${res.status}:${body.slice(0, 300)}`, mediaId };
    }
    const json = (await res.json()) as { id?: number; link?: string };
    if (!json.id || !json.link) {
      return { ok: false, error: 'unexpected_response_shape', mediaId };
    }
    return { ok: true, postId: String(json.id), postUrl: json.link, mediaId, ...(imageError ? { imageError } : {}) };
  } catch (err) {
    if (err instanceof BlockedUrlError) return { ok: false, error: 'wordpress_url_not_allowed', mediaId };
    logError('wordpress_publish.request_failed', err, { url: buildPostsUrl(profile.wordpressUrl) }, 'warn');
    return { ok: false, error: err instanceof Error ? err.message : 'unknown_error', mediaId };
  }
}

import 'server-only';
import { Prisma, type PrismaClient } from '@prisma/client';
import { encryptBuffer, decryptBuffer, parseHexKey } from './operator-crypto';
import { logError } from './observability';
import { buildDesignedWebsiteFiles, buildWebsiteFiles, type WebsiteFile } from './website-build';
import { resolveWebsiteIntegrations } from './website-integrations';
import type { WebDraftCopy } from './web-draft-ai';
import { legalDataMissing, parseSiteContent } from './site-content';
import { SITE_TEMPLATE_BASE } from './site-template-base';
import type { SiteTemplatePart, SiteTemplateSource } from './site-template';
import { parseTemplateStyle } from './site-style';
import { referencedImageFiles } from './site-uploads';
import { portalBaseUrl } from './portal-base-url';

// =============================================================================
// Producto Web, Fase 1 — publicar el sitio de un cliente por SFTP en SU
// alojamiento.
//
// SOLO SFTP. El FTP de toda la vida manda usuario y contraseña en texto plano
// por la red, y lo que se guarda aquí es la llave del sitio de un cliente: la
// misma credencial que permitiría desfigurarle la web. Si un cliente solo
// tiene FTP, la respuesta es que pida SFTP a su alojamiento (lo tienen todos
// los que valen algo) o que lo alojemos nosotros.
//
// La credencial se cifra con SU PROPIA clave
// (WEBSITE_PUBLISH_CREDENTIAL_ENCRYPTION_KEY), como manda el repo: una clase
// de secreto, una clave. Y en la auditoría van host, usuario y
// hasPassword: true — jamás la contraseña ni su ciphertext.
//
// Publicar es idempotente: sube los mismos archivos encima. No borra el
// directorio remoto ANTES de subir, a propósito: si la conexión se corta a
// medio camino, el cliente se queda con su web anterior en vez de con un
// directorio vacío. El coste es que un archivo que dejó de generarse
// sobrevive; hoy solo generamos dos, así que no compensa el riesgo.
// (27/10/2026: con las webs de varias páginas una página quitada seguiría en
// su servidor. En nuestro alojamiento ya se limpia — storeHostedFiles —; por
// SFTP queda para la entrega 5, la de varias páginas.)
// =============================================================================

const ENV_KEY = 'WEBSITE_PUBLISH_CREDENTIAL_ENCRYPTION_KEY';

function encryptionKey(): Buffer {
  return parseHexKey(ENV_KEY, process.env[ENV_KEY]);
}

export interface PublishCredentialInput {
  host: string;
  port?: number;
  username: string;
  password: string;
  remotePath: string;
}

export type PublishResult =
  | { ok: true; filesUploaded: number; version: number; url: string | null }
  | { ok: false; error: string };

/** La URL pública de un sitio alojado por nosotros. El dominio propio manda
 *  cuando está configurado; si no, la dirección provisional con su slug, que
 *  es la que permite enseñar la web el mismo día sin esperar a un DNS. */
export function hostedWebsiteUrl(
  site: { slug: string | null; customDomain: string | null },
  portalOrigin: string,
): string | null {
  if (site.customDomain) return `https://${site.customDomain}`;
  return site.slug ? `${portalOrigin.replace(/\/+$/, '')}/sitios/${site.slug}` : null;
}

/** Un slug legible a partir del nombre del negocio. No es SEO: es para que
 *  el operador reconozca la dirección provisional de un vistazo. */
export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Un host publicable. Mismo criterio que safePublicUrl en la ruta de
 *  sugerencias: el servidor va a conectarse a donde diga esto, y un host
 *  interno convertiría esta función en una puerta a la red privada de la
 *  VPS. No vale localhost, ni IP privada, ni nombre sin punto. */
export function isPublishableHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  if (!value || !value.includes('.')) return false;
  if (value === 'localhost' || value.endsWith('.local') || value.endsWith('.internal')) return false;
  if (/^127\./.test(value) || /^10\./.test(value) || /^192\.168\./.test(value)) return false;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(value)) return false;
  if (value === '169.254.169.254' || value.startsWith('169.254.')) return false;
  if (value === '0.0.0.0' || value === '::1') return false;
  return true;
}

/** Normaliza el directorio remoto: sin barra final, con barra inicial. Un
 *  remotePath vacío publicaría en el directorio de entrada del usuario, que
 *  casi nunca es el de la web. */
export function normalizeRemotePath(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '/';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export async function savePublishCredential(
  prisma: PrismaClient,
  websiteId: string,
  input: PublishCredentialInput,
): Promise<{ ok: true } | { ok: false; error: 'invalid_host' }> {
  if (!isPublishableHost(input.host)) return { ok: false, error: 'invalid_host' };

  const { ciphertext, iv, tag } = encryptBuffer(input.password, encryptionKey());
  const data = {
    host: input.host.trim(),
    port: input.port ?? 22,
    username: input.username.trim(),
    remotePath: normalizeRemotePath(input.remotePath),
    passwordCiphertext: ciphertext,
    passwordIv: iv,
    passwordTag: tag,
    savedAt: new Date(),
  };
  await prisma.websitePublishCredential.upsert({
    where: { websiteId },
    create: { websiteId, ...data },
    update: data,
  });
  return { ok: true };
}

/** Tope de la conexión, contado por nosotros y no por ssh2.
 *
 *  `readyTimeout` de ssh2 NO sirve para esto y lo descubrimos probando
 *  contra un servidor real el 24/09/2026: solo empieza a contar cuando el
 *  socket TCP ya está abierto, porque mide el saludo SSH. Si al otro lado no
 *  hay nadie escuchando —un host mal tecleado, un puerto cerrado, un
 *  cortafuegos que descarta el SYN en silencio— el socket se queda
 *  reintentando lo que decida el sistema operativo, que en Linux son más de
 *  dos minutos. La prueba real se colgó 60 segundos enteros con
 *  `readyTimeout: 20000` puesto.
 *
 *  Y el host lo escribe un cliente en un formulario, así que "mal tecleado"
 *  no es el caso raro: es el caso normal. */
export const SFTP_CONNECT_TIMEOUT_MS = 20000;

/** Tope de cada subida. Dos archivos pequeños no tardan esto ni de lejos; el
 *  tope existe para el socket medio muerto, que no da error ni avanza. */
export const SFTP_PUT_TIMEOUT_MS = 60000;

/**
 * Corta una promesa que puede no terminar nunca. Pura y exportada para
 * poder probarla sin red, que es justo lo que no se podía hacer con el
 * timeout que traía ssh2.
 *
 * No cancela nada —no se puede cancelar una promesa— solo deja de
 * esperarla. Quien la use tiene que cerrar el recurso por su cuenta; aquí lo
 * hace el `finally` de uploadFilesOverSftp.
 */
export function withDeadline<T>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Sube los archivos por SFTP. Separada de publishWebsite para poder probar
 * todo lo demás —construcción, credenciales, auditoría— sin un servidor
 * SFTP delante: esta función es la única que toca la red.
 *
 * Probada contra un servidor real el 24/09/2026 (ver
 * `tests/real/sftp-publish.test.ts`): sube, crea el subdirectorio que no
 * existe y sobreescribe en la segunda publicación. De esa prueba salió el
 * tope de conexión de aquí arriba.
 */
export async function uploadFilesOverSftp(
  credential: { host: string; port: number; username: string; password: string; remotePath: string },
  files: WebsiteFile[],
): Promise<{ ok: true; filesUploaded: number } | { ok: false; error: string }> {
  const { default: SftpClient } = await import('ssh2-sftp-client');
  const client = new SftpClient();
  try {
    await withDeadline(
      client.connect({
        host: credential.host,
        port: credential.port,
        username: credential.username,
        password: credential.password,
        // Se queda puesto: cubre el otro caso, el del servidor que acepta la
        // conexión y luego no saluda.
        readyTimeout: SFTP_CONNECT_TIMEOUT_MS,
      }),
      SFTP_CONNECT_TIMEOUT_MS,
      'sftp_connect_timeout',
    );

    for (const file of files) {
      const remote = `${credential.remotePath}/${file.path}`.replace(/\/{2,}/g, '/');
      const dir = remote.slice(0, remote.lastIndexOf('/'));
      // mkdir recursivo antes de cada archivo: 'assets/' no existe la primera
      // vez y ssh2-sftp-client no lo crea solo.
      if (dir && dir !== credential.remotePath) {
        const exists = await client.exists(dir);
        if (!exists) await client.mkdir(dir, true);
      }
      await withDeadline(client.put(file.content, remote), SFTP_PUT_TIMEOUT_MS, 'sftp_put_timeout');

      // La prueba contra un servidor real dejó los archivos en 666:
      // cualquiera con una cuenta en ese alojamiento compartido podría
      // reescribir el index.html del cliente. Quien manda es el umask de la
      // sesión SFTP, que no controlamos, y el `mode` de `put` no lo pisa
      // (probado: sigue saliendo 666 incluso creando el archivo de cero).
      // Así que se corrige después, con un chmod explícito.
      //
      // Y se ignora si falla: hay alojamientos que no dejan cambiar
      // permisos, y perder una publicación que ya ha subido bien por no
      // poder ajustar un modo sería cambiar un problema pequeño por uno
      // grande.
      await withDeadline(client.chmod(remote, 0o644), SFTP_PUT_TIMEOUT_MS, 'sftp_chmod_timeout').catch(
        () => undefined,
      );
    }

    return { ok: true, filesUploaded: files.length };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'sftp_error' };
  } finally {
    // end() puede lanzar si la conexión ya murió; que eso no tape el error
    // real de arriba. Y lleva su propio tope: cerrar una conexión que nunca
    // llegó a abrirse es otra forma de colgarse aquí mismo, en el finally,
    // donde ya no hay nada que devuelva el error.
    await withDeadline(client.end(), 5000, 'sftp_end_timeout').catch(() => undefined);
  }
}

type WebsiteForBuild = {
  id: string;
  clientId: string;
  formToken: string;
  businessName: string;
  primaryType: string | null;
  themeKey: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  copy: unknown;
  content: unknown;
  templateId: string | null;
  publishTarget: string;
  slug: string | null;
  customDomain: string | null;
};

/**
 * Entrega 5 — la dirección pública de la web, con barra final, para el mapa
 * del sitio, las canónicas y lo demás que Google quiere en absoluto.
 *
 * - En nuestro alojamiento: su dominio propio o, mientras no lo tenga, la
 *   dirección provisional /sitios/<slug>.
 * - En su servidor: la que haya escrito él en el editor (content.urlPublica).
 *   No hay otra forma de saberla: el SFTP dice dónde subir, no dónde se ve.
 * Sin ninguna, null: la web sale sin esas etiquetas, que es mejor que con
 * una dirección inventada.
 */
export function publicSiteUrl(
  website: Pick<WebsiteForBuild, 'publishTarget' | 'slug' | 'customDomain'>,
  urlPublica: string,
  portalOrigin: string,
): string | null {
  const withSlash = (u: string) => (u.endsWith('/') ? u : `${u}/`);
  if (website.publishTarget === 'kairikos') {
    const hosted = hostedWebsiteUrl(website, portalOrigin);
    return hosted ? withSlash(hosted) : null;
  }
  return urlPublica ? withSlash(urlPublica) : null;
}

export type BuildFilesResult = { ok: true; files: WebsiteFile[] } | { ok: false; error: string };

/**
 * Los archivos de un sitio, por el camino que le toque. La usan publicar y la
 * vista previa del operador: una vista previa que no sea exactamente lo que
 * se sube da confianza falsa.
 *
 * Webs con IA (27/10/2026): con `content` (v2) se pinta con su plantilla de
 * diseño, o con la base si no tiene; sin `content`, como siempre, desde
 * `copy` + `themeKey`. Nunca lanza.
 */
export async function buildFilesForWebsite(
  prisma: PrismaClient,
  website: WebsiteForBuild,
  // 29/10/2026 — edicion: para la vista previa del editor, que pinta el
  // contenido SIN GUARDAR (website.content llega ya sustituido) y no necesita
  // las imágenes subidas en el resultado (se piden aparte, por la vista
  // previa de siempre).
  options: { portalOrigin: string; now: Date; edicion?: boolean },
): Promise<BuildFilesResult> {
  const integrations = await resolveWebsiteIntegrations(prisma, website.clientId, options.now);
  try {
    if (website.content == null) {
      return {
        ok: true,
        files: await buildWebsiteFiles({
          integrations,
          formToken: website.formToken,
          // El dominio del portal sale de la variable pública que ya usan los
          // correos: codificarlo aquí dejaría el formulario mudo el día que
          // cambie, y nadie se enteraría hasta que un cliente se quejara.
          portalOrigin: options.portalOrigin,
          businessName: website.businessName,
          primaryType: website.primaryType,
          themeKey: website.themeKey,
          phone: website.phone,
          address: website.address,
          city: website.city,
          copy: website.copy as WebDraftCopy,
          generatedAt: options.now,
        }),
      };
    }
    const parsed = parseSiteContent(website.content);
    if (!parsed.ok) {
      logError('website_publish.invalid_content', new Error('invalid_site_content'), { websiteId: website.id, issues: parsed.issues.slice(0, 5) }, 'warn');
      return { ok: false, error: 'invalid_content' };
    }
    let template: SiteTemplateSource = SITE_TEMPLATE_BASE;
    if (website.templateId) {
      const row = await prisma.siteTemplate.findUnique({ where: { id: website.templateId }, select: { marco: true, secciones: true, estilo: true } });
      if (!row) return { ok: false, error: 'template_not_found' };
      template = { marco: row.marco, secciones: row.secciones as Partial<Record<SiteTemplatePart, string>>, estilo: parseTemplateStyle(row.estilo) };
    }
    return {
      ok: true,
      files: await buildDesignedWebsiteFiles({
        template,
        content: parsed.content,
        formToken: website.formToken,
        portalOrigin: options.portalOrigin,
        businessName: website.businessName,
        primaryType: website.primaryType,
        themeKey: website.themeKey,
        phone: website.phone,
        address: website.address,
        integrations,
        now: options.now,
        siteUrl: publicSiteUrl(website, parsed.content.urlPublica, options.portalOrigin),
        sinBarraFinal: website.publishTarget === 'kairikos',
        uploads: options.edicion ? [] : await referencedImageFiles(prisma, website.id, parsed.content),
        edicion: options.edicion,
      }),
    };
  } catch (err) {
    logError('website_publish.build_failed', err, { websiteId: website.id }, 'warn');
    return { ok: false, error: 'build_failed' };
  }
}

/** Rutas de datos de ejemplo que quedan sin confirmar. Una web con datos
 *  inventados no se publica: en el borrador enseñan posibilidades; en su web
 *  serían publicidad engañosa con su nombre. */
export function pendingExampleData(content: unknown): string[] {
  if (content == null) return [];
  const parsed = parseSiteContent(content);
  return parsed.ok ? parsed.content.ejemplos : [];
}

/** Los datos del titular que faltan para escribir las páginas legales. Solo
 *  aplica a las webs con contenido v2: las de antes no generan esas páginas. */
export function pendingLegalData(content: unknown): string[] {
  if (content == null) return [];
  const parsed = parseSiteContent(content);
  return parsed.ok ? legalDataMissing(parsed.content.legal) : [];
}

/**
 * Publica el sitio: genera los archivos, los sube y deja constancia. Nunca
 * lanza — el resultado dice qué pasó, y el error queda también en la fila
 * (lastPublishError) para que el operador lo vea sin bucear en los logs.
 */
export async function publishWebsite(
  prisma: PrismaClient,
  websiteId: string,
  actor: { type: 'operator' | 'client' | 'system'; operatorId?: string | null; email?: string | null },
  now: Date = new Date(),
): Promise<PublishResult> {
  const website = await prisma.clientWebsite.findUnique({
    where: { id: websiteId },
    include: { credential: true },
  });
  if (!website) return { ok: false, error: 'website_not_found' };

  const hosted = website.publishTarget === 'kairikos';
  // La credencial solo hace falta cuando el sitio vive en el servidor del
  // cliente. Con alojamiento propio no hay nada que pedirle.
  if (!hosted && !website.credential) return { ok: false, error: 'credential_missing' };

  // Webs con IA (27/10/2026): con datos de ejemplo sin confirmar no se
  // publica. Se comprueba antes de construir nada ni tocar el servidor.
  if (pendingExampleData(website.content).length > 0) return { ok: false, error: 'example_data_pending' };
  // Entrega 4: una web publicada lleva aviso legal y privacidad (LSSI y
  // RGPD), y sin los datos del titular no hay con qué escribirlos.
  if (pendingLegalData(website.content).length > 0) return { ok: false, error: 'legal_data_missing' };

  const portalOrigin = portalBaseUrl();
  const built = await buildFilesForWebsite(prisma, website, { portalOrigin, now });
  if (!built.ok) return { ok: false, error: built.error };
  const files = built.files;

  // DOS DESTINOS, mismo resto. En el del cliente se sube por SFTP; en el
  // nuestro, los archivos se guardan y los sirve /sitios/[slug]. Construir,
  // versionar y auditar es idéntico en los dos, que es justo lo que permite
  // cambiar de alojamiento sin rehacer el producto.
  let uploaded: { ok: true; filesUploaded: number } | { ok: false; error: string };
  if (hosted) {
    uploaded = await storeHostedFiles(prisma, website.id, files, now);
  } else {
    const credential = website.credential;
    if (!credential) return { ok: false, error: 'credential_missing' };
    const password = decryptBuffer(
      {
        ciphertext: credential.passwordCiphertext,
        iv: credential.passwordIv,
        tag: credential.passwordTag,
      },
      encryptionKey(),
    );
    uploaded = await uploadFilesOverSftp(
      {
        host: credential.host,
        port: credential.port,
        username: credential.username,
        password,
        remotePath: credential.remotePath,
      },
      files,
    );
  }

  // La versión se numera SOLO cuando la publicación salió bien: una versión
  // que nunca llegó a verse no sirve para volver atrás, y dejaría huecos en
  // la numeración que el operador tendría que explicarse.
  let version = 0;
  if (uploaded.ok) {
    const last = await prisma.clientWebsiteRelease.findFirst({
      where: { websiteId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    version = (last?.version ?? 0) + 1;
  }

  await prisma.$transaction(async (tx) => {
    await tx.clientWebsite.update({
      where: { id: websiteId },
      data: uploaded.ok
        ? { status: 'published', lastPublishedAt: now, lastPublishError: null }
        : { lastPublishError: uploaded.error.slice(0, 500) },
    });
    if (uploaded.ok) {
      await tx.clientWebsiteRelease.create({
        data: {
          websiteId,
          version,
          // El contenido, no los archivos: el HTML se reconstruye igual desde
          // aquí, y guardar el binario de cada publicación multiplicaría la
          // base de datos por nada.
          copy: website.copy as unknown as object,
          themeKey: website.themeKey,
          content: (website.content ?? undefined) as Prisma.InputJsonValue | undefined,
          templateId: website.templateId,
          publishedAt: now,
          actorType: actor.type,
        },
      });
    }
    await tx.clientWebsiteAudit.create({
      data: {
        websiteId,
        clientId: website.clientId,
        tenantId: website.tenantId,
        action: uploaded.ok ? 'published' : 'publish_failed',
        // Metadatos, nunca la credencial. Host y ruta sí: sirven para saber
        // dónde se publicó sin poder entrar a ningún sitio con ellos.
        after: {
          target: website.publishTarget,
          host: website.credential?.host ?? null,
          remotePath: website.credential?.remotePath ?? null,
          version: uploaded.ok ? version : null,
          files: files.map((f) => f.path),
          error: uploaded.ok ? null : uploaded.error.slice(0, 500),
        },
        actorType: actor.type,
        actorOperatorId: actor.operatorId ?? null,
        actorEmail: actor.email ?? null,
      },
    });
  });

  if (!uploaded.ok) {
    logError('website_publish.upload_failed', new Error(uploaded.error), { websiteId }, 'warn');
    return { ok: false, error: uploaded.error };
  }

  return {
    ok: true,
    filesUploaded: uploaded.filesUploaded,
    version,
    url: hosted ? hostedWebsiteUrl(website, portalOrigin) : null,
  };
}

/**
 * Guarda los archivos del sitio para servirlos desde nuestra infraestructura.
 *
 * Van a la base de datos y no a disco a propósito: el contenedor se recrea en
 * cada despliegue —así que un archivo escrito dentro se pierde— y un volumen
 * más es una cosa más que respaldar y que se puede olvidar. Son dos archivos
 * por sitio, unos 300 KB.
 *
 * Nunca borra antes de escribir, igual que la subida por SFTP: si algo falla
 * a medias, el sitio sigue sirviendo lo anterior en lugar de quedarse vacío.
 */
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  // Las tipografías que viajan con la web (site-fonts.ts).
  woff2: 'font/woff2',
};

export function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[filePath.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

export async function storeHostedFiles(
  prisma: PrismaClient,
  websiteId: string,
  files: WebsiteFile[],
  now: Date = new Date(),
): Promise<{ ok: true; filesUploaded: number } | { ok: false; error: string }> {
  try {
    for (const file of files) {
      const contentType = contentTypeFor(file.path);
      await prisma.clientWebsiteFile.upsert({
        where: { websiteId_path: { websiteId, path: file.path } },
        create: { websiteId, path: file.path, contentType, content: file.content, updatedAt: now },
        update: { contentType, content: file.content, updatedAt: now },
      });
    }
    // Webs con IA (27/10/2026): con varias páginas, una página que el cliente
    // quita tiene que dejar de servirse. Se borra DESPUÉS de escribir todo lo
    // nuevo, así que un fallo a medias sigue sin dejar el sitio vacío.
    await prisma.clientWebsiteFile.deleteMany({
      where: { websiteId, path: { notIn: files.map((f) => f.path) } },
    });
    return { ok: true, filesUploaded: files.length };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'store_error' };
  }
}

/**
 * Vuelve a una versión anterior: restaura su contenido en la fila viva y
 * publica otra vez.
 *
 * No "deshace" nada ni toca versiones antiguas — la vuelta atrás genera una
 * versión NUEVA con el contenido viejo. Así el historial sigue siendo la
 * lista de lo que estuvo publicado y en qué orden, que es lo que hace falta
 * cuando hay que explicar qué pasó.
 */
export async function rollbackWebsite(
  prisma: PrismaClient,
  websiteId: string,
  targetVersion: number,
  actor: { type: 'operator' | 'client' | 'system'; operatorId?: string | null; email?: string | null },
  now: Date = new Date(),
): Promise<PublishResult> {
  const release = await prisma.clientWebsiteRelease.findFirst({
    where: { websiteId, version: targetVersion },
  });
  if (!release) return { ok: false, error: 'release_not_found' };

  await prisma.clientWebsite.update({
    where: { id: websiteId },
    // El contenido v2 y la plantilla vuelven con la versión. Una versión
    // anterior a las webs con IA no los tiene: la web vuelve a salir de copy.
    data: {
      copy: release.copy as unknown as object,
      themeKey: release.themeKey,
      content: release.content == null ? Prisma.DbNull : (release.content as Prisma.InputJsonValue),
      templateId: release.templateId,
    },
  });
  return publishWebsite(prisma, websiteId, actor, now);
}

# SEO con IA: conectar Search Console y Google Analytics en producción

Pasos del propietario para que un cliente de SEO (199 €/mes) pueda pulsar
«Conectar Search Console» y «Conectar Google Analytics» en `/portal/seo`.

Estado comprobado el 30/11/2026 en producción, solo leyendo:

- En `IntegrationCredential` no hay `google_seo` ni `google_ga4`.
- En el contenedor `kairikos-portal-app` están vacías `GOOGLE_SEO_OAUTH_*`,
  `GOOGLE_SEO_TOKEN_ENCRYPTION_KEY`, `GOOGLE_GA4_OAUTH_*` y
  `GOOGLE_GA4_TOKEN_ENCRYPTION_KEY`.
- `isSearchConsoleOAuthConfigured()` (`portal/src/lib/google-search-console.ts`)
  e `isAnalyticsOAuthConfigured()` (`portal/src/lib/google-analytics.ts`)
  exigen el par OAuth (de la BD o del entorno) **y** la clave de cifrado, que
  solo puede venir del entorno. Sin las dos cosas el botón no funciona.

## Qué hace falta y dónde vive

| Pieza | Dónde | Por qué ahí |
| --- | --- | --- |
| `GOOGLE_SEO_TOKEN_ENCRYPTION_KEY` | Secreto de GitHub → `deploy.yml` → `.env` de la VPS | Cifra los refresh tokens de Search Console de cada cliente. |
| `GOOGLE_GA4_TOKEN_ENCRYPTION_KEY` | Secreto de GitHub → `deploy.yml` → `.env` de la VPS | Lo mismo para Analytics. Clave **distinta** de la anterior. |
| Par OAuth de Search Console | `/admin/portal/settings/integrations` → «Google Search Console (SEO)» (`google_seo`) | Se guarda cifrado en Postgres; no hace falta tocar el entorno. |
| Par OAuth de Analytics | `/admin/portal/settings/integrations` → «Google Analytics (GA4, SEO)» (`google_ga4`) | Igual. |
| URI de redirección | Nada que configurar en el portal | Se derivan de `NEXT_PUBLIC_PORTAL_URL` (ver abajo). |

`deploy.yml` reescribe el `.env` de la VPS entero en cada despliegue: una
clave puesta a mano en la VPS se pierde en el siguiente. Por eso las dos
claves van como secretos de GitHub. `docker-compose.yml` ya las pasa al
servicio `app`, y `portal/tests/unit/deploy-env-wiring.test.ts` comprueba que
siguen cableadas en los tres sitios.

### URI de redirección

No hay que definir `GOOGLE_SEO_OAUTH_REDIRECT_URI` ni
`GOOGLE_GA4_OAUTH_REDIRECT_URI`. Si están vacías (así se quedan, porque
`deploy.yml` no las escribe), el portal usa:

- Search Console: `${NEXT_PUBLIC_PORTAL_URL}/api/portal/seo/oauth/callback`
- Analytics: `${NEXT_PUBLIC_PORTAL_URL}/api/portal/seo/analytics/oauth/callback`

`NEXT_PUBLIC_PORTAL_URL` llega por `vars.NEXT_PUBLIC_PORTAL_URL` y se lee en
tiempo de ejecución (la imagen se construye sin ella). Con el dominio de hoy
quedan así, y son las que hay que registrar en Google Cloud **exactamente**,
sin barra final:

- `https://portal.kairikos.cloud/api/portal/seo/oauth/callback`
- `https://portal.kairikos.cloud/api/portal/seo/analytics/oauth/callback`

Si algún día cambia el dominio del portal, hay que añadir las nuevas URI en
los dos clientes OAuth antes de cambiar la variable.

## Pasos

### 1. Generar las dos claves

Dos claves distintas, de 32 bytes en hexadecimal (64 caracteres). En una
terminal con OpenSSL (Git Bash vale):

```sh
openssl rand -hex 32   # para GOOGLE_SEO_TOKEN_ENCRYPTION_KEY
openssl rand -hex 32   # para GOOGLE_GA4_TOKEN_ENCRYPTION_KEY
```

Guarda cada una en el gestor de contraseñas con su nombre exacto, antes de
nada más. No las pegues en tickets, chats ni commits.

**No se rotan.** Una vez haya clientes conectados, cambiar una clave deja
ilegibles sus refresh tokens y todos tendrían que volver a conectar. Si se
pierde, el único arreglo es ese: clave nueva y reconexión de todos.

### 2. Guardarlas como secretos de GitHub

En `lagop/kairikos-chatbotAI-dash` → Settings → Secrets and variables →
Actions → **Secrets** (no Variables: un secreto como variable sale en el log
del workflow):

- `GOOGLE_SEO_TOKEN_ENCRYPTION_KEY`
- `GOOGLE_GA4_TOKEN_ENCRYPTION_KEY`

O con la CLI, que pide el valor sin dejarlo en el historial:

```sh
gh secret set GOOGLE_SEO_TOKEN_ENCRYPTION_KEY -R lagop/kairikos-chatbotAI-dash
gh secret set GOOGLE_GA4_TOKEN_ENCRYPTION_KEY -R lagop/kairikos-chatbotAI-dash
```

Hazlo **antes** de fusionar el PR que las añade a `deploy.yml`: si el
despliegue corre sin los secretos, las variables llegan vacías y todo sigue
igual que hoy (no rompe nada, pero tampoco arregla nada).

### 3. Crear los clientes OAuth en Google Cloud

Proyecto **«Kairikos Chatbots»** (el mismo de Google Business).

1. **APIs y servicios → Biblioteca**, habilitar:
   - Google Search Console API
   - Site Verification API (el portal la usa para verificar y dar de alta en
     Search Console las webs que hace Kairikos, `google-site-verification.ts`)
   - Google Analytics Admin API (lista las propiedades GA4 del cliente)
   - Google Analytics Data API (lee los informes)
2. **Pantalla de consentimiento OAuth → Acceso a los datos**, añadir los
   permisos que pide el portal:
   - `https://www.googleapis.com/auth/webmasters.readonly`
   - `https://www.googleapis.com/auth/webmasters`
   - `https://www.googleapis.com/auth/siteverification`
   - `https://www.googleapis.com/auth/analytics.readonly`
3. **Credenciales → Crear credenciales → ID de cliente de OAuth**, tipo
   «Aplicación web», dos veces (un cliente por integración, como con Google
   Business):
   - «Kairikos - Search Console (SEO)», URI de redirección autorizada:
     `https://portal.kairikos.cloud/api/portal/seo/oauth/callback`
   - «Kairikos - Google Analytics (SEO)», URI de redirección autorizada:
     `https://portal.kairikos.cloud/api/portal/seo/analytics/oauth/callback`

   No hacen falta orígenes de JavaScript: el intercambio del código es en el
   servidor. Copia cada par (ID de cliente y secreto) directamente al paso 4 o
   al gestor de contraseñas.

**Modo «Prueba» de la pantalla de consentimiento.** Hoy está en «Prueba» con
un usuario. Mientras siga así:

- Solo pueden conectar las cuentas de Google añadidas como usuarios de
  prueba (máximo 100). Un cliente real fuera de la lista ve un error de
  Google al pulsar «Conectar».
- Google caduca los refresh tokens a los 7 días: la conexión se cae sola y
  hay que volver a conectar.

Para vender a clientes reales hay que pasar la app a «En producción». Los
cuatro permisos de arriba son sensibles, así que Google pide verificar la
app (dominio verificado, política de privacidad, vídeo del flujo) y tarda
días o semanas. Para la primera prueba interna basta con añadir la cuenta de
Google que vaya a conectar como usuario de prueba.

### 4. Pegar los pares en el portal

Con sesión de operador, en `https://portal.kairikos.cloud/admin/portal/settings/integrations`:

- Tarjeta «Google Search Console (SEO)» (`google-seo`): ID de cliente y
  secreto del primer cliente OAuth.
- Tarjeta «Google Analytics (GA4, SEO)» (`google-ga4`): los del segundo.

Se guardan cifrados con `INTEGRATION_CREDENTIAL_ENCRYPTION_KEY`, que ya está
en producción. El orden respecto a los pasos 2 y 5 da igual: el botón del
cliente se activa cuando están el par **y** la clave.

### 5. Desplegar

Fusionar el PR que añade las dos claves a `deploy.yml` (con los secretos ya
creados). Después del despliegue, comprobar sin mostrar valores:

```sh
docker exec kairikos-portal-app sh -c 'for v in GOOGLE_SEO_TOKEN_ENCRYPTION_KEY GOOGLE_GA4_TOKEN_ENCRYPTION_KEY; do printf "%s: " "$v"; eval "printf %s \"\$$v\"" | wc -c; done'
```

Las dos tienen que dar `64`.

### 6. Probar con una cuenta de prueba

Con un cliente que tenga SEO activo y una cuenta de Google que sea usuario de
prueba y tenga acceso a una propiedad de Search Console y a una de GA4:

1. `/portal/seo` → «Conectar Search Console» → consentimiento → vuelve al
   portal con la propiedad conectada.
2. «Conectar Google Analytics» → consentimiento → elegir la propiedad GA4.
3. En la BD, una fila en `GoogleSeoConnection` y otra en
   `GoogleAnalyticsConnection` para ese cliente.

Es la primera vez que este código habla con un cliente OAuth real (los dos
módulos lo avisan en su cabecera), así que conviene hacer esta prueba antes
de vender el producto.

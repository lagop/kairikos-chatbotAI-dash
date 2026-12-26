# Citas en el calendario del negocio desde el chatbot

> **Estado: fases 0, A, B y C en producción desde el 4 de diciembre de 2026**
> (#463 y #469). Probado de verdad contra Google el 5 de diciembre, y la agenda
> está encendida en el chatbot de kairikos.com en modo solicitud. **Falta:** que
> Google verifique la app (hasta entonces, quien conecta ve un aviso de
> aplicación sin verificar), la app de Microsoft (sin ella nadie puede conectar
> Outlook) y probar contra tráfico real el modo directa y los avisos por canal.
>
> Fase 0: enlace por chatbot en `chatbot_booking_link`,
> pantalla en el paso 12, permiso `Product.features.bookingLink` (solo
> Premium). Fase A: Google Calendar en modo solicitud (`chatbot_calendar_connection`,
> `chatbot_booking`, permiso `Product.features.calendarBooking`, solo Premium);
> la agenda nace apagada, así que nada
> cambia hasta que el negocio la enciende. Fase B: Outlook / Microsoft 365 como
> segundo proveedor (`provider`) y modo `bookingMode` solicitud | directa por
> agenda, detrás del mismo permiso. Fase C: avisos a la persona cuando el
> negocio decide y recordatorios 2/24/48 h antes (`reminderHours`), por su
> canal; WhatsApp fuera de las 24 h con plantillas propias, nunca por correo.
> Además, la persona puede cancelar su cita desde el chat, en dos pasos
> (`cancelar`, `chatbot-booking-cancel.ts`), o cambiarla de día (`cambiar`,
> `chatbot-booking-reschedule.ts`). Sin agenda encendida, el chatbot **recoge**
> la petición de cita y se la pasa al negocio para que la confirme.
>
> Hasta el 3 de diciembre, kairikos.com prometía lo que aún no existía: que el chatbot
> «agenda, confirma y recuerda citas» y que se conecta a Google Calendar o a
> Doctoralia. El bot lo repetía porque lee esas páginas en su base de
> conocimiento. Se corrigió en web #88 y #89. Los textos se pueden
> volver a ampliar, **pero solo hasta donde llegue la fase que esté en
> producción**: ver la última tabla.
>
> Los apartados «Punto de partida», «Diseño» y «Qué se construye» son el
> análisis del 3 de diciembre y se conservan por el porqué. Donde no coincidan
> con el código, manda el código.

## Punto de partida

**El motor no usa herramientas.** Cada turno es una sola llamada a la Messages
API con el prefijo `{`, y el modelo devuelve
`{reply, escalate, escalateReason, askContact}` (`chatbot-reply-ai.ts`). No
consulta nada externo durante el turno.

Piezas que ya existen y sirven:

- **Horario:** el paso 5 del asistente se calcula en código, no lo interpreta el
  modelo.
- **Duración de los servicios:** el paso 3 ya admite `duracion_min`
  (`wizard-schemas.ts`).
- **Paso 12 «Integraciones»:** está reservado para la v1.1 y hoy está vacío
  (`wizard-client.ts`, `wizard-recovery-email.ts`). Es el sitio natural para la
  configuración de citas.
- **Intención de pedir cita:** el widget ya detecta cuándo alguien quiere una
  (`CONTACT_INTENT_RE` en `api/public/channels/web/message`).
- **Conexión con Google:** está montada tres veces (Ficha de Google, Search
  Console y GA4) y siempre igual: un cliente OAuth por propósito y el refresh
  token cifrado en Postgres, con su propia clave. Calendar sería la cuarta
  copia del mismo patrón.
- **Villas ya resuelve una versión de este problema:** solicitud → el dueño
  confirma. Lee la disponibilidad de iCal, la vuelve a comprobar justo al
  aceptar y tiene `instantBooking` para confirmar sin intervención. Ver
  `docs/plan-reserva-villas.md`.

## Diseño

Sigue la regla de la casa: **el portal decide y la IA solo interpreta**. El
modelo nunca ve el calendario ni decide si un hueco está libre.

1. **El modelo pide, no consulta.** Junto a la respuesta devuelve un campo
   `cita`, por ejemplo
   `{accion: "buscar", servicio: "limpieza", preferencia: "martes por la tarde"}`.
2. **El código busca los huecos.** Pregunta al calendario qué está ocupado
   (`freebusy`) y lo cruza con el horario, la duración del servicio, la
   antelación mínima y los márgenes entre citas.
3. **Segunda llamada al modelo, con solo esos huecos**, para que los ofrezca en
   la conversación. Así no puede inventarse disponibilidad.
4. **El código vuelve a comprobar antes de crear el evento.** Cuando el cliente
   elige, se repite la consulta de disponibilidad y, si el hueco sigue libre, se
   crea el evento. Es el mismo patrón que Villas, y cubre a dos personas
   reservando el mismo hueco.
5. **Dos modos**, como `instantBooking`:
   - **solicitud:** crea un evento provisional y avisa al negocio para que lo
     confirme;
   - **directa:** la cita queda confirmada en el momento.

Es la misma frontera que en Prospección: **proponer y persistir son dos
pasos**. En modo solicitud, el segundo es del negocio.

## Qué se construye

- **Conexión con Google Calendar:**
  - un cliente OAuth nuevo con permiso para consultar disponibilidad y crear
    eventos;
  - una tabla `ChatbotCalendarConnection` por chatbot (por `client_product_id`,
    que el chatbot es multi-instancia);
  - el token cifrado con una clave propia, por ejemplo
    `CALENDAR_TOKEN_ENCRYPTION_KEY`. Recuerda los cuatro sitios de una variable
    nueva, `deploy.yml` incluido.
- **Tabla `ChatbotBooking`**, con su tabla de auditoría (`ChatbotBookingAudit`,
  append-only). El estado es texto libre con los valores en un comentario
  (`solicitada`, `confirmada`, `rechazada`, `cancelada`), y las transiciones
  viven en un lib compartido.
- **El paso 12 del asistente:** qué calendario usar, qué servicios se pueden
  reservar, antelación, márgenes y modo.
- **El campo `cita` en `chatbot-reply-ai.ts`**, con su parseo en una función
  pura exportada, y la orquestación en `replyToIncomingMessage`
  (`chatbot-conversation.ts`).
- **Un permiso en `Product.features`**, por ejemplo `booking: true` en Pro y
  Premium, o un complemento aparte. Está por decidir y depende del precio.

## Otros calendarios además de Google y Outlook

Google y Microsoft 365 están construidos. Los dos viven detrás de
`CalendarProviderApi` (`lib/calendar-common.ts`) y del registro de
`lib/calendar-provider.ts`: **un tercero es escribir su módulo y añadir una
línea a ese mapa.** El horario, los huecos, la segunda comprobación y los modos
no cambian. Nada de lo que sigue está construido.

| Calendario | Qué permite | Cómo se conecta | Lo que cuesta |
|---|---|---|---|
| **Apple iCloud** | Leer y crear | CalDAV | Apple no tiene OAuth para esto. El negocio crea una «contraseña de aplicación» y nos la da, cifrada y fuera de la auditoría, como las de WordPress. La interfaz da por hecho OAuth (`buildAuthorizationUrl`, `exchangeCode`), así que habría que abrirla a credenciales |
| **CalDAV genérico** (Nextcloud, Zoho, Fastmail…) | Leer y crear | CalDAV | Si se hace iCloud, casi todo está hecho. La URL la escribe el cliente: tiene que salir por `safeFetch` |
| **Enlace iCal privado** (lo exporta casi cualquier calendario) | **Solo leer** | Pegar una URL, como en Villas | Es lo más fácil y universal, pero no puede crear, confirmar ni borrar el evento, y la interfaz lo exige. Solo serviría en modo solicitud, con el negocio apuntando la cita a mano. Cancelar o cambiar de día desde el chat tampoco movería nada en su agenda |
| **Herramientas de reservas** | Depende de cada una | Su propia API | Ver abajo |

Herramientas de reservas por sector. **Antes de prometer ninguna hay que
comprobarlo en su documentación**: esto es conocimiento general del 03/12/2026,
sin verificar. Con todas vale ya la fase 0 (el bot da el enlace del negocio).

- **Cal.com:** tiene una API pública con huecos y creación de reservas. Parece
  la más fácil.
- **Calendly:** tiene API, pero históricamente no dejaba crear reservas desde
  fuera, solo leer y mandar el enlace.
- **Square Appointments, SimplyBook.me y Acuity:** tienen API pública. Su
  alcance está sin comprobar.
- **Doctoralia, TheFork, Booksy y Treatwell:** no se les conoce una API abierta;
  son acuerdos de partner. Con ellos, solo la fase 0.

**El atajo de un intermediario.** Nylas o Cronofy dan una sola API para Google,
Microsoft, iCloud y Exchange. A cambio cobran por cuenta conectada, un coste por
unidad que habría que llevar al precio (ver «Cuando un cliente quiere "dos de
algo"» en `CLAUDE.md`), y son un encargado de tratamiento más en el contrato del
art. 28, con datos de salud en clínicas. Con Google y Microsoft ya escritos,
ahorra poco: solo tendría sentido si se piden muchos proveedores a la vez.

**El iCal de Villas no sirve tal cual.** `lib/villas/ical.ts` está hecho para
noches de alquiler: trabaja por días completos, no interpreta zonas horarias (a
propósito, para que una reserva no se corra de día) y no expande `RRULE`. Para
citas por horas hacen falta las tres cosas; las reuniones semanales repetidas son
justo lo que bloquea una agenda. Si se amplía, con un parser aparte o una opción
explícita, sin cambiar lo que hoy hace para Villas.

**Orden recomendado:** ninguno hasta que un cliente lo pida. Antes van la
verificación de Google y la app de Microsoft, que ya están construidas y paradas
por trámites. Después, según lo que se pida: Cal.com, iCloud/CalDAV y, por
último, el enlace iCal, que es barato pero deja la mitad del trabajo al negocio.

## Riesgos y bloqueos

- **La verificación de Google es el bloqueo grande.** El permiso de Calendar es
  sensible y exige verificar la app. La marca y los dominios están verificados
  desde el 05/12/2026; a esa fecha faltaban el vídeo y enviar el acceso a datos. Mientras
  tanto, quien conecta su agenda pasa por el aviso de «aplicación sin verificar».
- **Datos de salud.** En clínicas, el motivo de la cita es un dato de salud. El
  evento lleva lo mínimo («Cita: limpieza, nombre, teléfono»), y el contrato de
  encargo (art. 28) tiene que cubrir la escritura en el calendario del
  responsable.
- **Festivos y cierres.** El asistente no tiene un campo para ellos. Se
  resuelve respetando lo que esté bloqueado en el propio calendario. Es una
  limitación aceptada: el paso 12 debe decirlo.
- **Latencia.** El widget contesta en la misma petición, así que la consulta al
  calendario y la segunda llamada al modelo suman unos 2–4 s. Es aceptable.
- **Doctoralia, Cliniki y similares** no tienen una API abierta que conozcamos.
  Con ellos solo vale el enlace de reservas de la fase 0. Calendly y Cal.com sí
  tienen API, pero no se ha comprobado cuánto permiten.

## Fases

| Fase | Qué hace | Estado |
|---|---|---|
| **0. Enlace de reservas** | El negocio pega su enlace (Calendly, Cal.com, su perfil de Doctoralia…) en el paso 12, y el bot lo ofrece cuando alguien pide cita. El modelo solo marca la oferta; la URL la pega el servidor | **En producción desde el 04/12/2026.** Sirve con cualquier herramienta |
| **A. Google Calendar en modo solicitud** | Consulta huecos reales, propone 2–3 y deja la cita pendiente de que el negocio la confirme. El modelo solo marca `cita`/`reservar`; la lista de huecos y el acuse los escribe el servidor | **En producción desde el 04/12/2026 y probada contra Google el 05/12** (falta la verificación de la app). Pantalla de solicitudes en `/portal/citas`, fuera del menú |
| **B. Reserva directa y Outlook / Microsoft 365** | Confirma sin intervención y añade el segundo proveedor. La directa solo confirma si el evento llega al calendario; si no, se queda en solicitud | **En producción desde el 04/12/2026. Sin probar:** la directa, y Outlook entero (falta la app de Microsoft). Nace en modo solicitud: la directa la elige el negocio en el paso 12 |
| **C. Recordatorios** | Avisa a la persona por su canal cuando el negocio confirma, rechaza o cancela, y le recuerda la cita 2, 24 o 48 h antes. Cron `chatbot-bookings-tick` en `scripts/scheduler.sh`; el «¿toca ya?» es `reminderDecision`. Telegram siempre; WhatsApp con plantillas UTILITY propias fuera de las 24 h; Messenger e Instagram solo dentro de la ventana; la web no (avisa el negocio). Sin correo: no hay un correo de la persona con consentimiento para esto | **En producción desde el 04/12/2026, sin probar contra Meta ni Telegram** (las plantillas se someten solas al encender la agenda y Meta tiene que aprobarlas) |
| **Cancelar desde el chat** | La persona cancela su cita escribiendo al bot. En dos pasos: el modelo marca `cancelar`, el portal enseña sus citas numeradas y solo cancela la que elija de ESA lista. Quién es la persona lo dice la plataforma (su número o chat; en la web, solo su conversación). Borra el evento y avisa al negocio por correo | **En producción desde el 04/12/2026 y probado el 05/12.** Solo con la agenda encendida |
| **Cambiar de día desde el chat** | La persona pide otro día para su cita. Con una sola cita, el portal ofrece huecos con su servicio y su duración; con varias, primero la lista. La nueva se apunta con `replaces_booking_id`. La vieja se anula cuando la nueva queda confirmada: en reserva directa, al momento; en solicitud, cuando el negocio la confirma. Si el negocio la rechaza, la vieja sigue en pie | **En producción desde el 04/12/2026 y probado el 05/12.** Migración `20261204230000_citas_cambiar_dia`, después de las de A, B y C. No se puede mover a una hora que se solape con la cita vieja |

## Qué decir en la web en cada fase

| En producción | Se puede decir |
|---|---|
| Nada | «Recoge la petición de cita y te la pasa para que la confirmes» |
| Fase 0 | Lo anterior, más «o manda al cliente a tu herramienta de reservas» |
| Fase A | «Mira tu Google Calendar, propone huecos libres y tú confirmas» |
| Fase B | «Reserva directamente en Google Calendar u Outlook» |
| Fase C | «…y recuerda la cita» |

**Hoy (26/12/2026) la web se queda en la primera fila**, aunque las fases ya
estén en producción. La fase 0 se puede anunciar cuando se quiera. La A, cuando
Google verifique la app: antes, el primer paso del cliente es un aviso de
seguridad. La B y la C, después de probarlas de verdad. Y siempre diciendo que
es de Chatbot Premium.

Cada vez que cambie lo que se anuncia, hay que actualizar la web, los pasos 3 y 4 del
chatbot de kairikos.com y el cotizador, y volver a leer las páginas en su base
de conocimiento.

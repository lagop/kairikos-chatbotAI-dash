# Citas en el calendario del negocio desde el chatbot

> **Estado: fases 0, A, B y C construidas, sin desplegar** (4 de diciembre de
> 2026). Fase 0: enlace por chatbot en `chatbot_booking_link`,
> pantalla en el paso 12, permiso `Product.features.bookingLink` (solo
> Premium). Fase A: Google Calendar en modo solicitud (`chatbot_calendar_connection`,
> `chatbot_booking`, permiso `Product.features.calendarBooking`, solo Premium);
> la agenda nace apagada y sin cliente OAuth no se puede conectar, así que nada
> cambia hasta que el negocio la enciende. Fase B: Outlook / Microsoft 365 como
> segundo proveedor (`provider`) y modo `bookingMode` solicitud | directa por
> agenda, detrás del mismo permiso. Fase C: avisos a la persona cuando el
> negocio decide y recordatorios 2/24/48 h antes (`reminderHours`), por su
> canal; WhatsApp fuera de las 24 h con plantillas propias, nunca por correo.
> Además, la persona puede cancelar su cita desde el chat, en dos pasos
> (`cancelar`, `chatbot-booking-cancel.ts`), o cambiarla de día (`cambiar`,
> `chatbot-booking-reschedule.ts`). Mientras no se despliegue,
> en producción el chatbot **recoge** la petición de cita y se la pasa al
> negocio para que la confirme. No consulta ni escribe en ninguna agenda.
>
> Hasta ese mismo día, kairikos.com prometía lo contrario: que el chatbot
> «agenda, confirma y recuerda citas» y que se conecta a Google Calendar o a
> Doctoralia. El bot lo repetía porque lee esas páginas en su base de
> conocimiento. Se corrigió en web #88 y #89. Si este plan se construye, los
> textos se pueden volver a ampliar, **pero solo hasta donde llegue la fase que
> esté en producción**.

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

## Otros calendarios además de Google

Al motor le basta con dos operaciones por calendario: **qué está ocupado entre
dos fechas** y **crear una cita**. Cada proveedor es un adaptador con esas dos
funciones detrás de una interfaz común. El horario, los huecos, la segunda
comprobación y los modos no cambian. Por eso Google se escribe ya como el
primer adaptador, no como el único: si no, el segundo obliga a reescribir.

| Calendario | Qué permite | Cómo se conecta | Lo que cuesta |
|---|---|---|---|
| **Microsoft 365 / Outlook** | Leer huecos y crear citas | OAuth con Microsoft Graph | Hay que registrar la app en Azure y verificar el editor. Algunas organizaciones exigen que su administrador lo apruebe. Es el segundo en importancia: muchas gestorías, despachos y clínicas usan Outlook |
| **Apple iCloud** | Leer y crear | CalDAV | Apple no tiene OAuth. El negocio crea una «contraseña de aplicación» y nos la da. Se guarda cifrada con su propia clave y nunca entra en la auditoría, como las de WordPress. Es más incómodo para el cliente |
| **CalDAV genérico** (Nextcloud, Zoho, Fastmail…) | Leer y crear | CalDAV | Si se hace iCloud, el resto sale casi gratis |
| **Enlace iCal privado** (lo exporta casi cualquier calendario) | **Solo leer** | Pegar una URL, como en Villas | Es lo más fácil y universal, pero no puede crear la cita. Solo sirve en modo solicitud: el bot ofrece huecos reales y el negocio apunta la cita a mano |
| **Herramientas de reservas** | Depende de cada una | Su propia API | Ver abajo |

Herramientas de reservas por sector. **Antes de prometer ninguna, hay que
comprobarlo contra su documentación actual**; esto es lo que se sabía el
03/12/2026, sin haberlo verificado:

- **Cal.com:** tiene una API pública con huecos disponibles y creación de
  reservas. Es la más fácil de integrar.
- **Calendly:** tiene API, pero históricamente no dejaba crear reservas desde
  fuera, solo leer y mandar el enlace.
- **Square Appointments, SimplyBook.me y Acuity:** tienen API pública. Su
  alcance está sin comprobar.
- **Doctoralia, TheFork, Booksy y Treatwell:** no tienen una API abierta
  conocida; son acuerdos de partner. Con ellos solo vale la fase 0: el bot
  manda al cliente al enlace de reservas del negocio.

**El atajo de un intermediario.** Nylas o Cronofy dan una sola API que cubre
Google, Microsoft, iCloud y Exchange, y ahorran escribir cada adaptador y parte
del trámite de verificación. A cambio:
- cobran por cuenta conectada al mes, un coste por unidad que hay que reflejar
  en el precio (ver «Cuando un cliente quiere "dos de algo"» en `CLAUDE.md`);
- son un encargado de tratamiento más en el contrato del art. 28, con datos de
  salud en clínicas.

Con el volumen actual no compensa. Es la salida si llegan a pedirse muchos
proveedores.

**Reutilizar el iCal de Villas, pero no tal cual.** `lib/villas/ical.ts` y
`ical-sync.ts` ya leen enlaces iCal, con la URL filtrada por `safeFetch`. Pero
el parser está hecho para noches de alquiler:
- trabaja por días completos;
- no interpreta zonas horarias (a propósito, para que una reserva no se corra
  de día);
- no expande `RRULE`.

Para citas por horas hacen falta las tres cosas. Las reuniones semanales
repetidas son justo lo que bloquea una agenda. Si se amplía, tiene que ser sin
romper Villas: un parser aparte o una opción explícita, no cambiar el
comportamiento por defecto.

**Orden recomendado:**
1. Google Calendar (fase A).
2. Microsoft 365 (fase B). Entre los dos cubren la mayoría de pymes.
3. Enlace iCal como lectura universal en modo solicitud: es barato y parte del
   código existe.
4. CalDAV/iCloud y Cal.com solo cuando algún cliente lo pida.

## Riesgos y bloqueos

- **La verificación de Google es el bloqueo grande.** El permiso de Calendar es
  sensible y exige verificar la app, lo que tarda semanas. Mientras tanto, la
  pantalla de consentimiento está en modo prueba: máximo 100 usuarios de prueba
  y tokens que caducan a los 7 días. **La verificación se pide el primer día,
  en paralelo**, no al terminar.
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

| Fase | Qué hace | Coste estimado |
|---|---|---|
| **0. Enlace de reservas** | El negocio pega su enlace (Calendly, Cal.com, su perfil de Doctoralia…) en el paso 12, y el bot lo ofrece cuando alguien pide cita. El modelo solo marca la oferta; la URL la pega el servidor | **Construida el 04/12/2026, sin desplegar.** Sirve con cualquier herramienta |
| **A. Google Calendar en modo solicitud** | Consulta huecos reales, propone 2–3 y deja la cita pendiente de que el negocio la confirme. El modelo solo marca `cita`/`reservar`; la lista de huecos y el acuse los escribe el servidor | **Construida el 04/12/2026, sin desplegar ni probar contra Google** (falta el cliente OAuth y su verificación). Pantalla de solicitudes en `/portal/citas`, fuera del menú |
| **B. Reserva directa y Outlook / Microsoft 365** | Confirma sin intervención y añade el segundo proveedor. La directa solo confirma si el evento llega al calendario; si no, se queda en solicitud | **Construida el 04/12/2026, sin desplegar ni probar contra Google ni Microsoft** (faltan los dos clientes OAuth y sus verificaciones). Nace en modo solicitud: la directa la elige el negocio en el paso 12 |
| **C. Recordatorios** | Avisa a la persona por su canal cuando el negocio confirma, rechaza o cancela, y le recuerda la cita 2, 24 o 48 h antes. Cron `chatbot-bookings-tick` en `scripts/scheduler.sh`; el «¿toca ya?» es `reminderDecision`. Telegram siempre; WhatsApp con plantillas UTILITY propias fuera de las 24 h; Messenger e Instagram solo dentro de la ventana; la web no (avisa el negocio). Sin correo: no hay un correo de la persona con consentimiento para esto | **Construida el 04/12/2026, sin desplegar ni probar contra Meta ni Telegram** (las plantillas se someten solas al encender la agenda y Meta tiene que aprobarlas) |
| **Cancelar desde el chat** | La persona cancela su cita escribiendo al bot. En dos pasos: el modelo marca `cancelar`, el portal enseña sus citas numeradas y solo cancela la que elija de ESA lista. Quién es la persona lo dice la plataforma (su número o chat; en la web, solo su conversación). Borra el evento y avisa al negocio por correo | **Construida el 04/12/2026, sin desplegar.** Solo con la agenda encendida |
| **Cambiar de día desde el chat** | La persona pide otro día para su cita. Con una sola cita, el portal ofrece huecos con su servicio y su duración; con varias, primero la lista. La nueva se apunta con `replaces_booking_id`. La vieja se anula cuando la nueva queda confirmada: en reserva directa, al momento; en solicitud, cuando el negocio la confirma. Si el negocio la rechaza, la vieja sigue en pie | **Construida el 04/12/2026, sin desplegar.** Migración `20261204230000_citas_cambiar_dia`, después de las de A, B y C. No se puede mover a una hora que se solape con la cita vieja |

**Recomendación:** empezar por la fase 0, que es honesta y se puede vender ya
(«el bot manda a tu herramienta de reservas»), y pedir a la vez la verificación
de Google para no esperarla después.

## Qué decir en la web en cada fase

| En producción | Se puede decir |
|---|---|
| Nada (hoy) | «Recoge la petición de cita y te la pasa para que la confirmes» |
| Fase 0 | Lo anterior, más «o manda al cliente a tu herramienta de reservas» |
| Fase A | «Mira tu Google Calendar, propone huecos libres y tú confirmas» |
| Fase B | «Reserva directamente en Google Calendar u Outlook» |
| Fase C | «…y recuerda la cita» |

Cada vez que cambie esta tabla, hay que actualizar la web, los pasos 3 y 4 del
chatbot de kairikos.com y el cotizador, y volver a leer las páginas en su base
de conocimiento.

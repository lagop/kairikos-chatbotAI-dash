# Correos que no llegan

Desde el 18/12/2026 el portal se entera de los correos que rebotan o que Resend descarta, lo enseña en la ficha del cliente y avisa al operador. Código: `portal/src/lib/email-delivery.ts`.

**Por qué:** cuando una dirección rebota, Resend la bloquea y descarta todo lo que se le envía después, pero sigue contestando que sí al portal. Las cuatro demos estuvieron un mes sin recibir avisos y no había rastro en los logs.

## Activarlo (una vez)

Primero la migración `20261218150000_email_delivery_problem` (`scripts/vps-migrate-deploy.sh`) y el despliegue. Después:

1. En resend.com → **Webhooks** → añadir uno con la URL `https://portal.kairikos.cloud/api/webhooks/resend` y los eventos `email.delivered`, `email.bounced`, `email.complained` y `email.suppressed`.
2. Copiar su **Signing secret** (`whsec_…`).
3. Pegarlo en el portal, en **Ajustes → Integraciones → Resend (avisos de entrega)**. Pide el código de verificación.

Hasta que la clave esté guardada, la ruta contesta 503 y Resend reintenta. Si un webhook falla durante mucho tiempo, Resend lo desactiva y hay que reactivarlo en su panel.

## Qué hace

- Reconoce la dirección si es la cuenta del cliente, un usuario suyo, el correo de avisos de solicitudes, el de reservas de villas o el de alguien del equipo.
- Un correo al operador por problema, no uno por cada aviso perdido. Los rebotes temporales (buzón lleno) salen en la ficha, pero no mandan correo.
- Se cierra solo con la siguiente entrega. Si vuelve a fallar, vuelve a avisar.

## Qué hacer cuando avisa

- **La dirección está mal:** corregirla en el portal.
- **Está bien y el buzón ya funciona:** quitarla de resend.com → Emails → **Suppressions**. Corregir el buzón no basta: Resend no la desbloquea sola.
- **La marcó como spam:** hablar con esa persona antes de volver a escribirle.

## Lo que no cubre

- Correos a terceros (huéspedes, prospectos, clientes del cliente): no se apuntan, para no guardar sus datos.
- `email.failed` (cuota agotada, dominio sin verificar): no es un problema de una dirección. Resend lo enseña en su panel.
- Si la única dirección de alertas es la que falla, solo queda en el log (`email_delivery.nobody_to_alert`). Conviene tener dos en Ajustes → Alertas.

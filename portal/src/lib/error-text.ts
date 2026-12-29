// =============================================================================
// Los errores de las rutas, dichos en español.
//
// Las rutas contestan con un código en inglés ('invalid_body', 'not_found') y
// una docena de pantallas del cliente lo pintaban tal cual, con
// `data?.error ?? res.statusText` detrás: «No se pudo sincronizar.
// service_unavailable», o «Internal Server Error» si no había JSON. Lo mismo
// con los fallos de red, que enseñaban el mensaje del navegador («Failed to
// fetch», «Load failed»), que además cambia según cuál uses.
//
// Aquí solo van los códigos que significan lo mismo en cualquier pantalla. Los
// propios de una función siguen en el ERROR_LABEL de su componente, que puede
// decir qué hacer con más detalle. Un código que no esté aquí da el texto
// genérico, nunca el código: a quien lee no le sirve de nada.
//
// Sin 'server-only' a propósito: lo usan componentes de cliente y no contiene
// nada más que textos.
// =============================================================================

export const GENERIC_ERROR_TEXT = 'Inténtalo de nuevo en un momento y, si sigue igual, escríbenos por soporte.';

/** Cuando `fetch` ni siquiera ha llegado al servidor. */
export const NETWORK_ERROR_TEXT = 'No hemos podido conectar. Comprueba tu conexión e inténtalo de nuevo.';

const ERROR_TEXT: Readonly<Record<string, string>> = Object.freeze({
  network_error: NETWORK_ERROR_TEXT,
  unauthorized: 'Tu sesión ha caducado. Vuelve a entrar y repite la acción.',
  no_session: 'Tu sesión ha caducado. Vuelve a entrar y repite la acción.',
  forbidden: 'Tu cuenta no tiene permiso para hacer esto.',
  not_found: 'Ya no existe o ha cambiado. Recarga la página.',
  bad_request: 'Hay algún dato que no es válido. Revísalo y vuelve a probar.',
  invalid: 'Hay algún dato que no es válido. Revísalo y vuelve a probar.',
  invalid_body: 'Hay algún dato que no es válido. Revísalo y vuelve a probar.',
  invalid_format: 'Hay algún dato que no es válido. Revísalo y vuelve a probar.',
  validation_failed: 'Hay algún dato que no es válido. Revísalo y vuelve a probar.',
  payload_too_large: 'Es demasiado grande. Prueba con algo más corto o un archivo más pequeño.',
  too_many_requests: 'Demasiados intentos seguidos. Espera unos minutos y vuelve a probar.',
  rate_limited: 'Demasiados intentos seguidos. Espera unos minutos y vuelve a probar.',
  service_unavailable: 'El servicio no está disponible ahora mismo. Vuelve a probar en unos minutos.',
  database_unavailable: 'El servicio no está disponible ahora mismo. Vuelve a probar en unos minutos.',
  database_not_configured: 'El servicio no está disponible ahora mismo. Vuelve a probar en unos minutos.',
  unavailable: 'El servicio no está disponible ahora mismo. Vuelve a probar en unos minutos.',
  concurrent_modification: 'Alguien lo ha cambiado mientras tanto. Recarga la página y repite el cambio.',
  illegal_transition: 'Su estado ha cambiado mientras tanto. Recarga la página.',
  invalid_transition: 'Su estado ha cambiado mientras tanto. Recarga la página.',
  not_contracted: 'Este producto no está incluido en tu plan.',
  not_in_plan: 'Tu plan actual no lo incluye.',
  channel_not_in_plan: 'Tu plan actual no incluye este canal.',
  already_contracted: 'Ya tienes contratado este producto.',
  already_requested: 'Ya lo habías pedido. Te responderemos en breve.',
  product_not_found: 'Este producto ya no está disponible. Recarga la página.',
  product_not_self_serve_eligible: 'Este producto no se puede contratar desde aquí. Escríbenos y lo vemos contigo.',
  product_launch_pending: 'Este producto está en lanzamiento y todavía no se puede contratar. Te avisamos en cuanto se abra.',
  product_requires_quote: 'Este producto va con presupuesto. Pídelo y te lo preparamos.',
  stripe_error: 'No hemos podido abrir el pago. Vuelve a probar en unos minutos.',
  needs_reconnect: 'La conexión con Google ha caducado. Vuelve a conectar tu cuenta.',
  reconnect_required: 'La conexión ha caducado. Vuelve a conectar tu cuenta.',
  not_connected: 'No hay ninguna cuenta conectada. Conéctala y vuelve a probar.',
  no_api_key: 'La inteligencia artificial no está disponible ahora mismo. Vuelve a probar más tarde.',
  ai_not_configured: 'La inteligencia artificial no está disponible ahora mismo. Vuelve a probar más tarde.',
  ai_failed: 'No hemos podido generar el texto. Vuelve a probar en un momento.',
  email_send_failed: 'No hemos podido enviar el correo. Vuelve a probar en unos minutos.',
});

/**
 * El texto de un código de error. Acepta `unknown` porque llega de un JSON sin
 * comprobar: una ruta que devuelva un objeto en `error` no puede acabar
 * pintando «[object Object]».
 */
export function errorText(code: unknown, fallback: string = GENERIC_ERROR_TEXT): string {
  // hasOwn y no `ERROR_TEXT[code] ??`: con 'constructor' eso devolvería una función.
  return typeof code === 'string' && Object.hasOwn(ERROR_TEXT, code) ? ERROR_TEXT[code] : fallback;
}

// A dónde va quien abre /chatbot/intake (retirado el 26/12/2026).
//
// Aquel formulario acababa en «te hemos enviado un email con el enlace mágico»
// y ese correo no se manda desde ninguna parte: quien lo rellenaba se quedaba
// esperando. El alta que sí funciona es /empezar.
//
// Se conserva lo que cambia algo al otro lado: el código del socio (`ref`), el
// escalón y las etiquetas de campaña. El producto es siempre el chatbot. Lo
// demás se tira: no se reenvían parámetros que nadie ha pensado.
type Params = Record<string, string | string[] | undefined>;

const MAX_LENGTH = 200;

export function intakeRedirectPath(params: Params | undefined): string {
  const out = new URLSearchParams({ producto: 'chatbot' });
  for (const [key, raw] of Object.entries(params ?? {})) {
    if (key !== 'ref' && key !== 'tier' && !key.startsWith('utm_')) continue;
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (value) out.set(key, value.slice(0, MAX_LENGTH));
  }
  return `/empezar?${out.toString()}`;
}

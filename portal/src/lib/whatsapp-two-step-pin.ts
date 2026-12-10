import 'server-only';
import { createHmac } from 'node:crypto';
import { parseHexKey } from './operator-crypto';

// =============================================================================
// 10/12/2026 — el PIN de la verificación en dos pasos de un número que el
// portal registra en la Cloud API (ver registerPhoneNumber en whatsapp-api.ts).
//
// No se guarda: se deriva del número con la clave de las credenciales de
// canal (CHANNEL_CREDENTIAL_ENCRYPTION_KEY), así que el mismo número da
// siempre el mismo PIN y se puede volver a registrar sin una columna nueva ni
// una migración. Quien tenga esa clave ya puede descifrar los tokens, así que
// no abre nada que no estuviera abierto. Si la clave cambia, el PIN de los
// números ya registrados se queda en el anterior: se cambia desde WhatsApp
// Manager (Meta deja restablecerlo al dueño de la cuenta).
// =============================================================================

export function deriveWhatsAppTwoStepPin(phoneNumberId: string, keyHex = process.env.CHANNEL_CREDENTIAL_ENCRYPTION_KEY): string {
  const key = parseHexKey('CHANNEL_CREDENTIAL_ENCRYPTION_KEY', keyHex);
  const digest = createHmac('sha256', key).update(`whatsapp-two-step-pin:${phoneNumberId}`).digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');
}

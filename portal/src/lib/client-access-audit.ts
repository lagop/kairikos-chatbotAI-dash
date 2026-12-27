import 'server-only';
import type { Prisma } from '@prisma/client';

// =============================================================================
// 26/12/2026 — quién tocó el acceso de un cliente. Poner su contraseña, mandarle
// un restablecimiento o el correo de alta no dejaban rastro: si un cliente dice
// que alguien entró en su cuenta, no había forma de saber si fuimos nosotros.
//
// Va a OperatorAction, el historial de su ficha. Se guarda para qué usuario fue
// (un cliente puede tener varios), nunca la contraseña, su hash ni el token.
// =============================================================================

export type ClientAccessAction = 'password_set' | 'password_reset_email' | 'setup_email';

export function clientAccessAuditData(params: {
  clientId: string;
  operatorId: string;
  action: ClientAccessAction;
  loginEmail: string;
}): Prisma.OperatorActionUncheckedCreateInput {
  return {
    clientId: params.clientId,
    actorType: 'operator',
    actorId: params.operatorId,
    field: params.action,
    beforeValue: null,
    afterValue: params.loginEmail,
  };
}

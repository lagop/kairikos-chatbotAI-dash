import 'server-only';
import * as crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

// =============================================================================
// Cambio del email de contacto desde «Mi perfil» (26/12/2026).
//
// Hasta hoy PATCH /api/portal/me escribía la dirección nueva sin comprobar
// nada: con una sesión abierta se podía poner el correo de otra persona (que
// empezaba a recibir facturas y avisos ajenos), un error al teclear dejaba al
// cliente sin avisos, y poner el correo de OTRO cliente reventaba con un 500
// que delataba que ese correo ya tenía cuenta.
//
// Ahora la dirección nueva solo se aplica cuando alguien pulsa, desde ese
// buzón, un enlace de un solo uso. La anterior recibe un aviso al pedirlo y
// otro al aplicarse, para que quien no lo haya pedido se entere a tiempo.
//
// Tabla propia y no EmailVerificationToken: aquel token, buscado por email,
// desbloquea contraseñas de altas pendientes (lib/pending-signup.ts). Un token
// que solo prueba «este buzón es mío, ponlo en MI ficha» no debe servir para
// eso — es la misma razón por la que EmailVerificationToken no se mezcló con
// PasswordResetToken (KAIA-11500).
//
// Solo cambia ChatbotClient.email. El email con el que se ENTRA vive en
// User/ChatbotClientUser y no lo toca nadie desde aquí.
// =============================================================================

export const EMAIL_CHANGE_EXPIRY_HOURS = 24;

const TOKEN_RE = /^[0-9a-f]{64}$/;

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/** ¿Esa dirección es ya de otra cuenta? Cuenta tanto el contacto de otro
 *  cliente como el login de alguien que no es de este. */
async function isEmailTaken(prisma: PrismaClient, clientId: string, email: string): Promise<boolean> {
  const [client, login] = await Promise.all([
    prisma.chatbotClient.findUnique({ where: { email }, select: { id: true } }),
    prisma.chatbotClientUser.findUnique({ where: { nextAuthEmail: email }, select: { clientId: true } }),
  ]);
  return (client !== null && client.id !== clientId) || (login !== null && login.clientId !== clientId);
}

export type RequestEmailChangeResult = { kind: 'link'; token: string } | { kind: 'taken' };

/**
 * Apunta la petición y devuelve el token en claro (solo va al correo; aquí se
 * guarda su SHA-256). 'taken' es para que quien llama decida qué correo mandar:
 * NUNCA debe notarse en la respuesta HTTP.
 */
export async function requestClientEmailChange(
  prisma: PrismaClient,
  input: { clientId: string; currentEmail: string; newEmail: string; now?: Date },
): Promise<RequestEmailChangeResult> {
  const now = input.now ?? new Date();

  // Una sola petición viva por cliente: pedir otra anula la anterior, también
  // cuando la nueva dirección resulta estar cogida (si no, el enlace viejo
  // seguiría valiendo después de que el cliente cambiara de idea).
  await prisma.clientEmailChange.updateMany({
    where: { clientId: input.clientId, usedAt: null },
    data: { usedAt: now },
  });

  if (await isEmailTaken(prisma, input.clientId, input.newEmail)) return { kind: 'taken' };

  const raw = crypto.randomBytes(32).toString('hex');
  await prisma.clientEmailChange.create({
    data: {
      clientId: input.clientId,
      previousEmail: input.currentEmail,
      newEmail: input.newEmail,
      tokenHash: hashToken(raw),
      expiresAt: new Date(now.getTime() + EMAIL_CHANGE_EXPIRY_HOURS * 60 * 60 * 1000),
    },
  });
  return { kind: 'link', token: raw };
}

export type ConfirmEmailChangeResult =
  | { ok: true; previousEmail: string; newEmail: string }
  | { ok: false; error: 'invalid_or_expired_token' };

const INVALID = { ok: false, error: 'invalid_or_expired_token' } as const;

class StaleRequest extends Error {}

/**
 * Consume el token y aplica el cambio, con su fila de auditoría, en una sola
 * transacción. Un único error para todo lo que puede ir mal (caducado, usado,
 * la dirección la cogió otro entretanto): el enlace no debe servir para
 * averiguar qué correos tienen cuenta.
 */
export async function confirmClientEmailChange(
  prisma: PrismaClient,
  token: unknown,
  now: Date = new Date(),
): Promise<ConfirmEmailChangeResult> {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return INVALID;

  const request = await prisma.clientEmailChange.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!request || request.usedAt || request.expiresAt <= now) return INVALID;
  if (await isEmailTaken(prisma, request.clientId, request.newEmail)) return INVALID;

  try {
    await prisma.$transaction(async (tx) => {
      // Condicional: dos clics a la vez no pueden gastar el mismo token.
      const claimed = await tx.clientEmailChange.updateMany({
        where: { id: request.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw new StaleRequest();

      // Solo si la ficha sigue con el correo que tenía al pedirlo: si soporte
      // lo cambió después, esta petición ya no describe lo que hay.
      const updated = await tx.chatbotClient.updateMany({
        where: { id: request.clientId, email: request.previousEmail },
        data: { email: request.newEmail, emailVerifiedAt: now },
      });
      if (updated.count !== 1) throw new StaleRequest();

      // OperatorAction es la bitácora de cambios de la ficha, la misma donde
      // queda el cambio de email hecho por soporte; `actorType` existe para
      // distinguir quién fue.
      await tx.operatorAction.create({
        data: {
          clientId: request.clientId,
          actorType: 'client',
          actorId: `client:${request.clientId}`,
          field: 'email',
          beforeValue: request.previousEmail,
          afterValue: request.newEmail,
        },
      });
    });
  } catch (err) {
    if (err instanceof StaleRequest) return INVALID;
    // El índice único de ChatbotClient.email, si otro la cogió en este instante.
    if ((err as { code?: string } | null)?.code === 'P2002') return INVALID;
    throw err;
  }

  return { ok: true, previousEmail: request.previousEmail, newEmail: request.newEmail };
}

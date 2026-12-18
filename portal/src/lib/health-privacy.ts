import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { CHATBOT_PRODUCT_CODE } from './wizard-catalog';
import { logError } from './observability';

// =============================================================================
// Avisos por correo sin datos personales para negocios de salud (18/12/2026).
//
// Lo que alguien le cuenta al chat de una clínica («me sangran las encías»)
// es un dato de salud (art. 9 RGPD). Los avisos al negocio lo copiaban en un
// correo, con el nombre y el teléfono al lado, y el correo sale de nuestra
// base de datos para quedarse en buzones que nadie purga. En una clínica, el
// aviso dice que hay algo y enlaza al portal; el contenido se lee allí.
//
// Decisión del propietario: solo en salud. En un hotel o una inmobiliaria
// esos datos no son de categoría especial y tenerlos en el correo ayuda a
// contestar antes.
//
// LA DUDA CAE DEL LADO DE NO ENVIAR DATOS: sin paso 1 aprobado, o si la
// consulta falla, el aviso va sin datos. Equivocarse así cuesta un clic; al
// revés, un dato de salud en un buzón.
//
// No es configurable por el cliente a propósito.
// =============================================================================

/** El paso 1 ofrece «Clínica» y «Otro». Un fisio o un psicólogo puede haber
 *  elegido «Otro» (y el alta manda ahí «peluquería/estética»), así que con
 *  cualquier sector se mira también el nombre comercial. Raíces sin tildes. */
const HEALTH_NAME =
  /\b(clinic|dental|dentist|odonto|ortodon|fisioterap|fisio\b|osteopat|quiropra|podolog|psicolog|psiquiatr|psicoterap|medic[oai]|ginecolog|dermatolog|oftalmolog|pediatr|logoped|nutricion|dietist|audiolog)/;

function normalise(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** ¿Es de salud el negocio de este paso 1? Pura, para poder probarla. */
export function isHealthProfile(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return true;
  const { vertical, nombre_comercial: name } = payload as Record<string, unknown>;
  if (typeof vertical !== 'string' || vertical === '') return true;
  if (vertical === 'clinica') return true;
  return typeof name === 'string' && HEALTH_NAME.test(normalise(name));
}

/**
 * ¿Tienen que ir sin datos personales los avisos a este cliente?
 *
 * Por cliente y no por chatbot: los avisos de todos sus chatbots llegan al
 * mismo buzón, y con uno de salud basta. Nunca lanza: un aviso no puede
 * perderse porque falle esta consulta.
 */
export async function omitPersonalDataInEmails(prisma: PrismaClient, clientId: string): Promise<boolean> {
  try {
    const rows = await prisma.chatbotConfigStep.findMany({
      where: { clientId, productCode: CHATBOT_PRODUCT_CODE, stepKey: '1', activeForBot: true },
      select: { payload: true },
    });
    return rows.length === 0 || rows.some((row) => isHealthProfile(row.payload));
  } catch (err) {
    logError('health_privacy.lookup_failed', err, { clientId }, 'warn');
    return true;
  }
}

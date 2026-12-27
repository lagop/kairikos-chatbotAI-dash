// Los cuatro hitos de la puesta en marcha, con nombre para el cliente.
//
// «T+3» es cómo los llamamos por dentro (días desde el alta) y es lo que viaja
// en la base de datos y en las rutas. En pantalla no se enseña nunca: el
// cliente leía «Podrás confirmar el go-live cuando T+0, T+3 y T+7…».
//
// Sin 'server-only': lo usan componentes de cliente.
export type MilestoneId = 'T+0' | 'T+3' | 'T+7' | 'T+14';

export const MILESTONE_LABEL: Readonly<Record<string, string>> = Object.freeze({
  'T+0': 'Bienvenida y acceso al portal',
  'T+3': 'Configuración inicial',
  'T+7': 'Puesta en producción',
  'T+14': 'Revisión y optimización',
});

export function milestoneLabel(id: string): string {
  return MILESTONE_LABEL[id] ?? id;
}

// =============================================================================
// En qué punto está cada paso del asistente, para la barra de progreso.
//
// La barra daba por completado (✓) cualquier paso con algo guardado: un
// borrador a medias o un paso que Kairikos había devuelto para corregir salían
// en verde, y el cliente creía que ya no le quedaba nada por hacer. El estado
// de verdad es el de la última versión guardada (ChatbotConfigStep.status).
// =============================================================================

export type WizardStepState = 'approved' | 'submitted' | 'changes_requested' | 'draft' | 'empty';

export interface WizardStepStateInput {
  visible: boolean;
  /** Oculto para la tarifa, o sin nada guardado. */
  autoConfigured: boolean;
  status?: string | null;
}

export function wizardStepState({ visible, autoConfigured, status }: WizardStepStateInput): WizardStepState {
  if (!visible || autoConfigured) return 'empty';
  if (status === 'approved' || status === 'submitted') return status;
  // 'needs_revision' es lo que escribe wizard-review.ts al devolver un paso;
  // 'rejected', las filas antiguas.
  if (status === 'needs_revision' || status === 'rejected') return 'changes_requested';
  // Guardado con un estado que no conocemos: lo prudente es no darlo por hecho.
  return 'draft';
}

/** Lo que le toca al cliente en este paso ya está hecho: enviado o aprobado. */
export function isWizardStepDone(state: WizardStepState): boolean {
  return state === 'approved' || state === 'submitted';
}

export const WIZARD_STEP_STATE_LABEL: Readonly<Record<WizardStepState, string>> = Object.freeze({
  approved: 'aprobado',
  submitted: 'enviado, en revisión',
  changes_requested: 'hay que corregirlo',
  draft: 'borrador sin enviar',
  empty: 'sin empezar',
});

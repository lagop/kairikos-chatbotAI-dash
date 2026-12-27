import Link from 'next/link';
import { isWizardStepDone, WIZARD_STEP_STATE_LABEL, wizardStepState, type WizardStepState } from '@/lib/wizard-step-state';

export type WizardBlock = 'identidad' | 'comportamiento' | 'activacion';

export interface WizardBlockProgressStep {
  number: number;
  key: string;
  label: string;
  visible: boolean;
  autoConfigured: boolean;
  /** Estado de la última versión guardada (ChatbotConfigStep.status). */
  status?: string | null;
  v11Deferred: boolean;
}

const BLOCK_META: Record<WizardBlock, { label: string; shortLabel: string; description: string }> = {
  identidad: {
    label: 'Identidad del negocio',
    shortLabel: 'Identidad',
    description: 'Quién eres y qué ofreces',
  },
  comportamiento: {
    label: 'Comportamiento del chatbot',
    shortLabel: 'Comportamiento',
    description: 'Cómo responde y actúa tu bot',
  },
  activacion: {
    label: 'Activación y pruebas',
    shortLabel: 'Activación',
    description: 'Puesta a punto antes del lanzamiento',
  },
};

const BLOCK_STEPS: Record<WizardBlock, Set<number>> = {
  identidad: new Set([1, 2, 3, 4]),
  comportamiento: new Set([5, 6, 7, 8, 9]),
  activacion: new Set([10, 11]),
};

// 28 px y no 20: son enlaces, y por debajo de 24 cuesta acertar con el dedo.
// Un borrador lleva su número, no una marca, para que no parezca terminado.
const STATE_CLASS: Partial<Record<WizardStepState, string>> = {
  approved: 'bg-kairikos-success/20 text-kairikos-success',
  submitted: 'bg-kairikos-accent2/15 text-kairikos-accent2',
  changes_requested: 'bg-kairikos-danger/10 text-kairikos-danger ring-1 ring-kairikos-danger',
  draft: 'bg-kairikos-warning/10 text-kairikos-warning',
};

const STATE_MARK: Partial<Record<WizardStepState, string>> = {
  approved: '✓',
  submitted: '✓',
  changes_requested: '!',
};

function getBlockForStep(stepNumber: number): WizardBlock | null {
  for (const [block, steps] of Object.entries(BLOCK_STEPS)) {
    if (steps.has(stepNumber)) return block as WizardBlock;
  }
  return null;
}

export function WizardBlockProgress({
  steps,
  currentStepNumber,
  hrefForStep,
}: {
  steps: WizardBlockProgressStep[];
  currentStepNumber: number;
  /** 24/10/2026 — con él, cada número o ✓ lleva a su paso: antes solo se
   *  podía ir de uno en uno con «← anterior / siguiente →». Sin él (la vista
   *  del operador), la tarjeta sigue siendo solo de lectura. */
  hrefForStep?: (step: WizardBlockProgressStep) => string;
}) {
  const currentBlock = getBlockForStep(currentStepNumber);

  const blocks = (Object.keys(BLOCK_META) as WizardBlock[]).map((block) => {
    const blockSteps = steps.filter((s) => BLOCK_STEPS[block].has(s.number) && !s.v11Deferred);
    const completedCount = blockSteps.filter(
      (s) => isWizardStepDone(wizardStepState(s)),
    ).length;
    const visibleCount = blockSteps.filter((s) => s.visible).length;
    const isCurrent = currentBlock === block;
    const allDone = visibleCount > 0 && completedCount >= visibleCount;

    return {
      block,
      meta: BLOCK_META[block],
      steps: blockSteps,
      completedCount,
      visibleCount,
      isCurrent,
      allDone,
    };
  });

  return (
    <nav aria-label="Progreso de configuración" className="card">
      <ol className="flex flex-col gap-4 sm:flex-row sm:gap-0">
        {blocks.map((b, idx) => (
          <li key={b.block} className="flex-1">
            <div className="flex items-start gap-3 sm:flex-col sm:gap-1.5">
              <span
                aria-hidden
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold sm:mt-0 ${
                  b.allDone
                    ? 'bg-kairikos-success/20 text-kairikos-success'
                    : b.isCurrent
                      ? 'bg-kairikos-accent/20 text-kairikos-accent ring-1 ring-kairikos-accent'
                      : 'bg-kairikos-surface2 text-kairikos-muted'
                }`}
              >
                {b.allDone ? '✓' : idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={`text-sm font-semibold ${
                    b.isCurrent ? 'text-kairikos-text' : 'text-kairikos-muted'
                  }`}
                >
                  {b.meta.label}
                </p>
                <p className="text-xs text-kairikos-muted">{b.meta.description}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {b.steps.map((s) => {
                    const isStepCurrent = s.number === currentStepNumber;
                    const state = wizardStepState(s);
                    const label = `Paso ${s.number}: ${s.label}${s.visible ? ` (${WIZARD_STEP_STATE_LABEL[state]})` : ''}`;
                    const className = `inline-flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
                      isStepCurrent
                        ? 'bg-kairikos-accent-solid text-white ring-2 ring-kairikos-accent/50'
                        : STATE_CLASS[state] ??
                          (s.visible ? 'bg-kairikos-surface2 text-kairikos-muted' : 'bg-kairikos-border/20 text-kairikos-muted/40')
                    }`;
                    const content = STATE_MARK[state] ?? s.number;
                    // Los pasos ocultos para el plan no llevan enlace: su
                    // página solo dice «se configura automáticamente».
                    const href = hrefForStep && s.visible && !isStepCurrent ? hrefForStep(s) : null;
                    return href ? (
                      <Link
                        key={s.key}
                        href={href}
                        aria-label={label}
                        title={label}
                        className={`${className} transition hover:ring-2 hover:ring-kairikos-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kairikos-accent`}
                      >
                        {content}
                      </Link>
                    ) : (
                      <span
                        key={s.key}
                        aria-label={label}
                        aria-current={isStepCurrent ? 'step' : undefined}
                        title={label}
                        className={className}
                      >
                        {content}
                      </span>
                    );
                  })}
                </div>
              </div>
              {idx < blocks.length - 1 ? (
                <span
                  aria-hidden
                  className="hidden h-px flex-1 self-center bg-kairikos-border sm:block"
                />
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </nav>
  );
}

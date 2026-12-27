'use client';

import { useState, useTransition, useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { PageHeading } from '@/components/portal/PageHeading';
import { WizardBlockProgress, type WizardBlockProgressStep } from '@/components/portal/WizardBlockProgress';
import { StepForm, type WizardSavedState } from '@/components/portal/wizard-steps/StepForm';
import { BookingLinkPanel } from '@/components/portal/wizard-steps/BookingLinkPanel';
import {
  CalendarBookingPanel,
  type CalendarBookingPanelConnection,
  type CalendarProviderKey,
} from '@/components/portal/wizard-steps/CalendarBookingPanel';
import type { PerfilPaso1 } from '@/lib/wizard-schemas';
import { portalProductName } from '@/lib/product-home';
import { withChatbot } from '@/lib/wizard-url';
import { errorText, NETWORK_ERROR_TEXT } from '@/lib/error-text';
import { createDebouncedSave } from '@/lib/debounced-save';

type ToastKind = 'success' | 'error' | 'info';
type AutosaveStatus = 'idle' | 'saving' | 'saved';

interface WizardStepShellProps {
  productCode: string;
  /** Fase 4 multi-instancia — de qué chatbot es este asistente. Viaja en la
   *  llamada de guardado y en los enlaces de anterior/siguiente; null con un
   *  solo chatbot, y entonces las URLs son las de siempre. */
  clientProductId: string | null;
  stepNumber: number;
  stepKey: string;
  stepLabel: string;
  block: string;
  visibleForTier: boolean;
  autoConfigured: boolean;
  v11Deferred: boolean;
  effectivePayload: Record<string, unknown> | null;
  savedPayload: Record<string, unknown> | null;
  saved: WizardSavedState;
  isDatabaseConfigured: boolean;
  steps: WizardBlockProgressStep[];
  /** WP-29 — fields on this step whose value was pre-filled from another
   *  contracted product's wizard, keyed by which product it came from.
   *  Empty (the default) when nothing was inherited — either because
   *  there's no correspondence for this step yet, or because the client
   *  already has their own saved data here. */
  inheritedFrom?: { field: string; fromProductCode: string }[];
  /** Datos del paso 1 (sector, nombre, idiomas) para los demás pasos. */
  perfilPaso1?: PerfilPaso1 | null;
  /** Citas, fase 0 (04/12/2026) — solo cuando la tarifa de este chatbot
   *  incluye el enlace de reservas (Product.features.bookingLink). Entonces el
   *  paso 12 deja de ser «Próximamente» y enseña BookingLinkPanel, y el paso 11
   *  enlaza a él. No entra en la barra de progreso: es opcional, y contarlo
   *  dejaría el bloque «Activación» sin completar a quien no lo use. Sin esta
   *  prop, el asistente es exactamente el de siempre. */
  bookingLink?: { url: string | null } | null;
  /** Citas, fase A (04/12/2026) — solo cuando la tarifa incluye la agenda
   *  (Product.features.calendarBooking). Se pinta en el mismo paso 12, debajo
   *  del enlace. Sin esta prop, el paso 12 es el de la fase 0. */
  calendar?: { oauthConfigured: Record<CalendarProviderKey, boolean>; connection: CalendarBookingPanelConnection | null } | null;
}

const AUTOSAVE_DEBOUNCE_MS = 800;

const BOOKING_STEP_LABEL = 'Citas: enlace de reservas';
const BOOKING_AND_CALENDAR_STEP_LABEL = 'Citas: enlace y agenda';

export function WizardStepShell(props: WizardStepShellProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isSaving, setIsSaving] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>('idle');
  const [toast, setToast] = useState<{ kind: ToastKind; message: string } | null>(null);
  const isMountedRef = useRef(true);

  const {
    productCode,
    clientProductId,
    stepNumber,
    stepKey,
    stepLabel,
    steps,
    visibleForTier,
    isDatabaseConfigured,
  } = props;

  const visibleSteps = steps.filter((s) => s.visible && !s.v11Deferred);
  const currentIdx = visibleSteps.findIndex((s) => s.key === stepKey);
  // Citas, fase 0 — el paso 12 cuelga del último visible, fuera de la barra.
  const hasBookingStep = !!props.bookingLink || !!props.calendar;
  const isBookingStep = stepNumber === 12 && hasBookingStep;
  const bookingStepLabel = props.calendar ? BOOKING_AND_CALENDAR_STEP_LABEL : BOOKING_STEP_LABEL;
  const lastVisible = visibleSteps.length > 0 ? visibleSteps[visibleSteps.length - 1] : null;
  const prevStep = isBookingStep ? lastVisible : currentIdx > 0 ? visibleSteps[currentIdx - 1] : null;
  const nextStep =
    currentIdx >= 0 && currentIdx < visibleSteps.length - 1
      ? visibleSteps[currentIdx + 1]
      : hasBookingStep && currentIdx >= 0 && currentIdx === visibleSteps.length - 1
        ? { key: '12', label: bookingStepLabel }
        : null;

  const stepSaved = props.saved;
  const isSubmitted = stepSaved.status === 'submitted' || stepSaved.status === 'approved';
  const inheritedSourceLabels = Array.from(
    new Set((props.inheritedFrom ?? []).map((f) => portalProductName(f.fromProductCode))),
  );
  const [latestPayload, setLatestPayload] = useState<Record<string, unknown> | null>(
    props.savedPayload ?? props.effectivePayload ?? null,
  );

  // Lo último que el servidor ya tiene, para no mandar un borrador idéntico al
  // salir: el formulario avisa de su valor inicial nada más montarse.
  const lastSavedJsonRef = useRef(JSON.stringify(props.savedPayload ?? props.effectivePayload ?? null));

  const showToast = useCallback((kind: ToastKind, message: string) => {
    setToast({ kind, message });
    setTimeout(() => setToast(null), 4500);
  }, []);

  const performSave = useCallback(
    async (status: 'draft' | 'submitted', payload: Record<string, unknown>) => {
      if (!isMountedRef.current) return;
      setIsSaving(true);
      if (status === 'draft') setAutosaveStatus('saving');
      try {
        const res = await fetch(withChatbot(`/api/portal/wizard/${productCode}/${stepKey}`, clientProductId), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: payload, status }),
        });

        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          showToast('error', `No se ha podido guardar. ${errorText(err.error)}`);
          if (status === 'draft') setAutosaveStatus('idle');
          return;
        }

        lastSavedJsonRef.current = JSON.stringify(payload);
        if (status === 'draft') {
          setAutosaveStatus('saved');
          setTimeout(() => {
            if (isMountedRef.current) setAutosaveStatus('idle');
          }, 2000);
        } else {
          showToast(
            'success',
            'Paso enviado. Lo revisamos y te avisamos cuando esté aprobado.',
          );
        }

        startTransition(() => {
          router.refresh();
        });
      } catch {
        showToast('error', NETWORK_ERROR_TEXT);
        if (status === 'draft') setAutosaveStatus('idle');
      } finally {
        setIsSaving(false);
      }
    },
    [productCode, clientProductId, stepKey, showToast, router],
  );

  // Lo que se guarda al irse de la página: sin avisos ni estados (ya no hay
  // pantalla donde pintarlos) y con `keepalive`, para que el navegador termine
  // la petición aunque se cierre la pestaña. `keepalive` admite 64 KB; un paso
  // más grande va sin él, que basta para cambiar de página dentro del portal.
  const saveOnLeave = useCallback(
    (payload: Record<string, unknown>) => {
      if (JSON.stringify(payload) === lastSavedJsonRef.current) return;
      const body = JSON.stringify({ data: payload, status: 'draft' });
      void fetch(withChatbot(`/api/portal/wizard/${productCode}/${stepKey}`, clientProductId), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: new TextEncoder().encode(body).length < 60_000,
      })
        .then((res) => {
          if (res.ok) lastSavedJsonRef.current = JSON.stringify(payload);
        })
        .catch(() => {});
    },
    [productCode, clientProductId, stepKey],
  );

  // El temporizador vive lo que la página; las funciones de guardar cambian en
  // cada render, y por eso se leen de una referencia.
  const saversRef = useRef({ performSave, saveOnLeave });
  useEffect(() => {
    saversRef.current = { performSave, saveOnLeave };
  }, [performSave, saveOnLeave]);
  const [autosave] = useState(() =>
    createDebouncedSave<Record<string, unknown>>((payload, reason) => {
      if (reason === 'flush') saversRef.current.saveOnLeave(payload);
      else void saversRef.current.performSave('draft', payload);
    }, AUTOSAVE_DEBOUNCE_MS),
  );

  const handleFormChange = useCallback(
    (payload: Record<string, unknown>) => {
      setLatestPayload(payload);
      if (!isDatabaseConfigured || isSubmitted) return;
      autosave.schedule(payload);
    },
    [isDatabaseConfigured, isSubmitted, autosave],
  );

  useEffect(() => {
    // Reacts to React 18 StrictMode's dev-only mount→cleanup→mount cycle
    // (next.config.js has reactStrictMode: true). Without resetting to
    // true here, the cleanup from that first synthetic unmount leaves
    // isMountedRef permanently false for the rest of the component's real
    // lifetime — every performSave() call after that silently no-ops on
    // its `if (!isMountedRef.current) return` guard, in every dev session.
    isMountedRef.current = true;
    // `pagehide` cubre cerrar la pestaña o irse a otra web; el desmontaje,
    // cambiar de paso con los enlaces del portal.
    const onPageHide = () => autosave.flush();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener('pagehide', onPageHide);
      autosave.flush();
    };
  }, [autosave]);

  const handleSave = async (status: 'draft' | 'submitted') => {
    if (!isDatabaseConfigured) {
      showToast('info', 'El asistente está en modo de demostración. Los cambios no se guardan.');
      return;
    }
    autosave.cancel();
    if (!latestPayload) {
      showToast('error', 'No hay datos para guardar todavía.');
      return;
    }
    await performSave(status, latestPayload);
  };

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Configuración del chatbot"
        title={isBookingStep ? bookingStepLabel : stepLabel}
        description={isBookingStep ? 'Opcional' : `Paso ${stepNumber} de ${visibleSteps.length}`}
        actions={
          !isBookingStep && visibleForTier && isDatabaseConfigured && !isSubmitted ? (
            <span
              aria-live="polite"
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                autosaveStatus === 'saving'
                  ? 'text-kairikos-accent'
                  : autosaveStatus === 'saved'
                    ? 'text-kairikos-success'
                    : 'text-kairikos-muted'
              }`}
            >
              <span
                aria-hidden
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  autosaveStatus === 'saving'
                    ? 'bg-kairikos-accent animate-pulse'
                    : autosaveStatus === 'saved'
                      ? 'bg-kairikos-success'
                      : 'bg-kairikos-muted/40'
                }`}
              />
              {autosaveStatus === 'saving'
                ? 'Guardando…'
                : autosaveStatus === 'saved'
                  ? 'Guardado'
                  : 'Autoguardado activo'}
            </span>
          ) : null
        }
      />

      <WizardBlockProgress
        steps={steps}
        currentStepNumber={stepNumber}
        hrefForStep={(s) => withChatbot(`/portal/wizard/${productCode}/${s.key}`, clientProductId)}
      />

      {toast ? (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-4 py-3 text-sm ${
            toast.kind === 'success'
              ? 'border-kairikos-success/40 bg-kairikos-success/10 text-kairikos-success'
              : toast.kind === 'error'
                ? 'border-kairikos-danger/40 bg-kairikos-danger/10 text-kairikos-danger'
                : 'border-kairikos-accent/40 bg-kairikos-accent/10 text-kairikos-text'
          }`}
        >
          {toast.message}
        </div>
      ) : null}

      {isBookingStep ? (
        <div className="space-y-6">
          {props.bookingLink ? (
            <BookingLinkPanel
              clientProductId={clientProductId}
              initialUrl={props.bookingLink.url}
              isDatabaseConfigured={isDatabaseConfigured}
            />
          ) : null}
          {props.calendar ? (
            <CalendarBookingPanel
              clientProductId={clientProductId}
              oauthConfigured={props.calendar.oauthConfigured}
              connection={props.calendar.connection}
              isDatabaseConfigured={isDatabaseConfigured}
            />
          ) : null}
        </div>
      ) : props.v11Deferred ? (
        <div className="card space-y-4">
          <div className="rounded-xl border border-kairikos-accent/20 bg-kairikos-accent/5 p-6 text-center">
            <p className="text-lg font-semibold text-kairikos-accent">Próximamente</p>
            <p className="mt-2 text-sm text-kairikos-muted">
              El paso &quot;{props.stepLabel}&quot; estará disponible en una próxima versión. 
              Mientras tanto, el resto de la configuración del chatbot funciona con normalidad.
            </p>
          </div>
        </div>
      ) : visibleForTier ? (
        <div className="card space-y-6">
          {props.saved.seededFromIntake ? (
            <div className="rounded-xl border border-kairikos-accent/20 bg-kairikos-accent/5 p-4 text-sm text-kairikos-accent2">
              <p className="font-semibold">Precargado desde tu formulario inicial</p>
              <p className="mt-1 text-kairikos-muted">
                Rellenamos este paso con lo que nos contaste al darte de alta. Revísalo y corrige lo que haga falta antes de continuar.
              </p>
            </div>
          ) : null}
          {inheritedSourceLabels.length > 0 ? (
            <div className="rounded-xl border border-kairikos-accent/20 bg-kairikos-accent/5 p-4 text-sm text-kairikos-accent2">
              <p className="font-semibold">
                Heredado de {inheritedSourceLabels.join(', ')}
              </p>
              <p className="mt-1 text-kairikos-muted">
                Ya nos diste esta información al configurar otro producto. Revísala y corrige lo que haga falta antes de continuar — los cambios aquí no afectan a la configuración original.
              </p>
            </div>
          ) : null}
          <StepForm
            stepNumber={props.stepNumber}
            stepLabel={props.stepLabel}
            block={props.block}
            visibleForTier={props.visibleForTier}
            autoConfigured={props.autoConfigured}
            effectivePayload={props.effectivePayload}
            savedPayload={props.savedPayload}
            saved={props.saved}
            onChange={handleFormChange}
            onSubmit={async (status, payload) => {
              autosave.cancel();
              await performSave(status, payload);
            }}
            isSubmitting={isSaving || isPending}
            step10Consentimiento={
              props.stepNumber === 6
                ? (props.savedPayload?.plantilla_base as string | undefined) ?? null
                : null
            }
            perfilPaso1={props.perfilPaso1 ?? null}
          />
        </div>
      ) : (
        <div className="card space-y-4">
          <StepForm
            stepNumber={props.stepNumber}
            stepLabel={props.stepLabel}
            block={props.block}
            visibleForTier={props.visibleForTier}
            autoConfigured={props.autoConfigured}
            effectivePayload={props.effectivePayload}
            savedPayload={props.savedPayload}
            saved={props.saved}
            perfilPaso1={props.perfilPaso1 ?? null}
          />
        </div>
      )}

      <nav
        aria-label="Navegación entre pasos"
        className="flex flex-col gap-3 sm:flex-row sm:justify-between"
      >
        {prevStep ? (
          <Link
            href={withChatbot(`/portal/wizard/${productCode}/${prevStep.key}`, clientProductId)}
            className="btn-ghost w-full sm:w-auto"
          >
            ← {prevStep.label}
          </Link>
        ) : (
          <div />
        )}
        {nextStep ? (
          <Link
            href={withChatbot(`/portal/wizard/${productCode}/${nextStep.key}`, clientProductId)}
            className="btn-primary w-full sm:w-auto"
          >
            {nextStep.label} →
          </Link>
        ) : null}
      </nav>
    </div>
  );
}

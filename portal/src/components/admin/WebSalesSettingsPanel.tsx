'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { TotpStepUpModal } from '@/components/portal/TotpStepUpModal';

// =============================================================================
// 25/10/2026 — /admin/portal/settings/web: el tope de webs por autoservicio
// (lib/web-self-serve.ts). Mismo formulario que SeoSettingsPanel. Los límites
// se repiten aquí en vez de importar el lib, que es de servidor.
// =============================================================================

const MIN_CAP = 0;
const MAX_CAP = 50;

const ERROR_LABEL: Record<string, string> = {
  invalid_body: `El tope debe ser un entero entre ${MIN_CAP} y ${MAX_CAP}.`,
  unauthorized: 'Tu sesión expiró — vuelve a iniciar sesión.',
  service_unavailable: 'No disponible en este momento.',
  internal_error: 'Algo falló en el servidor. Si persiste, contacta con el equipo técnico.',
};

export function WebSalesSettingsPanel({
  initialCap,
  soldThisMonth,
  pendingCheckouts,
}: {
  initialCap: number;
  soldThisMonth: number;
  pendingCheckouts: number;
}) {
  const router = useRouter();
  const [value, setValue] = useState(String(initialCap));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const parsed = Number(value);
  const isValid = Number.isInteger(parsed) && parsed >= MIN_CAP && parsed <= MAX_CAP;

  async function save() {
    setError(null);
    setSaved(false);
    if (!isValid) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/portal/settings/web', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selfServeMonthlyCap: parsed }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError((body.error && ERROR_LABEL[body.error]) || 'No se pudo guardar.');
        return;
      }
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card space-y-4" aria-label="Webs por autoservicio" data-testid="web-sales-settings-card">
      <div>
        <p className="font-semibold">Webs al mes que se pueden comprar sin llamada</p>
        <p className="mt-1 text-xs text-kairikos-muted">
          Cada web son horas de trabajo. Al llegar al tope, el botón «La quiero» del borrador se convierte en «Reservar
          una llamada» hasta el mes siguiente. 0 apaga la compra desde el borrador. Las webs por presupuesto no cuentan.
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={MIN_CAP}
            max={MAX_CAP}
            step={1}
            className="input w-24"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label="Webs al mes"
                data-testid="web-sales-cap-input"
          />
          <span className="text-sm text-kairikos-muted">webs al mes</span>
        </div>
        <button type="button" className="btn-primary" disabled={!isValid || saving} onClick={save}>
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
      <p className="text-xs text-kairikos-muted" data-testid="web-sales-usage">
        Este mes: {soldThisMonth} pagada{soldThisMonth === 1 ? '' : 's'}
        {pendingCheckouts > 0 ? ` y ${pendingCheckouts} con el pago abierto` : ''}.
      </p>
      {!isValid ? <p className="text-xs text-kairikos-danger">Introduce un entero entre {MIN_CAP} y {MAX_CAP}.</p> : null}
      {error ? <p className="text-sm text-kairikos-danger">{error}</p> : null}
      {saved && !error ? <p className="text-sm text-kairikos-success">Guardado.</p> : null}
    </section>
  );
}

// =============================================================================
// 17/12/2026 — la cuenta de la transferencia (lib/web-transfer.ts). Web
// Premium se paga por transferencia en varios pagos, y cada factura de
// presupuesto lleva estos datos en el pie, en el correo y en el portal del
// cliente. Sin ellos no se genera ninguna factura de presupuesto.
// El servidor valida el IBAN (módulo 97) y lo guarda sin espacios.
// =============================================================================

const TRANSFER_ERROR_LABEL: Record<string, string> = {
  invalid_iban: 'El IBAN no es válido: revisa que esté completo y sin errores; empieza por el país (ES…) y lleva todos sus dígitos.',
  invalid_holder: 'Indica el titular de la cuenta.',
  invalid_body: 'Indica el titular y el IBAN.',
  unauthorized: 'Tu sesión expiró — vuelve a iniciar sesión.',
  service_unavailable: 'No disponible en este momento.',
  internal_error: 'Algo falló en el servidor. Si persiste, contacta con el equipo técnico.',
};

export function WebTransferSettingsPanel({
  initialHolder,
  initialIban,
}: {
  initialHolder: string | null;
  /** Ya en grupos de 4. */
  initialIban: string | null;
}) {
  const router = useRouter();
  const [holder, setHolder] = useState(initialHolder ?? '');
  const [iban, setIban] = useState(initialIban ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [stepUp, setStepUp] = useState(false);

  const isComplete = holder.trim() !== '' && iban.trim() !== '';
  const missing = !initialHolder || !initialIban;

  async function save() {
    setError(null);
    setSaved(false);
    if (!isComplete) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/portal/settings/web', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transferHolder: holder, transferIban: iban }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      // Cambiar la cuenta pide el código TOTP (ver la ruta): se pide y se
      // reintenta, como al marcar un pago.
      if (res.status === 403 && body.error === 'totp_step_up_required') {
        setStepUp(true);
        return;
      }
      if (!res.ok) {
        setError((body.error && TRANSFER_ERROR_LABEL[body.error]) || 'No se pudo guardar.');
        return;
      }
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(`Error de red: ${err instanceof Error ? err.message : 'desconocido'}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card space-y-4" aria-label="Cuenta para las transferencias" data-testid="web-transfer-settings-card">
      <div>
        <p className="font-semibold">Cuenta para las transferencias</p>
        <p className="mt-1 text-xs text-kairikos-muted">
          Las webs por presupuesto se pagan por transferencia, en los pagos que diga cada presupuesto (50/25/25 por
          defecto). Estos datos salen en cada factura, en el correo que la acompaña y en el portal del cliente, con el
          número de factura como concepto.
        </p>
      </div>
      {missing ? (
        <p className="text-sm text-kairikos-danger" data-testid="web-transfer-missing">
          Falta la cuenta: hasta que la guardes no se puede generar ninguna factura de presupuesto.
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="web-transfer-holder">
            Titular
          </label>
          <input
            id="web-transfer-holder"
            type="text"
            className="input"
            autoComplete="off"
            value={holder}
            onChange={(e) => setHolder(e.target.value)}
            data-testid="web-transfer-holder-input"
          />
        </div>
        <div>
          <label className="label" htmlFor="web-transfer-iban">
            IBAN
          </label>
          <input
            id="web-transfer-iban"
            type="text"
            className="input font-mono"
            autoComplete="off"
            spellCheck={false}
            placeholder="ES00 0000 0000 0000 0000 0000"
            value={iban}
            onChange={(e) => setIban(e.target.value)}
            data-testid="web-transfer-iban-input"
          />
        </div>
      </div>
      <button type="button" className="btn-primary" disabled={!isComplete || saving} onClick={save} data-testid="web-transfer-save">
        {saving ? 'Guardando…' : 'Guardar cuenta'}
      </button>
      {error ? <p className="text-sm text-kairikos-danger">{error}</p> : null}
      {saved && !error ? <p className="text-sm text-kairikos-success">Guardado.</p> : null}
      {stepUp ? (
        <TotpStepUpModal
          onCancel={() => setStepUp(false)}
          onVerified={() => {
            setStepUp(false);
            void save();
          }}
        />
      ) : null}
    </section>
  );
}

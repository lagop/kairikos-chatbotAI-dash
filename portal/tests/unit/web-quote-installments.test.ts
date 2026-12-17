// =============================================================================
// 17/12/2026 — src/lib/web-quote-installments.ts: los pagos por transferencia
// de un presupuesto de web (50/25/25 por defecto, editables).
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_INSTALLMENT_PERCENTS,
  formatInstallmentPercents,
  installmentHint,
  installmentLabel,
  installmentsError,
  invoiceRoleFor,
  nextInstallmentIndex,
  openInstallmentIndex,
  paidInstallmentsFor,
  parseInstallmentPercents,
  paymentScheduleLine,
  resolveInstallmentPercents,
  resolveInstallments,
  validateInstallmentPercents,
  webQuoteStatusLabel,
} from '@/lib/web-quote-installments';

describe('validateInstallmentPercents', () => {
  it('acepta 50/25/25, 50/50, 100 y cuatro pagos', () => {
    expect(validateInstallmentPercents([...DEFAULT_INSTALLMENT_PERCENTS])).toBe(true);
    expect(validateInstallmentPercents([50, 50])).toBe(true);
    expect(validateInstallmentPercents([100])).toBe(true);
    expect(validateInstallmentPercents([25, 25, 25, 25])).toBe(true);
  });

  it.each([
    ['vacío', []],
    ['más de 4 pagos', [20, 20, 20, 20, 20]],
    ['que no suma 100', [50, 25, 20]],
    ['que se pasa de 100', [60, 50]],
    ['con un 0', [100, 0]],
    ['con un negativo', [110, -10]],
    ['con decimales', [50.5, 49.5]],
    ['con texto', ['50', '50']],
  ])('rechaza un reparto %s', (_label, value) => {
    expect(validateInstallmentPercents(value)).toBe(false);
  });

  it('rechaza lo que no es una lista', () => {
    expect(validateInstallmentPercents(null)).toBe(false);
    expect(validateInstallmentPercents('50/50')).toBe(false);
  });
});

describe('parseInstallmentPercents / formatInstallmentPercents', () => {
  it('lee 50/25/25 con o sin espacios, comas o %', () => {
    expect(parseInstallmentPercents('50/25/25')).toEqual([50, 25, 25]);
    expect(parseInstallmentPercents(' 50 / 50 ')).toEqual([50, 50]);
    expect(parseInstallmentPercents('50%, 25%, 25%')).toEqual([50, 25, 25]);
    expect(parseInstallmentPercents('100')).toEqual([100]);
  });

  it('null si no son números', () => {
    expect(parseInstallmentPercents('')).toBeNull();
    expect(parseInstallmentPercents('mitad/mitad')).toBeNull();
    expect(parseInstallmentPercents('50.5/49.5')).toBeNull();
  });

  it('formatea con barras', () => {
    expect(formatInstallmentPercents([50, 25, 25])).toBe('50/25/25');
  });
});

describe('resolveInstallments', () => {
  it('50/25/25 de 2.850 € → 1.425 + 712,50 + 712,50', () => {
    expect(resolveInstallments({ amountCents: 285000, depositCents: null, installmentPercents: [50, 25, 25] })).toEqual([
      142500, 71250, 71250,
    ]);
  });

  it('el último pago se lleva el redondeo: siempre suman el total', () => {
    const cents = resolveInstallments({ amountCents: 100001, depositCents: null, installmentPercents: [33, 33, 34] });
    expect(cents).toEqual([33000, 33000, 34001]);
    expect(cents.reduce((a, b) => a + b, 0)).toBe(100001);

    const odd = resolveInstallments({ amountCents: 99999, depositCents: null, installmentPercents: [50, 25, 25] });
    expect(odd).toEqual([49999, 24999, 25001]);
    expect(odd.reduce((a, b) => a + b, 0)).toBe(99999);
  });

  it('presupuesto anterior con adelanto en euros: adelanto + saldo', () => {
    expect(resolveInstallments({ amountCents: 87500, depositCents: 30000, installmentPercents: [] })).toEqual([30000, 57500]);
  });

  it('sin porcentajes ni adelanto (o con la columna sin leer): un solo pago', () => {
    expect(resolveInstallments({ amountCents: 99900, depositCents: null, installmentPercents: [] })).toEqual([99900]);
    expect(resolveInstallments({ amountCents: 99900, depositCents: undefined as unknown as null, installmentPercents: undefined })).toEqual([
      99900,
    ]);
  });

  it('los porcentajes mandan sobre un adelanto que se hubiera quedado', () => {
    expect(resolveInstallments({ amountCents: 100000, depositCents: 30000, installmentPercents: [50, 50] })).toEqual([50000, 50000]);
  });
});

describe('resolveInstallmentPercents', () => {
  it('devuelve los guardados', () => {
    expect(resolveInstallmentPercents({ amountCents: 1, depositCents: null, installmentPercents: [50, 25, 25] })).toEqual([50, 25, 25]);
  });

  it('para un adelanto antiguo, los calcula redondeados', () => {
    expect(resolveInstallmentPercents({ amountCents: 87500, depositCents: 30000, installmentPercents: [] })).toEqual([34, 66]);
  });

  it('pago único: 100', () => {
    expect(resolveInstallmentPercents({ amountCents: 99900, depositCents: null, installmentPercents: [] })).toEqual([100]);
  });
});

describe('installmentsError', () => {
  it('null con un reparto válido', () => {
    expect(installmentsError(285000, [50, 25, 25])).toBeNull();
    expect(installmentsError(0, [100])).toBeNull();
  });

  it('rechaza un presupuesto de 1 céntimo en tres pagos (dos serían de 0 €)', () => {
    expect(installmentsError(1, [50, 25, 25])).toBe('invalid_installments');
    expect(installmentsError(3, [50, 25, 25])).toBe('invalid_installments');
    expect(installmentsError(4, [50, 25, 25])).toBeNull();
  });

  it('rechaza porcentajes inválidos', () => {
    expect(installmentsError(100000, [50, 40])).toBe('invalid_installments');
  });
});

describe('etiquetas y papeles', () => {
  it('installmentHint', () => {
    expect([1, 2, 3].map((i) => installmentHint(i, 3))).toEqual(['al firmar', 'al aprobar el diseño', 'antes de publicar']);
    expect([1, 2].map((i) => installmentHint(i, 2))).toEqual(['al firmar', 'antes de publicar']);
    expect(installmentHint(1, 1)).toBe('al aceptar');
    expect(installmentHint(2, 4)).toBe('');
  });

  it('installmentLabel', () => {
    expect(installmentLabel(1, 1)).toBe('Pago único');
    expect(installmentLabel(2, 3)).toBe('Pago 2 de 3');
  });

  it('invoiceRoleFor: full / deposit / installment / final', () => {
    expect(invoiceRoleFor(1, 1)).toBe('full');
    expect(invoiceRoleFor(1, 3)).toBe('deposit');
    expect(invoiceRoleFor(2, 3)).toBe('installment');
    expect(invoiceRoleFor(3, 3)).toBe('final');
    expect(invoiceRoleFor(2, 2)).toBe('final');
  });

  it('nextInstallmentIndex: max(1, cobrados) + 1', () => {
    expect(nextInstallmentIndex(0)).toBe(2);
    expect(nextInstallmentIndex(1)).toBe(2);
    expect(nextInstallmentIndex(2)).toBe(3);
  });

  it('openInstallmentIndex: qué pago tiene la factura abierta', () => {
    expect(openInstallmentIndex('invoiced', 0)).toBe(1);
    expect(openInstallmentIndex('invoiced_deposit', 0)).toBe(1);
    expect(openInstallmentIndex('invoiced_final', 1)).toBe(2);
    expect(openInstallmentIndex('invoiced_final', 2)).toBe(3);
    expect(openInstallmentIndex('deposit_paid', 1)).toBeNull();
    expect(openInstallmentIndex('paid', 3)).toBeNull();
  });

  it('paidInstallmentsFor', () => {
    expect(paidInstallmentsFor('accepted', 0, 3)).toBe(0);
    expect(paidInstallmentsFor('deposit_paid', 0, 2)).toBe(1);
    expect(paidInstallmentsFor('invoiced_final', 2, 3)).toBe(2);
    expect(paidInstallmentsFor('paid', 0, 3)).toBe(3);
  });

  it('webQuoteStatusLabel dice en qué pago va', () => {
    expect(webQuoteStatusLabel('invoiced_deposit', 0, 3)).toBe('Pago 1 de 3 facturado');
    expect(webQuoteStatusLabel('deposit_paid', 1, 3)).toBe('Pago 1 de 3 recibido');
    expect(webQuoteStatusLabel('invoiced_final', 1, 3)).toBe('Pago 2 de 3 facturado');
    expect(webQuoteStatusLabel('deposit_paid', 2, 3)).toBe('Pago 2 de 3 recibido');
    expect(webQuoteStatusLabel('invoiced_final', 2, 3)).toBe('Pago 3 de 3 facturado');
    expect(webQuoteStatusLabel('paid', 3, 3)).toBe('Pagado');
    expect(webQuoteStatusLabel('draft', 0, 3)).toBe('Borrador');
  });
});

describe('paymentScheduleLine', () => {
  it('tres pagos con su cuándo y su importe', () => {
    const line = paymentScheduleLine({ amountCents: 285000, depositCents: null, installmentPercents: [50, 25, 25], currency: 'eur' });
    expect(line).toMatch(
      /^Pagos por transferencia: 50 % al firmar \(1\.?425,00\s€\), 25 % al aprobar el diseño \(712,50\s€\) y 25 % antes de publicar \(712,50\s€\)\.$/,
    );
  });

  it('dos pagos', () => {
    const line = paymentScheduleLine({ amountCents: 100000, depositCents: null, installmentPercents: [50, 50], currency: 'eur' });
    expect(line).toMatch(/^Pagos por transferencia: 50 % al firmar \(500,00\s€\) y 50 % antes de publicar \(500,00\s€\)\.$/);
  });

  it('pago único', () => {
    expect(paymentScheduleLine({ amountCents: 99900, depositCents: null, installmentPercents: [100], currency: 'eur' })).toBe(
      'Un solo pago por transferencia al aceptar.',
    );
  });

  it('cuatro pagos: sin calendario, solo % e importe', () => {
    const line = paymentScheduleLine({ amountCents: 100000, depositCents: null, installmentPercents: [25, 25, 25, 25], currency: 'eur' });
    expect(line).toMatch(/^Pagos por transferencia: 25 % \(250,00\s€\), 25 % \(250,00\s€\), 25 % \(250,00\s€\) y 25 % \(250,00\s€\)\.$/);
  });
});

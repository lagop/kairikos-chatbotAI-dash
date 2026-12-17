// =============================================================================
// Unit tests for src/lib/web-quote-email.ts.
//
// Resend itself is loaded via a dynamic `(0, eval)('require')` (see the
// file's own header comment — deliberate, to dodge Edge/webpack bundling
// of the SDK) rather than a static import, so — same as
// review-request-campaign.test.ts — these tests exercise the real
// no-RESEND_API_KEY / no-recipient skip branches (never actually
// invoking Resend) plus the pure content-builder functions, which cover
// the copy/formatting logic without touching the network layer at all.
// =============================================================================

import { describe, it, expect, beforeEach } from 'vitest';
import {
  sendWebQuoteSentEmail,
  sendWebQuoteInvoiceEmail,
  buildWebQuoteSentEmail,
  buildWebQuoteInvoiceEmail,
  buildCustomCareOfferEmail,
  sendCustomCareOfferEmail,
} from '@/lib/web-quote-email';

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
});

// IBAN de ejemplo estándar (no es una cuenta real).
const TRANSFER = { holder: 'Kairikos Ejemplo', iban: 'ES9121000418450200051332' };

describe('sendWebQuoteSentEmail — skip branches', () => {
  it('skips with reason no_recipient when "to" has no @', async () => {
    const result = await sendWebQuoteSentEmail({
      to: '',
      businessName: 'Peluquería Aurora',
      amountCents: 99900,
      currency: 'eur',
      description: 'Sitio web a medida',
    });
    expect(result).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_recipient' });
  });

  it('skips with reason no_api_key when RESEND_API_KEY is not configured', async () => {
    const result = await sendWebQuoteSentEmail({
      to: 'aurora@example.com',
      businessName: 'Peluquería Aurora',
      amountCents: 99900,
      currency: 'eur',
      description: 'Sitio web a medida',
    });
    expect(result).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_api_key' });
  });
});

describe('sendWebQuoteInvoiceEmail — skip branches', () => {
  it('skips with reason no_recipient when "to" has no @', async () => {
    const result = await sendWebQuoteInvoiceEmail({
      to: 'not-an-email',
      businessName: 'Peluquería Aurora',
      amountCents: 40000,
      currency: 'eur',
      installment: 1,
      installments: 3,
      invoiceNumber: null,
      invoicePdfUrl: null,
      transfer: TRANSFER,
    });
    expect(result).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_recipient' });
  });

  it('skips with reason no_api_key when RESEND_API_KEY is not configured', async () => {
    const result = await sendWebQuoteInvoiceEmail({
      to: 'aurora@example.com',
      businessName: 'Peluquería Aurora',
      amountCents: 40000,
      currency: 'eur',
      installment: 3,
      installments: 3,
      invoiceNumber: null,
      invoicePdfUrl: null,
      transfer: TRANSFER,
    });
    expect(result).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_api_key' });
  });
});

describe('buildWebQuoteSentEmail', () => {
  // 17/12/2026 — el calendario de pagos va en el correo del presupuesto.
  it('con 50/25/25, dice los tres pagos por transferencia con su importe y cuándo', () => {
    const rendered = buildWebQuoteSentEmail({
      businessName: 'Aurora',
      amountCents: 285000,
      currency: 'eur',
      description: 'Web Premium',
      monthlyCents: null,
      monthlyStartsAfterMonths: 12,
      installmentPercents: [50, 25, 25],
      depositCents: null,
    });
    const expected = new RegExp(
      'Pagos por transferencia: 50 % al firmar \\(1\\.?425,00\\s€\\), 25 % al aprobar el diseño \\(712,50\\s€\\) y 25 % antes de publicar \\(712,50\\s€\\)\\.',
    );
    expect(rendered.text).toMatch(expected);
    expect(rendered.html).toMatch(expected);
  });

  it('con pago único, lo dice en una línea', () => {
    const rendered = buildWebQuoteSentEmail({
      businessName: 'Aurora',
      amountCents: 99900,
      currency: 'eur',
      description: 'Web',
      monthlyCents: null,
      monthlyStartsAfterMonths: 12,
      installmentPercents: [100],
      depositCents: null,
    });
    expect(rendered.text).toContain('Un solo pago por transferencia al aceptar.');
  });

  it('includes the formatted amount and description in subject/text/html', () => {
    const rendered = buildWebQuoteSentEmail({
      businessName: 'Peluquería Aurora',
      amountCents: 99900,
      currency: 'eur',
      description: 'Sitio web a medida — 5 páginas',
      monthlyCents: null,
      monthlyStartsAfterMonths: 12,
    });
    expect(rendered.subject).toContain('999,00');
    expect(rendered.text).toContain('Peluquería Aurora');
    expect(rendered.text).toContain('Sitio web a medida — 5 páginas');
    expect(rendered.html).toContain('Sitio web a medida — 5 páginas');
    expect(rendered.html).toContain('/portal/web');
  });

  it('escapes HTML-significant characters from the description', () => {
    const rendered = buildWebQuoteSentEmail({
      businessName: 'Aurora & Co',
      amountCents: 10000,
      currency: 'eur',
      description: '<script>alert(1)</script>',
      monthlyCents: null,
      monthlyStartsAfterMonths: 12,
    });
    expect(rendered.html).not.toContain('<script>alert(1)</script>');
    expect(rendered.html).toContain('&lt;script&gt;');
  });

  // 11/11/2026 — mantenimiento a medida.
  it('con cuota, dice cuánto y desde cuándo se cobra', () => {
    const rendered = buildWebQuoteSentEmail({
      businessName: 'Aurora',
      amountCents: 250000,
      currency: 'eur',
      description: 'Web premium',
      monthlyCents: 8900,
      monthlyStartsAfterMonths: 12,
    });
    for (const body of [rendered.text, rendered.html]) {
      expect(body).toContain('89,00');
      expect(body).toContain('Los 12 primeros meses van incluidos');
    }
  });

  it('sin cuota, dice que no hay mantenimiento y qué pasa con la web', () => {
    const rendered = buildWebQuoteSentEmail({
      businessName: 'Aurora',
      amountCents: 250000,
      currency: 'eur',
      description: 'Web premium',
      monthlyCents: null,
      monthlyStartsAfterMonths: 12,
    });
    for (const body of [rendered.text, rendered.html]) {
      expect(body).toContain('Sin mantenimiento');
      expect(body).toContain('te entregamos la web');
    }
  });
});

describe('buildWebQuoteInvoiceEmail', () => {
  // 17/12/2026 — pago por transferencia: datos de la cuenta, concepto y PDF;
  // nada de «Pagar factura» con tarjeta ni «escríbenos para transferir».
  const BASE = {
    businessName: 'Peluquería Aurora',
    amountCents: 71250,
    currency: 'eur',
    installment: 2,
    installments: 3,
    invoiceNumber: 'KAI-0002',
    invoicePdfUrl: 'https://pay.stripe.com/invoice/acct_1/test/pdf',
    transfer: TRANSFER,
  };

  it('nombra el pago y da titular, IBAN en grupos de 4, importe, concepto y el PDF', () => {
    const rendered = buildWebQuoteInvoiceEmail(BASE);
    expect(rendered.subject).toContain('La factura del pago 2 de 3 está lista');
    expect(rendered.subject).toContain('712,50');
    for (const body of [rendered.text, rendered.html]) {
      expect(body).toContain('Kairikos Ejemplo');
      expect(body).toContain('ES91 2100 0418 4502 0005 1332');
      expect(body).toContain('KAI-0002');
      expect(body).toContain('712,50');
      expect(body).toContain('https://pay.stripe.com/invoice/acct_1/test/pdf');
      expect(body).not.toContain('Pagar factura');
      expect(body).not.toContain('pagarla online');
      expect(body).not.toContain('¿Prefieres pagar por transferencia o efectivo?');
    }
  });

  it('pago único: «Tu factura»', () => {
    const rendered = buildWebQuoteInvoiceEmail({ ...BASE, installment: 1, installments: 1 });
    expect(rendered.subject.startsWith('Tu factura está lista')).toBe(true);
  });

  it('sin número ni PDF todavía: concepto genérico y enlace al portal', () => {
    const rendered = buildWebQuoteInvoiceEmail({ ...BASE, invoiceNumber: null, invoicePdfUrl: null });
    expect(rendered.text).toContain('Concepto: el número de la factura');
    expect(rendered.html).toContain('/portal/web');
    expect(rendered.html).not.toContain('stripe.com');
  });

  it('escapa el titular en el HTML', () => {
    const rendered = buildWebQuoteInvoiceEmail({ ...BASE, transfer: { ...TRANSFER, holder: 'A & <B>' } });
    expect(rendered.html).toContain('A &amp; &lt;B&gt;');
  });
});

// 10/11/2026 — oferta de mantenimiento «solo mantenimiento».
describe('buildCustomCareOfferEmail', () => {
  const BASE = { businessName: 'Aurora & Co', priceCents: 4900, currency: 'eur', trialMonths: 0, webClientProductId: 'cp_web_1' };

  it('dice el precio, cómo activarlo y enlaza a la página de SU web', () => {
    const r = buildCustomCareOfferEmail(BASE);
    expect(r.subject).toContain('49,00');
    expect(r.text).toContain('guarda tu tarjeta');
    expect(r.text).toContain('La primera cuota se cobra al activarlo');
    expect(r.text).toContain('Sin permanencia');
    expect(r.text).toMatch(/\/portal\/web\/cp_web_1$/m);
    expect(r.html).toContain('/portal/web/cp_web_1');
    expect(r.html).toContain('Aurora &amp; Co');
  });

  it('con meses sin cobrar, los cuenta desde la activación y no da una fecha', () => {
    const r = buildCustomCareOfferEmail({ ...BASE, trialMonths: 12 });
    expect(r.text).toContain('no se te cobra nada: la primera cuota llega 12 meses después');
    expect(r.text).not.toMatch(/\b20\d\d\b/);
    expect(buildCustomCareOfferEmail({ ...BASE, trialMonths: 1 }).text).toContain('al mes siguiente');
  });

  it('sin clave de Resend no envía, y lo dice', async () => {
    const res = await sendCustomCareOfferEmail({ ...BASE, to: 'cliente@example.com' });
    expect(res).toEqual({ ok: true, skipped: true, messageId: null, reason: 'no_api_key' });
  });
});

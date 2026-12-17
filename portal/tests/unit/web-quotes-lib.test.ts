// =============================================================================
// Unit tests for the pure helpers added to src/lib/web-quotes.ts in
// WebQuote v2: canVoidInvoice. (resolveDepositPlan se sustituyó el 17/12/2026
// por resolveInstallments — ver web-quote-installments.test.ts.)
// =============================================================================

import { describe, it, expect } from 'vitest';
import { canVoidInvoice } from '@/lib/web-quotes';

describe('canVoidInvoice', () => {
  it('allows invoiced/invoiced_deposit/invoiced_final', () => {
    expect(canVoidInvoice('invoiced')).toBe(true);
    expect(canVoidInvoice('invoiced_deposit')).toBe(true);
    expect(canVoidInvoice('invoiced_final')).toBe(true);
  });

  it('rejects every other status, including deposit_paid and paid (no refund path)', () => {
    for (const status of ['draft', 'sent', 'accepted', 'deposit_paid', 'paid', 'cancelled']) {
      expect(canVoidInvoice(status)).toBe(false);
    }
  });
});

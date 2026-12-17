// =============================================================================
// 17/12/2026 — src/lib/web-transfer.ts: la cuenta de la transferencia de las
// webs por presupuesto. Solo IBAN de ejemplo estándar (no son cuentas reales).
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  WEB_SALES_SETTINGS_SINGLETON_ID,
  formatIban,
  getWebTransferDetails,
  getWebTransferSettings,
  isValidIban,
  normalizeIban,
  transferInvoiceFooter,
  updateWebTransferDetails,
} from '@/lib/web-transfer';

const EXAMPLE_IBAN = 'ES9121000418450200051332';

describe('normalizeIban / formatIban', () => {
  it('quita espacios y guiones y pasa a mayúsculas', () => {
    expect(normalizeIban(' es91 2100-0418 4502 0005 1332 ')).toBe(EXAMPLE_IBAN);
  });

  it('agrupa de 4 en 4', () => {
    expect(formatIban(EXAMPLE_IBAN)).toBe('ES91 2100 0418 4502 0005 1332');
    expect(formatIban('GB82WEST12345698765432')).toBe('GB82 WEST 1234 5698 7654 32');
  });
});

describe('isValidIban (ISO 13616, módulo 97)', () => {
  it.each([EXAMPLE_IBAN, 'GB82WEST12345698765432', 'DE89370400440532013000', 'FR1420041010050500013M02606'])('acepta %s', (iban) => {
    expect(isValidIban(iban)).toBe(true);
  });

  it.each([
    ['un dígito cambiado', 'ES9121000418450200051333'],
    ['dos dígitos intercambiados', 'ES9121000418450200051323'],
    ['sin país', '9121000418450200051332'],
    ['demasiado corto', 'ES91210004'],
    ['con espacios (sin normalizar)', 'ES91 2100 0418 4502 0005 1332'],
    ['en minúsculas (sin normalizar)', 'es9121000418450200051332'],
    ['vacío', ''],
  ])('rechaza uno %s', (_label, iban) => {
    expect(isValidIban(iban)).toBe(false);
  });
});

describe('transferInvoiceFooter', () => {
  it('titular, IBAN agrupado y el concepto', () => {
    expect(transferInvoiceFooter({ holder: 'Kairikos Ejemplo', iban: EXAMPLE_IBAN })).toBe(
      'Pago por transferencia a Kairikos Ejemplo, IBAN ES91 2100 0418 4502 0005 1332. En el concepto, indica el número de esta factura.',
    );
  });
});

describe('lectura y guardado en WebSalesSettings', () => {
  const findUnique = vi.fn();
  const upsert = vi.fn();
  const prisma = { webSalesSettings: { findUnique, upsert } } as unknown as PrismaClient;

  beforeEach(() => {
    findUnique.mockReset();
    upsert.mockReset().mockResolvedValue({});
  });

  it('getWebTransferDetails: null sin fila, sin titular o sin IBAN', async () => {
    findUnique.mockResolvedValueOnce(null);
    expect(await getWebTransferDetails(prisma)).toBeNull();
    findUnique.mockResolvedValueOnce({ transferHolder: 'Kairikos Ejemplo', transferIban: null });
    expect(await getWebTransferDetails(prisma)).toBeNull();
    findUnique.mockResolvedValueOnce({ transferHolder: ' ', transferIban: EXAMPLE_IBAN });
    expect(await getWebTransferDetails(prisma)).toBeNull();
  });

  it('getWebTransferDetails: lee la fila singleton', async () => {
    findUnique.mockResolvedValueOnce({ transferHolder: 'Kairikos Ejemplo', transferIban: EXAMPLE_IBAN });
    expect(await getWebTransferDetails(prisma)).toEqual({ holder: 'Kairikos Ejemplo', iban: EXAMPLE_IBAN });
    expect(findUnique.mock.calls[0][0].where).toEqual({ id: WEB_SALES_SETTINGS_SINGLETON_ID });
  });

  it('getWebTransferSettings: el IBAN guardado, ya agrupado', async () => {
    findUnique.mockResolvedValueOnce({ transferHolder: 'Kairikos Ejemplo', transferIban: EXAMPLE_IBAN });
    expect(await getWebTransferSettings(prisma)).toEqual({ holder: 'Kairikos Ejemplo', iban: 'ES91 2100 0418 4502 0005 1332' });
  });

  it('updateWebTransferDetails: guarda el IBAN normalizado y quién lo cambió', async () => {
    const result = await updateWebTransferDetails(
      prisma,
      { holder: '  Kairikos Ejemplo ', iban: 'es91 2100 0418 4502 0005 1332' },
      'op@example.com',
    );
    expect(result).toEqual({ ok: true, details: { holder: 'Kairikos Ejemplo', iban: EXAMPLE_IBAN } });
    expect(upsert).toHaveBeenCalledWith({
      where: { id: WEB_SALES_SETTINGS_SINGLETON_ID },
      create: { id: WEB_SALES_SETTINGS_SINGLETON_ID, transferHolder: 'Kairikos Ejemplo', transferIban: EXAMPLE_IBAN, updatedBy: 'op@example.com' },
      update: { transferHolder: 'Kairikos Ejemplo', transferIban: EXAMPLE_IBAN, updatedBy: 'op@example.com' },
    });
  });

  it('updateWebTransferDetails: rechaza un IBAN mal copiado sin guardar nada', async () => {
    expect(await updateWebTransferDetails(prisma, { holder: 'Kairikos Ejemplo', iban: 'ES9121000418450200051333' }, null)).toEqual({
      ok: false,
      error: 'invalid_iban',
    });
    expect(await updateWebTransferDetails(prisma, { holder: '   ', iban: EXAMPLE_IBAN }, null)).toEqual({
      ok: false,
      error: 'invalid_holder',
    });
    expect(upsert).not.toHaveBeenCalled();
  });
});

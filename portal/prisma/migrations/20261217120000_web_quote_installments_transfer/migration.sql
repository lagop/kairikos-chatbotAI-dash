-- 17/12/2026 — Web Premium por transferencia en varios pagos (50/25/25 por
-- defecto, editables por presupuesto) y la cuenta a la que se transfiere.
-- Ver los comentarios de WebQuote y WebSalesSettings en prisma/schema.prisma.
-- WebQuote no tiene @@map: la tabla se llama así, con mayúsculas.

ALTER TABLE "WebQuote" ADD COLUMN "installment_percents" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "WebQuote" ADD COLUMN "installments_paid" INTEGER NOT NULL DEFAULT 0;

-- Los presupuestos con adelanto que ya lo cobraron: deposit_paid (falta
-- facturar el saldo) e invoiced_final (saldo facturado, sin cobrar). Con el
-- contador a 0, el siguiente pago se calcularía igual (max(1, pagados) + 1),
-- pero la ficha diría «0 pagos recibidos» de un adelanto que sí se cobró.
UPDATE "WebQuote" SET "installments_paid" = 1 WHERE "status" IN ('deposit_paid', 'invoiced_final');

ALTER TABLE "web_sales_settings" ADD COLUMN "transfer_holder" TEXT;
ALTER TABLE "web_sales_settings" ADD COLUMN "transfer_iban" TEXT;

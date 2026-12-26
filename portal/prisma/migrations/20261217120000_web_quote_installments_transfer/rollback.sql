-- Rollback: quita los pagos por transferencia. Se pierden los porcentajes de
-- cada presupuesto, cuántos pagos lleva cobrados y la cuenta de la
-- transferencia. Los presupuestos que ya estuvieran en varios pagos vuelven
-- a leerse como pago único (o con su adelanto antiguo, si lo tenían): antes
-- de volver atrás, revisar los que estén entre invoiced_deposit y paid.

ALTER TABLE "web_sales_settings" DROP COLUMN IF EXISTS "transfer_iban";
ALTER TABLE "web_sales_settings" DROP COLUMN IF EXISTS "transfer_holder";

ALTER TABLE "WebQuote" DROP COLUMN IF EXISTS "installments_paid";
ALTER TABLE "WebQuote" DROP COLUMN IF EXISTS "installment_percents";

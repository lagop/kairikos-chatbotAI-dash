-- Auditoría del 26/12/2026 — la sesión de Stripe Checkout de cada contratación.
-- Ver el comentario de ClientProduct.checkoutSessionId.
ALTER TABLE "ClientProduct" ADD COLUMN IF NOT EXISTS "checkout_session_id" TEXT;

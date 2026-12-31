-- 31/12/2026 — Llamadas se queda con dos planes: Esencial y Autónomo.
--
-- Equipo (249 €) y Empresa (399 €) anunciaban tres líneas, reparto de avisos y
-- centralita, y nada de eso está construido: una suscripción tiene UN número
-- (VirtualNumber.subscription_id es único) y UN WhatsApp al que avisar
-- (RecallSubscription.owner_whatsapp). Se cobraba más por lo mismo que Autónomo.
-- Dejan de estar a la venta hasta que lo estén; las filas y sus precios de
-- Stripe se conservan para poder volver a encenderlos.
--
-- No los tenía contratados nadie (comprobado en producción ese mismo día).
-- is_active solo quita del catálogo: no toca ninguna contratación.
--
-- Los importes nuevos (59 y 89 €/mes) NO van aquí, por lo de siempre: tienen
-- precio en Stripe y se cambian con «Cambiar precio» en
-- /admin/portal/settings/billing, que hace las dos cosas a la vez.
--
-- Idempotente.
UPDATE "Product" SET "is_active" = false
WHERE "code" = 'recall' AND "tier" IN ('team', 'business');

-- 31/12/2026 — cuándo se avisó al cliente de que las reseñas de una ficha que
-- pide reconectar se van a borrar (lib/google-review-retention.ts).
ALTER TABLE "GoogleBusinessConnection" ADD COLUMN "reviews_expiry_notice_at" TIMESTAMP(3);

-- 15/12/2026 — imagen destacada de los artículos del SEO (lib/seo-draft-image.ts).
-- SeoContentDraft no tiene @@map: la tabla se llama así, con mayúsculas.

ALTER TABLE "SeoContentDraft" ADD COLUMN "image_query" TEXT;
ALTER TABLE "SeoContentDraft" ADD COLUMN "image_candidates" JSONB;

CREATE TABLE "seo_content_draft_image" (
    "id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "page_url" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "wordpress_media_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seo_content_draft_image_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "seo_content_draft_image_draft_id_key" ON "seo_content_draft_image"("draft_id");

ALTER TABLE "seo_content_draft_image" ADD CONSTRAINT "seo_content_draft_image_draft_id_fkey"
    FOREIGN KEY ("draft_id") REFERENCES "SeoContentDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

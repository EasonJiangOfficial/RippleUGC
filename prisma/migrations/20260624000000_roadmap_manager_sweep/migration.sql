-- Roadmap.publishedAt — retro-spam cutoff for the daily manager sweep.
ALTER TABLE "Roadmap" ADD COLUMN "publishedAt" TIMESTAMP(3);

-- BrandMembership.roadmapInactiveAlertedAt — gates the manager "inactive member" alert.
ALTER TABLE "BrandMembership" ADD COLUMN "roadmapInactiveAlertedAt" TIMESTAMP(3);

-- Backfill: stamp every already-published roadmap with NOW() so the FIRST sweep
-- after this deploy treats all pre-existing overdue/inactive members as historical
-- (due/inactivity before the cutoff) and does NOT blast their managers. Only
-- states that arise AFTER deploy will alert.
UPDATE "Roadmap" SET "publishedAt" = NOW() WHERE "published" = true AND "publishedAt" IS NULL;

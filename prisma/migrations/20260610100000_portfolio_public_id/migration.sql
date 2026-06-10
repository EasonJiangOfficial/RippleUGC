-- Additive, guarded: unguessable public token for the portfolio live-data
-- endpoint (GET /api/portfolio/live/[publicId]). Nullable — only portfolios
-- that opt into account-driven live examples get one (32-hex random,
-- generated at submit time). Existing rows keep NULL and are unaffected.
ALTER TABLE "Portfolio" ADD COLUMN IF NOT EXISTS "publicId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Portfolio_publicId_key" ON "Portfolio"("publicId");

-- Marketplace editor overlay for creators with no Portfolio row.
-- Public-safe JSON only: niches, publicEmail, display toggles. Never login email.
ALTER TABLE "User" ADD COLUMN "marketplaceProfile" JSONB;

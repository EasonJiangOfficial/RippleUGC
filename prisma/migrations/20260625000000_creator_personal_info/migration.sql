-- Leader-entered personal info on the per-community membership.
-- BrandMembership predates the RLS-lockdown migration
-- (20260609110000_enable_rls_all_public_tables), so it already has RLS enabled +
-- anon/authenticated revoked; these new nullable columns inherit that — no new
-- RLS needed. The Prisma `postgres` owner the app connects as bypasses RLS.
ALTER TABLE "BrandMembership" ADD COLUMN "phone" TEXT;
ALTER TABLE "BrandMembership" ADD COLUMN "meetingDayOfWeek" INTEGER;
ALTER TABLE "BrandMembership" ADD COLUMN "meetingTime" TEXT;
ALTER TABLE "BrandMembership" ADD COLUMN "portfolioUrl" TEXT;

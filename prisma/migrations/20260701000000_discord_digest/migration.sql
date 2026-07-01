-- Daily per-creator Discord digest (community + brand).
--
-- Per-creator, leader-configured: when discordDigestEnabled is TRUE the
-- daily-discord-digest worker sends this member's private Discord channel a
-- morning rundown (views / videos / to-dos / roadmap). discordDigestSentDay is
-- the dayIndex (floor(ms/86_400_000)) of the last successful send — the per-day
-- idempotency marker, stamped ONLY after a clean send (mirrors
-- roadmapInactiveAlertedAt). See worker/daily-discord-digest.ts.
ALTER TABLE "BrandMembership" ADD COLUMN "discordDigestEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BrandMembership" ADD COLUMN "discordDigestSentDay" INTEGER;

-- CreatorViewSnapshot: one row per creator per calendar day holding that
-- creator's CUMULATIVE lifetime views at digest time. The digest diffs today's
-- live total against the most recent prior snapshot to report "you gained X
-- views yesterday" — PlatformPost.viewCount is overwritten on each sync and
-- keeps no history, so this is the only source of the day-over-day delta.
-- Per-CREATOR (global), NOT per-membership: unique (creatorId, day) makes the
-- digest's upsert idempotent even when several orgs' digests run the same day.
CREATE TABLE "CreatorViewSnapshot" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "day" INTEGER NOT NULL,
    "totalViews" INTEGER NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CreatorViewSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CreatorViewSnapshot_creatorId_day_key" ON "CreatorViewSnapshot"("creatorId", "day");
CREATE INDEX "CreatorViewSnapshot_creatorId_idx" ON "CreatorViewSnapshot"("creatorId");

ALTER TABLE "CreatorViewSnapshot" ADD CONSTRAINT "CreatorViewSnapshot_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Lock the new table down to match the public-schema RLS pattern
-- (20260630000000_enable_rls_all_public_tables_v3): the schema-level USAGE
-- revoke already blocks anon/authenticated, but enabling per-table RLS +
-- revoking grants is defence-in-depth. The Prisma `postgres` owner bypasses
-- RLS, so the app is unaffected.
ALTER TABLE "CreatorViewSnapshot" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "CreatorViewSnapshot" FROM anon, authenticated;

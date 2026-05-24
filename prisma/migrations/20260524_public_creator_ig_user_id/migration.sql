-- Cache the numeric Instagram user_id alongside each PublicCreator handle.
--
-- Why
-- ───
-- The instagram-looter2 RapidAPI provider (which replaced
-- instagram-scraper-stable-api in this feature branch) takes a numeric
-- IG user_id, NOT a username, on its /user-feeds endpoint. Resolving
-- handle → user_id requires a separate GET /id?username=<handle> call
-- which costs a full RapidAPI request. Without caching, every creator
-- refresh would consume TWO RapidAPI quota slots instead of one — at
-- 100 popular creators × 1 refresh/day = 6,000 extra calls/month.
--
-- Cache rule
-- ──────────
-- Both columns nullable. NULL means "not yet resolved" — the first
-- successful /id call writes both, subsequent refreshes read igUserId
-- directly. `igUserIdResolvedAt` lets us add a TTL later if needed
-- (e.g., handle reuse — IG technically lets a deleted account's handle
-- get re-registered to a different user). For now we treat the cache
-- as permanent unless a /user-feeds call fails with a "user not found"
-- error, at which point lib/scrape/looter2.ts re-resolves once.
--
-- Additive + drift-safe
-- ─────────────────────
-- Pure column ADD with no NOT NULL constraint and no default → instant
-- on Postgres (no table rewrite, no row updates). Existing rows get
-- NULL for both columns; the first time
-- lib/scrape/looter2.ts:resolveInstagramUserId hits an unresolved
-- creator, it backfills via the /id endpoint.
--
-- TIKTOK / YOUTUBE creators ignore these columns — they remain NULL
-- forever. We chose to keep them on PublicCreator (rather than a
-- separate table) because the lookup is on the hot path of every IG
-- refresh and a join would add latency for zero structural benefit.

ALTER TABLE "PublicCreator"
  ADD COLUMN IF NOT EXISTS "igUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "igUserIdResolvedAt" TIMESTAMP(3);

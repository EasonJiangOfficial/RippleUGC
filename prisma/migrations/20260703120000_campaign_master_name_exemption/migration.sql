-- Masters are EXEMPT from the active (userId, name) uniqueness.
--
-- A STANDALONE master campaign is created under the grouping admin
-- (userId = auth.userId) with the cluster's name. The admin is frequently one of
-- the grouped creators, so they already own an ACTIVE campaign with that exact
-- name — which is EXPECTED (it is how a cluster forms). The old partial unique
-- Campaign_userId_name_active_key (WHERE "archivedAt" IS NULL) covered masters
-- too, so the master create hit a P2002 -> the whole grouping transaction
-- aborted -> HTTP 500 "Grouping failed" and nothing got grouped. (The prior
-- app-level 409 guard shipped for this was wrong — it blocked a legitimate,
-- expected grouping; removed alongside this migration.)
--
-- Fix: scope the active-name uniqueness to NON-master rows only, so a master and
-- a regular campaign can share (userId, name). Regular campaigns still cannot
-- duplicate an active (userId, name). Masters are de-duplicated at the
-- application layer (the group route reuses an existing standalone master via
-- findFirst before creating one).
--
-- Loosening only: the new predicate ("archivedAt" IS NULL AND "isMaster" = false)
-- is a strict SUBSET of the old one ("archivedAt" IS NULL), so the unique index
-- always rebuilds on existing data (the old, broader index already guaranteed no
-- duplicates in the subset). Roll-forward only, no data loss.

DROP INDEX IF EXISTS "Campaign_userId_name_active_key";

CREATE UNIQUE INDEX IF NOT EXISTS "Campaign_userId_name_active_key"
  ON "Campaign" ("userId", "name")
  WHERE "archivedAt" IS NULL AND "isMaster" = false;

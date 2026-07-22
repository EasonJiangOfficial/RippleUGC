-- Org-level (role=BRAND, orgType BRAND|COMMUNITY) toggle: whether MEMBERS may
-- see community-WIDE analytics on /community-view/[communityId] (hero KPI
-- totals, Trends/Creators/Content bands, and the peer leaderboard). A member's
-- OWN rank is never hidden by this. Default true preserves current behavior.
--
-- Additive column on an already-RLS-enabled table (User) — no RLS DO-block is
-- needed for an ALTER TABLE ADD COLUMN. Timestamp sorts after the in-flight
-- Wise gate (20260722000000). DO NOT run against a DB — deploy is out-of-band.
ALTER TABLE "User"
  ADD COLUMN "showMemberCommunityAnalytics" BOOLEAN NOT NULL DEFAULT true;

-- Permanent, cross-device dismissal of the sidebar "Join Discord" promo card
-- (components/layout/JoinDiscordCard.tsx). Set once the user hits the card's
-- X, or follows the CTA into Discord — never re-shown after either action.
-- Role/org-agnostic (own User row, no org scoping), mirroring the existing
-- hideDashboardRoadmap/hideDashboardTodos self-hide columns. Default false
-- preserves current behavior for every existing row.
--
-- Additive column on an already-RLS-enabled table (User) — no RLS DO-block is
-- needed for an ALTER TABLE ADD COLUMN. Timestamp sorts after the pay-stack2
-- gate (20260723050000). DO NOT run against a DB — deploy is out-of-band.
ALTER TABLE "User"
  ADD COLUMN "joinDiscordDismissed" BOOLEAN NOT NULL DEFAULT false;

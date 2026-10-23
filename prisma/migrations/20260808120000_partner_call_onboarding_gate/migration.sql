-- Partner onboarding call gate (owner directive 2026-08-08).
--
-- WHY THIS EXISTS
-- On V2 a PRO/MAX scheduled post does not auto-publish: lib/plan/publish-routing.ts
-- routes it EXTERNAL_HANDOFF to a staff-operated Sheet where a human posts it.
-- A human cannot post to a creator's Instagram without being logged into it, so
-- a Ripple partner has to get on a call with the creator and attach their
-- accounts. The owner asked for that call to be forced after campaign creation.
--
-- 1) "SiteSettings"."partnerCallBookingUrl"
--    The admin-editable booking link, SEEDED with a real value rather than NULL.
--    That is deliberate: the gate skips itself when no URL is configured (a
--    forced step with no destination is a locked-out user), so a column that
--    ships empty ships a feature that is 0% reachable. A SIBLING of the
--    existing "brandCalendlyUrl" and not a reuse of it: that one is a BRAND
--    sales/demo booking in the admin's brand-billing group, and pointing one
--    field at both audiences would drop paying creators into a sales funnel and
--    make the two links unchangeable independently.
--
--    The DEFAULT covers rows inserted later; the UPDATE covers the ALREADY
--    SEEDED singleton, because ADD COLUMN ... DEFAULT backfills existing rows in
--    Postgres 11+ but this repo's settings row may predate that assumption on a
--    restored dump. The UPDATE is written IS NULL-guarded so it can never
--    clobber an operator value on a re-run.
--
-- 2) "User"."partnerCallBookedAt"
--    The SELF-ATTESTED marker. The link is a Google appointment schedule, which
--    has no webhook, so a booking is genuinely unobservable; this column records
--    only that the creator pressed "I've booked my call". No backfill and no
--    default: every existing row is legitimately "never attested", and the gate
--    treats an existing connected account as already satisfying it, so an
--    all-NULL column retroactively locks nobody out.
--
-- Both are additive nullable columns on already-RLS-enabled tables, so no RLS
-- DO-block is needed (same shape as 20260803090000_discord_member_provisioning).
-- Timestamp sorts after 20260803120000_edit_request_auto_edit_and_planner_link.
-- DO NOT run against a database -- deploy is out-of-band.

-- 1. Admin-editable booking link, seeded.
ALTER TABLE "SiteSettings"
  ADD COLUMN "partnerCallBookingUrl" TEXT DEFAULT 'https://calendar.app.google/qxYquvptmbEYugkJA';

UPDATE "SiteSettings"
  SET "partnerCallBookingUrl" = 'https://calendar.app.google/qxYquvptmbEYugkJA'
  WHERE "partnerCallBookingUrl" IS NULL;

-- 2. Self-attested booking marker.
ALTER TABLE "User"
  ADD COLUMN "partnerCallBookedAt" TIMESTAMP(3);

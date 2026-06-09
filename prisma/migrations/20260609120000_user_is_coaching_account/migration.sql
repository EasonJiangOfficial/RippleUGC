-- Coaching accounts (team auto-provisioning).
--
-- "isCoachingAccount" marks User rows that were AUTO-PROVISIONED by a brand /
-- community TEAM invite: the invited email had no account, so the invite flow
-- created one with a random, emailed password. The flag records account
-- provenance only — the BrandTeamMember row remains the authoritative coaching
-- link, and the flag is never used for authorization. Post-login routing uses
-- it to land a coach-only login on the org workspace instead of creator
-- onboarding. Existing rows are all organic sign-ups → default false.
ALTER TABLE "User" ADD COLUMN "isCoachingAccount" BOOLEAN NOT NULL DEFAULT false;

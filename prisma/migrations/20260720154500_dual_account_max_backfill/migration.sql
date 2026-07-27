-- Backfill EXISTING dual accounts onto the PERMANENT MAX plan (owner directive:
-- "for a dual account starting from a staff account and creating a creator
-- account, they should be placed on a max plan, only managers and owners, the
-- editors and VAs dont allow them to create creator accounts").
--
-- This is a DATA migration only — no schema change. It closes the CREATE-TIME
-- gap: before this change, POST /api/user/enable-creator granted at most a
-- one-shot 7-day MAX trial (or nothing), so a manager/owner or org owner who
-- had enabled the creator facet before this migration is now sitting on FREE
-- (trial lapsed, effectivePlan resolves FREE, campaigns=1). The route change in
-- this PR fixes NEW enables (permanent MAX via the DUAL_ACCOUNT_SUBSCRIPTION_ID
-- sentinel); this migration is ONLY for rows that predate it.
--
-- SENTINEL: stripeSubscriptionId = 'dual-account-max' is the non-Stripe sentinel
-- (lib/plan.ts DUAL_ACCOUNT_SUBSCRIPTION_ID) handled EXACTLY like the existing
-- 'admin-override' sentinel — non-null so needsTrialDecision / effectivePlan
-- treat the user as "subscribed" (plan=MAX never demotes to FREE), but NOT a
-- real 'sub_' id, so syncPlanFromStripe and every real-payer gate skip it.
-- trialDecisionMade=true belt-and-suspenders: the sentinel already stops the
-- trial gate, and this also clears any lingering "must decide" state.
--
-- TARGET (must satisfy ALL):
--   - isCreatorEnabled = true                       (a dual account),
--   - plan = 'FREE'                                 (not already on a paid/max
--     tier — already-MAX/PRO/ULTRA/ADMIN rows are left untouched),
--   - stripeSubscriptionId IS NULL OR is NOT a real 'sub_' id                 —
--     NEVER overwrite a real Stripe payer's subscription (the ESCAPE '@' makes
--     the '_' in 'sub_' a LITERAL underscore, not a LIKE wildcard). A non-real
--     sentinel value (e.g. 'admin-override') still qualifies — but such a row
--     would not be plan='FREE' in practice, so this is just defense in depth,
--   - the caller is authorized to create a creator account: the org OWNER
--     (User.role = 'BRAND', both brand and community orgs) OR the user holds a
--     Brand/Community team membership whose role is MANAGER or OWNER,
--   - the row is NOT recycle-tainted: none of its ConnectedAccounts (including
--     soft-disconnected ones) carries a social identity fingerprinted
--     (SocialAccountFingerprint) to a DIFFERENT user whose original account is
--     not a real 'sub_' payer. That is EXACTLY the state the anti-trial-recycle
--     rail (lib/connected-account/trial-fingerprint.ts) demotes on — a
--     recycle-demoted throwaway lands as {FREE, no real sub, isCreatorEnabled}
--     and would otherwise be UPGRADED to permanent MAX by this backfill,
--     strictly stronger than the 7-day trial the rail revoked. Mirrors the
--     runtime predicate in lib/connected-account/recycle-taint.ts; a paying
--     original owner (legit transfer) does NOT exclude, and the admin
--     false-positive heal (fingerprint re-point) clears the exclusion.
--
-- NEVER touched (fail closed): editor/VA-only dual accounts (no BRAND role and
-- no MANAGER/OWNER seat) are LEFT on FREE — the gate only blocks NEW creations,
-- it does not revoke accounts editors/VAs created before the gate existed. Real
-- Stripe payers, and any already-MAX/PRO/ULTRA/ADMIN row, are excluded by the
-- plan='FREE' + sub_ guards; rail-demoted rows are excluded by the fingerprint
-- guard. Proof:
-- scripts/backfill-dual-account-max-proof.ts (local docker Postgres).

UPDATE "User" AS u
SET
  "plan" = 'MAX',
  "stripeSubscriptionId" = 'dual-account-max',
  "trialDecisionMade" = true
WHERE u."isCreatorEnabled" = true
  AND u."plan" = 'FREE'
  AND (
    u."stripeSubscriptionId" IS NULL
    OR u."stripeSubscriptionId" NOT LIKE 'sub@_%' ESCAPE '@'
  )
  AND (
    u."role" = 'BRAND'
    OR EXISTS (
      SELECT 1
      FROM "BrandTeamMember" AS m
      WHERE m."userId" = u."id"
        AND m."role" IN ('MANAGER', 'OWNER')
    )
  )
  -- Anti-recycle exclusion: skip any row the trial-recycle rail has acted (or
  -- would act) against — a connected social (soft-disconnected included; no
  -- disconnectedAt filter, so disconnecting can't launder the taint)
  -- fingerprinted to a DIFFERENT user whose original account is not a real
  -- 'sub_' payer (an absent/deleted original counts as non-paying, same as the
  -- rail). Same '@'-escaped LIKE as the payer guard above.
  AND NOT EXISTS (
    SELECT 1
    FROM "ConnectedAccount" AS ca
    JOIN "SocialAccountFingerprint" AS f
      ON f."platform" = ca."platform"
     AND f."platformUserId" = ca."platformUserId"
    WHERE ca."userId" = u."id"
      AND ca."platformUserId" <> ''
      AND f."firstUserId" <> u."id"
      AND NOT EXISTS (
        SELECT 1
        FROM "User" AS fu
        WHERE fu."id" = f."firstUserId"
          AND fu."stripeSubscriptionId" LIKE 'sub@_%' ESCAPE '@'
      )
  );

-- Owner, 2026-10-21: "revert all boosted camapigns to normal, prevent peopel
-- from using boosted or making boosted campaigns". Owner answers 2026-10-21:
-- boosted deals = "Convert + in-app prompt"; credits = "Editing only, no refund".
-- Swello is ending its service, so Boosted posting ends for everyone.
--
-- DATA ONLY. No DDL, no enum change, no new column. The app code in the same PR
-- refuses BOOSTED everywhere; this moves the rows that already exist.
--
-- IDEMPOTENT. Every statement is guarded, so a second run changes 0 rows.
-- `prisma migrate deploy` sends the file as one multi-statement query, which
-- Postgres runs as ONE implicit transaction: it lands all or nothing. So there
-- is no BEGIN/COMMIT, the same as every other data migration here.
-- Raw SQL does not bump "updatedAt" (@updatedAt is client-side).
--
-- Read-only production counts, 2026-10-22 02:33 UTC: 73 unsent boosted-shaped
-- posts (65 SCHEDULED + 8 PENDING_APPROVAL, all past-dated, none with a job, 71
-- without targets), 11 BOOSTED deals (6 active, 5 archived), 12 Swello creator
-- mappings, 0 pending Swello operations. The pre-flight count query for every
-- statement is in docs/V2-DEPLOY-RUNBOOK.md §1.
--
-- UNTOUCHED: PUBLISHED, PARTIALLY_PUBLISHED, FAILED and CANCELLED posts and
-- their targets; PlatformPost and views; SwelloOperation; SwelloAccountMapping
-- (it has no revoke column); CreditAccount and CreditLedgerEntry (no refunds,
-- balances unchanged); User.plan; subscriptions.
--
-- ⚠️ ORDER IS LOAD-BEARING. (a) runs first, so no boosted row is ever sendable.
-- (c1) keys on fulfilment = 'BOOSTED' and the folder's premiumRail, so it must
-- run before (c2) clears premiumRail and (e) flips fulfilment. (d) keys on
-- fulfilment = 'BOOSTED', so it must run before (e) flips it.
-- The app code refuses every Boosted row too, so this file must run only after
-- the new code is live on Vercel and on every Railway worker (runbook §1).

-- (a) Close out every unsent boosted-shaped post. Swello cannot send them any
-- more, and the normal rail must never send an old Boosted row to a creator's
-- own accounts. Each one ends CANCELLED with one readable line in its post log.
-- The data-modifying CTEs run once each, so the targets and the log row move
-- with exactly the posts this statement cancels, and a second run finds none.
WITH closed AS (
  UPDATE "ScheduledPost"
  SET "status" = 'CANCELLED',
      "publishJobId" = NULL
  WHERE "status" IN ('SCHEDULED', 'PENDING_APPROVAL')
    AND ("premiumRail" = true OR "publishTransport" IN ('SWELLO', 'SWELLO_PENDING'))
  RETURNING "id"
), closed_targets AS (
  UPDATE "PostTarget" t
  SET "status" = 'CANCELLED'
  FROM closed c
  WHERE t."scheduledPostId" = c."id"
    AND t."status" IN ('SCHEDULED', 'PENDING_APPROVAL')
  RETURNING t."id"
)
INSERT INTO "PostLog" ("id", "scheduledPostId", "level", "message", "createdAt")
SELECT gen_random_uuid()::text, c."id", 'INFO', 'Boosted posting has ended', CURRENT_TIMESTAMP
FROM closed c;

-- (b) Clear Swello intent on unsent targets of posts that are still open. A
-- set value makes the normal rail refuse the post (lib/scheduling/enqueue.ts,
-- hasExplicitSwelloIntent). igTrialReelType stays: it is the normal-rail
-- setting. Targets of the posts (a) just cancelled keep theirs as history.
UPDATE "PostTarget" t
SET "igFacebookCrosspost" = NULL,
    "swelloUseAccountDefaults" = NULL,
    "swelloTrialReel" = NULL,
    "tiktokSoundUrl" = NULL
FROM "ScheduledPost" p
WHERE p."id" = t."scheduledPostId"
  AND t."status" NOT IN ('PUBLISHED', 'FAILED', 'CANCELLED')
  AND p."status" NOT IN ('PUBLISHED', 'PARTIALLY_PUBLISHED', 'FAILED', 'CANCELLED')
  AND (t."igFacebookCrosspost" IS NOT NULL
    OR t."swelloUseAccountDefaults" IS NOT NULL
    OR t."swelloTrialReel" IS NOT NULL
    OR t."tiktokSoundUrl" IS NOT NULL);

-- (c1) Empty the posting accounts of every Drive folder that posted on the
-- boosted rail (a BOOSTED deal whose folder premiumRail is not false). Once the
-- deal is NORMAL the import would post to the creator's own accounts stored
-- there, which they never chose for this folder. With no accounts the import
-- skips; the creator re-saves the Drive settings to choose their own.
UPDATE "DriveWatchFolder" f
SET "postToAccountIds" = ARRAY[]::text[]
FROM "Campaign" c
WHERE c."id" = f."campaignId"
  AND c."fulfilment" = 'BOOSTED'
  AND f."premiumRail" IS DISTINCT FROM false
  AND cardinality(f."postToAccountIds") > 0;

-- (c2) Clear Swello intent on Drive watch folders. The Drive import stamps
-- SWELLO_PENDING from these (worker/index.ts), and premiumRail = NULL means
-- "follow the deal", which (e) makes NORMAL.
UPDATE "DriveWatchFolder"
SET "premiumRail" = NULL,
    "igFacebookCrosspost" = NULL,
    "swelloUseAccountDefaults" = NULL,
    "swelloTrialReel" = NULL,
    "tiktokSoundUrl" = NULL
WHERE "premiumRail" IS NOT NULL
   OR "igFacebookCrosspost" IS NOT NULL
   OR "swelloUseAccountDefaults" IS NOT NULL
   OR "swelloTrialReel" IS NOT NULL
   OR "tiktokSoundUrl" IS NOT NULL;

-- (d) Detach the partner accounts from the boosted deals. Same rule as
-- detachPartnerAccountsFromCampaign (lib/plan/boosted-campaign-billing.ts) and
-- hasApiRail (lib/connected-account/rails.ts): a PARTNER row, or a row with no
-- token. A creator's own token-bearing accounts stay bound. No disconnectedAt:
-- the rows, their PostTargets and their views stay.
UPDATE "ConnectedAccount"
SET "campaignId" = NULL
WHERE "campaignId" IN (SELECT "id" FROM "Campaign" WHERE "fulfilment" = 'BOOSTED')
  AND ("provider" = 'PARTNER' OR btrim("accessToken", E' \t\r\n') = '');

-- (e) Convert every boosted deal to a normal one, archived ones included.
-- boostedAt is KEPT (and filled from updatedAt where it was null): it is the
-- converted-deal marker that shows the "Boosted posting has ended" prompt.
-- partnerCallBookedAt, boostRequestedAt and boostedFacebookCrosspost stay as
-- history; nothing reads them on a NORMAL deal.
UPDATE "Campaign"
SET "fulfilment" = 'NORMAL',
    "boostUnpaidAt" = NULL,
    "boostedAt" = COALESCE("boostedAt", "updatedAt")
WHERE "fulfilment" = 'BOOSTED';

-- (f) Revoke every Swello creator mapping, including one on a NORMAL deal. The
-- rows stay for history.
UPDATE "SwelloCreatorMapping"
SET "revokedAt" = CURRENT_TIMESTAMP
WHERE "revokedAt" IS NULL;

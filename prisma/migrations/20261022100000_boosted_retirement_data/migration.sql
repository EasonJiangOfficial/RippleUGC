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
-- run before (c2) clears premiumRail and (e) flips fulfilment. (a) and (d) key
-- on fulfilment = 'BOOSTED', so they must run before (e) flips it.
-- `prisma migrate deploy` runs this INSIDE the Vercel build and the Railway
-- release, so the OLD code still serves for a few minutes after it lands. A
-- row the old code writes in that window is not moved: runbook §1 has the
-- post-deploy re-check and the follow-up-migration rule.

-- (a) Close out every open boosted-shaped post. Swello cannot send them any
-- more, and the normal rail must never send an old Boosted row to a creator's
-- own accounts. Each one gets one readable line in its post log. The
-- data-modifying CTEs run once each, so the targets and the log row move with
-- exactly the posts this statement moves, and a second run finds none.
--
-- BOOSTED-SHAPED is the post's own marker (premiumRail, a Swello transport) OR
-- any target that only the boosted rail could send: explicit Swello intent
-- (the enqueue refusal, lib/swello/instagram-settings.ts), a PARTNER account,
-- or a tokenless account on a BOOSTED deal (the rows (d) detaches). Clearing
-- that intent in (b) instead would make the post sendable, and its PARTNER
-- target would then fail at publish and email the creator. A tokenless own
-- account on a NORMAL deal (a deauthorised Instagram) is not boosted: it stays.
--
-- OPEN is SCHEDULED, PENDING_APPROVAL, REJECTED (a creator can resubmit it) or
-- PUBLISHING. An open post that published nothing ends CANCELLED. A post with
-- a PUBLISHED target is never marked CANCELLED (close-out concern a): its
-- unsent targets are CANCELLED and the post settles the way derivePublishStatus
-- (lib/posts/publish-summary.ts) settles a mixed outcome: PUBLISHED when every
-- target is published, else PARTIALLY_PUBLISHED, with the creativePhase that
-- writeSettledPostStatus writes on that transition (POSTED / ERROR).
-- AT SWELLO (any open status, review F1/F2/F4): a Swello operation that saw
-- the post go out (posted), or a schedule Swello may still publish (SCHEDULE or
-- PATCH, not refused, with a non-terminal remote status, or never observed and
-- still in the future, and no confirmed CANCEL for the SAME account mapping
-- made after it). Such a post is left alone: a local CANCELLED would hide a
-- post that went out, or one that still goes out. The Swello status sync is
-- gone, so nothing would ever correct it.
-- A PUBLISHING post also stays when a target published or carries a remote id
-- (went_out). Every row left alone is in runbook §1 query 1c.
WITH shaped AS (
  SELECT p."id", p."status",
    EXISTS (SELECT 1 FROM "PostTarget" s
            WHERE s."scheduledPostId" = p."id" AND s."status" = 'PUBLISHED') AS published,
    NOT EXISTS (SELECT 1 FROM "PostTarget" s
                WHERE s."scheduledPostId" = p."id" AND s."status" <> 'PUBLISHED') AS all_published,
    EXISTS (SELECT 1 FROM "PostTarget" s
            WHERE s."scheduledPostId" = p."id"
              AND (s."status" = 'PUBLISHED' OR s."providerPostId" IS NOT NULL
                OR s."platformPostId" IS NOT NULL OR s."publishedAt" IS NOT NULL)) AS went_out,
    EXISTS (SELECT 1 FROM "SwelloOperation" o
            WHERE o."scheduledPostId" = p."id"
              AND (o."remotePostedAt" IS NOT NULL OR o."remoteStatus" = 'posted'
                OR (o."action" IN ('SCHEDULE', 'PATCH')
                  AND o."state" NOT IN ('REFUSED', 'CANCEL_CONFIRMED')
                  AND (o."remoteStatus" IN ('scheduled', 'queued', 'assigned', 'in progress')
                    OR (o."remoteStatus" IS NULL AND o."remoteScheduledFor" > now()))
                  AND NOT EXISTS (SELECT 1 FROM "SwelloOperation" c
                                  WHERE c."scheduledPostId" = o."scheduledPostId"
                                    AND c."accountMappingId" = o."accountMappingId"
                                    AND c."action" = 'CANCEL' AND c."state" = 'CANCEL_CONFIRMED'
                                    AND c."createdAt" >= o."createdAt")))) AS at_swello
  FROM "ScheduledPost" p
  WHERE p."status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'REJECTED', 'PUBLISHING')
    AND (p."premiumRail" = true
      OR p."publishTransport" IN ('SWELLO', 'SWELLO_PENDING')
      OR EXISTS (SELECT 1 FROM "PostTarget" s JOIN "ConnectedAccount" a ON a."id" = s."connectedAccountId"
                 WHERE s."scheduledPostId" = p."id"
                   AND (s."swelloUseAccountDefaults" = true
                     OR s."igFacebookCrosspost" IS NOT NULL
                     OR a."provider" = 'PARTNER'
                     OR (btrim(a."accessToken", E' \t\r\n') = ''
                       AND a."campaignId" IN (SELECT "id" FROM "Campaign" WHERE "fulfilment" = 'BOOSTED')))))
), moved AS (
  SELECT "id",
    CASE WHEN NOT published THEN 'CANCELLED' WHEN all_published THEN 'PUBLISHED' ELSE 'PARTIALLY_PUBLISHED' END AS next
  FROM shaped
  WHERE NOT at_swello AND ("status" <> 'PUBLISHING' OR NOT went_out)
), closed AS (
  UPDATE "ScheduledPost" p
  SET "status" = m.next::"PostStatus",
      "publishJobId" = NULL,
      "creativePhase" = CASE m.next WHEN 'PUBLISHED' THEN 'POSTED'::"CreativePhase"
                                    WHEN 'PARTIALLY_PUBLISHED' THEN 'ERROR'::"CreativePhase"
                                    ELSE p."creativePhase" END
  FROM moved m
  WHERE p."id" = m."id"
  RETURNING p."id"
), closed_targets AS (
  UPDATE "PostTarget" t
  SET "status" = 'CANCELLED'
  FROM closed c
  WHERE t."scheduledPostId" = c."id"
    AND t."status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING', 'REJECTED')
  RETURNING t."id"
)
INSERT INTO "PostLog" ("id", "scheduledPostId", "level", "message", "createdAt")
SELECT gen_random_uuid()::text, c."id", 'INFO', 'Boosted posting has ended', CURRENT_TIMESTAMP
FROM closed c;

-- (b) Clear the leftover Swello columns on unsent targets of posts that are
-- still open. (a) already closed every open post whose target carries
-- explicit intent, so what is left here is the inert columns (a false
-- swelloUseAccountDefaults, swelloTrialReel, tiktokSoundUrl) and the targets
-- of a row (a) kept. A kept row has a Swello transport (a Swello operation
-- exists only for one, and the hand-back refuses a post with operations) or a
-- PUBLISHING claim, so clearing its intent never makes it sendable.
-- igTrialReelType stays: it is the normal-rail setting. Targets of the posts
-- (a) just moved keep theirs as history.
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

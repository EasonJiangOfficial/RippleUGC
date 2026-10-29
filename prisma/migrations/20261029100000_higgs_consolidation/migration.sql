-- =====================================================================================
-- Higgsfield duplicate consolidation (owner-approved, handoffs/2026-10-24-inspiration-final).
-- The data move of the reviewed writer higgs-consolidate.ts (sha256 85f64eff575ce698...),
-- apply branch, as ONE guarded DO block:
--   source deal JAY  cmqy7kjmz0001ju04ecb9m0oh  ->  destination deal VO  cmqy72l7k0004la04wcakrcz4
--   (VO is the owner's member row of the Higgsfield master cmr5u1wxi0126l704uncr3a1u)
-- Writes (writer W1-W5, nothing more): NULL post provenance -> own deal's sole folder; the
-- 26 source posts, 3 accounts and 1 Drive folder move to the destination; the source is
-- soft-archived. PostTargets follow their post id, PlatformPost / pay rows follow their
-- account id; neither is written. The destination Campaign row is not written.
--
-- ⚠️ REQUIRES the multi-folder daily-row fix (fix/multi-folder-daily-rows) to be LIVE first:
-- after this runs the destination is a two-folder deal, and older code leaves its new daily
-- shells with NULL provenance that neither folder can fill.
--
-- ARCHIVE REASON IS 'MANUAL' (the writer's), NOT 'ABSORBED_DUPLICATE'. Read-only production
-- probe 2026-10-29T01:54Z + lib/campaign-archive.ts: archiveReason is free text, and
-- restoreCampaign refuses ONLY 'ADMIN_RETIRED', so ABSORBED_DUPLICATE is exactly as
-- creator-restorable as MANUAL and buys nothing; ADMIN_RETIRED would tell the creator the
-- brand retired the deal, which is false. A restored JAY comes back empty.
--
-- ═══ THIS FILE NEVER FAILS A DEPLOY ═══════════════════════════════════════════════════
-- `prisma migrate deploy` runs in the Vercel production build AND in all three Railway
-- releases. A failed migration row P3009-blocks every later deploy, so the whole body sits
-- in BEGIN ... EXCEPTION: every guard, a held row lock (lock_timeout 10s), a deadlock, a
-- cancel, and any unexpected error roll the block back to its savepoint (nothing written)
-- and RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED <code word>: ...'. The migration is then
-- recorded as applied and never runs again. A skipped move needs a NEW migration directory.
-- Prisma does not print the warning, so a skip is silent at deploy time:
--   scripts/verify-higgs-consolidation.ts (READ ONLY) prints MOVED / SKIPPED / PARTIAL.
--
-- Pins are today's production state (read-only capture 2026-10-29T01:38:28Z). EXACT for what
-- does not change in normal use: owner, master, master owner, the 6 account ids, the 2 folder
-- ids and routes. FLOORS for what grows every day (daily shells, Drive imports, the scraper):
-- each of the 56 dry-run post ids (26 + 30) that still exists must sit on its own deal, rows
-- created since move too; at least 33 + 45 PostTargets on those posts (so no pinned post that
-- carried a target is gone; an EMPTY pinned shell may have been deleted); at least 31 + 57
-- PlatformPost rows. Any shrink or move of a pinned row skips.
-- Every database except production has none of these deals and skips with a NOTICE.
--
-- NOT EXPRESSIBLE IN SQL (the writer checks these; this file cannot): the Redis
-- bull:publish-post:active scan (residual cover: PUBLISHING posts/targets skip, and the
-- publisher's assertPublishContextCurrent restarts a preflight whose post changed deal), and
-- the runtime-fence / preapply receipt / nonce gates (a migration ships with current main).
-- Added beyond the writer: AdminAccountConnection must not name the source or its accounts
-- (finding F4: a bare id with no FK, invisible to the FK sweep).
-- =====================================================================================

DO $higgs$
DECLARE
  c_self          CONSTANT text   := '20261029100000_higgs_consolidation';
  c_migrations    CONSTANT text[] := ARRAY['20261022180000_deal_account_sets', '20261023180000_enable_deal_account_sets'];
  c_owner         CONSTANT text   := 'cmq1ik62w0000la04ufylljju';
  c_src           CONSTANT text   := 'cmqy7kjmz0001ju04ecb9m0oh';
  c_dst           CONSTANT text   := 'cmqy72l7k0004la04wcakrcz4';
  c_master        CONSTANT text   := 'cmr5u1wxi0126l704uncr3a1u';
  c_master_owner  CONSTANT text   := 'cmn3jgrxd0000wfow0hkv8m7e';
  -- All id arrays sorted with COLLATE "C".
  c_src_accounts  CONSTANT text[] := ARRAY['cmqzib7dp0001ky04w3sbfuv8', 'cmqzih5fq0001km0aignd28oa', 'cmqzik6x0001djr040mhhpkwj'];
  c_dst_accounts  CONSTANT text[] := ARRAY['cmqzhfqqy000pkt0b819azrtp', 'cmqzhkzwd0001hu0a3wh0351f', 'cmqzhn4ak0021hu0afnhscqw0'];
  c_src_folder    CONSTANT text   := 'cmrtzvei80001jv04odjcpera';
  c_dst_folder    CONSTANT text   := 'cmr0ykoxi0001ky04x58egnrs';
  c_src_posts     CONSTANT text[] := ARRAY[
    'cmr0ywors000ojy04a4rnhd79', 'cmr1jrxs40001ju0478xx19nm', 'cmr9wlzuo0003jz04bvlt7axp', 'cmre9v26m0002ld04tmhpusi6',
    'cmreergoc0002l3044p0wtyvb', 'cmreergoi0004l404bwj5qskl', 'cmrp75a970002l304t6skr190', 'cmrrqpzh50001kq0a6cgor6cp',
    'cmrtzl2dj00d7l604u1bf4g1t', 'cmrtzxhzs0003qn0o8awe80qe', 'cmrtzxj4u000aqn0o4raxb7v1', 'cmrtzxkgd000hqn0oo20794hv',
    'cmrtzxloo000oqn0o6ur01qv7', 'cmrux8305001hmx0ov7bs8sq9', 'cmrux844b001omx0oms5zpc2m', 'cmrux8576001vmx0o2ngywfc5',
    'cmrux86dr0022mx0o8u6n5k5a', 'cmrux87dz0029mx0odmy1i8un', 'cmrux88lm002gmx0oyucgw1v7', 'cmrvgikoj00dqnr0oslknnhrv',
    'cmrxibrpw0004jm04u3eqaa7m', 'cms6klwqy0001js046x79kjzt', 'cms7pppau0001lb04c5d91m8c', 'cms95wap60001la04v87m9959',
    'cmsb5j3ap0001l904n63jaiad', 'cmsc8jwp30001jx049d9i9ica'];
  c_dst_posts     CONSTANT text[] := ARRAY[
    'cmqzx637o0007lf049cenjjj8', 'cmqzxt06a0001jl04jb7leku5', 'cmr0ymgmy0abdp511jur0fto6', 'cmr0ymihy0abkp511l72u6xdy',
    'cmr1jrxsk0002ju049m2qkn1a', 'cmr9wlzu30002jz049on6jitg', 'cmre9v2630001ld0442irxqb0', 'cmreergnw0001l3046uhgwekc',
    'cmreergo10003l404gkc9mp1k', 'cmrp75a8r0001l304ls14usgj', 'cmrrqpzi80003kq0auf37trm2', 'cmrtzl2ea00d8l604exc823x6',
    'cmru059k2000vqn0ocr4205oh', 'cmru05agb0012qn0oswcvne0i', 'cmru05biy0019qn0oyvkp6rfr', 'cmru05cll001gqn0odd64w4qm',
    'cmrv8as9l0003nr0ouojsn8f6', 'cmrv8atre000anr0o67z9jafj', 'cmrv8av6l000hnr0omrgkhi71', 'cmrv8awmu000onr0o2m0rsmys',
    'cmrv8axze000vnr0o64vlkgih', 'cmrv8azb90012nr0ogt0rf8tj', 'cmrvgijkc00djnr0og9k76xy2', 'cms0wum230002lb04hp6qw3eh',
    'cms4nfvt10002jx0499zvrcmd', 'cms6klwrq0002js04rg3qeudv', 'cms7pppcp0003lb046ufp1lyw', 'cms95wapw0002la046n2zgu00',
    'cmsb5j3bu0003l904jf3nx4wl', 'cmsc8jwpr0002jx04bdsog99s'];
  -- Floors, not exact counts: these rows grow in normal use.
  c_src_targets_min CONSTANT int  := 33;
  c_dst_targets_min CONSTANT int  := 45;
  c_src_pay_min     CONSTANT int  := 31;
  c_dst_pay_min     CONSTANT int  := 57;
  c_settings_omit CONSTANT text[] := ARRAY['id', 'name', 'createdAt', 'updatedAt', 'masterCampaignId', 'logo', 'color'];
  c_pay_omit      CONSTANT text[] := ARRAY['viewCount', 'likeCount', 'commentCount', 'shareCount', 'savedCount', 'updatedAt', 'viewsSyncedAt', 'mediaUrl', 'thumbnailMirroredAt'];
  -- Prisma stores DateTime as UTC in timestamp(3) WITHOUT time zone; never trust the session zone.
  v_now           CONSTANT timestamp := now() AT TIME ZONE 'UTC';
  v_src      jsonb;
  v_dst      jsonb;
  v_master   jsonb;
  v_c        jsonb;
  v_n        int;
  v_src_n    int;
  v_fills    int;
  v_locked_posts text[];
  v_hit      boolean;
  r          record;
  v_pre_posts    jsonb;
  v_pre_prov     jsonb;
  v_pre_targets  jsonb;
  v_pre_accounts jsonb;
  v_pre_folders  jsonb;
  v_pre_pay      jsonb;
BEGIN
  BEGIN  -- inner block = savepoint: ANY error below undoes every write in it
    -- G0 (no lock taken yet). Not this database, or already done: skip before locking anything.
    IF NOT EXISTS (SELECT 1 FROM "Campaign" WHERE id IN (c_src, c_dst, c_master)) THEN
      RAISE NOTICE 'HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_NOT_HERE: none of the Higgsfield deals exists in this database';
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM "Campaign" WHERE id = c_src AND "archivedAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_ALREADY_ARCHIVED: source % is already archived', c_src USING ERRCODE = 'HG001';
    END IF;

    -- A held row lock skips the move instead of hanging the build.
    PERFORM set_config('lock_timeout', '10s', true);

    -- LOCKS, the writer's order: User -> Campaign -> Folder -> Post -> Target -> Account
    -- (= ensure-daily-rows / Drive import User -> Campaign -> Folder, publisher Post -> Target ->
    -- Account). Campaign FOR UPDATE also conflicts with the FOR KEY SHARE every FK insert takes,
    -- so no post, account or folder can appear on either deal while this runs.
    -- This runs at READ COMMITTED, and the writer's Serializable never covered the app's own
    -- READ COMMITTED writes anyway (SSI only sees serializable writers), so every row a guard
    -- reads is LOCKED here, not just read: a later commit cannot change it under the guard.
    PERFORM 1 FROM "User" WHERE id = c_owner FOR UPDATE;                                               -- L1
    PERFORM 1 FROM "Campaign" WHERE id IN (c_src, c_dst) ORDER BY id FOR UPDATE;                       -- L2
    PERFORM 1 FROM "DriveWatchFolder" WHERE "campaignId" IN (c_src, c_dst) ORDER BY id FOR UPDATE;     -- L3
    -- L4: both deals' posts, AND every post anywhere that holds a target on a source account,
    -- whose status G14 reads: no other deal's post can be flipped back open after G14.
    SELECT array_agg(id) INTO v_locked_posts FROM (
      SELECT id FROM "ScheduledPost"
       WHERE "campaignId" IN (c_src, c_dst)
          OR id IN (SELECT "scheduledPostId" FROM "PostTarget" WHERE "connectedAccountId" = ANY (c_src_accounts))
       ORDER BY id FOR UPDATE) l;
    PERFORM 1 FROM "PostTarget"                                                                        -- L5
     WHERE "scheduledPostId" IN (SELECT id FROM "ScheduledPost" WHERE "campaignId" IN (c_src, c_dst))
     ORDER BY id FOR UPDATE;
    PERFORM 1 FROM "ConnectedAccount" WHERE "campaignId" IN (c_src, c_dst) ORDER BY id FOR UPDATE;     -- L6
    -- L7: AdminAccountConnection holds bare ids (no FK, finding F4), so no row lock above stops
    -- an insert naming the source. SHARE mode blocks every write to that table until commit (G16).
    LOCK TABLE "AdminAccountConnection" IN SHARE MODE;

    -- GUARDS, all under the locks and before the first write.
    -- G1: both deal-account-set migrations finished exactly once, not rolled back.
    IF (SELECT count(*) FROM _prisma_migrations
         WHERE migration_name = ANY (c_migrations) AND finished_at IS NOT NULL AND rolled_back_at IS NULL) <> 2
       OR (SELECT count(DISTINCT migration_name) FROM _prisma_migrations
            WHERE migration_name = ANY (c_migrations) AND finished_at IS NOT NULL AND rolled_back_at IS NULL) <> 2 THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G1_LEDGER: deal-account-set migrations not finished exactly once' USING ERRCODE = 'HG001';
    END IF;
    -- G2: no unresolved ledger row except this migration's own (Prisma inserts it before running it).
    IF EXISTS (SELECT 1 FROM _prisma_migrations
                WHERE finished_at IS NULL AND rolled_back_at IS NULL AND migration_name <> c_self) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G2_UNRESOLVED: unresolved migration ledger entry' USING ERRCODE = 'HG001';
    END IF;
    -- G3: legacy single-folder uniqueness gone; replacement indexes valid, ready, plain.
    IF EXISTS (
      WITH ix AS (
        SELECT i.relname AS name, x.indisunique AS uniq,
               ARRAY(SELECT a.attname::text FROM unnest(x.indkey) WITH ORDINALITY k(attnum, ord)
                     JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
                     WHERE k.ord <= x.indnkeyatts ORDER BY k.ord) AS cols
          FROM pg_index x JOIN pg_class t ON t.oid = x.indrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_class i ON i.oid = x.indexrelid
         WHERE n.nspname = 'public' AND t.relname = 'DriveWatchFolder')
      SELECT 1 FROM ix WHERE name = 'DriveWatchFolder_campaignId_key' OR (uniq AND cols = ARRAY['campaignId'])
    ) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G3_INDEX: legacy folder campaign uniqueness remains' USING ERRCODE = 'HG001';
    END IF;
    SELECT count(*) INTO v_n
      FROM pg_index x JOIN pg_class t ON t.oid = x.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_class i ON i.oid = x.indexrelid
     WHERE n.nspname = 'public' AND t.relname = 'DriveWatchFolder'
       AND x.indisvalid AND x.indisready AND x.indpred IS NULL AND x.indexprs IS NULL
       AND ((i.relname = 'DriveWatchFolder_campaignId_idx' AND NOT x.indisunique
             AND ARRAY(SELECT a.attname::text FROM unnest(x.indkey) WITH ORDINALITY k(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
                       WHERE k.ord <= x.indnkeyatts ORDER BY k.ord) = ARRAY['campaignId'])
         OR (i.relname = 'DriveWatchFolder_campaignId_folderId_key' AND x.indisunique
             AND ARRAY(SELECT a.attname::text FROM unnest(x.indkey) WITH ORDINALITY k(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
                       WHERE k.ord <= x.indnkeyatts ORDER BY k.ord) = ARRAY['campaignId', 'folderId']));
    IF v_n <> 2 THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G3_INDEX: required folder index shape invalid' USING ERRCODE = 'HG001';
    END IF;

    -- G4: campaign shape, re-read under the lock. Same owner, active, not master, no brand,
    -- source ungrouped, destination in the pinned master.
    SELECT to_jsonb(c) INTO v_src FROM "Campaign" c WHERE id = c_src;
    SELECT to_jsonb(c) INTO v_dst FROM "Campaign" c WHERE id = c_dst;
    IF v_src IS NULL OR v_dst IS NULL
       OR v_src->>'userId' IS DISTINCT FROM c_owner OR v_dst->>'userId' IS DISTINCT FROM c_owner
       OR v_src->>'archivedAt' IS NOT NULL OR v_dst->>'archivedAt' IS NOT NULL
       OR coalesce((v_src->>'isMaster')::boolean, false) OR coalesce((v_dst->>'isMaster')::boolean, false)
       OR v_src->>'brandId' IS NOT NULL OR v_dst->>'brandId' IS NOT NULL
       OR v_src->>'masterCampaignId' IS NOT NULL
       OR v_dst->>'masterCampaignId' IS DISTINCT FROM c_master THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G4_CAMPAIGN_SHAPE: campaign shape changed' USING ERRCODE = 'HG001';
    END IF;
    -- G5: every setting equal except id/name/createdAt/updatedAt/masterCampaignId/logo/color.
    IF (v_src - c_settings_omit) IS DISTINCT FROM (v_dst - c_settings_omit) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G5_SETTINGS: campaign settings differ' USING ERRCODE = 'HG001';
    END IF;
    -- G6: master is an active brandless master owned by the pinned admin, named higgsfield.
    SELECT to_jsonb(c) INTO v_master FROM "Campaign" c WHERE id = c_master;
    IF v_master IS NULL OR NOT coalesce((v_master->>'isMaster')::boolean, false)
       OR v_master->>'archivedAt' IS NOT NULL OR v_master->>'brandId' IS NOT NULL
       OR v_master->>'userId' IS DISTINCT FROM c_master_owner
       OR lower(v_master->>'name') IS DISTINCT FROM 'higgsfield' THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G6_MASTER: master mismatch' USING ERRCODE = 'HG001';
    END IF;
    -- G7: the owner has exactly one active row in the master group (the destination).
    SELECT count(*) INTO v_n FROM "Campaign"
     WHERE "masterCampaignId" = c_master AND "userId" = c_owner AND "archivedAt" IS NULL;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G7_MEMBERSHIP: % active member rows', v_n USING ERRCODE = 'HG001';
    END IF;
    -- G8: no pay on either deal, so moving accounts and pay rows cannot reprice anything.
    FOREACH v_c IN ARRAY ARRAY[v_src, v_dst] LOOP
      IF coalesce((v_c->>'paymentPerVideo')::numeric, 0) <> 0
         OR coalesce((v_c->>'cpmRate')::numeric, 0) <> 0
         OR (jsonb_typeof(v_c->'viewBonuses') = 'array' AND jsonb_array_length(v_c->'viewBonuses') > 0)
         OR (jsonb_typeof(v_c->'cpmTiers') = 'array' AND jsonb_array_length(v_c->'cpmTiers') > 0)
         OR coalesce((v_c->>'retainerEnabled')::boolean, false)
         OR coalesce((v_c->>'flatRateEnabled')::boolean, false) THEN
        RAISE EXCEPTION 'HIGGS_SKIP_G8_PAY: pay is no longer zero' USING ERRCODE = 'HG001';
      END IF;
    END LOOP;
    -- G9: exactly the 6 pinned accounts, 3 per deal, owner's, live, POST_FOR_ME.
    IF (SELECT count(*) FROM "ConnectedAccount" WHERE "campaignId" IN (c_src, c_dst)) <> 6
       OR EXISTS (SELECT 1 FROM "ConnectedAccount" WHERE "campaignId" IN (c_src, c_dst)
                   AND ("userId" <> c_owner OR "disconnectedAt" IS NOT NULL OR provider <> 'POST_FOR_ME'))
       OR (SELECT array_agg(id ORDER BY id COLLATE "C") FROM "ConnectedAccount" WHERE "campaignId" = c_src) IS DISTINCT FROM c_src_accounts
       OR (SELECT array_agg(id ORDER BY id COLLATE "C") FROM "ConnectedAccount" WHERE "campaignId" = c_dst) IS DISTINCT FROM c_dst_accounts THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G9_ACCOUNTS: account sets changed' USING ERRCODE = 'HG001';
    END IF;
    -- G10: the 2 pinned folders, one per deal, distinct Drive folderId, owner's, and each
    -- routes to exactly its own deal's 3 accounts.
    IF (SELECT count(*) FROM "DriveWatchFolder" WHERE "campaignId" IN (c_src, c_dst)) <> 2
       OR (SELECT array_agg(id) FROM "DriveWatchFolder" WHERE "campaignId" = c_src) IS DISTINCT FROM ARRAY[c_src_folder]
       OR (SELECT array_agg(id) FROM "DriveWatchFolder" WHERE "campaignId" = c_dst) IS DISTINCT FROM ARRAY[c_dst_folder]
       OR (SELECT count(DISTINCT "folderId") FROM "DriveWatchFolder" WHERE "campaignId" IN (c_src, c_dst)) <> 2
       OR EXISTS (SELECT 1 FROM "DriveWatchFolder" f WHERE f."campaignId" IN (c_src, c_dst)
                   AND (f."userId" <> c_owner
                        OR (SELECT array_agg(x ORDER BY x COLLATE "C") FROM unnest(f."postToAccountIds") x)
                           IS DISTINCT FROM CASE f."campaignId" WHEN c_src THEN c_src_accounts ELSE c_dst_accounts END)) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G10_FOLDERS: folder sets or routing changed' USING ERRCODE = 'HG001';
    END IF;
    -- G11: every pinned post (the writer's 26 + 30 dry-run set) that still exists sits on its
    -- own deal. Rows created since (daily shells, imports) are allowed and move with the rest;
    -- a deleted pinned post with targets fails G13's floor. Every post on both deals is the
    -- owner's, none PUBLISHING, none VA-grid managed.
    IF EXISTS (SELECT 1 FROM "ScheduledPost"
                WHERE (id = ANY (c_src_posts) AND "campaignId" IS DISTINCT FROM c_src)
                   OR (id = ANY (c_dst_posts) AND "campaignId" IS DISTINCT FROM c_dst))
       OR EXISTS (SELECT 1 FROM "ScheduledPost" WHERE "campaignId" IN (c_src, c_dst)
                   AND ("userId" <> c_owner OR status = 'PUBLISHING' OR "vaGridManaged" IS TRUE)) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G11_POSTS: a pinned post changed deal, or a post is publishing' USING ERRCODE = 'HG001';
    END IF;
    SELECT count(*) INTO v_src_n FROM "ScheduledPost" WHERE "campaignId" = c_src;
    -- G12: a set provenance names the folder on the post's own deal and owner. A NULL one is
    -- backfilled to the deal's sole folder in W1 (G10 proved each deal has exactly one).
    IF EXISTS (SELECT 1 FROM "ScheduledPost" p WHERE p."campaignId" IN (c_src, c_dst)
                AND p."driveWatchFolderId" IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM "DriveWatchFolder" f
                                 WHERE f.id = p."driveWatchFolderId" AND f."campaignId" = p."campaignId"
                                   AND f."userId" = p."userId")) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G12_PROVENANCE: invalid folder provenance' USING ERRCODE = 'HG001';
    END IF;
    -- G13: at least the pinned target counts on the pinned posts (a filled shell adds some; a
    -- lost target or a deleted pinned post with targets drops below); none PUBLISHING; every
    -- target's account is on its post's deal.
    IF (SELECT count(*) FROM "PostTarget" WHERE "scheduledPostId" = ANY (c_src_posts)) < c_src_targets_min
       OR (SELECT count(*) FROM "PostTarget" WHERE "scheduledPostId" = ANY (c_dst_posts)) < c_dst_targets_min
       OR EXISTS (SELECT 1 FROM "PostTarget" t JOIN "ScheduledPost" p ON p.id = t."scheduledPostId"
                   WHERE p."campaignId" IN (c_src, c_dst)
                     AND (t.status = 'PUBLISHING'
                          OR NOT EXISTS (SELECT 1 FROM "ConnectedAccount" a
                                          WHERE a.id = t."connectedAccountId" AND a."campaignId" = p."campaignId"))) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G13_TARGETS: target set changed, or a target is publishing' USING ERRCODE = 'HG001';
    END IF;
    -- G14: no still-open post on ANOTHER deal (or on none) sends through a source account. Each
    -- such post was locked in L4; one that gained a source-account target between L4 and L6
    -- (L6 waited for its insert) is not locked, so it skips too.
    IF EXISTS (SELECT 1 FROM "PostTarget" t JOIN "ScheduledPost" p ON p.id = t."scheduledPostId"
                WHERE t."connectedAccountId" = ANY (c_src_accounts)
                  AND (p."campaignId" IS NULL OR p."campaignId" <> c_src)
                  AND p.status NOT IN ('PUBLISHED', 'PARTIALLY_PUBLISHED', 'CANCELLED')) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G14_OUTSIDE_TARGETS: an open post elsewhere targets a source account' USING ERRCODE = 'HG001';
    END IF;
    IF EXISTS (SELECT 1 FROM "PostTarget" t
                WHERE t."connectedAccountId" = ANY (c_src_accounts)
                  AND NOT (t."scheduledPostId" = ANY (coalesce(v_locked_posts, '{}')))) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G14_OUTSIDE_TARGETS: a post gained a source-account target while the locks were taken' USING ERRCODE = 'HG001';
    END IF;
    -- G15: every OTHER FK into Campaign (first FK column) holds no source row; no replicas.
    FOR r IN
      SELECT c.conrelid::regclass AS tbl, a.attname AS col
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f' AND c.confrelid = '"Campaign"'::regclass
         AND c.conrelid NOT IN ('"ConnectedAccount"'::regclass, '"ScheduledPost"'::regclass, '"DriveWatchFolder"'::regclass)
       ORDER BY 1, 2
    LOOP
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', r.tbl, r.col) INTO v_hit USING c_src;
      IF v_hit THEN
        RAISE EXCEPTION 'HIGGS_SKIP_G15_FK: source still referenced by %.%', r.tbl, r.col USING ERRCODE = 'HG001';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM "Campaign" WHERE "masterCampaignId" = c_src) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G15_FK: source has replicas' USING ERRCODE = 'HG001';
    END IF;
    -- G16 (beyond the writer, F4): no admin connection names the source or a source account.
    IF EXISTS (SELECT 1 FROM "AdminAccountConnection"
                WHERE "campaignId" = c_src OR "connectedAccountId" = ANY (c_src_accounts)) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G16_ADMIN_CONNECTION: an admin connection names the source' USING ERRCODE = 'HG001';
    END IF;
    -- G17: at least the pinned PlatformPost (pay record) counts per deal, by the account's deal.
    -- The scraper adds rows (one since the dry run); fewer means pay history went missing.
    IF (SELECT count(*) FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId" WHERE a."campaignId" = c_src) < c_src_pay_min
       OR (SELECT count(*) FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId" WHERE a."campaignId" = c_dst) < c_dst_pay_min THEN
      RAISE EXCEPTION 'HIGGS_SKIP_G17_PAY_RECORDS: fewer pay records than pinned' USING ERRCODE = 'HG001';
    END IF;

    -- SNAPSHOT for the post-checks (the writer's captured plan).
    SELECT coalesce(jsonb_object_agg(p.id, to_jsonb(p) - 'campaignId' - 'driveWatchFolderId'), '{}'),
           coalesce(jsonb_object_agg(p.id, coalesce(p."driveWatchFolderId", CASE p."campaignId" WHEN c_src THEN c_src_folder ELSE c_dst_folder END)), '{}'),
           count(*) FILTER (WHERE p."driveWatchFolderId" IS NULL)
      INTO v_pre_posts, v_pre_prov, v_fills
      FROM "ScheduledPost" p WHERE p."campaignId" IN (c_src, c_dst);
    SELECT coalesce(jsonb_object_agg(t.id, to_jsonb(t)), '{}') INTO v_pre_targets
      FROM "PostTarget" t WHERE t."scheduledPostId" IN (SELECT id FROM "ScheduledPost" WHERE "campaignId" IN (c_src, c_dst));
    SELECT coalesce(jsonb_object_agg(a.id, to_jsonb(a) - 'campaignId' - 'updatedAt'), '{}') INTO v_pre_accounts
      FROM "ConnectedAccount" a WHERE a."campaignId" IN (c_src, c_dst);
    SELECT coalesce(jsonb_object_agg(f.id, to_jsonb(f) - 'campaignId' - 'updatedAt'), '{}') INTO v_pre_folders
      FROM "DriveWatchFolder" f WHERE f."campaignId" IN (c_src, c_dst);
    SELECT coalesce(jsonb_object_agg(pp.id, to_jsonb(pp) - c_pay_omit), '{}') INTO v_pre_pay
      FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId" WHERE a."campaignId" IN (c_src, c_dst);

    -- WRITES, the writer's order. ScheduledPost.updatedAt is deliberately NOT touched.
    -- W1: NULL provenance -> the deal's sole folder, BEFORE the folders merge.
    UPDATE "ScheduledPost" p SET "driveWatchFolderId" = f.id
      FROM "DriveWatchFolder" f
     WHERE p."campaignId" IN (c_src, c_dst) AND p."userId" = c_owner AND p."driveWatchFolderId" IS NULL
       AND f."campaignId" = p."campaignId" AND f."userId" = p."userId";
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> v_fills THEN RAISE EXCEPTION 'HIGGS_SKIP_W1: provenance backfill count %', v_n USING ERRCODE = 'HG001'; END IF;
    -- W2: the source posts move (ids, schedules, publishJobId, targets, updatedAt kept).
    UPDATE "ScheduledPost" SET "campaignId" = c_dst WHERE "campaignId" = c_src AND "userId" = c_owner;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> v_src_n THEN RAISE EXCEPTION 'HIGGS_SKIP_W2: post move count %', v_n USING ERRCODE = 'HG001'; END IF;
    -- W3: the source accounts move; Prisma's updateMany would bump updatedAt.
    UPDATE "ConnectedAccount" SET "campaignId" = c_dst, "updatedAt" = v_now WHERE "campaignId" = c_src;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 3 THEN RAISE EXCEPTION 'HIGGS_SKIP_W3: account move count %', v_n USING ERRCODE = 'HG001'; END IF;
    -- W4: the source folder moves; the bumped updatedAt also refuses any in-flight import
    -- snapshot of it (lockDriveFolderInTx compares updatedAt).
    UPDATE "DriveWatchFolder" SET "campaignId" = c_dst, "updatedAt" = v_now WHERE "campaignId" = c_src;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN RAISE EXCEPTION 'HIGGS_SKIP_W4: folder move count %', v_n USING ERRCODE = 'HG001'; END IF;
    -- W5: soft-archive the source. The destination Campaign row is not written.
    UPDATE "Campaign" SET "archivedAt" = v_now, "archiveReason" = 'MANUAL', "updatedAt" = v_now
     WHERE id = c_src AND "archivedAt" IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN RAISE EXCEPTION 'HIGGS_SKIP_W5: source archive count %', v_n USING ERRCODE = 'HG001'; END IF;

    -- POST-CHECKS. A failure rolls every write back through the savepoint.
    IF (SELECT to_jsonb(c) - 'updatedAt' - 'archivedAt' - 'archiveReason' FROM "Campaign" c WHERE id = c_src)
         IS DISTINCT FROM (v_src - 'updatedAt' - 'archivedAt' - 'archiveReason')
       OR (SELECT to_jsonb(c) - 'updatedAt' FROM "Campaign" c WHERE id = c_dst) IS DISTINCT FROM (v_dst - 'updatedAt') THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P1: campaign config changed' USING ERRCODE = 'HG001';
    END IF;
    IF (SELECT coalesce(jsonb_object_agg(p.id, to_jsonb(p) - 'campaignId' - 'driveWatchFolderId'), '{}')
          FROM "ScheduledPost" p WHERE p."campaignId" = c_dst) IS DISTINCT FROM v_pre_posts
       OR (SELECT coalesce(jsonb_object_agg(p.id, p."driveWatchFolderId"), '{}')
             FROM "ScheduledPost" p WHERE p."campaignId" = c_dst) IS DISTINCT FROM v_pre_prov THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P2: post content, schedule, job or provenance changed' USING ERRCODE = 'HG001';
    END IF;
    IF (SELECT coalesce(jsonb_object_agg(f.id, to_jsonb(f) - 'campaignId' - 'updatedAt'), '{}')
          FROM "DriveWatchFolder" f WHERE f."campaignId" = c_dst) IS DISTINCT FROM v_pre_folders THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P3: folder config, route or cursor changed' USING ERRCODE = 'HG001';
    END IF;
    IF (SELECT coalesce(jsonb_object_agg(t.id, to_jsonb(t)), '{}') FROM "PostTarget" t
         WHERE t."scheduledPostId" IN (SELECT id FROM "ScheduledPost" WHERE "campaignId" = c_dst)) IS DISTINCT FROM v_pre_targets THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P4: target changed' USING ERRCODE = 'HG001';
    END IF;
    IF (SELECT coalesce(jsonb_object_agg(a.id, to_jsonb(a) - 'campaignId' - 'updatedAt'), '{}')
          FROM "ConnectedAccount" a WHERE a."campaignId" = c_dst) IS DISTINCT FROM v_pre_accounts THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P5: protected account changed' USING ERRCODE = 'HG001';
    END IF;
    IF (SELECT coalesce(jsonb_object_agg(pp.id, to_jsonb(pp) - c_pay_omit), '{}')
          FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId" WHERE a."campaignId" = c_dst)
         IS DISTINCT FROM v_pre_pay THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P6: protected post or pay row changed' USING ERRCODE = 'HG001';
    END IF;
    IF EXISTS (SELECT 1 FROM "ScheduledPost" WHERE "campaignId" = c_src)
       OR EXISTS (SELECT 1 FROM "ConnectedAccount" WHERE "campaignId" = c_src)
       OR EXISTS (SELECT 1 FROM "DriveWatchFolder" WHERE "campaignId" = c_src) THEN
      RAISE EXCEPTION 'HIGGS_SKIP_P7: source not empty' USING ERRCODE = 'HG001';
    END IF;

    RAISE NOTICE 'HIGGS_CONSOLIDATION_MOVED: % posts (% provenance fills), 3 accounts, 1 folder moved to %; source % archived MANUAL',
      v_src_n, v_fills, c_dst, c_src;
  EXCEPTION
    WHEN SQLSTATE 'HG001' THEN
      RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED %', SQLERRM;
    WHEN lock_not_available THEN
      RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_LOCK_TIMEOUT: % [%]', SQLERRM, SQLSTATE;
    WHEN deadlock_detected THEN
      RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_DEADLOCK: % [%]', SQLERRM, SQLSTATE;
    WHEN query_canceled THEN
      RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_CANCELED: % [%]', SQLERRM, SQLSTATE;
    WHEN OTHERS THEN
      RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_UNEXPECTED: % [%]', SQLERRM, SQLSTATE;
  END;
END
$higgs$;

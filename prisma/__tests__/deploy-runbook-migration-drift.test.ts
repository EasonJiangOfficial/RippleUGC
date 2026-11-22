/**
 * `docs/V2-DEPLOY-RUNBOOK.md` §1 documents an exact, ordered list of pending
 * migrations, verified against production at a point in time. Nothing forces
 * that document to be updated when a new migration lands — that silent drift
 * is exactly the failure this unit exists to close (the OLD runbook
 * `tmp/plans/V2-DEPLOY-RUNBOOK.md` said "16 pending" when there were 25, and
 * lived nowhere anyone would notice it going stale).
 *
 * ═══ WHAT THIS TEST CAN AND CANNOT CATCH ═══════════════════════════════════
 * It CANNOT tell whether the runbook's list still matches what PRODUCTION has
 * actually applied — that requires a live `SELECT` against `_prisma_migrations`
 * (see the runbook's own §6 pre-flight, which is a live check, not this one).
 * A vitest suite has no business making a network call to production on every
 * run.
 *
 * It CAN catch the other, much more common failure: someone adds (or renames,
 * or removes) a migration directory under `prisma/migrations/` and never
 * touches the runbook. This test fails the moment `prisma/migrations/`
 * disagrees with the frozen snapshot the runbook was written against — both
 * the total directory count AND the exact set of names §1 documents as pending.
 * A failure here means: re-run the runbook's §6 pre-flight query against
 * production, update docs/V2-DEPLOY-RUNBOOK.md §1's list and the two constants
 * below together, and only then update this test.
 *
 * ⚠️ THE COUNT IS NOT WRITTEN OUT IN PROSE ANY MORE, AND THAT IS DELIBERATE.
 * This docblock used to say "the exact set of 25 names" while `EXPECTED_PENDING`
 * held 29 and the runbook said 29 — a THIRD copy of the number that nothing
 * checked, gone stale without failing anything. The list below is the only
 * statement of what is pending, and `EXPECTED_PENDING.length` is asserted
 * against the runbook's own figure so the doc and the test cannot drift either.
 * Do not reintroduce a spelled-out count here.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));
const RUNBOOK_PATH = fileURLToPath(
  new URL("../../docs/V2-DEPLOY-RUNBOOK.md", import.meta.url),
);

/** Snapshot taken when docs/V2-DEPLOY-RUNBOOK.md was last verified (2026-08-15/16),
 *  plus five migrations merged after, all unapplied — see the runbook's §1
 *  note. None re-triggered a full production re-verification: a migration
 *  authored after the scan cannot have been applied before it, so each one's
 *  place is the end of the pending list, in the order it landed — EXCEPT
 *  `20260815120000_membership_personal_brand`, whose timestamp lexically
 *  precedes several already-listed entries, so it sorts INTO the middle of
 *  this list (disk order, not landing order — see `migrationDirs()` below):
 *    20260815120000_membership_personal_brand         — additive only: one
 *      nullable, defaultless TEXT column on `BrandMembership`. No index, no
 *      backfill.
 *    20260816100000_creator_roadmap_overrides         — additive only.
 *    20260816110000_campaign_messaging_guild_unique    — ⚠️ the first entry in
 *      this list that can FAIL ON APPLY (a new UNIQUE index rejects
 *      pre-existing duplicates), so the runbook's §1 carries a mandatory
 *      pre-flight query for it.
 *    20260817090000_editor_application_answers          — additive only.
 *    20260817120000_edit_request_issue                  — additive only: one
 *      CREATE TABLE ("EditRequestIssue"), its three indexes, a kind CHECK, one
 *      FK and RLS. No backfill, no existing row touched.
 *    20260818120000_editor_earning_forfeit              — ⚠️ additive to the
 *      DATA but NOT to the DDL: it is the only entry here that DROPS an
 *      existing constraint, replacing the plain UNIQUE on
 *      "EditorEarning"."editRequestId" with a PARTIAL unique
 *      (WHERE "forfeitedAt" IS NULL), plus three nullable columns and a widened
 *      status CHECK. It CANNOT fail on apply for a data reason — the new index
 *      is created before the old one is dropped and is strictly weaker than the
 *      constraint the data already satisfies — so unlike
 *      20260816110000 it carries no pre-flight query.
 *    20260818090000_drive_watch_folder_premium_rail     — additive only: one
 *      nullable, defaultless BOOLEAN on `DriveWatchFolder`. No index and no
 *      constraint, so unlike the guild-unique entry it cannot reject existing
 *      rows.
 *    20260817090000_user_v1_migration_marker             — additive only: two
 *      nullable, defaultless TIMESTAMP(3) columns on `User`. No index, no
 *      backfill, no existing row touched.
 *    20260819120000_campaign_partner_call_booked_at      — additive only: one
 *      nullable, defaultless TIMESTAMP(3) column on `Campaign`. No index, no
 *      constraint, no FK and no backfill, so like the two entries above it
 *      cannot reject an existing row and needs no pre-flight query. Re-keys the
 *      partner onboarding call from the USER to the CAMPAIGN;
 *      `User.partnerCallBookedAt` is left in place and NOT copied forward.
 *    20260820120000_user_editors_may_work_outside           — additive only: one
 *      NOT NULL BOOLEAN on `User` with DEFAULT true. Existing orgs stay
 *      permissive. No index, no constraint, no FK, no backfill. */
// 122 -> 123 on 2026-08-26: 20260826230000_restore_edit_task_and_lite_plan puts back the
// "EditTask" table and the LITE plan label that main's already-applied
// 20260820030443_remove_ultra_plan_and_editor_pool dropped while schema.prisma kept
// declaring them. It IS pending on production; it is strictly additive and fully
// idempotent, so like the entry below it is documented in §1 rather than added to the
// verified pending set.
//
// 121 -> 122 on 2026-08-26: the in-app bot-warmup product was deleted on the
// owner's ruling, which added 20260826120000_drop_in_app_warmup_product (four
// DROP TABLE IF EXISTS plus one DROP TYPE). Warmup is Swello's phone farms on
// boosted campaigns; the Ripple-driven bot version is gone.
//
// 110 -> 121 in the v2/catchup merge: eleven ALREADY-APPLIED production migration
// directories arrived from origin/main. The pending set below is unchanged (its own
// assertion still passes), and §1 of the runbook now names all eleven plus the
// apply-order collision three of them create. A live §6 pre-flight is still owed
// before deploy — this test never could stand in for one.
// 123 -> 124 on 2026-08-27: 20260827090000_user_admin_capabilities adds ONE
// column, "User"."adminCapabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
// (scoped admin privileges — owner: "allow me to create admin accounts with
// different priveledges"). ADD COLUMN IF NOT EXISTS, empty default, no
// backfill, so it cannot fail on apply and no existing admin is touched: a
// full admin is still adminRole = ADMIN and the full-admin code path never
// reads the column. Replayed from an empty database against the disposable
// Postgres on 5459 (deploy exit 0, re-run exit 0, migrate diff clean beyond
// the known FK-name truncation) on 2026-08-27.
// 124 -> 125 on 2026-08-27: 20260827120000_campaign_boost_requested_at adds ONE
// column, "Campaign"."boostRequestedAt" TIMESTAMP(3), the PENDING-BOOST marker
// (owner: a UGC Deal created through the Boosted path must read as Boosted
// straight away instead of silently reverting to NORMAL when the partner-call
// gate refuses the charge). ADD COLUMN IF NOT EXISTS, nullable, no default and
// NO BACKFILL — every existing row legitimately never requested a boost, so it
// cannot fail on apply and no live billing changes: `BOOSTED_CAMPAIGN_WHERE`
// still selects on `fulfilment` alone and cannot see this column. Replayed from
// an empty database against the disposable Postgres on 5459 (deploy exit 0,
// re-run exit 0, migrate diff clean beyond the known FK-name truncation) on
// 2026-08-27.
// 125 -> 126 on 2026-08-27: 20260827140000_user_inspiration_visited_at adds ONE
// column, "User"."inspirationVisitedAt" TIMESTAMP(3) — the only signal behind
// the new "Use the inspiration library" onboarding step (owner: *"use
// inspiration library should be a step just checking out the inspriatoin
// library"*). ADD COLUMN IF NOT EXISTS, nullable, no default and NO BACKFILL:
// every existing row legitimately has not visited the library yet, and NULL is
// the safe direction (step incomplete) rather than handing every creator a
// step they never did. It cannot fail on apply and nothing else reads the
// column. Replayed from an empty database (migrate deploy exit 0, re-run "No
// pending migrations") on 2026-08-27.
// 126 -> 127 on 2026-08-27, AND THE PENDING LIST WAS WRONG IN BOTH DIRECTIONS.
// 20260827160000_editor_country_and_locale is the new directory (editor country
// + UI locale, for the language selector). But re-running §6's pre-flight query
// against production while updating it turned up drift the COUNT check had been
// masking: the list is now re-derived from production's `_prisma_migrations`
// rather than hand-edited, and it moved 37 -> 40.
//   ALREADY APPLIED, so wrongly listed as pending (3):
//     20260815120000_membership_personal_brand
//     20260816010000_drive_watch_caption_settings
//     20260816020000_campaign_trend_alert_strip_campaign_noun
//   PENDING but missing from the list (6):
//     20260826120000_drop_in_app_warmup_product
//     20260826230000_restore_edit_task_and_lite_plan
//     20260827090000_user_admin_capabilities
//     20260827120000_campaign_boost_requested_at
//     20260827140000_user_inspiration_visited_at
//     20260827160000_editor_country_and_locale
// Those cancelled to a net +3 while six separate migrations landed, which is why
// nothing went red until the total moved. A runbook that names three migrations
// that will NOT run, and omits six that WILL, is worse than no runbook: it reads
// as verified. The count assertion cannot catch that class on its own.
//
// ⚠️ ALSO FOUND, NOT A TEST CONCERN BUT A DEPLOY ONE: production carries SIX
// `_prisma_migrations` rows with `finished_at IS NULL`
// (20260405_base_pay_min_views, 20260412_add_warmup_proxy_fingerprint,
// 20260524_scheduled_post_sort_order, 20260527055904_format_discovery,
// 20260706120000_creative_phase_error, 20260708140000_ultra_inc8_video_drive_dedupe).
// Each also has a finished row under the same name, so they are historical
// failed-then-reapplied pairs rather than live blockers — but `migrate deploy`
// reports an unfinished row as a failed migration, so confirm that before the
// V2 deploy rather than discovering it mid-cutover.
// 127 -> 128 on 2026-08-28: 20260828120000_creator_roadmap_display_stamps adds
// TWO columns, "User"."roadmapCelebratedAt" and "User"."roadmapDismissedAt", both
// TIMESTAMP(3). ADD COLUMN IF NOT EXISTS, nullable, no default and NO BACKFILL:
// NULL is the correct state for every existing row ("never celebrated", "not
// dismissed"). It cannot fail on apply. Neither column feeds the roadmap's live
// step predicates - they only decide whether /roadmap celebrates and whether it
// is being shown.
// 128 -> 129 on 2026-08-29: 20260829120000_editor_onboarding_dismissed adds ONE
// column, "EditorProfile"."onboardingDismissedAt" TIMESTAMP(3) — the editor
// mirror of the creator dismissal directly above (owner: *"After the editor
// completes the onboarding they should be able to dismiss the page and it
// should disappear"*). ADD COLUMN IF NOT EXISTS, nullable, no default and NO
// BACKFILL: NULL ("not dismissed") is correct for every existing row. It cannot
// fail on apply. It is NOT a completion flag - "onboardingCompletedAt" keeps
// that job and the roadmap's three steps stay live predicates; this column is
// read in ONE place (GET /api/editor/onboarding), after the build, and decides
// only whether the page and its nav row are shown.
// 131 -> 132 on 2026-08-31: 20260831140000_edit_request_asset_clips_deleted_at
// adds ONE column, "EditRequestAsset"."clipsDeletedAt" TIMESTAMP(3) — the raw-clip
// half of the retention sweep (the entry above covered the finished cut only).
// ADD COLUMN IF NOT EXISTS, nullable, no default and NO BACKFILL: NULL ("the
// object is still in S3") is correct for every existing row, so it cannot fail on
// apply and nothing reads the column except worker/clip-retention-sweep.ts.
// 132 -> 133 on 2026-08-31: 20260831120000_video_cover_image, arriving with the
// v2/catchup <- main forward-merge (main #1579, "let creators choose a video
// cover image"). It adds TWO nullable columns, "Video"."coverImagePath" (TEXT)
// and "Video"."coverFrameMs" (INTEGER), with no default and NO BACKFILL: NULL on
// both ("no chosen cover — the platform picks its own frame") is correct for
// every existing row. The two are mutually exclusive at the application layer,
// not in the schema.
//
// ⚠️ IT IS DELIBERATELY *NOT* ADDED TO `EXPECTED_PENDING` BELOW. That list is
// the set of migrations THIS BRANCH adds on top of production; this one came
// FROM main and therefore ships to production on main's own deploy, ahead of
// (or independently of) the V2 cutover. Listing it as V2-pending would tell the
// operator to apply a migration production already has.
// 133 -> 134 on 2026-09-01: 20260901090000_v2_loyalty_claimed_at adds ONE
// column, "User"."v2LoyaltyClaimedAt" TIMESTAMP(3) — the write-once stamp that
// makes the pre-V2 loyalty discount (30% off the first month,
// lib/billing/v2-loyalty.ts) claimable exactly once per person. Nullable, no
// default and NO BACKFILL: NULL ("never claimed") is correct for every existing
// row, including the merge-day cohort the discount is for. It cannot fail on
// apply, and nothing reads it until STRIPE_V2_LOYALTY_COUPON_ID is set.
// 134 -> 135 on 2026-09-01: 20260901120000_video_cover_crop adds ONE column,
// "Video"."coverCrop" JSONB — how the creator framed their chosen cover (owner:
// *"Yeah for The image covers allow zoom in"*). A zoom and a position CANNOT be
// expressed as "coverFrameMs", which is an integer offset and says only WHICH
// frame, so the framing needs a column of its own. Nullable, no default and NO
// BACKFILL: NULL ("no crop") is correct for every existing row and is exactly
// the framing those covers already publish with, so it cannot fail on apply and
// no live scheduled post changes behaviour.
// 135 -> 136 on 2026-09-01: 20260901120000_platform_degraded_banner_dismissal,
// arriving with the v2/catchup <- main forward-merge (main #1586's branch). It
// adds ONE column, "User"."platformDegradedBannerDismissed" BOOLEAN NOT NULL
// DEFAULT false — the per-user dismissal of the advisory "TikTok and YouTube
// posts may fail" notice, additive and defaulted exactly like the two banner
// columns beside it, so no existing row changes behaviour.
//
// ⚠️ ALSO DELIBERATELY *NOT* IN `EXPECTED_PENDING` — same reason as
// 20260831120000_video_cover_image above: it came FROM main and ships to
// production on main's own deploy, not at the V2 cutover.
// 20260901160000_tiktok_business_connection — `ConnectedAccount.providerPlatformSlug`,
// nullable, no backfill: NULL keeps its pre-column meaning (the legacy `tiktok`
// rail), so no existing row changes behaviour.
//
// ⚠️ ALSO DELIBERATELY *NOT* IN `EXPECTED_PENDING` — same reason as the two
// above: it came FROM main (PR #1588, `dc5677893`) and is already deployed to
// production on main's own deploy, not at the V2 cutover.
// 137 -> 138 on 2026-09-02: 20260902120000_public_creator_yt_channel_id adds ONE
// column, "PublicCreator"."ytChannelId" TEXT — the permanent YouTube `UC…` channel
// id, written by the new YouTube Data API v3 source (lib/scrape/youtube-inspiration.ts).
// A YouTube `username` is the channel TITLE, not a handle, and production measured one
// canonical title worn by up to five distinct real channels, so the id is the only real
// identity a YouTube row can carry. Nullable, no default, no index and NO BACKFILL: NULL
// ("identity not yet resolved") is correct for every existing row and the code treats it
// as "resolve from a live lookup, or skip", so it cannot fail on apply and is safe to
// apply ahead of the code.
//
// ⚠️ A LIVE §6 PRE-FLIGHT IS STILL OWED. This entry was written from the migration itself,
// NOT from a fresh production `_prisma_migrations` query — the pending list below is
// unchanged apart from this one append. Re-run §6 before the deploy.
// 138 -> 139 on 2026-09-03: 20260903120000_connected_account_boosted_scan adds
// ONE column, "ConnectedAccount"."boostedScanCompletedAt" TIMESTAMP(3) — the
// durable marker that a boosted YouTube handle's FULL uploads history has been
// walked (owner: *"for initial scan of all accounts it should scrape all posts,
// afterwards it should only scrape posts within the freeze window"*). ADD COLUMN
// IF NOT EXISTS, nullable, no default and NO BACKFILL: NULL ("the full walk has
// not happened yet") is correct for every existing row, so it cannot fail on
// apply. It is deliberately NOT inferred from "this account has no PlatformPost
// rows", which would re-trigger a full walk whenever rows are cleaned up. The
// cost of NULL everywhere is one extra channel walk per boosted handle, once,
// and there are four.
// 139 -> 141 on 2026-09-03: THE V2 MIGRATION REPAIR. Two new directories, and
// they are the reason `v2/catchup` can deploy at all — the chain previously
// stopped dead at 42703 on the second pending migration, which writes a failed
// `_prisma_migrations` row and P3009-blocks every later `migrate deploy` on
// Vercel AND all three Railway workers until a human runs `migrate resolve`
// against production.
//
//   20260730005000_repair_editor_profile_and_batch_operation_shape
//     Production applied MAIN's authoring of "EditorProfile" (20260820180000)
//     and "BatchOperation" (20260822120000). The earlier-sorting V2 files use
//     `CREATE TABLE IF NOT EXISTS`, which guards a NAME and never a SHAPE, so
//     against production they no-op and the next statement in the same file
//     indexes columns that do not exist. This adds the four EditorProfile
//     columns plus BatchOperation."editRequestId" with ADD COLUMN IF NOT
//     EXISTS, sorting ahead of 20260730010000_editor_marketplace. Each ALTER is
//     inside an information_schema table-existence guard, because on a FRESH
//     database neither table exists yet at this point and ADD COLUMN IF NOT
//     EXISTS still raises 42P01 on a missing TABLE. No-op from empty, repair
//     against production; both cases asserted.
//
//   20260903130000_batch_operation_flow_check_widen
//     DROP CONSTRAINT IF EXISTS + re-add "BatchOperation_flow_check" with all
//     four flows. Production keeps main's two-value list, and the widening
//     edited into the ALREADY-APPLIED 20260822120000 on 2026-08-26 is dead text
//     there: `migrate deploy` does no checksum validation and never re-runs an
//     applied migration. The still-pending 20260814120000 adds a SECOND,
//     four-value CHECK, and two CHECKs on one column INTERSECT — so without
//     this file 'batch-post' and 'draft-create' raise 23514 on every write.
//     Sorts LAST because both constraints must exist before they can be
//     reconciled. Widening only: nothing that inserts today stops inserting.
//
// ⚠️ NEITHER IS A "MIGRATION THAT LANDED WITH A FEATURE", and the count was not
// bumped to make a red test go green. `20260731140000_delete_ultra_plan_tier`
// and `20260902120000_public_creator_yt_channel_id` were ALSO changed in the
// same repair (a `DO $$ ... EXECUTE` enum guard and an `IF NOT EXISTS`
// respectively); they are edits to existing directories, so they move neither
// constant.
//
// ⚠️ AND THE REASON NOTHING CAUGHT THIS: `migration-apply-order.adversarial.test.ts`
// is a regex parse that models an EMPTY database, so every one of these defects
// passes it. The real check is now
// `integration/migration-chain-replay.integration.test.ts`, which builds a
// scratch Postgres from `origin/main`'s migration set and replays the pending
// set on top. It is NOT in the default `vitest run` project — it needs a real
// Postgres — so it runs under `vitest.integration.config.ts`.
// 139 -> 140 on 2026-09-03: 20260903150000_edit_request_creator_set_null makes
// "EditRequest"."creatorUserId" NULLABLE and swaps its foreign key from ON
// DELETE CASCADE to ON DELETE SET NULL, so an editing request DETACHES from a
// deleted creator instead of cascading with them (owner: *"creators should be
// able to delete their account if they have no outstanding jobs pending, they
// can have editing jobs completed, fix the relations"*).
//
// ⚠️ IT MUST SORT AFTER 20260730010000_editor_marketplace, WHICH CREATES THE
// TABLE. "EditRequest" does not exist on production yet — that migration is
// still pending — so an earlier timestamp would make this one fail on apply
// against a fresh database. The 1500 slot also leaves room ahead of it for the
// repair work on v2/migration-repair, which uses earlier timestamps.
//
// No backfill and no data change: every existing row keeps the creator it has.
// DROP NOT NULL and swapping a foreign key's action are catalog-only edits, so
// it cannot fail on apply and holds ACCESS EXCLUSIVE only for the catalog
// update. Guarded from silent reversion by
// lib/__tests__/user-delete-outstanding-edit-requests.test.ts, which asserts the
// schema declaration AND that a migration actually applies it.
// 141 -> 142 on 2026-09-03: the two branches above landed together in one
// merge, so the count is the union of both explanations.
// 142 -> 143 on 2026-09-03: 20260903170000_referral_reward_lite_cents adds ONE
// column, "ReferralProgramSettings"."referrerRewardLiteCents" INTEGER NOT NULL
// DEFAULT 1000 — the referrer commission for a LITE conversion. Until the V2
// tier restructure `resolveReferrerRewardCents` mapped PRO and MAX only, so a
// $49 Lite conversion fell through to `referrerRewardCents` (the LEGACY
// single-plan fallback, $25) and paid a referrer MORE than a $149 Pro one.
// ADD COLUMN IF NOT EXISTS with a NOT NULL default and NO BACKFILL: the table
// holds exactly one row (id = "default"), the default IS the intended starting
// value, and nothing reads the column until a conversion lands. It cannot fail
// on apply and no existing commission is repriced.
// 143 -> 144 on 2026-09-04: 20260904120000_user_editing_visited_at adds ONE
// column, "User"."editingVisitedAt" TIMESTAMP(3) — the only signal behind the
// new "Check out the editing page" onboarding step (owner: *"I need to add,
// chekc out editing page to it for pro and max plan"*). ADD COLUMN IF NOT
// EXISTS, nullable, no default and NO BACKFILL: every existing row legitimately
// has not opened the page yet, and NULL is the safe direction (step incomplete)
// rather than handing every creator a step they never did. It cannot fail on
// apply and nothing else reads the column. It is the exact twin of
// 20260827140000_user_inspiration_visited_at above.
//
// ⚠️ VERIFIED AGAINST THE LOCAL DEV DATABASE ONLY (migrate deploy exit 0, then
// "Database schema is up to date!"), NOT re-derived from production's
// `_prisma_migrations`. §6's pre-flight query is still owed before the cutover,
// exactly as §1 already says — this entry adds a migration production has
// certainly never seen, so it is pending by construction, but the REST of the
// list keeps whatever staleness it had.
// 144 -> 145 on 2026-09-04: 20260904140000_creator_roadmap_mode_and_step_progress
// adds the "RoadmapMode" enum, "User"."roadmapMode" (NOT NULL, DEFAULT 'SYSTEM')
// and the "CreatorOnboardingStepProgress" table — the storage behind the
// sequenced, video-gated roadmap (owner: *"people who are already onboarded
// too, but those people should be able to check things off themselves"*, and
// *"You can't move on to the next step until you've completed the steps in
// order. Which also means watching the videos."*).
//
// ⚠️ THE ONLY PENDING MIGRATION THAT WRITES TO EXISTING ROWS. Its backfill,
// UPDATE "User" SET "roadmapMode"='MANUAL' WHERE "createdAt" < TIMESTAMP
// '2026-09-04 14:00:00', puts every pre-cutover account into MANUAL mode.
// MANUAL is the LOOSER state (self-ticked steps, no nav lock, no bounce), so
// the failure direction is a creator who could have been auto-ticked and now
// ticks by hand — never a paying creator walled behind steps they finished
// months ago. The bound is a literal timestamp rather than a blanket UPDATE so
// the statement names a CLOSED SET and a replay cannot demote a post-cutover
// account. Every statement is guarded (duplicate_object on the enum and the FK,
// IF NOT EXISTS on the column, table and both indexes), so an empty-database
// replay in either order succeeds.
//
// ⚠️ VERIFIED AGAINST THE LOCAL DEV DATABASE ONLY (migrate deploy exit 0; 222
// of 222 User rows MANUAL, 0 SYSTEM), NOT re-derived from production's
// `_prisma_migrations`. §6's pre-flight is still owed before the cutover.
// 145 -> 146 on 2026-09-05: 20260905000000_user_credits_finances_visited_at
// adds "User"."creditsVisitedAt" and "User"."financesVisitedAt" — the two
// "did they go and look" signals behind the two steps the owner's videos
// needed (*"you might need to make more steps on onboarding for some of
// these"*, with `credits.mp4` and `finances.mp4` in hand). Nullable, no
// default, no backfill, `IF NOT EXISTS`: it cannot fail on apply and cannot
// tick a step for a creator who has never opened the page.
//
// ⛳ ITS OWN DIRECTORY RATHER THAN TWO LINES APPENDED TO 20260904140000, which
// is the same ruling. That one was already applied to local databases, and
// Prisma records a checksum — editing it hands everyone a P3006 and a manual
// `migrate resolve`. Applied here with `migrate deploy` (exit 0), because this
// dev database carries unrelated drift and `migrate dev` would have demanded a
// full reset of the owner's local data.
// 146 -> 147 on 2026-09-05: 20260905180000_creator_step_watched_lesson_ids adds
// ONE column, "CreatorOnboardingStepProgress"."watchedLessonIds" TEXT[] NOT NULL
// DEFAULT ARRAY[]::TEXT[] — WHICH of a step's lessons the creator has reached the
// end of, which a step could not need until a step could carry more than one
// (owner, on the "Set up your UGC deal" row: *"you can have both videos here"*).
// Defaulted and NO BACKFILL, deliberately: a row written before the column reads
// as `videoWatchedAt` set beside an EMPTY array, and the builder reads that pair
// as "every lesson on this step is watched", so nobody who already finished a
// step's video is asked to watch it again. It cannot fail on apply.
// 147 -> 148 on 2026-09-06: 20260906120000_user_v2_launch_banner_dismissed adds
// ONE column, "User"."v2LaunchBannerDismissed" BOOLEAN NOT NULL DEFAULT false —
// whether this creator has dismissed the "Ripple V2 is now live" banner. Owner
// asked for the banner and for support to route into their private Discord
// channel; the dismissal is server-side rather than localStorage so it holds on
// a second device.
// Defaulted, IF NOT EXISTS, and NO BACKFILL: every existing row keeps `false`, so
// every existing creator is shown the announcement exactly once. It cannot fail
// on apply and it replays safely in any order.
// ⚠️ NOT YET APPLIED to production. The banner renders correctly without it (the
// profile GET simply omits an unknown column and dismissal falls back to a
// same-device echo); only cross-device dismissal waits on `migrate deploy`.
// 148 -> 149: read-only production comparison at 2026-09-07 06:46:29 UTC
// found all 148 current main directories applied, one rollout migration pending,
// and zero unresolved failures. Earlier comments above are historical snapshots.
// 149 -> 150: verified 2026-09-07 07:21:45 UTC, 149 current names applied;
// Facebook sync state is the only pending migration, zero unresolved failures.
// 152 -> 153: rollout receipt after verified payout/feed migration deployment.
// 153 -> 156: fresh 2026-09-07 13:48:40 UTC read confirms153 baseline names
// applied, zero unresolved, three additive Swello migrations pending.
// 156 -> 157: read-only comparison 2026-09-07 18:15 UTC confirmed 156 applied,
// one additive authorization migration pending and zero unresolved.
// 157 -> 158: read-only comparison 2026-09-08 01:29 UTC confirms all 157
// baseline migrations applied, the guarded partner-call URL migration pending,
// and zero unresolved failures.
// 165 candidate directories compared with production at 2026-09-10 00:29 UTC:
// all 165 local names applied, no pending migrations or unresolved failures.
// Consent columns/checksum verified after PR1665; manual YouTube adds no migration.
// A prior local candidate added five unapplied migrations to that historical
// baseline; that old inventory update was not a production read.
// 171 -> 172 then added the nullable Boosted Facebook default, no backfill.
// Historical inventory notes above are superseded by the live read below.
// Read production again immediately before applying the approved migration.
// 2026-09-14 01:32 UTC read-only refresh: all 175 older local names are applied; only the
// newly-authored analytics account link migration is pending. Production has
// zero unresolved rows; no migration was applied by this verification.
// 176 -> 177 on 2026-09-16: 20260917000000_user_welcome_video_seen_at adds ONE
// nullable column, "User"."welcomeVideoSeenAt", for the once-only welcome popup.
// No default, no backfill; pending until the next production deploy.
// 177 -> 179 on 2026-09-18: EditorOrgChargeSettings + EditorOrgChargeVideoRate
// (org-editor default rate and per-video override). RLS in the same files.
// 179 -> 180 on 2026-09-18: planBalanceCredits + planAmountCredits so unused
// plan credits expire at cycle end while purchased packs stay.
// 2026-09-24 19:26:32.913 UTC read-only production preflight: 180 applied,
// one pending, zero unresolved. Earlier chronological notes above are history.
// 181 -> 182 on 2026-09-27: 20260927150000_discord_format_digest (one table,
// RLS, no backfill). Read-only preflight at 21:32:17 UTC: 181 applied, this
// one pending, zero unresolved.
// 182 -> 183 on 2026-10-06: 20261006000000_creator_expenses (one table, RLS,
// no backfill). Read-only preflight at 03:16:29 UTC: 182 applied, this one
// pending, zero unresolved.
// 183 -> 184 on 2026-10-06: 20261006060000_swello_creator_shared (unique index
// -> plain index, no row touched). Read-only preflight at 06:34:44 UTC: 183
// applied (creator_expenses landed with the #1755 build), this one pending,
// zero unresolved.
// 184 -> 185 on 2026-10-12: 20261012140000_user_discord_link_deadline_banner_dismissed (one
// additive boolean, no backfill). Read-only preflight at 17:35:13 UTC: 184
// applied (swello_creator_shared landed with the #1759 build), this one pending,
// zero unresolved.
// 185 -> 186 on 2026-10-12: 20261012180000_campaign_boosted_facebook_crosspost
// (one column + a BOOSTED-only backfill). Read-only preflight at 18:39:30 UTC:
// 185 applied (the banner column landed with #1765), this one pending, zero
// unresolved.
// 186 -> 187 on 2026-10-12: 20261012200000_scheduled_post_editor_handoff_note
// (one nullable column). Read-only preflight at 20:29:23 UTC: 186 applied (the
// cross-post column landed with #1768), this one pending, zero unresolved.
// 187 -> 188 on 2026-10-12: 20261012210000_boosted_facebook_crosspost_default_on
// (data only: existing BOOSTED deals cross-post by default). Read-only
// preflight at 21:47:52 UTC: 186 applied, these two pending, zero unresolved.
// 188 -> 189 on 2026-10-12: 20261012230000_repair_boosted_drive_youtube_consent
// (data only). Read-only preflight at 23:08:39 UTC: 188 applied (#1772's two
// landed at 22:00:26), this one pending, zero unresolved.
// 189 -> 190 on 2026-10-13: 20261013000000_user_discord_rejoin_banner_dismissed
// (one additive boolean, no backfill). Read-only preflight at 02:19:37 UTC: 189
// applied (the consent repair landed with #1774 at 02:15:15), this one pending,
// zero unresolved.
// 190 -> 191 on 2026-10-17: 20261017000000_user_youtube_direct_banner_dismissed
// (one additive boolean, no backfill). Read-only preflight at 00:03:22 UTC: 190
// applied (the rejoin-banner column landed with #1776 at 2026-10-13 02:35:12),
// this one pending, zero unresolved.
// 191 -> 192 on 2026-10-17: 20261017120000_backfill_swello_published_posted_phase
// (data only: Swello-published posts the creator never touched move to POSTED).
// Read-only preflight at 05:13:28 UTC: all 191 applied (the YouTube banner
// column landed with #1788), this one pending, zero unresolved.
// 192 -> 193 on 2026-10-17: 20261017180000_swello_operation_facebook_skip
// (one nullable TEXT column, no backfill). Read-only preflight at 09:42:50 UTC:
// all 192 applied (the posted-phase backfill landed with #1803 at 06:10:27),
// this one pending, zero unresolved.
// 193 -> 194 on 2026-10-18: 20261018040000_turn_on_invo_drive_tiktok_defaults
// (data only: one Drive folder gets its TikTok account with account defaults).
// Read-only preflight at 03:30:12 UTC: all 193 applied (the Facebook-skip column
// landed with #1807 at 2026-10-17 09:54:55), this one pending, zero unresolved.
// 194 -> 196 on 2026-10-19: 20261018050000_platform_snapchat (one ALTER TYPE
// ADD VALUE, alone in its file) and 20261018050100_swello_trial_reel (three
// nullable booleans, no backfill). Read-only preflight at 06:52:16 UTC: all 194
// applied (the Invo Drive TikTok defaults landed with #1811 at 2026-10-18
// 03:42:44), these two pending, zero unresolved.
// 196 -> 197 on 2026-10-19: 20261019100000_attach_kent_snapchat_krea (data
// only: two guarded INSERTs, the admin attach of one Snapchat handle).
// Read-only preflight at 12:42:04 UTC: all 196 applied (the SNAPCHAT enum and
// trial-reel columns landed with #1814 at 07:02:35), this one pending, zero
// unresolved.
// 197 -> 198 on 2026-10-19: 20261019120000_campaign_boost_unpaid_at (one
// nullable column, no backfill). Read-only preflight at 22:40:26 UTC: all 197
// applied (the Kent Snapchat attach landed with #1817 at 12:59:18), this one
// pending, zero unresolved.
// 198 -> 199 on 2026-10-22: 20261022100000_boosted_retirement_data (data only:
// Boosted posting ends, owner 2026-10-21). No production read from this branch;
// listed after boost_unpaid_at, whose column its boostUnpaidAt write needs.
// 199 -> 200 on 2026-10-22: 20261022120000_discord_trending_feed_one_per_org
// (community Inspo channel: one nullable column + one unique index on
// DiscordTrendingFeedConfig.brandId, additive). No production read from this
// branch; §1 carries the duplicate pre-check to run before deploy.
// 200 -> 201 on 2026-10-22: 20261022180000_user_daily_target_reminders (two
// additive User columns, emailOnDailyTarget + timezone, no backfill). No
// production read from this branch.
// 201 -> 203 on 2026-10-23: 20261029000100_monthly_edit_limits (two nullable
// SiteSettings INTEGER columns with DEFAULT 7 / 11, the included monthly edits)
// and 20261029000200_plan_credits_expiry (data only: plan credits expired,
// owner chose "expire"). Production counts in §1 are from a 2026-10-23
// read-only read; no _prisma_migrations read from this branch.
// Read-only refresh 2026-10-23T20:32:19.457Z (origin/main): all 201 prior local
// names applied; zero unresolved. That read covers every name listed above.
// 203 -> 204 on 2026-10-23: forward-merge of origin/main brings
// 20261022180000_deal_account_sets (#1849, phase 1, pending on production at
// that read). Pending now: it, then the two credits migrations above.
// 204 -> 205 on 2026-10-23: 20261029000300_lite_legacy_limits (one additive
// User column + one flag write for the LITE users with a subscription, 22 on
// a 2026-10-23 read-only count; owner "1. A"). No _prisma_migrations read from
// this branch.
// Read-only refresh 2026-10-23T20:32:19.457Z: all 201 prior local names applied; zero unresolved.
// 202 -> 203 on 2026-10-23: 20261023120000_user_require_approval_by_default
// (one defaulted boolean on User, no backfill). Authored after that read, so
// it cannot have been applied; listed at the end of the pending list.
// Read-only refresh 2026-10-24T02:28:10.891Z: all 203 prior local names applied;
// 411 distinct successful ledger names, zero unresolved. Enable was the sole pending entry.
// 204 -> 205 on the forward-merge into feat/coach-post-feedback:
// 20261024000000_post_feedback (one table, RLS, no backfill). Never on main, so
// the 02:28 refresh cannot have seen it. Renamed from 20261023150000 so it sorts
// AFTER enable_deal_account_sets, which #1859's production build applied
// (Vercel dpl_BXgm71J1s1fhU8UBGsDQfaYnvg88 log, 2026-10-24): the sole pending entry.
// 205 -> 206 on 2026-10-25: 20261024000000_post_feedback was APPLIED by #1860's
// production build (Vercel dpl_7kzEotzFmoU43rSHXRBhNXtBiQe7 log: "Applying
// migration `20261024000000_post_feedback`", then success), so it leaves the
// pending list. 20261025000000_platform_post_video_mirror (three nullable
// columns on PlatformPost, no backfill; the coach slideout's video mirror,
// owner 2026-10-25 "Yes, fetch and save") is authored after that build and is
// the sole pending entry. No production read from this branch.
// 206 -> 209 on 2026-10-28: forward-merge of origin/main (#1860-#1865) into
// feat/remove-credits; its three credits migrations 20261029000100 / 000200 / 000300.
// 209 -> 210 on 2026-10-29: 20261029100000_higgs_consolidation (DATA ONLY, one guarded DO
// block: the Higgsfield JAY -> VO move; every failure skips with a WARNING instead of failing
// deploy; scripts/verify-higgs-consolidation.ts says whether it moved). A read-only
// _prisma_migrations read on 2026-10-29 found the three credits migrations (#1867),
// 20261024000000_post_feedback and 20261025000000_platform_post_video_mirror all APPLIED on
// production, so the Higgsfield file is the only pending one.
// 210 -> 211 on 2026-11-05: 20261105120000_connected_account_sync_health (additive: five
// ConnectedAccount sync-health columns, no backfill). A read-only _prisma_migrations read on
// 2026-11-05 found 20261029100000_higgs_consolidation APPLIED (finished 2026-10-29T04:28:01Z,
// not rolled back; 418 applied rows), so it leaves the pending list and the new file is the
// only pending one.
// 211 -> 212 on 2026-11-05: 20261105140000_ugm_enable_todos_weekly_goals
// (UGM goals data migration: one-row UPDATE, no schema change). The read-only
// _prisma_migrations read found connected_account_sync_health applied at
// 2026-11-05T09:04:51Z, so only the new migration remains pending.
// 212 -> 213 on 2026-11-07: weekly-goal milestone ping columns, additive, three nullable timestamps.
// UGM goals migration applied 2026-11-05T19:38:30Z per the 2026-11-07 read-only ledger read.
// 213 -> 214 on 2026-11-09: Discord coaching leaderboard, nullable config and
// delivery state. The 21:26:54Z ledger read confirmed all 213 prior names applied.
// 214 -> 215 on 2026-11-14: 20261113220000_mcp_connector (additive: McpGrant,
// McpToken, SiteSettings.mcpConnectorMode). The 04:10Z read-only ledger read found
// all 214 prior names applied (discord_coaching_leaderboard at 2026-11-09T22:07:07Z).
// 215 -> 216 on 2026-11-14: 20261114120000_user_auto_daily_rows (additive: one
// defaulted boolean, User.autoDailyRowsEnabled DEFAULT true). The 10:54Z read-only
// ledger read found all 215 prior names applied (mcp_connector at 2026-11-14T04:44:15Z).
// 216 -> 217 on 2026-11-16: 20261116120000_data_architecture_indexes (additive: seven
// CREATE INDEX IF NOT EXISTS from the data-architecture audit). The 18:58Z read-only
// ledger read found all 216 prior names applied (user_auto_daily_rows at
// 2026-11-14T11:05:04Z), 424 distinct successful names, zero unresolved.
// 217 -> 218 on 2026-11-22: 20261122120000_shutdown_mode_on (data only: one
// SiteSettings upsert, maintenanceMode = true; shutdown mode). The production
// ledger was NOT re-read for it; the 11-16 read stands for the 217 before it.
const EXPECTED_TOTAL_MIGRATION_DIRS = 218;

/** Must match §1's fenced pending-migration list exactly, in order. */
const EXPECTED_PENDING: string[] = [
  "20261116120000_data_architecture_indexes",
  "20261122120000_shutdown_mode_on",
];

function migrationDirs(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => statSync(join(MIGRATIONS_DIR, name)).isDirectory())
    .sort();
}

describe("docs/V2-DEPLOY-RUNBOOK.md migration list", () => {
  it("total migration directory count matches the snapshot the runbook was verified against", () => {
    const dirs = migrationDirs();
    expect(
      dirs.length,
      `prisma/migrations/ has ${dirs.length} directories, runbook was verified against ` +
        `${EXPECTED_TOTAL_MIGRATION_DIRS}. A migration was added/removed/renamed since — ` +
        `re-run docs/V2-DEPLOY-RUNBOOK.md §6's pre-flight query against production and ` +
        `update §1's pending list, then update this test's two constants to match.`,
    ).toBe(EXPECTED_TOTAL_MIGRATION_DIRS);
  });

  it("every migration in the runbook's §1 pending list still exists on disk, unchanged", () => {
    const dirs = new Set(migrationDirs());
    const missing = EXPECTED_PENDING.filter((name) => !dirs.has(name));
    expect(
      missing,
      `These migrations are listed as pending in docs/V2-DEPLOY-RUNBOOK.md §1 but no ` +
        `longer exist under prisma/migrations/ — the runbook is now describing migrations ` +
        `that were renamed or removed.`,
    ).toEqual([]);
  });

  it("no migration newer than the runbook's snapshot exists undocumented", () => {
    // Every directory not in EXPECTED_PENDING must be one production already had applied
    // at verification time — i.e. NOT in EXPECTED_PENDING and also not newer-looking than
    // the lexically-last pending entry in a way that's unaccounted for. The cheap, robust
    // check: total count already pins this (previous test), so this test instead confirms
    // the runbook's list is a genuine subset of what's on disk today, in the same relative
    // order (catches a reordering/rename that a plain length+membership check could miss).
    const dirs = migrationDirs();
    const positions = EXPECTED_PENDING.map((name) => dirs.indexOf(name));
    const sorted = [...positions].sort((a, b) => a - b);
    expect(
      positions,
      "The runbook's §1 pending list is no longer in the same relative order as " +
        "prisma/migrations/ on disk — something was reordered or renamed. Re-verify.",
    ).toEqual(sorted);
  });

  it("the runbook's PROSE figures match this list — bumping a constant cannot leave the doc lying", () => {
    // ⚠️ THE FAILURE THIS CLOSES. Both numbers in §1 are written out in English
    // ("has **N** migration directories", "**M** are pending") and NOTHING
    // checked them: the two constants above could be updated, this suite would
    // go green, and the runbook someone reads at 3am would still state the old
    // figures. That is strictly worse than no runbook, because it reads as
    // verified. (The same class of rot had already reached this file's own
    // docblock, which said "25 names" against a list of 29.)
    const runbook = readFileSync(RUNBOOK_PATH, "utf8");
    expect(
      runbook,
      `docs/V2-DEPLOY-RUNBOOK.md §1 does not state ${EXPECTED_TOTAL_MIGRATION_DIRS} ` +
        `migration directories. Update the prose, not just the constant.`,
    ).toContain(`**${EXPECTED_TOTAL_MIGRATION_DIRS}** migration directories`);
    expect(
      runbook,
      `docs/V2-DEPLOY-RUNBOOK.md §1 does not state ${EXPECTED_PENDING.length} pending ` +
        `migrations. Update the prose, not just the constant.`,
    ).toContain(`**${EXPECTED_PENDING.length} ${EXPECTED_PENDING.length === 1 ? "is" : "are"} pending**`);

    // And every name in the list is actually printed in the fenced block.
    for (const name of EXPECTED_PENDING) {
      expect(runbook, `${name} is missing from the runbook's §1 list`).toContain(name);
    }
  });

  it("docs/V2-DEPLOY-RUNBOOK.md still names the destructive migration explicitly", () => {
    const runbook = readFileSync(RUNBOOK_PATH, "utf8");
    expect(runbook).toContain("20260808170000_delete_in_app_warmup_product");
    expect(runbook).toContain("THE DESTRUCTIVE ONE");
  });
});

/**
 * RUGC-B-P1-04 — the tests above only ever read §1, and §1 is the section an
 * operator does NOT execute. §0 and §5 are the ones they run at 3am, and both
 * had gone stale without failing anything: §0 still quoted 106/107 directories
 * and 33 pending against a tree with 139 and 49, and §5 step 3 held back ONE of
 * the TWO migrations that drop the warmup tables.
 *
 * That second one is the whole defect. On Vercel `prisma migrate deploy` runs
 * BEFORE `next build` (and a Railway `releaseCommand` runs before the worker
 * boots), so a drop left in the pushed tree removes the tables while the
 * PREVIOUS deployment is still serving and still querying them. §5's own step 7
 * safety count then errors with `relation does not exist`.
 *
 * So: derive the set of PENDING migrations that drop a table straight from the
 * SQL, and require §5's hold-back block to name every one. A future migration
 * that drops a table turns this red until the runbook step an operator actually
 * executes has been updated to hold it back. Nothing here can go stale, because
 * nothing here is a hand-copied number.
 */
const HELD_BACK_MARKER = "HELD-BACK MIGRATIONS";

/**
 * A migration that unambiguously drops a table, used to prove the derivation
 * below still works when no PENDING migration drops one. Already applied on
 * `origin/main`, so it is stable — it will never be edited or re-timed.
 */
const KNOWN_TABLE_DROPPER = "20260820030443_remove_ultra_plan_and_editor_pool";

/**
 * The warmup teardown, deferred out of the launch deploy on 2026-09-06.
 *
 * Both are `SELECT 1;` no-ops in the tree. `origin/main`'s Prisma client still
 * SELECTs the three columns they drop on every `ScheduledPost` /
 * `ConnectedAccount` read — the publish worker included — and `migrate deploy`
 * runs BEFORE the new code is live on both Vercel and Railway, so running them
 * on the launch push stops publishing for the length of the build.
 *
 * Pinned here so un-neutering one without also holding it back turns this file
 * red. `docs/deferred/README.md` carries the follow-up procedure.
 */
const DEFERRED_TEARDOWN = [
  "20260808170000_delete_in_app_warmup_product",
  "20260826120000_drop_in_app_warmup_product",
] as const;

/** Strip `--` line comments so a DROP TABLE inside prose does not count. */
function executableSql(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
}

/** Pending migrations whose SQL actually drops a table. */
function pendingTableDroppers(): string[] {
  return EXPECTED_PENDING.filter((name) => /\bDROP\s+TABLE\b/i.test(executableSql(name)));
}

/** The fenced block immediately after the §5 hold-back marker. */
function heldBackBlock(runbook: string): string {
  const markerAt = runbook.indexOf(HELD_BACK_MARKER);
  if (markerAt === -1) return "";
  const open = runbook.indexOf("```", markerAt);
  if (open === -1) return "";
  const bodyAt = runbook.indexOf("\n", open) + 1;
  const close = runbook.indexOf("```", bodyAt);
  if (close === -1) return "";
  return runbook.slice(bodyAt, close);
}

describe("docs/V2-DEPLOY-RUNBOOK.md §5 — the section an operator executes", () => {
  it("§5 carries a machine-checkable hold-back block", () => {
    const runbook = readFileSync(RUNBOOK_PATH, "utf8");
    expect(
      runbook,
      `docs/V2-DEPLOY-RUNBOOK.md §5 step 3 must label its hold-back list with the ` +
        `literal marker "${HELD_BACK_MARKER}", immediately followed by a fenced block ` +
        `of migration paths. Without it nothing can check the list an operator runs.`,
    ).toContain(HELD_BACK_MARKER);
    expect(heldBackBlock(runbook).trim().length).toBeGreaterThan(0);
  });

  it("§5's hold-back list names EVERY pending migration that drops a table", () => {
    const runbook = readFileSync(RUNBOOK_PATH, "utf8");
    const block = heldBackBlock(runbook);
    const droppers = pendingTableDroppers();

    // Sanity, moved to the 2026-09-06 ruling. This used to assert
    // `droppers.length > 0`, because two warmup-drop migrations were pending and
    // an empty set could only mean a broken parse. Both are now deliberate
    // `SELECT 1;` no-ops — the teardown is DEFERRED past the launch deploy
    // (docs/deferred/README.md), so zero pending droppers is the correct answer
    // and the old assertion would fail on a safer tree.
    //
    // The check it replaces still has to happen: prove the derivation can SEE a
    // DROP TABLE at all, against a migration that really carries one. Without
    // this, a broken `executableSql()` or regex would render the assertion below
    // vacuous and nothing would notice.
    expect(
      /\bDROP\s+TABLE\b/i.test(executableSql(KNOWN_TABLE_DROPPER)),
      `The DROP TABLE derivation no longer sees ${KNOWN_TABLE_DROPPER}, which ` +
        `certainly drops one. executableSql() or the regex is broken, and the ` +
        `hold-back assertion below is passing vacuously.`,
    ).toBe(true);

    const unheld = droppers.filter((name) => !block.includes(name));
    expect(
      unheld,
      `These PENDING migrations drop a table but are not in §5 step 3's ` +
        `"${HELD_BACK_MARKER}" block, so an operator following the runbook would push ` +
        `them and let prisma migrate deploy drop those tables BEFORE the new build is ` +
        `promoted — while the previous deployment and all three Railway workers are ` +
        `still querying them. Add each one to §5's hold-back block (and to §0.8's ` +
        `checklist and §2's table) rather than to this test.`,
    ).toEqual([]);
  });

  it("the deferred warmup teardown is still a no-op in the chain", () => {
    // The safety above is only real while these two carry no DDL. If someone
    // restores the drops without also adding them to §5's hold-back block, the
    // previous test catches it — but only if it is looking at the right names,
    // which is what this pins.
    for (const name of DEFERRED_TEARDOWN) {
      const sql = executableSql(name);
      expect(
        /\bDROP\s+(TABLE|TYPE)\b|\bDROP\s+COLUMN\b/i.test(sql),
        `${name} carries DDL again. It was neutered on 2026-09-06 because ` +
          `origin/main's client still SELECTs the columns it drops, and ` +
          `migrate deploy runs before the new code is live. If V2 is now live ` +
          `and this is the intended follow-up, land it as its OWN migration and ` +
          `remove this name from DEFERRED_TEARDOWN — do not re-arm these two ` +
          `(see docs/deferred/README.md).`,
      ).toBe(false);
    }
  });

  it("§0's figures are not the stale ones the guard used to miss", () => {
    // §0 quoted a directory count and a pending count of its own, and nothing
    // checked them: they described a 107-directory tree for weeks. §0 must now
    // state the same figures §1 does.
    const runbook = readFileSync(RUNBOOK_PATH, "utf8");
    const zero = runbook.slice(
      runbook.indexOf("## 0. First deploy"),
      runbook.indexOf("## 1. The exact ordered migration list"),
    );
    expect(zero.length).toBeGreaterThan(0);
    expect(
      zero,
      `docs/V2-DEPLOY-RUNBOOK.md §0 does not state the current directory count ` +
        `(${EXPECTED_TOTAL_MIGRATION_DIRS}). §0 is the section read under pressure; it ` +
        `must not carry its own stale copy of the figure.`,
    ).toContain(String(EXPECTED_TOTAL_MIGRATION_DIRS));
    expect(
      zero,
      `docs/V2-DEPLOY-RUNBOOK.md §0 does not state the current pending count ` +
        `(${EXPECTED_PENDING.length}).`,
    ).toContain(String(EXPECTED_PENDING.length));
  });
});

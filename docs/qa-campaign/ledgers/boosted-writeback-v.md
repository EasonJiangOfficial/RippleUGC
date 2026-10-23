# Verifier ledger — stream boosted-writeback (Fable verifier, 2026-09-05)

## Lane and method
- Worktree `.claude/worktrees/v2-qa` (branch v2/qa @ cb84bb03f). Lane `QA_LANE=boosted_writeback_v` (env.sh refuses hyphens), `QA_PORT=3102`,
  `QA_STUB_PORT=4102`, Redis `ripple-qa-redis-boosted_writeback_v` on 63803, database `ripplev2_qa_boosted_writeback_v`, reset with
  `reset-lane-db.sh boosted_writeback_v` before the first scenario. Guard: `qa.sh node -e ...__qaPreflightInstalled` -> true; every process printed the
  `[qa-preflight] sealed: db=ripplev2_qa_boosted_writeback_v` banner. Worker never started (every sweep invoked directly with the real functions).
- Stub knobs: defaults only, plus `sheets.driftedHeader` for the chaos re-run (reset after). Staff answers via POST :4102/qa/staff/fill.
- Fixture: scratchpad/qa-hunt/boosted-writeback-v/01-fixture.mts (bw-campaign BOOSTED; PARTNER handles TT cmtomc0k30001s56z1qme603o,
  YT cmtomc0m80004s56z8ryznmag, IG cmtomc0or0007s56z4ttmz15a, FB cmtomc0rz000as56zdkdjxykw; a second IG handle refused PLATFORM_SLOT_TAKEN).
  Posts created through POST /api/posts as creator-boosted-writeback@qa.ripple.local (login.sh, 2FA via the stub's Resend recording); post.sh.
- Reconciler (scripts/qa/seed/reconcile.mts) after the settlement scenarios and at the end: GREEN except the seed's one documented drift
  (qa-user-creator-workers-crons, drift 7). Invariant 6 checked 25 handed-off posts: clean.
- Hunter's tests re-run in this lane: `qa.sh vitest run -c vitest.qa.config.ts __tests__/qa/boosted-writeback/` -> 5 files, 8 failed | 4 passed,
  each failure on the exact assertion the finding names (vitest-hunter.clean.txt). Test-quality notes below.

## Verdicts on the hunter's findings (replayed from the repro alone)
- boosted-writeback-01 CONFIRMED, BLOCKER. post.sh <+8h>:30Z TT -> 201, sheet post_time_et 20:50 (seconds dropped); control :00 -> settled
  (PUBLISHED/SHEET_PUBLISHED, PlatformPost, email). The :30 post: two ticks, missingFromSheet, SCHEDULED/SHEET_WRITTEN, no log, no mint, charged
  -0.5 (ledger PREMIUM_POST). Cause read: handoff-writer.ts:490-496 hashes the raw ISO; readRowIdentity :538-550 rebuilds via etCellsToUtc (minutes).
- boosted-writeback-02 CONFIRMED. Severity by the rubric letter is BLOCKER (a paid post that strands, staff DID publish it and Ripple never records it);
  exposure is one wall-clock hour per year, so SERIOUS is defensible — recorded as BLOCKER-by-rubric / narrow window. 05:30Z settled, 06:30Z stays
  SCHEDULED/SHEET_WRITTEN after staff filled it; both rows read 2026-11-01 / 01:30.
- boosted-writeback-03 CONFIRMED, BLOCKER. P3 (TT+YT+FB), one TikTok link -> all three targets PUBLISHED, YT/FB platformPostId null, no PlatformPost,
  email "Your post is live on 3 platforms", SHEET_WRITEBACK_PUBLISHED_UNTRACKED ERROR count 2; deal page tile "Published 11" counts it.
  Detail differs from the hunter: the settle's own return carried the untracked pair on the SAME tick; only the alert row lands next tick.
- boosted-writeback-04 CONFIRMED, SERIOUS. PATCH {status:CANCELLED} on SHEET_WRITTEN (>3h ahead) -> 200 {CANCELLED, SHEET_WRITTEN}; sheet row
  RETRACTED; staff fill -> REFUSED + SHEET_WRITEBACK_ROW_REJECTED every tick (occurrenceCount 3 after 3 ticks). PostCard renders "In progress" for
  CANCELLED+SHEET_WRITTEN and "CANCELLED" for CANCELLED+null (postcard.txt). Note: the cancel DID refund 0.5 credits (ledger REFUND "moved off the
  partner rail"), so money is fine; the status shown is wrong.
- boosted-writeback-05 CONFIRMED, SERIOUS (BLOCKER-class strand, but needs 50 permanently-missing older rows; -01/-04 are what manufactures them).
  5 ticks scanned=50 settled=0 missing=50; after deleting the 50 the fresh row settled on the next tick.
- boosted-writeback-06 CONFIRMED, BLOCKER. bwv-overdue-01 (slot 7h past, real writer, staff silent): OVERDUE WARN; PATCH cancel / reschedule /
  premiumRail:false / DELETE all 409 "...locked at 02:51 ET on 2026-09-05 and goes live at 05:51 ET on 2026-09-05, so it can no longer be ...".
  Cancel is the refund path (see -04) and is refused. NOTE: lib/scheduling/lead-time.ts:152-155 docblock declares the past-slot freeze deliberate
  ("the protective answer ... needs no special case") — a developer decision, not an owner ruling in registers.md, and the un-boost path bounds it
  at 24h (UNBOOST_FROZEN_POST_GRACE_MS :805/:835). Council item; stays a finding.
- boosted-writeback-08 CONFIRMED, SERIOUS. Emulated crash state + one tick: marker SHEET_PUBLISHED, notifications 1, emails 1, publishedLogs 1,
  target PUBLISHED with platformPostId 740000000000000099 and platformPost=null; the untracked log for it appears on the NEXT tick.
- boosted-writeback-09 CONFIRMED, SERIOUS. Mocked test fails as stated (one PlatformPost minted on the NORMAL campaign's handle). Black-box added:
  real `unboostCampaign` on a fresh BOOSTED campaign with an admin-attached PARTNER YouTube handle -> campaign NORMAL/boostedAt null, handle STILL
  attached; `runBoostedYouTubeRefresh` then walks it (accountsConsidered 2 incl. the NORMAL one; 09-unboost.mts). Cause read: detach returns 0 when
  the locked snapshot is BOOSTED (billing.ts:882-886 via isAdminControlledConnect); suspendBoost :1645-1648 never detaches; refresh :233-247 no filter.

## Test-quality review (does each fail for the stated reason; would it pass once fixed)
- sheet-identity-key.test.ts: -01 fails on readBack!==written (stated). Passes only for a fix inside handoffSheetRowKey/utcToEtCells (e.g. minute
  truncation of the key); a fix at the POST route (round scheduledAt) or in readRowIdentity leaves it red. -02 asserts k2!==k1 through the ET cells,
  which NO fix can satisfy while the sheet carries only minute ET cells; it documents, it cannot go green without a new cell and a test rewrite.
- writeback-settlement.db.test.ts: -03/-05/-08 fail on the stated assertions and would pass once fixed. -05 seeds 50 rows into the shared lane and
  cleans them before asserting (good).
- postcard-cancelled-shows-in-progress.test.tsx: fails as stated; control render shows "CANCELLED" without the marker, so it goes green with the fix.
- freeze-and-retention.test.ts: -06 fails as stated; passes for any lower bound <=25h. D10/D4 cases pass (documentation).
- boosted-youtube-refresh-normal-campaign.db.test.ts: fails as stated on `minted` (ACCT-scoped). BUT `expect(r.postsDiscovered).toBe(0)` is not
  ACCT-scoped: in a shared lane the mock hands a video to EVERY handle (my run: "3 handles, 3 rows minted"), so after the fix this assertion stays
  red for an unrelated reason, and the test pollutes other boosted handles (bw_youtube, seed) with minted rows it never cleans. Test defect, not product.

## Completeness pass (hunter PASS lines re-run here)
- D1 happy path — PASS (CTRL: PUBLISHED, PlatformPost minted from a @qa_creator link on a @bw_tiktok target, log, notification, email, re-tick no-op).
- D2 two concurrent ticks — PASS (two tsx processes on one answered row: 1 PlatformPost, 1 log, 1 notification, 1 email; the loser hit the
  Notification dedupeKey unique constraint and logged it; both racers report "settled 1" — cosmetic, as the hunter said).
- D4 — PASS/unreachable: second IG handle refused PLATFORM_SLOT_TAKEN in this lane too.
- D5 variants — PASS as documented: garbage / bit.ly / wrong-platform -> PUBLISHED untracked (alert count 3); twoLinks -> TikTok id assigned;
  trailing "." stripped and minted; youtu.be -> dQw4w9WgXcQ minted; instagram reel -> C9abcDEfGh1 minted. Cancelled-then-answered -> refused (-04).
- D10 — PASS (hunter's passing test re-run under the guard).
- E2 tenancy — PASS: creator-boosted-rail session GET/PATCH/DELETE on E2P and P3 -> 404/404/404, absent from their feed, rows unchanged.
- Chaos header drift — PASS: SCHEMA_MISMATCH, SWEEP_BLOCKED ERROR, rows unchanged; knob off -> next tick unblocked, SWEEP_BLOCKED resolved.
- Legacy rows never scanned — PASS: scanned 16 == SHEET_WRITTEN population 16.
- Reschedule of a SHEET_WRITTEN post (delicate, beyond the hunter's list) — PASS: old row SUPERSEDED, new row appended, settled from the new row.
- E3 mobile 390 — BLOCKED same as the hunter: /posts opens on "What are you making?" and ?tab=planner does not switch tabs headlessly; the deal
  page screenshot (shot-campaigns_bw-campaign-390.png) shows tiles clean, "Published 11". The card copy is proven by the component render only.
- E1 impersonation, E4 locales — not applicable, as the hunter recorded. D7, D9(c) — by design / known gap as the hunter recorded.

## Missed findings
- None with a replayable repro. Two notes (not findings): the -09 test's unscoped assertion and lane pollution (above); the freeze docblock
  declaring -06's behaviour deliberate (above).

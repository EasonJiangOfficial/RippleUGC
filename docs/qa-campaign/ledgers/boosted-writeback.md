# Coverage ledger — stream boosted-writeback (Fable hunter, 2026-09-05)

## Lane and method
- Worktree `.claude/worktrees/v2-qa`, branch v2/qa @ 3674d9a08 (tests committed as 8662017d9). Lane `QA_LANE=boosted_writeback`
  (env.sh / createdb-lane.sh refuse a hyphen, so the brief's `boosted-writeback` is `boosted_writeback`), `QA_PORT=3102`,
  `QA_STUB_PORT=4102`, Redis `ripple-qa-redis-boosted_writeback` on 63803, database `ripplev2_qa_boosted_writeback`.
- `node -e "console.log(globalThis.__qaPreflightInstalled)"` → true under `qa.sh`; every process here printed the
  `[qa-preflight] sealed: db=ripplev2_qa_boosted_writeback …` banner. Guard violation: none.
- ENVIRONMENT NOTE (not a product finding): `.env.qa` pins `WORKER_ROLES="publish"` and env.sh loads it under `set -a`, so the
  brief's `WORKER_ROLES=publish,housekeeping` was silently overridden (worker.log: "WORKER_ROLES active: publish";
  "role 'housekeeping' inactive"). boosted-youtube-refresh and partner-analytics-refresh are under the `enrich` role anyway
  (worker/index.ts:4130-4155), clip-retention-sweep under housekeeping. So every sweep in this stream was invoked DIRECTLY
  (plain function, injected `now` where it exists) from scratchpad/qa-hunt/boosted-writeback/*.mts, with the lane worker
  STOPPED after its first two ticks (its every-minute `scheduled-overdue-recovery` would otherwise race the direct calls).
  The worker's first ticks were themselves evidence (see D1/-01). No queue-semantics line in this stream needed the live worker.
- Fixture (01-fixture.mts): campaign `bw-campaign` (BOOSTED, owned by creator-boosted-writeback@qa.ripple.local, MAX), four
  PARTNER handles minted through the REAL `adminAttachPartnerHandle` (TikTok cmtob3jzd0001s551pzrz8kyt, YouTube
  cmtob3jzr0004s5510822b9u8, Instagram cmtob3jzz0007s551wrwtbbkz, Facebook cmtob3k0b000as551ag3l8oqd; a SECOND Instagram
  handle is REFUSED: `PLATFORM_SLOT_TAKEN: @bw_insta_a already holds the instagram partner slot on this UGC Deal`), Video
  `bw-video`. Posts are created through the real door: `post.sh <ISO> <accountIds>` = POST /api/posts as the creator
  (2FA login via login.sh: /2fa/start → code read from the stub's recorded Resend Idempotency-Key → /2fa/verify →
  credentials callback; jar creator.jar), `premiumRail:true`, `creatorRequireApproval:false` (the default holds the post
  at PENDING_APPROVAL and nothing is handed off — noted, by design).
- Stub knobs used: sheets.driftedHeader, sheets.getStatus, oauth.tokenStatus (09-chaos.mts); staff answers via
  POST /qa/staff/fill. The defaults' rapidapi 402 / supabase 403 were never touched (nothing in this stream reaches them).
- Money reconciler (scripts/qa/seed/reconcile.mts) run: fresh lane (baseline), after D2 (07-race), and at the end.
  Verdict every time: GREEN except the seed's one DELIBERATE drift (user qa-user-creator-workers-crons, the
  QA_RECONCILE_IGNORE row the seed documents). Invariant 6 (no duplicate PlatformPost per handoff row) checked 21 rows: clean.
- Screenshots (E3): shot-planner-390.png, shot-campaign-390.png (the boosted deal page at 390×844, creator session).

Verdict key: pass / fail (finding id) / blocked (why) / by-design (ruling) / not reached (why).

## D. Writeback and settlement
- D1 happy path — PASS (control post cmtob65k2000ds5wlolrvzvn9, 02-seconds.mts): staff paste one TikTok link → target
  PUBLISHED with platformPostId, PlatformPost minted with permalinkUrl, PostLog "Published at …", parent PUBLISHED,
  marker SHEET_PUBLISHED, Notification POST_PUBLISHED (dedupeKey post-published:<id>), EmailOutbox post-success:<id>
  "Your post is live on 1 platform". Card: PUBLISHED badge (publishHandoff SHEET_PUBLISHED no longer wins). Re-tick: no-op.
  BUT the same happy path FAILS for any scheduledAt with seconds → finding boosted-writeback-01 (BLOCKER), and for the
  later of two DST fall-back instants → boosted-writeback-02 (SERIOUS). The seed's own five boosted rows carry seconds
  (seed.mts:84-89 `NOW = new Date()`), so the lane worker's very first writeback tick reported missingFromSheet=6 for rows the
  recovery sweep had just appended (00-smoke.mts).
- D2 two concurrent ticks — PASS (07-race.mts): two independent tsx processes ran syncStaffPublishedHandoffs on the same
  answered row at once; exactly 1 PlatformPost, 1 "Published at" PostLog, 1 Notification, 1 EmailOutbox row; marker
  SHEET_PUBLISHED. Cosmetic: BOTH processes log "settled 1" (the loser re-enters and counts the row as settled).
  Reconciler after: green. Run with two direct processes (stronger than two workers behind the cron lock).
- D3 partial staff publish — FAIL boosted-writeback-03 (BLOCKER). Post P3 cmtob93fx000js5wl3is3gve5 (TikTok+YouTube+
  Facebook partner handles); staff paste ONE TikTok link → all three targets PUBLISHED, parent PUBLISHED, marker terminal,
  creator emailed "Your post is live on 3 platforms". YouTube/Facebook: platformPostId null, no PlatformPost, no views,
  no earnings, ever; the row left the scan set so a later link is never read. Only signal: SHEET_WRITEBACK_PUBLISHED_UNTRACKED
  (ERROR, ops) — and it fires one tick LATE (checkUntrackedPublishedPosts runs before the settle: tick N settles, tick N+1
  alerts; out-04.txt). Campaign page shows "Published 9" counting it.
- D4 two Instagram handles on one deal — PASS / UNREACHABLE by construction: the admin attach refuses a second handle per
  platform per deal (PLATFORM_SLOT_TAKEN, lib/connected-account/admin-connect.ts occupancy check), and a boosted post's
  targets must all be token-less (sameRailWhere), so two same-platform partner targets cannot exist. The matcher behaviour
  the map predicts (nothing assigned, both untracked) is documented as a PASSING test
  (freeze-and-retention.test.ts "D4"). NOTE (not filed): the 1:1 fast path assigns a link regardless of handle — control
  post's link was @qa_creator, target @bw_tiktok, minted anyway (assignStaffPostUrls:315-319, by its own docblock).
- D5 link variants — PASS as documented conservatism, with two notes (03-variants.mts, out-03*.txt):
  garbage "posted ✅ 3:15pm" → SETTLED PUBLISHED, no id, untracked (the docblock says non-blank IS the signal);
  bit.ly → settled untracked; wrong-platform (YouTube link on a TikTok target) → settled untracked, nothing names the
  mismatch; two links → the TikTok one assigned, the YouTube one ignored; trailing "." stripped and minted;
  youtu.be and instagram.com/reel/ → minted with the id/shortcode;
  CANCELLED post (PATCH {status:"CANCELLED"} → sheet row ripple_status "RETRACTED … do NOT publish"; staff answer it
  anyway) → REFUSED, SHEET_WRITEBACK_ROW_REJECTED ERROR with the exact reason, nothing written — correct — but the row
  keeps SHEET_WRITTEN forever: scanned and re-refused every tick, and the creator's card says "In progress" →
  finding boosted-writeback-04 (SERIOUS).
- D6 head-of-queue starvation — FAIL boosted-writeback-05 (SERIOUS). 50 permanently-missing SHEET_WRITTEN rows older
  than one fresh, staff-answered row: 5 ticks, scanned=50 missing=50 settled=0 every tick; the fresh row settled on the
  first tick after the 50 were removed (06-d6-d8.mts). -01 and -04 both manufacture exactly such permanent rows.
- D7 publishedAt = sweep tick — BY DESIGN (handoff-writeback.ts:27-46, owner's sheet has no timestamp cell), RECORDED:
  the control post scheduled 16:37Z was settled at 11:37:46Z — publishedAt PRECEDES scheduledAt when staff post early;
  PlatformPost.postedAt = the tick, so the pay cycle and the view window key off the tick, not the real publish.
  Council item; no product change asserted here.
- D8 overdue — PARTIAL PASS / FAIL boosted-writeback-06 (BLOCKER). Row bw-overdue-01 (slot 7h past, staff silent):
  SHEET_WRITEBACK_OVERDUE fires (WARN, set-suppressed; note the recovery module's own docblock says WARN is invisible to
  the health digest). Creator: GET shows SCHEDULED/SHEET_WRITTEN → card "In progress"; PATCH cancel, PATCH reschedule,
  PATCH premiumRail:false, DELETE all 409 with "…locked at 21:43 ET on 2026-09-04 and goes live at 00:43 ET on 2026-09-05,
  so it can no longer be cancelled/moved/switched/deleted" — a go-live time in the past, forever. Charged 0.5 credits,
  never published, no refund path (DELETE is the refund path and is refused).
- D9 views — (a) YouTube refresh on a no-longer-boosted deal: FAIL boosted-writeback-09 (SERIOUS); (b) keep-higher CAS,
  first-scan/window: PASS via the existing worker/__tests__/boosted-youtube-refresh.test.ts (17/17 under the guard);
  (c) non-YouTube boosted posts: KNOWN GAP recorded — after nine staff-published TikTok/IG/FB posts the deal page reads
  "Earnings $0.00", planner targets carry viewCount null; nothing tells the creator views are not counted on these
  platforms. The stub answers every YouTube list with items:[] so the live refresh minted nothing on the lane
  (resolved "not-found"); the D9(a) evidence is the mocked white-box test.
- D10 clip retention — PASS (postBlocksClipDeletion keeps SHEET_PENDING/SHEET_WRITTEN at any age, and a PUBLISHED post
  still under SHEET_WRITTEN; freeze-and-retention.test.ts "D10").

## E. Cross-cutting
- E1 impersonation — NOT REACHED for this stream's writes: the writeback and refresh are worker sweeps with no HTTP
  principal; the creator-facing write routes (boost, picker, post create/patch/delete) are the boosted-rail stream's lines.
- E2 tenancy — PASS: the boosted-rail creator's session (creator2.jar) GET/PATCH/DELETE on P3 → 404/404/404, P3 absent
  from their planner feed, row unchanged (status PUBLISHED, description intact).
- E3 mobile 390 — PASS for what was seen: the boosted deal page (shot-campaign-390.png) renders header, ACTIVE pill,
  Published/Scheduled/Failed/Earnings tiles and the Boosted | Normal posting toggle without clipping; the "In progress"
  card and the freeze copy were verified through the API/DOM data (GET returns SHEET_WRITTEN; PostCard test) — the
  card itself and the 409 copy were NOT seen rendered at 390 (the page's own scroll container limits --full-page).
- E4 locales tl/ur — NOT APPLICABLE: lib/i18n is the EDITOR side only (locales.ts owner ruling 2026-08-27 "on editing
  side"); the freeze copy is an English server string from app/api/posts/[id]/route.ts and the creator planner is not
  localized, so there is no tl/ur rendering of it to clip.
- E5 reconciler after C3/C4/C9/D2 — C-lines belong to boosted-rail; after D2 and at the end: GREEN (seed drift only).

## Beyond the checklist
- Crash between the target CAS and the mint loop, then re-entry — FAIL boosted-writeback-08 (SERIOUS): marker flips, one
  email, one notification, one PostLog (dedupe holds), but NO PlatformPost is ever minted for the target the crashed pass
  claimed (08-crash.mts; writeback-settlement.db.test.ts).
- Chaos on the writeback (09-chaos.mts): header drift → blocked SCHEMA_MISMATCH, SWEEP_BLOCKED ERROR, nothing written;
  values:get 500 → TRANSIENT; oauth 401 → AUTH; knobs off → SWEEP_BLOCKED resolved, the other alerts reopen. PASS.
  (Within one 5-second alert-throttle window the kind/severity change was folded into the earlier row — WINDOW_SECONDS=5,
  production ticks are 60s apart: not a finding.)
- Legacy rows (NULL publishJobId, NULL handoff, FREE/cancelled users): never scanned (writtenWhere is publishHandoff
  SHEET_WRITTEN only); scanned counts matched the SHEET_WRITTEN population exactly on every tick. PASS.
- Empty scan set resolves ROW_REJECTED/SWEEP_BLOCKED/OVERDUE (code read, exercised indirectly). PASS by reading.
- Not reached: two live worker replicas behind the cron lock (the direct two-process race is the stronger test);
  a real Google Sheets value-rendering round trip of "04:29" (stub returns the string verbatim; a real sheet that
  auto-formats the time cell is a risk the stub cannot show — NOTE, not a finding).

## Findings (long form; ids match the structured output)
- boosted-writeback-01 BLOCKER — scheduledAt with seconds: row never settles. Repro: fixture; `post.sh 2026-09-05T15:37:30Z <TT>`
  → 201, sheet row post_time_et 11:37, marker SHEET_WRITTEN; POST /qa/staff/fill {postId} ; run syncStaffPublishedHandoffs →
  missingFromSheet, forever. Control at :00 settles. Cause: handoff-writer.ts:490-496 (raw ISO on write) vs :538-550 via
  :357-368/:387-405 (minute cells on read); app/api/posts/route.ts:121/:325 store the ISO unrounded. Invariant broken:
  "THE SHEET'S IDENTITY IS (post_id, scheduled-for)" is not a round trip. What the user is told: card "In progress" forever;
  after the slot every action 409s with the freeze copy (see -06); ops see OVERDUE "post_link column still empty" — false.
  Test: __tests__/qa/boosted-writeback/sheet-identity-key.test.ts (-01 case).
- boosted-writeback-02 SERIOUS — DST fall-back: `post.sh 2026-11-01T05:30:00Z` and `…06:30:00Z` both write 2026-11-01 01:30;
  fill both; tick → the 05:30Z post settles, the 06:30Z post stays SHEET_WRITTEN with its answer never read (10-dst.mts).
  Cause: etCellsToUtc resolves the overlap to the EARLIER instant (handoff-writer.ts:387-405 docblock). Test: same file (-02).
- boosted-writeback-03 BLOCKER — partial publish (D3 above). Test: writeback-settlement.db.test.ts (-03).
- boosted-writeback-04 SERIOUS — cancelled boosted post shows "In progress" and is scanned/re-refused forever.
  Repro: `post.sh <+6h> <TT>`; PATCH /api/posts/<id> {"status":"CANCELLED"} (>3h before slot) → 200; GET → status
  CANCELLED, publishHandoff SHEET_WRITTEN; PostCard renders the SHEET_WRITTEN badge (PostCard.tsx:159,:301-311).
  If staff answer the retracted row: ROW_REJECTED every tick, set-suppressed. Cause: nothing clears publishHandoff
  (handoff-recovery.ts:119-136) and the card keys on the marker alone. Invariant: wrong status shown.
  Test: postcard-cancelled-shows-in-progress.test.tsx.
- boosted-writeback-05 SERIOUS — batch starvation (D6). Cause: handoff-writeback.ts:436-453 (take 50, scheduledAt asc, no
  exclusion of known-unsettleable rows). Test: writeback-settlement.db.test.ts (-05).
- boosted-writeback-06 BLOCKER — freeze without lower bound (D8). Cause: lib/scheduling/lead-time.ts:140-149; consumers
  app/api/posts/[id]/route.ts:1617-1640, :5607-5615. Invariant: a user is never stuck with no way forward and nothing
  true telling them. Test: freeze-and-retention.test.ts (-06).
- boosted-writeback-08 SERIOUS — crash re-entry never mints. Cause: handoff-writeback.ts:639-665 (claim) / :690-728 (mint
  only over `claimed`). Repro: emulate the crashed state (target PUBLISHED + platformPostId, marker SHEET_WRITTEN, answered
  row) then one tick. Test: writeback-settlement.db.test.ts (-08).
- boosted-writeback-09 SERIOUS — boosted YouTube refresh scans and mints (with the deal's pay snapshot) for a PARTNER handle
  on a NORMAL campaign. Cause: worker/boosted-youtube-refresh.ts:232-247 (no fulfilment filter) + the un-boost/suspend
  paths leaving handles attached. Test: boosted-youtube-refresh-normal-campaign.db.test.ts (mocked YouTube client, lane DB).

Stopped because: the checklist for this stream (D1–D10, E1–E5) is exhausted; ~2h40m of lane time used.

# Wave1 verification — September 7, 2026

This audit reconciles all 49 original `confirmed` records in `qa-triage-wave1.json` against source at `e6345c656` plus the scoped admin guard fix `ac0be5aa5`. A historical confirmed record is not evidence that the current app still has the bug. Passing tests here are local proof, not a deployment claim.

## Verification boundaries

- 27 focused hunt files, 67 tests passed (the initial 25 files/57 cases plus two bearer-link and staff-answer files/10 cases).
- Six dedicated unit/component suites, 129 tests passed; two editor refund/copy suites, 11 tests passed.
- Five isolated runtime suites, 10 tests passed: admin trial selection, duplicate ingredients, one-file discard, pool board visibility and normal-campaign YouTube exclusion.
- Staff-sheet write-back: three tests passed with real PostgreSQL and Redis and the local Sheets stub, including target settlement, crash reentry and older-row starvation.
- Admin act-as fix: six focused suites, 72 tests passed and TypeScript exited 0. Root integrated the commit; this audit does not independently claim its deployment.
- Runtime lane: `ripplev2_qa_waveoneverify`, PostgreSQL5434, private Redis63859 and stub4158. No production database, provider, email or message writes. Existing editor journey lane was untouched. MinIO fixtures use the hunt-specific keys and their own cleanup.
- First runtime attempts were invalid environment proof: cloned schema was old, the local HTTPS MinIO proxy needed its existing CA, the Sheets stub was not running, then the global unit-test Redis publisher stub lacked `duplicate()`. The disposable schema was synchronized; CA trust was added without disabling TLS; local stub/Redis were started; the one integration fixture now explicitly uses and closes its guarded lane Redis. No safety preload was removed.

## Per-ID disposition

| Original ID | Disposition and evidence |
| --- | --- |
| boosted-rail-01 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-01-picker-impersonation.test.ts; local receipt |
| boosted-rail-02 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-02-unboost-leaves-partner-handles.test.ts; local receipt |
| boosted-rail-03 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-03-stale-boosted-post-frozen-forever.test.ts; local receipt |
| boosted-rail-04 | fixed; dedicated focused regression passed. suspendBoost checks findFrozenBoostedPost before paid expiry downgrade; dedicated billing regression passed; Six dedicated suites129 tests; refund/copy2 suites11 tests passed |
| boosted-rail-05 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-05-boost-detaches-own-accounts.test.ts; local receipt |
| boosted-rail-06 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-06-refunded-boost-charge-stays-sticky.test.ts; local receipt |
| boosted-rail-07 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-07-archived-boosted-deal-loses-admin-control.test.ts; local receipt |
| boosted-rail-08 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-08-sheet-identity-seconds-and-dst.test.ts; local receipt |
| boosted-rail-09 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-08-sheet-identity-seconds-and-dst.test.ts; local receipt |
| boosted-rail-12 | fixed in ac0be5aa5; integrated by parent, release pending. DELETE posts/[id] and POST campaigns/[id]/accounts lacked shared guard; six handler regressions now pass locally; local receipt; 6files72tests pass; TypeScript exit0 |
| boosted-rail-13 | fixed in current source; matching focused regression passed. handoff-video bearer route selects current status/publishHandoff and refuses revoked eligibility; local receipt (2files10tests passed) |
| boosted-rail-15 | fixed in current source; matching focused regression passed. posts PATCH refusal now has retarget-specific guidance; local receipt (2files10tests passed) |
| boosted-writeback-01 | duplicate.  |
| boosted-writeback-02 | duplicate.  |
| boosted-writeback-03 | disproved by explicit owner one-link settlement rule. Existing DB regression documents revised owner contract; the real DB and Redis settlement case passed in this audit |
| boosted-writeback-04 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-writeback/postcard-cancelled-shows-in-progress.test.tsx; local receipt |
| boosted-writeback-05 | fixed; sealed runtime regression passed. handoff-writeback secondary answered-row lookup bypasses oldest50 starvation; runtime case subsequently passed; Real PostgreSQL+Redis and local Sheets stub;3tests passed local receipt |
| boosted-writeback-06 | duplicate.  |
| boosted-writeback-08 | fixed; sealed runtime regression passed. handoff-writeback reconstructs published target tracking on retry; crash reentry runtime case subsequently passed; Real PostgreSQL+Redis and local Sheets stub;3tests passed local receipt |
| boosted-writeback-09 | fixed; sealed runtime regression passed. old YouTube worker query replaced by shared feed refresh; shared boosted-feed SQL and query both require an unarchived BOOSTED campaign; NORMAL case passed; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-01 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-01); local receipt |
| editing-intake-02 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-02); local receipt |
| editing-intake-03 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-03); local receipt |
| editing-intake-04 | fixed; sealed runtime regression passed. requests ADMIN user selector includes plan; matching runtime case subsequently passed; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-05 | fixed; sealed runtime regression passed. attachIngredientsOnDuplicate attaches additional owned ingredients to existing request; runtime storage case subsequently passed; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-06 | local follow-up verified; awaiting release. Existing server refuses before debit and discards only owned staged objects. Both late-refusal surfaces now preserve notes and expose the fresh top-up/plan action; only confirmed discarded rows are removed. Composer retains its saved post and retries only the handoff, never repeats scheduling. Unknown responses retain a frozen body and idempotency key. Original section regression: 4 failed/19 passed; original composer callback regression: 4 failed. Fixed focused callback/component proof plus desktop/mobile synthetic browser upload/refusal captures; no production claim. |
| editing-intake-07 | fixed; sealed runtime regression passed. ingredient-storage validates offending item and discards only that item; runtime storage case subsequently passed; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-08 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/revoked-holder-bundle.test.ts; local receipt |
| editing-intake-09 | fixed; sealed runtime regression passed. pool queue uses OPEN_PAID_EDIT_REQUEST_WHERE; runtime case subsequently passed; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-assignment-14 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/pool-request-publish-hold.test.ts; local receipt |
| editing-assignment-01 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/withdraw-route-no-body.test.ts; local receipt |
| editing-assignment-02 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/returned-to-pool-copy-and-dedupe.test.ts; local receipt |
| editing-assignment-03 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/returned-to-pool-copy-and-dedupe.test.ts; local receipt |
| editing-assignment-04 | disproved by explicit unlimited free revisions rule. revision-bypasses-claim-cap.test.ts five cases passed in focused audit |
| editing-assignment-09 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/unacknowledged-editor-workspace.test.ts; local receipt |
| editing-assignment-10 | fixed; dedicated focused regression passed. specific editor release route has guardAdminImpersonation before release/forfeit; Six dedicated suites129 tests; refund/copy2 suites11 tests passed |
| editing-assignment-12 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/named-rail-deadlines-survive.test.ts; local receipt |
| editing-assignment-13 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/named-rail-deadlines-survive.test.ts; local receipt |
| editing-assignment-05 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/abandoned-sweep-editor-copy.test.ts; local receipt |
| editing-assignment-06 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/editor-pages-source-guards.test.ts; local receipt |
| editing-assignment-07 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/editor-pages-source-guards.test.ts; local receipt |
| editing-assignment-08 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/tax-form-mismatch-passes-gate.test.ts; local receipt |
| editing-assignment-11 | fixed in current source; matching focused regression passed. __tests__/qa/editing-assignment/withdraw-copy.test.ts; local receipt |
| editing-assignment-15 | Local fix, awaiting review/release: current intake supports missing/stale planner IDs. New owner-scoped detail page shows the existing request with original notes/reference and current delivery, revision, withdrawal and add-to-planner controls. Notifications use the detail only when there is no planner row; linked requests retain the planner. No backfill or synthetic post. |
| editing-assignment-16 | fixed; dedicated focused regression passed. worker summary includes reclaimedRefunds; Six dedicated suites129 tests; refund/copy2 suites11 tests passed |
| editing-assignment-17 | Local fix, awaiting review/release: all four non-English deadline notes now state that the creator chooses another editor or cancellation/refund, and the editor loses pay either way. Four locale regression cases failed before the correction and pass after it. |
| editing-delivery-and-money-out-01 | fixed in current source; matching focused regression passed. __tests__/qa/editing-delivery-and-money-out/impersonation-withdrawal-not-walled.test.ts; local receipt |
| editing-delivery-and-money-out-02 | fixed in current source; matching focused regression passed. __tests__/qa/editing-delivery-and-money-out/delivered-video-placeholder-mime.test.ts; local receipt |
| editing-delivery-and-money-out-03 | fixed in current source; matching focused regression passed. __tests__/qa/editing-delivery-and-money-out/add-to-planner-server-timezone.test.ts; local receipt |

## Work still required

1. `editing-assignment-15`: implemented locally in this follow-up; independent review, release and deployed route proof remain. Owner privacy, Lite history, signed-media path, double click and request-navigation checks pass locally.
2. `editing-assignment-17`: four locale corrections are implemented locally; release remains.
3. `editing-intake-06`: local recovery fix verified, pending integration/deployment. Notes remain in the open component; this does not add persistence across a full navigation. Known server-discarded files require re-upload; unconfirmed submissions retain their exact original body/key. No server cleanup or money behavior changed.

## Limits

The dedicated proofs exercise current code and the stated fixture boundaries. They do not certify provider availability, production data, every translated message, or all other QA waves. Three duplicate records and two explicit owner-policy dispositions are counted separately, not relabeled as repaired code.


## Request detail follow-up proof

The new detail route uses a creator-and-request point query, not the capped list. Another owner’s ID and a missing ID both return 404. Lite may read its existing history; this page exposes no upload or new request operation. Existing linked requests redirect to the planner, retaining that page’s current video and approval rules. The delivery URL is fetched only on the creator’s click, through the existing owner/status/path-checked signing endpoint. Mutation controls reuse the existing APIs and their transaction rules. Client requests use an abortable read and mount ownership; a synchronous pending ref prevents double clicks.

Local component captures at 1440 and 390 pixels cover available, delivered, read-only, error, loading and unlinked-list states, including dark mode. The actual component and shared state panel rendered with app CSS and the app’s cached Inter font. Screenshots were opened; no horizontal overflow or page error was observed. The fixture supplies synthetic API responses and does not prove production authentication or payment/media delivery. Reference links use the shared safe URL validator; original notes retain whitespace. The existing request, grant, refund and revision domain rules were not changed.

Existing requests are also discoverable on the Editing page: the optional `unlinkedOnly=true` read applies `scheduledPostId: null` in the owner query before the existing 100-row cap. Default API callers are unchanged. The section mounts even when the post-based queue is empty and discloses the cap when reached; earlier notification links still open the single-request route directly.

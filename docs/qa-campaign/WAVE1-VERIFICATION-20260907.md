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
| boosted-rail-04 | fixed; dedicated focused regression passed. suspendBoost checks findFrozenBoostedPost before paid expiry downgrade; dedicated billing regression awaits scoped run; Six dedicated suites129 tests; refund/copy2 suites11 tests passed |
| boosted-rail-05 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-05-boost-detaches-own-accounts.test.ts; local receipt |
| boosted-rail-06 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-06-refunded-boost-charge-stays-sticky.test.ts; local receipt |
| boosted-rail-07 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-07-archived-boosted-deal-loses-admin-control.test.ts; local receipt |
| boosted-rail-08 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-08-sheet-identity-seconds-and-dst.test.ts; local receipt |
| boosted-rail-09 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-rail/br-08-sheet-identity-seconds-and-dst.test.ts; local receipt |
| boosted-rail-12 | fixed in ac0be5aa5; integrated by parent, release pending. DELETE posts/[id] and POST campaigns/[id]/accounts lacked shared guard; six handler regressions now pass locally; local receipt; local receipt; 6files72tests pass; TypeScript exit0 |
| boosted-rail-13 | fixed in current source; matching focused regression passed. handoff-video bearer route selects current status/publishHandoff and refuses revoked eligibility; local receipt (2files10tests passed) |
| boosted-rail-15 | fixed in current source; matching focused regression passed. posts PATCH refusal now has retarget-specific guidance; local receipt (2files10tests passed) |
| boosted-writeback-01 | duplicate.  |
| boosted-writeback-02 | duplicate.  |
| boosted-writeback-03 | disproved by explicit owner one-link settlement rule. Existing DB regression documents revised owner contract; DB case not rerun in this audit |
| boosted-writeback-04 | fixed in current source; matching focused regression passed. __tests__/qa/boosted-writeback/postcard-cancelled-shows-in-progress.test.tsx; local receipt |
| boosted-writeback-05 | fixed; sealed runtime regression passed. handoff-writeback secondary answered-row lookup bypasses oldest50 starvation; real DB case pending; Real PostgreSQL+Redis and local Sheets stub;3tests passed local receipt |
| boosted-writeback-06 | duplicate.  |
| boosted-writeback-08 | fixed; sealed runtime regression passed. handoff-writeback reconstructs published target tracking on retry; real DB crash case pending; Real PostgreSQL+Redis and local Sheets stub;3tests passed local receipt |
| boosted-writeback-09 | fixed; sealed runtime regression passed. old YouTube worker query replaced by shared feed refresh; NORMAL eligibility requires followup shared-source trace; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-01 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-01); local receipt |
| editing-intake-02 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-02); local receipt |
| editing-intake-03 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-03); local receipt |
| editing-intake-04 | fixed; sealed runtime regression passed. requests ADMIN user selector includes plan; matching real DB case pending; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-05 | fixed; sealed runtime regression passed. attachIngredientsOnDuplicate attaches additional owned ingredients to existing request; real storage case pending; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-06 | partial fix; late refusal recovery remains. Server refuses before debit, discards only owned staged objects, and returns shortfall fields; creator-routes regression passed.; Early composer assets credit wall has top-up action; composer-credit-wall-exit tests passed.; Late sendToEditor refusal strips response to error text; handleFinish then success-toasts and resetAll. PostEditRequestSection also sets only error. Neither consumes late shortfall action. |
| editing-intake-07 | fixed; sealed runtime regression passed. ingredient-storage validates offending item and discards only that item; real storage case pending; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
| editing-intake-08 | fixed in current source; matching focused regression passed. __tests__/qa/editing-intake/revoked-holder-bundle.test.ts; local receipt |
| editing-intake-09 | fixed; sealed runtime regression passed. pool queue uses OPEN_PAID_EDIT_REQUEST_WHERE; real DB case pending; Own waveoneverify lane; real PostgreSQL or MinIO,5files10tests passed; local receipt |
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
| editing-assignment-15 | confirmed remaining owner access gap. Intake deliberately permits null/missing/stale planner link. Both planner and Editing queue enumerate ScheduledPost, so changing fallback alone cannot show the request. Owner detail route authorized; not yet implemented. |
| editing-assignment-16 | fixed; dedicated focused regression passed. worker summary includes reclaimedRefunds; Six dedicated suites129 tests; refund/copy2 suites11 tests passed |
| editing-assignment-17 | confirmed remaining localized copy defect. English correct; tl/id/hi/ur claimed.deadlineNote still promises automatic pool return and refund. Owner authorized correction. |
| editing-delivery-and-money-out-01 | fixed in current source; matching focused regression passed. __tests__/qa/editing-delivery-and-money-out/impersonation-withdrawal-not-walled.test.ts; local receipt |
| editing-delivery-and-money-out-02 | fixed in current source; matching focused regression passed. __tests__/qa/editing-delivery-and-money-out/delivered-video-placeholder-mime.test.ts; local receipt |
| editing-delivery-and-money-out-03 | fixed in current source; matching focused regression passed. __tests__/qa/editing-delivery-and-money-out/add-to-planner-server-timezone.test.ts; local receipt |

## Work still required

1. `editing-assignment-15`: add an owner-scoped existing-request detail destination for requests without a planner row; preserve history and reuse current delivery/revision/withdraw controls. Do not create a synthetic post or backfill rows just to make a link work. Authorized and queued.
2. `editing-assignment-17`: correct the four non-English deadline messages to creator choice, preserving each language. Authorized and queued.
3. `editing-intake-06`: late server refusal still collapses into text and can dismiss/reset the composer; preserve the existing planned post and provide the appropriate plan/top-up recovery without claiming deleted staged objects remain uploaded. Early preflight and backend cleanup are fixed; the composite user journey is not closed.

## Limits

The dedicated proofs exercise current code and the stated fixture boundaries. They do not certify provider availability, production data, every translated message, or all other QA waves. Three duplicate records and two explicit owner-policy dispositions are counted separately, not relabeled as repaired code.

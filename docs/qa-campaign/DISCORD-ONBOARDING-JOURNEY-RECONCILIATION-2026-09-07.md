# Wave2 Discord, onboarding and journey reconciliation — September 7, 2026

Scope: all 34 original records in these three streams (13 Discord, 7 onboarding, 14 journey). Source baseline `e6345c656`, compared with integration `38402f3b7` and the local signup/approval fixes named below. This is a per-finding audit, not a claim that every hunting record or the whole product is green. No production writes or new production diagnostic reads were made for this audit.

## Verification boundaries

- Parent ran the original Discord hunt:12 files / 15 tests passed in the sealed local DB/Redis/provider lane. DN10's old source extractor failed to locate the renamed locked function; its refreshed AST test (`38402f3b7`) passed 2 tests separately. Receipts: `/private/tmp/ripple-discord-hunt-runtime.log` and `/private/tmp/ripple-discord-budget-hunt-final2.log`. These are local proofs, not live Discord mutations.
- Onboarding/journey hunt:15 files / 41 tests passed after correcting two stale source contracts (canonical route classifier and active-trial flag). Before that correction 39 passed / 2 failed; neither failure identified a new product regression. Receipt: `/private/tmp/journey-onboarding-audit-final.log`.
- New post-detail/ARIA/batch-navigation checks:141 tests / 3 files passed; before UI changes 5 new assertions failed and 91 existing assertions passed. Receipt: `/private/tmp/journey-approval-after.log`. Direct component fixtures are not production state.
- Independent reviewer cleared the new navigation-only notice and ARIA count. Opened 1440 desktop and 390 mobile light/dark screenshots show no clipping. The temporary local visual harness was restored before commit.
- Actual sealed creator/editor signup lifecycle: 3 browser tests passed, including direct preaccept editor 403 / editing FREE-ineligible / credits non-metered responses and claim/replay ledger readback. QA commit `ca5707554`; no production signup or monetary provider calls. Parent G4 accepted-trial query/email/hold proof: 5 DB tests passed (`/private/tmp/ripple-g4-accepted-trial-db-final.log`).

## Per-ID disposition

| Original ID | Disposition | Source and proof |
|---|---|---|
| discord-notifications-13 | Previously fixed; fresh sealed regression passed | Discord link, unlink and OAuth callback guard admin impersonation; identity changes also share the shipped identity lock. |
| discord-notifications-01 | Previously fixed; fresh sealed regression passed | `lib/email/outbox.ts`: claim token contains claim time and nonce; reclaim ages the claim, not the old row. CAS separates drainers. |
| discord-notifications-02 | Previously fixed; fresh sealed regression passed | Worker weekly-goal caller supplies orgId; `lib/alerts/auto-ping.ts` receives the organization needed to find the destination. |
| discord-notifications-03 | Previously fixed; fresh sealed regression passed | `lib/alerts/auto-ping.ts` scopes org connection and requires `archivedAt:null`. |
| discord-notifications-04 | Previously fixed; fresh sealed regression passed | `worker/daily-discord-digest.ts` restores the prior daily marker under a guarded write when a forced send fails. |
| discord-notifications-05 | Previously fixed; fresh sealed regression passed | `lib/editor/withdrawal-notify.ts` still creates address-free admin notifications when destination decryption fails. |
| discord-notifications-06 | Previously fixed; fresh sealed regression passed | Delivery notification/email keys include revision count, so the second delivery has a different identity. |
| discord-notifications-07 | Previously fixed; fresh sealed regression passed | The four 14:00 sweeps in `worker/index.ts` each catch their own failure; a failed sweep does not skip its siblings. |
| discord-notifications-08 | Previously fixed; fresh sealed regression passed | `lib/discord/creator-join-gate.ts` uses shared parked/provision state, matching the repair sweep. |
| discord-notifications-09 | Previously fixed; fresh sealed regression passed | The send-digest-now route uses a fail-closed rate limiter before starting a roster dispatch. |
| discord-notifications-10 | Previously fixed; refreshed extractor passed 2 tests | The locked provisioning implementation returns actual roleWrites even after failed channel creation. `38402f3b7` repairs the old test extractor to target that function. The extractor failure was not a product failure. |
| discord-notifications-11 | Previously fixed; fresh sealed regression passed | `app/api/admin/email-outbox/route.ts` provides scoped GET and explicit reconciliation POST with UNKNOWN-state CAS. This proves an API recovery path, not an admin UI. |
| discord-notifications-12 | Previously fixed; fresh regression passed | Both digest docblocks now state there is no shared fallback channel. |
| onboarding-01 | Closed by manual-completion policy and earlier repair | Every applicable step can be self-completed without watching a video; the complete route does not enforce a watch barrier. Failed lesson playback cannot permanently lock completion. |
| onboarding-02 | Previously fixed; focused hunt passed | `app/inspiration/layout.tsx` runs the server navigation guard before stamping the visit. |
| onboarding-03 | Previously fixed; focused hunt passed | `lib/creator/onboarding-roadmap-shared.ts` gives finished steps precedence over newly blocked prerequisites. |
| onboarding-04 | Previously fixed and restored; focused hunt passed | The attach mapping accounts for all nine source videos; prior authorized production restoration verified nine playable lessons across eight steps. This audit did not repeat production reads or uploads. |
| onboarding-05 | Previously fixed; focused hunt passed | The migration distinguishes first addition of the mode column from replay; it no longer cuts existing accounts off at a handwritten instant. Historical migration is unchanged in this task. |
| onboarding-07 | Watch barrier superseded; attach validation fixed | Manual self-completion is now intended, so nullable duration must not reinstate a mandatory watch gate. The attachment script measures duration and reports unresolved metadata; restored files had measured durations. |
| onboarding-06 | Closed by guard and revised product policy; focused hunt passed | Dashboard has a server navigation guard. Editing deliberately no longer requires a UGC deal; its actual plan/editor access guards precede its visit stamp. The current nav rule test passes. |
| journey-02 | Previously fixed; focused hunt passed | The onboarding bounce excludes actual editor/staff workspace paths. Fresh editor application lifecycle also passes in the signup browser proof. |
| journey-03 | Previously fixed; refreshed hunt passed | TrialGate delegates to `isCreatorPlanGateRoute`; editor paths are excluded while creator paths remain gated. The stale test expected an old inline variable and was changed to execute the canonical route predicate. |
| journey-05 | Previously fixed; focused hunt passed | Partner-call step reads `partnerCallRequired`; it does not infer booking from an unrelated default response field. |
| journey-01 | Previously fixed/revised; focused hunt passed | Sidebar and roadmap use the shared current step predicates; completion is manual-capable. Original required-video prerequisite interpretation is superseded. |
| journey-04 | Previously fixed; focused hunt passed | Boosted-deal summary reads the actual included-count quote rather than assuming three deals for a trial. |
| journey-06 | Previously fixed; focused hunt passed | Trial credit copy describes one funded allotment and routes top-up refusal to a plan choice; the grant is now 30, not the historical 27.5. |
| journey-07 | Previously fixed; focused hunt passed | Sidebar labels the per-platform credit price as boosted posting; ordinary posting remains free on paid plans. |
| journey-14 | Fixed locally; actual browser proof passed; release pending | `462b25875`: password/Google creation is FREE with null trialEndsAt and offer only; no signup grant. Real creator/editor signup→verification proves no premature grant; actual claim/replay grants 30 once and 7 days. `96106705e` adds reminder selection for accepted FREE users; real G4 DB 5 tests pass. |
| journey-08 | Closed by current copy/manual-completion policy | The completed banner describes full dashboard access rather than claiming every video was watched. Optional media does not revoke manual completion. |
| journey-09 | Confirmed remaining; separate cohort fix in progress | `app/campaigns/new/page.tsx` returns duplicate-name POST 409 from step 5 with no step 2 recovery. Parent assigned the campaign wizard fix to creator_cohort; this branch does not change it. |
| journey-11 | Original repro no longer reproduces; new focused regression passed | Post→Many at once→material stage issues zero post writes. `NewVideoComposer` skips single-post autosave in batch mode. Explicitly submitting an empty Plan batch is separately authorized behavior; this audit does not delete intentional drafts or historical rows. |
| journey-12 | Fixed locally in this delivery; release pending | New `PendingApprovalNotice` on the actual post detail page explains pending final footage/self review/brand review and deep-links that post into the planner. No second approval POST is added; server and planner retain final-video, ownership, plan and credit checks. |
| journey-13 | Previously fixed; refreshed hunt passed | Decide uses server `trial.isTrialing`, not merely a non-expired historical deadline on an actively billed account. Existing component regression covers returning paid accounts. The old hunt needle was stale. |
| journey-15 | Previously fixed by rail-specific copy | The decision text attributes partner warm-up to Boosted benefits and describes ordinary API posting separately in `PLAN_RAILS_SUMMARY_NO_CREDITS`. |

## Remaining delivery

Journey 09 is owned by the campaign-wizard agent. Journey 12 and signup 14 are local reviewed changes awaiting parent integration, required release checks and deployment verification; this document does not call them production fixes. The small accessibility correction also makes question labels count only the nine questions, while the visual progress rail still counts result stages. Existing production restoration evidence is historical, not a fresh availability guarantee.

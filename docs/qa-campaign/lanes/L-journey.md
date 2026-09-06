# L-journey — 7 findings to fix

B0 / S3 / M4

## Files this lane OWNS (no other lane may touch them)

- `app/api/credits/balance/route.ts`
- `app/api/credits/packs/route.ts`
- `app/credits/page.ts`
- `app/pricing/decide/page.ts`
- `app/trial-copy.ts`
- `components/campaigns/wizard/create-wizard-core.ts`
- `components/credits/SidebarCredits.ts`
- `components/credits/start-topup.ts`
- `components/editing/PostEditRequestPanel.ts`
- `components/posts/PlannerSlideout.ts`
- `components/posts/PostEditRequestSection.ts`
- `lib/plan/refusal-action.ts`

---

## 1. [SERIOUS] A trial that runs short of credits is told to buy credits, and the button that sells them says its plan doesn't use credits

**Symptom:** A trialing creator with fewer than 4 credits opens the edit-request panel, sees "You don't have enough credits to send this request" and "0.5 left", presses the "Buy top-up credits" button the panel renders for exactly that refusal, and gets a red error toast reading "Your plan doesn't use credits." There is no other route out of that card: the 402 body carries no upgradeRequired and no nextHref, so planRefusalAction returns null and the panel grows no link.

**Cause:** components/credits/start-topup.ts:73-75 turns purchasable:false into "Your plan doesn't use credits.", and app/api/credits/packs/route.ts:86 sets purchasable:false for a trial — which is credit-metered and can genuinely be short. components/editing/PostEditRequestPanel.tsx:373-381 renders the button on reason INSUFFICIENT_CREDITS, and the comment at components/posts/PostEditRequestSection.tsx:341-342 states the false premise: a PRO/MAX subscriber is "the only creator who ever sees this button".

**Invariant:** A refusal either resolves or names the one thing that resolves it (lib/plan/refusal-action.ts's whole reason for existing: "a refusal with no route must NOT grow a fake button"). Here the button exists, has a route, and the route refuses — the worst of the three.

**Repro:** Lane as above. 1) POST /api/auth/register {"email":"qa-trial-1@qa.ripple.local","password":"qa-ripple-123","name":"QA Trial One"} then flip emailVerified true. 2) Log in through the REAL 2FA flow (harness note H4): POST /api/auth/2fa/start, read the 6-digit code from http://localhost:4101/qa/recorded (the /resend/emails body), POST /api/auth/2fa/verify, then the NextAuth credentials callback — <scratchpad>/qa-hunt/credits-plans-billing/login.sh does this. 3) Drain the account to 0.5 (<scratchpad>/qa-hunt/credits-plans-billing/drain.mts qa-trial-1@qa.ripple.local 0.5). 4) curl -b jar -X POST http://localhost:3101/api/editing/requests -H 'content-type: application/json' -d '{"referenceVideoId":"qa-ref-1","referenceVideoType":"TREND_VIDEO","storagePaths":[]}' → 402 {"error":"You don't have enough credits to send this request.","reason":"INSUFFICIENT_CREDITS","requiredCredits":4,"balanceCredits":0.5,"shortfallCredits":3.5}. 5) curl -b jar http://localhost:3101/api/credits/packs → {"purchasable":false,"packs":[]} — which is the branch startCreditTopup turns into "Your plan doesn't use credits.". 6) curl -b jar -X POST http://localhost:3101/api/credits/topup -d '{"pack":"refill"}' → 403 with the trial sentence. ⚠️ The panel itself was NOT rendered in a browser; the copy above is from the API responses and from the component source.

**Failing test:** __tests__/qa/credits-plans-billing/cpb-03-drained-trial-buy-credits-button-contradicts-itself.test.ts

---

## 2. [SERIOUS] /credits promises a trialing creator 27.5 credits every month, then refuses a purchase with a reason that is not true

**Symptom:** Two untruths on one money screen. (1) The trial is funded once, but the page renders the grant under the heading "EVERY MONTH" with "Added on top of whatever is left. Nothing expires." — so a creator budgets on a refill that never arrives; the same figure also appears in the ledger table titled "Monthly plan credits". (2) The sidebar's "Get more credits" link lands here and the pack section says packs are for plans that use credits — on an account showing a credit balance, per-action credit prices and a monthly credit figure two inches above. The refusal is real (a trial cannot buy) but its stated reason is false and no way forward is offered.

**Cause:** app/api/credits/balance/route.ts:143-155 deliberately returns TRIAL_CREDIT_GRANT as monthlyAllotmentCredits for a trial precisely to avoid "a refill that never arrives"; app/credits/page.tsx:558-563 then renders that number under the literal label "Every month" with no trial branch, re-implying the refill. The pack refusal is app/api/credits/packs/route.ts:86 `const purchasable = !trialFunded && (creditMetered || plan === "ADMIN")` while the copy at app/credits/page.tsx:634 attributes it to `purchasable === false` meaning "plans that use credits" — the same dead end the owner screenshotted for ADMIN, which was fixed for ADMIN only (that route's own docblock, lines 32-45).

**Invariant:** A money surface states what will actually happen, and a refusal names its real reason and a way out.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, no stub knobs. Sign up a fresh creator through http://localhost:3104/register (journey-creator@qa.ripple.local / journey-pass-123) and finish the roadmap so /credits is reachable (watch the seven 10s step videos through POST /api/creator/onboarding-roadmap/steps/<id>/video/progress then .../finish). Open http://localhost:3104/credits and read the "Every month" stat and the "Buy a pack" section. Confirm on the wire: GET /api/credits/packs -> {"purchasable":false,"packs":[]}; GET /api/credits/balance -> monthlyAllotmentCredits 27.5. Driver: <scratch>/qa-hunt/journey/p8b-watch-real.mts (screen 96-credits); transcript c8b-watch.log.md.

**Failing test:** __tests__/qa/journey/j-06-trial-credits-copy.test.ts

---

## 3. [SERIOUS] The sidebar prices ordinary posting at 0.5 credits per platform when ordinary posting is free, and calls it "premium"

**Symptom:** The credits rail is on every creator screen in the product and quotes a price for posting. Ordinary API posting costs nothing on any plan; 0.5 credits per platform is the BOOSTED rail's price. A creator on a normal UGC deal is told the thing they do most costs money, on every screen — and /credits, two clicks away, tells them the opposite. The screen-reader line also carries the word the owner retired on 2026-09-05.

**Cause:** components/credits/SidebarCredits.tsx:224-231 — costLines renders `Post ${credits(balance.postCostCredits)} per platform` where postCostCredits is priceCredits("PREMIUM_POST") (app/api/credits/balance/route.ts), and costsSpoken at line 228 renders "A premium post costs …". The component's own docblock names the value PREMIUM_POST; only the label lost the qualifier. "premium" is retired vocabulary (owner 2026-09-05: only "boosted UGC deal" and "boosted posting").

**Invariant:** A price shown next to an action is the price of that action.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, no stub knobs. Sign in as any credit-metered creator (journey-creator@qa.ripple.local / journey-pass-123) and open any page with the sidebar — /roadmap, /posts/create, /campaigns/<id>. Read the Credits block: "Post 0.5 credits per platform". Then open /credits and read "Posting through the API is free on every plan." Confirm the source of the figure: GET /api/credits/balance -> postCostCredits = priceCredits("PREMIUM_POST") = 0.5. Transcripts: every *.log.md in <scratch>/qa-hunt/journey (the rail appears on every captured screen); capture shots/c6-composer-89-roadmap-progress-1440.png.

**Failing test:** __tests__/qa/journey/j-07-sidebar-post-price.test.ts

---

## 4. [MINOR] The duplicate-deal-name refusal appears on the Pay structure screen, two steps away from the name field

**Symptom:** The UGC-deal wizard POSTs the row when the creator leaves step 5 (Pay structure) for step 6. A name collision therefore surfaces as an error under the pay form, about a field on step 2, with no link or button back to it. The creator has to guess to press Back twice.

**Cause:** components/campaigns/wizard/create-wizard-core.ts:92 LAST_CLIENT_ONLY_STEP — steps 1..5 are held in the browser and the row is POSTed once, on leaving step 5, so every server-side validation failure about any earlier step lands on step 5's surface. The error is rendered inline with no step-targeted recovery.

**Invariant:** A refusal about a field is shown where that field can be fixed, or carries the way back to it.

**Repro:** Lane journey as above, no stub knobs. As journey-creator@qa.ripple.local: create a deal named "Motion" through http://localhost:3104/campaigns/new and finish. Start the wizard again, pick NORMAL, name it "Motion" on step 2, continue through 3/7 and 4/7 to 5/7, then press Continue. The error renders on step 5. Driver: <scratch>/qa-hunt/journey/p4b-wizard.mts (second run); transcript c4b-wizard-normal.log.md screens 67-w7 and 68-w8.

---

## 5. [MINOR] Abandoning the composer leaves an empty SCHEDULED post in the planner

**Symptom:** Closing the composer part-way through leaves a row in the planner with no caption, no video and a real scheduled time (in this run, one already in the past). The planner counts it ("2 POSTS / UP NEXT 2") and its detail page reports status SCHEDULED. The owner's rule that an unfinished setup is discarded was applied to UGC deals and not to posts.

**Cause:** The batch composer persists its ScheduledPost rows before the video step completes, and no sweep or planner filter removes a row that never gained a video or a target. The planner's list query does carry an "empty draft" exclusion (visible in GET /api/posts) but this row does not match it — its description-empty/hashtags-null shape falls outside the predicate.

**Invariant:** A flow the user abandoned leaves nothing behind that counts, schedules, or claims to be scheduled.

**Repro:** Lane journey as above. As journey-creator@qa.ripple.local with at least one UGC deal: open http://localhost:3104/posts/create?tab=new, choose "Post — I have the video", then "Many at once", advance to step 3/6 ("Add each video's file") and navigate away without adding a file. Open /posts/create?tab=planner: the empty row is listed. Confirm in the DB: prisma.scheduledPost.findMany({where:{userId}}) shows a row with description "" and status SCHEDULED. Driver: <scratch>/qa-hunt/journey/pA-composer-post.mts; transcripts cA-post-Boosted-B1.log.md and cB-post.log.md (ROWS block); capture shots/cB-post-D0-planner-with-posts-1440.png.

---

## 6. [MINOR] A post's own page shows PENDING_APPROVAL with no approve control and no explanation

**Symptom:** Every new post is created with creatorRequireApproval true, so it sits in PENDING_APPROVAL. On /posts/[id] the creator sees the status as a bare chip with only Delete, Replace Video and the editing CTA — no way to release it and no sentence saying what is being waited for. The release exists only in the planner slideout, a different surface reached by a different route.

**Cause:** The self-approve action (POST /api/posts/[id]/self-approve) is wired only in components/posts/PlannerSlideout.tsx:1749 / :2831. app/posts/[id] renders the status with no branch for PENDING_APPROVAL and no link to the slideout.

**Invariant:** A page that shows a blocking status also shows how to clear it, or says where to.

**Repro:** Lane journey as above. As journey-creator@qa.ripple.local, create a post (POST /api/posts with videoId, description, scheduledAt, accountIds, campaignId — the browser upload path is blocked in a sealed lane, see the ledger). It returns status PENDING_APPROVAL. Open http://localhost:3104/posts/<id> and read the page: no approve control. Then open /posts/create?tab=planner, click the row, and the slideout carries data-testid="self-approve-button". Drivers: <scratch>/qa-hunt/journey/pB-post-api.mts and pC-approve-publish.mts; transcripts cB-post.log.md (screen D1-post-journey-qa-post) and cC-approve.log.md (screen E0-slideout).

---

## 7. [MINOR] /pricing/decide tells a creator with seven days left that their trial has ended

**Symptom:** A creator whose trial has six or seven days to run and who opens /pricing/decide is told in the headline that the trial has ended, and is invited to pay. The page already has a tense switch for the community cohort and none for the trial cohort.

**Cause:** app/pricing/decide/page.tsx resolves cohort "trial" whenever trial.trialEndsAt is non-null and renders TRIAL_ENDED_HEADLINE (app/trial-copy.ts:114) unconditionally for it. The equivalent early-visit problem was solved for the community cohort only, by switching tense on communityFundingEndsAt (the page's own comment at lines 161-175 says the page "can now be visited EARLY"); nothing does the same for a live trial. The forced redirect is still date-gated, so nobody is dragged here early — but the page is reachable and is linked from the sidebar's trial-expired branch.

**Invariant:** A page reachable before an event does not describe the event in the past tense.

**Repro:** Lane journey as above, no stub knobs. As journey-creator@qa.ripple.local (trialEndsAt +7 days, trialDecisionMade false, no subscription), open http://localhost:3104/pricing/decide directly. The headline renders TRIAL_ENDED_HEADLINE. Driver: <scratch>/qa-hunt/journey/p9-pricing.mts; transcript c9-pricing.log.md screen A1-pricing-decide; capture shots/c9-pricing-A1-pricing-decide-1440.png.

---


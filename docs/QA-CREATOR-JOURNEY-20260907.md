# Creator journey QA — 2026-09-07

Local, sealed verification; no production writes, messages, provider publication or payouts. Product base: `4093b278e`, with the reference/destination fixes and QA HTTPS adapter. This report does not certify newer releases or real provider behavior.

## Completed run

The full Playwright run with `WISE_E2E=1` exited **0**: **153 passed, 8 skipped, 0 failed, 0 flaky** in 313.276 seconds. The current inventory is 161 cases: the historical 163, plus one real admin-login setup, minus three tests for the owner-removed standalone payout-method selector. That component has no mounted app caller; its component/API contracts remain.

Before repair the completed run exited 1: 99 passed, 48 skipped, 16 failed. Local fixtures used the actual AccountRole/adminRole model and real password/email-code login. Feature tests now complete the authenticated creator setup API and create scoped targetless planner drafts instead of silently skipping empty planners. Admin assertions use current controls and response completion. YouTube account/Shorts tests use an owned scoped account. CSV coverage now verifies downloaded bytes and amounts with an explicit synthetic response row; it does not claim to calculate or settle earnings.

The opt-in Wise tests use app API response fixtures. The separate 14-case fake Wise server suite verifies the provider fixture itself. Neither constitutes a real transfer. Current browser assertions cover zero eligible creators, manual payout copy, insufficient balance, duplicate close prevention and drift re-preview.

## Separate actual local editing journey

Actual authenticated routes and uploaded storage bytes exercised creator upload, pool handoff, editor claim, delivery, revision, redelivery and creator acceptance. Duplicate handoff/delivery did not duplicate the edit debit or earning. Moving the planner column retained the editing job and unfinished-video approval block. Assigned editor Discord identity appeared on creator post details. Urdu original/revision translation toggles preserved original notes and denied the creator access to the editor-only translation route. Desktop/mobile dark screenshots were opened and inspected.

Boundaries: OpenAI responses were synthetic provider fixtures, not translation-quality evidence. Delivered media was read from actual local storage and byte-checked, then served through an exact owned-URL CDN response fixture to the browser. This proves the stored bytes/player contract, not production CDN operation. The synthetic reference lacked mirrored media; that reference-playback fixture remains unfinished. No publishing worker was run in this journey.

## Remaining verification

These eight skipped cases are not coverage:

1. Production-threshold login rate-limit browser test. Local middleware uses a higher development limit; the old request fixture also needs a real CSRF challenge before it can prove credential handling.
2. First-time tutorial placeholder. Replace the retired overlay expectation with a fresh creator's actual roadmap flow; do not mutate the shared fixture to simulate first use.
3. Brand Pay Now modal: no payable-row fixture in that spec.
4. Wise multi-business profile selection: direct server/provider round trip not exercised by the browser fixture.
5. Pending dispatch recovery UI: implementation and browser assertions pending in the separate repair lane.
6. Wise retry UI: implementation and browser assertions pending in that lane.
7. Payment audit/recovery deep-link placeholder.
8. Referral feature-ON branch; feature-OFF behavior passed in this environment.

Also outstanding: fresh registration through email verification, onboarding, successful normal-account OAuth callback, scheduling and worker publication with isolated providers. Existing authentication tests verify registration reaches the verification screen and separately verify real login/2FA; they do not yet cover that whole chain. A few older YouTube smoke tests assert only route response or generic calendar structure and must not be described as YouTube post-link/publication coverage.

## Local evidence

- Full report: `/private/tmp/journey-full-playwright-corrected.json`
- Parsed counts and skip reasons: `/private/tmp/journey-browser-corrected-summary.json`
- Focused repairs: `/private/tmp/journey-browser-repair-3.log` (14 passed), `/private/tmp/journey-wise-corrected.log` (12 passed, 4 explicit fixmes)
- Typecheck: `/private/tmp/journey-qa-wise-tsc.log` (exit 0)
- Durable continuation: `/private/tmp/ripple-creator-editor-journey-checkpoint.md`

Private authentication state, synthetic identity files and storage credentials are excluded from commits and reports.

## Focused follow-up after the full run

After integrating Wise pending/retry UI `ca423665f`, the actual browser cases passed (4 including setup): committed-close pending notice survives a stale OPEN list, retry queues once without a payment claim, and a lost acknowledgement requires explicit successful refresh before another request. The two corresponding placeholder tests are now active, with an additional unknown-response case.

The Pay Now placeholder was replaced with a synthetic payable-response fixture. Its actual review modal displays the exact recipient/deal/amount and closes without a send (2 cases including setup passed). This is UI review coverage, not a payout transaction. Typecheck exited 0. The earlier full-run counts remain historical; a final combined browser run is still required after the remaining fixtures.

Referral-ON's first focused attempt failed correctly: enabling environment flags alone did not enable the persisted admin toggle. That is a fixture gap, not proof of a broken referral page; its scoped toggle setup remains in progress.

## Supported Wise adapter and referral toggle proof

The Wise profile flow now uses the real authenticated local route and database. Its provider GET is redirected by the existing sealed guard to a profile-only fixture. Only exact `api.wise.com` and `api.sandbox.transferwise.tech` hosts are added; lookalikes remain denied. The fixture defaults to refusal, accepts only an explicit synthetic token, and refuses every monetary write. Before implementation, five new guard/stub assertions failed; afterward all 239 focused guard/stub/service-agreement tests passed (exit 0).

The browser received a real 409 profile-selection response with no stored integration. Selecting the second profile and confirming returned 200 and persisted that profile's ID/type/status. Cleanup removed only this initially absent local brand integration and reset the provider fixture. Two browser cases including setup passed; no real Wise call or payout occurred. The first attempts exposed a test helper's Response.ok misuse and an over-strict disabled-button assumption; the final test proves explicit confirmation of the non-default choice instead of inventing a requirement to disable a preselected choice.

Referral-ON now passes through a real local-admin settings PATCH, verifies the page, then restores the prior enabled value through the same API. Two cases passed, with the mutually exclusive OFF case skipped. The app was then restarted with both referral flags OFF; the earlier full run already covered OFF. This resolves the ON verification gap without changing production flags or rewards. Typecheck exited 0.

Still unverified from the initial skip inventory: production-threshold rate limiting, fresh first-time roadmap/signup chain, and payment audit/recovery deep links. A final combined browser run remains pending.

## Fresh signup and explicit trial acceptance

Actual registration first reproduced the premature grant for both creator and editor applicants: MAX and 30 credits before any trial choice. After product fix `462b25875`, the sealed browser proves fresh FREE/no trial clock/no grant before and after real email verification. Pre-acceptance authenticated APIs refuse editor jobs (403), report editing as FREE/ineligible, and return a non-metered FREE balance.

The creator walks the actual questionnaire, clicks Start my free trial, receives exactly one 30-credit grant and a seven-day clock, then reaches Onboarding. Replaying the trial request returns 200 without another grant. The editor callback reaches the application without claiming a trial; entering the creator workspace still redirects to Decide. Three cases including setup passed (exit 0, 16.0 seconds; `/private/tmp/journey-signup-after-final.log`). The former first-time dashboard placeholder is replaced by this real fresh-user case.

Desktop and mobile Decide captures were opened and clean. Initial roadmap captures caught the authenticated shell refresh loader and were rejected; the settled retakes were opened and show the actual checklist and trial state. These checks use local authentication, database and email-provider boundaries, with no production activity. Google signup has focused product coverage, not a real Google OAuth browser proof. Normal account OAuth, scheduling and isolated worker publication remain pending.

## Normal account callback

The PFM fixture now has an opt-in authorization return, pinned to the sealed QA origin and exact callback path. It refuses external URLs, port 3000, alternate paths, query redirects and unknown tickets. It creates a synthetic account only after its scoped authorization ticket is visited; replay returns the same provider identity. Seven new tests failed before implementation; afterward 52 provider fixture tests passed. Typecheck exited 0.

The browser uses a new local registration and real email verification, explicit trial API claim, and supported manual checklist actions. It then calls the actual TikTok OAuth start and callback routes with the synthetic provider between them. The stored account belongs to the authenticated creator, uses POST_FOR_ME/TIKTOK, and ignores a spoofed uid. Consumed-cookie replay is refused with 404; restarting through the actual start route and returning the same account ID reconciles without duplication. An unrelated provider account ID is refused. The final browser run passed two cases including setup (exit 0, 35.9 seconds; `/private/tmp/journey-normal-oauth-final-settle.log`). Settled desktop/mobile account modal screenshots were opened and show one active account with no lingering connection placeholder.

The first draft used the shared test creator and real reconciliation retired an older local PFM fixture; that exact local change was restored with its observed timestamp. The final test uses a new identity and refuses any pre-existing PFM history. This proves the app's callback and owner binding, not live provider authorization, Discord membership or publication. Scheduling and an isolated worker publication remain pending; a final combined full browser run is still required.

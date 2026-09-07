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

# V2 post-launch repair plan — 2026-09-06 PDT

Prepared against fetched `origin/main` / QA HEAD `336cf5b76`. This is a plan,
not a claim that the repairs below have shipped. The owner requested this plan
and confirmed that creator notes must translate when their language differs
from the editor's selected language.

## Which handoff to use

- Current launch register: `HANDOFF.md` in this QA worktree, headed
  “V2 LAUNCH HANDOFF — 2026-09-07” (UTC date; still September 6 locally).
- Newest handoff commit across local Git refs: `9493c0e2b`, authored September 6
  at 20:32 PDT, on `docs/handoff-white-screen`. Its actual HANDOFF blob is
  `acfab3394a4815df9bca03c14cdf72e74bbf6600`, identical to this checkout's
  committed handoff. Its commit message promises a correction, but its diff
  deletes the 209-line post-launch incident section instead. Do not use the
  commit message as evidence of the file's contents.
- Recover those incident notes from predecessor `fce78c7a0`. Its prerendering
  diagnosis was speculative and must not be treated as proven. Its phone-video,
  landing-performance, and translation-stash notes still need accounting for.
- The main working checkout's root HANDOFF is an August 24 report. The
  `.claude/handoff-snapshot.md` is a September 3 local snapshot of another branch.
  Neither supersedes the V2 launch register. Filesystem modification dates alone
  are unreliable because checking out a file updates its timestamp.
- Also reconcile `docs/qa-campaign/C1-C2-REPAIR-OWED.md`,
  `docs/qa-campaign/PAUSE-2026-09-05.md`, `docs/QA-FIX-DOSSIER.md`, and the two
  wave finding JSON files. Historical raw counts overlap and are not a current
  open-defect count.

## Verified baseline and corrections

- V2 merged in PR #1612 (`98f762ec1`). The handoff's “not live” statements and
  launch instructions are stale.
- PR #1613 (`336cf5b76`) contains request-rendered CSP nonce handling and legacy
  viewport-unit fallbacks. Earlier in this session, live HTTP 200 and matching
  CSP/HTML nonces were observed. A signed-in editor refresh still belongs in
  end-to-end verification; this evidence does not prove every blank-page report
  on every device resolved.
- Latest isolated QA run in this session: 111 files, 109 passed / 2 failed;
  282 tests, 278 passed / 4 failed; exit 1. Failures are cpb-01 (3) and cpb-04
  (1). One cpb-01 assertion contradicts another, and cpb-04 targets the wrong
  abstraction, so neither should be fixed by merely making its current assertion
  green.
- `payFormSeed` is used and incremented after successful save
  (`app/brand/payments/page.tsx:1174`); “dead remount” is disproved by source.
- Enrichment registrations use `keepRegistered`; failed retained jobs use the
  recovery work from `fb352a510`. Those old notes are not outstanding fixes.
- Playwright 2FA setup already reads the stub mailbox. Keep 2FA enabled.
- The white-gutter fix exists only as local changes to `/pricing/decide` and its
  component test. Desktop/mobile screenshots were inspected; 173 tests passed
  in the targeted run; the design detector returned no findings. Not deployed.
- cpb-04 currently skips the new charge after a full refund. Broadly changing
  ledger duplicate handling would introduce double-charges; it is not the fix.

## Execution order

### 1. Protect billing and publishing

**Staff-sheet uncertainty (C2-R1).** `staffSheetAnswerForPost` returns
`known:false` for failed token/row reads, while both PATCH and DELETE inspect
only `answered`. Preserve the three states: published, confirmed unanswered,
and unknown. On unknown, refuse the mutation with a retriable explanation before
cancellation, refund, asset deletion, or account/time changes. Handle returned
failure objects as well as thrown errors. Test both mutation routes, missing
configuration, token failure, row-read failure, and successful retry; prove zero
money/storage writes in all unknown cases.

**Boosted billing cycle (cpb-01).** Correct the grant lookup in
`lib/plan/boosted-campaign-billing.ts` using the actual subscription-cycle rules.
Review the proposed containing-or-later cycle lookup against activation,
renewal, proration, missing-grant, and repeated-sweep cases; do not let an
unrelated future event authorize a debit. Repair the contradictory QA assertion.
Prove a chargeable campaign is billed in the first paid period, only once, and
an ungranted period remains deferred.

**Refund-aware premium-post charge (cpb-04).** In
`lib/scheduling/hooks.ts`, use the key returned by `premiumPostChargeState`.
Keep ledger duplicate suppression intact. Re-point the reproduction to
`recordScheduledPostsCreated`. Prove initial debit, duplicate delivery, full
refund, intentional new posting attempt, and duplicate of that new attempt:
exactly one debit per valid attempt, no debit twice from webhook replay.

**Sheet reconciliation (C1-R1/R2/R3).** Replace the first-500 answered-ID window
with bounded traversal that makes forward progress even with settled old rows.
Review the shared status predicate so cancelled-but-staff-published rows remain
visible as incidents and are not incorrectly auto-resolved. Test >500 old
answered rows followed by fresh results, multiple sweep passes, cancelled rows,
and repeated processing; no duplicate earnings or settlement.

**Other C1/C2 debt.** Reproduce the 7-hour/23-hour overdue-post behavior,
creator-facing time copy, and crash-reentry Activity Log. Fix open behaviors
under the current scheduling rules; record evidence for any already closed.
Replace raw NUL bytes in source fixtures with escaped separators or the real
row-key helper so diffs are readable without changing the fixture's value.

### 2. Close the authentication leak and scheduling mismatch

- Replace code-bearing email idempotency keys in BOTH
  `lib/email/two-factor.ts` and `app/api/auth/2fa/start/route.ts`. Use a stable
  challenge identifier or keyed digest, scoped by recipient/challenge, so retries
  deduplicate without putting the OTP in headers. A plain hash of a six-digit
  code alone is insufficient. Verify direct delivery and fallback outbox; mailbox
  login continues to parse the email body.
- Replace server-local `setHours(9)` in `app/api/posts/draft/route.ts` with the
  shared creator-timezone scheduling rules. Test UTC-positive/negative zones,
  date rollover, DST boundaries, and missing timezone. Compare against the
  already corrected editor path.

### 3. Translate creator notes and deliver the requested layout

**Confirmed product behavior.** Automatically translate the original editing
brief and revision feedback into the editor's selected language when different
from the note's source language. Target languages are the existing English,
Hindi, Tagalog, Urdu, and Indonesian choices. English must also receive a
translation when a creator wrote in another language; do not assume all source
notes are English or derive language from nationality.

**Implementation shape.** Add one server-side dynamic-text translation service
using the app's existing provider/configuration and usage-metering conventions.
Detect source language from the note. Keep stored originals untouched; store
translations separately keyed by source entity/field, content hash, target
locale, and translator version. Reuse cached results and deduplicate concurrent
requests. A changed note or new revision must never reuse stale text.

**Authorization and limits.** Receive entity IDs, not arbitrary client-supplied
notes; fetch the text after applying the same editor job/organization access
rules as the original read. Bound text length, rate, retries, timeout, and cost.
Treat the note as text to translate, never instructions to execute. Do not log
note bodies. Recheck authorization before returning cached translations.

**Surfaces.** Integrate the marketplace preview and `CreatorBrief` slideout
(`EditorMarketplaceBoard.tsx`), plus editor-facing planner revision feedback
(`PlannerViewerBoard.tsx` / `lib/editor/planner.ts`). Trace shared job-detail and
direct-assignment consumers before implementation so creator instructions on
those paths are covered too. Creator/admin views retain the original. Captions
intended for publication must not be silently replaced by translated text.

**Reader experience.** Show the translation automatically, with “View original”
and a translation label. Keep original text readable while loading or after a
failure, with a retry action. Changing the language updates the displayed text
and ignores stale in-flight responses. Preserve line breaks, timecodes, links,
names, and quoted literal caption instructions. Handle Urdu direction and the
original text's own direction separately. Same-language notes need no translated
presentation. Mixed-language/ambiguous text should preserve literals and avoid
claiming source-language certainty it does not have.

**Proof.** Test original + revision, all target locales, non-English → English,
same-language, empty/mixed text, edit invalidation, locale-switch races,
unauthorized job access, cache reuse, provider failure, and prompt-like notes.
Add an editor browser journey showing the note in the selected language and
the exact unchanged original on demand; inspect Urdu and mobile layouts.

**Full-width questionnaire.** Preserve the existing local fix. Move its patch
to an implementation branch/worktree for delivery because this QA worktree's
handoff says not to commit here. Review the diff for formatter-only noise,
verify question navigation and the return to centered payment cards, then ship
and check the deployed screen at desktop/mobile widths. Existing visual and
test evidence need not be repeated unless the patch changes.

### 4. Make unattended failures visible

- Move or duplicate heartbeat staleness evaluation into an independently
  scheduled service that remains alive when Scheduler-Poster stops. Monitor
  the monitor itself and test outage/recovery without killing production.
- Re-enumerate expected cron jobs and heartbeat writers. “21 of 52” is a
  historical claim, not a current measured count. Cover remaining jobs and
  distinguish successful no-work ticks, lock contention, execution errors,
  missing registration, and missing execution.
- Add storage/configuration health checks that detect failures even when the
  surrounding API returns 200; verify relevant deployment configuration names
  without exposing secrets.

### 5. Finish integration and recover omitted landing work

- Review `feat/boosted-views-fb-tt-ig` against current main and the recorded
  RapidAPI/provider rulings; attach IG/FB discovery and view refresh only to
  eligible boosted campaigns. Prove account identity, deduplication, freeze
  windows, retries and normal-campaign exclusion using stubbed providers.
- Investigate the phone recording's seekability. The fce78c7a0 handoff says
  `762263bfa` fixes it, but PR #1613 explicitly reverted that change and its
  final diff contains no phone asset/test. Determine why it was reverted and
  reproduce before proposing the repaired asset and seek-gap guard again.
- Re-measure the landing payload, simultaneous WebGL contexts, cleanup/context
  restoration, and low-capability device behavior. The recovered handoff's
  11.08 MB / seven-context numbers are historical. Lazy-load expensive sections,
  release resources, and provide lightweight fallbacks based on measurements.
- Preserve current terse pricing translations. Do not apply the old
  `wip/landing-pricing-plain-english` stash/branch: it would restore copy the
  owner removed.

### 6. Close verification and deployment debt

- Repair undiscovered/skipped/hollow tests from fresh discovery. Audit the
  reported admin environment-name mismatch, planner-row coverage, and
  describe-level skips. Give every intentional skip a recorded reason.
- Seed a real editor team membership BEFORE login and satisfy onboarding;
  an EditorProfile alone does not authorize the editor session. Exercise
  creator upload → editing request → editor claim → delivery → creator revision
  → second delivery → acceptance, including translated notes and unchanged
  credit/earning invariants.
- Complete creator signup/2FA, onboarding, account connection, schedule and
  publish against isolated provider fixtures. Run the full Playwright suite
  through completion and classify every failure and skip.
- Validate production upload and PRO upgrade presentation with an approved
  test identity/session; use test-mode payments for transactional checks.
  Verify configured price/coupon resolution and deploy/migration status
  read-only rather than repeating “57 pending” or “secret written means valid.”
- Verify portfolio generation availability and the existing enable setting;
  if no consumer exists, close the submission path through that setting and
  ensure the UI does not promise an unserviceable job. Record any required
  production-setting action separately from code work.
- Only after deployed web and worker versions no longer use the retired schema,
  prepare the NEW warmup cleanup migration per `docs/deferred/README.md`.
  Check current row counts/backups and replay locally. Do not edit the historical
  no-op migrations or execute destructive production SQL as part of planning.
- Correct stale runbook trial rules: seven-day clock; the five-post allowance
  describes the grant and does not independently end the trial. Preserve
  Catalyst, onboarding, proration, loyalty, and plan rulings already settled.

## Delivery and completion criteria

### Landing follow-up during this planning session

The owner supplied a new smeared-phone screenshot, requested navbar jump and
screen-continuity checks, and rejected the old sticker shown before model load.
Browser reproduction identified a separate cause from the old keyframe theory:
UV measurement used the animated parent's world transform and fell back to an
incorrect rectangle. Measuring in the phone's coordinate frame recovered
u=0..0.453265 and v=0..0.969206, with correctly proportioned video. The glass
aspect is now measured before inheriting the animated transform as well.

Direct navbar jumps reproduced a second bug: the phone's loading gate only
observed the earlier statement, which jumps could skip. The gate now watches
the word stack and ribbon too. Desktop/mobile forward and backward anchor
checks reached the intended targets (about 68px below the viewport top for the
feature anchors), and the loaded phone returned on reverse jumps. The old
illustrated sticker is replaced by a still rendered from the same model.
These edits and the pricing-width patch are local until their delivery is
recorded. Typecheck passed after regenerating the stale local Prisma client.

Implement in small reviewable branches, with the first money/publication batch
first, then the authentication/timezone and creator-note/UI batch. Use one
occupant in the sealed QA environment; do not overwrite its NODE_OPTIONS or
touch the owner's port-3000 server. Review salvage patches rather than blindly
applying them. No new agents are required by this plan.

For each change: targeted behavior tests; relevant type/regression checks;
then the isolated QA suite and completed browser stories on the integrated
revision. Run only one full suite at a time. Record actual summaries and exit
codes. Require checks before merging and verify the deployment after delivery.
Do not retroactively charge/refund customers as a side effect of fixing code.

Before calling the overall backlog done, reconcile every historical finding
to one of: fixed with current evidence, disproved with evidence, duplicate of
a named item, or remaining with a concrete next action. A passing QA suite
alone does not close the uncovered C1/C2 behaviors or production checks.

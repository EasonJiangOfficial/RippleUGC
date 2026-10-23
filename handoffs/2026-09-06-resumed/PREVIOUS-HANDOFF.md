# Paused V2 work — September 6, 2026 PDT

## Current task + state

Owner paused ALL app, email, Discord, and delivery work to migrate Claude Code setup to Codex. Do not resume these tasks without owner direction. This folder is the current paused-work handoff; HISTORICAL-HANDOFF.md is an archived, partly stale launch document, not current status. REPAIR-PLAN.md reconciles the older handoffs and outstanding defects.

- White screen: nonce/CSP and legacy viewport patch merged in PR #1613, main `336cf5b76`. Production HTTP response and script nonce match verified earlier. This is NOT proof of every signed-in refresh; authenticated editor browser checks remain owed.
- Landing: phone screen smearing fixed locally by computing glass UV bounds in model space instead of animated world space; glass aspect measured before attaching to animated group. Direct navbar jumps now initialize the phone from downstream sections, not only the earlier statement section. Added unsupported-IntersectionObserver fallback. Replaced old illustrated fallback with a transparent still rendered from actual model. Pricing question blue now spans full width.
- Landing verification: agent reported 28 files / 450 tests passing, typecheck exit 0, delayed model-loading probes passed desktop/mobile forward and backward scroll; screenshots opened and sharp content confirmed. Mobile pricing 390x844 shows full question, answers, Back/Next, edge-to-edge blue. Local delivery commit `057ac9394`; NOT pushed, merged, or deployed.
- Discord creation: Pro/Max-only creator editing-room eligibility implemented locally using canonical effective plan, including trial budget and Catalyst wind-down. Lite/Free/unlinked get support only; upgrades reconsidered each sweep; old chats preserved on downgrade. Active effective-Max trials qualify; ADMIN creator plan does not. Editors' OWN private admin/money rooms unchanged. Agent reported 23 files / 569 tests passing, tsc exit 0, clean diff check. NOT committed/deployed.
- Discord backfill: user authorized editor role access to existing CLIENT editing rooms. No live permission writes performed. Production role `1537693562404208671` fetched from configured guild and verified named `Editor`. Guild `1521288715736055808`. Preserve support privacy, editor-private admin rooms, existing custom overwrites, and @everyone deny. Do not delete existing chats.
- Duplicate upload UI: source cause identified—single-video composer simultaneously mounts ClipsHandoffPanel (PostEditAsset, default ON, immediate send) and legacy ComposerAssetsStep (EditRequestAsset, default OFF, deferred submit). Batch already avoided duplicate. Agent locally consolidated fresh single-video flow, removed redundant opt-in path, added notes to send and HAND_OFF route. Legacy staged-assets path retained only for nonempty in-flight state to avoid data loss. Final verification pending at pause.
- Creator notes translation: user requires original briefs AND revisions automatically translated into editor-selected language whenever source differs; preserve original and provide fallback. en/hi/tl/ur/id, including translation INTO English. Agent started service, API and tests; implementation INCOMPLETE, do not claim functional. See status files below and inspect untracked code before resuming.
- Email diagnosis CONFIRMED: production has 6 active, approved global editors, all emailOnNewJobs=true. One AVAILABLE job created 2026-09-07T05:32:31.738Z. At 05:36 UTC zero `editor-job-available:%` EmailOutbox rows; 158 other emails SENT in previous 2 days. Scheduler's running commit `5280b18a0` does not contain worker/editor-job-notify.ts. V2 deployment failed: `failed to read Dockerfile at 'Dockerfile.worker'`. User explicitly authorized repair, but then paused it. NO deploy/config changes, email replays, or manual email sends performed.
- Setup migration is the ONLY active task outside this folder. Earlier work exposed 14 Claude global skills and linked 22 plugin skills + 5 CLI helpers; codegraph and railway MCP entries matched already. Hooks NOT migrated yet. Codex CLI 0.153.4 supports hooks/trust flags; investigate actual schema before adapting. Preserve existing config/auth and disabled integrations.

## Next steps

Only after owner resumes app work:

1. Inspect dirty tree and incomplete notes code before any tests/edits. Preserve all existing changes. Re-read repository AGENTS and QA instructions. CodeGraph first when locating/understanding code (`.codegraph/` exists).
2. Email: inspect committed `Dockerfile.worker`, railway.toml, Docker ignore rules and service builder/path/root settings. Fix exact missing Dockerfile cause using verified committed source, not this mixed dirty QA tree. Scope Scheduler-Poster explicitly; inspect configuration before changing anything. Observe SUCCESS for exact deployment ID, then runtime health and editor-job-notify cron. Check outbox per job/editor; use existing messageKey dedupe, no blanket resend. Provider acceptance is not inbox delivery; inspect provider events if available.
3. Backfill Discord: read production provision rows and editor-role membership mapping; enumerate verified client editing channels only, excluding editors' own admin rooms. Save before ACLs privately, minimally update editor-role overwrite, preserve other ACLs, respect rate limits, read back every change, report counts. Do not expose database/bot credentials in output.
4. Complete and review upload consolidation + original/revision note translation. Confirm all marketplace previews/details and direct editor planner surfaces, entity authorization, hash/locale cache invalidation, original-note persistence, fallback/retry, quota/provider usage. No caption rewriting. Browser verify one uploader and one send with actual files and notes.
5. Deliver Discord gate and app fixes after checks; landing has separate local commit ready. Resolve safety conflict below without bypassing hooks.
6. Recheck signed-in white screen, then follow REPAIR-PLAN.md for remaining repair queue. Original user asked to plan all handoff bugs; this is not permission to perform unrelated destructive production migrations.

## Open concerns / blockers

- Landing push held: mandatory pre-push hook replaces NODE_OPTIONS and test-gate contract does likewise, stripping sealed QA network guard. Do not bypass hook or run an unguarded runtime suite against production-capable environment. Agent found qa.sh supports only next/worker/vitest/playwright/tsx/tsc/node. Need safe gate execution solution, not an owner product decision.
- Full QA diagnostic campaign: previous run 111 files, 109 pass/2 fail; 282 tests, 278 pass/4 fail. cpb01 three failures, cpb04 one. These are not fixed by landing changes. Full repo gate currently stale.
- cpb01: boosted billing grant key exact-cycle match at lib/plan/boosted-campaign-billing.ts ~1566; validate containing-or-later period semantics, and correct contradictory test assertions first.
- cpb04: lib/scheduling/hooks.ts ~861 uses bare scheduledPostChargeKey instead of premiumPostChargeState key; refunded repost can become free. Do NOT change ledger suppression to satisfy wrong-layer test: that can cause double charge. Repoint regression to recordScheduledPostsCreated.
- Cancellation safety: app/api/posts/[id]/route.ts staffSheetAnswerForPost returns unknown after missing config/token/row, but PATCH ~1834 and DELETE ~5947 check answered only. Fail closed before refund/cancel/storage deletion. Coordinate with current narrow HAND_OFF edits in same file.
- Reconciliation: lib/sheets/handoff-writeback.ts ~562 first500 answered IDs can starve newer rows; shared status filter may hide cancelled-published incidents.
- Other documented debt: draft timezone setHours(9), plaintext OTP in TWO email-idempotency headers, worker heartbeat completeness, missing editor end-to-end coverage, historical dark tests and phone performance remeasurement. See REPAIR-PLAN.md for source and what was disproved/already fixed.
- Do NOT apply old wip/landing-pricing-plain-english stash. Warmup no-op migrations intentional; destructive teardown not authorized. Earlier phone reencode was reverted from PR #1613; don't claim it shipped.
- Nothing owner needs to provide now. Discord role verified; credentials available through existing authenticated tooling, never copy into handoff.

## Key paths

- QA cwd: `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-qa`.
- Landing delivery tree: `/private/tmp/ripple-landing-fixes.fcLO9y`, branch `fix/landing-phone-scroll`, commit `057ac9394` (landing only; docs uncommitted).
- Landing: app/LandingClient.tsx; components/landing/{Phone3D,StatementWaves}.tsx; public/landing/stickers/phone-model.png; app/pricing/decide/page.tsx; associated tests.
- Discord: lib/discord/{provisioning,creator-join-gate,editing-entitlement}.ts and five tests in lib/discord/__tests__.
- Upload: components/posts/composer/NewVideoComposer.tsx; components/posts/SendClipsToEditorButton.tsx; app/api/posts/[id]/route.ts and associated tests.
- Partial translation: lib/editor/note-translation.ts; lib/editor/__tests__/note-translation.test.ts; app/api/editor/note-translation/.
- Email: worker/editor-job-notify.ts; worker/index.ts ~4155; lib/editor/request-emails.ts ~308; lib/editor/scope.ts ~208; lib/email/outbox.ts; worker/email-outbox.ts.
- Railway project `a0d9d0f8-61b4-4800-8c2c-4688b7b4597b`, production env `f2b354fc-1999-477a-9805-b177a713c1d5`, Scheduler-Poster service `13de9cc0-4acd-48af-911a-ea89b3ce6c70`. Running deployment `b6686b03-8e6d-4c59-ad01-8a3709089bc4`; failed V2 deployment `0553683a-2ed7-4354-b296-f3f996b79570`. Inspiration worker also failed its newer deploy; don't conflate with active success.
- Diagnostic screenshots/scripts in ignored tmp/: phone-probe.cjs, phone-nav.cjs, phone-still.cjs, phone-desktop-*, phone-mobile-*, nav-desktop-*, nav-mobile-*.

## Git + gate state

- QA branch `qa/v2-sweep`, HEAD `336cf5b763ac3c4ecd48b5aa7c0261efbf3ef686`. Never commit this QA worktree.
- `~/.claude/bin/test-gate status` observed at pause: `stale`, exit 1. Targeted passing tests are not a full-suite certificate.
- Dirty tracked: HANDOFF.md; app/LandingClient.tsx; app/api/posts/[id]/{route.ts,__tests__/footage-revision-event.test.ts}; app/pricing/decide/{page.tsx,__tests__/decide-cohort-copy.component.test.tsx}; components/landing/{Phone3D.tsx,StatementWaves.tsx,__tests__/phone3d-assets.test.ts,__tests__/statement-waves.test.ts}; components/posts/{SendClipsToEditorButton.tsx,__tests__/send-clips-locks-the-section.test.tsx,composer/NewVideoComposer.tsx,composer/__tests__/batch-entry-and-organiser.test.tsx}; lib/discord/{creator-join-gate.ts,provisioning.ts,__tests__/channel-capacity.test.ts,__tests__/creator-join-gate.test.ts,__tests__/deleted-channel-heal.test.ts,__tests__/provisioning.test.ts}.
- Untracked: app/api/editor/note-translation/; docs/qa-campaign/V2-POST-LAUNCH-PLAN-2026-09-06.md; lib/discord/{editing-entitlement.ts,__tests__/editing-entitlement.test.ts}; lib/editor/{note-translation.ts,__tests__/note-translation.test.ts}; public/landing/stickers/phone-model.png; this handoff folder.
- All app runtime/tests via `bash scripts/qa/infra/qa.sh <command> ...`; no NODE_OPTIONS override. QA ports 3100/4100/63801/5434. Existing :3100 dev server left intact; do not touch owner's :3000 or sign in as max@ripple.local. No agents should continue app work while pause is active.

# Boosted retirement and editing-only credits — owner handoff

State: **handed off; execution stopped at the owner's request** on October 21, 2026 (America/Los_Angeles). The owner will give this file to another agent. This file records the requested work; it does not start a background job or resume older paused work.

## Owner requirements

The owner's latest instructions, in order:

> turn off boosted posting across the board for everyone, swello is disconinuiign services

> revert all boosted camapigns to normal, prevent peopel from using boosted or making boosted campaigns

> and disable the credits system except for editing, still allow it for that but for posting boosted posting no longer exists, boosted campaigns no longer exist

> actually just put all this in a handoff file and I'll give it to another agent

Required end state:

- Boosted posting is unavailable to every user, role, plan and organization. Cover new submissions, edits, bulk actions, retries, already queued jobs, scheduled sends, provider callbacks and recovery paths.
- Convert all existing Boosted campaigns to the normal campaign type. Block creating or converting a campaign back to Boosted, including direct API requests and old clients.
- Remove Boosted choices, setup, actions and credit-cost messaging from live product surfaces. Preserve normal posting and its account connections.
- Credits remain available for editing. Remove credit requirements and deductions for posting; retire other non-editing credit use under the owner's wording. Map actual consumers before choosing the smallest shared enforcement points.
- Preserve historical posts, campaign content, balances and financial ledgers. The owner asked to retire a feature, not erase financial history or user content. Do not invent a refund, balance wipe, new fee or billing policy. Determine treatment of existing posting reservations/charges from actual state and existing invariants, and surface a material unresolved financial decision if one remains.
- Existing Swello/Boosted jobs must not escape through stale queue payloads after conversion. Do not silently route old Boosted schedules to a creator's normal social accounts unless the normal posting authorization and destination are valid. Prefer a clearly explained safe hold when they cannot be sent normally.

The campaign conversion and global shutdown are explicitly requested production changes. Production writes still need a scoped, tested plan, exact target verification and readback. Do not use real users' posts as test sends or create unrelated messages, jobs or charges.

## What has and has not happened

**Nothing has been disabled in production. No campaign, credit balance, queue, service variable or feature flag has been changed for this request.** No Boosted implementation has been written, tested, committed, pushed or deployed. No provider cancellation or contact was made. Do not tell the owner it is already off.

A clean managed checkout was created for this work and attached to this chat:

`/Users/easonjiangabc/.codex/worktrees/disable-boosted-posting/RippleUGC`

- Creation operation `364a7acd-7dfc-4f70-a7ff-2ad3df858f0a` completed.
- HEAD and freshly fetched origin/main: `c3fbe2ad7117fb0809b65770d42a32557764e764` (PR1830, reference-required editor handoffs).
- `git status --short` is empty. `git branch --show-current` is empty: **detached HEAD**, not a named feature branch. Create a `codex/` branch before implementation.
- No dependencies or QA env were installed/copied in this new checkout. No app, worker or test process was started there.
- Code discovery for this new scope has **not begun**. This repository has a CodeGraph index in the original checkout, but this exact managed checkout has not been queried. Start with one focused `codegraph_explore` using its exact `projectPath` and `maxFiles: 3`; if it reports unindexed, stop graph calls for that checkout and use scoped source searches. Do not index or upgrade automatically.

The original checkout is `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC`, branch `design/v2-visual-language`, HEAD `f26a206748e11ee9150526cda3fe3af5de7ac874`. Its dirty `HANDOFF.md`, `.codex/`, `.github/hooks/`, `components/posts/composer/__tests__/batch-post-settings.test.ts` and `handoffs/` predate this batch or are handoff notes. Preserve all of them. Do not stage unrelated root work.

## Ordered next work for the receiving agent

1. Read the current root `HANDOFF.md`, this file, the new checkout's `CLAUDE.md` and `docs/METHOD.md`, and native `feature-pipeline`, `systematic-debugging`, `spec` and `worktree-delivery` skills. Current user instructions override old model settings or bypass recipes in repository prose.
2. Map Boosted eligibility and all entry points: campaign create/update/clone, planner/composer/post-detail/batch/scheduling APIs, existing provider schedules, queue/worker send/retry/recovery, admin/settings and marketing/product copy. Map credit reads, reservations, deductions and refunds; separate editing consumers from posting and any other consumer. Resolve actual schema enum/transport names from source; no campaign-field names were confirmed in this run.
3. Find any existing shared shutdown/kill switch first. Inspect current production state read-only, returning only aggregate counts and needed state. Determine all in-flight, queued and provider-scheduled sends. If an existing verified switch can safely stop Boosted immediately while leaving normal posting/editing intact, apply only that requested scope and read it back. Do not claim a config change is effective in already running workers without runtime proof.
4. Establish failing regressions for stale/direct requests and worker sends, then implement shared enforcement. Test ordinary normal posting and editing credits remain functional. Cover concurrent create/update during conversion, queued payloads holding old campaign values, retries after partial success, an already submitted provider schedule, and credit reservation/refund idempotency.
5. Prepare the conversion as an idempotent, narrowly scoped operation with dry run, affected-row expectations, protected-field assertions, rollback/recovery plan and independent review. Coordinate ordering so conversion cannot accidentally make a stale Boosted job eligible for normal sending. Back up only necessary state privately; never copy private rows or credentials into prompts, PRs or handoffs. Verify postcommit counts and invariants.
6. Check real UI at desktop1440 and mobile390, opening the captures. Check removal/disabled states, normal campaign flow, normal posting and editing-only credit UI. Do not rely on hidden UI alone; direct APIs and workers must refuse Boosted.
7. Run focused checks and the repository's required full sealed gate on the final candidate, get independent review, commit/push/PR through existing hooks, wait hosted checks, merge/deploy only under current authorization and repository rules. Verify exact canonical production deployment, required migrations/data operation and separately running workers. Report any remaining external provider schedules explicitly; a local green suite does not prove shutdown in production.

## Verification and delivery constraints

- Use `package-lock.json` / `npm ci`. Copy only the existing sealed `.env.qa` from `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-qa/.env.qa` when preparing QA. Never copy `.env.local` or production env into a test checkout.
- All QA app, test, TypeScript, Node/tsx and Playwright execution goes through `scripts/qa/infra/qa.sh` in the actual candidate. Never replace the required NODE_OPTIONS preload, run Vitest with another worktree's `--root`, or touch the owner's localhost3000.
- Only one full suite runs on this machine. Canonical `node scripts/pre-push-ripple.mjs` uses `/private/tmp/ripple-fullsuite.lock` and the existing test-gate receipt. Forward-merge fresh origin/main before the required gate. Never bypass the gate or force-push; explicitly stage owned files.
- The current global instructions authorize a bounded Sol/low worker and Sol/medium independent reviewer with explicit model/effort and `fork_turns: none`. Earlier agents are stopped/completed; do not revive them or unrelated backlog automatically.
- Existing repository delivery instruction: wait hosted Vercel checks, then squash merge; never use `gh pr merge --auto`. Attach every created PR to the chat. Root remains dirty and preserved.
- Canonical Vercel project `ripple-ugc`, production URL `https://www.rippleugc.com`. Existing CLI auth was used in earlier completed work; never print secret env values. A deployment is live only after exact source/deployment/alias verification.
- Both workers run separately on Railway. Verified project `a0d9d0f8-61b4-4800-8c2c-4688b7b4597b`, production environment `f2b354fc-1999-477a-9805-b177a713c1d5`; Scheduler service `13de9cc0-4acd-48af-911a-ea89b3ce6c70`, Scraper `b927f4ba-f7ba-468f-99a6-e9d2ff6c8acf`. Reverify scope and current deployments before mutation. Railway MCP was removed from this session during handoff; use actually available tools/CLI, following the native Railway skill. No Railway operation was executed for this batch.

## Separate unfinished editor fix

The previous request is preserved separately at:

`/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/handoffs/2026-10-21-editor-start/HANDOFF.md`

It is **paused for this handoff**, not shipped. Mikko's Start editing refusal was caused by the valid six-active-job cap; the UI hid the actionable 429 reason. A two-file local fix and focused proof are retained in `/Users/easonjiangabc/.codex/worktrees/editor-start-editing/RippleUGC`, branch `codex/editor-start-editing`. Do not mix that patch into Boosted retirement or remove the six-job cap. No full gate, completed independent review, visual verification or release exists for that patch. The owner may assign it separately.

The earlier calendar and reference-required work is already merged/deployed through PR1830. All unrelated paused backlog stays paused. No task-owned process was found running for either of the two current worktree paths at handoff.

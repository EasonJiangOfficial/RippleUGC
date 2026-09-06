# RippleUGC (Auto-Poster)

## How to work (for Opus 5, and any orchestrator)
You can do every job here. What good work looks like is a method, and this is the method.
- **Read the whole path before you touch it.** Most "small fixes" involve a second file nobody
  named; a guard added to one route while its sibling stays open is how bugs are born. Before
  editing a function, run `codegraph explore "<the symbols you will touch>"` in THIS worktree
  (each worktree has its own `.codegraph/` index; a stale one from another checkout is noise) and
  write down: every caller, every sibling route or component that carries the same guard or
  rule, and the invariant that spans them. Then trace what the graph cannot see: transactions,
  sweeps with clocks, two requests at once. Every seam you wrote down gets a test.
- **For races, crashes, money and clocks, run `docs/METHOD.md` before you touch anything.** Six
  questions per write path (two at once, death between steps, retry after partial success, read
  outside the transaction, the clock, the row changed under you), each answered with a test.
  That file is the difference between finding the local bugs and finding all of them.
- **Prove, never infer.** A real exit code, a screenshot you opened, a DOM read, a row printed.
  When you cannot measure, say "not seen". State the measurement, then stop: no confident
  sentence bolted on after a correct fact.
- **Reject your own work once before anyone sees it.** Capture the UI at 1440 and 390, read it,
  and fix what clips, misaligns or reads cheap. A round with zero self-rejections is suspect.
- **Brief in the owner's own words, with numbers.** Quote the ruling, give the design with
  numbers, name file ownership, and state the proof the verifier must demand. The brief is most
  of the work.
- **Fix the root, in the shared place.** One guard where all callers route through beats a patch
  per caller. Never weaken, skip or delete a test; move a test that pins old behaviour to the new
  ruling and say so in the commit.
- **Assume the environment lies until proven.** Paths with spaces silently drop `NODE_OPTIONS`,
  a caller's `NODE_OPTIONS` replaces a preloaded guard, a partial `npm ci` in a worktree resolves
  to the parent repo, hot reload does not reload the Prisma client.
- **Decide, then report.** Delegated product calls get decided from the code and the rulings and
  stated in one line. Ask only for money, audience, irreversible or taste, with a question mark
  and two options.
- **Own files by explicit name.** One commit per lane, `git diff --cached --name-only` before
  every commit, never `git add -A`, never stash, never rebase or force-push a published branch.

## Agent models (owner rulings)
- Orchestrator: the session model. Every dispatched agent passes `model: "opus"` explicitly
  (builders `effort: "high"`, verifiers `effort: "medium"`). Never `subagent_type: "fork"` for
  build, verify or test work.
- The V2 launch bug hunt's hunters run `model: "fable"` (owner, 2026-09-04). No second Fable
  agent verifies a finding (owner, 2026-09-05): verification runs read-only through Grok or
  Codex on their own quotas. Fixes are Opus 5. The findings, repros, causes and fix shapes live in
  `docs/QA-FIX-DOSSIER.md`; the sealed QA environment in `docs/QA-ENV.md` (QA worktree).
- State: `.claude/handoff-session-state.md` (in flight and owed), `scratchpad/morning-brief.md`.

## Watch out
- Worker runs separately on Railway: never import worker code into the Next.js app.
- OAuth tokens are AES-256-GCM encrypted: always use `lib/encrypt.ts`. Instagram tokens expire in
  60 days, TikTok access tokens in 24 hours.
- Never restart or break the owner's dev server on localhost:3000. Never sign in as
  `max@ripple.local`. Production database read-only for agents. `.env.local` pairs the local
  database with LIVE Stripe, PRODUCTION S3 and Redis: never a purchase path, never delete S3
  objects, never write the staff sheet, never print secrets.

## Merging (agents)
- Canonical Vercel project: `ripple-ugc`. GitHub Actions is OFF for PRs; do not wait for a `test`
  check. Wait for the `Vercel` check, then squash-merge.
- NEVER `gh pr merge --auto` (it merges immediately in this repo). Procedure:
  `gh pr checks <n> --watch --fail-fast`, `git worktree remove <path>` if checked out,
  `gh pr merge <n> --squash --delete-branch`.
- The gate is local and mandatory before any merge: forward-merge `origin/main` into the branch
  first, then `NODE_OPTIONS=--max-old-space-size=10240 npx tsc --noEmit` and
  `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run` (full
  suite, foreground, bare; read the `Errors` line, a teardown error exits 1 with zero failures).
- ⚠️ **tsc needs 10240, not 5120 (measured 2026-09-06).** At 5120 it dies with `Ineffective
  mark-compacts near heap limit` and **exit 134** after ~47s — an OOM that looks nothing like a
  type error. At 10240 it exits 0 in ~90s. The two numbers differ ON PURPOSE: tsc is ONE process,
  vitest forks a worker pool and a 10GB ceiling *per worker* would exhaust the box. The same day,
  `~/.claude/bin/pre-push-test-gate` was found running `if ! tsc … | tail -25` — the pipeline's
  status is **tail's**, always 0 — so the OOM had been reported as a clean typecheck on every
  push. Both fixed there; the gate now reads tsc's own status and names exit 134 as the OOM.
- One full suite at a time on this box: take `/private/tmp/ripple-fullsuite.lock`. The Stop hook
  and the post-merge canary (`scripts/main-canary.sh status`) share it and re-run a failing file
  alone before calling it red. Differing test counts between trees are two trees, not a regression.

## Build heap
- `npm run build` pins `NODE_OPTIONS=--max-old-space-size=6144` (guarded by
  `__tests__/build-heap-config-guard.test.ts`). A Vercel build stuck on `Running TypeScript` past
  5 minutes is this OOM, not a slow queue; the Railway log prints it explicitly.
- Railway workers build with `npx prisma generate` only (`railway.toml`, guarded by
  `__tests__/railway-worker-build-guard.test.ts`).

## OAuth rules that keep coming back
- Safe Browsing flags `/api/oauth/*` when a callback URL answers a request with no `code` with
  HTML. Bail with a bare `text/plain` 404 first; `robots.txt` and `noindex` are ignored by that
  crawler.
- Google authorize URLs (`youtube`, `google-drive`) must send `prompt: "select_account consent"`,
  both values: `consent` keeps the refresh token, `select_account` shows the chooser. Guarded by
  `__tests__/oauth-account-chooser-guard.test.ts`.

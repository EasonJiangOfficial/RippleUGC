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
- MCP connector (Claude / ChatGPT, `docs/plans/mcp-connector-spec.md`): `/api/mcp` authenticates
  itself (OAuth bearer; it refuses Ripple cookies). MCP tokens are sha256-hashed, not `encrypt.ts`.
  Only `lib/mcp/tools/*` import app route handlers, by named import of allowlisted methods
  (`lib/mcp/__tests__/guards.test.ts` enforces it). `MCP_ISSUER` unset = connector off everywhere;
  `SiteSettings.mcpConnectorMode` OFF | ADMIN | ALL is the runtime switch (refresh keeps working).

## The post-merge canary (`scripts/main-canary.sh`)
- **The local gate has a hole and this closes it.** Only ONE full suite may run at a time on
  this box, so under load agents correctly run SCOPED suites — and a scoped run by definition
  never contains the file a change breaks somewhere else. Nothing ran the full suite on the
  MERGED head, so a red `main` sat for hours, and every agent that touched main afterwards had
  to first disprove that the red was theirs. That cost two full agent runs in one night.
- A launchd timer (`com.rippleugc.main-canary`, every 600s) ticks `scripts/main-canary.sh`.
  A tick where `origin/main` has not moved costs one `git fetch`. Install or replace it with
  `scripts/main-canary.sh install`; `scripts/main-canary.sh status` prints the last verdict,
  which **always names the commit it tested**.
- It takes `/private/tmp/ripple-fullsuite.lock` **non-blocking**, and only after its `npm ci`,
  so it can never make a working agent queue behind a background job. Losing that race defers
  the SHA to the next tick; it is never dropped.
- **It does not conflate itself with ship-agent.** ship-agent gates a branch BEFORE merge;
  this watches `main` AFTER.
- Four verdicts, and only two of them are a red main: `pass`, `teardown` (0 failed tests but a
  non-zero exit — the #745 unhandled-rejection class; never pages anyone), `flaky` (failed in
  the full run, but every named file passes when re-run ALONE, i.e. CPU starvation), `fail` /
  `crash` / `typecheck`.
- ⚠️ **Tests run at PUSH time, not per turn (2026-09-05).** The per-turn Stop hook
  (`enforce-tests.sh`) is no longer registered — owner: "just run the tests in the pre-push
  test gate." `.git/hooks/pre-push` execs `scripts/pre-push-ripple.mjs`, which runs
  `qa.sh tsc --noEmit` then `test-gate run` and REFUSES a red push (`git push --no-verify`
  skips the hook). It tests the WORKING TREE, not the pushed commits, so it also refuses while
  any tracked file is edited or staged; untracked files pass. It skips the run when test-gate
  already holds a green receipt for the exact tree, and it takes the same
  `/private/tmp/ripple-fullsuite.lock` mutex so it
  queues behind a running suite instead of manufacturing a false red under load — the
  2026-08-24 lesson (`Tests 1 failed | 28097 passed` at load 47 for a file that passed alone).
  The hook lives in the common git dir, so every worktree is covered.
- ⚠️ **A LaunchAgent cannot read `~/Documents`.** macOS TCC lets it `stat` a path in there
  but refuses to ENUMERATE the directory, so every git call against the developer checkout
  dies with `fatal: Unable to read current working directory: Operation not permitted` — an
  error that names the cwd and not the real cause. That is why the canary clones the repo
  itself under `/private/tmp` instead of reusing a worktree. Anything else scheduled with
  launchd on this machine has the same constraint.
- ⚠️ **Say which tree and which commit.** The main checkout sits on `design/v2-visual-language`
  with uncommitted changes, so its suite is neither `main`'s nor any agent's. Differing test
  counts between the Stop hook and an agent's gate are two different trees, not a regression.

## Merging (agents)
- Canonical Vercel project: `ripple-ugc`. GitHub Actions is OFF for PRs; do not wait for a `test`
  check. Wait for the `Vercel` check, then squash-merge.
- Previews that change only docs, tests or QA files do not build: `vercel.json` `ignoreCommand`
  runs `scripts/vercel-ignore-build-cli.mjs`, which skips a preview when every file changed since
  its last deployment is under `docs/`, `e2e/`, `integration/`, `scripts/qa/`, `.claude/` or a
  `__tests__/` folder, or is a `*.test.*` or `*.md` file. `e2e/visual/**` always builds (the
  `app/review/harness/**` pages import it); production, `main` and any error always build.
  A branch's FIRST deploy always builds. Measured on #1931 (2026-11-18): an ignored preview's
  `Vercel` status reads `pending` for about 3 min, then `success` / "Canceled by Ignored Build
  Step", so `gh pr checks --watch --fail-fast` exits 0 and the merge procedure is unchanged.
- Previews skip `next build`'s type-check; the production build keeps it (see ## Build heap).
- On a `*.vercel.app` preview, `VideoThumbnail` frame capture through `/api/videos/[id]/stream`
  fails: the route 302s to S3, and the bucket's CORS allows only www, the apex and
  `localhost:3000`. Check frame capture on production or locally.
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
- Only the PRODUCTION build type-checks (2026-11-16): `typescript.ignoreBuildErrors` is
  `process.env.VERCEL_ENV !== "production"` in `next.config.ts`. Previews skip the ~82 s step and
  lean on the pre-push tsc. Production is the only build of main's merged tree and the only run
  of Next's route validator (`<distDir>/types/validator.ts`), which a local tsc cannot check, so
  it keeps the check and the heap floor. Pinned by the same guard test.
- Railway workers build with `npx prisma generate` only (`railway.toml`, guarded by
  `__tests__/railway-worker-build-guard.test.ts`).

## OAuth rules that keep coming back
- Safe Browsing flags `/api/oauth/*` when a callback URL answers a request with no `code` with
  HTML. Bail with a bare `text/plain` 404 first; `robots.txt` and `noindex` are ignored by that
  crawler.
- Google authorize URLs (`youtube`, `google-drive`) must send `prompt: "select_account consent"`,
  both values: `consent` keeps the refresh token, `select_account` shows the chooser. Guarded by
  `__tests__/oauth-account-chooser-guard.test.ts`.

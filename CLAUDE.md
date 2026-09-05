# RippleUGC (Auto-Poster)

## Agent models (owner ruling, 2026-09-04)
- **The orchestrator is Fable 5.1. Every other agent is Opus 5.** Owner: *"the executor agents
  like Opus 5 should never be Fable 5.1. It just drains the usage way too much. You, as the
  orchestrator, are Fable but all the other agents running when executing, when verifying, and
  when testing should be Opus 5."*
- So: every `Agent` dispatch and every Workflow `agent()` call passes `model: "opus"` explicitly
  (builders `effort: "high"`, verifiers `effort: "medium"`; owner: *"just high effort is fine for
  the Opus agents"*). Never `subagent_type: "fork"` for build, verify or test work (a fork is
  Fable). Never let a built-in agent type (Explore, Plan, general-purpose) inherit the session
  model for that work: pass `model: "opus"`.
- Fable's own work is the brief (the owner's verbatim words, the design with numbers, file
  ownership, the proof the verifier must demand), reading the verdicts and the landed captures,
  small mechanical edits, and pushing.
- **Exception, owner ruling 2026-09-04 21:20: the V2 launch bug hunt uses Fable agents.** Asked
  whether Fable "will find more bugs and notice things better" and told the split, the owner said
  *"use fable agents"*. So the QA campaign's hunters, verifiers and fixers run with `model: "fable"`;
  mechanical support (environment setup, cartography, regression runs) stays Opus. Everything
  outside that campaign keeps the Opus rule above.

## Watch Out
- Worker runs separately on Railway — never import worker code into Next.js app
- OAuth tokens are AES-256-GCM encrypted — always use `lib/encrypt.ts`
- Instagram tokens expire in 60 days, TikTok access tokens in 24 hours
## PR merge policy (agents)
- **Canonical Vercel project:** `ripple-ugc` only (not `rugc-main` — deleted).
- After opening a PR, wait for the `Vercel` / `ripple-ugc` check, then squash-merge immediately.
  Do not ask the user for approval.
- ⚠️ **`test` no longer runs on PRs** — GitHub Actions was switched to `workflow_dispatch` only on
  2026-07-25 (owner: *"For GitHub Actions stop using it. I'm not paying for it"*). Do **not** wait for
  a `test` check that will never report. **The gate moved to your machine — see ## CI below. It is not
  optional, and it is only equivalent if you forward-merge `origin/main` first.**
- ⛔ **NEVER `gh pr merge --auto`.** This repo does not have repository-level auto-merge enabled, so
  `--auto` does **not** queue the merge behind pending checks — `gh` falls straight through and merges
  **immediately**. That is exactly how #749 landed while its merge-blocking `test` check was still
  running. Verify with `gh pr view <n> --json autoMergeRequest`: it comes back `null` even on a PR you
  "auto-merged", because the PR was simply merged.
- The procedure, in order:
  1. `gh pr checks <n> --watch --fail-fast` — blocks until every check concludes, non-zero on failure.
  2. `git worktree remove <path>` if the branch is checked out — otherwise `--delete-branch` half-fails.
  3. `gh pr merge <n> --squash --delete-branch`.
- If `main` moved after CI ran, **merge `origin/main` forward into the branch** and let CI re-run.
  Never rebase a published branch, and never force-push — those two rules together are unsatisfiable.
- Ignore failed checks from other integrations unless they block merge in GitHub branch protection.

## CI
- **GitHub Actions is OFF for PRs (2026-07-25).** Both `.github/workflows/test.yml` and `semgrep.yml`
  are now `workflow_dispatch:` only. Actions minutes are metered on this private repo and the suite
  had grown to 19–27 min per run (plus `integration` and Semgrep — 30–45 metered minutes per push),
  which at this repo's PR volume was the largest line item. Re-enabling is a one-line revert of the
  `on:` block in each file. There is **no branch protection** on `main` (`required_status_checks` is
  `null`, no rulesets), so `test` was never repo-enforced anyway — it was blocking by convention.
- **THE GATE IS NOW LOCAL, AND IT IS MANDATORY.** Before merging any PR:
  1. **Forward-merge `origin/main` into the branch FIRST.** CI used to test the *synthetic merge
     commit*; a local run tests only your branch. A stale branch can be green locally while `main`
     has since added a test your change breaks. Skipping this is the ONE way the local gate is
     genuinely weaker than what it replaced — it is not optional.
  2. `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit`
  3. `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run`
  Both must be clean. "It's a small change" is not an exemption — the suite takes ~65 seconds.
- The action looked permanently red for a different reason than anyone assumed: `npx tsc --noEmit`
  was exhausting Node's default heap (~2GB on a 7GB private-repo runner) and dying before a single
  test ran. Fixed by raising `NODE_OPTIONS=--max-old-space-size=5120` on the Type check step only —
  vitest forks a worker pool, and a 5GB ceiling *per worker* would exhaust the runner.
- Test runs are always the FULL `npx vitest run`, never a scoped glob — scoped runs merged red
  twice (#721, #728) by missing suites that import the changed module. Run it in the FOREGROUND;
  backgrounding it and waiting for a completion event stalls forever.
- **The ~13 min figure is CI only. Locally the full suite is ~65 seconds** — so run it, don't ration it.
  Run it **bare** (`npx vitest run || true`); piping it through `tail`/`grep` means the stop-gate
  records no proof of the run, and `|| true` masks the exit code so `Tests N failed` is the real signal.
- A green suite with **`Errors 1 error`** and **zero failed tests** still exits 1. That is the
  teardown-error class fixed in #745 — an unhandled rejection, not a test failure. Read the `Errors` line.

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
- ⚠️ **The Stop hook takes the same mutex now.** Before 2026-08-24 it ran the full suite with
  no regard for load and MANUFACTURED false reds: at 01:03 it reported `Tests 1 failed |
  28097 passed` for a file that passed 3 of 3 in 1.05s run alone, same tree, same commit, at
  load 47.41. It now queues rather than competes, waits up to `FULLSUITE_LOCK_WAIT` (1500s,
  under the hook's 1800s registered timeout), and re-runs any failing file alone before
  calling it red. Shared logic lives in `scripts/fullsuite.sh`; guarded by
  `__tests__/fullsuite-canary-guard.test.ts`.
- ⚠️ **A LaunchAgent cannot read `~/Documents`.** macOS TCC lets it `stat` a path in there
  but refuses to ENUMERATE the directory, so every git call against the developer checkout
  dies with `fatal: Unable to read current working directory: Operation not permitted` — an
  error that names the cwd and not the real cause. That is why the canary clones the repo
  itself under `/private/tmp` instead of reusing a worktree. Anything else scheduled with
  launchd on this machine has the same constraint.
- ⚠️ **Say which tree and which commit.** The main checkout sits on `design/v2-visual-language`
  with uncommitted changes, so its suite is neither `main`'s nor any agent's. Differing test
  counts between the Stop hook and an agent's gate are two different trees, not a regression.

## Build heap (the same OOM, a second time — 2026-07-31)
- **`npm run build` pins `NODE_OPTIONS=--max-old-space-size=6144`.** `next build` type-checks in a
  build worker that outgrew Node's default ~4GB old-space, and it took **both** deploy targets down
  at once while looking like two unrelated problems:
  - **Railway (Portfolio-builder)** crashed outright — `Running TypeScript ...` →
    `FATAL ERROR: ... JavaScript heap out of memory (4003 / 4128.6 MB)` → `SIGABRT`. **25+
    consecutive deploys failed and the service still read `Online`**, serving a stale image from
    ~07-27. Nothing alerted: a Railway service that fails to deploy keeps the last good container up.
  - **Vercel** did *not* crash. On a roomier container the same step thrashed in mark-compact GC
    (`average mu = 0.098` — ~90% of wall-clock in GC) until the **45-minute build timeout** killed it.
    One **production** deploy died this way while other builds passed in the usual 4 min. That
    intermittency is exactly why it got misread as flaky infrastructure.
- **Diagnosing rule:** a Vercel build sitting on `Running TypeScript` past ~5 min is this bug, not a
  slow queue. Vercel's log shows no heap error — read the **Railway** build log for the same commit,
  which prints the OOM explicitly. `Duration 45m` + `Error` is the timeout signature, not a crash.
- Bare `npx tsc --noEmit` is NOT a reproduction — it passes at a 4128MB cap in ~33s. The overflow is
  tsc **plus** Next's build-worker overhead sharing one heap.
- `$NODE_OPTIONS` is re-expanded *after* our value so a platform-set `NODE_OPTIONS` still wins (Node
  takes the **last** duplicate `--max-old-space-size`). Guarded by
  `__tests__/build-heap-config-guard.test.ts`, which asserts a floor, not an exact number — raising
  it later is fine, losing it is not.
- **Closed:** all three Railway services were running `npm run build` (a full Next build) while only
  ever starting `npx tsx worker/start.ts` — they never serve the app, so it was pure waste and pure
  risk. `railway.toml` now pins `[build] buildCommand = "npx prisma generate"`, which is all the
  workers need (and `postinstall` already runs it, so it's belt-and-braces). The heap bump unblocked
  them; this removes the OOM surface from the workers entirely so it can't return as the codebase
  grows past the next ceiling. Guarded by `__tests__/railway-worker-build-guard.test.ts`. ⚠️ That
  file is shared by EVERY Railway service — if one is ever added that must serve the Next app, give
  it its own build config rather than deleting the block, or all three workers re-arm at once.


## OAuth: two failures that keep coming back

### 1. Google Safe Browsing flags `/api/oauth/*` as "Deceptive pages"
- Search Console has raised this more than once, sampling `https://rippleugc.com/api/oauth/`
  and `https://rippleugc.com/api/oauth/google-drive/callback`. Owner, 2026-08-26: *"this keeps
  happening you need to fix it permanently"*.
- **The trigger is NOT a password form.** That was the first occurrence, fixed by adding
  `/auth/notice` (form-less) and pointing `sessionExpiredResponse`'s `transport === "redirect"`
  branch there instead of `/login`. The still-live trigger is the OTHER branch:
  `popupCloseOrRedirect` in `lib/oauth-callback.ts` (~line 311) returns a full `text/html`
  document with an inline `<script>` that navigates the visitor — served **from the callback
  URL itself**, a URL whose whole job is to receive `code`/`state`. A credential-bearing URL
  answering with a script-driven page is the phishing-kit shape the classifier matches.
- Safe Browsing's crawler carries no `oauth_transport` cookie, so it ALWAYS lands in that HTML
  branch, and (as of 2026-08-26) no callback bails early on a missing `code`.
- ⚠️ **Two "obvious" fixes do nothing.** `public/robots.txt` already has `Disallow: /api/`, and
  the HTML already carries `<meta name="robots" content="noindex, nofollow">`. Safe Browsing is
  a SECURITY crawler and ignores both. Requesting a review without changing the response just
  restarts the clock.
- **The fix that holds:** a request with no `code` and no `error` is not a callback — it is a
  crawler or a direct visit. Bail before any HTML with a bare 404 (`text/plain`, no script, no
  redirect), so the only way to get a document out of these URLs is to be mid-flow. Add
  `X-Robots-Tag: noindex, nofollow` on `/api/oauth/**` as defence in depth.
- **Diagnosing rule:** when the flag reappears, do not hunt for a password form. First check
  whether any `/api/oauth/**` path returns `text/html` to a request carrying no `code`.

### 2. A creator can only connect the account their browser is signed into
- Reported from production 2026-08-26. `prompt=consent` asks Google for SCOPE approval, never
  for identity, so with one signed-in account Google skips the chooser and returns a token for
  it. The connect then reports success against the wrong account — silent, not an error.
- It bites this product harder than most: **a creator connects a different social account per
  UGC deal**, so "whichever account this browser holds" is never the right answer.
- Both routes that build a Google authorize URL — `app/api/oauth/youtube/route.ts` and
  `app/api/oauth/google-drive/route.ts` — must send `prompt: "select_account consent"`.
  ⚠️ Keep BOTH values. `access_type=offline` + `consent` is what guarantees a `refresh_token`;
  Google omits it on a re-consent it deems unnecessary, so dropping `consent` to "fix" the
  chooser breaks posting once the access token expires. Guarded by
  `__tests__/oauth-account-chooser-guard.test.ts`.
- Instagram, TikTok and Facebook are NOT affected — they route through Post-for-Me and already
  have `pfmAccountChoiceInterstitial`. An account-switching complaint naming one of those is a
  PFM-path bug, not this one.

# RippleUGC (Auto-Poster)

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


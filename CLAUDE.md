# RippleUGC (Auto-Poster)

## Watch Out
- Worker runs separately on Railway — never import worker code into Next.js app
- OAuth tokens are AES-256-GCM encrypted — always use `lib/encrypt.ts`
- Instagram tokens expire in 60 days, TikTok access tokens in 24 hours
## PR merge policy (agents)
- **Canonical Vercel project:** `ripple-ugc` only (not `rugc-main` — deleted).
- After opening a PR, wait for **both** merge-blocking checks — `test` **and** `Vercel` / `ripple-ugc` —
  then squash-merge immediately. Do not ask the user for approval.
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
- `Tests` GitHub Action (tsc --noEmit + full `npx vitest run`) runs on every PR. **It is GREEN as
  of 2026-07-10 (#739) and is now MERGE-BLOCKING for agents**: wait for `test` to pass exactly like
  the `Vercel` / `ripple-ugc` check before squash-merging. A red `test` means STOP, not "advisory".
  (It takes ~13 min — the full suite is ~13k tests. Poll, don't skip it.)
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


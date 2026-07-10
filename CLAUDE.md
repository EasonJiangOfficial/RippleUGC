# RippleUGC (Auto-Poster)

## Watch Out
- Worker runs separately on Railway — never import worker code into Next.js app
- OAuth tokens are AES-256-GCM encrypted — always use `lib/encrypt.ts`
- Instagram tokens expire in 60 days, TikTok access tokens in 24 hours
## PR merge policy (agents)
- **Canonical Vercel project:** `ripple-ugc` only (not `rugc-main` — deleted).
- After opening a PR: poll `gh pr checks` until **`Vercel` / `ripple-ugc` passes**, then **squash-merge immediately** — do not ask the user for approval.
- Prefer `gh pr merge --squash --delete-branch`; use `gh pr merge --auto --squash` if checks are still pending.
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


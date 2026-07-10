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
- `Tests` GitHub Action (tsc --noEmit + full `npx vitest run`) runs on every PR. **Advisory for
  now** — the suite is red as of 2026-07-10 (5 tsc errors; VA calendar token-auth test expects
  403, gets 200). Do NOT treat it as merge-blocking until it is green; once green, wait for it
  exactly like the Vercel check before merging.
- Test runs are always the FULL `npx vitest run`, never a scoped glob — scoped runs merged red
  twice (#721, #728) by missing suites that import the changed module.


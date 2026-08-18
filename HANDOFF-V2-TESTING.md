# HANDOFF — V2 testing session, 2026-08-17 (updated after primary blue)

**Branch** `feat/ripple-v2-hyper-credits` · **HEAD `60c5c07c`** · 898 ahead of `origin/main` · never pushed, and must not be.

**Worktree:** `.claude/worktrees/ripple-v2` only. Do not move the user checkout (`design/v2-visual-language` @ `0fc7dc69`).

**Last authoritative full gate: GREEN** — Design **744** passed. `tsc` 0. `vitest` 0. **35418** tests.

**Test plan (published, live link):** https://claude.ai/code/artifact/05f929bb-28c8-4703-bf4e-44302e48905e
Source file: `V2-TEST-PLAN.md` at the repo root. Republish the same path to update the same URL.

---

## 0. What a fresh session should do first

1. `cd "/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/ripple-v2"`
2. Confirm `git rev-parse HEAD` is `60c5c07c06ebd9b54486d6dd4335e551382f428f`.
3. Do **not** push. Do **not** cutover. Do **not** change the freeze. Do **not** move the user checkout.
4. Owner leftovers only — see §5. The build queue for known product work is empty.

---

## 1. DONE this pass — primary blue (do not redo)

Owner: *"can you set the primary color of v2 to #3791E3 instead of the darker blue you have everywhere"*

**Landed on the epic. Not on a leftover branch.** The old `v2/primary-blue` worktree is stuck at `d896e341` with dirty CSS — ignore it.

| SHA | What |
|---|---|
| `7b1046a4` | Spend `#3791E3` as the sky fill; keep `#0B62C4` for day text |
| `60c5c07c` | Chip labels and editing pills stay readable on that fill |

**Tokens (Day)** in `app/globals.css`:

- Fill / focus / chart mark: `--accent-fill: #3791E3` (:133), `--focus: #3791E3` (:112)
- Text / links: `--color-primary: #0B62C4` (:158), `--link: #0B62C4` (:111)
- Night: fill stays `#3791E3` (:284); text lifts to `#7C96FF` (:309)

White on `#3791E3` is **3.32:1** and fails AA for small text. That is why fill and text are split. Do not find-and-replace `#3791E3` onto labels.

**Verified:** Design 744. TSC 0. VITEST 0 (35418). Freeze code was not touched.

**User checkout still shows Klein `#002FA7`** in dirty `app/globals.css` on `design/v2-visual-language`. That is a different tree. Do not “fix” it from this handoff.

---

## 2. Also DONE after the pause at `d896e341` (do not rebuild)

| Merge | What |
|---|---|
| `a7b89412` / `9e14a590` | Org switch `editorsMayWorkOutside` (default **true**). Gate is **claim-only** (`lib/editor/outside-work.ts`). In-flight jobs finish. Invite/accept names the cost. |
| `4467a2c5` / `d1841080` | Research agent effort is `high` again (`worker/inspiration-ask.ts:477`). Comments match. Measure latency/tokens before stepping down. |
| `178518b5` / `cf411781` | Usable cutover **card** in `docs/V2-DEPLOY-RUNBOOK.md` §8. Docs only. **Do not run.** |

The old §0b “missing outside-work switch” and the old §2 “effort is `low`” findings are closed.

---

## 3. Built earlier (keep; do not re-open)

Ripple agent (support first, then unify, proposal store, scripts, confirm door, citation-index tool, confirm card, live-bug fixes, proposal schedule). Bulk per-video reference. Roadmap direct upload. Upgrade CTA links. Money visibility. Drive batch w2. Discord invite swap + one-button `/support`. Trial = 5 posts, no clock. Four Stripe credit packs SET on Vercel. `NEXTAUTH_URL` apex → www. S3 public-access blocks.

**Correction that must survive:** never run `prisma/manual/20260814120000_v2_all_users_to_lite.sql`. It downgrades paying PRO/MAX to LITE. Real cutover is `scripts/migrate-pre-v2-users-to-trial.ts` (dry-run default) + `scripts/send-v1-migration-emails.ts`. Merge `v2/legacy-cutover` whole, or not at all.

---

## 4. What was set up for testing (already done, do not redo)

- Dev server from the V2 worktree at **http://localhost:3000** (not 3200).
- Local DB `localhost:5434/ripple_dev`.
- Four test accounts, password `RippleLocal!2026`:
  - `easonjiang.business@gmail.com` — MAX
  - `easonjiangabc@gmail.com` — ADMIN
  - `lite@ripplelocal.test` — LITE
  - `trial@ripplelocal.test` — TRIAL (0 posts used, undecided)
- `@ripplelocal.test` users cannot receive mail. They must be `emailVerified=true` or both doors fail (login: "verify your email"; verify page: "No pending verification"). Repair (local DB only):
  `docker exec ripple-local-pg17 psql -U postgres -d ripple_dev -c "UPDATE \"User\" SET \"emailVerified\" = true WHERE email LIKE '%@ripplelocal.test';"`
- Agent model keys are present in the worktree `.env.local`. Repo-root `.env.local` is PRODUCTION — read-only.

---

## 5. Still leftover — owner only

Nothing here is a build ticket unless the owner says go.

1. **Boosted-campaign freeze call.** Pre-existing. Reproduced, not fixed. `__tests__/api/batch-plan-confirm-door.test.ts:604` — `⛔ REPRODUCES: the now+1h fallback lands INSIDE the freeze window`. Rail is stamped from the campaign (`premiumRail` from `campaignBoostedById`). `BOOSTED_CHANGE_FREEZE_MS` is 3h in `lib/scheduling/destination.ts:428`. Ask: may the agent add rows to a boosted campaign at all? **Do not invent a fix. Freeze was not changed this pass.**
2. **Cutover / first V2 deploy.** Branch has never been pushed. First deploy ≠ cutover (`docs/V2-DEPLOY-RUNBOOK.md` §0.6 and §8). Set `V2_LIST_PRICING_LIVE_AT` in code only on launch day (`lib/pricing-legacy.ts:174`, still `null`). Ship the count-based trial worker to Railway **before** any marker write, or the 09:30 cron false-blasts the cohort.
3. **Safe Browsing** review in Search Console.
4. **TikTok audit** — ask Post-for-Me.
5. **Stripe portal** — verify it permits tier changes.
6. **Key rotation** — exposed OpenAI key and Discord bot token.

Boosted account linking (`docs/design/boosted-account-linking-plan.md`) is still design-only, waiting on the partner call.

---

## 6. Standing rules that must survive

- **Never push** `feat/ripple-v2-hyper-credits` or any `v2/*` branch. No PR. Local only.
- **The repo-root `.env.local` is PRODUCTION.** Read-only. The worktree's own `.env.local` is the safe local clone.
- **One full vitest run at a time.** Parallel agents gate with `tsc` + scoped tests; the orchestrator runs the single full suite at integration.
- **Redirect vitest output, never pipe it.** `Errors N` with zero failed tests still exits 1.
- **Verify every agent's gate claim.** A scoped green run is not a green gate.
- **UI changes need Playwright proof** — light and dark, 1440×900 and 390px, screenshots actually read back.
- **Never `pkill -f`** — kill by PID.
- Tailwind 3.4.19 here compiles `bg-[var(--x)]/NN` to **zero CSS, silently**. Use `color-mix(in srgb, var(--x) NN%, transparent)`.
- Known flake: `app/brand/balance/__tests__/page.test.tsx` under load. Re-run alone before believing it.

---

## 7. Git + gate (this file's tree)

- Epic: `.claude/worktrees/ripple-v2` @ `60c5c07c` · dirty: none tracked · untracked `LAUNCH-QA.md`, `scripts/refresh-local-db.sh`, `tmp/*`
- User checkout (do not move): `design/v2-visual-language` @ `0fc7dc69` · dirty visual-language CSS (Klein, not sky)
- Stale: `.claude/worktrees/v2-primary-blue` @ `d896e341` dirty — do not resume
- `~/.claude/bin/test-gate status`: `stale`. Proof of green is the run on `60c5c07c`: Design 744, TSC 0, VITEST 0 (35418)
- Prod: `origin/main` `9ea1ea12` (#1334). V2 is not there.

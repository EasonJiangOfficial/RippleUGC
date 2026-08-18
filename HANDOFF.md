# RippleUGC handoff — 2026-08-17

**Verdict: Primary blue is done on the V2 epic (`60c5c07c`). Fill `#3791E3`, day text `#0B62C4`. Design 744 passed. TSC 0. VITEST 0 (35418). No push. No cutover. Freeze not changed. Do not move the user checkout.**

## 1. Current task + state

### V2 epic — local only, gate green, do not push

Epic `feat/ripple-v2-hyper-credits` HEAD `60c5c07c` (`fix(v2): keep chip labels and editing pills readable on the sky blue`) in `.claude/worktrees/ripple-v2`. **No upstream.** 898 ahead of `origin/main`. Ship wt detached at `0728cfcd` (stale).

**Primary blue — DONE and verified this session.** Landed as two local commits on the epic (not a leftover `v2/primary-blue` branch):

| SHA | What |
|---|---|
| `7b1046a4` | Spend `#3791E3` as the sky fill; keep `#0B62C4` for day text |
| `60c5c07c` | Chip labels and editing pills stay readable on that fill |

Day tokens in `.claude/worktrees/ripple-v2/app/globals.css`: `--accent-fill: #3791E3` (:133), `--color-primary: #0B62C4` (:158), `--link: #0B62C4` (:111). Night keeps `#3791E3` fill and lifts text to `#7C96FF` (:284, :309). White-on-`#3791E3` is not used for small text.

**Gate on `60c5c07c` (verified):** Design **744** passed. **TSC 0.** **VITEST 0** (35418 passed).

Also landed after the 2026-08-17 testing pause (`d896e341`) — do not rebuild:

- `a7b89412` / `9e14a590` — org `editorsMayWorkOutside` (default true). Claim-only gate. In-flight jobs finish.
- `4467a2c5` / `d1841080` — research agent effort back to `high` (`worker/inspiration-ask.ts:477`).
- `178518b5` / `cf411781` — usable cutover **card** in `docs/V2-DEPLOY-RUNBOOK.md` §8. Docs only. **Do not run.**

Already in (do not re-open): Ripple agent + confirm door + proposal schedule; trial 5 videos (no date FLAG); sheet `creator_email`; Drive decoy; Discord fail-closed; Roadmap media; `/billing` `CREATOR_ROUTE_PREFIXES`; Stripe packs SET on Vercel; leftover tests.

**User: keep V2 off prod.** No `git push` of `feat/ripple-v2-hyper-credits` or `v2/*`. No cutover. No first V2 deploy until they say ship V2.

### Main — shipped to prod (`ripple-ugc`)

`origin/main` = `9ea1ea1238ca9294d3bc6119da5ed61844222ee3` = #1334 (Save must not wipe per-role visibility; Roadmap toggle un-crossed). Settings Features-card delete is still on prod via #1332 (`ce5f3bda`).

#1316 still **OPEN** (visual-language only): https://github.com/EasonJiangOfficial/RippleUGC/pull/1316

### Visual #21–26 — allowlist 0, local only

`design/v2-settings-compact` @ `71b73b6b` in `.claude/worktrees/v2-settings-compact`. **Clean.** Not on main. Do not merge/push unless asked.

### Prod env check — done 2026-08-16 (names + SET/MISSING only; no values)

Do not re-run unless vars change. Do not print values. Stripe packs SET on Vercel, missing on Railway (expected). `V2_LIST_PRICING_LIVE_AT` is a **code constant still `null`** (`.claude/worktrees/ripple-v2/lib/pricing-legacy.ts:174`). Cutover SQL is **not** applied.

## 2. Next steps

1. **Resume V2 only in** `.claude/worktrees/ripple-v2` @ `60c5c07c`. Leave untracked `tmp/`, `LAUNCH-QA.md`, `scripts/refresh-local-db.sh`. Do **not** resume `.claude/worktrees/v2-primary-blue` (stuck at `d896e341`, dirty, stale).
2. **Owner call — boosted-campaign freeze.** Not fixed. Reproduced in `.claude/worktrees/ripple-v2/__tests__/api/batch-plan-confirm-door.test.ts:604-622`. Adding rows to a boosted campaign stamps the rail from the campaign; the `now+1h` fallback lands inside the 3h freeze (`lib/scheduling/destination.ts:428`). Ask: may the agent add rows to a boosted campaign at all? Do not invent a fix.
3. **Owner-only leftovers (do not invent, do not run):**
   - Cutover / first V2 deploy — only when they say go. Card is `docs/V2-DEPLOY-RUNBOOK.md` §8. First deploy ≠ cutover. Never run `prisma/manual/20260814120000_v2_all_users_to_lite.sql` (downgrades paying PRO/MAX). Real cutover is `scripts/migrate-pre-v2-users-to-trial.ts` (dry-run default) + `scripts/send-v1-migration-emails.ts`. Merge `v2/legacy-cutover` **whole** or not at all. Ship the count-based trial worker to Railway **before** any marker write, or the 09:30 cron false-blasts the cohort.
   - Safe Browsing review in Search Console.
   - Ask Post-for-Me about the TikTok audit.
   - Verify the Stripe billing portal permits tier changes.
   - Rotate the exposed OpenAI key and Discord bot token.
4. **Do not merge/push/cutover V2** until the user says go. Do **not** set `V2_LIST_PRICING_LIVE_AT` until launch day.
5. **Do not move** user checkout `design/v2-visual-language` @ `0fc7dc69`. That tree still has Klein `#002FA7` in dirty `app/globals.css` — that is **not** the V2 primary-blue work. Visual compact stays local @ `71b73b6b`. Merge #1316 only if asked.
6. Non-V2 green on main → prod. Local gate after forward-merge: `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit` then `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run` (full, foreground, bare). **Never `--auto`.** Canonical Vercel: `ripple-ugc`.

## 3. Open concerns / blockers

**Waiting on user:** (1) ship V2 — they said no; (2) freeze call; (3) cutover/deploy; (4) Safe Browsing / TikTok audit / Stripe portal / key rotation; (5) rulings #16–20; (6) merge #1316; (7) merge visual compact — they said no.

**Owner rulings still open (do not invent):**
- #16 ULTRA unmetered — `lib/credits/plans.ts:56-65`
- #17 Q14 timers — delivery owner-set 24h in `lib/editor/windows.ts:46-55`; claim window still proposed
- #18 trial edit cap=5 inferred — `lib/editor/trial-subsidy.ts:79-81`
- #19 legacy cohort landing
- #20 unlimited free revisions cost
- Boosted-campaign agent rows / freeze (new this session)

**Standing rulings (must survive):**
- Campaign owns Drive. Stamps from fulfilment `BOOSTED`. Folder “post normal on boosted” is dead.
- Un-boost: no campaign refund; freeze; second request no-ops; cannot strip admin partner handles.
- Partner-call gate **before** 50-credit debit. Trial = **5 videos**, not a date.
- View as individual creator → `/dashboard`. Do **not** merge `b719f90f`.
- Creators never see Team / Editors / VAs. Those are Team members only.
- Org dashboard widgets default ON. `editorsMayWorkOutside` default TRUE. Gate is claim-only.
- Canonical Vercel `ripple-ugc`. GitHub Actions test off. Local gate after forward-merge. Never rebase published branches. Never force-push. Never `--auto`.
- Codex/Sol reviews off until ~2026-08-19. `SHIP_AGENT=0`. `CODEX_STOP_REVIEW=0`.

**Hard rules from `HANDOFF-V2.md`:** never push V2; never write prod DB; never `git add -A`; never `pkill -f`; `prisma/schema.prisma` needs explicit auth + three-file migration guard.

## 4. Key paths

- V2 epic: `.claude/worktrees/ripple-v2` @ `60c5c07c`
- Primary blue tokens: `.claude/worktrees/ripple-v2/app/globals.css` (:111, :133, :158, :284, :309)
- Design guard: `.claude/worktrees/ripple-v2/__tests__/design/palette-contrast.test.ts`
- Freeze repro: `.claude/worktrees/ripple-v2/__tests__/api/batch-plan-confirm-door.test.ts:604`
- Cutover card: `.claude/worktrees/ripple-v2/docs/V2-DEPLOY-RUNBOOK.md` §8
- Outside-work gate: `.claude/worktrees/ripple-v2/lib/editor/outside-work.ts`
- Testing notes: `HANDOFF-V2-TESTING.md` (this date)
- Older notes: `HANDOFF-V2.md` (2026-08-15; SHAs there are stale)
- Do not commit: `next-env.d.ts`, `.agents/`, `AGENTS.md`, `AWSCLIV2.pkg`, `scripts/zz-*.ts`, root `zz-*.ts`, `tmp/`, `HANDOFF*.md`, `SESSION-CONTEXT.md`

## 5. Git + gate state

- **User checkout (do not move):** `design/v2-visual-language` @ `0fc7dc696b8b688c3f12963be4dbcc0543b1e0d3`
- **Dirty (user checkout):** `M` `HANDOFF.md` `app/globals.css` `app/review/harness/design-language/DesignLanguageClient.tsx` `docs/design/ripple-v2-visual-spec.md` `next-env.d.ts` `tailwind.config.ts`; `D` two logo PNGs + `public/og-image.png`; many `??` probes/tmp/docs (leave untracked). Those CSS edits are visual-language Klein, **not** V2 sky blue.
- **Epic wt dirty:** none tracked; untracked `LAUNCH-QA.md`, `scripts/refresh-local-db.sh`, `tmp/*`
- **`v2/primary-blue` wt:** stale @ `d896e341`, dirty CSS — do not resume
- **Compact wt dirty:** none. HEAD `71b73b6b`
- **`~/.claude/bin/test-gate status`:** `stale` (exit 1). Not proof of green. Epic gate was on `60c5c07c`: Design 744, TSC 0, VITEST 0 (35418)
- **Prod:** `origin/main` `9ea1ea12` (#1334) on ripple-ugc. V2 is not there. Visual compact is not there

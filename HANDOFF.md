# RippleUGC — Handoff

> **Last updated:** 2026-07-27 (all parallel workstreams merged)
> **Repo:** `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC`
> **Remote:** `github.com/EasonJiangOfficial/RippleUGC`
> **Current `main`:** `d53f1ba3` (#1147)

Gate facts: existing handoff snapshot. User: parallel agents + auto-merge when green.

---

## 0. State right now

```
origin/main = d53f1ba3
working tree          HANDOFF.md dirty locally; otherwise clean of feature work
```

**Just shipped (this session):**
| PR | What |
|---|---|
| #1143 | Ask → OpenAI Responses (`gpt-4o-mini` + generative `web_search`) |
| #1144 | `setCreatorPopular` preserves manual niche |
| #1145 | Hardening #15 password-reset column split + #42 Drive import transaction |
| #1146 | Drop Creator accounts picker tab; Trending = getTrendingFeed selection |
| #1147 | Dead creator handles — N-confirm terminal state + scrape query filters |

**Open (do not merge):** #879 `feat/pay-native-posts-at-close` — maturity cutover risk.

**Deploy follow-ups (migrations — not applied from agent; `.env.local` is prod):**
1. `20260728000000_password_reset_code_split` — additive `passwordResetCode`/`passwordResetExpiry`
2. `20260728010000_public_creator_handle_dead_state` — additive handle-dead columns
   In-flight password-reset codes in the old column (≤15m at deploy) need a fresh request.

Stale worktrees under `.claude/worktrees/` — safe to prune after confirming branches merged.

---

## 1. Hard constraints

**`.env.local` = PRODUCTION.** SELECT only. Never migrate/seed/`db push` from agent.

**RapidAPI costs money.** Bounded probes; mock providers in tests.

**Merge gate (no CI on PRs):** forward-merge `origin/main` → tsc (5120 heap) → full bare vitest → `gh pr checks --watch --fail-fast` → `gh pr merge --squash --delete-branch`. **NEVER `--auto`.** No ChatGPT/Codex review for now.

**UI:** harness captures required; never commit PNGs.

**Do not commit:** `.gitignore`, `next-env.d.ts`, `docs/superpowers/`, `AGENTS.md`, `.agents/`, `skills-lock.json`, `AWSCLIV2.pkg`, `scripts/zz-*`, root `zz-*`/`tmp-*`, screenshots.

---

## 2. DONE — Ask OpenAI (#1143)

`worker/inspiration-ask.ts` uses OpenAI Responses. GENERATIVE gets `web_search`. Do **not** delete `CLAUDE_CODE_OAUTH_TOKEN` — portfolio still needs it.

---

## 3. DONE — picker + trending (#1146)

Creator accounts tab gone. Trending uses popular-creator selection; ranks by trendScore; keyset page 24. `PUBLIC_CREATOR_VIDEO` type untouched; `public_creator` filter left dead-but-harmless.

---

## 4. DONE — niche / dead handles / hardening

- Niche: `lib/inspiration/popular-creators.ts` keeps `popularNicheId` when set.
- Dead handles: `lib/inspiration/handle-dead-state.ts` — 3 confirms / 20h; restricted≠dead; wired into scrape selection via `handleDeadAt: null`.
- #15/#42: see #1145; apply migrations on deploy.

---

## 5. DO NOT MERGE PR #879

Maturity baseline path lacks cutover guard. Do not flip `PAYMENT_MODE`.

---

## 6. Optional backlog

- Codex config leave alone until ChatGPT sub returns.
- Optional `nik1talks` → `nik1vibez` merge (dedupe refuses AMBIGUOUS).
- Hardening #34 skipped (unreachable).

---

## 7. Commands

```bash
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
DOTENV_CONFIG_PATH=.env.local npx tsx -r dotenv/config <script>.ts
VISUAL_PORT=4291 npx tsx e2e/visual/capture.ts <slug>...
```

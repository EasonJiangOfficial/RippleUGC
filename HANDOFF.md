# RippleUGC — Claude Code Handoff

> **Last updated:** 2026-07-07  
> **Repo:** `/Users/easonjiang/Downloads/Dev Projects Local/RippleUGC`  
> **Remote:** `github.com/EasonJiangOfficial/RippleUGC`  
> **Current `main`:** `e13e7247` (merged PR #686)

This file is the **single source of truth** for Claude Code picking up development. Replace/update this file when major state changes.

---

## 1. Required agent behaviors (read first)

The owner wants Claude Code to operate as an **autonomous shipping fleet**, not a single-threaded coder.

### 1.1 Auto-merge and push (non-negotiable)

After a feature batch is complete and verified:

1. **Push** the branch: `git push -u origin HEAD`
2. **Open PR** via `gh pr create` with Summary + Test plan
3. **Poll CI** until the canonical Vercel check passes:
   - Project: **`ripple-ugc`** only (not `rugc-main`)
   - Command: `gh pr checks <number>`
4. **Squash-merge immediately** when green — **do not ask the user for approval**
   - `gh pr merge --squash --delete-branch`
   - Or `gh pr merge --auto --squash` if checks still pending
5. Ignore non-blocking third-party check failures unless GitHub branch protection blocks merge

This policy is also in `CLAUDE.md` under "PR merge policy (agents)".

### 1.2 Multi-agent development pipeline (every feature)

For **every** non-trivial change, run a **team of sub-agents** in this order:

```
Implement → Test Author (edge cases) → Test Runner → Stress Tester
    → Debug agent (fix failures) → Codex agent (review) → fix → re-test → merge
```

**Test Author agent** responsibilities:
- Write **extensive** unit, API integration, and component tests
- Enumerate **every edge case**: null inputs, race conditions, concurrent requests, auth boundaries, plan-gate bypass attempts, expired tokens, partial DB failures, idempotency, retry storms, timezone/DST, cap limits, duplicate webhooks, stale job IDs, etc.
- Add tests **before or alongside** implementation (TDD when possible)
- Target: `__tests__/`, `lib/**/__tests__/`, `app/api/**/__tests__/`

**Test Runner agent:** `npm test`, `npm run build`, `npm run lint`, relevant E2E

**Stress Tester agent:** `stress/concurrent-scheduling.ts`, `stress/rate-limit-test.ts`, `stress/*.yml` — thresholds in `stress/README.md`

**Debug agent:** Fix all failures; root-cause; re-run until green

**Codex agent:** Second-pass review via `codex-rescue` or Codex CLI; **do not merge** until Codex-critical issues resolved

**Loop until green:** Implement → test → stress → debug → Codex → fix → re-test → merge.

### 1.3 Planning before large work

- Multi-plan skill: `~/.codex/skills/claude-command-multi-plan/SKILL.md`
- Save plans under `.claude/plan/<feature>.md`
- Use **code-review-graph MCP** before Grep/Read for exploration

---

## 2. Project snapshot (where Cursor left off)

### 2.1 Recently merged (on `main`)

| PR | What shipped |
|----|--------------|
| **#685** | Creator onboarding gating: `focusMode` hub, locked nav hidden, Inspiration above Post Planner, Ultra promos paid-only |
| **#686** | Community/brand roadmaps during onboarding; manual planner always unlocked; Supabase RLS v4 for 13 tables |

### 2.2 Uncommitted local work

| Path | Status |
|------|--------|
| `scripts/scrape-viral-reel-playbook.ts` | New scraper |
| `docs/inspo/viral-reel-playbook.md` | 34/34 IG transcripts + structure analysis |
| `docs/inspo/viral-reel-playbook.json` | Raw data |
| `.gitignore` | Modified |

### 2.3 Known test debt

- ~109 pre-existing Vitest failures in pay-cycle roster tests
- Run targeted tests for touched areas; don't block on unrelated failures if CI passes

### 2.4 Production infra

- **Vercel:** Next.js (`ripple-ugc`)
- **Railway:** BullMQ worker — never import worker into Next.js
- **DB:** Supabase PostgreSQL + Prisma; RLS on all public tables (`docs/SECURITY.md`)
- **Migrations:** `prisma migrate deploy` on Vercel prod build + Railway release

---

## 3. Ultra managed tier — meeting workflow (July 11 pilot)

### 3.1 Meeting context (2026-07-06)

**Launch:** Saturday **July 11, 2026** — pilot (**Yaz + 2 students**).

| Topic | Decision |
|-------|----------|
| Editor dashboard | Live; tracks videos edited + time for bonuses |
| VA dashboard | Built; notify VAs of approved videos + post times |
| Scheduling | Auto post-approval; creator out of loop |
| Warm-up | Human VA ~5 min scroll before each post via VPN |
| Calendar | **Google Calendar invites** for warmup (meeting expectation) |
| Efficiency | Separate Chrome profiles per brand (SOP, not code) |
| VA capacity | 2–3 clients per 8hr shift |

### 3.2 End-to-end workflow

```mermaid
flowchart TD
  A[Creator applies] --> B[Admin approves plan=ULTRA]
  B --> C[Script-drop cron: ultraScriptDroppedAt rows]
  C --> D[Creator films from script + reference]
  D --> E[Editor edits → Drive READY folder]
  E --> F[Drive watch → VA-timezone schedule]
  F --> G{Brand approval?}
  G -->|yes| H[handleApprovalDecision → SCHEDULED]
  G -->|no| I[Direct SCHEDULED]
  H --> J[BullMQ publish-post]
  I --> J
  J --> K[VA pre-warmup reminder]
  K --> L[VA scrolls ~5min via VPN]
  L --> M[Post live]
  M --> N[VA post-warmup reminder]
```

1. Creator applies → admin approves → `plan=ULTRA`
2. Daily script-drop cron → planner rows with `ultraScriptDroppedAt`
3. Creator films → editor edits → drops in Drive **ready** folder
4. Drive watch → VA-timezone schedule → BullMQ publish
5. VA gets pre-warmup reminder → scrolls ~5 min → post live → post-warmup reminder

### 3.2b Ultra key file paths

| Area | Paths |
|------|-------|
| Apply | `app/api/ultra/apply/route.ts`, `app/dashboard/ultra/page.tsx`, `components/ultra/*` |
| Admin | `app/api/admin/ultra/applications/*`, `app/api/admin/ultra/va-assignments/route.ts`, `app/admin/components/AdminUltraTab.tsx` |
| VA workspace | `app/va/layout.tsx`, `app/va/dashboard/page.tsx`, `lib/va/auth.ts`, `lib/va/session.ts` |
| VA invites | `app/api/va/invites/route.ts`, `app/api/va/invites/[token]/accept/route.ts` |
| Script drop | `lib/ultra/script-drop.ts`, `worker/ultra-script-drop.ts` |
| Scheduling | `lib/drive/schedule-time.ts`, `lib/drive/va-working-hours.ts` |
| Warmup | `lib/va/warmup-reminder.ts`, `lib/va/warmup-queue.ts`, `lib/warmup/entitlement.ts` |
| Approval | `lib/approval/gate.ts`, `lib/messaging/index.ts`, `app/api/posts/[id]/approve/route.ts` |
| Editor | `app/editor/*`, `lib/editor/analytics.ts`, `lib/editor/leader-overview.ts` |
| Workers | `worker/index.ts` (crons: `ultra-script-drop`, `va-warmup-queue`, `drive-watch`) |
| Schema | `prisma/schema.prisma` — `UltraApplication`, `VaAssignment`, `VaInvite`, `WarmupTask`, `WarmupEntitlement`, `ultraScriptDroppedAt` |

### 3.2c BullMQ queues relevant to Ultra

| Queue | Purpose |
|-------|---------|
| `publish-post` | Scheduled publishing |
| `va-warmup-reminder` | Per-post VA pre/post notifications |
| `post-reminder` | Creator email ~7min before go-live |
| `drive-watch` | Google Drive ready-folder polling (2min) |
| ~~`warmup-session`~~ | REMOVED 2026-07-12 — automated warmup bot deleted (owner decision: VAs do warmups). worker/warmup.ts + Dockerfile.warmup gone. |

### 3.3 Built vs gaps

**Ready:** apply/approve, VA assignment (3-cap), invites, script-drop, Drive raw/ready, VA scheduling (PT default), bot warmup disabled for Ultra, editor/VA dashboards, trend alerts, admin Ultra tab.

**P0 code gaps:**

| # | Gap | Fix |
|---|-----|-----|
| 1 | Brand-approve skips VA warmup reminders | Wire `scheduleVaWarmupRemindersForUltraPost` into `handleApprovalDecision()` (`lib/messaging/index.ts`) |
| 2 | No Google Calendar integration | Build ICS email or Calendar API for VA warmup events |
| 3 | `WarmupEntitlement` gates daily queue | Admin-grant for pilot or ULTRA bypass in `lib/va/warmup-queue.ts` |
| 4 | VA timezone not in DB | Add fields to `VaAssignment` + `/api/va/settings` |

**P1 ops (SOP, not code):** Chrome profiles per brand, VPN guidance, editor hiring rubric, pilot runbook.

Full spec: `docs/plans/ultra-managed-tier.md`

### 3.4 Pre-launch checklist (July 11)

1. Admin-approve 3 creators → ULTRA
2. Assign brands + inspiration sources + `dailyVideos`
3. Assign Yaz ↔ creators (`VaAssignment`)
4. Provision VA team seat + `WarmupEntitlement`
5. Connect socials + Drive (raw + ready)
6. Disable brand approval OR fix P0 #1
7. Smoke: script-drop → drive import → schedule → VA notify → publish

### 3.5 Don't conflate Ultra vs org staff

- **Ultra** = managed service for creators
- **Editor/VA team seats** = org roles via `BrandTeamMember` — never gate `/api/editor/*` or `/api/va/*` by creator plan

---

## 4. Viral reel playbook (content inspo)

| File | Contents |
|------|----------|
| `docs/inspo/viral-reel-playbook.md` | 34 reels, master format, why-funny |
| `docs/inspo/viral-reel-playbook.json` | Structured data |
| `scripts/scrape-viral-reel-playbook.ts` | Scraper (`--regen` rebuilds MD) |

**Formula:** "Would you rather date [ARCHETYPE]…" → secretly freaky academic baddie + product plug + absurd punchline.

---

## 5. Architecture quick reference

| Path | Purpose |
|------|---------|
| `app/api/` | REST handlers |
| `app/editor/`, `app/va/` | Staff workspaces |
| `app/dashboard/ultra/` | Ultra creator hub |
| `lib/` | Business logic |
| `worker/` | BullMQ (Railway only) |
| `prisma/` | Schema + migrations |
| `__tests__/`, `e2e/`, `stress/` | Tests |
| `docs/plans/` | Feature plans |
| `docs/hardening/FIX_TASKS.md` | Known bugs |

**Commands:** `npm run dev|build|lint|test|test:e2e|worker`

**Critical recent files:**
- `lib/creator/onboarding-roadmap-shared.ts` — `focusMode` gating
- `components/creator/CreatorWorkspaceHub.tsx`
- `components/layout/Sidebar.tsx`
- `lib/ultra/script-drop.ts`, `lib/va/warmup-reminder.ts`
- `lib/messaging/index.ts` — approval → schedule

### 5.1 Env vars (never commit `.env.local`)

| Var | Used by |
|-----|---------|
| `DATABASE_URL` / `DIRECT_URL` | Prisma (use DIRECT for migrations) |
| `REDIS_URL` | BullMQ |
| `NEXTAUTH_SECRET` / `NEXTAUTH_URL` | Auth |
| `STRIPE_*` / `STRIPE_ULTRA_PRICE_ID` / `STRIPE_WARMUP_PRICE_ID` | Billing |
| `GROQ_API_KEY` | Whisper transcription |
| `RAPIDAPI_KEY` | Instagram scrape |
| `REFERRAL_PROGRAM_ENABLED` | Referral (set in Vercel prod) |
| `WARMUP_FEATURE_ENABLED` | Bot warmup (default off) |

### 5.2 Reference docs

| Doc | When to read |
|-----|--------------|
| `docs/plans/ultra-managed-tier.md` | Ultra/VA work |
| `docs/plans/warmup-va-economics.md` | Warmup pricing/ops |
| `docs/SECURITY.md` | RLS, new tables |
| `docs/TESTING.md` | Test tiers |
| `docs/RUNBOOK.md` | Deploys, migrations |
| `docs/hardening/FIX_TASKS.md` | Known prod bugs (HIGH: drive-batch, driveFileId dedup) |
| `docs/maps/plan-gating.md` | Tier gates |
| `docs/inspo/viral-reel-playbook.md` | UGC scripts |

---

## 6. Outstanding backlog

### Already shipped (don't rebuild)

Editor/VA WorkspaceShell (#184), notifications (#178), admin impersonation, staff org parity (#179), refresh Phase 2–3, footage workflow, editor/VA trend alerts (#680), master campaign inspiration sync, join campaign search, partial publish guard, Instagram reconnect banner, onboarding gating (#685–#686).

### Likely still open

| Item | Where |
|------|-------|
| Ultra P0 gaps (§3.3) | This file |
| Google Calendar for VA warmup | New feature |
| Editor/VA analytics parity + planner rows in app | PlannerViewerBoard unmounted |
| Hardening fixes | `docs/hardening/FIX_TASKS.md` |
| Community phases | `docs/plans/community-feature.md` |
| Referral polish | `docs/plans/referral-system.md` |
| Stripe Connect | `docs/plans/stripe-connect-payouts.md` |

**Owner-blocked:** Rewardful, some product decisions.

---

## 7. Testing standards

See `docs/TESTING.md`. Before merge: new tests with edge cases, `npm run build` green, stress tests if API/scheduling changed.

Always test: auth roles, plan gates, concurrency, timezones, caps, ULTRA-specific paths.

**Edge case checklist (Test Author must cover):**
- Unauthenticated / wrong role / impersonation
- FREE / PRO / MAX / ULTRA / ADMIN / in-trial / expired trial
- Double-submit, parallel PATCH, stale `publishJobId` (see FIX_TASKS.md)
- VA 3-creator cap, plan post limits, `WarmupEntitlement` inactive
- Stripe webhook replay, Drive token expiry, cron idempotency
- ULTRA: bot warmup blocked, script-drop deficit, raw vs ready folder
- Brand-approve vs direct-schedule VA notify divergence (P0 #1)
- Timezone/DST in `getNextScheduleTimeForVA`

---

## 8. Watch-outs

1. Never import worker into Next.js
2. Encrypt OAuth via `lib/encrypt.ts`
3. New tables → RLS migration (v4 pattern)
4. Editor/VA = MONEY-FREE dashboards
5. Webhook must preserve `plan=ULTRA`
6. GateGuard: `ECC_GATEGUARD=off` for repair scripts

---

## 9. Next session start

1. `git pull origin main`
2. Read this file + `CLAUDE.md`
3. Check uncommitted playbook files
4. Ask owner priority: Ultra P0 vs commit playbook vs other
5. Run multi-agent pipeline on every change
6. Auto-merge when CI green

---

*End of handoff.*

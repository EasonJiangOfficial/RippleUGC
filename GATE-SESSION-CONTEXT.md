# Context for the gate / prepush / Codex session

Written 2026-08-10 ~18:15 PDT by the session doing the V2 feature work. You own the
**gate**: local tests, the prepush hook, and Codex review. I own the feature branches.

**Do not commit this file.**

---

## 1. Where the work is

| | |
|---|---|
| Branch | `feat/ripple-v2-hyper-credits` — the V2 epic |
| Worktree | `.claude/worktrees/ripple-v2` (**not** the repo root) |
| HEAD | `5d5def9a` |
| Ahead of `origin/main` | 227 commits, **0 pushed** |
| Today's work | `0cd0a654..HEAD` — 26 commits, 111 files, +11,666 / −3,254 |

⛔ **This branch must NEVER be pushed** until the whole spec is built. No PR. Local only.
Never commit or push to `main`. Never rebase a published branch. Never force-push.

The repo ROOT worktree is on `design/v2-visual-language` @ `ccdb30e7` — **stale, nobody
works there.** See §3 before you believe any `tsc` output from it.

---

## 2. The gate

```bash
cd "/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/ripple-v2"
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
```

**Last run by me, on `5d5def9a`:** `tsc` exit 0 · **31,463 passed, 22 skipped, 0 failed**
(2,318 files, ~97 s).

Rules that are not negotiable, each learned the hard way:
- **FULL suite, never a scoped glob.** Scoped runs merged red twice (#721, #728).
- **Bare** — no `| tail`, no `| grep`, no `|| true`. Foreground.
- **No dev server running while the suite runs.** It produces false reds.
- `--no-experimental-webstorage` is required on this machine (Node 26 vs jsdom).
- A green suite with **`Errors 1 error`** and zero failed tests still exits 1 — that's the
  teardown class from #745. Read the `Errors` line, not just the exit code.
- **Never `vitest --root <other worktree>`.** Source guards resolve from `process.cwd()`,
  so a cross-worktree run fabricates ~26 failures. Actually `cd`.
- The suite flakes under load. Re-run once before believing a red.

---

## 3. ⚠️ THE PRISMA TRAP — read before you diagnose any tsc error

The repo root **is** the main worktree, so `node_modules/.prisma/client` serves whatever
branch the root has checked out. Worktrees resolve up to it. **V2 and main have divergent
schemas** — V2 deleted `autoWarmup`/`vaWarmupTask` and added `Plan.LITE`; main has the
opposite. One shared client cannot satisfy both.

**Right now the client is generated from V2's schema**, deliberately, so the dev server
works. Consequence: a `tsc` run from the REPO ROOT shows ~21 errors like
`'autoWarmup' does not exist in type 'ConnectedAccountSelect'` and
`Property 'vaWarmupTask' does not exist`. **Those are an artifact, not a regression.**
The V2 worktree is clean.

The `enforce-tests.sh` stop hook runs in the ROOT and therefore fails on every turn with
exactly that list. Expected. Ignore it, or flip the client:

```bash
# root client -> main's schema (root tsc green, V2 app broken at runtime)
npx prisma generate
# root client -> V2's schema (V2 correct, root tsc red)  <-- current state
npx prisma generate --schema .claude/worktrees/ripple-v2/prisma/schema.prisma
```

⛔ **Do NOT give a worktree its own `node_modules`.** I tried twice today. Generating from
inside a worktree writes only `@prisma/client` (which re-exports from `.prisma/client`) and
makes resolution *worse* — 1005 errors instead of 590. Copying both directories in (117 MB)
fixes tsc in both trees and then **breaks the dev server**: a `node_modules` in the worktree
stops Next walking up to find `next/package.json`. Symlinking all 1,021 root packages does
not rescue it either. Fully reverted; don't repeat it.

**Also:** errors in `.next/dev/types/**` mean the dev server was compiling while the tree
changed. `rm -rf .next`. Don't debug them.

---

## 4. Dev server

Running on **http://localhost:3000**, serving the `ripple-v2` worktree, on **webpack**:

```bash
cd .claude/worktrees/ripple-v2 && npx next dev --webpack -p 3000
```

**Turbopack does not work from a worktree** — it infers the worktree as its own root and
refuses to reach the repo's `node_modules`, erroring with *"inferred your workspace root,
but it may not be correct"*. Use `--webpack`.

Login: `easonjiang.business@gmail.com` / `RippleLocal!2026` (local clone only; 2FA is off
locally via `TWO_FACTOR_ENABLED="false"`).

⛔ **Never `pkill -f`.** An agent did that today, matched more than it meant to, and killed
the owner's dev server. Kill by PID only. `timeout` does not exist on macOS.

If you must run the full suite, **stop the server first** and restart it after — the owner
is actively testing against it.

---

## 5. Codex reviews IN FLIGHT — collect these

I launched four, scoped `0cd0a654..HEAD`, all **review-only** (no edits, no commits).
Model is whatever `~/.codex/config.toml` pins (`gpt-5.6-sol` @ `xhigh`).

| Job | Area |
|---|---|
| `task-msnynzy4-3zz8gw` | credits, charging, publish routing, approval |
| `task-msnyodu1-8pauah` | LITE migration SQL, approval seams, Sidebar |
| `task-msnyp4po-9a7687` | editor batch-assign, review links, S3 copy, Discord script |
| `task-msnypdfp-r6mopf` | UI correctness — FileList, z-index, React, a11y |

```bash
P=~/.claude/plugins/cache/openai-codex/codex/1.0.6
node "$P/scripts/codex-companion.mjs" status
node "$P/scripts/codex-companion.mjs" result <task-id>
```
Logs: `~/.claude/plugins/data/codex-openai-codex/state/ripple-v2-*/jobs/<task-id>.log`

**Nothing else today has had cross-family review.** There is **no `Stop` hook configured**
(only `UserPromptSubmit`, `PreCompact`, `SessionStart`), so the Codex gate never fired.

**Three things I specifically want Codex to disagree with me about:**
1. **Add-row key.** I loosened a double-click guard (added the resolved timestamp to the
   in-flight key) so back-to-back adds work. That's a trade — did I weaken real protection?
2. **`z-[200]` on `SelectContent`.** Clears the slide-out's `z-[101]`; I asserted rather
   than proved it doesn't now sit above something it shouldn't.
3. **LITE migration exclusion rule.** I decided "all users" means "everyone not already
   paying". Wrong either way is a billing incident.

---

## 6. Why cross-family review matters here — three tests passed against broken code

This is the concrete reason the owner asked for Codex, and it should shape how you weigh
"the suite is green":

- The **FileList** regression test I wrote passed against the reverted (broken) component,
  because jsdom flushes React's updater before the handler's `value` reset. Replaced with a
  source guard that provably fails on revert.
- Two **composer guards** asserted strings in a file the code had moved out of, so they
  were green on a component that no longer contained the mechanism.
- The **advanced-settings** guard went red only because I happened to run the full suite —
  it had been silently pointing at the wrong file after an extraction.

**Verify a new test fails against the old code before trusting it.** Several agents
reported "tsc clean / tests pass" while the shared Prisma client was pointed at the wrong
schema, which makes a green `tsc` meaningless.

---

## 7. What landed today (all merged into the V2 branch, gate green)

Uploads · batch clip→editor assignment · batch posting (upload N finished videos and
schedule them) · Post/Plan two-card fork with one-or-batch on both · platforms opt-out ·
Add row back-to-back · UGC Deals rename · deal dropdown · YouTube title = whole caption ·
notes privacy · reminder calendar + tomorrow default · reminders on dashboard · Discord
command registration script · LITE migration + sidebar upgrade · earnings flow (replaced
the slider calculator) · approval hold + per-video review links in batch post · per-video
UGC Deal in both batch flows · phase pill colours · research agent effort → `low`.

**Four bugs worth knowing, because each was mis-diagnosed first:**
- **Uploads**: `addFiles` read the input's LIVE `FileList` inside a deferred `setItems`
  updater while `onChange` reset `e.target.value = ""` on the next line, emptying that same
  object. No error, no request, nothing in the log.
- **UGC Deal dropdown**: opened every time, painted *behind* the slide-out (`z-50` vs
  `z-[101]`). Radix sets `pointer-events:none` on `<body>`, so hit-testing hid it.
- **Phase pills**: `PHASE_PILL_STYLES` lived in `lib/`, which Tailwind doesn't scan — three
  of six pills had **never** rendered; the three that worked did so by coincidence.
- **Approval default**: `useState(true)` was dead code; the planner pre-creates the row and
  `POST /api/posts/draft` left the column NULL.

---

## 8. Open risks — not fixed

1. **Batch post can double-charge one video.** A network *throw* mid-`POST /api/posts`
   leaves it unknown whether the post was created; classified retryable, so an explicit
   retry could schedule and charge twice. Needs a server-side idempotency key.
2. **Charged-premium-but-lands-free (TOCTOU).** `enqueue.ts` charges at :199 and resolves
   the destination at :210, each re-deriving plan and sheet availability. If either flips
   between, routing returns the free queue *without throwing*, so the refund path never
   fires. Inferred from reading, not reproduced.
3. **Delivered edits don't attach to the planner row** — separate manual step, and if the
   row already has a video it silently no-ops and returns `ok: true` while the creator is
   out 4 credits.
4. **Editor timeouts are only enforced if the `housekeeping` worker runs.** Verify the
   Railway service that owns it is alive — a dead one means creators are charged and never
   refunded, silently.
5. **`S3_ENDPOINT` is unset locally**, so local uploads write to the **production** bucket.
   A `ripple-minio` container is running unused on 9100.
6. **Per-row accounts don't follow the per-row UGC Deal** — `POST /api/posts` scopes
   accounts to the user, not the campaign.
7. **LITE migration must be HELD BACK from the deploy.** The live code's `PLAN_LIMITS` has
   no `LITE` key and dereferences it unguarded on `GET /api/user/plan`, which the sidebar
   hits every page load. A LITE row served by the old build is a 500, not a degradation.
   Same treatment as `20260808170000_delete_in_app_warmup_product`; see
   `tmp/plans/V2-DEPLOY-RUNBOOK.md`.

---

## 9. Safety rules that bind you too

- `.env.local` at the **repo root** is the **PRODUCTION** database. Read-only. Never
  migrate, seed, or write. The **V2 worktree's** `.env.local` points at a local pg17 clone
  (`ripple_dev`, `localhost:5434`) — safe to write.
- **Never set `ALLOW_REAL_PUBLISH`.** This machine holds working credentials for **448 real
  social accounts**.
- No outbound provider calls (Discord, S3 writes to prod, OpenAI, RapidAPI are metered).
- Railway / AWS / Google Cloud are **read-only** for agents.
- Never `git add -A`. Never commit `next-env.d.ts`, `.env*`, `tmp/`, `HANDOFF.md`, this
  file, or screenshot PNGs.
- **Never use `git stash`** — `refs/stash` is shared across all ~80 worktrees and an agent
  lost work to that race today. Use a patch file + `git checkout --` + `git apply`.
- Do not override the commit author email.
- **Do NOT merge PR #879.** Do not flip `PAYMENT_MODE` (blocked on counsel).

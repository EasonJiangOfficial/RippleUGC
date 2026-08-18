# How the tooling actually works here — hooks, tests, Codex

Written 2026-08-10 by the session doing V2 feature work, for the session that owns the
gate. This is about the **machinery**, not the product. For the branch/feature state see
`GATE-SESSION-CONTEXT.md`.

Everything below was verified by reading config and by watching it behave today.

**Do not commit this file.**

---

## 1. Hooks — what is actually registered

Two config files matter, and they hold different things.

**`<repo>/.claude/settings.json`** — the ONLY project hook:
```json
{ "hooks": { "Stop": [{ "matcher": "",
  "hooks": [{ "type": "command",
              "command": "\"$CLAUDE_PROJECT_DIR/.claude/hooks/enforce-tests.sh\"",
              "timeout": 300 }] }] } }
```
`.claude/settings.local.json` is `{}`.

**`~/.claude/settings.json`** (user-global) registers `UserPromptSubmit`, `PreCompact`,
`SessionStart` — and **no `Stop`**. Also: `statusLine` → `~/.claude/statusline.mjs`,
`effortLevel`, `tui`, `theme`, `permissions`, `enabledPlugins`.

**Consequence worth knowing:** the Codex plugin ships review commands, but there is **no
`Stop` hook wired to Codex anywhere**. The only Stop hook is the local test gate. So Codex
review never fires automatically — it has to be launched by hand. Nothing today got
cross-family review until it was asked for explicitly.

---

## 2. `enforce-tests.sh` — 139 lines, and its exact behaviour

Runs on **Stop**, timeout 300 s. In order:

1. Reads stdin JSON; if `.stop_hook_active == true` → `exit 0`. **This is the recursion
   guard** — the hook cannot trigger itself.
2. `SKIP_TEST_HOOK=1` in the environment → `exit 0`. That is the supported escape hatch.
3. `cd "$CLAUDE_PROJECT_DIR"` — **always the repo ROOT**, never a worktree. This matters
   enormously here (see §3).
4. Decides whether to run at all: any uncommitted `.ts|.tsx|.js|.jsx|.prisma`, else the
   files of the **last commit**. So it fires even on a clean tree if the previous commit
   touched code — which is why it runs on turns where nothing changed.
5. `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit`
   - filters out two known-bad files (`avatar-upload.test`, `pay-cycle-edge-cases.test`)
   - any remaining `error TS` → prints the first 20 and **`exit 2`** (blocks)
   - **tsc failing means vitest never runs.** A red tsc hides the test result entirely.
6. `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run`
   — full suite, then parses the `Tests N failed` summary line.

**Exit 2 is the blocking signal.** Its stderr is fed back as a user-visible message.

---

## 3. ⚠️ The hook checks a DIFFERENT tree than the work

`CLAUDE_PROJECT_DIR` is the repo root. The V2 work lives in
`.claude/worktrees/ripple-v2`. The root is on a **stale** branch
(`design/v2-visual-language` @ `ccdb30e7`) that nobody is working on.

Combine that with §4 and the hook reports failures that are **structurally guaranteed** and
have nothing to do with the work being done. Today it fired ~8 times with an identical
21-error list. It is not flaky and it is not lying — it is checking the wrong tree.

**Do not "fix" those errors.** Doing so would break the running app.

---

## 4. The Prisma client is a single global, and it decides who compiles

The repo root **is** a worktree, so `node_modules/.prisma/client` is shared by all ~80
worktrees. V2 and main have divergent schemas (V2 dropped `autoWarmup` / `vaWarmupTask`,
added `Plan.LITE`). **One client cannot satisfy both.**

```bash
npx prisma generate                                              # -> root branch's schema
npx prisma generate --schema <worktree>/prisma/schema.prisma     # -> that worktree's
```

Whichever you pick, the other tree's `tsc` goes red with ~21–590 phantom errors in files
nobody touched. Currently pinned to **V2**, because the dev server needs it at runtime.

⛔ **Per-worktree `node_modules` does not solve this.** Verified twice today:
- generating from inside a worktree writes only `@prisma/client` (which re-exports from
  `.prisma/client`) → resolution gets *worse*, 1005 errors instead of 590;
- copying both dirs in (~117 MB) fixes tsc in both trees **and breaks the dev server** —
  Next stops walking up and can't find `next/package.json`;
- symlinking all 1,021 root packages does not rescue it.
All reverted. Don't repeat it.

**Corollary that should worry you:** several agents today reported "tsc clean" while the
client was pointed at the wrong schema. A green `tsc` from a worktree is only meaningful if
you know which schema the client came from.

---

## 5. Running tests — the rules, and why each exists

```bash
cd .claude/worktrees/ripple-v2
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
```

- **Full suite only.** Scoped globs merged red twice (#721, #728) by missing suites that
  import the changed module.
- **Bare** — no `| tail`, no `| grep`, no `|| true`. Piping loses the exit code and the
  stop-gate records no proof.
- **Foreground.** Backgrounding it and waiting for a completion event stalls forever.
- **No dev server running.** It produces false reds. Stop it, run, restart.
- `--no-experimental-webstorage` is required on this machine (Node 26 vs jsdom).
- `--max-old-space-size=5120` on tsc only. vitest forks a worker pool; a 5 GB ceiling
  *per worker* would exhaust the machine.
- **`Errors 1 error` + zero failed tests still exits 1** — a teardown/unhandled-rejection
  class (#745). Read the `Errors` line, not just the exit code.
- **Never `vitest --root <other worktree>`.** Source guards resolve from `process.cwd()`,
  so a cross-worktree run fabricates ~26 failures. Actually `cd`.
- The suite flakes under load — re-run once before believing a red.

Current shape: **~2,320 files, ~31,460 tests, ~75–97 s.** (CI figures of ~13 min are stale;
GitHub Actions is `workflow_dispatch:` only since 2026-07-25.)

---

## 6. Codex — how it is actually invoked

Plugin `codex@openai-codex` v1.0.6, enabled. Auth is ChatGPT, not an API key.

**Model/effort come from `~/.codex/config.toml`:**
```toml
model = "gpt-5.6-sol"
model_reasoning_effort = "xhigh"
```
Leave `--model` / `--effort` unset unless explicitly asked; they default to the above.

### Which commands the model can invoke
| Command | Model-invocable? |
|---|---|
| `/codex:rescue` | **yes** |
| `/codex:setup` | **yes** |
| `/codex:review`, `/codex:adversarial-review`, `/codex:status`, `/codex:result`, `/codex:cancel`, `/codex:transfer` | **no** — `disable-model-invocation: true`, user-typed only |

So the only path an agent can take is `codex:codex-rescue` (an agent type with **Bash
only**), which forwards to:
```
node "$CLAUDE_PLUGIN_ROOT/scripts/codex-companion.mjs" task "<prompt>"
```
Companion subcommands: `task`, `status`, `result`, `cancel`, `setup`, `review`,
`adversarial-review`.

### The limitation that will bite you
**`codex:codex-rescue` is a pure forwarder.** Its own contract says: *"invoke `task` once
and return that stdout unchanged"*, and forbids it from calling `status` or `result`. Codex
tasks run in the background, so the subagent returns a **job ID and nothing else** — one of
mine came back saying it was "not permitted to poll". **The orchestrator must collect the
results itself:**

```bash
P=~/.claude/plugins/cache/openai-codex/codex/1.0.6
node "$P/scripts/codex-companion.mjs" status              # all jobs
node "$P/scripts/codex-companion.mjs" status <task-id>    # one, with live progress
node "$P/scripts/codex-companion.mjs" result <task-id>    # the findings
```
Logs: `~/.claude/plugins/data/codex-openai-codex/state/<repo>-<hash>/jobs/<task-id>.log`
Each job also prints `codex resume <session-uuid>` to continue it in the Codex CLI.

### Other flags
`--write` makes it write-capable — the runtime skill says **default to `--write`** unless
the request is review-only. For reviews, say review-only explicitly in the prompt; the
subagent strips `--background`/`--wait` before forwarding.

### Jobs I launched today (may still be running)
| Job | Scope, all `0cd0a654..HEAD`, review-only |
|---|---|
| `task-msnynzy4-3zz8gw` | credits, charging, publish routing, approval |
| `task-msnyodu1-8pauah` | LITE migration SQL, approval seams, Sidebar |
| `task-msnyp4po-9a7687` | editor batch-assign, review links, S3 copy, Discord script |
| `task-msnypdfp-r6mopf` | UI correctness — FileList, z-index, React, a11y |

A prior session's note says the Codex stop-gate was once disabled for firing on everything
and returning **~3.5 % signal**. If you re-wire it, scope it to pre-merge diffs on
high-risk paths rather than every stop.

---

## 7. Why a green suite is not proof — three cases from today

Concrete, not theoretical. Each passed CI-style checks while the code was broken:

1. **The FileList regression test I wrote passed against the broken component.** jsdom
   flushes React's state updater *before* the handler's `e.target.value = ""`, so the one
   ordering that mattered could not be reproduced. Replaced with a source guard, verified
   failing on revert.
2. **Two composer guards asserted strings in a file the code had moved out of** — green on
   a component that no longer contained the mechanism at all.
3. **The `advanced-settings` guard** had been silently pointing at the wrong file after an
   extraction; only a *full* run surfaced it.

Practical rules that follow:
- **Verify a new test fails against the old code.** Save a patch, `git checkout --` the
  file, run, restore. (**Not `git stash`** — see §8.)
- jsdom cannot see paint, z-index, or live-`FileList` semantics. For those, a real browser
  or a source guard is the only honest option — and say which you used.
- A guard that names a file path is only as good as that path. Extractions silently
  de-fang them.

---

## 8. Environment hazards that cost real time today

- **Never `pkill -f`.** An agent used a pattern scoped to its own port and killed the
  owner's dev server as collateral. Kill by PID only. `timeout` does not exist on macOS.
- **Never `git stash`.** `refs/stash` is a SINGLE ref shared by every worktree of the repo.
  Two agents raced on it and one lost work; files also landed in the wrong worktrees. Use
  `git diff > patch` + `git checkout --` + `git apply`.
- **Turbopack cannot run from a worktree** — it infers the worktree as its own root and
  refuses to reach the repo's `node_modules` (*"inferred your workspace root, but it may
  not be correct"*). Use `npx next dev --webpack -p 3000`.
- **`.next/dev/types/**` tsc errors** mean the dev server was compiling while the tree
  changed. `rm -rf .next`. Don't debug them.
- **Never write `cd <path> && cmd`** as a compound — it defeats the `Bash(<prefix>:*)`
  allowlist and falls through to the permission classifier. Use `git -C <path>` or absolute
  paths.
- Two worktrees must never run mutating agents at once on the same files; ~80 worktrees
  exist and only the repo root has `node_modules`.

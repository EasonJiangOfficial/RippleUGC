# HANDOFF — let the Ripple agent set a planner phase on rows it adds

**Written 2026-08-17 at a pause, for another agent to finish.** The design work and the hard
safety analysis are DONE and committed to disk as uncommitted edits. What remains is tests,
screenshots, and the gate.

---

## 1. The ask

Owner asked whether the agent can *"add rows and assign them to campaigns you want and set
them to different statuses like filming, not started etc"*.

Answer at the time: campaigns **yes**, phase **no**. The tool took `refs`, `campaignName`,
`startDate`, `perDay` only, so every row landed at the default `NOT_STARTED`.

Owner then ruled, verbatim:

> **"allow it to move to posted or any status, maybe the creator posted it off platform or something"**

So **all six phases are allowed, `POSTED` included.** Do not narrow this back to four. The
owner gave the reason: the planner is the creator's board and must be able to reflect a post
that happened somewhere Ripple cannot see.

`CreativePhase` (already in `prisma/schema.prisma`, **no migration needed**):
`NOT_STARTED · FILMING · EDITING · FEEDBACK · ERROR · POSTED`

---

## 2. Where the work is

```
worktree : /Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/ripple-v2
branch   : v2/agent-row-phase   ← ALREADY CHECKED OUT
base     : 60c5c07c
state    : UNCOMMITTED. Nothing has been committed to the branch yet.
tsc      : EXIT 0 (verified at the pause)
```

Five files, +308 lines:

| File | What changed |
|---|---|
| `worker/inspiration-ask.ts` | `phase` added to the `propose_planner_rows` tool schema |
| `lib/inspiration/ask-proposal.ts` | `phase?: CreativePhase \| null` on the blob + `normalizeProposalPhase()` |
| `app/api/posts/batch-plan/route.ts` | The confirm door applies it — **and the POSTED safety** |
| `app/api/inspiration/ask/proposal/[id]/route.ts` | Phase passed to the card |
| `components/inspiration/AskProposalCard.tsx` | A "Stage" row so the creator sees it before confirming |

> ⚠️ The worktree is sitting on `v2/agent-row-phase`, **not** the epic. Do not
> `git checkout` away without stashing — the work is uncommitted.

---

## 3. ⛔ The hazard, and the decision already made

`creativePhase` is a **planner label**. Nothing in the publishing pipeline reads it. So a row
that merely *said* `POSTED` would still be an ordinary future-dated `SCHEDULED` row — and a
creator saying *"I already posted these myself"* would get Ripple **posting them again, to a
real audience.** This is the whole feature, not a footnote.

**Decision made: a `POSTED` proposal writes `status: PUBLISHED` on the row, in the same write.**

**Why `PUBLISHED` and not `CANCELLED`** — both are terminal in both transition maps and both
stop the publish, but `PUBLISHED` is the pairing **the schema itself documents**: *"The worker
auto-syncs `POSTED` when `status` flips to PUBLISHED or PARTIALLY_PUBLISHED"*. This path states
the same fact the worker would have stated, sourced from the creator instead of from a publish.
`CANCELLED` would render a "Cancelled" row wearing a "Posted" pill — two contradictory facts on
one row, to stop a publish `PUBLISHED` already stops.

Three independent things then hold, only the first designed for:
1. `canEnqueue` requires `status === "SCHEDULED"`; nothing can move `PUBLISHED` (both matrices empty).
2. `editableStatuses` is `["SCHEDULED","FAILED","PENDING_APPROVAL","REJECTED"]`, so a later PATCH cannot attach a video, accounts or a schedule — it 409s.
3. The worker's idempotent skip returns early on `PUBLISHED`.

**⚠️ Targetlessness is NOT protection.** A sweep claims
`status: { in: ["SCHEDULED","PENDING_APPROVAL"] }` and re-enqueues. Do not "simplify" this by
relying on the row having no targets.

**No payout is invented.** `lib/pay-cycle-service.ts` selects `PUBLISHED`/`PARTIALLY_PUBLISHED`
**and** requires `targets: { some: { publishedAt: {...} } }`. These rows are targetless, so they
match zero targets and earn zero. Checked because "mark it published" plus "money" in one
sentence deserves checking.

**`ERROR` is accepted as a pure label, `status` untouched.** Nothing was attempted, so strictly
it is not yet true — but no publish path reads `creativePhase`, so it costs nothing, and a
creator may be tracking a failure that happened off-platform. If the row later publishes for
real, the worker overwrites the phase from the actual outcome. That is correct self-healing.

**One phase per proposal, not per row.** "Add these as filming" is the real ask. Per-row was
not built and should not be built speculatively.

**Invalid/unknown phase clamps to `NOT_STARTED`,** it does not refuse the proposal — matching
how `perDay` is treated. Case-insensitive, because the model writes `"posted"` and `"Filming"`.

---

## 4. What is LEFT to do

### 4.0 ⛔ START HERE — there is ONE known red test, and it is expected

```
FAIL __tests__/design/fresh-planner-row-holds-approval.test.ts
     > fresh creator planner rows hold approval by default > batch-planned rows set it

AssertionError: expected '/** `POST /api/posts/batch-plan` …' to contain 'creativePhase: "NOT_STARTED"'
```

Full suite at the pause: **1 failed, 35,417 passed.** This is the only failure and it is caused
by the work on disk. Nothing else is broken.

**Why it fails:** it is a **source-text guard**, not a behavioural test. It greps
`app/api/posts/batch-plan/route.ts` for the literal string `creativePhase: "NOT_STARTED"`
(line 56 of the test). The phase work replaced that hardcoded literal with the phase carried on
the proposal, so the literal is gone and the grep misses.

**Do not "fix" it by pasting the literal back into the route** — that would defeat the feature.
The guard exists to pin a real invariant: *a fresh planner row defaults to `NOT_STARTED`, and
nothing writes a literal `false` over `creatorRequireApproval`.* That invariant is still true;
the code now expresses it through `normalizeProposalPhase()` (absent phase → `NOT_STARTED`).

**The correct fix is to update the guard to assert the invariant rather than the spelling** —
ideally behaviourally: a proposal with **no** phase produces a row with `creativePhase:
"NOT_STARTED"` and `creatorRequireApproval: true`. A behavioural assertion cannot rot the way a
string grep just did. If you keep it as a source guard, it must still fail loudly if the
default ever stops being `NOT_STARTED`.

The sibling assertions in that file (`creatorRequireApproval: true`, and "neither seam writes a
literal false") are untouched by this work and must stay green exactly as they are.

### 4.1 The rest

1. **Tests, red→green.** At minimum:
   - A `POSTED` proposal produces a row the publishing pipeline will not pick up — **assert the real mechanism (`status`), not the label.**
   - An invalid/garbage phase clamps to `NOT_STARTED` rather than refusing.
   - Absent phase still defaults to `NOT_STARTED` (no regression on every existing proposal).
   - Blobs already in Redis without the key still parse (the field is optional, not just nullable).
   - `ERROR` leaves `status` untouched and the row stays editable.
2. **Confirm the card copy.** The creator must see the stage **before** pressing confirm. A row
   silently landing as `POSTED` is worse than not supporting it.
3. **Screenshots** — the confirm card with a non-default phase, light AND dark, 1440×900 and
   390px. Read them back and judge them. UI that has not been looked at is unproven.
4. **Consider `manualPostUrls`.** `app/api/posts/[id]/route.ts` already has an off-platform
   "manual Posted" flow tied to a phase change. If the creator names a URL, capturing it beats a
   bare label. Optional — say why if you skip it.
5. **Gate, then merge** into `feat/ripple-v2-hyper-credits`.

---

## 5. Rules that must not be broken

- **Never push** this branch or the epic. No PR. Local only.
- **Do NOT edit `prisma/schema.prisma`.** The enum and column exist; this needs no migration. If you think it does, stop and report.
- **Do not touch the boosted freeze** (`lib/scheduling/destination.ts`) — separate open owner decision.
- **Gate command** (both must be clean):
  ```
  NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
  NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
  ```
- **Redirect vitest output to a file, never pipe it** — a pipe reports `tail`'s exit code and hides failures. `Errors N` with zero failed tests still exits 1.
- **One full vitest run at a time.** Scoped runs while building; one full run at integration.
- A scoped green run is **not** a green gate. 22 failures reached HEAD this session exactly that way — the route's own test file sat outside the scope the author ran.
- Tailwind 3.4.19: `bg-[var(--x)]/NN` compiles to **zero CSS, silently**. Use `color-mix(in srgb, var(--x) NN%, transparent)`.
- Em dashes are banned in user-facing copy.
- Known flake: `app/brand/balance/__tests__/page.test.tsx` under load. Re-run alone before believing it.
- **Another session is also committing to this epic.** Read `git rev-parse HEAD` before assuming a base; HEAD moved twice today under a session that had reported the tree clean.

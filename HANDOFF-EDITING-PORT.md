# HANDOFF — V2 editing port, paused mid-integration

**Paused 2026-08-19 for a Claude Code restart.** Nothing is broken. Production is green and
untouched by this work: every branch below is **local and unpushed**.

```
origin/main   f3226aab
```

---

## 1. ⚠️ DO THIS FIRST, AFTER THE RESTART

`SHIP_AGENT=0` was set in `.claude/settings.local.json` under `env`. That single variable is
why ship-agent **never ran once** in this repo — it returns at the top of the launcher,
before any gate. It has been removed, but the old session had already inherited it.

**After restarting, confirm it is actually gone and that the hook fires:**

```bash
echo "SHIP_AGENT=${SHIP_AGENT:-<unset>}"        # must print <unset>
ls -la ~/.grok/ship/RippleUGC/                  # a <branch>.json appears once it runs
```

A manual invocation already proved it launches once the variable is clear:

```
{"systemMessage":"ship-agent → design/v2-visual-language (background)"}
```

If it is still set, check `.claude/settings.local.json` (a timestamped `.bak` sits beside it).

---

## 2. The four port branches, and why they are not shippable yet

All four are local, off `origin/main`, all typecheck, all have passing scoped tests.

| Branch | SHA | Contents |
|---|---|---|
| `prod/v2-editing-schema` | `88735e25` | 4 models + additive migration + 8 guard tests |
| `prod/v2-editing-api` | `7507839c` | `app/api/editing/**`, `lib/editing/**` (67 tests) |
| `prod/v2-editing-page` | `3fea2254` | `app/editing/**`, `components/editing/**` (39 tests) |
| `prod/v2-editing-nav` | `8a8e992f` | nav row gated on having an assigned editor (27 tests) |
| `prod/v2-editing-integrated` | `73a6de2f` | **incomplete** — the integrator was mid-flight |

**Zero V2 leakage.** No credits, balances, payouts, earnings, marketplace or LITE crossed.
The only V2 residue is creator-facing *copy* (finding 7 below). The migration was generated
with `prisma migrate diff`, not hand-written: four brand-new tables, no existing column
touched, written and **not applied**.

`EditorProfile` was deliberately not ported. It is a marketplace/application profile
(global-scope claiming, admin approval, portfolio answers, job digest), not part of the
editing loop, and nothing ported has an FK to it.

---

## 3. What an independent review found — the work that remains

The four units built in parallel against a **stubbed contract**, so they do not work
together. In severity order:

1. **CRITICAL — every send 400s.** The page and the API implement two different submit
   contracts. `components/editing/editing-api.ts` sends a shape the route's `safeParse`
   rejects, so the creator sees "Attach a reference video before sending this" for a
   reference video they already attached. Define the contract once and have both sides
   import it.
2. **HIGH — the editor side does not exist.** Every `EditRequest` is created `AVAILABLE`
   and stays there forever, so `GET /[id]/delivery` always 404s and the whole delivery half
   is unreachable. **The loop never closes, which is the entire feature.** Wire it into
   main's existing editor workspace (`app/editor/*`, `EditorAssignment`), not V2's
   marketplace: the owner's model is one ASSIGNED editor, not an open pool.
3. **HIGH — the idempotency key is truncated to 4 characters.** Unrelated submits collide;
   the second is silently dropped while the route reports success and the form clears.
4. **MEDIUM — add-to-planner bypasses the daily post cap.** Its attach branch turns a
   videoless draft into a quota-counting post without `canCreatePost` running.
5. **MEDIUM — View-as leaks.** The `/editing` guard resolves the acting creator, but the
   data API serves the impersonator's own requests, so a leader sees THEIR OWN editing
   requests inside a creator's account view.
6. **MEDIUM — cross-org notification.** The remake path resolves the editor unscoped, so a
   revision note can reach an editor in a different org. Same class of leak found earlier
   today in `resolveSendClipsAccess`.
7. **LOW — the copy describes a marketplace that does not exist.** "Open to the editor pool
   since {date}", "Cancelled: nobody claimed it". Main has one assigned editor.
8. **LOW — two docblocks claim a DB CHECK on `referenceVideoId` the migration never creates.**

**The bar for shipping:** an end-to-end test where a creator sends, an assigned editor
claims and delivers, and the creator sees the delivery. That cannot complete today.

**Where the integrator stopped:** mid-fix on a re-delivery change, where the editor test's
prisma mock lacked a model it had started calling. Its branch is `prod/v2-editing-integrated`
@ `73a6de2f` and should be treated as work-in-progress, not a base.

---

## 4. The reconciliation the owner asked for, not yet done

> *"if you actually built out editing stuff before without referencing v2, use mostly v2 and
> compare the same feature choose what to keep vs what to remove"*

Production already carries an editing loop built **yesterday, without reference to V2**, on
a different substrate. Verified: five of those files exist only on main, and `editedVideoId`
does not appear in V2's schema at all.

| Built yesterday (on main) | V2's equivalent |
|---|---|
| `ScheduledPost.editedVideoId` + `editorDeliveredAt` | `EditRequest` + assets + revisions |
| `components/posts/EditorDeliveryCard.tsx` | `AutoEditDeliveryFolders` |
| `components/posts/RawClipsArea.tsx` | V2's assets step |
| `components/settings/AutoEditingCard.tsx` | no V2 equivalent (invented) |
| `lib/editor/send-clips-copy.ts` | no V2 equivalent (invented) |

**Prefer V2's design as the base — but two things must survive regardless of substrate,
because they close live defects:**

- **`lib/posts/editor-hold.ts`** — stops raw footage auto-publishing to real accounts, and
  stops a delivered-but-unaccepted cut being bypassed.
- **The accept-delivery fix** in `app/api/posts/[id]/route.ts` — a video is acceptable when
  it is that post's own `editedVideoId`. Without it a creator can never adopt their editor's
  delivery at all.

Everything else needs a stated keep / remove / merge decision. **Two parallel systems doing
the same job is the failure mode to avoid.**

---

## 5. Standing rules (unchanged)

- ⛔ **NEVER merge, rebase or check out a V2 branch.** `feat/ripple-v2-hyper-credits` is
  ~900 commits ahead; merging drags all of unreleased V2 onto production. Recon is
  `git show feat/ripple-v2-hyper-credits:<path>` only.
- **No `LITE` plan on main.** Plan enum is FREE PRO MAX ULTRA ADMIN.
- **Credits, balances, payouts, earnings and marketplace stay off main.**
- ⛔ `ripple_dev` is the V2 database. The repo-root `.env.local` is **PRODUCTION**. Use
  `ripple_main` on `postgresql://postgres:ripplelocal@localhost:5434/ripple_main`, password
  `RippleLocal!2026`, `TWO_FACTOR_ENABLED=false`, Redis on **6380**.
  `fill()` does not trigger this login form's React `onChange` — use `pressSequentially`.
- Every agent worktree needs its own `npm ci` **and** `npx prisma generate`. Without them
  `npx tsc` resolves to the parent repo and reports a **false green**.
- Gate = `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit` then
  `NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run`,
  **redirected to a file, never piped** (a pipe reports `tail`'s exit code).
- One full suite at a time. Forward-merge `origin/main` before every gate.
- No em dashes in user-facing copy. Tailwind 3.4.19: `bg-[var(--x)]/NN` compiles to zero CSS
  silently — use `color-mix(in srgb, var(--x) NN%, transparent)`. `animate-spin` is banned.
- Never commit `tmp/**`, `LAUNCH-QA.md`, or `HANDOFF*.md`. Never `git add -A`.

---

## 6. Shipped to production in this session (all live)

Twenty PRs, `9ea1ea12 → f3226aab`, 266 files, ~15,250 insertions.

Editor dashboard · send clips on every surface · four owner nav bugs · editor assignment
cleanup on org removal · upload-clips fixes · recorded calls · owners+managers grouped
visibility · per-org collapsible nav · daily rundown cut to five sections · multi-seat
editors with org exclusivity · the five Grok findings · the e2e production-write guard ·
the raw-clips publish hold · the unaccepted-edit hold · the accept-delivery fix.

### Still open and owner-facing

- **A dual-seat editor question**: should they get an org switcher, or does the platform pool
  always lose? Left unchanged deliberately.
- **A 7-day ceiling**: the recovery sweep stops re-enqueueing a post more than 7 days past
  its slot, so a long-held post needs a manual reschedule. Pre-existing, now hit more often.
- **A brandless post**: the spec says "should not go live unless the brand has approved", but
  a creator's personal post has no brand. Recommended reading is that it needs only the
  creator's own approval. Not yet implemented.
- **Approval on by default** across every creation path (composer, planner, batch-plan, Drive
  import, agent confirm door, VA flows) — not built. ⚠️ It must NOT be a database default:
  the schema documents that `@default(true)` would retro-arm approval on every existing row.

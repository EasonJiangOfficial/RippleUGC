# RippleUGC — context handoff for a fresh harness

Written 2026-08-07. Read this top to bottom before touching anything. It is the state of the
work, not a tutorial. `CLAUDE.md` (repo root) is still authoritative for CI, merge policy and
build-heap rules — this file does not restate it, it points at what's live right now.

**Do not commit this file.**

---

## 1. What this project is

RippleUGC — a Next.js (App Router) + Prisma + Postgres platform for UGC creator campaigns:
creators connect social accounts, brands run campaigns, posts get scheduled and auto-published,
money moves through an escrow/payout layer (Wise + PayPal).

Two runtimes, and they are **separate deployments**:

- **The Next app** → Vercel, project `ripple-ugc` (canonical; `rugc-main` is deleted).
- **`worker/`** → Railway, three services, started with `npx tsx worker/start.ts`. **Never import
  worker code into the Next app.** There is exactly ONE sanctioned crossing and it is pinned by
  `__tests__/architecture-invariants.test.ts` — read that file's docblock before adding another.

OAuth tokens are AES-256-GCM encrypted. Always go through `lib/encrypt.ts`; nothing else may
touch `createCipheriv`/`aes-256-gcm` (also pinned by that same guard).

---

## 2. Hard safety rules — these are not negotiable

**Environment**
- `.env.local` **in the repo root points at the PRODUCTION database.** Treat it as read-only.
  Never migrate, seed, or write. Never commit any env file. Never print secrets or full signed URLs.
- The V2 worktree `.claude/worktrees/ripple-v2/.env.local` points at a **LOCAL pg17 clone**
  (`ripple_dev`, `localhost:5434`, Redis on `6380`). That one is safe to migrate/seed/write.
- Worktrees must **never** receive the production `.env.local`.
- Local dev holds working credentials for **447 real social accounts**. `ALLOW_REAL_PUBLISH` is
  the kill switch and defaults to blocked outside production — proven by behaviour in
  `lib/__tests__/publish-kill-switch-behaviour.test.ts`, not just by source grep.
- **Never trigger real payouts, transfers, publishes, or provider calls.** RapidAPI / OpenAI /
  Groq are metered — small bounded probes only.
- Railway, AWS and Google Cloud are **read-only** for agents.
- A live API key and the owner's real production password have both appeared in past screenshots.
  Treat as compromised; never use either.

**Git**
- **The V2 branch must NEVER be pushed until the whole spec is built.** No PR. Local only.
- Never commit or push directly to `main`. Never rebase a published branch. Never force-push.
- **Never `gh pr merge --auto`** — this repo has no repo-level auto-merge, so `--auto` merges
  *immediately*. That is how #749 landed red.
- Never `git add -A`. Never commit `next-env.d.ts`.
- Do not commit: `.gitignore`, `next-env.d.ts`, `docs/superpowers/`, `AGENTS.md`, `.agents/`,
  `skills-lock.json`, `AWSCLIV2.pkg`, `scripts/zz-*.ts`, root `zz-*.ts` / `tmp-*.ts`, `HANDOFF.md`,
  this file, screenshot PNGs.
- Do **not** override the commit author email.

**Process**
- Never use `pkill -f` — kill by PID only. `timeout` does not exist on macOS.
- Never write a raw NUL byte into source (it has happened; see task #74).
- Classifier permission denials must not be worked around.
- Never run two mutating agents in one worktree.
- Every `Agent` dispatch passes an explicit `model`. Omitting it silently inherits the session model.

---

## 3. The gate — mandatory, and it is local

GitHub Actions is **off for PRs** (owner: *"For GitHub Actions stop using it. I'm not paying for
it"*, 2026-07-25). There is no branch protection on `main`. The gate moved to your machine.

```
# 1. FORWARD-MERGE origin/main into the branch FIRST. Not optional.
#    CI used to test the synthetic merge commit; a local run tests only your branch.
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
```

- Full suite, **never** a scoped glob (scoped runs merged red twice: #721, #728).
- **Bare** — no `| tail`, no `| grep`, no `|| true`. Foreground, never backgrounded.
- ~65 seconds locally. "It's a small change" is not an exemption.
- **No dev server running while the suite runs.** That combination has produced a false red and
  killed the dev server mid-compile twice, gutting `.next` badly enough to 404 an auth route.
- A green suite with `Errors 1 error` and zero failed tests still exits 1 — that's the teardown
  class fixed in #745. Read the `Errors` line.
- The suite flakes under load. Re-run once before believing a red.
- `--no-experimental-webstorage` is required on this machine (Node 26 vs jsdom).
- **Never `vitest --root <other worktree>`** — source guards resolve from `process.cwd()`, so a
  cross-worktree `--root` run fabricates failures. Actually `cd`.
- Re-gate **fully between every merge**. Never batch merges.

Build heap: `npm run build` pins `NODE_OPTIONS=--max-old-space-size=6144`. Losing that took down
both deploy targets at once while looking like two unrelated problems. Guarded by
`__tests__/build-heap-config-guard.test.ts`. A Vercel build sitting on `Running TypeScript` past
~5 min is this bug, not a slow queue.

---

## 4. Where the work lives right now

| Tree | Branch | HEAD | State |
|---|---|---|---|
| repo root | `design/v2-visual-language` | `ccdb30e7` | design spec + execution plan, **pushed** |
| `.claude/worktrees/ripple-v2` | `feat/ripple-v2-hyper-credits` | `016630a9` | the V2 epic, **11 unpushed local commits**, clean tracked tree, suite green at HEAD |
| `.claude/worktrees/v2-credits` | `v2/credit-cycle-driver` | `c381be9e` | merged into ripple-v2 |
| `.claude/worktrees/v2-edit-ui` | `v2/edit-request-ui` | `9a3f064e` | merged into ripple-v2 |
| `.claude/worktrees/v2-editor-core` | `v2/editor-marketplace-ui` | `6b94114b` | merged into ripple-v2 |
| `.claude/worktrees/v2-scheduling` | `v2/sheet-handoff-editor-pay` | `075acb3b` | merged into ripple-v2 |

The 11 unpushed commits on `feat/ripple-v2-hyper-credits`, newest first:

```
016630a9 test(publish): prove the kill switch by BEHAVIOUR, not by reading the source
22018e21 test(scrape): pin that every Looter2 caller uses the lossless JSON transform
00a541c3 fix(marketplace): the planner bug again — one bad avatar failed the whole directory
7785a9b9 test(publish): make the "no third publish edge" guard actually able to fail
e134a6b7 fix(planner): one unresolvable thumbnail no longer 500s the whole planner
96aabecf test(arch): pin the two CLAUDE.md "Watch Out" invariants that nothing enforced
81fe96ce fix(org): the last live animate-spin, and a guard so the ban is enforced
9d42d02f fix(tailwind): safelist the editor-queue swatches — they only survived by accident
578765a4 fix(help): the help panel ran 14px off the left edge of a 390px viewport
3054fad3 style(ui): kill the four remaining off-language treatments outside components/ui
c4943d35 refactor(ui): delete DateTimePicker's manual isLight switch, let .light/.dark drive it
```

---

## 5. The programme: V2.1 interface redesign

The governing document is **`docs/design/ripple-v2-redesign-plan.md`** (268 lines, 7 waves,
~36 units). The visual language it applies is **`docs/design/ripple-v2-visual-spec.md`**
("Signal · Grid · Klein" — techno/modern/minimal; the earlier Paper/Ink direction was retired
because it read as oriental). The inventory it draws on is `docs/COMPONENT_MAP.md`.

There is a living specimen page at `/review/harness/design-language`.

**The plan's core decision:** consolidate and restyle in ONE pass. Each unit deletes, collapses,
or extracts FIRST, then restyles what survives. A unit is not done when it looks right; it is done
when it looks right *and there is one of it*.

**Definition of done per unit (from §4 of the plan, non-negotiable):**
1. Consolidation first — duplicates and dead files gone before any styling.
2. `tsc --noEmit` clean, full `vitest run` green.
3. **Seen rendered** — screenshots in BOTH themes at 1440×900 and 390px, read back and judged.
   The report names which states were verified and which were not.
4. No horizontal overflow at 390px; zero pageerrors.
5. Contrast recomputed, not assumed.
6. No `animate-spin` — the ripple loader only (now guarded).
7. Any guard test the unit invalidates is **inverted or replaced, never deleted**.

**🚦 There is an OWNER GATE at the end of Wave 2.** Wave 2 ends with screenshots of a real page in
both themes at desktop and mobile. Do not start Wave 3 until the owner has seen them. The whole
language has only ever been seen on a specimen sheet, and the Pinterest board it was supposedly
derived from was never actually in context. Wave 2 is the cheap early test.

Recent work has been the **primitives/components sweep** feeding Wave 0 — the `components/ui`
palette migration is done except three documented deferrals (§8 below).

---

## 6. Hard-won technical facts (read these; each one cost real time)

**Next.js / routing**
- `_`-prefixed folders are **private** — excluded from routing, so they 404. A throwaway harness
  route named `app/__uicheck-x` will never render.
- Every page route is middleware-gated. Even a throwaway harness route needs a session cookie.
- `.next/dev/types/validator.ts` tsc errors mean the generated file was truncated by killing the
  dev server mid-compile. Fix: `rm -rf .next`.
- The global `app/loading.tsx` ripple overlay hijacks early screenshots — settle ~2.5s.

**Auth (for building a screenshot harness)**
- NextAuth uses `session: { strategy: "jwt" }` (`lib/auth.ts:142`).
- The credentials provider has a **2FA device gate** no headless form-fill can pass. Mint a JWT
  directly via `encode` from `next-auth/jwt` + `NEXTAUTH_SECRET` and set it as the session cookie.
- Impersonation ("view as") **403s every non-GET**, so owner bug reports made "as a student" are
  inconclusive, not evidence.

**Theming**
- Theme comes from `localStorage["theme"]` — **never** `prefers-color-scheme`. Playwright's
  `colorScheme` option is a no-op here. Seed localStorage and assert `html.class` contains `dark`.
- Portals inherit tokens because the token blocks are declared under `:root, .light` / `.dark` on
  `documentElement`.

**Design tokens**
- `--link` (#002fa7 day / #7c96ff night) → text and thin elements.
- `--accent-fill` (#002FA7 in BOTH themes) + `--accent-fill-label` (#FFFFFF, 10.69:1) +
  `--accent-fill-border` (transparent day / visible rgba night) → SOLID FILLS carrying labels.
- `--color-primary` is **runtime-overridden** by `lib/brand-theme.ts` (which also overrides
  `--color-primary-foreground`). Don't reason about it statically.

**Tailwind v3**
- `content` globs are `./app/**` + `./components/**` ONLY. Class literals in `lib/` are silently
  purged unless safelisted (this bit the admin plan badge and the editor-queue swatches).
- Classes can survive **by accident** via test fixtures or unrelated files. Prove emission by
  injecting a node and reading computed style — **never** by grep.

**Layout**
- A `fixed` element running past the viewport is **CLIPPED, not scrolled** — it never grows
  `documentElement.scrollWidth`, so `scrollWidth − clientWidth === 0` overflow checks cannot see
  it. Closed-by-default overlays are invisible to page-load sweeps and must be opened.

**Tests / mocks**
- ~130 test files `vi.mock("@/lib/storage")`. A shared helper MUST import from that **barrel**,
  not from the definition site (`@/lib/storage-url`), or it silently escapes every mock. Getting
  this wrong broke 30 unrelated tests.
- Source guards resolve paths from `process.cwd()` — **never** `new URL(..., import.meta.url).pathname`,
  which keeps percent-encoding and this repo's path has spaces (`Local%20Dev%20Projects` → ENOENT).
- **STRIP COMMENTS before regex-matching source.** Comments outranked real code four separate
  times — a grep-based spot check reported "it's fine" while a live violation sat in the tree.
- A guard that cannot fail is worse than no guard. Two were found this session that asserted
  nothing; both were rewritten to derive their sets from the tree.
- The stop-hook runs in the **main worktree**, so a differing test count is two trees, not a
  regression.
- After converting a file off the hardcoded palette, **DELETE its allowlist entry** in
  `__tests__/design/no-hardcoded-palette.test.ts` or the ratchet fails.
- Restart the dev server after every full vitest run.

**Visual verification (mandatory for any UI change)**
- Chromium at `/Applications/Chromium.app/Contents/MacOS/Chromium`.
- Both themes, 1440×900 and 390px. Capture, then **Read the screenshot** and judge it.
- The Next devtools "N" badge is not a defect (`elementFromPoint` → `nextjs-portal`).

---

## 7. The bug class that keeps recurring — `getPublicUrl`

Worth calling out because it produced two separate production-visible failures.

`getPublicUrl` **throws** when neither `MEDIA_CDN_URL` nor `S3_BUCKET_NAME` is usable. Its own
docblock says callers that must not 500 should catch. Calling it raw inside a `.map` over list rows
means **one bad row takes the entire response down**:

- `/api/posts` → 500 → the user saw *"Couldn't load your planner"* with their posts intact in the DB.
- `lib/marketplace/profile.ts` → same shape — one creator with a bare storage path would have
  failed the whole directory listing.

Fixed with `lib/media/safe-url.ts` → `getPublicUrlSafe()` (imports from the `@/lib/storage` barrel,
deliberately — see the mock-seam note above). Six per-row read sites now use it; the two **publish**
paths deliberately still throw, because posting a video with a null URL is worse than refusing to
post. All pinned by `__tests__/planner-survives-unresolvable-thumbnail.test.ts`.

If you find another per-row `getPublicUrl(` call, that's the same bug again.

---

## 8. What is blocked, and on whom

**Blocked on the owner running an env sync** — the V2 worktree `.env.local` is missing
`S3_BUCKET_NAME`, `AWS_ACCESS_KEY_ID` and `MEDIA_CDN_URL`. Without them, media-resolving surfaces
can't be rendered locally. This blocks:
- Re-verifying analytics / planner / brand logos.
- Visual verification of two shipped-but-unseen fixes: the planner load-failure state (`98e49113`)
  and the TikTok Advanced-settings mount (`d2473144`).

**Blocked on owner decisions** (§7 of the redesign plan):
1. **V2 vs redesign ordering.** `feat/ripple-v2-hyper-credits` is unpushed and touches
   `/posts/create`, the credit surfaces and the sidebar — the same files as Wave 3. Either land V2
   first or accept a second conflict-resolution pass. **The plan recommends landing V2 first**;
   it's already gated green.
2. **The Pinterest board** — re-share a few images and the language gets tuned before 36 units apply it.
3. **`/pricing` and the legacy entry tier** — the landing page no longer names it, `/pricing` still
   sells it. Unit 6.4 needs the answer.
4. **Scope of Wave 6.1** — admin is 13 tabs, internal-only. Full restyle or tokens-only?

**Deliberate design deferrals** (documented in-file at each site, not oversights):
- `Toggle` — solid track fills need a knob colour that flips with the track.
- Radius — `rounded-xl` on ghost/danger is off-language for `--radius: 0`, but changing it reshapes
  every button in the product.
- Instagram CTA contrast sits at 4.34:1 against an AA floor of 4.5:1.

**Open tracked items:** #103 (optional nik1talks merge), #107 (**standing guard: never merge PR
#879** until the maturity cutover is covered), #37 (**do NOT flip `PAYMENT_MODE`** — blocked on
counsel, verified CA escrow-licensing exposure), #151 (Instagram creator feeds single-sourced on
Looter2, no fallback).

---

## 9. Working style the owner has asked for

- **Autonomous.** *"Continue a loop until all these bugs are fixed and everything in the queue is
  done and merged into production. You have all my permissions."* Merge once green and verified,
  then announce it — don't ask permission per PR.
- **Don't block on questions** in an autonomous run. Take the recommended option and report it.
- **Parallelize** — teams of subagents, not inline serial work. But batch fan-out: one agent
  verifying 40 findings beats 120 agents at ~8–10× the cost.
- **Execute via CLI rather than handing back a checklist.** Classifier denials are the one real
  exception.
- **Never truncate enumeration output** when completeness is the answer — a `head`/`tail` on a
  completeness question once caused a false production-outage diagnosis.
- **Reproduce before fixing. Capture and LOOK.** Shipping a better error message instead of the fix
  has been called out explicitly.

---

## 10. If you're picking the work back up

The loop was deliberately stopped because every remaining env-independent item was exhausted.
In rough priority:

1. **Ask the owner to sync the V2 worktree env** (`S3_BUCKET_NAME`, `AWS_ACCESS_KEY_ID`,
   `MEDIA_CDN_URL`) — that unblocks the two unverified fixes and the media surfaces.
2. **Get the four §7 decisions**, especially #1 (V2-vs-redesign ordering), which gates Wave 3.
3. Meanwhile the env-independent redesign path is **Wave 0 → Wave 1 → Wave 2**, stopping at the
   Wave 2 owner gate. Wave 0's risky unit is **0.6** (`ui/Table`): if `PostPlannerTable` (2604L,
   drag-and-drop, optimistic rows) doesn't fit the primitive, build it for the other two and leave
   the planner alone. Wave 1's pre-check is grepping `middleware.ts` and `next.config.*` for the
   dead-component basenames — the dead-code proof was grep-only.
4. Commit each increment on `feat/ripple-v2-hyper-credits`. **Local only. Never push.**

`.claude/handoff-snapshot.md` holds the mechanical git/gate state. `HANDOFF.md` is older
(2026-07-31) and predates the redesign programme — prefer this file.

# Ripple V2.1 — the redesign execution plan

**Status:** awaiting owner go-ahead. No code has been changed as part of writing this.
**Inputs:** `docs/COMPONENT_MAP.md` (inventory, 482L), `docs/design/ripple-v2-visual-spec.md`
(the Signal · Grid · Klein language), and the living specimen at
`/review/harness/design-language`.

---

## 0. What this document is, and what it is not

It is the sequencing brief for restyling the product onto the V2.1 language. Each unit
below is scoped so it can be handed to one agent with a pinned base SHA, a set of owned
paths, and an acceptance test.

It is **not** a second design spec. Colour, type, space, motion and texture are settled in
`ripple-v2-visual-spec.md`; nothing here re-opens them. If a unit needs a token that does
not exist, that is a change to the spec first, this plan second.

### The one thing this plan cannot tell you

The visual language was derived from the owner's adjectives ("techno, modern, minimal",
"still clean and modern") plus a diagnosis of why V2 read as oriental. **The Pinterest
board was never in context.** Every unit below applies a language the owner has seen on the
specimen page and not yet seen applied to a real surface. Wave 2 exists partly to put that
in front of him early, cheaply, and reversibly.

---

## 1. The governing decision: consolidate and restyle in ONE pass

`COMPONENT_MAP.md` §7 proposes a "Relocate & Reuse" plan — build shared primitives, delete
dead code, collapse duplicates, port parity gaps. That plan is about architecture. This one
is about appearance. They touch **the same files**.

Running them separately means touching `BrandOverviewSection`, `PostPlannerTable`,
`CampaignCard` and a dozen others twice, and reviewing them twice. Worse, restyling a
component that is about to be deleted or collapsed is work thrown away — §3B alone lists
**11 dead components** including `posts/PostPlanner` at 1306 lines.

**So: each unit below deletes, collapses, or extracts FIRST, then restyles what survives.**
A unit is not done when it looks right; it is done when it looks right and there is one of
it.

The cost of this choice, stated plainly: the first visible result is slower, because Wave 0
and Wave 1 produce almost nothing a user can see. Wave 2 is deliberately placed to break
that silence.

---

## 2. The lever, from the inventory

Brand and community already share heavily — literal 11-line page re-exports
(`/brand/course`, `/brand/roadmap`), a shared `components/leaderboard/*` layer with six
consumers and zero duplication, and four editor/VA route pairs perfectly deduped through
one parameterised view each.

**The creator side is the outlier.** It adopted almost none of it: its own stat strip, its
own charts, its own post list. `app/dashboard/portfolio`, `app/portfolio-maker`, and
`app/portfolio-maker/check-email` use **zero design-system components** — raw Tailwind that
will read as off-brand the moment anything next to it is redesigned. `app/campaigns/page.tsx`
(1242L) defines `CampaignCard` and `CampaignSection` inline while
`components/campaigns/` already holds nine extracted pieces.

That is where both the design win and the consolidation win are the same work.

---

## 3. Waves

Sizing uses the map's own S/M/L. "Owned paths" are disjoint within a wave so units can run
in parallel; across waves they are sequential.

### WAVE 0 — Foundation (no user-visible change)

Everything downstream binds to these. Nothing else starts until this lands.

| Unit | Build | Generalise from | Size |
|---|---|---|---|
| 0.1 | `components/ui/StatCard.tsx` | `workspace/dashboard/WorkspaceOverviewTiles` (admin, community, referrals each rolled their own) | M |
| 0.2 | `components/ui/PageHeader.tsx` | greenfield — zero hits repo-wide; every page hand-rolls `<h1>` + subtitle + actions | S |
| 0.3 | `components/ui/Avatar.tsx` | greenfield — initials inlined ad hoc | S |
| 0.4 | promote `inspiration/EmptyState` → `ui/EmptyState` | already generic, 7 cross-side importers | S |
| 0.5 | `components/ui/Tabs.tsx` | unify `CommunityMemberTabs` + `WorkspacePeriodTabs` (~54L each) | S |
| 0.6 | `components/ui/Table.tsx` | 3 bespoke — **confirm column overlap before building** | M |
| 0.7 | token pass on `app/globals.css` + `tailwind.config.ts` | the V2.1 palette, graticule, motion curves | M |

⚠️ **0.6 is the one that can go wrong.** The map flags it: three "tables" that may not share
a contract. If `PostPlannerTable` (2604L, drag-and-drop, optimistic rows, sections) does not
fit, **build the primitive for the other two and leave the planner alone.** A shared table
that the biggest table cannot use is a liability, not a primitive.

⚠️ **0.7 must ship with the guard.** `tailwind.config.ts` scans only `./app/**` and
`./components/**`. Class literals in `lib/` are silently purged — this already bit the admin
plan badge (fixed by relocating the module). Any new token helper goes under a scanned path.

**Done when:** every primitive has a specimen entry on the design-language harness, and the
existing suite is green. No consumer migrated yet.

---

### WAVE 1 — Delete (no user-visible change, shrinks the surface)

Confirmed zero importers, no dynamic/lazy: `layout/BrandSidebar`, `brand/Leaderboard`,
`brand/WiseOnboardingWizard`, `sapient/BrainViz`, `sapient/TimelineChart`,
`workspace/PerformanceStrip`, **`posts/PostPlanner` (1306L)**, `posts/VideoUploadSection`,
`posts/BatchDriveModal`, `campaigns/UnifiedVideoCard`, and the page
`app/communities/[id]/page.tsx`. **S, one unit.**

- **CARVE-OUT:** keep `app/api/communities/[id]/route.ts` — live, has its own passing suite.
- **PRE-CHECK:** grep `middleware.ts` and `next.config.*` for these basenames first. The
  dead-code proof was grep-only and did not check those two.

**Done when:** deletions merged, full suite green, `next build` clean.

---

### WAVE 2 — Chrome, and the owner's first look

`AppLayout` (361L), `Sidebar` (914L), `WorkspaceShell` (206L), `WorkspaceSidebar` (448L),
plus `PageHeader` adoption on ten representative pages.

This wave is scheduled here on purpose: **chrome is what makes the product feel redesigned
before any individual page is.** It is also the cheapest possible test of whether the
language works in the product rather than on a specimen sheet.

`WorkspaceShell` duplicates ~80 lines of `AppLayout` chrome (§3A #11) — collapse it in the
same unit.

| Unit | Paths | Size |
|---|---|---|
| 2.1 | `components/layout/AppLayout.tsx`, `Sidebar.tsx` | M |
| 2.2 | `components/layout/WorkspaceShell.tsx`, `WorkspaceSidebar.tsx` (absorb the duplicated chrome) | M |
| 2.3 | `PageHeader` adoption across 10 named pages | S |

**🚦 OWNER GATE.** Wave 2 ends with screenshots of a real page in both themes at desktop and
mobile. **Do not start Wave 3 until the owner has seen them.** If the language is wrong, it
is wrong here — after ~5 units, not after 60.

---

### WAVE 3 — Creator core (the lever)

The outlier, and the owner's own daily surface.

| Unit | Scope | Consolidation included | Size |
|---|---|---|---|
| 3.1 | `/dashboard` | move creator dashboard onto `ui/StatCard` + the shared dashboard toolkit; retire the hand-rolled stat strip | L |
| 3.2 | `/posts/create` — planner table | restyle `PostPlannerTable`; adopt `ui/Table` **only if 0.6 fits it** | L |
| 3.3 | `/posts/create` — slideout | `PlannerSlideout` is **3669L**; restyle only, no refactor, unless a seam is obvious | L |
| 3.4 | `/campaigns` (1242L) | extract inline `CampaignCard` + `CampaignSection` into `components/campaigns/`, then restyle | M |
| 3.5 | `/campaigns/[id]` | 13+ component fan-in, the largest creator page | M |
| 3.6 | portfolio trio | `dashboard/portfolio`, `portfolio-maker`, `portfolio-maker/check-email` — currently zero design-system usage | M |
| 3.7 | `/posts/[id]` | third independent one-post-detail impl (§3A #1) — collapse toward `ReadOnlyPostDetail` if it fits, else restyle in place | M |
| 3.8 | `/finances`, `/settings`, `/accounts`, `/tools`, `/referrals` | smaller creator surfaces; delete the two duplicate local `PlatformIcon`/`TikTokIcon` impls (§3A #8) | M |

⚠️ 3.2 and 3.3 touch the same route and the same test files. **Serialise them** — one owner,
one after the other, not two agents in one worktree.

---

### WAVE 4 — Brand + Community

These two share so much that splitting them across waves would mean editing shared files
twice.

| Unit | Scope | Size |
|---|---|---|
| 4.1 | `/brand/dashboard` — converge onto `workspace/dashboard/*` primitives (§3A #9); it is the only dashboard that ignores them | L |
| 4.2 | ~~`/brand/creators`, `/community/creators` — collapse `BrandCreatorsLeaderboard` vs the community inline `<table>` (§3A #7), and `InviteCreatorsCard` (177L) vs `CommunityInviteCard` (353L) (§3A #6)~~ **The COLLAPSE landed on `main` first** (2026-08): all four are deleted, replaced by `components/org/OrgCreatorsRoster` + `components/org/OrgInviteCreatorsCard`. What remained for this line was only the RESTYLE of the replacements, done in the main→V2 catch-up merge. | M |
| 4.3 | ~~`/brand/team`, `/community/team` — the brand invite/roster block is **396L inline** reimplementing `CommunityLeadersCard` (§3A #5)~~ **The COLLAPSE landed on `main` first** (2026-08): both sides render `components/org/OrgTeamCard`; the inline fork and `CommunityLeadersCard` are deleted. `CommunityLeadersCard`'s V2.1 treatment (RoleTag, hairline-divided rows, `ui/Avatar`) was re-applied to `OrgTeamCard` in the catch-up merge. | M |
| 4.4 | `/brand/payments` (**2203L**) | L |
| 4.5 | `/brand/settings`, `/brand/alerts`, `/community/settings`, `/community/alerts` | M |
| 4.6 | `/community/roadmap`, `/community/course` — the shared units brand re-exports; restyle once, both sides benefit | M |
| 4.7 | `/community-view/[communityId]` — creator-facing member surface | M |

⚠️ **4.4 and 4.5 are under-surveyed.** The map states plainly that `brand/payments`
(2203L) and `brand/settings` (~984L) were **import-grepped, not fully read**, and may hide
nested conditional sub-views. **Read them fully before estimating.** Treat the sizes above
as provisional.

---

### WAVE 5 — Editor + VA

The best-factored side. Mostly a token pass, which is exactly why it is late — low risk,
low discovery.

| Unit | Scope | Size |
|---|---|---|
| 5.1 | `workspace/dashboard/*` (12 files) — serves both `/editor/dashboard` and `/va/dashboard` | M |
| 5.2 | `PlannerViewerBoard`, `WorkspacePersonStatsBand`, `WorkspaceCompactOverview` | M |
| 5.3 | `/va/today` runsheet family, `/va/warmup`, `WarmupTaskRow` | M |
| 5.4 | `/editor/queue`, `/editor/assignments`, `DriveFoldersCard` | S |
| 5.5 | collapse `VaBrandApprovalCard` vs `ApprovalCard` (§3A #2 — one was forked from the other) | M |

---

### WAVE 6 — Admin, auth, public

| Unit | Scope | Size |
|---|---|---|
| 6.1 | admin shell + 13 tabs; retire `AdminUI`'s own `StatCard` for `ui/StatCard` | L |
| 6.2 | auth — all 5 entries already share `AuthShell`; **extract the 2FA state machine, re-implemented 3× (§3A #4)**, then restyle | M |
| 6.3 | invite pages — 3 independent accept impls (§3A #10); converge on `InviteLandingCard` | M |
| 6.4 | `/pricing`, `/pricing/decide`, landing | M |
| 6.5 | `/onboarding` creator wizard | M |

**`app/fable/*` is out of scope** — self-contained, zero cross-import, and the visual spec
carries its own disposition and kill list. Do not touch it in this programme.

---

## 4. Definition of done — per unit, non-negotiable

1. Consolidation first. If the unit names a duplicate or a dead file, it is gone before any
   styling.
2. `tsc --noEmit` clean, full `vitest run` green — bare, foreground, unpiped.
3. **Seen rendered.** Screenshots in BOTH themes at 1440×900 and 390px, read back and
   judged. The report names which states were verified and which were not.
4. No horizontal overflow at 390px; zero pageerrors.
5. Contrast recomputed, not assumed — AA floors per the spec's hard gates.
6. No `animate-spin` (banned); the ripple loader only.
7. Any guard test the unit invalidates is **inverted or replaced, never deleted**. A guard
   that can no longer fail is worse than no guard.

---

## 5. How to run it

- **Parallel within a wave, serial across waves.** Units in one wave own disjoint paths.
- **One integrator merges.** Mutating agents get a pinned base SHA and disjoint owned paths.
- **Never two mutating agents in one worktree.**
- **At most one full suite at a time.** And **no dev server up while a suite runs** — that
  combination has already produced a false red and killed the dev server mid-compile twice,
  gutting `.next` badly enough to 404 an auth route.
- Re-gate between every merge. Never batch.

Rough shape: Wave 0 ≈ 7 units, Wave 1 ≈ 1, Wave 2 ≈ 3, Wave 3 ≈ 8, Wave 4 ≈ 7, Wave 5 ≈ 5,
Wave 6 ≈ 5. **≈ 36 units.** That is a programme, not a sprint, and the owner gate after
Wave 2 is what keeps a wrong direction from costing all of it.

---

## 6. Risks, stated before they bite

| Risk | Why it is real | Mitigation |
|---|---|---|
| The language is wrong in-product | It has only ever been seen on a specimen sheet, and the source board was never in context | The Wave 2 owner gate, before ~85% of the work |
| `ui/Table` does not fit the planner | `PostPlannerTable` is 2604L with drag-and-drop and optimistic rows | Build for the other two; leave the planner bespoke |
| `brand/payments` / `brand/settings` blow up | Never fully read — only import-grepped | Read fully before estimating; sizes are provisional |
| Tailwind purges new tokens | Already happened once (`lib/` is not scanned) | Keep class literals under `app/**` or `components/**` |
| Dead-code list is slightly wrong | Proof was grep-only | Middleware + next.config pre-check in Wave 1 |
| V2 branch drift | `feat/ripple-v2-hyper-credits` is a large unmerged local branch | Decide the merge order **before** Wave 3 — see below |

---

## 7. Decisions needed from the owner before Wave 3

1. **V2 vs redesign ordering.** `feat/ripple-v2-hyper-credits` is unpushed and touches
   `/posts/create`, the credit surfaces, and the sidebar — the same files as Wave 3. Either
   land V2 first, or accept a second conflict-resolution pass. Recommendation: **land V2
   first.** It is already gated green.
2. **The Pinterest board.** Re-share a few images and the language gets tuned against them
   before 36 units apply it.
3. **`/pricing` and the legacy entry tier.** The landing page no longer names it; `/pricing`
   still sells it. Unit 6.4 needs that answer.
4. **Scope of Wave 6.1.** Admin is 13 tabs and internal-only. Full restyle, or tokens-only?

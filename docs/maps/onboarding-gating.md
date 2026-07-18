# Creator Nav Gating — Onboarding Roadmap Locks

Distinct from `plan-gating.md` (FREE/PRO/MAX/ADMIN tiers). This system gates
creator nav destinations behind **onboarding roadmap steps** — a brand-new
creator hasn't set up a campaign yet, so pages like Finances or Tools aren't
useful (and often error) until they do. Owner directive: **never remove a
gated page from the sidebar** — grey it out, block navigation, and tell the
creator exactly what unlocks it.

## Source of truth: `lib/creator/onboarding-roadmap-shared.ts`

- `CreatorOnboardingStepId` — the five roadmap steps: `campaign`, `drive`,
  `accounts`, `plan`, `publish`. Each has a human `title` (e.g. "Connect your
  accounts") built by `buildCreatorOnboardingRoadmap()` from signals
  (campaign count, Drive link, account count, planned/published post counts).
- `NAV_RULES: Record<string, CreatorOnboardingStepId>` — the ONE table
  mapping a route to the step that must be `completed || skipped` before the
  route unlocks:
  | Route | Requires step |
  |---|---|
  | `/finances` | `accounts` |
  | `/tools` | `plan` |
  | `/accounts` | `campaign` |
  | `/inspiration` | `plan` |
  | `/dashboard/portfolio` | `plan` |
  | `/referrals` | `plan` |
  | `/video-feedback` | `plan` |
  A route with no entry is always unlocked. (Owner directive 2026-07-17: every
  route previously gated on `publish` moved to `plan` — a creator who has
  scheduled their first post no longer has to wait for it to actually go live
  to unlock these tabs. No route is gated on `publish` any more; the step
  still exists for roadmap-progress display.)
- `focusMode` (on `CreatorOnboardingRoadmap`, not in `NAV_RULES`) — the
  simplified single-column dashboard layout (`app/dashboard/page.tsx`,
  `components/creator/CreatorWorkspaceHub.tsx`). Owner directive 2026-07-17:
  it now clears at the same point as the four `NAV_RULES` tabs above — the
  `plan` step's `completed` flag (`plannedPostCount > 0`), NOT
  `publishedPostCount`. Previously it waited for the first published post;
  that made the dashboard stay in focus mode after nav tabs had already
  unlocked. `focusMode: true` collapses `CreatorWorkspaceHub` to a
  roadmap-only tab and hides the Quick Actions / stats sections of
  `app/dashboard/page.tsx`; `false` shows the full multi-tab hub and stats.
- `isNavUnlocked(href, steps)` — boolean gate. Fails OPEN (returns `true`,
  i.e. unlocked) if the route has no rule, or the required step can't be
  found in `steps` — a defensive default so a shape mismatch never traps a
  creator behind a page they can't reach.
- `navLockReason(href, steps)` — `string | null`. Returns `null` whenever
  `isNavUnlocked` would return `true` (unlocked / ungated / step missing);
  otherwise returns the display copy `"Locked — {step.title} to unlock"`.
  **This is the single source of truth for lock copy** — nothing else in the
  codebase should hardcode "why is this locked" text; derive it from here so
  the sidebar, the Tools hub, and any future locked surface stay in sync with
  the step titles automatically.

## Locked-item UX (`components/layout/Sidebar.tsx`)

- `applyOnboardingLock(item, steps)` maps a raw nav item through
  `navLockReason` and returns either the item unchanged (unlocked) or a copy
  with `locked: true` + `lockReason: <copy>`. Applied to BOTH
  `creatorCoreNavigation` and `creatorExtendedNavigation` after the `proOnly`
  plan filter — order of items is preserved; nothing is removed.
- If the roadmap hasn't loaded yet (`steps` undefined — the
  `/api/creator/onboarding-roadmap` fetch is still in flight), items render
  unlocked rather than flashing a false-locked state; they reconcile to
  locked/unlocked once the fetch resolves.
- Render path for a locked item:
  - `href="#"` and an `onClick` that calls `preventDefault()` — clicking
    never navigates.
  - `aria-disabled="true"` and `aria-label="{name} — {lockReason}"` for
    screen readers.
  - `title={lockReason}` for the native hover tooltip.
  - `opacity-40 cursor-not-allowed` styling (via `text-themed-dim` design
    tokens) plus a small `Lock` icon (lucide, `h-3 w-3 text-themed-dim`) and
    an `sr-only` span repeating the reason — the same visual language as the
    Tools-hub tab badges (`components/creator/CreatorToolsHub.tsx`
    `LockedToolPanel` + tab `Lock` badge), so a locked destination reads the
    same everywhere in the app.
- The `proOnly` plan filter (Inspiration requires PRO+) still removes items
  entirely when the creator lacks plan access — that is unrelated,
  unchanged, out-of-scope gating. A creator who HAS pro access but hasn't
  finished the `plan` roadmap step sees Inspiration locked-with-reason
  instead of absent.

## Server guards (`lib/creator/require-onboarding-nav.ts`)

`redirectIfCreatorNavLocked(href)` mirrors `isNavUnlocked` server-side and is
called from the gated pages themselves. A direct URL hit (bookmark, typed
URL, stale tab) to a locked route redirects to `roadmap.nextStep.href` — the
step the creator actually needs to complete next. This is the REAL access
control; the sidebar lock is UX only (discoverability + guidance), never the
enforcement boundary. Brand/coaching sessions and "view as" impersonation
sessions bypass the redirect (they aren't creators progressing through
onboarding).

## Adding a new gated page

1. Add the route → required-step mapping to `NAV_RULES` in
   `lib/creator/onboarding-roadmap-shared.ts`.
2. If the route has a sidebar entry, no further UI change is needed —
   `applyOnboardingLock` picks it up automatically via `NAV_RULES`.
3. Call `redirectIfCreatorNavLocked("/your-route")` at the top of the page's
   server component so a direct hit still redirects (the sidebar lock alone
   does not block access).
4. Add a case to `lib/creator/__tests__/onboarding-roadmap-shared.test.ts`
   pinning the new route's lock/unlock transition.

## Dashboard-blocks visibility (2026-07-17 owner directive) — separate gate

Distinct from BOTH the onboarding-lock system above AND the existing
`roadmapEnabled` MASTER feature toggle (`lib/community/roadmap.ts`,
Settings → Features). This gate only controls whether two blocks RENDER on
`app/dashboard/page.tsx` (`components/creator/CreatorWorkspaceHub.tsx`):

- **Roadmap block** — the "Roadmap" tab's community/brand next-up card
  (`components/community/RoadmapNextUpCard.tsx`). Gated by
  `roadmapVisible`. The onboarding checklist card
  (`CreatorOnboardingRoadmapCard`, driven by this same
  `lib/creator/onboarding-roadmap-shared.ts` roadmap) is a Ripple-wide flow,
  NOT an org feature, and is **never** gated by this toggle or by
  focus-mode-unaware org policy — it always renders during focus mode
  regardless of the org/creator setting below.
- **To-dos + Weekly-goals block** — the "To-dos" and "Weekly goals" tabs
  (both assigned and personal cards) as ONE combined toggle (owner
  directive: to-dos and weekly goals are never split from each other, but
  are independent of the Roadmap toggle).

Two independent layers, ANDed together, resolved server-side by
`lib/creator/dashboard-block-visibility.ts` and served via
`GET /api/creator/dashboard-block-visibility`:

1. **Org-level** (`User.showMemberDashboardRoadmap` /
   `showMemberDashboardTodos`, default `true`) — set by the org owner in
   Settings → Member dashboard (`components/settings/
   MemberDashboardVisibilityCard.tsx`, mounted on both
   `/api/brand/settings` and `/api/community/settings`). Owner-only PATCH
   (same gate as the Features master toggles). A creator in MULTIPLE orgs
   gets most-restrictive-wins: any one org disabling a block hides it,
   regardless of another org's setting.
2. **Creator-level self-hide** (`User.hideDashboardRoadmap` /
   `hideDashboardTodos`, default `false`) — the creator's own preference,
   set via the small "Hide from my dashboard" affordance on each block
   (persisted through `PATCH /api/user/profile`, session-scoped — a
   creator can only ever touch their own row). Org-disabled always
   supersedes a creator's own "shown" preference; there is currently no
   in-app "unhide" affordance once self-hidden (mirrors the existing
   `RoadmapNextUpCard` per-community localStorage dismiss, which has the
   same one-way limitation).

Both fetch AND render are gated (server-side enforcement, not CSS): when a
block is hidden, `CreatorWorkspaceHub` never issues the network request that
would have populated it. The underlying `CreatorTodo`/`SelfTodo`/
`WeeklyGoal`/`Roadmap` data and every other surface (community-view member
tabs, notifications, `roadmapEnabled`-gated routes) are completely
unaffected — this is a dashboard-presentation gate only, not a feature
master switch.

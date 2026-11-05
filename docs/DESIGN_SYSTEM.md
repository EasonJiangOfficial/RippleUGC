# RippleUGC Design System

> ## R0 — shadcn primitive kit (INTERIM, additive) — read this first
>
> The redesign is being executed in phases. **R0 introduced a shadcn/ui
> primitive kit mapped onto TODAY's palette.** It is ADDITIVE ONLY — existing
> pages render pixel-identical; nothing has been migrated yet.
>
> **DEFERRED by owner directive:** the visual-language pass in
> `docs/plans/redesign-shadcn-2026-07.md` §§1–3 (the new blue-ink/paper
> palette, Space Grotesk / IBM Plex Mono fonts, poster styling) is NOT applied
> in R0. Do not introduce those tokens/fonts yet. The one styling exception
> shipped in R0 is the **RippleLoader** (below), which replaces the spinner.
>
> ### Where things live
> - **New / migrated code imports `@/components/shadcn/*`** (kebab-case files,
>   e.g. `@/components/shadcn/button`). Config: `components.json`
>   (style `new-york`, `cssVariables: true`, alias `ui → @/components/shadcn`,
>   `utils → @/lib/utils` `cn`).
> - The **old kit is DEPRECATED and retired wave by wave**: the PascalCase
>   `components/ui/*` files (`Button`, `Input`, `Badge`, `Toggle`, `Modal`,
>   `Toast`, `GlassCard`, `SlideoutPanel`, `Spinner`, …). Do not build new
>   surfaces on them. Migration targets (per plan §5): `Modal → Dialog`,
>   `SlideoutPanel → Sheet`, `Toast → sonner`, `GlassCard → Card`,
>   `Button/Input/Badge/Toggle → shadcn` equivalents.
>
> ### Token bridge (shadcn ← today's palette)
> `app/globals.css` adds one additive `:root` block mapping shadcn's semantic
> slots onto the app's existing tokens (direct `var()` values, **no `hsl()`
> wrapper** — matches how `--background` is already used). Because each maps to
> a flip-aware token, a single `:root` definition auto-adapts under `.dark`
> (custom properties resolve at the use site):
>
> | shadcn slot | bridges to | value (light / dark) |
> |---|---|---|
> | `--primary` / `--primary-foreground` | `--color-primary` / `--color-primary-foreground` | `#2563eb`/`#3b82f6` · `#fff` |
> | `--card` / `--popover` | `--surface` | `#ffffff` / `#18181b` |
> | `--secondary` / `--muted` | `--surface-secondary` | `#f0f0f2` / `rgba(255,255,255,.03)` |
> | `--accent` | `--surface-hover` | `#eaeaed` / `rgba(255,255,255,.10)` |
> | `--muted-foreground` | `--glass-text-muted` | `#6b7280` / `#a1a1aa` |
> | `--border` | `--glass-border` | `rgba(0,0,0,.07)` / `rgba(255,255,255,.08)` |
> | `--input` | `--input-border` | `rgba(0,0,0,.12)` / `rgba(255,255,255,.1)` |
> | `--ring` | `--color-primary` | focus ink |
> | `--destructive` | `--color-danger` | `#dc2626` / `#ef4444` (white fg) |
>
> These are bridge tokens to today's look, **not** the new language. Dark mode
> stays class-based (`.dark` on `<html>`, driven by `@/lib/theme-context`).
> `tailwind.config.ts` exposes the matching color keys plus `borderRadius`
> `lg`/`md` (see below); `sonner` is wired to `@/lib/theme-context` (no
> `next-themes`).
>
> ### Radius — ONE token
> `--radius: 0.5rem` (plan §1 `md` default). Wired via `tailwind.config`
> `borderRadius.lg = var(--radius)` (0.5rem) and `md = calc(var(--radius) - 2px)`
> (0.375rem). At 0.5rem these **equal Tailwind v3 defaults**, so existing
> `rounded-lg`/`rounded-md` are numerically unchanged; `sm`/`xl`/`2xl` are left
> at defaults so nothing else shifts. shadcn primitives inherit this radius.
>
> ### Density targets (plan §1) — first-class variants, not global overrides
> - **Default control height 36px** — shadcn `new-york` defaults (`Button`
>   `size=default`, `Input`) are `h-9` (36px).
> - **Compact 32px** — `Button size="compact"` (`h-8`); dense tables via
>   `<Table dense>` → 32px rows (`h-8`) + tighter cell padding.
> - **44px mobile touch target** — `Button size="touch"` (`h-11`).
>
> ### RippleLoader — `@/components/shadcn/ripple-loader`
> The redesign loading motif, styled to the CURRENT palette (`--color-primary`
> ink, current fonts). Pure CSS/SVG, no animation library.
> - `<RippleLoader variant="drop" />` — full-screen "the drop": a droplet falls
>   and its impact spawns 4 concentric rings that expand while the stroke thins
>   and fades (<900ms). Fixed full-screen; pass `className="absolute"` to bound
>   it inside a `relative` container.
> - `<RippleLoader variant="inline" />` — mini two-ring pulse + a `LOADING`
>   microlabel (override via `label`), for buttons/containers.
> - `prefers-reduced-motion: reduce` → a motionless fade (MANDATORY, tested).
> - **R0 does NOT yet replace existing spinners.** ~160 `animate-spin` sites
>   remain (see `components/ui/Spinner.tsx`, `app/**/loading.tsx`, `Button`
>   loading state) and are swapped in later migration waves.
>
> ### Review surface
> `/design-lab` (`app/design-lab/page.tsx`, not linked in nav) renders every
> primitive in both themes + the density demo + both loader variants.
>
> ### R3-W1 — dashboards wave (creator/brand/community)
> First screen wave migrated off the old kit: `GlassCard` → `@/components/shadcn/card`
> (`Card`), and standalone loading-circle spinners (`Spinner`, raw
> `animate-spin` divs, `Loader2` full-section loaders) → `RippleLoader`
> (`variant="drop"` for a page-level loading state bounded with
> `className="absolute"` inside a `relative` wrapper; `variant="inline"` for
> in-card loaders) — across `app/dashboard/page.tsx` + `loading.tsx`,
> `app/brand/dashboard/page.tsx`, `app/community/dashboard/page.tsx`,
> `app/brand/dashboard/LatestPostsSection.tsx`,
> `app/brand/dashboard/BrandTopCreatorsSection.tsx`,
> `components/dashboard/ConsistencyHeatmap.tsx`,
> `components/community/{CommunityRoadmapOverview,EditorProductivitySection}.tsx`,
> `components/alerts/AlertNotificationStrip.tsx`. Tiny inline button/icon
> spinners paired with existing "Loading…" text (e.g. "Show more" pagination
> buttons) were left as-is — those are micro-feedback, not the loading-circle
> motif the ripple replaces.
>
> `Button`/`Badge` were deliberately NOT swapped in this wave: the old
> `components/ui/Button.tsx` bakes in the impersonation read-only gate
> (`useImpersonation()` disables the button by default unless
> `allowDuringImpersonation`) and `components/ui/Badge.tsx`'s
> success/warning/error/glass variants have no shadcn equivalent — swapping
> either wholesale would silently change behavior, not just markup. Deferred
> to a wave that explicitly re-wires those semantics.
>
> Plan §5 kills executed on the creator dashboard: the "Recent posts" vertical
> `PostCard` list (owner: hated it) → `components/dashboard/RecentPostsCompact.tsx`,
> a compact scroll-in-place module pattern-matched to the brand/community
> "Latest Posts" row layout but fed from the SAME `/api/dashboard` payload (no
> new fetch/route). The yellow/amber Earnings highlight (stat strip icon +
> the Engagement card's amber-bordered Earnings tile) is now blue — no
> amber/yellow anywhere on the page.
>
> `.chart-card`-based components (brand/community chart-kit, BrandOverviewSection,
> CostPerDownloadTile, CreatorShare*, PostingCalendarSection) were left
> untouched this wave — they already use a dedicated, already-compact tile
> pattern distinct from the deprecated `GlassCard`, not the "hand-rolled
> equivalent" this wave targets.
>
> ### R3-W2 — campaigns (list/detail/wizard) + posts + calendar
> Second screen wave, per the plan's own §10 partition ("W2 campaigns
> (list/detail/wizard) + posts + calendar"). Every remaining `GlassCard` usage
> under `app/campaigns/`, `app/posts/`, `components/campaigns/`, and
> `components/posts/` migrated to `@/components/shadcn/card` (`Card`), with
> the padding compacted per W1's precedent (`p-6`→`p-5`, `!p-*` overrides
> dropped since `Card` has no baked-in default padding to fight). Section/
> page-level spinners (`Spinner`, `Loader2`, raw `animate-spin` rings) in
> these routes → `RippleLoader` (`variant="drop"` full-page, `variant="inline"`
> in-card/in-list); tiny inline button/status spinners paired with adjacent
> text or rendered per-row/per-item in bulk (e.g. `ConnectingRow`,
> `VideoThumbnail`'s per-thumbnail decode spinner, `BatchDriveModal`'s
> per-file upload-status icon) were left as-is, matching W1's rule. One
> hand-rolled skeleton (`CampaignStatsCard`'s `StatsSkeleton`) migrated to
> `@/components/shadcn/skeleton` (`Skeleton`); `.chart-card`/`skeleton-shimmer`
> components (`CampaignAnalyticsSection`) stayed untouched for the same
> reason as W1's chart-kit exemption.
>
> Two hand-rolled fixed-overlay "modals" in `app/campaigns/page.tsx` (delete
> confirmation, create/join-campaign forms) and `components/posts/
> BatchDriveModal.tsx` kept their existing overlay/backdrop/AnimatePresence
> shell — only the inner `GlassCard` wrapper became `Card`. They were NOT
> converted to shadcn `Dialog`/`AlertDialog` this wave: `AlertDialogAction`/
> `AlertDialogCancel` render their own `buttonVariants()`-styled button,
> bypassing `components/ui/Button`'s impersonation read-only gate (the same
> hazard flagged for Button itself) unless deliberately wired via `asChild`
> with our gated Button — deferred to a wave that does that wiring
> explicitly. Two `components/ui/Modal` usages (`ReadOnlyPostDetail`,
> `ReferenceVideoViewer`) and `SlideoutPanel` usages (`ManualMatchPanel`,
> `PlannerSlideout`, `InspirationPickerPanel`) were left as-is for the same
> reason. Native `<select>` elements (8 files: `ManualMatchPanel`,
> `InspirationSection`, `PostPlannerTable`, `TikTokPostSettings`,
> `YouTubePostSettings`, `PostPlanner`, `BatchDriveModal`,
> `app/posts/create/page.tsx`) were deferred to a follow-up wave rather than
> swapped to shadcn `Select` — each is embedded in already-large, stateful
> components and converting them wasn't reachable at the same confidence bar
> as the Card/spinner swaps within this wave's time budget.
>
> ### R3-W3 — finances (+ new earnings/statements) + settings + auth + onboarding
> Third screen wave, per the plan's own §10 partition ("W3 finances (+ new
> earnings/statements) + settings (post-#827 reskin) + auth + onboarding").
> `GlassCard` migrated to `@/components/shadcn/card` (`Card`) across
> `app/finances/page.tsx`, `app/finances/video/[campaignId]/[videoId]/page.tsx`,
> every `components/settings/*.tsx` facet card (`CreatorSettingsSections`,
> `PasswordSection`, `EmailNotificationsCard`, `CreatorAccountCard`,
> `CreatorAlertEmailCard`, `FeaturesSettingsCard`, `PayoutCycleCard`,
> `VisibilitySettingsCard`, `BrandSettingsSections`,
> `CommunitySettingsSections`), and the onboarding wizard
> (`app/onboarding/brand/page.tsx` — 2615 lines, 25 cards — plus
> `components/onboarding/{StepCampaign,StepHashtags,StepDailyLimit,StepPay,
> StepAccounts,StepTour}.tsx`), with the same padding compaction as W1/W2
> (`p-6`→`p-5`, `space-y-6`→`space-y-5`, `p-7`/`p-8` modal-style cards→`p-6`,
> `!p-*` overrides on GlassCard dropped since `Card` has no baked-in padding
> to fight). Section/page-level `Spinner` loaders → `RippleLoader`
> (`variant="drop"` full-page bounded with `className="absolute"` inside a
> `relative` wrapper); tiny inline button/status spinners paired with
> adjacent text (avatar-upload overlay, OAuth "Connecting…"/"Waiting for
> Google…" rows) were left as-is, matching W1/W2's rule.
>
> **§6 "new earnings/statements" scope decision:** the earnings-over-time
> chart already existed (`components/finances/UnifiedEarningsChart.tsx`,
> rendered from `app/finances/page.tsx`) — reskinned in place, no new
> feature. "Payout statements" did NOT exist as a page, route, or API
> (`app/api/finances/` has no statements endpoint; the underlying Prisma
> models — `PayCycle`, `PayCycleEntry`, `PayoutTransfer`,
> `PaymentTransaction` — exist but nothing assembles a creator-scoped
> statement list from them). Per this wave's presentational-only mandate for
> such additions, `components/finances/PayoutStatementsSection.tsx` was built
> as a PRESENTATIONAL SHELL ONLY: it renders whatever `statements` prop it's
> given (default `[]` → empty state, so it can never show fabricated
> numbers), but is **NOT mounted anywhere** and has no data wiring. The
> route, the API, the data query, and nav placement are FLAGGED as needing
> an orchestrator brief — not invented here.
>
> **Auth route group (login/register/community-login) had NOTHING to
> migrate**: `app/login/**`, `app/register/**`, `app/community/login/**`,
> and `components/auth/{AuthShell,RippleField}.tsx` never used `GlassCard` —
> they use a bespoke `AuthCard` component from a prior dedicated redesign
> (PR #687, "auth card redesign + water-physics ripple field") that predates
> and is unrelated to this shadcn migration, and contain no `Spinner`/
> `Loader2`/`animate-spin` loading-circle usage (loading states route through
> `Button`'s built-in `isLoading` spinner, out of scope per the Button
> impersonation-gate hazard). `AuthCard`'s hand-rolled surface was left
> as-is — same precedent as W1/W2 leaving raw `.glass-panel`/hand-rolled
> non-GlassCard surfaces untouched — flagged for a future coherence sweep to
> decide whether it should also become `Card`.
>
> One native `<select>` (`components/settings/PayoutCycleCard.tsx` — payout
> cadence, drives conditional `DaysOfMonthPicker` rendering) was deferred for
> the same reason as W2's 8: stateful entanglement with conditional UI, not a
> clean drop-in within this wave's confidence bar.
>
> New regression tests: `__tests__/components/redesign-w3-glasscard-retired.test.ts`
> source-scans every migrated file for `GlassCard` (mirrors the W2 test);
> `components/finances/__tests__/PayoutStatementsSection.test.tsx` covers the
> new presentational shell (Card surface, empty state with no fabricated
> rows, real-data rendering, disabled-Download-when-no-URL).
>
> ### R4 — finishing round: one loader, blue-only palette, restyled nav
> Four owner-approved fixes cleared for production merge.
>
> **1. Killed the pre-RippleLoader spinner.** The owner's screenshot ("blue
> arc around a white circle before the RippleLoader appears") traced to FOUR
> boot-path components still rendering the retired `components/ui/Spinner`
> (or a hand-rolled `border-t-blue-600 … animate-spin` div) ahead of whatever
> RippleLoader the destination page showed — `app/loading.tsx` (root Suspense
> fallback, the very first paint), `components/layout/AppLayout.tsx`
> (`status === "loading"` NextAuth gate), `components/layout/TrialGate.tsx`,
> `components/layout/ReconcileGate.tsx`. All four now render
> `<RippleLoader variant="drop" />` — one loading experience end to end, not
> two chained ones. Regression test:
> `app/__tests__/boot-path-ripple-loader.test.tsx` (renders the root fallback
> + source-scans all four files for the retired spinner).
>
> **2. RippleLoader rebuilt as a water-drop ripple**
> (`components/shadcn/ripple-loader.tsx`, API unchanged —
> `variant="drop"|"inline"`, `label`, `className`). Full-screen `drop`:
> a small dot lands with a splash overshoot (~130ms) → 4 concentric rings
> emanate outward, staggered 130ms apart, cubic-bezier(0.22, 0.61, 0.36, 1),
> each ring sized to `100vmax` (≈ the viewport's longest side) and scaled to
> **1.5×** that at full expansion so every ring visibly reaches the edges —
> opacity and border-width decay with expansion (physics: amplitude dies as
> the wave spreads) → the whole overlay fades ~250ms as the last ring nears
> the edge. One pass completes in **~1.15s**, safely under the 1.2s budget.
> If the loader is still mounted past a full pass (a genuinely long
> plan-check/Suspense wait — not fixed-duration), it replays the cycle
> rather than going blank, so every call site (the ~5 full-page
> `app/**/loading.tsx` files, unchanged) still renders sensibly no matter how
> long the real condition takes. `prefers-reduced-motion: reduce` **skips
> the rings entirely** — a plain, quick fade only, no droplet/ring markup in
> the DOM. `variant="inline"` (buttons/section loaders) is a compact
> single dot + 2-ring pulse, same visual language, no full-screen overlay —
> unchanged call sites across ~35 files. All animation is CSS
> transforms/opacity (keyframes + one-shot `setTimeout`s for phase
> bookkeeping only, no per-frame JS). Tests:
> `components/shadcn/__tests__/ripple-loader.test.tsx` — ring/drop geometry,
> the 1.2s reveal budget via fake timers, the long-wait replay, and the
> reduced-motion zero-rings branch (mutation-tested: deleting the
> reduced-motion branch turns that test red).
>
> **3. Palette consolidated to blue.** Every DECORATIVE accent color (chart
> series, section-header icon chips, status/stage badges, icon tints) is now
> a shade of the brand blue scale (Tailwind blue-200…blue-900). Centralized
> at the token source: `app/globals.css`'s `--chart-1`…`--chart-8` and the
> named series (`--chart-views/videos/earnings/members`) are a monochromatic
> blue ramp in both themes — every chart reading those CSS vars (dashboard,
> community, brand, onboarding demo, posting-cadence heatmap) retinted with
> zero per-component changes. `components/inspiration/SectionHeader.tsx` and
> `app/admin/components/AdminSectionHeader.tsx` now only carry two accent
> slots, `blue` and `red` — `amber`/`emerald`/`orange`/`violet`/`cyan` all
> remap to blue (the legacy union members stay for source compatibility).
> Remaining hardcoded decorative classes (icon tints, status/stage badges,
> quick-action chips) were swept file-by-file across the dashboard,
> campaigns, posts, settings, onboarding, admin, and sidebar/nav surfaces —
> distinguishable via lightness only (blue-300/400/500/700/800), never hue.
> **Kept, per the semantic-state exception:** destructive/danger red,
> warning amber (genuine warnings — trial/plan callouts, near-limit
> notices), success green (checkmarks/"Posted"/"Done"/"Resolved" terminal
> states, `--chart-positive`/`--chart-negative` trend deltas). **Kept, per
> the platform-brand exception:** TikTok/Instagram/YouTube/Facebook icon
> colors and chart series, and Instagram's purple→pink→orange brand gradient
> on the "Connect Instagram" onboarding button. **Kept, per the Discord
> exception:** `JoinDiscordCard`'s blurple gradient. **Kept, not a palette
> token:** user-configurable `campaign.color` (a per-campaign accent bar the
> creator picks themselves — functional data, not a design choice). Not
> swept (out of the redesigned-surface scope this round): alerts
> routing/digest UI, brand messaging/payment integration cards, Ultra
> apply/status/VA-invite cards, community warmup-qa, the landing page, the
> accounts page, VA/editor workspace tooling, and the admin portfolio
> builder detail view — these still carry pre-consolidation decorative
> colors and are flagged for a follow-up sweep.
>
> **4. Sidebar/WorkspaceSidebar restyled to the redesign's visual language.**
> Nav structure, routes, feature-flag gating, badge logic, and the Discord
> card are UNCHANGED — only the item look. Active item: a soft
> `bg-blue-500/10` pill (was a neutral `--surface-secondary` fill), medium-
> weight `text-blue-700 dark:text-blue-300` label, `text-blue-600
> dark:text-blue-400` icon, plus the existing sliding left-edge bar
> (now `dark:bg-blue-400` too, not just light-mode blue-600). Inactive stays
> muted-neutral with the existing clean hover. Icons: explicit
> `strokeWidth={1.75}` for a slightly finer, more consistent line at the
> existing `h-[18px] w-[18px]`. Section labels (CREATOR/BRAND/COMMUNITY):
> `text-[11px]` (was `10px`, matching the Inspiration `SectionHeader`
> eyebrow size) at the same `tracking-[0.14em]`. Applied identically to
> `components/layout/Sidebar.tsx`, `components/layout/WorkspaceSidebar.tsx`,
> and the nested `components/workspace/WorkspaceAssigneeNav.tsx` so the
> whole rail reads as one system. All pre-existing sidebar behavioral tests
> (collapse rail, org feature toggles, join-discord, workspace nav) stay
> green unmodified — the changes are class-string only.
>
> ### R5 — pre-merge accessibility + token fixes
> Seven gate findings resolved before the redesign branch merged.
>
> - **`AlertDialogAction` takes a typed `variant`** (`Pick<VariantProps<typeof
>   buttonVariants>, "variant">`, default `"default"`). It renders its OWN
>   `buttonVariants()` button (bypassing the impersonation-gated app `Button`),
>   so a destructive confirmation MUST pass `variant="destructive"` to get the
>   semantic danger token — a bare `<AlertDialogAction>` is blue. Audit any new
>   call site with delete/remove/void/disconnect semantics and set
>   `variant="destructive"`.
> - **Focus rings use the semantic `--ring` token, never chart tokens.**
>   `--chart-*` (esp. `--chart-8` = blue-200, ~1.4:1 on white) are DATA-VIZ
>   fills only; a `focus-visible:ring-[var(--chart-N)]` after `outline-none` is
>   an invisible keyboard indicator. Use `ring-[var(--ring)]`
>   (`--ring` = `--color-primary`). Applies across the brand dashboard
>   (`BrandTopVideosSection`, `BrandOverviewSection`, `BrandTopCreatorsSection`,
>   `CostPerDownloadTile`) and `PostingCadenceCalendar`.
> - **10px status/category badges use light/dark-aware text pairs** (`text-*-700
>   dark:text-*-300`) so badge text clears 4.5:1 in BOTH themes; differentiation
>   rides the `bg` tint lightness, not an illegibly-light text hue
>   (`AdminFeedbackTab`).
> - **Floating menus over `--surface` use `--surface-solid`.** `--surface` is 6%
>   alpha in dark mode (a glass token); solid floating panels take
>   `bg-[var(--surface-solid)]` (`#ffffff` / `#18181b`) instead of a hardcoded
>   `bg-white dark:bg-[#18181b]` (`WorkspaceSidebar` account menu).
> - **`RippleLoader` reduced-motion is now suppressed pre-hydration.** The JS
>   `usePrefersReducedMotion` hook resolves post-paint, so animated rings marked
>   `.rl-motion` are ALSO killed by a `@media (prefers-reduced-motion: reduce)`
>   rule shipped in the component's inline `<style>` (`animation/opacity` with
>   `!important`) — no animated paint before hydration. The JS branch (dropping
>   the ring markup) remains the post-hydration source of truth.
> - **`RippleLoader` drop timing:** the fade STARTS at `FADE_DELAY_MS` (900ms)
>   and completes by `TOTAL_CYCLE_MS` (1150ms); replay only fires at 1350ms
>   (`TOTAL_CYCLE_MS + CYCLE_PAUSE_MS`), after the fade fully completes — never
>   mid-fade.
> - **`lib/hooks/useSidebarCollapse` moved to `components/layout/`** — a stateful
>   layout hook lives beside the shells that use it, not under `lib/**`.
>
> ---
> *(Everything below documents the CURRENT/live app kit — still authoritative
> until each surface is migrated off it.)*

## Visual Style
Clean, professional, content-first. Solid surface cards for content areas, glass effects reserved for overlays and navigation. Minimal decoration — the content is the visual interest.

## Dark Mode
Class-based (`darkMode: "class"`). Default: light. Toggle via ThemeProvider. All theming through CSS custom properties.

## Surface System

The app uses a **surface hierarchy** instead of glass-everywhere:

| Surface | Light | Dark | Use |
|---|---|---|---|
| --background | #f7f7f8 | #09090b | Page background |
| --surface | #ffffff | rgba(255,255,255,0.06) | Primary cards, sidebars |
| --surface-secondary | #f0f0f2 | rgba(255,255,255,0.03) | Nested elements, stat cells |
| --surface-hover | #eaeaed | rgba(255,255,255,0.10) | Hover states |

**Rule**: Use `.surface-card` for content cards (default). Use `.glass-panel` only for sidebar, modals, and overlays.

## Colors

### Text (CSS custom properties)
| Token | Light | Dark |
|---|---|---|
| --glass-text | #111111 | #f4f4f5 |
| --glass-text-muted | #6b7280 | #a1a1aa |
| --glass-text-dim | #9ca3af | #71717a |

### Semantic Colors
| Token | Light | Dark | Use |
|---|---|---|---|
| --color-primary | #2563eb | #3b82f6 | Primary buttons, active states |
| --color-success | #059669 | #10b981 | Success indicators |
| --color-warning | #d97706 | #f59e0b | Warnings, earnings |
| --color-danger | #dc2626 | #ef4444 | Errors, destructive actions |

### Platform Colors
| Token | Value | Use |
|---|---|---|
| --color-instagram | #E1306C | Instagram icons, chart lines, badges |
| --color-tiktok | #010101 (light) / #ffffff (dark) | TikTok icons, text |
| --color-tiktok-accent | #6366f1 (indigo) | TikTok chart lines, progress bars |

### Accent Colors (Tailwind)
| Use | Color |
|---|---|
| Primary actions | blue-600 (light) / blue-500 (dark) |
| Success | emerald-500/600 |
| Warning | amber-500/600 |
| Error/Danger | red-500/600 |
| Instagram | var(--color-instagram) |
| TikTok | var(--color-tiktok) |

## Typography

### Font Families
| Family | Font | CSS Variable | Tailwind | Use |
|---|---|---|---|---|
| sans | Inter | --font-inter | `font-sans` (default) | All body text, UI, labels |
| display | Libre Caslon Display | --font-display | `font-display` | Emphasis words in headlines |
| mono | JetBrains Mono | --font-mono | `font-mono` | Technical strings only: raw IDs, keys, code, keyboard shortcuts, file paths. Never metric values, timestamps, handles, labels or card stats; those are Inter, with numbers in `.nums` |

> Mono rule, owner 2026-11-04: *"For the UI, I'm not really sure why, but there's this weird mono font in some of the places. Look at the design doc and standardize the fonts when they are used throughout the UI elements. This mono font just doesn't look good on this page for the cards."* Stats, money, counts, dates,
> @handles and small caps labels are Inter. Numbers that must align (stat
> rows, tables, counters, timers, money columns) take `.nums` (tabular lining
> numerals), never `font-mono`. Small caps labels use the eyebrow style
> `text-[11px] font-semibold uppercase tracking-[0.14em]`. The canonical type
> table is `DESIGN.md` § Type.

All loaded in `app/layout.tsx`. Body is antialiased.

### Display Font Usage
Key words in headlines use `font-display italic text-blue-600` to create visual emphasis. Applied sparingly — one word per heading maximum:
- Hero: "*Automate* your UGC content workflow."
- Section headings: "publish *everywhere*", "track *every* dollar", "*command center*", etc.
- Dashboard greeting: "Good morning, *Eason*"

### Heading Scale
| Context | Size | Weight |
|---|---|---|
| Landing hero h1 | text-5xl md:text-7xl | font-extrabold |
| Landing section h2 | text-4xl md:text-6xl | font-bold |
| App page title | text-2xl | font-bold |
| Section heading | text-sm | font-semibold |
| Card title | text-base | font-semibold |
| Stat label | text-xs | normal |
| Stat value | text-lg | font-semibold |
| Landing subheadline | text-base md:text-lg | normal |

## Card Variants

### .surface-card (default for content)
```css
background: var(--surface);
border: 1px solid var(--glass-border);
border-radius: 0.875rem;
```

### .glass-panel (sidebar, modals, overlays only)
```css
background: var(--glass-bg);
backdrop-filter: blur(24px);
border: 1px solid var(--glass-border);
box-shadow: inset 0 1px 1px var(--glass-highlight);
border-radius: 1rem;
```

`--glass-bg` is **near-opaque in BOTH themes** (0.92 alpha white / 0.92 alpha
zinc). Never lower the alpha: modals sit over a `bg-black/60` backdrop, and a
translucent panel blurs the darkened page into a washed-out grey card.

### .surface-secondary (nested elements)
```css
background: var(--surface-secondary);
border-radius: 0.75rem;
```

## GlassCard Component
```tsx
<GlassCard>                    // surface-card (default)
<GlassCard variant="glass">   // glass-panel (for modals)
```

## Modals & Dialogs

**Prefer `components/ui/Modal`** (glass-panel, Escape-to-close, scroll-lock,
spring entry). Confirm-style dialogs built on it: `RemoveCreatorDialog`,
`ConnectWarmupWarningModal`.

Hand-rolled modals must follow this recipe so both themes render correctly:

| Part | Classes |
|---|---|
| Overlay | `fixed inset-0 z-50 bg-black/60 backdrop-blur-sm` |
| Panel | `.glass-panel` / `<GlassCard variant="glass">`, or solid `bg-[var(--surface)] border border-themed rounded-2xl shadow-2xl` |
| Title | `text-lg/xl font-semibold text-themed` |
| Body | `text-sm text-themed-muted` (fine print `text-xs text-themed-dim`) |
| Actions | `Button` variants — Cancel `ghost`/`secondary`, destructive `danger`, confirm `primary` |

**Never** style modal surfaces or text with dark-only alpha colors
(`bg-white/5`, `bg-black/20` content surfaces, `text-{color}-300/400` without a
`dark:` pair) — they wash out or vanish in light theme.

### Semantic callout boxes (warning / danger / info / success)

Tinted boxes inside modals and panels must pair a light-legible text shade with
a dark variant. Canonical recipe (swap `amber` for `red`/`blue`/`emerald`):

```tsx
<div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30">
  <p className="text-xs font-medium text-amber-700 dark:text-amber-300">Title</p>
  <p className="text-xs text-amber-700/80 dark:text-amber-300/80">Body copy</p>
  {/* icon: text-amber-600 dark:text-amber-400 */}
</div>
```

| Tone | bg / border | Text | Icon |
|---|---|---|---|
| Warning | `bg-amber-500/10 border-amber-500/30` | `text-amber-700 dark:text-amber-300` | `text-amber-600 dark:text-amber-400` |
| Danger | `bg-red-500/10 border-red-500/30` | `text-red-700 dark:text-red-300` | `text-red-600 dark:text-red-400` |
| Info | `bg-blue-500/10 border-blue-500/30` | `text-blue-700 dark:text-blue-300` | `text-blue-600 dark:text-blue-400` |
| Success | `bg-emerald-500/10 border-emerald-500/30` | `text-emerald-700 dark:text-emerald-300` | `text-emerald-600 dark:text-emerald-400` |

## Border Radius
| Context | Value |
|---|---|
| Content cards | rounded-[14px] (0.875rem) |
| Glass panels | rounded-2xl (16px) |
| Buttons/inputs | rounded-xl (12px) |
| Nested elements | rounded-lg (8px) |
| Badges | rounded-full |

## Button Variants
| Variant | Style |
|---|---|
| primary | var(--color-primary), white text |
| secondary | surface bg, themed text, border |
| ghost | transparent, themed-muted text, hover bg |
| danger | red bg, white text |

### Button Sizes
| Size | Classes |
|---|---|
| sm | h-9 px-4 text-sm |
| md | h-11 px-6 text-base |
| lg | h-14 px-8 text-lg |
| icon | h-11 w-11 |

## Badge Variants
| Variant | Style |
|---|---|
| default | surface-secondary, themed text |
| success | emerald bg, emerald text |
| warning | amber bg, amber text |
| error | red bg, red text |
| glass | surface-secondary, backdrop-blur |

## Themed Utility Classes
| Class | Effect |
|---|---|
| .text-themed | var(--glass-text) |
| .text-themed-muted | var(--glass-text-muted) |
| .text-themed-dim | var(--glass-text-dim) |
| .bg-themed-hover | var(--glass-hover) on hover |
| .border-themed | var(--glass-border) |
| .text-instagram | var(--color-instagram) |
| .text-tiktok | var(--color-tiktok) |

## Animations

### Spring Physics (Framer Motion)
All interactive animations use spring physics instead of fixed-duration easing.

| Spring Config | Stiffness | Damping | Mass | Use |
|---|---|---|---|---|
| Snappy | 400 | 25-30 | — | Toast entry, modal entry, sidebar pill |
| Default | 150 | 20 | 0.5 | Hero 3D tilt, card hover |
| Gentle | 100 | 20 | 0.5 | AnimatedNumber counting |
| Slow | 50 | 30 | 1 | Hero dot grid tracking |

### Entry Animations
| Name | Properties | Use |
|---|---|---|
| Card mount | opacity 0→1, y 12→0, 0.35s easeOut | Card entry |
| Stat strip | opacity 0→1, stagger 0.04s | Stat cells |
| Hero text | opacity 0→1, y 40→0, blur 8px→0, stagger 0.08s per word | Landing headline |
| Modal | opacity 0→1, scale 0.95→1, spring (400/30) | Modal entry |
| Toast | opacity 0→1, y -20→0, scale 0.95→1, spring (400/25) | Toast notifications |

### Interactive Animations
| Name | Effect | Use |
|---|---|---|
| Card press | whileTap scale 0.985 | Any GlassCard with onClick |
| Quick action hover | whileHover y -2, spring (400/25) | Dashboard quick actions |
| Sidebar pill | layoutId slide, spring (350/30) | Active nav indicator |
| Refresh spin | rotate 360, linear, infinite while loading | Refresh button |
| Platform bars | width 0%→N%, spring (120/20) | Dashboard view bars |
| Hero 3D tilt | rotateX/Y ±4deg tracking mouse, spring | Landing hero image |
| CTA glow | radial-gradient follows cursor | Landing CTA button |
| Dot grid parallax | x/y ±12px tracking mouse, slow spring | Landing hero background |
| Nav scroll | transparent → blur+border+shadow on scroll | Landing nav |

### Reduced Motion
All spring animations are handled by Framer Motion which respects `prefers-reduced-motion` automatically. CSS animations are explicitly disabled:
```css
@media (prefers-reduced-motion: reduce) {
  .animate-scroll, .animate-blob { animation: none !important; }
}
```

## Shadows
| Use | Value |
|---|---|
| Glass highlight | inset 0 1px 1px var(--glass-highlight) |
| Primary button (light) | 0 1px 3px rgba(0,0,0,0.12) |
| Hero image | shadow-2xl shadow-gray-400/30 |
| Hero reflection | blur-3xl gradient glow below image |
| Modal | shadow-2xl |
| Input focus | ring via var(--input-focus-border) |

## Icons
- **Library:** lucide-react + custom PlatformIcon component
- **Sizes:** w-4 h-4 (inline), w-[18px] h-[18px] (sidebar nav), w-5 h-5 (card headers)
- **Shared icons:** `components/ui/PlatformIcon.tsx` exports TikTokIcon and InstagramIcon

## Stat Display Patterns

### Compact stat strip (dashboard, engagement)
```tsx
<div className="surface-card p-0 overflow-hidden">
  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-x divide-[var(--glass-border)]">
    {stats.map(stat => (
      <div className="flex items-center gap-3 p-4">
        <Icon className="h-4 w-4 shrink-0 {color}" />
        <div>
          <p className="text-xs text-themed-dim">{label}</p>
          <p className="text-lg font-semibold text-themed tabular-nums">{value}</p>
        </div>
      </div>
    ))}
  </div>
</div>
```

### Chart controls (segmented toggle)
```tsx
<div className="flex gap-1 p-1 surface-secondary rounded-lg">
  <button className={active ? "bg-[var(--surface)] text-themed shadow-sm" : "text-themed-dim"}>
```

## Empty States
Always include:
1. A relevant icon (muted)
2. Brief copy explaining what will appear
3. A CTA button guiding to the next action

The shared `EmptyState` component (`components/ui/EmptyState.tsx` — promoted
out of `components/inspiration/` in redesign plan unit 0.4; there is no
re-export shim at the old path) codifies this. Under Ripple V2.1 it is the
**display surface**, the one poster moment in the workspace: the `--loud`
near-black fill, the graticule, the signal trace as a static readout band along
the bottom, a `display-2` headline, body copy on a `.shield` plate, and one
Klein primary carrying the lifted border. Props: `icon?`, `title`,
`description`, `action?`, `className?`. The old `pulsing` prop is gone — it was
a framer-motion `repeat: Infinity` glow, and motion in V2.1 is an event, never
an ambience. Copy should read as a deliberate "not yet", never as a broken
section.

## Section Header Pattern (multi-section pages)
For pages that stack several sections, give each a distinct identity instead of
repeating one generic `icon + title` header. The Inspiration page uses
`components/inspiration/SectionHeader.tsx`:
- **Eyebrow** — `text-[11px] font-semibold uppercase tracking-[0.14em]`, accent-colored, prefixed with a small accent dot
- **Icon chip** — `h-10 w-10 rounded-xl` with a 10%-opacity accent background
- **Title** — `text-xl font-semibold`, one word wrapped in `<em>` rendered as `font-display italic` for emphasis
- **Description** — single `text-sm text-themed-muted` line, `max-w-xl`
- **Meta** (optional) — right-aligned counts / controls

Accent identities: `orange` (live/trending), `blue` (primary/tracked),
`amber` (curated), `violet` (playbook/formats). Drives eyebrow text, dot, and
icon tint.

## Loading Skeletons
Prefer layout-matched skeletons over bare spinners for grid content.
`components/inspiration/SkeletonGrid.tsx` renders placeholder tiles in the same
grid footprint as the real content (no layout shift). The `.skeleton-shimmer`
utility (`globals.css`) adds a sweeping highlight; it is disabled under
`prefers-reduced-motion`.

## Recoverable Errors
Section-level fetch errors should be recoverable inline, not require a page
reload. `components/inspiration/ErrorRetry.tsx` shows the message in a
`--color-danger`-tinted block with a "Try again" button that re-invokes the
fetch.

## Focus States
Every interactive element must show a visible keyboard focus ring:
`focus-visible:ring-2 focus-visible:ring-blue-600/60` (add
`focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]` for
elements on the page background). Inputs wrapped in a styled container use
`focus-within:ring-2 focus-within:ring-blue-600/50` on the wrapper.

## Landing Page Hero
The hero section uses interactive effects:
- **HeroDotGrid** — CSS dot pattern that shifts with mouse via spring physics
- **HeroImage** — 3D perspective tilt (±4deg) tracking cursor, with colored reflection glow
- **HeroCTA** — Radial glow overlay follows cursor across button surface
- **Nav** — Transparent at top, transitions to blur+border+shadow on scroll (>20px)
- **Text** — Words reveal one-by-one with blur-to-sharp + upward motion

All effects are mouse-driven (no effect on mobile — static fallback). Components are in `app/page.tsx` as local functions (HeroDotGrid, HeroImage, HeroCTA).

## Body Background
Clean solid background — no blob gradients:
```css
body {
  background-color: var(--background);
}
```

## Source Files
- `tailwind.config.ts` — custom colors, fonts, animations
- `app/globals.css` — CSS variables, surface/glass classes, themed utilities
- `components/ui/` — all UI primitives
- `components/ui/PlatformIcon.tsx` — shared TikTok/Instagram icons
- `components/ui/GlassCard.tsx` — unified card component (surface + glass variants)

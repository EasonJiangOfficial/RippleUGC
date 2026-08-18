# V2 STATE — 2026-08-08, ongoing autonomous run

## V2 EPIC: feat/ripple-v2-hyper-credits — 2181 files / 27927 tests GREEN, tsc clean
NEVER PUSHED (hard rule). Fully caught up with origin/main (all 8 parity PRs #1261-#1268).

## MERGED INTO THE EPIC SO FAR
 catch-up merge (28 conflicts) | warm->neutral palette | org colours drive V2 accent tokens
 component sweep | empty planner | credits copy | plan-mode assets + editor downloads
 inspiration (niche bar + preparing dead-end) | typography (caps + sidebar scale) | roster grid
 admin revenue (legacy pricing) | contrast-fix (the codex BLOCKER + 2 pre-existing bugs)

## OWNER-VISIBLE DECISIONS ALREADY MADE
 - Ground is NEUTRAL #FAFAFA (owner rejected #F8F5F0 bone AND #FAF9F7). Guard now bounds TOTAL
   CHROMA <= 1 and explicitly re-tests all three rejected grounds, so it cannot be loosened.
 - Charts: 8 distinct hues (was 8 shades of one navy). Guard checks 8 distinct hexes + hues + a
   10-degree minimum separation.
 - Sidebar: label 21px->11px micro-caps, item 18.75px->14px, icon 26px->18px, more rhythm.
 - Typography: heading 18 > body 14 > body-sm 13 > control 12 (NEW) > micro 11. Controls are
   sentence case, never caps. ROOT CAUSE was cn()'s bare twMerge deleting bespoke text-* sizes.
 - Credits copy: credits COVER auto-warmup + posting (1 credit = post + warmup; editing = 4).
 - Editing page -> being folded into the plan flow + planner slideout (REVERSES an earlier owner
   instruction quoted verbatim in EditRequestBoard's docblock; marked superseded, not deleted).

## RUNNING LANES
 v2-editing-inline  — editing into the plan flow + PlannerSlideout, kill the /editing nav
 v2-creators-parity — F1 duplicate "Invite creators" heading; F2 community missing KPI row
 v2-sheets-harden   — stranding bug, 4 bypass paths, uncaught ExternalSheetHandoffError
 v2-edit-gates      — auto-edit gates must block publish past scheduled time; then ask to reschedule
 v2-discord (DONE, unmerged) — membership gate + private channel provisioning

## OWNER ACTION REQUIRED (nothing is blocked on me)
 1. DISCORD has NO UI yet — the link flow is reachable only by URL. Needs a decision on where the
    "Connect Discord" affordance lives. Also 6 manual steps: SERVER MEMBERS intent, re-invite the
    bot WITH MANAGE_CHANNELS (current install link lacks it), add the /link/callback redirect URI,
    set DISCORD_COMMUNITY_GUILD_ID + STAFF_ROLE_IDS on Vercel AND Railway, pre-create a category,
    apply the migration. STRONGLY recommended: point it at a THROWAWAY guild first.
 2. ADMIN REVENUE: apply the migration, then run scripts/backfill-stripe-price-amounts.ts (DRY RUN
    first) with DATABASE_URL + STRIPE_SECRET_KEY. Until then legacy rows show $349 with a
    "List est." badge — deliberately NOT guessed as $49.
 3. SHEETS: 4 env vars still unset (HANDOFF_SHEET_ID / _REFRESH_TOKEN / _TAB, + guild). Feature
    silently falls back to normal auto-publish until set.
 4. SCREENSHOTS — nothing in ANY of this has been seen rendered by an agent.

## KNOWN, NOT FIXED (flagged with evidence)
 - 8 stale contrast ratios in component files other lanes own (EmptyState x2, onboarding/brand,
   tutorial.css, Sidebar, WorkspaceSidebar, WorkspacePersonBreakdown, WorkspaceTrendChart).
 - backgroundCss is genuinely broken for MID-LUMINANCE org grounds (~#6F6F6F): --foreground is
   3.82:1 on the card BEFORE any link is involved. Mathematically unsatisfiable for links too.
   Recommend rejecting such grounds at the settings form.
 - --loud-link token missing; #7C96FF hardcoded in 7 places.
 - enqueueLessonTranscode has the same silent-timeout shape the video mirror had.
 - ProgressLogFreshnessChip uses raw bg-emerald-500.

## CORRECTIONS I MADE TO MY OWN EARLIER CLAIMS
 - The TikTok mirror worker is HEALTHY: 626 successes in 7 days, last one 6h ago. I had read
   `videoMirrorAttemptedAt` (a FAILURE column) as an attempt count and wrongly called it dead.
 - The inspiration player does NOT poll forever — 23 polls / 57.9s, with Retry + Open-on-TikTok.
 - I edited a worktree an agent still owned (v2-typography). It caught me and refused to clobber.
   Rule: require BOTH a clean git status AND an idle agent status. list_agents() said 'running'
   and I acted on the mtime probe alone.

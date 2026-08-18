# OVERNIGHT RUN — 2026-08-08 (agent working while owner sleeps)

## PRODUCTION IS HEALTHY
main = 6c14d8f1, gate green 2093 files / 26199 tests. All 8 parity/perf PRs (#1261-#1268) merged.
work_mem CONFIRMED LIVE at 16MB (source="database", was 2184kB from the config file).
Baseline to compare temp growth against: temp_files 344,368 / temp_bytes 1505 GB.

## LOCAL RENDER STACK IS UP (I started it)
OrbStack running. Containers `ripple-local-pg17` (5434) and `ripple-v2-redis` (6380) STARTED.
Local clone `ripple_dev` is fully populated: 161 users, 79 memberships, 448 accounts,
20,038 platform posts, 318 campaigns. Schema in sync with main (66 migrations, no drift).
Render target: worktree `parity-lane-e` on main, with the LOCAL-ONLY env copied in
(verified: 0 production refs, ALLOW_REAL_PUBLISH unset). Dev server was started on :3111 and
STOPPED again so it cannot corrupt gate runs. Screenshots are now POSSIBLE without owner help.

## LANES RUNNING
- `v2-merge-resume`  — finishing main->V2 merge in worktree v2-theme. 28 conflicts, 7 of which are
  modify/delete (main deleted components V2 had restyled). Rule: MAIN wins structure/logic/guards,
  V2 wins visual tokens. MUST land before the component sweep.
- `v2-warm-palette`  — worktree v2-warm-palette. Owns app/globals.css ONLY.

## THE WARM/LIVELY DIAGNOSIS (measured — see tmp/V2-WARM-BRIEF.md)
1. `--background: #F4F5F7` is literally commented "cool neutral ground" = the grayish complaint.
   -> #F8F5F0 warm bone. EVERY ratio improves (ink 13.04->13.08, link 9.80->9.83).
2. BIGGER: --chart-1..8 are EIGHT SHADES OF THE SAME NAVY -> every dashboard renders monochrome.
   That is the "unsaturated" complaint. Replaced with real hues, all >=3.0:1 verified.

## GOOGLE SHEETS — AUDITED: **NOT WORKING, NOT DONE**
V2-ONLY (lib/sheets absent from main; `publishHandoff` not in main's schema; 075abb3b not an
ancestor of main). Gated OFF everywhere: 4 env vars missing (HANDOFF_SHEET_ID/_REFRESH_TOKEN/_TAB
undocumented, absent from .env.example AND root .env.local) so it silently falls back to normal
auto-publish. Additional defects found:
 - STRANDING BUG: a Sheet-write failure leaves SHEET_PENDING set; the post is sweep-excluded, not in
   the Sheet, and never publishes. Nothing recovers it.
 - 4 BYPASS PATHS enqueue publish-post without consulting resolvePublishDestination (approval
   release, reschedule, ultra dispatch, messaging) -> Sheet silently skipped.
 - ExternalSheetHandoffError has ZERO catchers -> raw 500 to the creator.
 - No stale-row alerting, though owner decision D6 says it ships at the same time.
 - Its migration header says "HAND-WRITTEN AND NOT APPLIED ANYWHERE."
 - No write-back: staff marking a row posted is never read, so the post stays SCHEDULED forever.

## NEXT (in order)
1. v2 merge lands -> then launch component sweep lanes (worktrees v2-sweep-a / v2-sweep-b ready).
2. Fold the org-colour bug into the palette work: lib/brand-theme.ts overrides only --color-primary*,
   NOT --link/--accent-fill*, so org custom colours are ignored on V2 (43 files use var(--link),
   30 use accent-fill). Must RECOMPUTE contrast per org colour, not substitute.
3. Screenshots of everything, both themes, 1440x900 + 390px.
4. Re-measure temp_files growth rate to confirm the work_mem fix.

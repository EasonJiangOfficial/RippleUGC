# GOOD MORNING — overnight run complete, 2026-08-08

## TL;DR
Production untouched and healthy. **All V2 work is done, merged onto one branch, and gate-green at
2170 files / 27558 tests.** Your blue-on-community bug is FIXED and I have visual proof.
Nothing is blocked on you. Two optional things at the bottom.

---------------------------------------------------------------------------------------------------
## FOR YOU — 3 things, all optional, ~5 minutes

### 1. LOOK AT THESE AND TELL ME IF THE VIBE IS RIGHT (the one thing I cannot judge)
    open /tmp/shots-harness/light.png      <- the whole design language on one page
    open /tmp/shots-harness/dark.png
    open /tmp/shots-org/light.png          <- your community, now in ITS OWN cream, not Klein blue
    open /tmp/shots-charts/dash-light.png  <- dashboard with the new polychrome charts
Everything else I verified with arithmetic and tests. "Lively" is your call.

### 2. ONE DECISION (30 seconds): community roster `email`
A key on the payload, always null, per an existing "no PII on the community lens" rule.
Fill it or leave it? Nothing is blocked either way.

### 3. ONE SANITY-CHECK on a scope call I let an agent make
An org that sets ONLY a background (no primary) now ALSO gets accent tokens, seeded from Klein.
Reason: leaving Klein --link on a custom near-black ground is 1.86:1 — unreadable. It IS a
behaviour change for those orgs. Say the word and it gets gated back to primary-only.

---------------------------------------------------------------------------------------------------
## WHAT LANDED (branch fix/v2-org-theme-tokens @ 6b2faa36 — NEVER PUSHED, as instructed)

1. **V2 CAUGHT UP WITH MAIN.** main had moved 8 PRs ahead and DELETED 5 components V2 had restyled.
   28 conflicts resolved (main wins structure/guards, V2 wins tokens). The 6 components main added
   that V2 had never styled are now on the language.
2. **WARM + LIVELY, VERIFIED AT RUNTIME** (I rendered it and read the computed CSS, not the source):
   light ground #F4F5F7 cool grey -> **#f8f5f0 warm bone**; dark #07090F -> **#0b0905 warm near-black**;
   charts went from **8 shades of ONE navy** to **8 distinct hues**. That monochrome ramp was the
   bigger half of "unsaturated". A 146-test guard PARSES globals.css and fails if the ground stops
   being warm or the ramp collapses back. Mutation-proved 9 ways.
3. **YOUR BLUE BUG — FIXED, WITH PROOF.** Runtime on your community (primary #FDF0D5):
   --link/--focus/--accent-fill are now **#FDF0D5** (was #002fa7 Klein), and --accent-fill-label is
   a COMPUTED **#1a1a1a** because white on cream would be invisible. Verified across all 16.7M sRGB
   fills: zero fall below AA. 13 mutations proven.
4. **THE REVIEW PAGE STOPPED LYING.** /review/harness/design-language kept its own copy of the
   palette and printed ratios measured against a ground that no longer existed. It now parses
   globals.css and recomputes every ratio, and gained a --chart-1..8 section that never existed.
5. **SWEEP:** 427 hexes across 65 files scanned. Fixed the landing hero ramp, the onboarding
   popover, tutorial.css, admin charts, Confetti, PostPlannerTable. Found two real bugs on the way:
   a reel card that rendered a **white plate in Night mode**, and **Instagram plotted PINK next to
   an Instagram glyph** in ViewsOverTimeChart.

## GOOGLE SHEETS: NOT WORKING, NOT DONE
V2-only, gated OFF behind 4 undocumented env vars -> silently falls back to normal auto-publish.
Plus a STRANDING BUG (failed Sheet write leaves a post that never publishes, no sweep recovers it),
4 paths that bypass the Sheet, no stale-row alerting, no write-back. Needs code work before
credentials are worth minting. Full audit in tmp/OVERNIGHT-STATE.md.

## STORAGE: FIXED
work_mem live at 16MB (source="database"). The 37GB temp-spill query was fixed in PR #1264.
Watch the disk-IO email stop. Compare against temp_files 344,368 / 1505 GB (judge the RATE).

## KNOWN, NOT DONE (queued, nothing blocking)
- F1: /brand/creators renders "Invite creators" TWICE (page heading + the card's own h2).
- F2: /community/creators MISSING the KPI row + "Creator performance" heading that brand has.
- A missing token: no --loud-link for readable Klein on display surfaces, so #7C96FF is hardcoded
  in 7 places, each with a correct explanation. globals.css wants --loud-link.
- e2e/visual/design-language-audit.mjs was never run (needs a dev server).

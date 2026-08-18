# V2.1 WARM/LIVELY DIRECTION — owner brief, 2026-08-08

Owner: "I don't really like the grayish background, unsaturated. The intent is for creators to use
this platform. I want it to seem more lively... replace the background with a more warm background.
The vibe... should be more like lively, techno, modern, minimal."

## DIAGNOSIS (measured, not opinion)
1. `--background: #F4F5F7` is described in globals.css as a "cool neutral ground". It is literally a
   COOL GREY. That is the "grayish" complaint.
2. `--chart-1..8` are EIGHT SHADES OF THE SAME NAVY (#002FA7, #3E64D4, #00237E, #6688E0, #001A5E,
   #2A52C8, #001040, #4C74DA). Every dashboard therefore renders monochrome. That is the
   "unsaturated" complaint, and it is the bigger of the two.

## THE CHANGE — ground
    --background: #F4F5F7  ->  #F8F5F0   (warm bone)
Contrast IMPROVES on every token, so this is free:
    ink   #1B2A4A  13.04:1 -> 13.08:1
    muted #4E5A72   6.35:1 ->  6.37:1
    dim   #5E6883   5.09:1 ->  5.10:1
    link  #002FA7   9.80:1 ->  9.83:1
Anything currently tinted with COOL ink alpha on the ground must be re-tinted warm or it goes muddy:
    --surface-secondary / --surface-hover / --glass-hover  (rgba(27,42,74,.05/.08))
    --hairline / --gridline / --chart-grid
Cards stay #FFFFFF — white on warm bone reads crisp and is the "modern/minimal" half of the brief.

## THE CHANGE — data viz (this is what makes it feel ALIVE)
Klein stays the anchor (brand identity). The other series become genuine hues:
    --chart-1: #002FA7  Klein      9.83:1
    --chart-2: #0F7C86  teal       4.55:1
    --chart-3: #D6455C  coral      3.97:1   (graphic-only)
    --chart-4: #B4690E  amber      3.89:1   (graphic-only)
    --chart-5: #3B3FD8  indigo     6.69:1
    --chart-6: #7C3AED  violet     5.24:1
    --chart-7: #0B62C4  deep sky   5.43:1
    --chart-8: #B32E7A  magenta    5.38:1
All >= 3.0:1 on the new ground, so every one is legal as a graphic element. #D6455C and #B4690E are
BELOW 4.5:1 — they may fill a bar/segment but must NOT carry small text.
KEEP semantic: --chart-positive #077453 green, --chart-negative #BE123C red. Trend up/down must not
become decorative. KEEP platform brand colours (instagram/tiktok/youtube/facebook) exactly.

## WHAT MUST NOT CHANGE
- Klein #002FA7 stays the primary/link/accent-fill pigment. This is a WARMING + ENLIVENING pass,
  not a rebrand.
- "techno, modern, minimal" still governs: no gradients-everywhere, no drop shadows, no glass, no
  rounded-everything. Structure stays hairlines + frames + flat surfaces.
- Every ratio in docs/design/ripple-v2-visual-spec.md is COMPUTED. Recompute, never eyeball. Update
  the spec's tables in the same commit as the token change.
- DARK THEME: the night palette is a separate computation. Warmth there means a warm-shifted near-
  black, NOT the same hexes. Derive and verify independently; do not copy Day values.
- `--color-primary` is runtime-overridden per org by lib/brand-theme.ts. Do not reason about it
  statically, and do not hardcode it anywhere.

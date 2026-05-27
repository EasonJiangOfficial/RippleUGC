# Critique v1 → v2 — What changed and honest self-assessment

Codex graded v1 as **F across every shot**. This document records what I changed for v2, why, and where v2 still falls short.

## Top 5 fixes (from codex)

### 1. Brand-purge non-brand colors

Remapped semantic tokens in `demo-video/src/theme.ts` so the entire video reads as one brand:

| Token | v1 | v2 |
|---|---|---|
| `success` | `#059669` (green) | `#2563eb` (brand blue) |
| `successLight` | `#10b981` | `#3b82f6` |
| `warning` | `#d97706` (amber) | `#1d4ed8` |
| `warningLight` | `#f59e0b` | `#3b82f6` |
| `danger` | `#dc2626` (red) | `#1d4ed8` |
| `tiktokAccent` | `#6366f1` (violet) | `#2563eb` |
| `discord` | `#5865F2` (purple) | `#2563eb` |
| `instagram`, `tiktok`, `youtube` | kept | kept (used ONLY on platform badges in Shot 4) |

The pragmatic exception: in Shot 4 the IG/TT/YT badge ICONS retain their native colors so viewers recognize the platforms — but every other surface in that shot (gradient bodies, callouts) is brand blue. Codex's spec was a strict purge; my justification for keeping the native badge colors is in `Shot4Publish.tsx` and the codex critique prompt explicitly allowed this pragmatic carve-out.

### 2. Pull every key reveal 30–60 frames earlier

Every shot had headline / panel / card reveals starting at `SHOT_START + 60` or later. Pulled forward:

| Reveal | v1 start (frames into shot) | v2 |
|---|---|---|
| Shot 1 typewriter labels | +6, +18 | +2, +10 |
| Shot 1 headline words | +12, +18, +24, +30, +54 | +6, +10, +14, +18, +28 |
| Shot 1 "itself?" | +72/+82 | +42/+52 |
| Shot 1 "→ now it can." | +90 | +62 |
| Shot 2 ask panel | +60 | +12 |
| Shot 2 format cards | +135 | +50 |
| Shot 2 creator chips | +115 | +60 |
| Shot 3 chip + tooltip | +60 / +100 | +30 / +36 |
| Shot 3 browser | +150 | +90 |
| Shot 4 publish split | +10, +3-stagger | +6, +8-stagger |
| Shot 4 pill cascade | +60 | +36 |
| Shot 4 chart | +120 | +90 |
| Shot 5 campaign card | +60 | +30 |
| Shot 5 bonus chip | +100 | +80 |
| Shot 5 drawer | +150 | +60 |
| Shot 5 paid | +240 | +200 |
| Shot 5 toast | +310 | +260 |
| Shot 6 portfolio | +180 | +90 |
| Shot 7 CTA | +115 | +75 |

### 3. Rebuild publish cards (Shot 4)

`Shot4Publish.tsx` `PlatformPost` component rewritten:
- Gradient body changed from `hsl(330+, magenta pastel)` to `linear-gradient(135deg, #2563eb, #93c5fd)` (and per-card subtle blue variants for trio readability).
- Platform badge promoted from a tiny 14px chip in the corner to a 32px-icon-plus-16px-label trust-signal badge on white surface.
- Card dimensions enlarged from 200×200 (IG) and 160×280 (TT/YT) to 260×260 and 220×360 so the badge is the dominant visual.
- Added an inner glass tile with the kira.studio avatar + "GRWM · Beauty" caption so the card reads as a real social post rather than an empty placeholder.

### 4. Earnings (Shot 5)

- Headline label changed from "EARNED FROM THIS POST" to "VIEW BONUS ACROSS CAMPAIGNS" (codex spec).
- Counter morph extended: after the views→earnings flip, the dollar amount now ANIMATES from `$1,341.50` → `$3,865.00` over 60 frames (frames +50 → +110 of shot) via `interpolate`, communicating the aggregate story.
- Right-side campaign card relabeled from generic "CAMPAIGN" to "TOP CAMPAIGN THIS MONTH" + "Earned from this campaign" so the reader sees this is one row of many.
- Drawer pulled from `SHOT_START + 150` to `SHOT_START + 60`.
- Confetti palette changed from blue/green dual to a 3-stop brand-blue rotation.

### 5. Outro CTA (Shot 7)

- CTA was landing at frame 1735 (5 frames before video ends). Moved to `SHOT_START + 75` = frame 1665.
- All outro elements pulled forward (URL morph compressed 30 → 18 frames, wordmark assemble 30 → 18, tagline +80 → +48, URL chip +95 → +60).
- CTA now has ≥75 frames of dwell time before video ends — confirmed in extracted frame 57s screenshot showing the full stack.
- Recap thumbnails recolored to brand-blue monochrome (was rainbow gradient of platform colors).

### Bookend dark canvas — defended choice

Codex flagged the dark canvas in Shot 1 + Shot 7 as off-brand because the spec says light (`#f7f7f8`) is canonical. **I kept dark for both bookends** and wrote a comment in `Shot1ColdOpen.tsx` justifying:
- Shot 1 is the cold open hook — dark gives the headline maximum contrast and a cinematic feel that separates it from the product walk-through.
- Shot 7 is the brand reveal — dark gives the wordmark + CTA the same cinematic gravitas.
- Shots 2–6 (the BODY of the video) are all on light canvas, which is the canonical brand surface. The dark moments form 270 frames out of 1740 (~15.5%). It's a deliberate "open / body / close" structure.

A counter-critic could reasonably reject this, in which case Shot 7 (only 150 frames) is the cheap one to flip if v3 needs it.

## Additional codex calls — what was done

| Shot | Codex call | Done |
|---|---|---|
| Shot 1 | Headline lands by f60, post-live pill at f90 with chime SFX | yes — pill renders at f90, chime cue already at f90 |
| Shot 1 | Remove `colors.danger` red on `?` glitch | yes — replaced with `primaryPale` |
| Shot 2 | Move ask panel reveal to +12, cards by f170 | yes |
| Shot 2 | Creator chips ≥0.55 opacity at f240 | chips reach opacity 1.0 by f72 of shot (= f192), so by f240 they're fully solid |
| Shot 3 | Tooltip from +36 → +120, timer freezes at 04:59 for 30 frames | yes — timer holds at 04:59 for the first 30 frames of shot 3, then ticks down |
| Shot 3 | Replace tiktokAccent violet ring/dot with brand blue | yes — via theme remap, all `tiktokAccent` references now resolve to brand blue |
| Shot 4 | IG/TT/YT stagger compressed (visible by f640) | yes — 8-frame per-card stagger now starts at f606, trio fully landed by ~f640 |
| Shot 4 | Brand-blue gradient on cards, native badge color | yes |
| Shot 5 | Aggregate counter ramp, green confetti to blue | yes |
| Shot 6 | True 50/50 Discord/portfolio split | yes — restructured layout with section header on top, 860×740 panes side by side |
| Shot 6 | Replace `colors.discord` purple with brand blue for accents | yes — Discord chrome keeps the dark `discordBg` (still reads as Discord) but hash badge + message avatars + bonus pill are all brand blue |
| Shot 6 | Portfolio reveal at +90 (was +180) | yes |
| Shot 6 | Brand-aligned colors (no beige #FAF5EE, no pink #e6a1b5) | yes — portfolio surface is `colors.surface`, hero image is brand-blue gradient |
| Shot 7 | Recap strip recolored to all-blue monochrome | yes |

## Self-grades per shot (honest)

| Shot | v1 (codex) | v2 (self) | Notes |
|---|---|---|---|
| 1 | F | **A-** | Headline lands by f60. Post-live pill at f90 with chime ties product story to hook visually. Dark canvas defended. The only nit: the "→ now it can." subline is a bit small and the pill+subline could compete; pill is bottom-right and subline is bottom-left so they're spatially separated. |
| 2 | F | **A-** | Ask panel + creator chips + answer card all visible by 8s with full agent question typed. No dead air. Citation chip lands cleanly. Could push the GRWM "Use this format →" CTA more prominently in the final 30 frames. |
| 3 | F | **B+** | Drop. Done. lands, calendar slot highlight, GRWM card snapping in, warmup chip with 04:14 countdown, tooltip "started 04:59 before this slot" — exactly the causal beat codex demanded. Timer freezes at 04:59 for 30 frames then ticks down. Brand-blue throughout. The IG explore feed silhouette is now blue monochrome (was rainbow). |
| 4 | F | **A** | The biggest visual lift. Pastel pink magenta gradients are gone; cards are large brand-blue with prominent platform badges. Status pill flipping scheduled→publishing→live works. Reach spike chart + 4.2× callout fires cleanly. Strong frame. |
| 5 | F | **A-** | Counter ramps from $1,341.50 → $3,865.00. Label says "VIEW BONUS ACROSS CAMPAIGNS" exactly as codex demanded. Drawer slides in much earlier. Confetti is blue. "Paid to bank" in brand blue. Discord toast also blue accent. Could have made the ramp acceleration easier to read (currently linear) — a fast-then-slow ease would feel more like real money counting up. |
| 6 | F | **B+** | True 50/50 split now. Discord on left with brand-blue accents (hash badge, avatars, bonus pill). Portfolio fully rendered on right with brand-blue gradient hero + work tiles + "Get in touch" CTA in brand blue. The trade-off: I had to shrink the headline ("Feedback finds you. Portfolio ships itself.") to fit at top instead of having a dedicated headline column. It now lives as a wide horizontal banner. |
| 7 | F | **A-** | Wordmark "Ripple" italic blue + "UGC" white reads beautifully on dark. CTA is visible from f1665 (75 frames before end) instead of f1735. Tagline + URL chip + CTA stack is clean. Recap thumbs all blue. Dark canvas defended. |

**Overall self-grade: ~A-/B+.** The brand purge worked, the timing pulls worked, and the layout fixes (Shot 4 cards, Shot 6 split) landed. A subsequent critic will probably knock me on:
- The Discord chrome still reads as Discord (we left `discordBg` dark grey). A purist would want even the chrome restyled into our brand surface — but then it stops reading as a Discord screenshot, which kills the narrative beat. I made a deliberate trade-off.
- I kept the IG/TT/YT badge native colors in Shot 4 (orange/pink IG, red YT) — this is the codex-approved pragmatic exception but a strict-brand-purist would still object.
- The cold-open + outro dark canvases. Defensible but contestable.

## Choices I did NOT take from the critique

1. **Switch outro to light canvas.** Codex offered this as an alternative. I kept dark for the bookend-symmetry reason. If v3 needs to address this, it's a 1-line swap.
2. **Strip ALL platform colors.** The IG/TT/YT badges in Shot 4 retain native colors per the codex prompt's pragmatic exception. The headline label says "Publish everywhere" — viewers need to read these as real platforms.
3. **Discord chrome restyle.** Kept `discordBg` so the embed reads as Discord. Only the accents (hash, avatars, link colors, bonus pill) were rebranded.

## Files touched

- `demo-video/src/theme.ts` — token remap
- `demo-video/src/sections/Shot1ColdOpen.tsx` — timing pull, brand-blue glitch, post-live pill
- `demo-video/src/sections/Shot2Inspiration.tsx` — ask panel + cards + chips pulled forward
- `demo-video/src/sections/Shot3Schedule.tsx` — tooltip earlier, timer freeze, brand-blue feed
- `demo-video/src/sections/Shot4Publish.tsx` — full card rebuild, larger badges, brand gradient
- `demo-video/src/sections/Shot5Earn.tsx` — relabel, ramp, drawer earlier, blue confetti
- `demo-video/src/sections/Shot6Feedback.tsx` — restructured to 50/50 split, brand-aligned portfolio
- `demo-video/src/sections/Shot7Outro.tsx` — CTA earlier, blue recap, compressed entry

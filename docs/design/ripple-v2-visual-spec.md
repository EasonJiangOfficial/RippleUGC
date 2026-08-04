# Ripple V2 visual spec — Paper · Ink · Klein

Living render: `/review/harness/design-language` (dev only; `?theme=dark` for Night).
Every contrast ratio in this document is computed (WCAG 2.x relative luminance), not eyeballed.

## The ruling on "brave everywhere"

One language everywhere — but bravery is carried by **structure** (type, hairlines, one
pigment, mono numerals, hard edges), not by **decoration** (grain, gradients, interference
fields). Structure goes everywhere, including the 147-row planner. Decoration is legal only
on **loud surfaces**: ink fills — empty states, onboarding moments, marketing, mastheads.

Concretely, brave-everywhere fails and gets this answer instead:

| "Brave" as decoration | Why it fails | The brave-as-structure answer |
| --- | --- | --- |
| Gradient / interference field behind the planner | 147 rows, stared at for hours; texture behind 13px type is noise | Hairline rules, no zebra, tabular mono numerals, Klein spent only on selection + one primary action |
| Grain under body copy | Unreadable at 12–14px, misreads as a dirty screen | Grain only on ink fills, 8% opacity, overlay blend, never under text blocks smaller than display sizes |
| Klein on every interactive element | The accent stops meaning anything; beginners drown | One primary per view; status is typographic; Klein = action, selection, focus, links — nothing else |
| Poster type sizes in the workspace | Density collapses | Display sizes live on loud surfaces and page titles only; workspace runs 13–14px |

This survives the owner's "less" instinct because the system *removes* things: one accent,
one radius (0), one shadow (the plate), no pills, no glass, no ambient motion.

## Color tokens

Klein is **true International Klein Blue `#002FA7`**, not `#2B2BE8`. The brighter blue is a
screen color — adjacent to every 2026 SaaS gradient (and to the `#2563eb` it replaces).
IKB is a pigment with a history; on warm paper it reads as printed ink, which is what the
moodboard (riso, cyanotype) actually depicts. It also measures better: 10.69:1 under white
button labels, 9.46:1 as link text on paper. In the dark, the pigment does not change —
only its *readable* uses lift to `#7C96FF`.

### Paper (light) — `:root` scope

| Token | Value | Use | Measured contrast |
| --- | --- | --- | --- |
| `bg` | `#F2F1EE` | ground (warm paper) | — |
| `raised` | `#FAF9F6` | cards, table frames | — |
| `text` | `#1B2A4A` | body/headings (ink) | 12.59:1 on bg, 13.51:1 on raised |
| `muted` | `#4E5A72` | secondary text | 6.14:1 on bg, 6.58:1 on raised |
| `faint` | `#5E6883` | captions, specs | 4.91:1 on bg |
| `accent` | `#002FA7` | primary fill, links, focus, active nav, selection | link 9.46:1 on bg; white label on fill 10.69:1 |
| `accent-hover` | `#00278C` | primary hover | white label 12.58:1 |
| `hairline` | `rgba(27,42,74,0.14)` | table rules, card borders (decorative) | ~1.30:1 (intentionally sub-3:1; never load-bearing) |
| `border` | `rgba(27,42,74,0.55)` | input/button borders (load-bearing) | 3.33:1 on bg (≥3:1 non-text) |
| `sel` | `rgba(0,47,167,0.08)` | selected row tint | ink text on tint 10.88:1 |
| `loud` | `#1B2A4A` | ink fills: empty states, masthead | chalk `#E9E9E4` on it 11.68:1 |
| `ok` | `#0E7A46` | posted / paid | 4.78:1 on bg |
| `warn` | `#8A5A00` | review / expiring | 5.25:1 on bg |
| `danger` | `#C0311A` | failed / destructive (riso red) | text 5.03:1 on bg; white label on fill 5.68:1 |
| `scrim` | `rgba(27,42,74,0.45)` | modal scrim | — |
| `plate` | `rgba(27,42,74,0.10)` | offset plate shadow | — |

### Night (dark) — `.dark` scope. Its own identity, not a dimmed light theme.

| Token | Value | Use | Measured contrast |
| --- | --- | --- | --- |
| `bg` | `#07090F` | ground (near-black, ink-hued) | — |
| `raised` | `#0D1220` | cards, table frames | chalk on it ≥11.68:1 |
| `elevated` | `#1B2A4A` | modals, popovers, hover surfaces (ink) | chalk 11.68:1 |
| `text` | `#E9E9E4` | chalk | 16.34:1 on bg |
| `muted` | `#A3AABF` | secondary | 8.59:1 on bg, 6.14:1 on elevated |
| `faint` | `#818BA6` | captions | 5.86:1 on bg |
| `accent` (fill) | `#002FA7` | primary button fill — **must carry** `1px solid rgba(124,150,255,0.45)` border: the fill is only 1.86:1 vs bg, the border + label define the shape | white label 10.69:1 |
| `accent-hover` | `#003BD1` | primary hover | white label ≥8:1 |
| `link` / `focus` | `#7C96FF` | links, focus ring, active nav, selection edge (Klein, lifted) | 7.26:1 on bg, 5.19:1 on elevated |
| `hairline` | `rgba(233,233,228,0.13)` | rules | decorative |
| `border` | `rgba(233,233,228,0.42)` | inputs | ≥3:1 on bg |
| `sel` | `rgba(124,150,255,0.14)` | selected row | chalk on tint 13.72:1 |
| `ok` | `#4CC38A` | posted | 8.99:1 on bg, 6.42:1 on elevated |
| `warn` | `#E2B93B` | review | 10.65:1 on bg, 7.61:1 on elevated |
| `danger` | `#F07862` | failed (text/dot) | 7.17:1 on bg, 5.13:1 on elevated |
| `danger` (fill) | `#C0311A` | destructive buttons keep the light fill | white label 5.68:1 |
| `scrim` | `rgba(0,0,0,0.60)` | modal scrim | — |
| `plate` | `rgba(0,0,0,0.45)` | offset shadow | — |

Theme mechanism stays class-based (`.dark`). Selection (`::selection`): Klein 85% + white
in light; lifted-Klein 35% + chalk in dark.

## Accessibility floors (hard gates)

- Body text ≥ **4.5:1**; large text (≥24px, or ≥18.66px bold) ≥ **3:1**; non-text UI
  (input borders, focus rings, icons) ≥ **3:1**. Every token above meets its floor —
  ratios are in the tables; re-measure any new pairing before shipping it.
- Focus: `outline: 2px solid` accent (light `#002FA7`, dark `#7C96FF`), `outline-offset: 2px`,
  on `:focus-visible`, everywhere, no exceptions.
- `prefers-reduced-motion: reduce` ⇒ every decorative animation and transition to `none`;
  loading indicators keep a **static** ripple mark (RippleLoader already does this — do not
  regress it). An interference pattern is exactly what triggers vestibular discomfort:
  the interference field is therefore *static* even for motion-tolerant users.
- Hairlines are decorative only. Anything a user must find (input edge, button boundary,
  focus) uses `border` (≥3:1) or the accent.

## Type

Families: **Inter** (UI voice, already loaded as `--font-inter`), **Geist Mono** (data
voice — every number, date, handle, token, status label). Geist Mono is loaded via
`next/font/google` (self-hosted at build; no runtime CDN, no new dependency). "Inter
Display" is approximated with tracking below; if/when the true Inter Display files are
added, swap them in at the display sizes — the metrics are compatible.

| Style | Size / line / tracking / weight | Use |
| --- | --- | --- |
| display-1 | clamp(56–104px) / 0.94 / −3.5% / 660 | loud surfaces, marketing |
| display-2 | clamp(34–48px) / 1.02 / −3% / 650 | empty-state headlines |
| heading-1 | 32 / 1.1 / −2.5% / 620 | page titles |
| heading-2 | 24 / 1.2 / −2% / 620 | section titles |
| heading-3 | 18 / 1.3 / −1.5% / 600 | card titles |
| body | 14 / 1.55 / 0 / 400–500 | default |
| body-sm | 13 / 1.5 / 0 / 400 | dense UI, table cells |
| mono-data | 12.5–20 / 1.4 / 0 / 400 mono | numerals — **always `font-variant-numeric: tabular-nums`** |
| micro | 11 / 1.4 / +8% / 500 mono caps | labels, statuses, column headers |

## Space, edge, depth

- Spacing scale (4px base): `4 8 12 16 24 32 48 64 96`.
- Radius: **0** everywhere; **2px** only on elements < 24px tall (tags, checkboxes at 1px).
  No pills. The ~12px rounding is gone.
- Depth: one shadow — the **plate**: `6px 6px 0 0 plate` (8px for modals). A printed
  offset, never a blur. Flat is the default; the plate appears on hover-lift and modals.
- Controls: 36px height, 1px borders, 16px horizontal padding.

## Components

- **Buttons**: primary = Klein fill + white label (dark adds the lifted border);
  secondary = 1px `border` outline; ghost = text only; destructive = riso red fill.
  Hover darkens fill / strengthens border (120ms); press translates 1px down.
  One primary per view. Loading state embeds `RippleLoader` (`color="current"`, `hideLabel`).
- **Inputs**: raised bg, 1px `border`, 0 radius; focus = accent border + 1px accent ring
  (plus the global focus outline for keyboard); error = danger border + 13px danger message.
  Labels are micro-caps mono in `muted`.
- **Status**: typographic — 7px square dot + micro mono label in the status color. Never a
  filled pill. Tag variant: 1px current-color border, 2px radius, transparent fill.
- **Tables** (the planner): raised frame, 1px header rule at `border` weight, hairline row
  rules, **no zebra**, hover = 4–5% tint, selection = `sel` tint + `inset 2px 0 0` accent
  edge. Titles in Inter 500 · 13px; handles/dates/counts in Geist Mono 12.5px; views
  right-aligned. On narrow screens the table scrolls inside its own `overflow-x: auto`
  frame; the page never scrolls sideways (verified at 390px: `scrollWidth == 390`).
- **Cards**: raised bg + hairline, 20px padding, flat; interactive cards lift −2px onto the
  plate on hover.
- **Modals**: raised (light) / **ink `elevated`** (dark), hairline border, 8px plate,
  scrim per theme; actions right-aligned, destructive keeps its red.
- **Empty states**: loud surface — ink fill + grain + static single-center ring field +
  display-2 headline + one Klein primary. The only poster moment inside the workspace.
- **Loaders**: `RippleLoader`, unchanged — it already is the motif. It inherits Klein via
  `--color-primary` (`#002FA7` light / `#7C96FF` dark). `animate-spin` remains banned.

## Motif — the ripple as diagram

Concentric rings from one or two drop-points, 1px strokes, opacity falling with radius —
flat and printable, not simulated water. Where it lives (and nowhere else): RippleLoader
(waiting) · the **echo** — a one-shot expanding outline on primary-action hover (feedback) ·
empty-state / masthead ring fields (static, ≤17% opacity) · future data-viz (rings as
radial scales). Never ambient behind working UI.

## Texture

Grain: SVG `feTurbulence` data-URI tile (140px, `fractalNoise` 0.9, saturate 0), `opacity`
0.08, `mix-blend-mode: overlay`, `aria-hidden`. **Only on loud (ink) fills. Never under
body copy, never on rows, never fixed over the whole app** (the Fable full-viewport
overlay is demoted to per-surface).

## Motion

| Duration | Curve | Use |
| --- | --- | --- |
| 120ms | `cubic-bezier(0.2, 0, 0, 1)` | state: hover, press, check, row tint |
| 200ms | same | reveal: modal, slide-out, dropdown |
| 600ms | `cubic-bezier(0, 0, 0.2, 1)` | the echo — one-shot, on intent only |
| — | — | RippleLoader owns its own timeline |

Motion is an event, never an ambience. No parallax, no marquees in the workspace, no
infinite loops outside the loader. Reduced-motion zeroes all of it (see floors).

> **This rule was violated by the page that asserts it, and the violation is instructive.**
> The masthead ring field originally ran `dl-drift 14s infinite alternate` — a permanent
> slow scale. It was correctly guarded for `prefers-reduced-motion`, so it never failed
> accessibility; it failed the *rule*, which is the harder thing to notice. Ambient motion
> is seductive precisely because it looks tasteful in isolation and only reads as noise
> once it is on every surface at once. The field is now static.
>
> Same class of error, same page: the grain overlay was an absolutely-positioned `::after`
> with no `z-index`, so it painted **above** in-flow text rather than behind it — putting
> 8% noise directly on a 15px lede, which is the exact "misreads as a dirty screen" failure
> the texture rule names. Grain now sits at `z-index: 0` behind content, and sub-display
> copy on loud fills carries a `.dl-degrain` plate so no text smaller than display size has
> grain beneath it anywhere in this file.
>
> Both were caught by an automated stop-time review, not by eye. A spec page is copied by
> implementers; a rule it visibly breaks teaches the opposite of what it says.

## Fable disposition (`app/fable/`, `components/fable/`)

- **Kept**: the route-scoped-language pattern (fonts + CSS on one root — this page uses
  it); grain-as-film (demoted to loud fills); mono numerals as a first-class voice;
  near-black dark ground; `RippleLoader` untouched.
- **Translated**: water-as-substance → ripple-as-diagram (flat SVG interference replaces
  WebGL caustics in the product; the marketing landing may keep its canvases — they are
  scoped to `/fable` and don't leak).
- **Killed**: teal `#4AE8C8` — one accent means one, and it dies with the water metaphor
  (status-green covers "positive"); glass, blur shadows, ambient gradients.

# Ripple V2.1 visual spec — Signal · Grid · Klein

Living render: `/review/harness/design-language` (dev only; `?theme=dark` for Night).
Every contrast ratio in this document is computed (WCAG 2.x relative luminance), not eyeballed.

## The revision (V2 → V2.1)

V2 ("Paper · Ink · Klein") read as ink-on-washi: warm cream ground, grain film, and
concentric rings on a deep indigo field. Owner feedback: too oriental — the direction is
**techno, modern, minimal, clean**. V2.1 keeps the discipline (one accent, hairlines,
radius 0, mono numerals, WCAG-measured pairs) and swaps the metaphor: a **precision
instrument**, not a craft object.

- Warm paper `#F2F1EE` → cool grey `#F4F5F7` (rejected as grayish) → bone
  `#F8F5F0` / `#FAF9F7` (rejected) → **neutral `#FAFAFA`**. Owner lock: total
  chroma ≤ 1. "Paper" theme renamed **Day**.
- Grain (feTurbulence film) → the **graticule**: a 28px hairline grid, on instrument
  panels only. Texture is structure, never noise.
- Concentric water rings → the **signal**: the ripple cross-sectioned — one impulse, a
  decaying wave train, plotted as a static SVG trace.
- Brick red `#C0311A` + earthy green `#0E7A46` → cool crimson `#BE123C` + teal `#077453`.
- Offset plate shadows → **frames**: depth is a stronger border plus a second offset
  hairline, never a blur, never a printed offset.

Klein `#002FA7` stays the primary; ink `#1B2A4A` stays the secondary voice (text in Day,
the elevated surface in Night). What changed is deployment, not the pigments.

## The ruling on "brave everywhere"

One language everywhere — but bravery is carried by **structure** (type, hairlines, one
pigment, mono numerals, hard edges), not by **decoration**. Structure goes everywhere,
including the 147-row planner. Decoration is legal only on **display surfaces**: the
near-black instrument panels — empty states, onboarding moments, marketing, the footer bar.

| "Brave" as decoration | Why it fails | The brave-as-structure answer |
| --- | --- | --- |
| Texture behind the planner | 147 rows, stared at for hours; texture behind 13px type is noise | Hairline rules, no zebra, tabular mono numerals, Klein spent only on selection + one primary action |
| Graticule under body copy | Grid lines through 14px text read as interference | Grid only on display surfaces; sub-display text on a grid sits on a solid shield plate (audited) |
| Klein on every interactive element | The accent stops meaning anything | One primary per view; status is typographic; Klein = action, selection, focus, links — nothing else |
| Poster type sizes in the workspace | Density collapses | Display sizes live on display surfaces and page titles only; workspace runs 13–14px |

## Color tokens

Klein is **true International Klein Blue `#002FA7`**, not `#2B2BE8`. The brighter blue is
a gradient color — adjacent to every 2026 SaaS. IKB is a fixed reference point, a pigment
with a patent; on the neutral `#FAFAFA` ground it reads as a plotted signal, not a wash. It also
measures better: 10.69:1 under white button labels, 10.24:1 as link text on the Day ground.
In the dark, the pigment does not change — only its *readable* uses lift to `#7C96FF`.

### Day (light) — `:root` scope

| Token | Value | Use | Measured contrast |
| --- | --- | --- | --- |
| `bg` | `#FAFAFA` | ground (neutral, chroma 0) | — |
| `raised` | `#FFFFFF` | cards, table frames | — |
| `text` | `#1B2A4A` | body/headings (ink — the secondary voice) | 13.62:1 on bg, 14.22:1 on raised |
| `muted` | `#4E5A72` | secondary text | 6.64:1 on bg, 6.93:1 on raised |
| `faint` | `#5E6883` | captions, specs | 5.32:1 on bg |
| `accent` | `#002FA7` | primary fill, links, focus, active nav, selection | link 10.24:1 on bg; white label on fill 10.69:1 |
| `accent-hover` | `#00278C` | primary hover | white label 12.58:1 |
| `hairline` | `rgba(27,42,74,0.14)` | table rules, card borders (decorative) | intentionally sub-3:1; never load-bearing |
| `border` | `rgba(27,42,74,0.55)` | input/button borders (load-bearing) | 3.42:1 on bg (≥3:1 non-text) |
| `sel` | `rgba(0,47,167,0.08)` | selected row tint | ink text on tint 11.80:1 |
| `loud` | `#0C1428` | display surfaces: scope panels, empty states, footer bar | chalk `#E6E8EE` on it 14.95:1; `#A3AABF` 7.90:1; `#7C96FF` 6.69:1 |
| `elevated` | `#1B2A4A` | ink as a surface (used by Night modals) | chalk 11.59:1 |
| `gridline` | `rgba(27,42,74,0.10)` | the graticule on light panels | decorative |
| `ok` | `#077453` | posted / paid | 5.54:1 on bg; white label 5.78:1 |
| `warn` | `#8A5A00` | review / expiring | 5.68:1 on bg; white label 5.93:1 |
| `danger` | `#BE123C` | failed / destructive | text 6.02:1 on bg; white label on fill 6.29:1 |
| `scrim` | `rgba(16,21,30,0.45)` | modal scrim | — |

### Night (dark) — `.dark` scope. Its own identity, not a dimmed light theme.

| Token | Value | Use | Measured contrast |
| --- | --- | --- | --- |
| `bg` | `#07090F` | ground (near-black, cool) | — |
| `raised` | `#0D1220` | cards, table frames | chalk on it 15.22:1 |
| `elevated` | `#1B2A4A` | modals, popovers (ink) | chalk 11.59:1 |
| `text` | `#E6E8EC` | chalk (cool) | 16.23:1 on bg |
| `muted` | `#A3AABF` | secondary | 8.59:1 on bg, 8.06:1 on raised |
| `faint` | `#818BA6` | captions | 5.86:1 on bg |
| `accent` (fill) | `#002FA7` | primary button fill — **must carry** `1px solid rgba(124,150,255,0.45)` border: the fill is only 1.86:1 vs bg, the border + label define the shape | white label 10.69:1 |
| `accent-hover` | `#003BD1` | primary hover | white label ≥8:1 |
| `link` / `focus` | `#7C96FF` | links, focus ring, active nav, selection edge (Klein, lifted) | 7.26:1 on bg, 5.19:1 on elevated |
| `hairline` | `rgba(230,232,236,0.13)` | rules | decorative |
| `border` | `rgba(230,232,236,0.42)` | inputs | 3.52:1 on bg (≥3:1) |
| `sel` | `rgba(124,150,255,0.14)` | selected row | chalk on tint 13.62:1 |
| `loud` | `#0C1428` | display surfaces (shared with Day) | as above |
| `gridline` | `rgba(230,232,236,0.08)` | the graticule on night panels | decorative |
| `ok` | `#3FCFA4` | posted | 10.12:1 on bg |
| `warn` | `#E2C14B` | review | 11.34:1 on bg, 8.10:1 on elevated |
| `danger` | `#F26D7E` | failed (text/dot) | 6.89:1 on bg, 4.92:1 on elevated |
| `danger` (fill) | `#BE123C` | destructive buttons keep the crimson fill | white label 6.29:1 |
| `scrim` | `rgba(0,0,0,0.60)` | modal scrim | — |

Theme mechanism stays class-based (`.dark`). Selection (`::selection`): Klein 85% + white
in light; lifted-Klein 35% + chalk in dark. The display fill `#0C1428` is the same in both
themes — an instrument screen does not change with the room lights.

## Accessibility floors (hard gates)

- Body text ≥ **4.5:1**; large text (≥24px, or ≥18.66px bold) ≥ **3:1**; non-text UI
  (input borders, focus rings, icons) ≥ **3:1**. Every token above meets its floor —
  ratios are in the tables; re-measure any new pairing before shipping it.
- Focus: `outline: 2px solid` accent (light `#002FA7`, dark `#7C96FF`), `outline-offset: 2px`,
  on `:focus-visible`, everywhere, no exceptions.
- `prefers-reduced-motion: reduce` ⇒ every decorative animation and transition to `none`;
  loading indicators keep a **static** ripple mark (RippleLoader already does this — do not
  regress it). The signal trace is *static* for everyone — it is a diagram, not an ambience.
- Hairlines and the graticule are decorative only. Anything a user must find (input edge,
  button boundary, focus) uses `border` (≥3:1) or the accent.

## Type

Families: **Inter** (UI voice, already loaded as `--font-inter`), **Geist Mono** (data
voice — every number, date, handle, token, status label, figure readout). Geist Mono is
loaded via `next/font/google` (self-hosted at build; no runtime CDN, no new dependency).
"Inter Display" is approximated with tracking below; if/when the true Inter Display files
are added, swap them in at the display sizes — the metrics are compatible.

| Style | Size / line / tracking / weight | Use |
| --- | --- | --- |
| display-1 | clamp(56–104px) / 0.94 / −3.5% / 660 | display surfaces, marketing |
| display-2 | clamp(34–48px) / 1.02 / −3% / 650 | empty-state headlines |
| heading-1 | 32 / 1.1 / −2.5% / 620 | page titles |
| heading-2 | 24 / 1.2 / −2% / 620 | section titles |
| heading-3 | 18 / 1.3 / −1.5% / 600 | card titles |
| body | 14 / 1.55 / 0 / 400–500 | default |
| body-sm | 13 / 1.5 / 0 / 400 | dense UI, table cells |
| mono-data | 12.5–20 / 1.4 / 0 / 400 mono | numerals — **always `font-variant-numeric: tabular-nums`** |
| micro | 11 / 1.4 / +8% / 500 mono caps | labels, statuses, column headers, figure readouts |

## Space, edge, depth

- Spacing scale (4px base): `4 8 12 16 24 32 48 64 96`.
- Radius: **0** everywhere; **2px** only on elements < 24px tall (tags, checkboxes at 1px).
  No pills.
- Depth is **structural**, never atmospheric: flat is the default; interactive cards
  sharpen to `border` weight and take a `inset 0 2px 0` Klein edge on hover; modals wear
  the **frame** — a full 1px `border` plus a second 1px hairline at `outline-offset: 5px`,
  like a technical drawing's registration frame. No blurs, no offset plates.
- Controls: 36px height, 1px borders, 16px horizontal padding.

## Components

- **Buttons**: primary = Klein fill + white label (dark adds the lifted border);
  secondary = 1px `border` outline; ghost = text only; destructive = crimson `#BE123C` fill.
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
- **Cards**: raised bg + hairline, 20px padding, flat; interactive cards sharpen their
  border and take the 2px Klein top edge on hover. No lift, no shadow.
- **Modals**: raised (light) / **ink `elevated`** (dark), 1px `border` + offset hairline
  frame, scrim per theme; actions right-aligned, destructive keeps its crimson.
- **Empty states**: display surface — `#0C1428` fill + graticule + the signal trace as a
  readout band along the bottom + display-2 headline + one Klein primary (with the lifted
  border — Klein fill is 1.86:1 against the display fill, so the border defines the shape).
  Body copy on the grid sits on a solid shield plate. The one poster moment in the workspace.
- **Loaders**: `RippleLoader`, unchanged — it already is the motif. It inherits Klein via
  `--color-primary` (`#002FA7` light / `#7C96FF` dark). `animate-spin` remains banned.

## Motif — the ripple as signal

The product is named for a wave; V2.1 draws the physics, not the water. The motif is the
**cross-section**: one impulse at the center, a wave train decaying to both sides
(amplitude falls exponentially with distance), plotted as a 1.5px static SVG polyline on
the graticule, with a dashed drop-line marking the impulse. Where it lives (and nowhere
else): RippleLoader (waiting) · the **echo** — a one-shot expanding square outline on
primary-action hover (feedback) · the masthead figure and empty-state readout band
(static) · future data-viz (traces over grids). Never ambient behind working UI.

## Texture — the graticule

Grain is retired. The only texture is the grid: two `repeating-linear-gradient` hairlines
every 28px in `gridline`, on `.dl-grid` panels only — the masthead figure and display
surfaces. **Never on working surfaces, never under sub-display text**: any text smaller
than display size (32px computed) inside a `.dl-grid` surface must sit on an opaque
`.dl-shield` plate in the surface's own fill.

Enforced by `e2e/visual/design-language-audit.mjs` (successor to the retired grain audit),
which fails closed: it only reports PASS after proving, in **both themes**, HTTP 200, zero
page errors, ≥2 `.dl-grid` surfaces present, >0 text leaves examined, >0 animated elements
examined — and then zero unshielded sub-display text on grids, zero `.dl-grain` /
feTurbulence remnants, and zero `animation-iteration-count: infinite` outside RippleLoader.

## Motion

| Duration | Curve | Use |
| --- | --- | --- |
| 120ms | `cubic-bezier(0.2, 0, 0, 1)` | state: hover, press, check, row tint |
| 200ms | same | reveal: modal, slide-out, dropdown |
| 600ms | `cubic-bezier(0, 0, 0.2, 1)` | the echo — one-shot, on intent only |
| — | — | RippleLoader owns its own timeline |

Motion is an event, never an ambience. No parallax, no marquees in the workspace, no
infinite loops outside the loader (audited — see Texture). Reduced-motion zeroes all of it.

## Fable disposition (`app/fable/`, `components/fable/`) and the V2 kill list

- **Kept**: the route-scoped-language pattern (fonts + CSS on one root — this page uses
  it); mono numerals as a first-class voice; hairline structure and radius 0; near-black
  dark ground; `RippleLoader` untouched.
- **Translated**: water-as-substance → the signal (one impulse, a decaying wave train);
  grain-as-film → the graticule; ink-on-paper → ink type on a cool instrument ground;
  WebGL caustics → static SVG geometry (the marketing landing may keep its canvases —
  scoped to `/fable`, they don't leak).
- **Killed**: warm paper ground + grain overlays (read as washi); concentric-ring fields
  on saturated indigo (read as seigaiha); brick red + earthy green status pairing; offset
  plate shadows; teal `#4AE8C8`; pills, glass, blur shadows, ambient gradients and motion.

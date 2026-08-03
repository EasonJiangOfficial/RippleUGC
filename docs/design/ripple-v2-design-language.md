# Ripple V2 — Design Language

**Status:** DRAFT v1. Written from the owner's 10-board moodboard (2026-08-02);
**six of the twelve open questions answered by the owner 2026-08-03** (§0). The
superseded proposals are struck through in place rather than overwritten — the
reasoning behind a reversal is only legible next to the reasoning it reversed.
Remaining ❓ still gate the build.

---

## 0. DECIDED (owner, 2026-08-03)

| # | Question | Decision |
|---|---|---|
| Q1 | The blue | **Ink blue, NOT Klein.** `#1B2A4A` deep navy-ink — "fountain-pen ink", sober/editorial. Klein `#2B2BE8` is **rejected**. |
| Q3 | Typeface | **Free pairing: Inter Display + Inter body + Geist Mono.** No paid licence. |
| Q5 | Corner radius | **Hard-edged Swiss, 0–2px.** Today's ~12px rounding goes. |
| Q9 | The mark | **UNCHANGED.** No ripple logo redesign. The language applies to type, colour, layout and texture — not identity. |
| Q12 | Scope | **LOUD surfaces first**: landing, auth, onboarding, empty/loading/error. Phase 2 (planner, composer, finance) only after Phase 1 is judged. |
| — | Delivery | **Local branch only, never pushed**, same treatment as the V2 epic. Owner reviews on localhost before anything ships. |

### The consequence nobody asked about, which now needs a decision

Klein blue was going to be **both** the brand colour and the UI accent — it is
electric enough to carry a primary button. `#1B2A4A` is not. At that darkness it
reads as a near-neutral ground, which is exactly why it can flood large areas —
and exactly why it **cannot** double as the button/focus/link accent. White text
on it passes comfortably; the problem is the reverse, that it has no pop against
a dark surface and disappears in dark mode.

So Q-NEW below is now load-bearing: **the system needs a separate accent.** This
was implicit in the "Near-black ink" option's warning and applies at `#1B2A4A`
too, just less severely. Until it is answered, Phase 1 can build type, layout,
radius and grounds — but not the interactive states.

---

## 1. The name

**Post-Swiss Techno.**

Not a style anyone sells under one label — it is a precise intersection of four lineages, and
knowing which four is what keeps us from drifting into generic SaaS:

| Lineage | What it contributes |
|---|---|
| **Swiss / International Typographic Style** | the grid, neo-grotesque type, asymmetric layout, ALL-CAPS metadata, ruthless hierarchy |
| **Post-digital / "blurcore"** | gaussian gradient blobs, moiré, 1-bit dithering, visible grain — digital artefacts used *as* ornament |
| **Cyanotype / riso print** | the specific blue-on-paper materiality; ink that bleeds and stains rather than fills |
| **Techno / rave flyer** (Designers Republic, Warp) | intensity, monospace, numeric callouts, the sense the artefact is *transmitting* something |

Adjacent labels you'll hear: *acid Swiss*, *blurcore*, *neo-brutalist Swiss*, *post-digital
print*. If someone asks in one word: **"Swiss, but the ink is wet."**

---

## 2. The insight that matters most

**The dominant motif across all ten boards is concentric circles and wave interference.**
"ripple 4". "Pixel Symphony / Traces". The radial-spoke marks. The water. The moiré rings.

The moodboard chosen on instinct *is a picture of the product's own name.*

That makes the ripple — a disturbance propagating outward from a point — the core generative
form of the whole system. It is not a logo to place; it is a **rule for making things**:
loading states, empty states, data viz, the mark, hover feedback, backgrounds. One idea, applied
everywhere, is what separates a design language from a coat of paint.

**Semantic gift:** a ripple is *one action, many consequences* — which is literally what Ripple
does. Post once, propagate everywhere.

---

## 3. The hard constraint nobody on a moodboard has to think about

**Every reference here is a POSTER.** A poster is seen once, for three seconds, at arm's length,
and never has to be *used*.

Ripple is a tool a creator stares at for hours, holding data, forms, and dense tables — in
**light and dark**, at **390px and 1440px**, and it must stay legible when someone is tired.

A full-bleed Klein-blue gradient behind a 147-row table is unusable. Grain over 12px body copy
is unreadable. This is the single most common way a beautiful rebrand ruins a product.

**So the language is ZONED.** This is the spine of the whole document:

| Zone | Where | Expression |
|---|---|---|
| **LOUD** | landing page, auth, onboarding, empty states, loading, errors, brand moments, share/OG images | Full language. Gradients, grain, moiré, oversized type, blue floods. Be brave here. |
| **QUIET** | planner tables, composer steps, forms, settings, finance, modals | Swiss half only: grid, type, spacing, one accent. **No gradient behind content. No grain under text.** |
| **ACCENT** | primary buttons, focus rings, selection, active nav, charts, progress | Where the blue earns its keep — small, saturated, deliberate. |

A creator should feel the brand at the edges of the work and never fight it inside the work.

---

## 4. Colour — proposed

Derived from the boards; ❓ marks need confirmation.

### Core

| Token | Value | Notes |
|---|---|---|
| ~~`blue/klein`~~ | ~~#2B2BE8~~ | **REJECTED 2026-08-03.** Owner: *"I'm more thinking of an ink blue instead."* |
| `ink/blue` | **#1B2A4A** | **THE colour.** Deep navy-ink — fountain-pen, sober, editorial. Near-neutral, so it can flood large areas. |
| `ink/blue-deep` | #121D34 ❓ | pressed states, dark-mode fills — derived, needs confirming |
| `ink/wash` | #E9ECF3 ❓ | selection, hover tint, quiet fills — the tinted-paper end of the ramp |
| `accent` | ❓ **UNDECIDED — see Q-NEW** | `#1B2A4A` is too dark to serve as the interactive accent. Buttons, focus rings, links and active nav need their own colour. |
| `paper` | **#F2F1EE** ❓ | warm off-white, NOT pure white — the cyanotype ground. Still open (Q2). |
| `ink` | **#0A0A0B** | near-black, matches today's dark bg |
| `chalk` | #FFFFFF | reserved for type ON ink/blue |

**Contrast, recalculated for the decided colour.** White on `#1B2A4A` is roughly
**13:1** — far more headroom than white on Klein (~4.6:1, which would have been
tight enough to forbid small or light type). That is the upside of the darker
choice: type on the brand ground is now comfortably safe at any size. The cost
is that the same darkness removes it from accent duty.

**Deliberate note:** the moodboard's white is a *warm paper* off-white, not `#FFFFFF`. That single
choice carries most of the print feeling. Today's light surface is `rgb(247,247,248)` — a cool
grey. Warming it is a one-token change with an outsized effect.

### Accent

The boards use exactly one hot accent, extremely sparingly — small red/orange squares against
blue. **Recommend: adopt one, use it almost never.**

| Token | Value | Use |
|---|---|---|
| `signal` | #FF3B14 ❓ | destructive, live/recording, overdue. Nothing else. |

### Semantic
Success/warning/danger must survive the rebrand — ❓ see Q's. A palette this saturated makes
conventional green/amber look alien, so they likely need re-tuning rather than reuse.

**Contrast is non-negotiable.** A button at 1.24:1 shipped in this codebase and had to be fixed.
Every pairing here gets checked at **4.5:1 body / 3:1 large** before it lands. Klein blue on
paper is fine; **white on Klein blue is ~4.6:1 — passing but tight**, so it must not be shrunk
below 16px or thinned below medium weight.

---

## 5. Typography — proposed

The boards are unmistakably **neo-grotesque**: Helvetica Now / Neue Haas / Suisse Intl lineage.
Tight tracking, enormous scale contrast, no decorative faces anywhere.

| Role | Proposal |
|---|---|
| **Display** | A true neo-grotesque with tight apertures. ❓ Suisse Intl (paid), Neue Haas (paid), or **Inter Display / Geist** (free, closest defensible) |
| **Body** | Same family, regular/medium |
| **Metadata / numeric** | A **monospace** — the boards use mono constantly for dates, indices, "2/100", "N of XXX". This is a huge part of the feel and it is cheap to adopt. ❓ Geist Mono / JetBrains Mono |

Rules taken straight from the boards:
- **ALL CAPS + wide tracking** for labels and eyebrows (`FOR BRANDS`, `UP NEXT`, `POSTED`)
- **Tight negative tracking** on display sizes — the posters set headlines almost touching
- **Extreme scale jump** — no timid middle sizes; either it's a headline or it's small
- **Tabular numerals everywhere** money or counts appear
- Sentence case for body. The caps are punctuation, not paragraphs.

---

## 6. Texture, form, motion

### The four techniques, ranked by how well they survive contact with a product

1. **Blur gradient** — soft, diffused blue forms. Safest and most versatile. Backgrounds for
   LOUD zones, hero fields, empty states. Cheap in CSS (`radial-gradient` + `filter: blur`).
2. **Concentric ripple / moiré** — the brand motif. Loaders, empty states, the mark, data-viz
   accents. Renders crisply at any size as SVG.
3. **Halftone / 1-bit dither** — striking, and dangerous at UI scale: it shimmers on scroll and
   wrecks small text. Confine to fixed imagery and OG cards. ❓
4. **Grain / noise** — a single low-opacity tiled PNG or SVG turbulence over LOUD surfaces only.
   **Never under body copy.** ❓ intensity

### Shape
The boards are geometric and hard-edged: circles, arcs, rectangles, few rounded corners.
Ripple today is fairly round. ❓ Q — this is one of the biggest visual levers.

### Motion
A ripple is *propagation*. Motion should read as something spreading outward from where the user
acted: press → expand; save → pulse outward; load → concentric sweep instead of a spinner.
Respect `prefers-reduced-motion` — an interference pattern is exactly the kind of thing that
triggers vestibular discomfort.

---

## 7. Dark mode

The boards are overwhelmingly **light** — blue on paper. But several of the strongest marks are
**white on pure black**, which is a genuine dark identity, not a derivation.

So dark mode is not "invert the light theme". Proposal: **ink ground, chalk marks, blue as the
single accent** — closer to the black-square logo pins than to a dimmed version of the light UI.
❓ Q.

---

## 8. What this replaces

Applied at the **token layer**, never screen by screen. The app already themes through tokens
(`text-themed`, `text-themed-muted`, surface vars, class-based `.dark`), so changing tokens
restyles everything coherently. Redesigning page-by-page is how you end up with three blues.

Rollout, in order: **tokens → LOUD surfaces → QUIET surfaces → the mark**.
❓ Does the logo change? That decision gates the rest.

---

## 9. Open questions

**Six answered** (see §0). Six remain, plus one the ink-blue decision created.
Each is genuinely a fork, not a detail.

| # | Status |
|---|---|
| 1. Which blue | ✅ **`#1B2A4A` ink blue.** Klein rejected. |
| 3. Display typeface | ✅ **Inter Display + Inter + Geist Mono**, free. |
| 5. Corner radius | ✅ **Hard-edged Swiss, 0–2px.** |
| 9. Logo/mark | ✅ **Unchanged.** |
| 12. Scope | ✅ **LOUD surfaces first**, Phase 2 gated on review. |
| — Delivery | ✅ **Local branch, never pushed.** |

### Still open

- **Q-NEW ❓ (created by the ink-blue decision, now blocking) — what is the ACCENT?**
  `#1B2A4A` cannot carry buttons, focus rings, links or active nav; it is a
  ground, not a signal. Options: (a) a brighter blue drawn from the same family,
  (b) the `signal` red/orange promoted from destructive-only to primary accent,
  (c) chalk-on-ink inversion as the primary button treatment, no colour at all.
  **Phase 1 cannot build interactive states until this is answered.**
- **Q2 ❓** Warm paper `#F2F1EE`, or stay cool grey? (Recommend warm — it carries
  most of the print feeling and it is a one-token change.)
- **Q4 ❓** Adopt monospace for all metadata and numerics? (Geist Mono is already
  chosen; this is only about how widely it is applied.)
- **Q6 ❓** Grain — everywhere in LOUD zones, or hero only?
- **Q7 ❓** Halftone/dither — in the product at all, or marketing/OG only?
- **Q8 ❓** Dark mode — ink+chalk as its own identity, or a dimmed light theme?
  (Note: with the mark unchanged and the ground now near-navy, dark mode is
  closer to "already halfway there" than it was under Klein.)
- **Q10 ❓** How brave in QUIET zones — pure Swiss restraint, or let some blue in?
- **Q11 ❓** Semantic colours — re-tune green/amber against ink blue, or keep
  conventional? (Less urgent than under Klein: a navy ground clashes far less
  with conventional semantics than an electric blue would have.)

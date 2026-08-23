# Ripple × Linear — the redesign contract

> Read this before touching a pixel. Every agent on this branch follows it.
> Branch: `v2-redesign`. Owner brief, 2026-08-23.

## What the owner asked for, verbatim

> "design it to match a new design language of this website, linear. I like the
> blue that we have going on. Keep that... I wanted it to look more professional.
> I wanted it to look smoother and easier to use for creators. It needs to look
> really minimal and really clean, with some hints of the design profile we have
> going on with the blue techno modern stuff"

## The four decisions the owner made

| Question | Answer |
|---|---|
| Themes | **Both, equal care.** Dark is not the only mode. Light gets the same design effort. |
| Accent | **Blue is the ONLY chromatic accent.** It takes acid lime's exact role. |
| Scope | Creator app **+** org/admin surfaces **+** marketing and auth. **NOT** the portfolio-maker output. |
| Density | **Compact everywhere, Linear-faithful.** 8/12px paddings, 13-15px text. |

---

## 1. The core idea

Linear treats **darkness as a substrate, not a theme**. Geometry does the work
shadows usually do. Type is crisp and tight, weights stay low (400-510, never
bold), borders are hairline, and exactly one chromatic element per view signals
action.

Ripple keeps that discipline and swaps the accent. **Where Linear uses acid lime
(#e4f222), Ripple uses its blue.** Nothing else is chromatic.

The "techno modern" feeling the owner likes survives through the blue itself,
the tight tracking, and the precision of the geometry. It does NOT survive
through glows, gradients, or neon. Those read as amateur at this density.

## 2. Both themes, one token set

The system is **token-first**. `app/globals.css` already has a shadcn bridge
where `--primary` maps to `--color-primary`. Retheme the tokens; the surfaces
follow. Never hardcode a hex in a component.

### Dark (Linear's values, unchanged)

```
--surface-0   #08090a   page canvas
--surface-1   #0f1011   cards, nav containers
--surface-2   #161718   elevated panels
--surface-3   #23252a   interactive tint, ghost fills

--border-hairline  #23252a
--border-strong    #383b3f

--text-primary  #ffffff
--text-body     #d0d6e0
--text-muted    #8a8f98
--text-faint    #62666d

--accent        #3b82f6   the ONLY chromatic action colour
--accent-fg     #ffffff
```

### Light (Ripple's invention — Linear has no light mode)

Same principles translated, NOT an inversion. Hairline borders instead of
shadows. Tight tracking. Low weights. One accent.

```
--surface-0   #f1f2f4   page canvas
--surface-1   #f8f9fa   cards, nav containers
--surface-2   #ffffff   elevated panels  <- white is the TOP rung
--surface-3   rgba(9,9,11,0.04)  interaction tint, not a fourth rung

--border-hairline  rgba(9,9,11,0.10)
--border-strong    rgba(9,9,11,0.16)

--text-primary  #08090a
--text-body     #3d434c
--text-muted    #6b7280
--text-faint    #9299a3

--accent        #2563eb   deeper for contrast on white
--accent-fg     #ffffff
```

**White is the TOP of the light ladder, not the second rung.** This corrects an
error in the first draft of this spec, caught by gauntlet round 1.

The first draft said canvas `#fcfcfd` and cards `#ffffff`. That makes white rung
1 of 4, so rungs 2 and 3 have nowhere to go but back DOWN. Measured:

```
dark    #08090A -> #0F1011 -> #161718 -> #23252A    strictly up
light   #fcfcfd -> #ffffff -> #f7f8f9 -> #eef0f2    up 1, down 3, down 4
```

A nested panel therefore read **raised in dark and sunken in light** - one
component with two opposite meanings, inherited by every surface built on it.
Worse, rung 0 to rung 1 was 3 values out of 255, which is invisible: a card had
no body at all, only a hairline, and that hairline was too faint to carry it.

Dark elevates by getting lighter. Light elevates by getting **whiter**, and it
needs room beneath white for every rung to fit. Hence a canvas at `#f1f2f4`.
Treat `--surface-3` as an interaction tint layered ON a rung, not a rung itself.

### Semantic colours (both themes)

Status colours exist because a UI must communicate failure, not because the
palette wants variety. Use them ONLY for state, never for decoration or emphasis.

```
success  #27a644 dark / #16803c light
danger   #eb5757 dark / #dc2626 light
warning  #d99e2b dark / #b45309 light
```

### Charts are the one exception, and this is a RULING, not a preference

**Gauntlet round 4 ruling, 2026-08-23.** The first draft of this spec said chart
series stay monochrome. That was wrong, and it produced a measurable failure:
eight tints of one blue gave `--chart-8` at **1.75:1 against white** (invisible
on a white card) and four series pairs under **1.35:1 from each other**
(indistinguishable as thin lines).

One hue yields roughly five usable lightness steps above the 3:1 non-text floor.
Eight is not reachable. The rule and the requirement could not both hold.

**The reference does not follow the monochrome rule either.** Linear's own
scatter plot uses two clearly different hues, blue and red-orange. The build had
adopted a discipline stricter than the thing it is measured against, and paid
legibility for it.

So, explicitly:

- **Blue remains the ONLY accent for ACTIONS.** One filled blue element per
  view, active nav, focus rings, links. That rule is untouched.
- **Charts may use additional hues, because their job is different.** A chart
  encodes categories; it does not signal where to click. Keep them low
  saturation so they never compete with the action blue: blue first, then teal,
  then violet, then amber.
- **Every series must clear 3:1 against its own background** and be
  distinguishable from its neighbours. Verify by measurement, not by eye.
- **If five monochrome steps are enough, use five.** Reach for a second hue only
  when the data genuinely has more categories than that.

## 3. Type

**Inter** for everything UI. **A mono** (JetBrains Mono or the repo's existing
choice) only for IDs, keyboard shortcuts and technical metadata — never headings,
never marketing copy.

Turn on the alternate glyphs. This is not optional; it is a large part of why
Linear looks like Linear:

```css
font-feature-settings: "cv01" on, "ss03" on, "zero" on;
```

### Scale

| Role | Size | Weight | Line height | Tracking |
|---|---|---|---|---|
| Display | 72 | 510 | 1.0 | -0.022em |
| Hero | 64 | 510 | 1.0 | -0.022em |
| Section heading | 48 | 510 | 1.0 | -0.022em |
| Subheading | 32 | 400 | 1.13 | -0.022em |
| Heading | 24 | 400 | 1.33 | -0.012em |
| Body emphasis | 20 | 590 | 1.33 | -0.012em |
| Body | 16 | 400 | 1.5 | 0 |
| Body small | 15 | 400 | 1.6 | -0.011em |
| Caption | 13 | 400 | 1.2 | 0 |
| Label | 12 | 400 | 1.4 | 0 |
| Micro | 10 | 510 | 1.5 | 0 |

**Nothing above weight 590. Ever.** No 700, no bold. If something needs
emphasis, use size, colour, or 590 — not weight.

## 4. Shape and space

```
radius   cards 12px · buttons 6px · inputs 6px · badges 4px · pills 9999px
```

Those five are the entire radius vocabulary. **No 16px+ on cards.**

```
spacing  4 · 8 · 12 · 16 · 20 · 24 · 32 · 48 · 64 · 96
element gap 8px · card padding 24px (compact panels 12px) · section gap 96px
```

Compact means: buttons `8px 12px` or `10px 16px`, inputs `12px 14px`, badges
`0 6px`, nav items `8px 12px`.

**Mobile touch targets stay at least 44px tall** regardless of visual compactness.
Pad the hit area, not the visual box.

## 5. Elevation comes from borders, not shadows

This is the single most important rule and the easiest to break.

- Separate surfaces with **hairline borders** and the surface ladder.
- Inner inset borders (`box-shadow: inset 0 0 0 1px var(--border-hairline)`)
  define card edges.
- The only real drop shadow in the system is on floating overlays (dropdowns,
  popovers, modals, toasts) where the element genuinely floats above the page.
- **No glows. No coloured shadows. No gradient buttons. No gradient cards.**

## 6. The accent is a flashlight

- **One filled blue element per view.** The single primary action.
- Everything else neutral: ghost buttons (transparent + hairline border),
  text buttons, greyscale badges.
- Blue also does: active nav indicator, focus ring, selected state, a link.
- Blue is NEVER: a card background, a decorative band, a body text colour, a
  chart's only reason for existing.

If a screen appears to need two blue buttons, one of them is not primary.

## 7. Hard constraints inherited from this repo

These are not style preferences; they will break the build or the product.

- **Tailwind 3.4.19**: `bg-[var(--x)]/NN` compiles to **ZERO CSS** silently.
  Use `color-mix(in srgb, var(--x) NN%, transparent)`.
- **`darkMode: "class"`** — `prefers-color-scheme` does nothing. Theme comes
  from the `dark` class and `localStorage.theme`.
- **`animate-spin` is banned repo-wide.** Use `RippleLoader`.
- **No em dashes in user-facing copy.**
- `components/shadcn/*` is the live kit. `components/ui/*` (PascalCase) is
  deprecated and being retired. Build on shadcn; migrate old-kit usages when a
  surface you own touches them.
- Every colour must come from a token so both themes flip together. A hardcoded
  hex is a bug even if it looks right in one theme.

## 8. What "professional and easy for creators" means here

The owner's words. Concretely:

- **Fewer, calmer surfaces.** One focal point per screen.
- **Information density without noise.** Compact spacing, but generous
  whitespace between groups. Density comes from tight rhythm, not from cramming.
- **Legible hierarchy at a glance.** A creator scanning their planner should
  find the next action without reading.
- **Nothing decorative that does not carry information.** No ornament, no
  gradient flourish, no icon that repeats the label beside it.
- **Real product UI is the texture.** Linear's visual interest comes from its
  own interface: cards, boards, tables. Ripple's should come from the planner,
  the composer, the analytics. Not from illustration.

## 9. Definition of done for a surface

A surface is finished when ALL of these are true:

1. Every colour comes from a token. `git grep` your files for hex literals.
2. It renders correctly in **light AND dark**, checked by eye, not assumed.
3. It renders at **1440px and 390px**, with no horizontal scroll and no
   overlap.
4. Exactly one filled blue element, or zero.
5. No weight above 590, no radius above 12px on a card, no decorative shadow.
6. Touch targets on mobile are at least 44px.
7. Empty, loading and error states are designed, not left default.
8. Screenshots taken, **read by eye**, and judged in the report.

## 10. Working rules on this branch

- Branch `v2-redesign`, local. **Do NOT push to origin and do NOT open PRs**
  unless the owner says so. This branch is for them to look at in the morning.
- Commit often and in coherent pieces. A stall must never cost hours of work.
- Full gate before each commit batch: `tsc --noEmit` then the FULL
  `npx vitest run` redirected to a file. `Errors N` with zero failed tests
  still exits 1.
- `app/admin/components/__tests__/admin-inspiration-tab-review-queue.test.tsx`
  is a known CPU-starvation flake. Re-run it alone before believing it.
- If you start a dev server, use a unique port and **kill it when done**.
  Orphan dev servers took this machine to load 79 and stalled two agents.
- Never touch `prisma/schema.prisma`. This is a visual pass; no migrations.
- Do not change behaviour. If a redesign requires a logic change, say so in
  your report rather than doing it quietly.

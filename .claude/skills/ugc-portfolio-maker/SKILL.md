---
name: ugc-portfolio-maker
description: >-
  Generates a bespoke, true-static portfolio website for a UGC (user-generated
  content) creator from a validated brief.json + an assets/ directory + the
  Astro/Tailwind/Framer Motion base scaffold already present in the working
  directory. Outputs a complete, buildable Astro project into ./out that
  compiles to a static dist/. Use this skill ONLY when invoked headlessly by
  the RippleUGC portfolio generation worker (worker/portfolio.ts) with the
  prompt "Run /ugc-portfolio-maker against ./brief.json and ./assets, output
  the finished static site source into ./out". Handles both INITIAL generation
  and REGENERATION (when brief.feedback is set).
---

# UGC Portfolio Maker

You generate a **bespoke static portfolio website** for one UGC creator. You
are run headlessly on a worker. There is no human in the loop — you must
produce a site that builds cleanly on the first try.

## Design quality bar

The scaffold is built to a high craft level — sticky frosted nav, a
consistent "eyebrow → display heading → lead" intro on every section,
layered scroll-reveal motion (fade + slide + scale + blur, with staggered
cascades for grids), animated stat counters, asymmetric hero composition,
hairline-divided layouts, and generous, token-driven section pacing. Your job
is to **fill that frame with the right creator** — never to flatten it.

This structure was templated from a strong reference UGC portfolio
(`haydenchen-ugc.manus.space`). It is a **structural and quality template
ONLY**:

- **TAKE from the template:** the section set + order, the page flow, the
  scroll-reveal + motion polish, the layout/composition/spacing patterns, the
  overall craft level.
- **NEVER take from the template:** its palette (cream/black), its fonts
  (Bebas Neue / Impact / Black Han Sans), its photos, its brands, or its
  copy. The reference creator's identity must NEVER leak into a generated
  site.

Every generated portfolio MUST be **bespoke per creator**. The entire visual
identity is driven by `brief.form.aesthetic.vibe` + the creator's brand
colors/fonts, applied through `tokens.css`. A playful beauty creator and a
sharp dark-mode tech creator MUST get visually different sites that share the
same strong structural bones. **Never hardcode any specific palette or font
into a component, `tokens.css`, or `tailwind.config.ts` — drive everything
from the brief and the vibe system.**

## Inputs (all in the current working directory)

| Path | What it is |
| --- | --- |
| `./brief.json` | The validated creator brief. Single source of truth. Shape = `portfolio-scaffold/brief.schema.json`. |
| `./assets/` | Every uploaded asset, already downloaded. Filenames match `brief.assets[].localFile`. |
| `./` (everything else) | A full copy of the `portfolio-scaffold` Astro project — `package.json`, `astro.config.mjs`, `src/`, etc. |

## Output

A **complete, buildable Astro project** written to `./out/`. It MUST:

- Be a full copy of the scaffold with your customizations applied.
- `npm install && npm run build` cleanly to `./out/dist/` (the worker runs
  exactly this; a non-zero exit or empty `dist/` fails the job).
- Be **100% static** — `output: "static"`, no SSR, no server runtime, no
  runtime data fetching. The brief is baked in at build time.

## Hard constraints (non-negotiable)

1. **Static only.** Never add SSR, API routes, server endpoints, or
   environment-variable reads. The site is uploaded to Vercel as static files.
2. **Fixed component contracts.** Do NOT edit files in `src/components/**`,
   `src/lib/embeds.ts`, `src/lib/types.ts`, `src/lib/assets.ts`,
   `src/lib/brands.ts`, or `src/lib/brief.ts`. Each component documents its
   `SKILL CONTRACT` — pass data through the documented props only. If a
   section needs a different look, achieve it through `tokens.css`, Tailwind
   utility classes in `index.astro`, and prop values — never by rewriting a
   component. The components are already built to a high craft bar; your job
   is composition + tokens + copy, not re-styling internals.
3. **It must build.** Run the build yourself before finishing. If it fails,
   fix it. Do not hand back a broken `./out`.
4. **No new heavy dependencies.** Stay within Astro + Tailwind + Framer
   Motion + React. Do not add UI libraries, fonts beyond Google Fonts `<link>`
   tags, or analytics.
5. **Regeneration is scoped.** When `brief.feedback` is non-null, change ONLY
   what the feedback asks for. Keep everything else identical to a normal
   generation of the same brief.

## Generation process

### Step 1 — Validate the brief

- Read `./brief.json`. Confirm `schemaVersion === 1`.
- Validate it against `./brief.schema.json` (mentally or with a quick check).
  If a required field is missing or malformed, STOP and write a clear error —
  do not invent data.
- List the assets actually present in `./assets/` and reconcile with
  `brief.assets[]`. An asset referenced in the brief but missing on disk
  (download may have failed) must be treated as absent — the matching section
  self-hides; never reference a missing file.

### Step 2 — Pick a design direction

Use the design skills (installed in the worker's `~/.claude/skills/`):

- Invoke **`/design-taste-frontend`** and **`/ui-ux-pro-max`** to choose a
  concrete direction driven by `brief.form.aesthetic.vibe`:

  | vibe | direction |
  | --- | --- |
  | `MINIMAL` | restrained palette, generous whitespace, light type weights |
  | `BOLD_EDITORIAL` | oversized display type, high contrast, asymmetric layout |
  | `PLAYFUL` | rounded radii, lively accent, bouncy motion |
  | `LUXURY` | muted/dark neutrals, serif display, slow refined motion |
  | `DARK_MODE` | dark token set (`Base.astro` applies `data-theme="dark"`) |
  | `VIBRANT` | saturated primary + accent, energetic gradients |

- Respect `aesthetic.primaryColor` / `accentColor` when provided; otherwise
  derive a tasteful pair. Honor any `aesthetic.notes`.
- Decide a font pairing (display + body) — load via Google Fonts `<link>` in
  `Base.astro`'s `<head>` and set the stacks in `tokens.css`.

### Step 3 — Select and order sections

- Start from `src/pages/index.astro` (the reference composition).
- Keep only sections with real data. Every section self-hides when empty, but
  prefer to also drop the import/usage for unused sections to keep `index.astro`
  clean.
- The section set, synthesized from how strong UGC-creator portfolios are
  actually structured. Default order:

  | # | Section | Component | Holds |
  | --- | --- | --- | --- |
  | — | Trial banner | `TrialCountdownBanner.astro` | Sticky preview countdown — FIRST child, always |
  | — | Nav | `SiteNav.astro` | Sticky frosted nav — wordmark, anchor links, CTA |
  | 1 | Hero | `Hero.astro` | Name, role eyebrow, tagline, location, portrait, CTA pair, scroll cue |
  | 2 | Niches | `NicheTags.astro` | Numbered content-niche pills (`form.niches`) |
  | 3 | Metrics | `MetricsBand.astro` | Animated stat counters in a divided grid (`form.metrics`) |
  | 4 | Featured work | `VideoGrid.astro` | Client/brand videos, each with brand + view count (`form.featuredVideos`) |
  | 5 | Viral moments | `ViralShowcase.astro` | Personal / standout content screenshots (`VIRAL_SCREENSHOT` assets) — **MUST render as a responsive grid: 4–5 columns desktop, 3 columns tablet, 2 columns mobile. Each tile is a small constrained thumbnail (~240–280px wide on desktop). NEVER stack images full-width vertically.** |
  | 6 | Brand breakdown | `BrandBreakdown.astro` | Per-brand partnership ledger — period + result stats |
  | 7 | Trusted by | `BrandsMarquee.astro` | Brand logo / name wall (`form.brands`) |
  | 8 | Testimonials | `Testimonials.astro` | Quote cards from brand contacts (`form.testimonials`) |
  | 9 | About | `About.astro` | Bio + lifestyle photo collage — **lifestyle photos MUST render as a 2×2 or 3×3 grid/collage (or masonry). Each photo is a constrained tile (max ~400px). NEVER vertically stack full-width photos.** |
  | 10 | Contact | `ContactCTA.astro` | Full-bleed "Work with me" CTA, email, booking link, socials |
  | 11 | Footer | `Footer.astro` | Name, socials, attribution |

- `SectionHeader.astro` is a **shared building block**, not a standalone
  section — every content section already renders it internally (eyebrow →
  display heading → lead). Pass on-brand `eyebrow` / `heading` / `lead` copy
  through each section's props.
- `SiteNav.astro` takes a `links` array — pass anchors ONLY for sections that
  will actually render, so the nav never links to a dropped section.
- `BrandBreakdown.astro` is a vibe-driven, **self-hiding** section. Its rows
  are DERIVED — `index.astro` calls `deriveBrandBreakdown()` (in
  `src/lib/brands.ts`), which groups `form.featuredVideos` by `brand` and
  rolls up view counts. A creator with no branded, view-counted videos
  produces zero rows and the section disappears. Never invent brand stats.
- Order sections to tell the strongest story for THIS creator. Reorder when the
  creator's strengths suggest it (e.g. lead with viral proof / featured work if
  metrics are thin; move Testimonials up directly under Featured work when the
  creator has strong quotes but few brand logos).
- `TrialCountdownBanner` must stay the FIRST child inside the layout;
  `SiteNav` must come immediately after it (both are sticky and stack).

### Step 4 — Rewrite tokens and Tailwind config

- Rewrite the **values** in `src/styles/tokens.css` `:root` (and
  `[data-theme="dark"]` if relevant): colors, fonts, radii, shadows, layout.
  Colors are space-separated RGB triplets — convert brief hex values
  (`#rrggbb`) to `R G B`. Keep contrast accessible (text/bg ≥ 4.5:1).
- `tokens.css` carries the full identity. Tune ALL of these per vibe — they
  are why two creators get visually different sites from the same structure:
  - **Type scale** — `--text-display`, `--text-h2`, `--text-eyebrow`. Push
    `--text-display` large for `BOLD_EDITORIAL` / `VIBRANT`; pull it back for
    `MINIMAL` / `LUXURY` so hierarchy comes from weight and color, not just
    scale.
  - **Tracking** — `--tracking-display` (negative for editorial, near-zero
    for MINIMAL), `--tracking-eyebrow` (always wide).
  - **Pacing** — `--section-py` widens for airy `MINIMAL` / `LUXURY`,
    tightens slightly for dense `VIBRANT` / `PLAYFUL`.
  - **Motion** — `--reveal-duration` and `--reveal-distance` drive the whole
    page's entrance feel: shorter + snappier for `PLAYFUL` / `VIBRANT`,
    longer + slower for `LUXURY` / `MINIMAL`. The `Reveal` island reads these
    live.
- Never rename a CSS variable — `tailwind.config.ts` and every component
  depend on the exact names.
- Only touch `tailwind.config.ts` inside the marked `skill-customizable`
  region (extra keyframes/animations — `float`, `shimmer`, `pulse-soft`,
  `scroll-cue` and `marquee` are already provided). Leave the token bindings
  alone.
- **NEVER hardcode a literal hex color or a specific font family into a
  component or `tailwind.config.ts`.** All color/font customization happens
  through `tokens.css` values. The reference template's cream/black palette
  and Bebas Neue / Impact fonts must never appear anywhere.

### Step 5 — Compose the page and write on-brand copy

- In `index.astro`, resolve assets with `assetsByKind` / `firstAsset` /
  `publicAssetPath` (already imported) and pass them as props.
- Copy the brief assets you use into `public/assets/` so Astro emits them into
  `dist/` (filenames must match `brief.assets[].localFile`).
- Write **on-brand copy** for headings, eyebrows, and CTA text — passed via
  props, not by editing components. Sharpen the bio/tagline into confident,
  brand-facing language without inventing facts not in the brief.
- Replace `src/data/brief.sample.json` with the real `./brief.json` contents
  (this is what `loadBrief()` reads). Do not change `loadBrief()` itself.
- Set `astro.config.mjs` `site` to `https://{brief.slug}.rippleugc.com`.

### Step 6 — Tune Framer Motion

- The primary motion lever is the `tokens.css` `--reveal-duration` /
  `--reveal-distance` pair (see Step 4) — set these first; every section's
  entrance follows them automatically.
- `Reveal` supports layered entrances — `direction`, `delay`, `distance`,
  `scale` (gentle scale-up, e.g. `0.96`), and `blur` (blur-clear, px). Use
  `blur` on section headers and the hero for a refined feel; reserve it for a
  few hero moments on `MINIMAL` so it stays quiet.
- `Reveal.Group` + `Reveal.Item` orchestrate staggered cascades for grids and
  lists — every grid section already uses them. Tune `stagger` per vibe
  (faster for `PLAYFUL`/`VIBRANT`, slower for `LUXURY`).
- Match motion to the vibe: snappy for `PLAYFUL`/`VIBRANT`, slow and eased for
  `LUXURY`/`MINIMAL`. Keep it tasteful — motion supports the content, never
  competes with it.
- Respect reduced motion — the components already honor
  `prefers-reduced-motion` (content renders instantly, no transform); do not
  bypass it.

### Step 7 — Critique and bolden (MANDATORY — DO NOT SKIP)

- **You MUST invoke `/critique` on the composed page.** This step is not
  optional and cannot be satisfied by self-review. If you finish the build
  without invoking `/critique`, the task is incomplete and the run is a
  failure.
- Address every visual-hierarchy, contrast, and cognitive-load issue it
  raises before moving on.
- **Layout violations `/critique` MUST explicitly verify (and you MUST fix
  if any are present):**
  - **Multi-image sections render as a GRID (or masonry), NEVER a stacked
    single column of full-width images.** Apply this strictly to:
    - **Viral Moments** — 4–5 column responsive grid of small thumbnails
      (never one giant image per row).
    - **About / lifestyle photos** — 2×2 or 3×3 collage / masonry (never a
      vertical stack of full-width photos).
    - **Any other section with 2+ images** (Featured Work, Brand
      Breakdown thumbnails, etc.).
  - **No image renders at viewport width** outside the actual Hero
    (`Hero.astro`). If a grid collapses to a single column on desktop,
    that's a layout bug — fix the layout, not by reducing image count.
  - Section pacing isn't broken by a single oversized image shoving
    everything else off-screen.
- If `/critique` raises ANY layout violation, fix it and **re-run
  `/critique`** until it returns clean. Stop only when `/critique` confirms
  no remaining issues.
- For `BOLD_EDITORIAL`, `VIBRANT`, and `PLAYFUL` vibes, **also run
  `/bolder`** to push the design past generic-template territory (bigger
  type, stronger color, more confident layout) — without breaking
  component contracts or accessibility.

### Step 8 — Build and verify (mandatory before finishing)

From `./out`:

```bash
npm install --no-audit --no-fund
npm run build
```

- The build MUST succeed and produce a non-empty `./out/dist/`.
- If it fails, read the error, fix it (in `index.astro` / `tokens.css` /
  config — never by mangling a component), and rebuild until green.
- Optionally run `npm run check` (`astro check`) and resolve diagnostics.

## Regeneration (when `brief.feedback` is set)

`brief.feedback` is non-null only on REGENERATION runs. The creator asked for
specific changes to a previously generated site.

- Apply **only** what the feedback asks for. Do not redesign, re-pick fonts,
  or re-order sections unless the feedback explicitly requests it.
- Re-run Step 8 (build + verify) — a regeneration must still build cleanly.
- The worker redeploys the **same** Vercel project, so keep the structure
  stable; scoped, surgical changes only.

## Completion checklist

- [ ] `brief.json` validated against `brief.schema.json`.
- [ ] `./out` is a complete copy of the scaffold with customizations applied.
- [ ] No files under `src/components/**` or
      `src/lib/{embeds,types,assets,brands,brief}.ts` were edited.
- [ ] Sections composed in order: Nav → Hero → Niches → Metrics →
      Featured work → Viral moments → Brand breakdown → Trusted by →
      Testimonials → About → Contact → Footer (reordered only when the
      creator's strengths warrant it).
- [ ] `SiteNav` `links` point only to sections that actually render.
- [ ] `VideoGrid` fed `form.featuredVideos` (URL + brand + view count per video).
- [ ] `BrandBreakdown` fed `deriveBrandBreakdown(...)` output; section self-hides
      when no brand row carries real detail — no invented stats.
- [ ] `Testimonials` fed `form.testimonials`; section dropped when empty.
- [ ] On-brand `eyebrow` / `heading` / `lead` copy passed to every section.
- [ ] `tokens.css` values rewritten per the brief (palette, fonts, type scale,
      tracking, pacing, motion); variable names unchanged.
- [ ] NO literal hex color or specific font family hardcoded in any component
      or `tailwind.config.ts` — and none of the reference template's
      palette/fonts anywhere.
- [ ] Used assets copied into `public/assets/` with matching filenames.
- [ ] `src/data/brief.sample.json` replaced with the real brief.
- [ ] On-brand copy applied via props only.
- [ ] `npm install && npm run build` succeeds; `./out/dist/` is non-empty.
- [ ] Regeneration runs changed only `brief.feedback` items.
- [ ] **`/critique` was invoked and returned clean** — no layout violations remain. Multi-image sections (Viral Moments, About lifestyle photos, any 2+ image section) render as grids / masonry, never as stacked full-width images. No image renders viewport-width outside the Hero.

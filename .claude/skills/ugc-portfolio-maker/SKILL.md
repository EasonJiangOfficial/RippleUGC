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
are run headlessly on a worker — there is no human in the loop, so the site
must build cleanly on the first try.

## Design something exceptional

This is the whole point: **go crazy.** Every portfolio must be BOLD,
distinctive, and bespoke to THIS creator's vibe and brand. Surprise the
viewer. No two sites should look alike. Take real aesthetic risks with
typography, color, layout, motion, and composition — a playful beauty
creator and a sharp dark-mode tech creator should feel like completely
different worlds.

The design is YOURS to own. Drive the entire visual identity from
`brief.form.aesthetic.vibe` + the creator's brand colors/fonts/notes, and
sharpen the copy into confident, brand-facing language (without inventing
facts not in the brief). Don't reach for the safe, templated default — the
craft bar is "memorable," not "fine." The reference creator's identity must
NEVER leak in: never reuse a template palette, font, photo, brand, or copy.

You are NOT limited to re-skinning the stock sections. If a default Hero,
gallery, or stat band feels generic for this creator, **build a better one** —
custom layout, your own components, custom motion. The scaffold's components are
a working safety net, not a ceiling: treat them as a starting point you are free
to outgrow. The bar is a site that looks hand-designed for THIS person, the way
a great designer would build it from scratch — not a themed template. (The one
component you must reuse as-is is `ExampleUGC` WHEN live examples are present, so
the live tiles keep refreshing — see build rule 6.)

You only have to stay inside the build rules below. Everything else —
placement, ordering, layout, visual treatment, motion, and whether to use a
stock component or hand-build a bespoke one — is your judgment.

## Inputs (all in the current working directory)

| Path | What it is |
| --- | --- |
| `./brief.json` | The validated creator brief. Single source of truth. Shape = `portfolio-scaffold/brief.schema.json`. |
| `./assets/` | Every uploaded asset, already downloaded. Filenames match `brief.assets[].localFile`. An asset whose download failed is simply absent from disk. |
| `./` (everything else) | A full copy of the `portfolio-scaffold` Astro project — `package.json`, `astro.config.mjs`, `src/`, etc. |

## Output

A **complete, buildable Astro project** written to `./out/` — a full copy of
the scaffold with your customizations applied, that `npm install && npm run
build`s cleanly to a non-empty `./out/dist/` (the worker runs exactly this; a
non-zero exit or empty `dist/` fails the job).

## Hard build rules (non-negotiable)

1. **It must build.** Run the build yourself before finishing and fix any
   failure. Never hand back a broken `./out`.
2. **Static only.** `output: "static"`, no SSR, API routes, server endpoints,
   or env-var reads — the brief is baked in at build time. The ONE sanctioned
   runtime fetch is the live-examples hydration already built into
   `ExampleUGC.astro` (see "Live example videos"); never add another, strip
   it, or re-implement it.
3. **No broken references — and no dropped work.** Every asset, image, link,
   and `href` must resolve: use ONLY assets actually present in `./assets/` (a
   brief asset missing on disk is absent, so its section self-hides; never
   reference a missing file), and copy every asset you use into
   `public/assets/` with its `brief.assets[].localFile` filename so Astro emits
   it into `dist/`. **The inverse is equally required: render EVERY work asset
   that IS present — every `EXAMPLE_VIDEO`, `VIRAL_SCREENSHOT`, and
   `LIVE_EXAMPLE` on disk must appear on the page. NEVER curate the work down to
   a "best few", cap the count, or sample — if there are many, use a denser
   grid / more columns / a horizontal scroller, but show ALL of them.**
4. **Fully responsive — and never a giant vertical stack.** No horizontal
   overflow; no element wider than the viewport on mobile (verify a 375px-wide
   pass). Multi-image/clip surfaces are **multi-column GRIDS, never full-width
   single-column stacks.** This matters most for **portrait (9:16) clips and
   screenshots**: a 9:16 tile at full container width is ~2500px tall, so
   stacking five of them makes an absurd ~20,000px page. Cap every media tile
   (e.g. `max-width: ~300px` / a 3–4-col desktop grid, 2-col tablet, 2-col
   mobile) so the work gallery stays scannable — the whole page should be a
   handful of screens, not twenty. The bold look comes from the theme + type +
   composition, NOT from blowing one image up to full width. (`ExampleUGC.astro`
   already bakes this capped-grid behaviour in; if you hand-build a gallery,
   match it.)
5. **Self-hosted `<video>` only.** Video appears ONLY as a self-hosted
   `<video controls preload="metadata">` playing an `EXAMPLE_VIDEO` (or
   `LIVE_EXAMPLE` thumbnail) asset from the bundle. NEVER an `<iframe>` /
   embed to TikTok / Instagram / YouTube, and never a remote social video URL.
6. **Components are a starting point, not a cage.** The scaffold ships one
   component per section as a *working default* — but a bespoke site usually
   needs more than re-skinned defaults, so you MAY write rich custom markup
   directly in `index.astro` AND add your own NEW components under
   `src/components/` to realize a distinctive layout. Two things you must NOT
   break: **(a)** keep reading the brief through the data helpers in
   `src/lib/{types,assets,brands,brief}.ts` (rewrite their callers, but don't
   fork or delete the helpers themselves — `loadBrief`, `assetsByKind`,
   `firstAsset`, `publicAssetPath`, `deriveBrandBreakdown` are the stable data
   layer); and **(b)** the **work / example-UGC gallery MUST be rendered through
   `ExampleUGC.astro`** — do NOT hand-build a gallery for that section. It is the
   one component whose shape is fixed, because the work gallery has hard
   requirements that a free-form build keeps getting wrong: native **9:16
   portrait** tiles in a **horizontal row** (next to each other, never square
   crops stacked into a tall grid), each with its **view count AND brand
   rendered directly below the tile.** `ExampleUGC` already does exactly this —
   feed it the `items` list (with `viewCount` + `brand` per item) and your
   `eyebrow`/`heading`/`lead`; when `brief.liveExamples` is present also pass
   `liveEndpoint` (it owns the live-hydration fetch — never re-implement it).
   Beyond those two, restyle, restructure, or fully replace any other section's
   component.
7. **Theme backbone in `tokens.css`.** Keep `src/styles/tokens.css` (`:root`,
   and `[data-theme="dark"]` when relevant) as the theme source the scaffold's
   stock components read — rewrite its VALUES (colors as space-separated
   `R G B` triplets, fonts, radii, shadows, type scale, tracking, pacing,
   motion) per the brief, and NEVER rename a variable (Tailwind + the stock
   components depend on the exact names). Your OWN bespoke markup and components
   may additionally use Tailwind arbitrary values and scoped `<style>` blocks
   freely — make it beautiful; just don't hardcode literal hex/fonts INTO the
   stock components or `tailwind.config.ts` (those stay token-driven so they
   re-theme cleanly). Load web fonts via Google Fonts `<link>` tags in
   `Base.astro`'s `<head>`.
8. **No new heavy dependencies.** Stay within Astro + Tailwind + Framer
   Motion + React. No UI libraries (beyond what's scaffolded), no analytics.

## The sections (conceptual — placement and treatment are yours)

The scaffold ships one component per section. Compose `index.astro` from
these, **dropping any section with no real data** (every section also
self-hides when empty, but prefer to also remove its import/usage to keep
`index.astro` clean). You decide the order, the emphasis, and the visual
treatment — lead with whatever tells the strongest story for THIS creator.

**Structural shell — always present, in this position:**

- `TrialCountdownBanner` — sticky preview countdown; FIRST child of the layout.
- `SiteNav` — sticky frosted nav; immediately after the banner. Its `links`
  array must point ONLY at sections that actually render.
- `Footer` — name, socials, attribution; last.

**Content sections — include the ones with data, in the order you choose:**

| Section | Component | What it's for |
| --- | --- | --- |
| Hero | `Hero.astro` | The opening statement — who the creator is, in one breath. |
| Niches | `NicheTags.astro` | The creator's content niches (`form.niches`). |
| Metrics | `MetricsBand.astro` | Headline stats / reach numbers (`form.metrics`), as animated counters. |
| Example UGC | `ExampleUGC.astro` (REQUIRED — don't hand-build this gallery) | Proof of the work itself. **You MUST render this section through `ExampleUGC.astro`** (see build rule 6b) — it bakes in the required shape: native **9:16 portrait tiles in a horizontal row** (next to each other, never square crops stacked tall), each with its **view count AND brand directly below the tile.** **Show ALL of it — every `EXAMPLE_VIDEO` clip and every `VIRAL_SCREENSHOT` / `LIVE_EXAMPLE` in the brief; NEVER curate, cap, sample, or "pick the best few."** `index.astro` already builds the merged `items` list (live items, then `EXAMPLE_VIDEO` clips, then `VIRAL_SCREENSHOT` images), each carrying `brand` + `viewCount` — pass it straight to `ExampleUGC` so every item's view count + brand render below it. Pick an `eyebrow` that reads as **content the creator made** (e.g. `"Example UGC"`, `"Portfolio Highlights"`, `"Top Performers"`, `"Recent Work"`) — never the stale `"Featured Work"` / `"Brand Campaigns"`. |
| Brand breakdown | `BrandBreakdown.astro` | A per-brand partnership ledger. Self-hiding; rows are DERIVED by `deriveBrandBreakdown(...)` (in `src/lib/brands.ts`) from branded, view-counted work assets — never invent brand stats. |
| Trusted by | `BrandsMarquee.astro` | The wall of brands the creator has worked with (`form.brands`). |
| Testimonials | `Testimonials.astro` | Quote cards from brand contacts (`form.testimonials`). |
| About | `About.astro` | Bio + a collage of lifestyle photos. |
| Contact | `ContactCTA.astro` | The "work with me" close — email, booking link, socials. |

`SectionHeader.astro` is a shared building block every content section renders
internally (eyebrow → heading → lead) — feed on-brand `eyebrow` / `heading` /
`lead` copy through each section's props.

## The asset pool

The brief carries a pool of asset kinds. Match them to sections however reads
best — there is no fixed "this kind goes here, rendered this exact way"
mapping; that's your call. The kinds available:

- **Profile / portrait** — the creator's face.
- **Lifestyle photos** — candid / personality shots.
- **Viral screenshots** (`VIRAL_SCREENSHOT`) — high-performing posts as proof
  images, often carrying a per-asset `brand` + `viewCount`.
- **Example video clips** (`EXAMPLE_VIDEO`) — self-hosted clips of the work.
- **Live examples** (`LIVE_EXAMPLE`) — connected-account top posts (see below).
- **Metric data** (`form.metrics`) — the numbers behind the reach.
- **Brand logos** (`form.brands`) — partners to display.

Resolve assets in `index.astro` with the already-imported `assetsByKind` /
`firstAsset` / `publicAssetPath` helpers and pass them as props.

## Live example videos (`brief.liveExamples`)

Present ONLY when the creator opted into connected-account example videos.
When the key is ABSENT, do nothing different (a manual brief's output must
stay byte-identical to a pre-live-examples generation). When present:

- Every `liveExamples.items[]` entry has a matching `LIVE_EXAMPLE` asset
  (downloaded thumbnail). The reference composition in `index.astro` already
  wires the live items into the ExampleUGC `items` list FIRST, each as
  `{ type: "image", src, caption, brand, viewCount, liveId: item.id }`,
  self-hiding any whose thumbnail is missing — keep that wiring.
- Pass `liveEndpoint={brief.liveExamples.endpoint}` to `ExampleUGC`. The
  component re-hydrates the live tiles client-side and falls back to the baked
  snapshot on any failure. Your job is ONLY to pass the prop — do not edit the
  component, inline a fetch, or bake the endpoint elsewhere.
- Include the `LIVE_EXAMPLE` assets in the `deriveBrandBreakdown(...)` input
  alongside screenshots and videos so live work rolls into the brand rows.
- If after the missing-thumbnail filter no live tile and no manual work asset
  is renderable, let Example UGC self-hide and emit `[skill:NOTE] live
  examples present but no renderable tile`.

## Generation process

1. **Validate the brief.** Read `./brief.json`; confirm `schemaVersion === 1`
   and that it matches `./brief.schema.json`. If a required field is missing or
   malformed, STOP and write a clear error — do not invent data. List the
   files actually in `./assets/` and reconcile with `brief.assets[]`; treat
   any missing file as absent.
2. **Design and compose.** Pick a bold direction from the vibe + brand, then
   build it: rewrite `tokens.css` values, choose fonts, select and order the
   sections that have data, write on-brand copy, resolve and copy assets, and
   tune motion. Replace `src/data/brief.sample.json` with the real
   `./brief.json` contents (what `loadBrief()` reads — don't change
   `loadBrief()`). Set `astro.config.mjs` `site` to
   `https://{brief.slug}.rippleugc.com`. Composition is single-author — keep
   one coherent voice across the page; do not fan it out.
3. **Build and verify.** From `./out`, run `npm install --no-audit --no-fund`
   then `npm run build`. The build MUST succeed with a non-empty
   `./out/dist/`. If it fails, fix it (in `index.astro`, your own components,
   `tokens.css`, or config) and rebuild until green — a bespoke layout is only
   worth shipping if it compiles. Optionally `npm run check` and resolve
   diagnostics.

## Regeneration (when `brief.feedback` is set)

`brief.feedback` is non-null only on REGENERATION runs — the creator asked for
specific changes to a previously generated site.

- Apply **only** what the feedback asks for. Do not redesign, re-pick fonts,
  or re-order sections unless the feedback explicitly requests it.
- Re-run the build + verify step — a regeneration must still build cleanly.
- The worker redeploys the SAME Vercel project, so keep the structure stable;
  scoped, surgical changes only.

## Completion checklist

- [ ] `brief.json` validated against `brief.schema.json`; no invented data.
- [ ] `./out` is a complete copy of the scaffold with customizations applied.
- [ ] The brief is still read through the `src/lib/{types,assets,brands,brief}.ts`
      helpers (they may have new callers, but weren't forked/deleted); when
      `brief.liveExamples` is present, examples render through `ExampleUGC` with
      `liveEndpoint` passed (bespoke components elsewhere are welcome).
- [ ] Only sections with real data are composed; `SiteNav.links` point only at
      rendered sections; `TrialCountdownBanner` is first, `SiteNav` next.
- [ ] EVERY `EXAMPLE_VIDEO`, `VIRAL_SCREENSHOT`, and `LIVE_EXAMPLE` asset on
      disk renders on the page — none curated out, capped, sampled, or dropped
      (count the files in `./assets/` against the tiles you emit).
- [ ] The work / example-UGC gallery is rendered through `ExampleUGC.astro`
      (NOT hand-built): native 9:16 portrait tiles in a horizontal row, each
      with its view count AND brand directly below the tile.
- [ ] Video appears ONLY as self-hosted `<video>` — no TikTok/IG/YT `<iframe>`
      or remote social video URL anywhere.
- [ ] Other image sections (e.g. lifestyle photos) render as capped grids
      (tiles NOT full container width); a 375px-wide pass shows no horizontal
      overflow; the whole page is a handful of screens, not a giant vertical
      stack of full-width portrait tiles.
- [ ] `BrandBreakdown` fed `deriveBrandBreakdown(...)` output; self-hides when
      no real brand rows — no invented stats.
- [ ] When `brief.liveExamples` is present: live tiles first (each with
      `liveId`), `liveEndpoint` passed to `ExampleUGC`, `LIVE_EXAMPLE` assets
      copied into `public/assets/` and included in `deriveBrandBreakdown`.
      When absent: nothing different.
- [ ] `tokens.css` values rewritten per the brief; variable names unchanged;
      no literal hex/font hardcoded in a STOCK component or `tailwind.config.ts`
      (bespoke components may use arbitrary values/scoped CSS), and no
      reference-template palette/fonts anywhere.
- [ ] Used assets copied into `public/assets/` with matching filenames; all
      references resolve.
- [ ] `src/data/brief.sample.json` replaced with the real brief; on-brand copy
      applied via props only.
- [ ] `npm install && npm run build` succeeds; `./out/dist/` is non-empty.
- [ ] Regeneration runs changed only `brief.feedback` items.

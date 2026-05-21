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
   `src/lib/embeds.ts`, `src/lib/types.ts`, `src/lib/assets.ts`, or
   `src/lib/brief.ts`. Each component documents its `SKILL CONTRACT` — pass
   data through the documented props only. If a section needs a different
   look, achieve it through `tokens.css`, Tailwind utility classes in
   `index.astro`, and prop values — never by rewriting a component.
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
  | 1 | Hero | `Hero.astro` | Name, role/tagline, location, profile photo, primary CTA |
  | 2 | Niches | `NicheTags.astro` | Content-niche pills (`form.niches`) |
  | 3 | Metrics | `MetricsBand.astro` | Headline stat counters (`form.metrics`) |
  | 4 | Featured work | `VideoGrid.astro` | Client/brand videos, each with brand + view count (`form.featuredVideos`) |
  | 5 | Viral moments | `ViralShowcase.astro` | Personal / standout content screenshots (`VIRAL_SCREENSHOT` assets) |
  | 6 | Trusted by | `BrandsMarquee.astro` | Brand logo / name wall (`form.brands`) |
  | 7 | Testimonials | `Testimonials.astro` | Quote cards from brand contacts (`form.testimonials`) |
  | 8 | About | `About.astro` | Bio + lifestyle photo collage |
  | 9 | Contact | `ContactCTA.astro` | "Work with me" CTA, email, booking link, socials |
  | 10 | Footer | `Footer.astro` | Name, socials, attribution |

- Order sections to tell the strongest story for THIS creator. Reorder when the
  creator's strengths suggest it (e.g. lead with viral proof / featured work if
  metrics are thin; move Testimonials up directly under Featured work when the
  creator has strong quotes but few brand logos).
- `TrialCountdownBanner` must stay the FIRST child inside the layout.

### Step 4 — Rewrite tokens and Tailwind config

- Rewrite the **values** in `src/styles/tokens.css` `:root` (and
  `[data-theme="dark"]` if relevant): colors, fonts, radii, shadows, layout.
  Colors are space-separated RGB triplets — convert brief hex values
  (`#rrggbb`) to `R G B`. Keep contrast accessible (text/bg ≥ 4.5:1).
- Never rename a CSS variable — `tailwind.config.ts` and every component
  depend on the exact names.
- Only touch `tailwind.config.ts` inside the marked `skill-customizable`
  region (extra keyframes/animations). Leave the token bindings alone.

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

- Adjust `Reveal` usage (`direction`, `delay`, `distance`) per section for a
  coherent entrance rhythm.
- Match motion to the vibe: snappy for `PLAYFUL`/`VIBRANT`, slow and eased for
  `LUXURY`/`MINIMAL`.
- Respect reduced motion — the components already honor
  `prefers-reduced-motion`; do not bypass it.

### Step 7 — Critique and bolden

- Run **`/critique`** on the composed page. Address visual-hierarchy,
  hierarchy, contrast, and cognitive-load issues it raises.
- For `BOLD_EDITORIAL`, `VIBRANT`, and `PLAYFUL` vibes, run **`/bolder`** to
  push the design past generic-template territory (bigger type, stronger
  color, more confident layout) — without breaking component contracts or
  accessibility.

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
- [ ] No files under `src/components/**` or `src/lib/{embeds,types,assets,brief}.ts` were edited.
- [ ] Sections composed in order: Hero → Niches → Metrics → Featured work →
      Viral moments → Trusted by → Testimonials → About → Contact → Footer
      (reordered only when the creator's strengths warrant it).
- [ ] `VideoGrid` fed `form.featuredVideos` (URL + brand + view count per video).
- [ ] `Testimonials` fed `form.testimonials`; section dropped when empty.
- [ ] `tokens.css` values rewritten per the brief; variable names unchanged.
- [ ] Used assets copied into `public/assets/` with matching filenames.
- [ ] `src/data/brief.sample.json` replaced with the real brief.
- [ ] On-brand copy applied via props only.
- [ ] `npm install && npm run build` succeeds; `./out/dist/` is non-empty.
- [ ] Regeneration runs changed only `brief.feedback` items.

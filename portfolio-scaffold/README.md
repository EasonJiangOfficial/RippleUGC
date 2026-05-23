# portfolio-scaffold

Base **Astro + Tailwind + Framer Motion** static-site component kit for
AI-generated UGC creator portfolios. This is **not** part of the RippleUGC
Next.js app — it is a standalone project that the portfolio generation
worker (`worker/portfolio.ts`) copies into a temp workdir, and that the
`/ugc-portfolio-maker` skill customizes into a finished site.

It is excluded from the main app build via the repo-root `.vercelignore`
and the main `tsconfig.json` `exclude` array.

## Why it exists

Each generated portfolio is a **bespoke, true-static site** deployed to its
own Vercel project on a `{slug}.rippleugc.com` subdomain. Hand-writing a
site per creator is slow and inconsistent; writing one from scratch with an
LLM is unreliable and breaks builds. This scaffold gives the skill a fixed,
already-building component kit so generation is just **arrangement +
restyling**, never net-new component code.

## How the skill consumes the scaffold

The end-to-end pipeline (see `.claude/plan/portfolio-maker.md` §4–6):

```
worker/portfolio.ts
  1. copies portfolio-scaffold/  →  /tmp/portfolio-<id>/   (no node_modules, no dist)
  2. writes  brief.json          →  /tmp/portfolio-<id>/brief.json
  3. downloads assets            →  /tmp/portfolio-<id>/assets/
  4. runs:  claude -p "Run /ugc-portfolio-maker against ./brief.json and
            ./assets, output the finished static site source into ./out"
  5. runs:  cd ./out && npm install && npm run build   → ./out/dist/
  6. uploads ./out/dist/ to Vercel as the portfolio's static deployment
```

So the skill's job is: read `brief.json` + `assets/` + this scaffold, and
write a **complete, buildable copy of this project** into `./out`. `./out`
must `npm install && npm run build` to a static `dist/` with **zero errors**
— the worker fails the job otherwise.

## What the skill customizes (and what it must NOT touch)

| Customize freely | Keep fixed |
| --- | --- |
| `src/styles/tokens.css` — all CSS-variable **values** (per creator) | CSS-variable **names** in `tokens.css` |
| `src/pages/index.astro` — section order, which sections render, copy/props | The component files in `src/components/**` (props are a contract) |
| `tailwind.config.ts` — marked `skill-customizable` keyframes region | The token bindings in `tailwind.config.ts` |
| `src/data/brief.sample.json` — **replace** with the real `brief.json` | `src/lib/brief.ts` `loadBrief()` — keep the single import point |
| `astro.config.mjs` `site` — set to the creator's subdomain | `output: "static"`, the integrations list |
| Section copy / headings / eyebrows via component props | Component prop signatures |
| `public/assets/**` — copy the used brief assets here | `src/lib/types.ts`, `src/lib/assets.ts`, `src/lib/brands.ts` |

The component contracts are **fixed props** — every component documents its
`SKILL CONTRACT` in a header comment. The skill restyles via tokens and
utility classes, never by editing component internals.

## Component kit (`src/components/`)

| Component | Role | Data source |
| --- | --- | --- |
| `SiteNav.astro` | Sticky frosted nav, anchor links + CTA | `displayName`, anchor links |
| `Hero.astro` | Asymmetric above-the-fold intro + CTA | `displayName`, `tagline`, `location`, `role`, `PROFILE_PIC`, `HERO_BG` |
| `NicheTags.astro` | Numbered niche pill row | `form.niches` |
| `MetricsBand.astro` | Animated stat counters in a divided grid (content-count-aware: 2 stats render as 2 columns, not 4 with 2 dead cells) | `form.metrics` |
| `ExampleUGC.astro` | Constrained-thumbnail grid of viral screenshots, each with optional brand chip + view-count caption (content-count-aware grid + 375px-first) | `VIRAL_SCREENSHOT` assets (each carrying `brand?` + `viewCount?`) |
| `BrandBreakdown.astro` | Per-brand partnership ledger (period + stats) | derived from viral assets grouped by `brand` (see `src/lib/brands.ts`) |
| `BrandsMarquee.astro` | Infinite logo strip | `form.brands` + `BRAND_LOGO` assets |
| `Testimonials.astro` | Brand quote cards | `form.testimonials` |
| `About.astro` | Bio + lifestyle collage | `form.bio`, `LIFESTYLE` assets |
| `ContactCTA.astro` | Full-bleed closing call-to-action | `contactEmail`, `calendarUrl`, `handles` |
| `TrialCountdownBanner.astro` | Sticky trial countdown bar | `brief.trial` |
| `Footer.astro` | Footer + attribution | `displayName`, `handles` |

`SectionHeader.astro` is a shared sub-component (eyebrow → display heading →
lead) used inside every content section — not a standalone section.

React islands (hydrated, the only client JS): `StatCounter.tsx` (animated
counters), `TrialBanner.tsx` (live countdown, auto-hides when paid/expired),
`Reveal.tsx` (scroll-in wrapper — standalone `Reveal` plus `Reveal.Group` /
`Reveal.Item` for staggered cascades).

Every section component **self-hides when its data is empty**, so the skill
can leave sections in or remove them freely. `BrandBreakdown` additionally
self-hides unless a brand row carries a period or result stats.

## Key files

- `brief.schema.json` — JSON Schema for `brief.json`. The skill validates the
  brief against this before generating. Mirrors `lib/portfolio/schema.ts`.
- `src/lib/types.ts` — TypeScript mirror of the brief.
- `src/lib/assets.ts` — filter/sort brief assets by kind.
- `src/lib/brands.ts` — `deriveBrandBreakdown(viralAssets, brands, logoByName)`
  groups viral screenshots by brand and rolls up view counts.
- `src/styles/tokens.css` — the design-token layer, the skill's main surface.
- `src/layouts/Base.astro` — HTML shell, meta tags, dark-vibe toggle.

## Local development

```bash
npm install
npm run dev      # http://localhost:4321 — renders with src/data/brief.sample.json
npm run build    # → dist/  (static)
npm run check    # astro check — type/diagnostic pass
```

The sample brief (`src/data/brief.sample.json`) lets the scaffold build and
preview standalone without the worker.

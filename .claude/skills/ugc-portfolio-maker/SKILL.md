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
- Be **100% static** — `output: "static"`, no SSR, no server runtime. The
  brief is baked in at build time. ONE narrow exception exists and is
  already built into the scaffold: when `brief.liveExamples` is present,
  `ExampleUGC.astro` re-hydrates its live tiles client-side from the
  brief's tokenized endpoint (see "Live example videos" below). Never add
  any OTHER runtime data fetching.

## Hard constraints (non-negotiable)

1. **Static only.** Never add SSR, API routes, server endpoints, or
   environment-variable reads. The site is uploaded to Vercel as static files.
   The ONLY sanctioned runtime fetch is the live-examples hydration already
   built into `ExampleUGC.astro` (driven by `brief.liveExamples.endpoint` —
   see "Live example videos" below); never add another, never strip it, and
   never re-implement it.
2. **Fixed component contracts.** Do NOT edit files in `src/components/**`,
   `src/lib/types.ts`, `src/lib/assets.ts`, `src/lib/brands.ts`, or
   `src/lib/brief.ts`. Each component documents its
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

## Design references (vendored, per-vibe + per-niche)

The worker writes a curated set of design references into
`<workdir>/.claude/skills/ugc-portfolio-maker/design-refs/` BEFORE spawning
this skill. The set is selected by `pickDesignRefsForVibe(brief.form.aesthetic.vibe, brief.form.niches[0])`
in `lib/portfolio/design-refs.ts` — categorical match by vibe first, then
niche overlap breaks ties.

Each reference is a markdown file with YAML frontmatter:

```
---
vibes: [BOLD_EDITORIAL, VIBRANT]
niches: [fashion, beauty, lifestyle]   # optional scoring hint
title: "<original title>"
source: "<original repo path>"
---

<body — composition notes, palette discussion, layout ideas>
```

Treat the vendored references as your **STYLE BIBLE** for the run.
`/ui-ux-pro-max` (Step 7 parallel fan-out — see Step 7a) reads them as
additional constraints. They are reference INSPIRATION — never copy
palettes, fonts, or copy verbatim. The bespoke-per-creator rule still
overrides: a generated portfolio's identity must come from the brief, not
from a design reference.

If the design-refs directory is absent (worker mis-seed), proceed without it
and emit a `[skill:NOTE] design-refs missing` line so the operator sees the
seeding gap in the live log.

## 21st.dev `magic` MCP — selective usage

The worker may run with the 21st.dev `magic` MCP enabled (configured in
`.claude/settings.json` at the repo root; requires `TWENTYFIRST_API_KEY` on
the worker). When available, use it ONLY for visual gravity, NEVER for
layout structure — and STRICTLY at the `index.astro` composition layer.

**Boundary** (this resolves the apparent overlap with "fixed component
contracts"):
- Magic components compose ALONGSIDE the scaffold components in
  `index.astro`. You may render a Magic component INSIDE a scaffold section
  (e.g. wrapping the hero display name in `ShinyText`, placing
  `OrbitingCircles` as decorative children of the About section's bio block,
  swapping `MetricsBand`'s plain number for a `NumberTicker`-rendered value).
- You may NOT edit any `src/components/**` file to invoke a Magic
  component — the scaffold component's internals stay fixed.
- For sections where the Magic component would REPLACE the scaffold one
  wholesale (e.g. `BentoGrid` for Example UGC, `Marquee` for the brand
  wall), do that swap in `index.astro` by importing the Magic variant and
  using it in place of the scaffold import for that section ONLY. The
  scaffold file itself is not edited.

**USE list** (cap at 3 components per portfolio):

| Component | When | How to integrate |
| --- | --- | --- |
| `BentoGrid` | Example UGC section ONLY, when N ≥ 4 viral screenshots and the vibe is `BOLD_EDITORIAL` / `VIBRANT` / `PLAYFUL`. | In `index.astro`, replace the `ExampleUGC` import + usage with the Magic `BentoGrid` for this one section. ExampleUGC.astro stays untouched. **MUST obey the same layout + copy contract as `ExampleUGC`:** (a) Use the EXACT same grid recipe — `grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 320px))` + `justify-content: center` — on the BentoGrid's outer grid container, AND apply `max-width: 320px` to every individual tile so a single-column wrap (375px viewport) never stretches a tile beyond 320px. A container-level `max-width: min(100%, calc(320px * N))` is NOT sufficient on 375px because `min(100%, …) = 100%` and the inner `1fr` track would still expand the tile to viewport width — that is the exact bug this fixes. (b) The section's `eyebrow` MUST be `"Example UGC"` / `"Portfolio Highlights"` / `"Top Performers"` — **DO NOT use `"Featured Work"` or `"Brand Campaigns"`** (stale labels). If you cannot apply BOTH the capped grid recipe AND per-tile `max-width: 320px` via the Magic component's props or a wrapper, FALL BACK to the scaffold `ExampleUGC.astro` — never ship a `BentoGrid` variant that lets any tile render wider than 320px. |
| `Marquee` | Brand logo wall. | In `index.astro`, swap `BrandsMarquee` for `Marquee` (one section only). |
| `NumberTicker` | Animated view counts inside MetricsBand. | Pass the rendered `NumberTicker` as the `value` prop child — do NOT edit `MetricsBand.astro`. |
| `ShinyText` / `GradualSpacing` | Hero display name treatment for `BOLD_EDITORIAL` / `VIBRANT`. | Render inside the `displayName` prop passed to `Hero.astro` — do NOT edit `Hero.astro`. |
| `OrbitingCircles` | About section ONLY when the creator has a clear tech-stack / brand-circle theme. | Compose as a child slot inside the About section in `index.astro` if the scaffold supports a slot; otherwise place adjacent to `About`. Do NOT edit `About.astro`. |
| `Confetti` / `Particles` | Contact CTA success state. | Render adjacent to `ContactCTA.astro` in `index.astro`. |

**DO NOT use Magic for:** Navbar, standard Buttons, Form inputs — those
must stay in the Astro scaffold so theme tokens + accessibility + reduced
motion are respected.

If the `magic` MCP is not available (env var unset, MCP did not register),
fall back to scaffold-only — never crash. Emit a `[skill:NOTE] magic MCP
unavailable, scaffold-only` line so the operator can verify whether the
worker service has `TWENTYFIRST_API_KEY` set.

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

Pick a direction now so Steps 3–6 (section ordering, tokens, composition,
motion) all flow from it. The full design-review chain runs in Step 7 — what
you do here is a lightweight direction-picking pass using two of the same
skills sequentially (the full parallel 3-or-5-skill chain happens in Step 7a):

- Invoke **`/design-taste-frontend`** then **`/ui-ux-pro-max`** to choose a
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

### Step 2.5 — Write the design plan (MANDATORY)

**This step is non-optional. You MUST write `<workdir>/out/_meta/plan.md`
BEFORE writing any code (Steps 3–6). Finishing the run without `plan.md` on
disk is a task failure — the run is incomplete.** This is the same
MUST-language as Step 7's design-review chain — treat it the same way.

**Target path — `./out/_meta/plan.md` (NOT the workdir root).** plan.md MUST
be written to `<workdir>/out/_meta/plan.md` (create the `_meta/` subdir of
`./out/` if it does not exist). Reasons — all three are load-bearing:

  1. **Survives cleanup.** The worker runs a defensive workdir-root cleanup
     between the CLI exit and the build that strips every non-allowlisted
     direct child of the workdir root. Anything you write at
     `<workdir>/plan.md` is removed before the build. Writing inside
     `./out/` (a preserved/protected directory) keeps the plan on disk.
  2. **Included in the skill-output cache.** The worker's S3 cache tarball
     captures `./out/` after a successful run, so anything under
     `./out/_meta/` rides into the tarball and is retrievable post-hoc for
     audit. A file at the workdir root never makes it into the cache and
     cannot be inspected after the job ends.
  3. **Not served as a public route.** Astro's static-routes generator
     only emits routes for files under `src/pages/*.astro`. A markdown
     file under `./out/_meta/` is part of the project source tree but is
     NOT served by the built site, so the design contract stays internal.

Do NOT write plan.md anywhere else. Specifically: NOT at `<workdir>/plan.md`
(workdir root — gets stripped), NOT inside `<workdir>/out/src/pages/`
(would become a public route), NOT inside `<workdir>/out/public/` (would
be served as a static asset). The exact path is
`<workdir>/out/_meta/plan.md` — the worker reads it from there for the
live log surface and the S3 cache picks it up automatically.

The plan is the comprehensive design contract for THIS creator's portfolio.
Every subsequent step reads it as authoritative: composition executes it, the
Step 7a parallel review subagents evaluate "did the execution match the plan",
and the final `/critique` gate checks for plan-vs-execution divergence.

Write `<workdir>/out/_meta/plan.md` with EVERY one of the eight sections
below. Each section is mandatory — do not skip any heading even when a
creator has no data for it (write "skip — no data" under the heading
instead). The headings are read by /critique and by the Step 7a subagents
to confirm coverage, so keep the exact heading text:

```markdown
# Portfolio Generation Plan

## 1. Creator narrative & brand position
- One-sentence essence of the creator (who they are in one breath)
- The story this portfolio tells (the angle — e.g. "a beauty UGC creator who
  trades volume for taste", "a tech reviewer who is funny on camera")
- Target audience (brand decision-makers, casting agents, etc. — be specific)

## 2. Design direction (from Step 2)
- Picked vibe + WHY this matches the creator (not just "the brief says X")
- Palette decisions: primary / accent / neutral with rationale per choice
- Typography pairing: display font + body font with rationale (why THIS pair,
  not the obvious default for the vibe)
- Spacing/rhythm philosophy: airy vs dense, with rationale

## 3. Sections plan (per content section that will render)
The plan covers the nine CONTENT sections below. The structural shell
(`TrialCountdownBanner`, `SiteNav`, `Footer`) is part of the scaffold contract
and renders the same way on every portfolio — it does NOT belong in the plan
and is not subject to plan-vs-execution checks. For each of Hero /
Niches (`NicheTags.astro`) / Metrics (`MetricsBand.astro`) /
Example UGC (`ExampleUGC.astro`) / Brand breakdown (`BrandBreakdown.astro`) /
Trusted by (`BrandsMarquee.astro`) / Testimonials (`Testimonials.astro`) /
About (`About.astro`) / Contact (`ContactCTA.astro`):
- Will it render? (skip if no data — note explicitly with a one-line reason)
- Eyebrow / heading / lead copy direction (1 sentence each — actual draft copy,
  not a placeholder)
- Specific design moves applied to THIS section (e.g. "Hero: split-grid name +
  portrait, oversized name 12vw")
- Per-tile constraints (e.g. "ExampleUGC: 4-col grid desktop, 2-col mobile,
  tiles max-w-320px, view-count caption + brand chip per tile")
- Section-specific motion (e.g. "MetricsBand: stat counters animate from 0 on
  first reveal, no stagger")

## 4. Motion philosophy
- Reveal direction (up / down / blur — vibe-dependent)
- Stagger timing per grid type (e.g. 0.06s for video grids, 0.09s for collages,
  0.04s for marquees)
- Reveal distance (28px default; 60px for editorial; 80px for overdrive)
- Frame rate target: **60fps** — all animated properties must be
  GPU-accelerated (`transform`, `opacity` only; never `top`/`width`/`height`
  in transitions)
- Reduced-motion handling: scroll-triggered reveals collapse to instant;
  counters skip from final state

## 5. Skills to invoke (mirror the vibe table)
- List the parallel review-skills panel for this vibe (3 or 5 skills — see
  the vibe table in Step 7a)
- Which design-refs are referenced from the seeded set (e.g. `stripe`, `wired`
  for `BOLD_EDITORIAL`) — name the actual files
- Magic MCP component usage: which Magic UI components (BentoGrid, Marquee,
  NumberTicker, ShinyText, OrbitingCircles, etc.) appear and WHERE; cap at
  1–3 components total

## 6. Effects & accent moments
- 1–3 STATEMENT moments (the things that make the portfolio memorable). E.g.
  "Hero name uses ShinyText with gradient on first reveal; About lifestyle
  collage uses scroll-triggered parallax (subtle 0.3 ratio)"
- Restraint principle: enumerate the moments and JUSTIFY why each is here, not
  stacked — if you can't justify a moment, drop it

## 7. Anti-goals
- What this portfolio is NOT (e.g. "NOT a generic SaaS hero with a centered h1
  and three feature cards")
- Patterns explicitly avoided (e.g. "no monospace numerals on heading text —
  clashes with the creator's editorial vibe")
- Specific cliches dodged for THIS creator (be specific — not "avoid AI slop"
  but "no purple-blue gradient on the CTA")

## 8. Build verification checklist
- 375px mobile-width pass: required
- /critique focus areas (3–5 specific things /critique should pay extra
  attention to)
- A11y floor: AA contrast, focus rings, semantic HTML
- Performance: dist/ files target (typically ≤ 30 KB CSS, ≤ 200 KB JS
  pre-gzip)
```

**How the plan is consumed downstream:**

- **Composition (Step 5) executes the plan.** If you diverge from `plan.md`
  during composition, document the divergence in a `## Divergences` section
  appended to the bottom of `<workdir>/out/_meta/plan.md` with the reason —
  never silently drift.
- **Step 7a parallel review subagents read `<workdir>/out/_meta/plan.md`**
  as additional context. Each subagent's Task prompt MUST include a
  reference to `out/_meta/plan.md` so the reviews evaluate "did the
  execution match the plan?" alongside their own skill lens.
- **Step 7d `/critique` final gate** adds a check: "did the execution match
  `<workdir>/out/_meta/plan.md`? If not, was the divergence justified
  (documented under `## Divergences`) or accidental?" Accidental divergence
  is a layout violation and triggers the loop-back.
- **Live log surface.** The worker reads `<workdir>/out/_meta/plan.md`
  after the CLI exits and logs its first ~1500 chars at INFO so the
  operator sees the design contract for this run alongside the per-step
  progress. The full file rides into the S3 skill-output cache so the
  full plan is retrievable post-hoc.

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
  | 3 | Metrics | `MetricsBand.astro` | Animated stat counters in a divided grid (`form.metrics`) — column count is content-count-aware (2 stats render as a clean 2-col band, NOT a 4-col band with two empty cells) |
  | 4 | Example UGC | `ExampleUGC.astro` | Best content as proof images AND/OR self-hosted video clips (`VIRAL_SCREENSHOT` + `EXAMPLE_VIDEO` assets, merged into one grid — `index.astro` already builds the merged `items` list, videos first). Each tile shows the screenshot (`<img>`) or the clip (native `<video controls preload="metadata">` — `items[].type === "video"`), an optional brand chip, and an optional verbatim view-count sub-caption. **MUST render as an always-capped content-count-aware grid (`repeat(auto-fit, minmax(min(100%, 240px), 320px))` with `justify-content: center` — wraps to 1 column ≤320px at 375px, fills 3–4 capped columns on desktop, NEVER lets a tile stretch beyond 320px regardless of item count). NEVER stack tiles full-width vertically. Video tiles are SELF-HOSTED `<video>` files only — NO embedded social posts / NO `<iframe>` to TikTok/IG/YT.** **`eyebrow` MUST signal content created by you (examples: `"Example UGC"`, `"Portfolio Highlights"`, `"Top Performers"`) — DO NOT use `"Featured Work"` or `"Brand Campaigns"` (stale labels from removed sections).** |
  | 5 | Brand breakdown | `BrandBreakdown.astro` | Per-brand partnership ledger — period + result stats; rows DERIVED by `deriveBrandBreakdown` from branded, view-counted work assets (screenshots AND videos) grouped by `brand` |
  | 6 | Trusted by | `BrandsMarquee.astro` | Brand logo / name wall (`form.brands`) |
  | 7 | Testimonials | `Testimonials.astro` | Quote cards from brand contacts (`form.testimonials`) — column count is content-count-aware (1 quote → centered max-width card, 2 → 2-col, 3+ → 3-col) |
  | 8 | About | `About.astro` | Bio + lifestyle photo collage — **collage MUST use a STRICT `repeat(2, 1fr)` grid at every viewport (no auto-fit) with each tile capped at `max-w-[200px]` via `mx-auto`. Tiles are `aspect-[4/5]` portrait (200×250); the 3-photo case uses a `row-span-2` portrait spine (3:5). NEVER vertically stack full-width photos.** |
  | 9 | Contact | `ContactCTA.astro` | Full-bleed "Work with me" CTA, email, booking link, socials |
  | 10 | Footer | `Footer.astro` | Name, socials, attribution |

**Self-hosted video IS supported; social EMBEDS are NOT.** The Example UGC
section now showcases proof images AND self-hosted video clips
(`EXAMPLE_VIDEO` assets, played via a native `<video>`). What stays banned is
**social-media embeds** — never `<iframe>` to TikTok/Instagram/YouTube, never
reach back to a social embed endpoint, never use `featuredVideos[].url` (that
field does not exist). The distinction is the whole point: an uploaded clip
baked into the static bundle and played with `<video controls>` is allowed; a
TikTok/IG/YT embed iframe is a layout + privacy regression and is forbidden.

**REMOVED sections** (do NOT re-introduce — the scaffold has no component for
them and re-adding their concepts is a layout regression):

  - **Featured work / VideoGrid as social EMBEDS** — embedded
    TikTok/Instagram/YouTube iframes are out. Showcase work on the Example UGC
    section: proof images and/or self-hosted `<video>` clips, each with an
    optional brand + view count.
  - **Any embed iframe (`<iframe src="…tiktok.com…">` etc.)** — never reach
    back into a social-media embed endpoint for any reason. Self-hosted
    `<video>` files (the `EXAMPLE_VIDEO` assets in `./assets/`) are the ONLY
    way video appears.

## Live example videos (`brief.liveExamples`) — account-driven Example UGC

`brief.liveExamples` is present ONLY when the creator opted into
connected-account example videos (their top-viewed Instagram/TikTok posts,
picked server-side with brand spread + dedup). When the key is ABSENT do
nothing different — the manual flow is unchanged and a manual brief's output
must stay byte-identical to a pre-live-examples generation.

When `brief.liveExamples` IS present:

1. **Snapshot tiles.** Every `liveExamples.items[]` entry has a matching
   `LIVE_EXAMPLE` asset in `brief.assets[]` (`localFile` is the downloaded
   thumbnail inside `./assets/`). Copy used thumbnails into `public/assets/`
   exactly like other assets. Compose the ExampleUGC `items` list with the
   live items FIRST — each as
   `{ type: "image", src, caption, brand, viewCount, liveId: item.id }` —
   then EXAMPLE_VIDEO clips, then VIRAL_SCREENSHOTs. The reference
   composition in `src/pages/index.astro` already implements this wiring;
   keep it. A live item whose thumbnail asset is missing on disk self-hides
   (the reference composition's filter handles it — keep that too).
2. **Live endpoint prop.** Pass `liveEndpoint={brief.liveExamples.endpoint}`
   to `ExampleUGC`. The component then renders the SAME strict-col capped
   grid as a plain (non-React) grid and re-hydrates the live tiles
   client-side from the endpoint, falling back to the baked snapshot on ANY
   failure — never a blank section. This hydration is built into
   `ExampleUGC.astro`; your job is ONLY to pass the prop. Do not edit the
   component, do not inline your own fetch, do not bake the endpoint
   anywhere else.
3. **Brand breakdown.** Include the `LIVE_EXAMPLE` assets in the
   `deriveBrandBreakdown(...)` input alongside viral screenshots and example
   videos — they carry per-asset `brand` + `viewCount` like the manual
   kinds, so live work rolls into the per-brand result rows automatically.
4. **No Magic `BentoGrid` swap for live portfolios.** The swap would drop
   the hydration contract. When `brief.liveExamples` is present, ALWAYS use
   the scaffold `ExampleUGC.astro` for the Example UGC section.
5. If after the missing-thumbnail filter there is no renderable tile at all
   (live items unrenderable AND no manual work assets), let the section
   self-hide and emit `[skill:NOTE] live examples present but no renderable
   tile` so the operator sees why.

## Section layout contract (MANDATORY)

The layout failures we've observed (a creator with 2 metrics getting a 4-col
band, viral screenshots stacking full-bleed on mobile, a single testimonial
sprawling full-width across desktop) all share the same root cause: a fixed
N-column grid that doesn't react to the actual data size. Every section the
skill emits MUST obey these rules:

1. **Content-count-aware grids.** For any variable-length array, the grid
   either:
   - uses `grid-template-columns: repeat(auto-fit, minmax(MIN, 1fr))` so
     extra columns collapse automatically, OR
   - selects its column count from `data.length` (clamped to a sensible
     max) and adds `justify-center` / `mx-auto max-w-Xl` when N < max so the
     short row doesn't leave dead horizontal cells.
   - **NEVER** uses fixed `lg:grid-cols-4` (or similar) on a section whose
     input array can be shorter than that count. The scaffold's
     `MetricsBand`, `Testimonials`, `ExampleUGC`, and `About` collage are
     already wired this way — match that pattern in any new tokens / copy.

2. **375px viewport pass.** Every section MUST render cleanly at 375px wide
   (iPhone-SE-class). Concretely:
   - No section has horizontal scroll at 375px.
   - Every grid wraps to at most 2 columns at 375px (most sections: 1
     column). The `minmax(min(100%, MIN), 1fr)` trick handles this
     automatically — never hard-code a min width larger than 100% of the
     viewport.
   - Captions and chips remain readable (≥ 12px) and do not overflow tiles.
   - Sticky nav + sticky trial banner stack cleanly — together they take
     no more than ~96px of vertical space at 375px.

3. **Multi-image sections are GRIDS, not stacks.** Apply universally to
   Example UGC, lifestyle photos in About, and any other section with 2+
   images. A single full-width image outside the Hero is a layout bug, not a
   design choice.

4. **No section renders viewport-width content** outside the Hero. The
   `container-page` wrapper bounds every section at the design's max width.

`/critique` (Step 7) is required to verify all four points before the build
is considered complete. See its checklist additions below.

- `SectionHeader.astro` is a **shared building block**, not a standalone
  section — every content section already renders it internally (eyebrow →
  display heading → lead). Pass on-brand `eyebrow` / `heading` / `lead` copy
  through each section's props.
- **Example UGC `eyebrow` constraint (MANDATORY).** When passing props to
  `ExampleUGC` (or writing the brief copy that feeds it), the `eyebrow` MUST
  be a label that signals **content created by the creator for clients or
  organic** — examples: `"Example UGC"`, `"Portfolio Highlights"`,
  `"Top Performers"`, `"Recent Work"`. **DO NOT use `"Featured Work"` or
  `"Brand Campaigns"`** — those labels are stale (carried over from a
  removed section) and the user has explicitly flagged them as wrong copy.
  Use the same on-brand discretion for the `heading` (e.g. `"Example UGC"`,
  `"What I've been making"`, `"Recent work"`) but NEVER reach for the two
  forbidden labels above.
- `SiteNav.astro` takes a `links` array — pass anchors ONLY for sections that
  will actually render, so the nav never links to a dropped section.
- `BrandBreakdown.astro` is a vibe-driven, **self-hiding** section. Its rows
  are DERIVED — `index.astro` calls `deriveBrandBreakdown(viralAssets, …)`
  (in `src/lib/brands.ts`), which groups VIRAL_SCREENSHOT assets by their
  per-asset `brand` tag and rolls up the per-asset `viewCount`. A creator
  with no brand-tagged, view-counted viral screenshots produces zero rows
  and the section disappears. Never invent brand stats.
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

> **Composition is sequential — DO NOT fan out section content writing; voice
> and stylistic consistency require a single author.** Section subagents
> diverge on copy tone, headline rhythm, and on-brand phrasing even with a
> shared brief + tokens. A creator portfolio's value is COHERENT voice + tight
> stylistic consistency — that must come from one mind, not a fan-out.

**Execute `<workdir>/out/_meta/plan.md` (from Step 2.5).** The plan is
the authoritative design contract for this run. Compose `index.astro`
against it: section order, eyebrow / heading / lead copy direction,
per-section design moves, statement moments, motion philosophy all come
from the plan. If you diverge from the plan during composition (e.g.
dropping a section the plan said would render because the assets turned
out unusable, swapping a Magic component because the props couldn't be
honored), document the divergence in a `## Divergences` section appended
to the bottom of `<workdir>/out/_meta/plan.md` with the reason. Never
silently drift.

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

### Step 7 — Design-review chain (MANDATORY — PARALLEL FAN-OUT + SEQUENTIAL SYNTHESIS)

The composed page MUST pass through a **read-only parallel review panel** of
up to five skills, followed by a single synthesis + fix pass, followed by a
mandatory sequential `/critique` final gate. The applicable review skills
run in **parallel** via the `Task` tool to cut wall-clock time without
diluting any single review's context.

Vibe determines the panel size:

- **5 subagents** when `brief.form.aesthetic.vibe` is `BOLD_EDITORIAL`,
  `VIBRANT`, or `PLAYFUL` (includes `/bolder` AND `/overdrive`).
- **3 subagents** when the vibe is `MINIMAL`, `LUXURY`, or `DARK_MODE`
  (`/bolder` AND `/overdrive` are both skipped — pushing those vibes past
  restraint breaks them).

"All applicable subagents" below means whichever set vibe selects; the
"single message" + "READ-ONLY" + synthesis rules apply identically to both
sizes.

This step is non-optional. Skipping any APPLICABLE skill (per the vibe
table below), calling them in a way that violates the contracts below, or
self-reviewing in place of them is a task failure. `/bolder` AND `/overdrive`
are explicitly skip-eligible per their vibe-conditional rules; the other
three are always applicable. The completion checklist (below) requires a
positive confirmation that each applicable skill was invoked OR explicitly
skipped with a `[skill:NOTE]` line.

#### Important: Subagent contracts (READ-ONLY REVIEW — ENFORCED via disallowedTools)

All Step 7a review subagents (3 or 5, vibe-dependent) are **read-only**. They MUST NOT write or
edit any files. Each subagent:

- Receives the SAME composed page (`index.astro` + `tokens.css` + any other
  files changed in Steps 3–6) as immutable input.
- Receives ONE review skill's prompt — its sole job is to apply that skill's
  lens to the composed page.
- Returns a **focused report** as its tool result: prioritized findings,
  concrete recommended changes, and (when applicable) a score. **No file
  writes, no edits, no scaffold mutations.** The main Claude is the ONLY
  writer in Step 7.

**Mechanical enforcement — `disallowedTools` (CRITICAL, NOT optional).** The
worker spawns the Claude CLI with `--permission-mode acceptEdits`, which
subagents inherit by default. Prose-only "be read-only" guidance is
therefore not enforceable by the runtime — model compliance is the ONLY
protection unless you pass `disallowedTools` explicitly on every Task
invocation. You MUST pass the following exact list on every Step 7a Task
so the runtime hard-refuses any write attempt the subagent makes:

```
disallowedTools: ["Write", "Edit", "NotebookEdit", "Bash"]
```

`Bash` is on the list because Bash commands like `sed -i`, `> file`,
`rm`, `mv`, `tee`, and `cat >` are write primitives the
Write/Edit/NotebookEdit block does not cover. Step 7a subagents are
REVIEW-ONLY — they don't need to run shell commands, so blocking Bash
removes the entire escape hatch instead of relying on post-hoc detection.
If a future Step 7a workflow genuinely needs read-only shell access
(e.g. `wc`, `grep`), use `allowedTools` instead of weakening this list.

If — despite this — a subagent's report describes an edit it claims to
have made, treat the report as untrusted, snapshot the workdir, revert
any mutation, and re-run the subagent with an explicit "REPORT ONLY — DO
NOT EDIT" preamble. Never weaken the `disallowedTools` list to "fix" a
subagent that wants to write.

#### Step 7a — Parallel fan-out (3 or 5 review subagents, ONE message)

You MUST spawn **all applicable review subagents in a single message** using
the `Task` tool — one `Task` invocation per applicable skill, all in the
same `<function_calls>` block so they run concurrently. Sequential subagent
spawning here defeats the purpose; do not chain them.

Applicable subagents per vibe (resolves the `/bolder` + `/overdrive`
conditionals cleanly):

| `brief.form.aesthetic.vibe` | Panel size | Subagents to spawn in one message |
| --- | --- | --- |
| `BOLD_EDITORIAL` | 5 | `/design-taste-frontend`, `/ui-ux-pro-max`, `/bolder`, `/overdrive`, `/critique` |
| `VIBRANT`        | 5 | `/design-taste-frontend`, `/ui-ux-pro-max`, `/bolder`, `/overdrive`, `/critique` |
| `PLAYFUL`        | 5 | `/design-taste-frontend`, `/ui-ux-pro-max`, `/bolder`, `/overdrive`, `/critique` |
| `MINIMAL`        | 3 | `/design-taste-frontend`, `/ui-ux-pro-max`, `/critique`                              |
| `LUXURY`         | 3 | `/design-taste-frontend`, `/ui-ux-pro-max`, `/critique`                              |
| `DARK_MODE`      | 3 | `/design-taste-frontend`, `/ui-ux-pro-max`, `/critique`                              |

There is no "spawn `/bolder` then ignore its report" middle ground — if the
vibe excludes `/bolder` AND `/overdrive` (the three restrained vibes), simply
do NOT include `/bolder` or `/overdrive` `Task` invocations in the fan-out
message. The 3-subagent fan-out is still a single concurrent spawn.

Each `Task` invocation MUST:

- Set `subagent_type` to `general-purpose`.
- Pass `disallowedTools: ["Write", "Edit", "NotebookEdit", "Bash"]` on
  the Task call itself — see "Subagent contracts" above for the rationale
  (the worker uses `--permission-mode acceptEdits`, so without this flag
  the read-only rule is enforceable only by model compliance; `Bash` is
  included because shell redirects / `sed -i` are write primitives the
  Write/Edit/NotebookEdit block does not cover).
- Pass a prompt that:
  1. Names the single review skill the subagent must apply
     (`/design-taste-frontend`, `/ui-ux-pro-max`, `/bolder`, `/overdrive`,
     or `/critique`).
  2. Specifies the composed-page input (paths to `index.astro`,
     `tokens.css`, `out/_meta/plan.md`, and any other files changed in
     Steps 2.5–6). The subagent MUST read `out/_meta/plan.md` and
     evaluate "did the execution match the plan?" alongside its own
     skill lens.
  3. Specifies the brief context: `brief.form.aesthetic.vibe`,
     `brief.form.niches`, and a one-line creator summary so the subagent
     has just enough context without re-reading the entire brief.
  4. Includes a **READ-ONLY directive**: "DO NOT edit any file. Return a
     prioritized findings report only."
  5. Asks for the output in a standard shape: `score` (when the skill
     returns one), `criticalFindings[]`, `recommendedChanges[]`,
     `layoutViolations[]`.

The exact invocation shape (copy this verbatim per subagent — do not omit
`disallowedTools`):

```
Task({
  description: "Review per /<skill-name>",
  prompt: "...",
  subagent_type: "general-purpose",
  // CRITICAL: subagent MUST NOT write any files. The worker runs the
  // CLI with --permission-mode acceptEdits, which subagents inherit;
  // disallowedTools is the only way the runtime hard-refuses writes.
  // Bash is on the list because shell redirects / sed -i / rm / mv
  // are write primitives the Write/Edit/NotebookEdit block does not
  // cover. Step 7a is REVIEW-ONLY so blocking Bash costs nothing.
  disallowedTools: ["Write", "Edit", "NotebookEdit", "Bash"]
})
```

The applicable subagents (3 or 5 per the table above):

1. **`/design-taste-frontend`** — Architect.
   Audits technical guardrails: spacing scale, type-scale hierarchy,
   grid-strategy invariants, hardware-accelerated animation rules,
   accessibility floors.

2. **`/ui-ux-pro-max`** — Designer.
   Audits the concrete design translation from
   `brief.form.aesthetic.vibe` (+ the design-references vendored under
   `.claude/skills/ugc-portfolio-maker/design-refs/`, selected for this
   brief — see "Design references" above): section pacing, hero
   composition, font pairing, accent placement, motion treatment.
   The subagent MUST read the vendored design-refs as additional
   constraints.

3. **`/bolder`** — Stylist. **Vibe-conditional — include this `Task` in
   the fan-out ONLY when `brief.form.aesthetic.vibe` is one of
   `BOLD_EDITORIAL`, `VIBRANT`, or `PLAYFUL`.** Pushes the design past
   generic-template territory (bigger type, stronger color, more confident
   layout) WITHIN a tasteful frame. On `MINIMAL` / `LUXURY` / `DARK_MODE`
   do NOT spawn this subagent at all. When skipped, emit a
   `[skill:NOTE] /bolder skipped — vibe is <vibe>` line so the audit
   trail shows the skip was intentional.

4. **`/overdrive`** — Maximalist. **Vibe-conditional — include this
   `Task` in the fan-out ONLY when `brief.form.aesthetic.vibe` is one of
   `BOLD_EDITORIAL`, `VIBRANT`, or `PLAYFUL`.** Goes FURTHER than
   `/bolder` — intentionally breaks the safe-template feel with
   maximalist display type (8rem+), extreme contrast, layered scroll-
   driven motion, and 1–3 statement moments. The most opinionated
   subagent on the panel; lowest contradiction priority (see priority
   order below). On `MINIMAL` / `LUXURY` / `DARK_MODE` do NOT spawn this
   subagent at all — its moves contradict those vibes' restraint. When
   skipped, emit a `[skill:NOTE] /overdrive skipped — vibe is <vibe>`
   line.

5. **`/critique`** — Inspector (first pass).
   Audits against the `/critique` checklist (below). Returns a score and
   prioritized layout violations.

#### Step 7b — Synthesis (sequential, single-author)

After all applicable subagents return, the main Claude synthesizes the
reports into a **single prioritized action list**. Synthesis is sequential
and single-author by design — multiple reviewers can produce contradictory
recommendations, and only one mind can reconcile them coherently.

The shared baseline that replaces the old sequential-chain dependency: every
subagent reads the SAME composed page produced by Steps 3–6, plus the same
direction picked in Step 2 (which already ran `/design-taste-frontend` +
`/ui-ux-pro-max` sequentially to set technical guardrails). The Step 7a
reviews are therefore parallel critiques of a known-direction page, not
independent green-field designs — they cannot drift apart on fundamentals.

**Failure-path contract (MANDATORY — do NOT silently drop a failed
skill).** A parallel fan-out can return non-uniformly: one subagent may
time out, error, or produce a malformed report (missing one of the
required output fields `criticalFindings[]`, `recommendedChanges[]`,
`layoutViolations[]`). Apply this contract verbatim:

> If a subagent times out (≥ 5 min wall-time), errors, or returns a
> malformed report (missing `criticalFindings[]`/`recommendedChanges[]`/
> `layoutViolations[]`), retry it ONCE. If the retry also fails, treat
> that skill as "unable to review" — proceed with synthesis using only
> the successful subagents' reports AND log `[skill:WARN] <skillName>
> failed to return — synthesis proceeding without it`. Do NOT silently
> drop a failed skill.

The `[skill:WARN]` line is what makes the failure visible in the live
admin/creator log — without it, a quietly-dropped reviewer would leave
no audit trail. The retry is once-per-subagent total, not per-failure-mode.

**Contradiction-resolution priority order (verbatim):**

> `/critique` > `/design-taste-frontend` > `/ui-ux-pro-max` > `/bolder` > `/overdrive`

When two subagents disagree, the higher-priority skill wins. Rationale:
`/critique` enforces the non-negotiable layout contract; the architect's
technical guardrails outrank stylistic flourish; bolder is a flavor pass,
not a foundation; `/overdrive` is the most opinionated reviewer (intentionally
maximalist) and therefore the lowest priority — its recommendations are
adopted only when they don't contradict the four higher-priority skills.

When a higher-priority skill has been dropped under the failure-path
contract above, the next-priority skill that DID return wins by default —
do not promote a lower-priority skill's veto to fill the gap, but do not
treat the missing skill's would-be findings as silently green either
(the `[skill:WARN]` line records the gap).

#### Step 7c — Apply fixes (ONE sequential pass)

The main Claude applies the synthesized action list in **one sequential
pass** to `index.astro`, `tokens.css`, and any other composition-layer
files. DO NOT fan out the fix application — voice, copy tone, and spacing
rhythm must stay consistent across the page.

Component internals under `src/components/**` remain off-limits per the
hard constraints — fixes happen at the composition / tokens / copy layer.

#### Step 7d — Final `/critique` gate (sequential, MANDATORY)

After the fixes are applied, you MUST re-run **`/critique`** sequentially
as the **MANDATORY final gate**. Cannot be skipped. Has veto power:

- When the final-gate `/critique` returns a score < 8/10 OR raises ANY
  layout violation, you MUST loop back ONCE with the critique findings
  as additional constraints, apply the resulting fixes, then re-run
  `/critique` one more time.
- **Loop-back routing by FINDING TYPE (route the veto to the skill that
  owns the failing class — do NOT always route to `/ui-ux-pro-max`):**
  > If `/critique`'s veto cites grid layout / typography / spacing /
  > accessibility violations → loop back to `/design-taste-frontend`
  > (the architect — these are technical-guardrail failures the
  > architect outranks the designer on, per the priority order). If it
  > cites composition / visual-hierarchy / vibe alignment → loop back
  > to `/ui-ux-pro-max` (the designer). If unsure, default to
  > `/ui-ux-pro-max`.
- The loop-back is scoped to **LAYOUT FIXES ONLY** — do not redesign the
  page just to chase a higher score on the second loop.
- You may NOT loop more than once. If the second-pass `/critique` still
  fails, ship what you have and emit a `[skill:NOTE]` line summarising
  the unresolved finding so it surfaces in the live build log.

The final-gate `/critique` runs as a normal sequential call (not a `Task`
subagent) so the main Claude owns the veto decision and the loop-back
trigger directly. The single allowed loop-back uses `/design-taste-frontend`
or `/ui-ux-pro-max` sequentially (per the routing above) — no fan-out on
the corrective pass.

#### `/critique` checklist additions

`/critique` MUST explicitly verify each item below before returning clean.
Treat any FAILURE as a layout violation that triggers the single allowed
loop-back:

  - **No dead horizontal space.** No section has empty grid cells for its
    actual N. A 2-metric MetricsBand renders 2 cells, not 4 + 2 blanks. A
    1-testimonial section renders a single centered max-width card, not a
    full-width sprawl. A 3-image ExampleUGC renders 3 tiles, not 5 with 2
    invisible blanks.
  - **375px mobile viewport pass.** Every section renders cleanly at 375px
    wide — no horizontal scroll, no overflowing tiles, captions readable,
    sticky banner + nav stacking sanely.
  - **Multi-image sections are GRIDS, not stacks.** Strict for Example UGC
    (4–5 cols desktop, 1 col at 375px), About lifestyle photos (1/2/2×2
    based on N), and any other 2+ image surface.
  - **No image renders at viewport width** outside the actual Hero.
  - **No embedded social posts.** ExampleUGC tiles are proof images
    (`<img>`) or self-hosted clips (native `<video>` for `EXAMPLE_VIDEO`
    assets) with optional brand chips + view-count sub-captions — never
    `<iframe>` to TikTok / Instagram / YouTube, and never a remote social
    video URL. Self-hosted `<video>` good; social embed bad.
  - **Execution matches `plan.md`.** `/critique` MUST read
    `<workdir>/out/_meta/plan.md` and confirm the composed page honors the design
    contract: content section list matches (or every dropped content
    section is noted in `## Divergences` with a reason), statement
    moments match, motion philosophy matches, anti-goals are not
    violated. The structural shell (`TrialCountdownBanner`, `SiteNav`,
    `Footer`) is part of the scaffold contract, not the plan, and is NOT
    subject to this check. An UNDOCUMENTED divergence from `plan.md` is
    a layout violation that triggers the loop-back. A DOCUMENTED
    divergence (under `## Divergences`) is accepted as long as the
    reason is sound.

If any check fails, do the one allowed loop-back per Step 7d's
finding-type routing (grid / typography / spacing / accessibility →
`/design-taste-frontend`; composition / visual-hierarchy / vibe →
`/ui-ux-pro-max`; default `/ui-ux-pro-max`) with the failing checks
listed verbatim, then re-run `/critique`. Stop only when `/critique`
returns clean or you have already done the loop-back once.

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
      `src/lib/{types,assets,brands,brief}.ts` were edited.
- [ ] Sections composed in order: Nav → Hero → Niches → Metrics →
      Example UGC → Brand breakdown → Trusted by → Testimonials → About →
      Contact → Footer (reordered only when the creator's strengths warrant
      it).
- [ ] **No social-media EMBED re-introduced** — no `<iframe>` to
      TikTok/IG/YT appears anywhere in `index.astro`. Video appears ONLY as
      self-hosted `<video>` playing an `EXAMPLE_VIDEO` asset from `./assets/`.
- [ ] `ExampleUGC` fed the merged work `items` (VIRAL_SCREENSHOT images +
      EXAMPLE_VIDEO clips, each with per-asset `brand` + `viewCount` from
      `BriefAsset`), with `items[].type` set so clips render as `<video>` and
      screenshots as `<img>`.
- [ ] `BrandBreakdown` fed `deriveBrandBreakdown(workAssets, …)` output —
      branded, view-counted screenshots AND videos (NOT `form.featuredVideos`,
      which does not exist). Section self-hides when no brand row carries real
      detail — no invented stats.
- [ ] When `brief.liveExamples` is present: live tiles composed FIRST (each
      with `liveId`), `liveEndpoint={brief.liveExamples.endpoint}` passed to
      `ExampleUGC`, LIVE_EXAMPLE assets copied into `public/assets/` and
      included in the `deriveBrandBreakdown` input, and NO Magic `BentoGrid`
      swap for the Example UGC section. When absent: nothing different.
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

**Design plan confirmation** — emit a `[skill:NOTE]` line so the live log
carries the audit trail:

- [ ] ✅ `plan.md` written to `<workdir>/out/_meta/plan.md` BEFORE Step 3
      (Step 2.5) and contains all eight mandatory sections (Creator
      narrative & brand position; Design direction; Sections plan; Motion
      philosophy; Skills to invoke; Effects & accent moments; Anti-goals;
      Build verification checklist). Writing to the workdir root
      (`<workdir>/plan.md`) is WRONG — the worker's defensive cleanup
      strips it before the build and the plan is lost.
- [ ] ✅ Any execution divergence from `plan.md` documented in a
      `## Divergences` section appended to `<workdir>/out/_meta/plan.md`.

**Design-review chain confirmation** — emit a `[skill:NOTE]` line for each
of these so the live log carries the audit trail:

- [ ] ✅ `/design-taste-frontend` ran (Step 2 + Step 7a parallel fan-out).
- [ ] ✅ `/ui-ux-pro-max` ran (Step 2 + Step 7a parallel fan-out), read the
      vendored design-refs as constraints.
- [ ] ✅ `/bolder` ran (Step 7a parallel fan-out) — OR explicitly skipped
      because the vibe is `MINIMAL` / `LUXURY` / `DARK_MODE`.
- [ ] ✅ `/overdrive` ran (Step 7a parallel fan-out) — OR explicitly
      skipped because the vibe is `MINIMAL` / `LUXURY` / `DARK_MODE`.
- [ ] ✅ `/critique` ran (Step 7a parallel fan-out first pass + Step 7d
      sequential final gate) and returned clean — OR one loop-back to
      `/design-taste-frontend` or `/ui-ux-pro-max` (per finding-type
      routing) was performed and the second-pass `/critique` was
      attempted. `/critique` MUST also verify execution-vs-`plan.md`
      alignment as part of the final gate.
- [ ] ✅ All applicable Step 7a review subagents (3 or 5 per the vibe
      table) were spawned **in a single message** (parallel `Task`
      fan-out), each with a READ-ONLY contract (no file writes), and main
      Claude synthesized their reports using the contradiction-resolution
      priority order
      `/critique` > `/design-taste-frontend` > `/ui-ux-pro-max` >
      `/bolder` > `/overdrive`.

**Layout-contract verification** (per Section layout contract above):

- [ ] No section has dead horizontal space for its actual N (MetricsBand,
      Testimonials, ExampleUGC, About collage all content-count-aware).
- [ ] Every section passes a 375px-wide viewport check — no horizontal
      scroll, captions readable, sticky banner + nav stack cleanly.
- [ ] Multi-image sections render as grids, never as stacked full-width
      images.
- [ ] No image renders viewport-width outside the Hero.
- [ ] No social-media embed iframe anywhere in the output.

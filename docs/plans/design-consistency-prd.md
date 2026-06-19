# Design-Consistency PRD — App-Wide Palette + Typography Alignment

**Status:** Draft for owner review
**Date:** 2026-06-18
**Source of truth:** `docs/DESIGN_SYSTEM.md` (treated as law throughout)
**Goal (owner's words):** "The design language is very scattered. There are colors all over the place and stuff is just not consistent." Reduce the palette — **keep the blues, cut the rest** — and align every page to the design system.

---

## 1. Executive Summary — top systemic problems

1. **Color sprawl is real and large.** Across `app/` + `components/` there are **~398 truly off-palette color-class usages** (purple / pink / fuchsia / violet / indigo / orange / cyan / teal / sky), **~26 off-palette `green-*`** (a duplicate of the canonical `emerald` success color), **421 raw hex literals** in `.tsx`, **27 arbitrary `-[#…]` color classes**, and **53 gradients across 44 files**. The design system only sanctions **blues + neutrals + four semantic colors (success/warning/danger/primary) + platform colors + a documented chart ramp**.

2. **A "premium tier = violet" theme has metastasized.** The single biggest off-palette pattern: the Max/premium plan is colored violet (`#7c3aed` / `violet-500/600` + violet glow shadows) across `app/pricing/page.tsx`, `app/pricing/decide/page.tsx`, `app/reconcile/page.tsx`, the landing Max card, and the admin MAX badge. None of this is in the design system. **It should be blue.**

3. **The Sapient "AI Video Feedback" feature is themed indigo end-to-end** (`components/sapient/VideoFeedback.tsx`, `Brain3D.tsx`, the landing AI section) — `indigo-500/600` buttons, tints, and 3D light colors. Indigo is only sanctioned as the *TikTok chart accent* (`--color-tiktok-accent`), not as a feature accent. **It should be blue.**

4. **The serif `font-display` is overused and, on the marketplace, applied to entire headings.** The design system says `font-display` is for **emphasis words only — one word per heading max**, wrapped in `<em> italic text-blue-600`. But `components/marketplace/CreatorProfileView.tsx` applies `font-display` to ~8 full headings (`Trending now`, `Top performing`, `About`, the hero h1/h2), `app/marketplace/page.tsx` and `components/marketplace/CreatorCard.tsx`/`InquiryForm.tsx` do the same, and landing pricing-card titles (`app/page.tsx:2729/2787/2843/2911`) plus `app/pricing/decide/page.tsx:274` are full-heading serif. **Verdict below: keep `font-display` only as `<em>`-scoped emphasis; strip it from whole headings.**

5. **The marketplace surfaces are hard-coded to a light theme and aren't theme-aware.** `CreatorProfileView.tsx` / `MarketplaceClient.tsx` / `CreatorCard.tsx` use raw `text-gray-900`, `bg-gray-50`, `border-gray-200`, `text-gray-400` rather than themed utilities (`.text-themed`, `surface-card`, `border-themed`). This both breaks dark mode and is a primary source of the "colors all over the place" feel.

6. **Platform colors are applied raw instead of via tokens.** `text-pink-500` (Instagram), `#1877F2` (Facebook), `#FF0000` (YouTube), `#00f2ea` (TikTok neon) appear inline across accounts, onboarding, posts, leaderboard. The design system defines `text-instagram`, `bg-tiktok`, `--color-tiktok-accent`, `--chart-youtube`, `--chart-facebook` — these should be the only source.

7. **A "blue→cyan brand gradient" recurs as decoration.** `bg-gradient-to-r/br from-blue-… to-cyan-…` appears ~10× on avatars, progress bars, and connect buttons (settings, onboarding, posts upload, sidebar). The design system calls for **solid `--color-primary`**, not gradients, on surfaces. (Light-mode `.glass-button-primary` already flattens to solid; these inline gradients fight it.)

8. **Two accent-identity maps deliberately expose off-palette colors** — `components/inspiration/SectionHeader.tsx` (orange/blue/amber/**violet**) and `app/admin/components/AdminSectionHeader.tsx` (blue/**violet**/**cyan**/amber). These are *documented* in the design system's "Section Header Pattern", so they conflict head-on with "keep blues, cut the rest." **This needs an explicit owner decision (see §6).**

---

## 2. Target Design Tokens — the north star

Everything maps to these. Quoted values are the literal tokens from `app/globals.css` / `docs/DESIGN_SYSTEM.md`.

### 2.1 Allowed color palette (reduced)

| Role | Token / class | Light | Dark | Where it lives | Notes |
|---|---|---|---|---|---|
| **Primary (the blue)** | `--color-primary` / `blue-600` | `#2563eb` | `blue-500` `#3b82f6` | globals.css | Primary buttons, active states, links, all generic accents |
| Primary hover | `--color-primary-hover` | `#1d4ed8` | `#2563eb` | globals.css | |
| **Success** | `--color-success` / `emerald-500/600` | `#059669` | `#10b981` | globals.css | Positive states, earnings-up |
| **Warning** | `--color-warning` / `amber-500/600` | `#d97706` | `#f59e0b` | globals.css | Warnings, "earnings", pending |
| **Danger** | `--color-danger` / `red-500/600` | `#dc2626` | `#ef4444` | globals.css | Errors, destructive |
| Background | `--background` | `#f7f7f8` | `#09090b` | globals.css | Page bg |
| Surface | `--surface` | `#ffffff` | `#18181b` | globals.css | Cards (`.surface-card`) |
| Surface secondary | `--surface-secondary` | `#f0f0f2` | rgba | globals.css | Nested cells |
| Text | `.text-themed` / `--glass-text` | `#111` | `#f4f4f5` | globals.css | Body text |
| Text muted | `.text-themed-muted` | `#6b7280` | `#a1a1aa` | globals.css | |
| Text dim | `.text-themed-dim` | `#9ca3af` | `#71717a` | globals.css | |
| **Instagram** | `--color-instagram` / `.text-instagram` | `#E1306C` | same | globals.css | **Platform UI only** |
| **TikTok** | `--color-tiktok` / `.text-tiktok` | `#010101` | `#ffffff` | globals.css | **Platform UI only** |
| TikTok accent | `--color-tiktok-accent` | `#6366f1` (indigo) | same | globals.css | **TikTok charts/bars only** |
| **Chart ramp** | `--chart-1 … --chart-8`, `--chart-views/-videos/-earnings`, `--chart-instagram/-tiktok/-youtube/-facebook` | per globals.css | per globals.css | globals.css | **Inside charts only** (recharts/d3). Cyan/violet/pink/teal are *allowed here and nowhere else.* |

**The blues to keep:** `blue-600` (light primary), `blue-500` (dark primary), `blue-400`/`blue-700` for hover/secondary depth, plus `blue-50`/`blue-100` tints for soft backgrounds. The `.text-shimmer` blue gradient (`#2563eb → #93c5fd`) and `.conic-border` (blue/indigo) in globals.css are blue-family and **stay**.

**The colors to cut everywhere outside charts/platform UI:** purple, pink, fuchsia, violet, indigo (non-TikTok), orange, cyan, teal, sky, raw `green-*`. Map each:
- `violet`/`purple`/`fuchsia`/`indigo` (decorative) → **blue** (`--color-primary`)
- `cyan`/`sky`/`teal` (decorative) → **blue**
- `orange` (status) → **`--color-warning` (amber)**
- `green-*` → **`--color-success` (emerald)**
- `pink-500` (Instagram) → **`.text-instagram`**; FB/YT raw hex → platform/chart tokens

### 2.2 Typography — the `font-display` verdict

**Decision: KEEP `font-display` (Libre Caslon serif) — but ONLY as an `<em>`-scoped emphasis word, never on a whole heading.** This is exactly what the design system prescribes ("Applied sparingly — one word per heading maximum"). Do **not** delete the font or the `--font-display` variable.

- **Canonical-correct usage (leave as-is):** dashboard greeting `app/dashboard/page.tsx:462` (`font-display italic` on just the name); `SectionHeader.tsx:87` and `AdminSectionHeader.tsx:107` use `[&_em]:font-display [&_em]:italic` (em-scoped — correct).
- **Violations to fix (strip `font-display` from the full heading; if emphasis is wanted, wrap one word in `<em>`):**
  - All marketplace headings → see §4 (the biggest cluster)
  - `app/page.tsx:2729 / 2787 / 2843 / 2911` (pricing card titles)
  - `app/pricing/decide/page.tsx:274` (tier title)

Heading scale, weights, and mono numerals already follow the design system's "Heading Scale" and `.nums` utility — no systemic change needed there.

### 2.3 Spacing / radii / shadows

Already well-tokenized in globals.css; keep the design system's radius scale:
- Content cards `rounded-[14px]` (0.875rem) via `.surface-card`
- Glass panels `rounded-2xl` (16px) via `.glass-panel`
- Buttons/inputs `rounded-xl` (12px)
- Nested `rounded-lg` (8px); badges `rounded-full`

**Watch-out found:** the marketplace uses `rounded-lg`/`rounded-xl` directly on ad-hoc `border border-gray-200 bg-gray-50` divs instead of `.surface-card`/`.surface-secondary`. Migrate these to the card utilities so radius + border + bg come from one place. Shadows: standardize on `.chart-card` for analytics tiles and the design-system button shadow; no new shadow tokens needed.

---

## 3. Global changes (highest leverage — fix once, fixes everywhere)

These are P0 because they neutralize whole categories of drift.

1. **`app/layout.tsx` / `tailwind.config.ts` — keep the serif font wired up** (do NOT remove `Libre_Caslon_Display` or `font-display` in tailwind). The fix is *usage*, not the font. No change to layout.tsx font loading.

2. **`components/ui/Button.tsx` — already 4 variants (primary/secondary/ghost/danger), good.** One nit: `danger` uses `text-red-500` literals — fine (red is the danger token). Keep as the single button source; the PRD's per-area work should **replace ad-hoc colored buttons with `<Button variant=…>`** rather than inline `bg-violet-600`/`bg-indigo-500` buttons (pricing, reconcile, sapient, admin inspiration all hand-roll colored buttons today).

3. **`components/ui/Badge.tsx` — already maps to semantic tokens (success=emerald, warning=amber, error=red).** Make this the single badge source: per-area work should replace inline `bg-violet-500/20 text-violet-300` / `bg-purple-500/15` / `bg-orange-500/20` pills with `<Badge variant=…>`.

4. **`app/globals.css` — add two helper utilities to make migration mechanical:**
   - A flat primary surface tint (`--color-primary`/10) helper, to replace the recurring `bg-gradient-to-br from-blue-…/30 to-cyan-…/30` avatar/icon-chip gradients with a solid tint.
   - (Optional) a `.accent-chip` class encoding the SectionHeader icon-chip (`h-10 w-10 rounded-xl bg-[color]/10`) once the accent decision (§6) is made, so the chip color is one token.
   - **Leave** `.text-shimmer`, `.conic-border`, `.skeleton-shimmer`, `.glass-button-primary` (blue-family / functional). Note `.glass-button-primary` (line 217) defines a `from-blue-700 to-blue-500` gradient but is **overridden to solid in light mode** (line 231) — acceptable; revisit only if dark-mode buttons should also be flat.

5. **`components/inspiration/SectionHeader.tsx` + `app/admin/components/AdminSectionHeader.tsx` — collapse the accent maps** (pending §6 decision). If owner says "blue only", reduce both `ACCENT` records to `blue` (+ `amber`/`red` if semantic identities are wanted), removing `orange`/`violet`/`cyan`. This single edit recolors every Inspiration and Admin section header.

6. **`components/leaderboard/shared.tsx:83,85` — route platform colors through tokens** (`text-cyan-…`→`--color-tiktok-accent`, `text-pink-…`→`.text-instagram`). This is imported by the marketplace and leaderboard, so it fixes multiple surfaces at once.

7. **Marketplace theming pass** (`components/marketplace/*`) — convert raw `text-gray-*`/`bg-gray-*`/`bg-white` to themed utilities and `.surface-card`/`.surface-secondary`, and strip whole-heading `font-display`. High leverage because the marketplace is the public face and the worst serif/gray offender. (Detailed in §4.)

---

## 4. Per-area change list (concrete offenders)

Format: `path:line — current → target`. Line numbers from the audit; verify before editing. "→ blue" means `--color-primary` / `blue-600`(light)/`blue-500`(dark) or `<Button variant="primary">`.

### Public marketplace + creator profile (P1, public-facing)
- `components/marketplace/CreatorProfileView.tsx:34` — `text-gray-900` stat numeral → `.text-themed`
- `…:37` — `text-gray-400` label → `.text-themed-dim`
- `…:46,86,87` — `border-gray-200 bg-gray-100` / `bg-gray-50` / `bg-gray-100 text-gray-500` tiles & cards → `.surface-secondary` / `.surface-card` + `.text-themed-muted`
- `…:148` — `font-display text-4xl text-gray-900` hero h1 → strip `font-display` (or `<em>` one word); `text-gray-900`→`.text-themed`
- `…:197,209,221,233,277,286` — `font-display text-2xl text-gray-900` section headings (`Trending now`, `Top performing`, `Where to find me`, `Brands…`, `About`, …) → **strip `font-display`**, use `text-themed`. These six are the core of the owner's "serif everywhere" complaint.
- `…:61` — `bg-gradient-to-t from-black/70` photo legibility scrim → **keep** (functional overlay on imagery, not chrome)
- `app/marketplace/page.tsx:80` — `font-display text-4xl text-gray-900` directory h1 → strip serif; `.text-themed`
- `components/marketplace/CreatorCard.tsx:57` — `font-display text-lg text-gray-900` card name → strip serif; `.text-themed`; audit the ~14 raw gray/white classes here → themed utilities
- `components/marketplace/InquiryForm.tsx:70` — `font-display text-xl text-gray-900` "Message sent" → strip serif; `.text-themed`
- `components/marketplace/MarketplaceClient.tsx` — ~21 raw `text-gray-*`/`bg-white` → themed utilities

### Pricing (P1) — kill the violet premium theme
- `app/pricing/page.tsx:81-82,156,162` — `text-violet-500`, `bg-violet-600 hover:bg-violet-500`, `border-violet-500/30` → blue / `<Button variant="primary">`
- `app/pricing/decide/page.tsx:157-159` — `text-violet-400`, `border-violet-500/50`, `bg-violet-600 … shadow rgba(139,92,246…)` → blue, drop violet glow
- `…:256` — `bg-violet-600` "most popular" badge → `<Badge>` blue
- `…:268` — `border-violet-500/60 shadow rgba(139,92,246,0.18)` → blue border, blue/neutral shadow
- `…:274` — `font-display text-3xl` whole tier title → strip serif
- `…:412-418,450-471,508` — `bg-violet-500/[0.05]`, `text-violet-600`, `bg-violet-500/60`, comparison column `tone:"violet"` → blue

### Reconcile (P1)
- `app/reconcile/page.tsx:240,251,281,303` — `border-violet-500/60 bg-violet-500/[0.06]`, `bg-violet-600`, `bg-violet-500/15 text-violet-600`, primary button `bg-violet-600 hover:bg-violet-500 shadow rgba(139,92,246,0.3)` → all → blue / `<Button variant="primary">`
- `…:189` — `text-shimmer font-display italic` → **keep** (em-scoped emphasis, correct)

### Accounts (P1) — platform connect buttons
- `app/accounts/page.tsx:685` — `bg-gradient-to-tr from-purple-600 via-pink-500 to-orange-400 … shadow-pink-500/25` (IG connect) → solid `bg-instagram` (or `<Button variant="primary">` with an IG glyph)
- `…:693` — `bg-gray-900 hover:bg-black` (TikTok) → `bg-tiktok` token
- `…:703` — `bg-[#FF0000] hover:bg-[#cc0000]` (YouTube) → `--chart-youtube` / platform token
- `…:711,761` — `bg-[#1877F2]` / `text-[#1877F2]` (Facebook) → `--chart-facebook` / platform token

### Sapient "AI Video Feedback" (P1) — kill the indigo theme
- `components/sapient/VideoFeedback.tsx:81,174,200-201,249,262,269,286` — `text-indigo-500/600`, `bg-indigo-500/10`, `bg-indigo-500/20`, `bg-indigo-500 hover:bg-indigo-400` button, `hover:border-indigo-400` → blue (`text-blue-600`, `bg-blue-500/10`, `<Button variant="primary">`)
- `components/sapient/Brain3D.tsx:127-129` — 3D lights `#818cf8`,`#22d3ee`,`#a5b4fc` → blue family (`#3b82f6`/`#60a5fa`) — decorative 3D lighting, recolor if strict
- `…:196` — `bg-indigo-500/10 text-indigo-600` vibe toggle → blue

### Onboarding (P1)
- `app/onboarding/page.tsx:587` — `bg-purple-500/10 text-purple-600` → blue
- `…:604,605,870,1873,1874` — `text-cyan-500`/`text-violet-500` stat accents → blue / `.text-themed-dim`
- `…:727,734,872,1023` — `text-pink-500`/`bg-pink-500` (IG) → `.text-instagram`/`.bg-instagram`
- `…:749` — `bg-cyan-400` (TikTok progress) → `--color-tiktok-accent`
- `…:1277` — `bg-gradient-to-br from-blue-600/20 to-blue-500/20` → flat `--color-primary`/10
- `…:1351,1367,1419,1434-1448,1468` — AI/status card `text-violet-500`, `bg-violet-600`, `from-violet-500/10 to-blue-500/10`, `bg-purple-500/15` → blue
- `…:199` (HTML string) — `linear-gradient(#2563eb,#06b6d4)` progress bar → flat `#2563eb`
- `app/onboarding/brand/page.tsx:556,1269,1608` — `from-blue-500 to-cyan-400` / `from-blue-600 to-cyan-500` gradients → flat blue
- `…:598,599,653,893,1132,1248,1249,1750-1751,2230` — `text-violet-500`/`text-cyan-500` → blue
- `…:1390,1796` — `text-pink-500` → `.text-instagram` / blue
- `…:664-672,693` — chart `#06B6D4`,`fill="#8B5CF6"` → `--chart-views` / `--chart-videos`

### Landing (`app/page.tsx`) (P2 — intentionally light, but off-palette accents to blue)
- `:562` — `linear-gradient(90deg,#3b82f6,#8b5cf6,#ec4899)` → blue-only ramp or solid
- `:784,919` — `from #93c5fd,#3b82f6,#10b981` → blue ramp (emerald only if it's a success metric)
- `:1235-1236,1244-1245,2002,2118,2120,2180,2348` — `bg-violet-50`/`text-violet-600`/`bg-fuchsia-50`/`text-cyan-500` feature accents → blue
- `:2263,2278-2300,2340` — `bg-pink-400` + `bg-pink-100/bg-violet-100/bg-cyan-100` thumbnail tints → neutral `surface-secondary`
- `:2561-2563,2586-2595` — `bg-indigo-600/25`,`bg-cyan-500/15`,`bg-fuchsia-600/10` blur orbs + `from-indigo-300 via-sky-300 to-cyan-200` clip-text → blue-only glows/ramp
- `:2632-2634` — metric bars `from-emerald-400 to-teal-300`, `from-sky-400 to-cyan-300`, `from-violet-400 to-fuchsia-300` → success / blue / blue
- `:2663,2729,2787,2833-2884,2900-2923` — Max/Brand pricing cards: strip whole-heading `font-display` (2729/2787/2843/2911), recolor `violet`/`indigo` card chrome (`#7c3aed`/`#4f46e5`/`text-violet-700`/`border-indigo-200`) → blue
- `:1878,1944` — `from-purple-500 via-pink-500 to-orange-400` IG glyph → keep ONLY if it's the literal Instagram brand mark; else `bg-instagram`
- Note: landing is hard-coded light (`text-gray-*`/`bg-white`); only flag if the owner wants dark-mode parity on landing.

### Campaigns (P2)
- `app/campaigns/[id]/page.tsx:2171,2177,2184,2194,2198,2353,2360` — `bg-sky-600/10 text-sky-400 border-sky-600/20` CPM badges + `text-sky-500/400` → blue (or a `<Badge>` "info" style)
- `…:2412` — `bg-gradient-to-br from-blue-600/20 to-blue-500/20` → flat
- `components/campaigns/ManualMatchPanel.tsx:332,337` — `text-pink-500` (IG), `text-[#1877F2]` (FB) → platform tokens
- `…:347-351` — match-color ramp `purple-500`/`cyan-500`/`orange-500`/`indigo-500` (border/bg/ring/dot ×4) → blue + `--chart-*` tokens (this is a categorical color-code; use the chart ramp)
- `…:437,1428,1554,1568,1795,2200` — `bg-white dark:bg-white/10` → `surface`/`surface-secondary`

### Posts / planner (P2)
- `components/posts/BatchDriveModal.tsx:995,998,1061,1089,1111,1139` — `border-cyan-500/20 bg-cyan-500/5`, `text-cyan-400`, `bg-cyan-500/20 text-cyan-700` → blue
- `…:1180` — `from-blue-500 to-cyan-400` progress → flat blue
- `components/posts/PlannerSlideout.tsx:263` — `text-[#1877F2]` (FB) → platform token
- `…:1815` — `text-pink-500` → `.text-instagram` / semantic
- `…:2189` — `text-orange-500 hover:bg-orange-500/10` → `--color-warning` or blue
- `…:2948` — `from-green-700/30 to-green-500/30` → `--color-success` flat
- `…:3037,3081` — `from-blue-700/30 to-blue-500/30`, `from-blue-600 to-cyan-500` → flat blue
- `…:3370` — `bg-white dark:bg-gray-800` → `surface`
- `components/posts/VideoUploadSection.tsx:291,333,359,398` — blue→blue/cyan gradients → flat blue
- `app/posts/create/page.tsx` — stray `pink-500` + `green-*` → `.text-instagram` / `--color-success`

### Leaderboard / community (P2)
- `components/leaderboard/CreatorLeaderboard.tsx:84-86,94` — rank tints `sky-100/orange-100/violet-100` + `#3` `orange-300` → neutral or blue
- `…:101` — `#1` gold `from-amber-400/15 via-amber-300/5` gradient → keep amber as a deliberate "top rank" warning-tier accent, OR neutralize (owner call); flag gradient
- `…:177` — big metric `text-indigo-600 dark:text-violet-400` → blue
- `components/leaderboard/RankedCreatorRows.tsx:55` — `border-orange-400 bg-orange-400` (#3) → neutral/semantic
- `app/community/*` — `cyan-500` (×8), `violet-500` (×5), `pink` (×3) → blue / platform tokens
- `app/brand/dashboard/Brand*Section.tsx` (`:330/335/360/363/488/495`, `LatestPostsSection:287/295`) — `cyan-600/400` + `pink-600/400` platform color-coding → `--color-tiktok-accent` / `.text-instagram` (these are platform legends, route through tokens)

### Engagement (P2)
- `app/engagement/page.tsx` — stray `cyan-500` → blue
- `components/engagement/ProxyConfigModal.tsx`, `BatchLinkCookiesModal.tsx` — `green-*` → `--color-success`

### Settings (P2)
- `app/settings/page.tsx:356,466` — `from-blue-600/30 to-cyan-500/30` / `from-blue-600 to-cyan-500` → flat blue
- `…:483` — `bg-purple-500/10 text-purple-500` → blue
- `…:507,529,551,578,600` — `accent-purple-500` checkboxes (×5) → `accent-blue-600`

### Admin (P3 — auth-gated, lower traffic, recently redesigned to "editorial/mono")
- `app/admin/components/AdminSectionHeader.tsx:45-49,57-61` — accent map `violet`/`cyan` identities → collapse to blue + semantic (see §6)
- `AdminStatsTab.tsx:220,509,535,761,772,783` — `text-cyan-500`, `text-purple-500` (Database/Server icons), `bg-violet-500/20`/`bg-purple-500/20` (MAX/plan badges), `bg-orange-500/20` (not-onboarded) → blue / `--color-warning`
- `…:377,475,494` — chart `#6366f1` bars/lines → `--chart-3` (chart-internal, lower priority)
- `AdminInspirationTab.tsx:1174,1475` — `bg-purple-500/15` badge, `bg-violet-600 hover:bg-violet-700` button → blue / `<Badge>` / `<Button>`
- `AdminSystemHealthTab.tsx:81-82` — `text-orange-600 bg-orange-500/10 ring-orange-500/20` → `--color-warning` amber
- `AdminManageTab.tsx:118,220` — `bg-green-500/20 text-green-400`, `bg-orange-500/20 text-orange-400` → `--color-success` / `--color-warning`
- `AdminNav.tsx:98,105` — edge-fade gradient masks → **keep** (functional scroll fade, not color decoration); reduce any per-tab `purple` accent to blue

### Auth (P1 — public, and one page got missed in the prior de-slop)
- `app/register/brand/page.tsx:54-55` — `bg-cyan-600/40 animate-blob`, `bg-indigo-600/30 animate-blob` floating orbs → **remove** (this is the only surviving `animate-blob` slop; the other login pages were already de-slopped per PR #407)
- `…:79,159` — `bg-gradient-to-r from-blue-600 to-cyan-600` buttons → `<Button variant="primary">` (solid blue)
- `app/login/page.tsx`, `app/login/brand/page.tsx`, `app/community/login/page.tsx`, `app/register/page.tsx`, `app/forgot-password/page.tsx` — **already clean** (no off-palette colors found); use these as the reference for the register/brand fix.

### UI primitives (already compliant — keep as reference)
- `Button.tsx`, `Badge.tsx`, `Input.tsx`, `Toast.tsx`, `Toggle.tsx`, `Spinner.tsx`, `GlassCard.tsx` use only blue + semantic + themed tokens. `Modal.tsx:58-59` uses `bg-blue-600/20`/`bg-blue-500/20` blur glows — blue-family, **keep**. **No changes needed**; the work is migrating feature code to *use* these primitives.

---

## 5. Prioritization & rough effort

**P0 — Global / shared (do first, highest leverage; ~1–1.5 days)**
1. Accent-map collapse in `SectionHeader.tsx` + `AdminSectionHeader.tsx` (pending §6) — recolors all Inspiration/Admin headers in 2 files.
2. `components/leaderboard/shared.tsx` platform-token fix — fixes leaderboard + marketplace at once.
3. Add the flat-primary-tint helper to `globals.css`; replace the recurring `from-blue-… to-cyan-…` gradient idiom.
4. Establish the "use `<Button>`/`<Badge>` not inline colored buttons/pills" rule and apply to the worst hand-rolled cases.
5. Confirm `font-display` stays (no layout/tailwind change) — just enforce em-scoping.

**P1 — High-traffic / public surfaces (~2–3 days)**
- Marketplace theming + serif strip (biggest single cluster)
- Pricing + pricing/decide + reconcile (kill violet premium theme)
- Sapient video-feedback (kill indigo theme)
- Accounts connect buttons (platform tokens)
- Onboarding (creator + brand)
- `app/register/brand/page.tsx` de-slop (remove blob orbs)

**P2 — App pages & feature components (~2–3 days)**
- Landing accent recolor + pricing-card serif (large file, mostly mechanical)
- Campaigns/[id], posts/planner, engagement, settings, brand dashboard sections, community pages

**P3 — Admin & chart internals (~1 day)**
- Admin tabs (auth-gated, recently redesigned, lowest traffic)
- Chart `#6366f1`/`fill` literals → `--chart-*` tokens

**Effort note:** ~398 off-palette occurrences + 421 hex literals is mechanical but voluminous; budget a focused page-by-page pass with `tsc`/build verification per area. The accent-map and shared-component changes alone retire a disproportionate share.

---

## 6. Open questions for the owner

1. **Accent identities (the real tension).** The design system *explicitly documents* a 4-accent Section-Header system — `orange` (live/trending), `blue` (primary/tracked), `amber` (curated), `violet` (playbook/formats) — used on the Inspiration page and mirrored in Admin (`violet`/`cyan`). "Keep blues, cut the rest" directly contradicts this. **Choose one:**
   - (a) **Blue-only** — collapse all section accents to blue; lose the per-section color identity. (Most aligned with your ask.)
   - (b) **Blue + semantic** — keep blue, amber (warning), red; cut orange/violet/cyan. Keeps a little variety while staying on-palette.
   - (c) **Keep the documented 4 accents** as a sanctioned exception (then update DESIGN_SYSTEM.md to say so explicitly). *Recommendation: (b).*

2. **Leaderboard rank colors.** Rank #1/#2/#3 currently use a gold (amber) gradient + sky/orange/violet tints. Do you want medal-style color-coding at all, or flatten ranks to blue + neutral? *Recommendation: keep #1 amber (reads as "top"), neutralize #2/#3.*

3. **Platform brand marks.** Instagram's connect button uses the real IG brand gradient (purple→pink→orange). Keep the authentic brand gradient on the *connect CTA only* (users recognize it), or flatten to solid `bg-instagram`? Same question for the multi-color IG glyph on the landing page. *Recommendation: keep the authentic gradient on the literal "Connect Instagram" button and the IG logo glyph; flatten everywhere else.*

4. **Chart ramp.** The data-viz palette (`--chart-1…8`, including cyan/violet/pink/teal) is documented and intentional for multi-series legibility. Confirm charts are **exempt** from "keep blues only" (they need categorical distinction). *Recommendation: exempt — charts keep the ramp; only non-chart UI is reduced.* If you want charts blue-only too, that's a separate mono-ramp decision (hurts multi-series readability).

5. **Landing & marketplace dark mode.** Both are currently hard-coded light (`text-gray-*`/`bg-white`). The palette cleanup will touch these anyway — do you want them made fully theme-aware (dark-mode support) in the same pass, or left light-only? *Recommendation: make marketplace theme-aware (it's app-adjacent); leave the marketing landing light-only.*

6. **`font-display` scope confirmation.** Confirm the verdict: keep the serif strictly as a one-word `<em>` emphasis (per design system), strip it from all whole headings. If you'd rather drop the serif entirely (sans everywhere), say so and we'll remove `--font-display` and the em rules instead. *Recommendation: keep as em-emphasis — it's a documented brand signature and looks intentional when scoped; the problem is only the marketplace/pricing misuse.*

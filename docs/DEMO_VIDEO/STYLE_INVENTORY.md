# RippleUGC — Style Inventory (Visual Brain)

> Source of truth for the demo video. Every motion-graphic shot must pull tokens
> from this file. Do NOT introduce generic motion-design colors (no neon
> magenta, no synthwave purple, no cyber green). RippleUGC's visual identity is
> editorial-tech: a Linear/Vercel-grade neutral palette with a SINGLE blue
> accent and Caslon italic emphasis.

---

## 1. Design DNA — One-line Summary

> Clean editorial SaaS. Solid neutral surfaces, a single saturated blue accent,
> Inter sans for everything except hand-picked italic Caslon emphasis words.
> Glass effects reserved for overlays. Spring physics everywhere. The brand
> voice is **"calm-confident", not "loud"**.

---

## 2. Color Tokens — Verbatim From `app/globals.css`

### Light Mode (primary mode of video)
| Token | Hex | Use |
|---|---|---|
| `--background` | `#f7f7f8` | Page background (default canvas) |
| `--foreground` | `#111111` | Body text |
| `--surface` | `#ffffff` | Primary card |
| `--surface-secondary` | `#f0f0f2` | Nested chip / stat cell |
| `--surface-hover` | `#eaeaed` | Hover state |
| `--glass-bg` | `rgba(255,255,255,0.75)` | Sidebar / modal blur |
| `--glass-border` | `rgba(0,0,0,0.07)` | Hairline divider |
| `--glass-text` | `#111111` | Primary text |
| `--glass-text-muted` | `#6b7280` | Secondary text |
| `--glass-text-dim` | `#9ca3af` | Tertiary text / metadata |
| `--color-primary` | `#2563eb` | Blue accent (THE accent) |
| `--color-primary-hover` | `#1d4ed8` | Pressed blue |
| `--color-success` | `#059669` | Emerald, earnings success |
| `--color-warning` | `#d97706` | Amber, view-bonus, warnings |
| `--color-danger` | `#dc2626` | Red, errors |
| `--color-instagram` | `#E1306C` | Instagram brand pink-magenta |
| `--color-tiktok` | `#010101` | TikTok black (light mode) |
| `--color-tiktok-accent` | `#6366f1` | TikTok chart indigo |
| YouTube brand | `#FF0000` | Hardcoded inside `<YouTubeIcon>` SVG |

### Dark Mode (used for "cinematic" beats — outro)
| Token | Hex |
|---|---|
| `--background` | `#09090b` |
| `--foreground` | `#f4f4f5` |
| `--color-primary` | `#3b82f6` |
| `--color-success` | `#10b981` |
| `--color-warning` | `#f59e0b` |

### Blue Shimmer Gradient (`.text-shimmer` — THE signature)
```
linear-gradient(90deg,
  #2563eb 0%,
  #3b82f6 25%,
  #93c5fd 50%,
  #3b82f6 75%,
  #2563eb 100%
);
```
4-second linear shimmer animation. **This must appear on the wordmark in the outro.**

### Conic Border Hover (Tailwind hidden gem)
`conic-gradient(from <angle>, #93c5fd, #3b82f6, #1d4ed8, #6366f1, #3b82f6, #93c5fd)` — spins
in 3s. Use on hovered cards in shot 7 (portfolio reveal) for premium feel.

---

## 3. Typography

### Families
| Family | Font | Variable | Tailwind | Loaded via |
|---|---|---|---|---|
| sans | Inter | `--font-inter` | `font-sans` | `next/font/google` |
| display | Libre Caslon Display (weight 400) | `--font-display` | `font-display` | `next/font/google` |

### Scale (extracted from real components)
| Context | Tailwind | Effective px @ 16px root |
|---|---|---|
| Landing hero h1 | `text-5xl md:text-7xl` font-extrabold | 48 → 72 px |
| Landing section h2 | `text-4xl md:text-6xl` font-bold | 36 → 60 px |
| App page title | `text-2xl` font-bold | 24 px |
| Card title | `text-base` font-semibold | 16 px |
| Section eyebrow | `text-[11px]` font-semibold uppercase tracking-[0.14em] | 11 px |
| Stat value | `text-lg` font-semibold tabular-nums | 18 px |
| Stat label | `text-xs` text-themed-dim | 12 px |
| Micro-copy | `text-xs` | 12 px |

### The Italic Caslon Pattern (CRITICAL)
Brand signature. ONE word per headline wrapped in Caslon italic, sometimes
shimmered. Real examples from the codebase:

- `*Automate* your UGC content workflow.` (hero)
- `You create. We handle *the rest.*`
- `Schedule once, publish *everywhere*`
- `Track *every* dollar you earn`
- `Your *command center* at a glance`
- `Everything *else* you need`
- `Good morning, *Eason*` (dashboard)
- `Brand *settings*`, `Your *team*`, `Your *creators*`, `Content *approval*`
- Implementation: `<span className="font-display italic text-shimmer text-[1.12em]">word</span>`
  or `[&_em]:font-display [&_em]:italic [&_em]:font-normal [&_em]:text-[1.08em]`
- Italic is **1.08–1.12× larger** than the surrounding sans to compensate for
  Caslon's optical x-height.

### Demo Video Headline Voicing
Every section title must follow this pattern. Pre-approved phrasings:
| Section | Headline | Italic word |
|---|---|---|
| Cold open | "What if your UGC posted *itself*?" | `itself` |
| Inspiration | "*Inspiration* on tap" | `Inspiration` |
| Metrics | "Track *every* dollar." | `every` |
| Auto-posting | "Publish *everywhere*." | `everywhere` |
| Auto-warmup | "Warm. Then *post*." | `post` |
| Discord | "Feedback that *finds you*." | `finds you` |
| Portfolio | "Your portfolio, *automatically*." | `automatically` |
| Outro | "**Ripple**UGC" — `Ripple` Caslon italic + shimmer, `UGC` Inter extrabold |

---

## 4. Component Inventory (Used or Recreated in Video)

### `components/ui/`
| Component | Visual purpose | Notes |
|---|---|---|
| `GlassCard.tsx` | The universal card wrapper. `variant="surface"` (default) for content, `variant="glass"` for modals. Mounts with `opacity:0→1, y:12→0, ease easeOut 350ms` | Replicate animation as default entry in Remotion |
| `Button.tsx` | primary / secondary / ghost / danger variants. Sizes sm/md/lg/icon. `active:scale-95` press feedback | Outro CTA uses primary `h-14 px-8 text-lg` |
| `Badge.tsx` | default / success / warning / error / glass | Status pills in shot 4 |
| `Toast.tsx` | Spring (400/25), enters from top with `opacity 0→1, y -20→0, scale 0.95→1` | Notification pings in shot 6 |
| `Modal.tsx` | Spring (400/30), `opacity 0→1, scale 0.95→1`, backdrop blur | Payout drawer reveal |
| `SlideoutPanel.tsx` | Right-edge drawer for Planner / Payments | Shot 3 payout drawer |
| `PlatformIcon.tsx` | TikTokIcon, InstagramIcon, YouTubeIcon SVGs — **copy these paths verbatim into the Remotion project** | Shot 4 fan-out targets |
| `Spinner.tsx` | rotating ring | Status pill "publishing" state |
| `Toggle.tsx` | iOS-style switch | Settings beat (optional cameo) |
| `Confetti.tsx` | particle burst | Use on shot 3 earnings counter reaching milestone |

### `components/inspiration/`
| Component | Visual purpose |
|---|---|
| `PopularCreatorCard.tsx` | 11-px square avatar + handle + follower count + 3 thumbnail strip. Hovers `bg-themed-hover` |
| `TrendingFormatCard.tsx` | Header text + niche tag chips + "🔥 trendScore" badge + rising/played-out arrow + example videos row |
| `AskPanel.tsx` | Center input "What hooks are working best right now?". Suggestions row. Typewriter answer + citation cards |
| `CitationCard.tsx` | Small clickable card linking back to original post — used as the "answer" output of AskPanel |
| `SectionHeader.tsx` | Eyebrow + icon chip + title (with italic word) + description |
| `SkeletonGrid.tsx` | Shimmer-sweep skeleton tiles for loading |
| `NicheFilterChips.tsx` | Filter chip row |

### `components/dashboard/`, `components/posts/`, `components/finances/`
| Component | Visual purpose |
|---|---|
| `ConsistencyHeatmap.tsx` | GitHub-style 7×N posting grid — green saturation by day | Cameo in metrics beat |
| `PostCard.tsx` | Square card with thumbnail + status pill + platform icon | Auto-posting beat |
| `PostCalendar.tsx` | Calendar grid of scheduled posts | Auto-posting beat |
| `PostPlannerTable.tsx` | Spreadsheet-style row of upcoming posts | Cameo |
| `PerformanceGraph.tsx` | Stacked-line view chart with platform colors | Metrics beat |
| `PaymentControlModal.tsx` | Earnings + payouts table | Metrics beat (drawer slide-in) |
| `CampaignStatsCard.tsx` | Big number + label, trend arrow | Metrics beat |
| `CampaignLeaderboard.tsx` | Ranked creator earnings rows | Metrics beat |
| `UnifiedVideoCard.tsx` | Thumbnail + caption + views + likes | Building blocks |

### `components/portfolio/`
| Component | Visual purpose |
|---|---|
| `AssetUploader.tsx` | Drag-drop zone with stages | Shot 7 left pane |
| `FormStepper.tsx`, `FormSteps.tsx` | Multi-step builder UI | Shot 7 left pane |
| `LiveLogStream.tsx` | Tail of build logs streaming in | Shot 7 cameo (build progress) |
| `StatusView.tsx` | Final "site live" panel | Shot 7 right pane reveal |

### `components/engagement/`
| Component | Visual purpose |
|---|---|
| `LinkCookiesModal.tsx`, `BatchLinkCookiesModal.tsx` | Warmup setup modal | Shot 5 reference |
| `ProxyConfigModal.tsx` | Proxy configuration | (not in demo) |

### `components/campaigns/`
| Component | Visual purpose |
|---|---|
| `MessagingIntegrations.tsx` | Discord / Slack integration card | Shot 6 (Discord chat embed) |
| `InspirationCard.tsx`, `InspirationSection.tsx` | Inline inspiration on campaigns | Cameo in shot 2 |

---

## 5. Layout & Spacing

| Token | Value | Use |
|---|---|---|
| Card padding | `p-6` (24 px) | Default GlassCard |
| Card padding compact | `p-4` / `!p-5` | PopularCreatorCard / TrendingFormatCard |
| Card gap (grid) | `gap-3.5` / `gap-4` | Card-to-card |
| Inline icon | `w-4 h-4` | Inline with text |
| Sidebar nav icon | `w-[18px] h-[18px]` | Nav row icons |
| Card-header icon | `w-5 h-5` | Section header icons |
| Section eyebrow tracking | `tracking-[0.14em]` | Section eyebrow |

### Border Radii
| Use | Value |
|---|---|
| Content card | `rounded-[14px]` |
| Glass panel | `rounded-2xl` (16 px) |
| Buttons / inputs | `rounded-xl` (12 px) |
| Nested elements | `rounded-lg` (8 px) |
| Badge | `rounded-full` |

### Shadows
| Use | Value |
|---|---|
| Glass highlight | `inset 0 1px 1px var(--glass-highlight)` |
| Primary button (light) | `0 1px 3px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.08)` |
| Hero image | `shadow-2xl shadow-gray-400/30` |
| Modal | `shadow-2xl` |
| Hero reflection | `blur-3xl gradient glow` below image |

---

## 6. Animations Already Living In The App

These are the existing motion patterns. The video MUST extend these — not
invent new motion vocabulary.

### Framer Motion Spring Configs (canonical)
| Name | Stiffness | Damping | Mass | Use |
|---|---|---|---|---|
| Snappy | 400 | 25–30 | — | Toast / modal / sidebar pill |
| Default | 150 | 20 | 0.5 | Hero 3D tilt / card hover |
| Gentle | 100 | 20 | 0.5 | AnimatedNumber counting |
| Slow | 50 | 30 | 1 | Hero dot-grid parallax |

### Entry Choreography Catalog
| Choreography | Where used today |
|---|---|
| `opacity 0→1, y 12→0, easeOut 350ms` | GlassCard mount (default) |
| `opacity 0→1, stagger 0.04s` | Stat-strip cells |
| `opacity 0→1, y 40→0, blur 8px→0, stagger 0.08s/word` | Landing hero word-by-word reveal |
| `opacity 0→1, scale 0.95→1, spring(400/30)` | Modal entry |
| `opacity 0→1, y -20→0, scale 0.95→1, spring(400/25)` | Toast entry |
| `whileTap scale 0.985` | Any clickable card |
| `whileHover y:-2, spring(400/25)` | Quick action cards |
| `layoutId slide spring(350/30)` | Active sidebar pill (also: planner status pill flips) |
| `rotate 360 linear infinite` | Refresh spinner |
| `width 0%→N%, spring(120/20)` | Dashboard platform-view bars |
| `rotateX/Y ±4deg tracking mouse + spring` | Hero 3D image tilt |
| Conic-gradient border spin 3s | Hover-card premium ring |
| `text-shimmer` linear gradient sweep 4s | Italic accent words |
| `.skeleton-shimmer` 1.6s ease-in-out infinite | Loading skeletons |

### Choreographies The Video Will Add (still on-brand)
- **Mask wipe** (`clip-path: inset(0 100% 0 0)` → `inset(0 0 0 0)`) — replaces a fade
- **Spring overshoot** (stiffness 200, damping 12) — cards landing with momentum
- **Letter-by-letter kinetic typewriter** — extends the word-reveal pattern
- **Depth parallax** (3-layer scroll: background dot grid −10 px, midground cards 0, foreground UI +20 px)
- **Magnetic snap** — cards align to a grid with a spring snap when ticked into place
- **Number tick (`AnimatedNumber`)** — exists in the codebase; extend to gentle spring counts up

---

## 7. Icons (Lucide-react names actually used)

Across `app/` + `components/`:

- Layout: `LayoutDashboard`, `LayoutGrid`, `Folders`, `CalendarDays`, `CalendarClock`, `ListVideo`
- Money: `DollarSign`
- Status: `CheckCircle2`, `AlertCircle`, `AlertOctagon`, `RefreshCw`, `Loader2`
- Stats: `TrendingUp`, `TrendingDown`, `BarChart3`, `Activity`, `Eye`, `Heart`, `MessageCircle`, `Users`, `Play`
- Posting: `Share2`, `Send`, `CloudUpload`, `Plus`, `Video`
- Brand: `Bot`, `Sparkles`, `Zap`, `Rocket`, `Star`
- Niches: `FlaskConical`, `Flame`
- Misc: `Clock`, `ChevronDown`, `ChevronLeft`, `ChevronRight`, `Building2`, `HardDrive`, `Download`, `ArrowUpRight`, `RotateCcw`
- Platform (custom): `TikTokIcon`, `InstagramIcon`, `YouTubeIcon` (in `components/ui/PlatformIcon.tsx`)
- Discord: use Lucide `Hash` + a custom Discord wordmark SVG for shot 6

**Rule**: Demo video must use only Lucide line icons (stroke 2) for consistency.
Brand glyphs (TT/IG/YT) use the in-repo SVG paths.

---

## 8. Brand Voice Rules (for kinetic typography copy)

- ALWAYS use sentence case for body text. **Never** ALL-CAPS headlines except in
  small section eyebrows where it's `tracking-[0.14em]` 11 px.
- Single italic Caslon word per headline. Never two.
- Periods are intentional — short clauses are part of the voice
  (e.g. `Warm. Then post.`).
- Numbers always `tabular-nums` so they don't jiggle when animating.
- Status verbs are present continuous: "scheduling…", "publishing…", "live".
- No emoji in product text. (Brand voice rule, even in the video.)
- Never use AI-cliché copy like "Supercharge your X" or "Unleash your Y".

---

## 9. What Counts As Off-Brand (auto-fail list)

The video must avoid every item below.

1. **Neon purple / pink / cyan** as a primary accent. The brand owns ONE blue.
2. **Black backgrounds** for non-outro shots. Default canvas is `#f7f7f8`.
3. **Times New Roman / generic serif** for emphasis. Caslon Display ONLY.
4. **Center-axis-only layouts** with title floating in the middle of a flat
   background. Every shot must have at least two depth planes.
5. **Cross-dissolve / cross-fade** as the primary transition. Use mask wipes,
   spring overshoots, clip-path reveals, magnetic snaps.
6. **Default ease-in-out** curves. Use spring physics or the codebase ease
   `[0.25, 0.4, 0.25, 1]` (the `fadeUp` curve from `app/page.tsx`).
7. **`motion-typography sans-serif`** (Bebas Neue, Anton, Knockout). Inter or
   Caslon ONLY.
8. **Stock-music-style synthwave gradients**. No magenta/blue 2-tone gradient.
   The only gradient is `.text-shimmer` (5-stop blue).
9. **PowerPoint bullets**. Information is shown as live UI, not as bullets.

---

## 10. Bringing The Brand Into Remotion

Required for the Remotion project (`demo-video/`):

1. Load fonts via `@remotion/google-fonts/Inter` (weights 400, 500, 600, 700, 800) and
   `@remotion/google-fonts/LibreCaslonDisplay` (weight 400).
2. Define brand tokens in a TypeScript `theme.ts` mirroring the CSS variables
   above — never inline hex.
3. Build a `<RippleCard>` component that mirrors `GlassCard` (surface + border
   + 14-px radius + standard mount animation).
4. Build a `<Italicize word="…">` component that renders the Caslon italic
   shimmer span. All headlines pass through it.
5. Build a `<PlatformGlyph kind="ig"|"tt"|"yt">` using the SVG paths verbatim
   from `components/ui/PlatformIcon.tsx`.
6. All springs use Remotion's `spring()` mapped to the canonical configs above.

This file is the source of truth. Update it if anything changes during builds.

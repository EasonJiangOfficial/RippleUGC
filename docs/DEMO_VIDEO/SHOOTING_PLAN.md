# RippleUGC Demo Video — Shooting Plan (v2 — Codex-revised)

> **v2 — May 27, 2026 — Codex creative-director pass.** Reorders the narrative
> to inspire → schedule → warmup → publish → earn → feedback → portfolio
> proof. Tightens to 58 s. Replaces feature-checklist storytelling with a
> single creator's story (`@kira.studio`) carried through every shot.
> Replaces animation-only surprises with product-causal surprises.
>
> The v1 section below this header is **superseded** for canvas/timing but
> preserved for the per-shot motion catalog — those animation choreographies
> still apply to the renamed v2 shots noted in the reorder map.
>
> **Format**: 1920×1080 at 30 fps. Target duration: 58 s (1740 frames). Hard
> cap: 75 s (2250 frames).

---

## v2 — Narrative arc (the through-line)

One protagonist: **@kira.studio**, a beauty creator working with Ribbon Studio
brands. Every shot is a beat in her single workflow this morning:

1. **Open** — the question "what if your UGC posted itself?"
2. **Inspiration** — she opens RippleUGC, the agent surfaces a hot format for
   her niche.
3. **Schedule + warmup** — she drops a video into a slot; the system reveals
   it's been silently warming her account FOR THIS POST since 4:59 ago.
   (The warmup is the *cause* of the next shot's reach, not a separate
   feature — Codex fix #4.)
4. **Publish** — one tap, the post fans out to IG/TT/YT. Status pills flip
   live.
5. **Earn** — the same post's views tick up, calculator chip snaps in,
   payout drawer slides — money lands in her bank. Confetti tied to the
   payout.
6. **Feedback loop** — Discord embed of the SAME post; brand approves the
   *next* episode, a portfolio link generates itself from her posted work.
   (Portfolio becomes a 3 s payoff INSIDE shot 6, not a separate 10 s
   feature — Codex fix #2.)
7. **Outro** — wordmark + CTA. The shot 6 portfolio link becomes the URL
   pill in the outro.

This is the *closed-loop* product story: a single creator goes from idea →
published → paid → repeat, in 58 seconds.

---

## v2 — Shot table (CANONICAL)

| # | v2 Title | Frames | Duration | Canvas | v1 source shots |
|---|---|---|---|---|---|
| 1 | Cold open — "What if your UGC posted itself?" | 0–119 | 4.0 s | Dark `#09090b` | v1 shot 1 |
| 2 | Inspiration — agent finds Kira's hook | 120–359 | 8.0 s | Light | v1 shot 2 (compressed from 12 s) |
| 3 | Schedule + warmup — the silent prep | 360–599 | 8.0 s | Light | v1 shot 5 (reordered — was after publish) |
| 4 | Publish — fan-out IG/TT/YT, reach spikes | 600–869 | 9.0 s | Light | v1 shot 4 + reach-spike from v1 shot 5C |
| 5 | Earn — counter, payout, paid | 870–1199 | 11.0 s | Light | v1 shot 3 |
| 6 | Feedback + portfolio payoff | 1200–1589 | 13.0 s | Light → Discord-dark inset | v1 shots 6 + 7 (merged & compressed) |
| 7 | Outro CTA | 1590–1739 | 5.0 s | Dark `#09090b` | v1 shot 8 |
| **Total** | | **1740** | **58.0 s** | | |

Removed v1 shots: none — but v1 shot 7 (portfolio) is now a 5 s payoff
inside v2 shot 6, and v1 shot 5 (warmup) is now causally upstream of
publish.

### Narrative cut map (the through-line)
- **1 → 2**: dark question lifts to light dashboard — `@kira.studio` is
  visible in the corner.
- **2 → 3**: she ticks the format card to "use this", which becomes the
  scheduled card in shot 3.
- **3 → 4**: warmup countdown hits 00:00 → the SAME schedule card
  transitions into a publish moment.
- **4 → 5**: the live post's view counter is the SAME ticking number that
  becomes earnings.
- **5 → 6**: the paid notification's "next video?" CTA opens the Discord
  embed of her next clip.
- **6 → 7**: the auto-generated portfolio URL `kira.ripplesite.app` morphs
  into the RippleUGC wordmark.

Every transition is a **shared element** carrying meaning. No checklist
cuts.

### v2 product-causal surprises (Codex fix #4)
| Shot | Surprise (causal, not decorative) |
|---|---|
| 1 | RGB-split on "?" (kept — frame 84) |
| 2 | Cursor flies past a bystander card and lifts it — the agent is *finding* things, not just showing them |
| 3 | At frame 540 the user realizes the timer has been counting since BEFORE she clicked schedule — the warmup pre-emptively started. A retroactive "wait, it already knew" reveal. |
| 4 | Reach line spikes 4.2× *because of the warmup* — explicit tie-back to shot 3 |
| 5 | Slot-machine digit roll (kept) + the payout amount IS the campaign view-bonus from the live post (cross-shot tie) |
| 6 | The Discord thread auto-generates a portfolio link AT 00:00 of the conversation — the brand asks "got more?" and the link materializes in 12 frames |
| 7 | Wordmark assembles from the portfolio's URL string letters (Notion-style logotype morph) |

7/7 shots — every surprise rooted in a product behavior, not just animation.

### v2 detail spec — sections below

The detailed per-shot specs for v2 below this point supersede the v1 plan.

---

## Shot 1 — Cold Open (0–119) — UNCHANGED from v1

(See v1 detail later in this file — frames + animation unchanged.)

**Single change**: the corner `RIPPLEUGC` eyebrow at frame 6 is now joined
at frame 18 by a second micro-label: `featuring @kira.studio · beauty
creator` in 11 px Inter Medium `#a1a1aa`, fading in on its own typewriter.
This **introduces the protagonist** before her name appears on the
dashboard in shot 2.

---

## Shot 2 — Inspiration (120–359) — Compressed to 8 s

### Intent
Agent surfaces a hot format for Kira. SHOW the find, don't tour the page.

### Sub-shots
- **2A (120–179, 2 s)**: Greeting + headline.
- **2B (180–269, 3 s)**: Agent runs — cards animate as they're "discovered".
- **2C (270–359, 3 s)**: One format card lights up as THE answer, Kira
  clicks "use this".

### 2A — Greeting (120–179)
- Eyebrow `INSPIRATION` blue `#2563eb` dot at top-left.
- Above the headline, a 14 px Inter Medium personal greeting (referencing
  the real dashboard pattern): `Good morning, *Kira*.`
  - "Kira" Caslon Display italic 16 px shimmer (just like the live
    `app/dashboard/page.tsx` greeting).
- Headline at frame 140: `*Inspiration* on tap.` (compressed from v1 — no
  sub-line. The greeting carries the personal touch.)

### 2B — Agent runs (180–269)
**This is where v1's grid-tour is replaced with a single agent action**:
- Center of screen: the AskPanel input scales in. A visible cursor lands
  in it and **types itself** (Notion-style):
  `What's working for beauty creators this week?` at 22 px.
  Char rate 1/frame.
- As soon as typing completes (frame ~235), 6 candidate `PopularCreatorCard`
  thumbnails fly in from the right edge in a fan, **then** 3
  `TrendingFormatCard`s fly in from below. They cascade with stagger 4
  frames. NO grid tour — they're being *summoned by the agent*.
- During the fly-in, a `Loader2` icon spins next to the question chip.

### 2C — The answer (270–359)
- At frame 270, all but ONE format card grey out (opacity → 0.3, blur
  4 px). The remaining card: `Get Ready With Me — Niche Edition` lights up
  with conic-gradient border ring and rises `y: -8 px` on a spring.
- A `CitationCard` materializes below it: `12.4M views on similar formats
  this week · 8 references` with a 6×16 px sparkline of view counts.
- Frame 340: the cursor moves to the card and clicks a `Use this format`
  primary button (which appeared at frame 320 with a small spring pop).
- Frame 355: the card lifts off the surface (y: 0 → -40, scale 1 → 1.08,
  shadow expands) and **continues moving up-and-off** out of the top of the
  frame — this becomes the entry of shot 3.

### Surprise moment
The grey-out at frame 270. The viewer expects more cards to be shown — but
6 of them dim and one rises. The agent is *opinionated*, not exhaustive.

### Why this isn't generic
- No tour-the-page, just one decisive find
- Cursor is a character driving the search
- Cards arrive in service of the question, not as a grid for the eye

---

## Shot 3 — Schedule + Warmup (360–599) — REORDERED upstream of publish

### Intent
The card from shot 2 lands in a calendar slot. The warmup REVEALS that it's
already been running for 4:59 — i.e., RippleUGC *anticipated* the schedule.
This is the Codex-flagged "it already warmed this exact post" surprise.

### Sub-shots
- **3A (360–419, 2 s)**: Format card lands in calendar slot.
- **3B (420–509, 3 s)**: A subtle timer overlay reveals the warmup has been
  running.
- **3C (510–569, 2 s)**: The browser silhouette scrolls (warming evidence).
- **3D (570–599, 1 s)**: Countdown hits 00:00 — transition to shot 4.

### 3A — Schedule slot (360–419)
- The card from shot 2 enters from the top edge, decelerates (spring
  220/16), and **drops into a calendar slot at "Wed 10:00 AM"** on a
  `PostCalendar` grid covering the right 60% of the screen.
- A magnetic snap (Cron-style) when it lands. Slot border lights green.
- LEFT 40% of screen: eyebrow `SCHEDULE` violet `#6366f1` dot. Headline:
  `Drop. *Done.*` ("Done." in Caslon italic shimmer 1.12×.)

### 3B — Warmup overlay reveal (420–509)
- At frame 420, a small chip materializes under the just-scheduled card:
  `⏱ warmup in progress · 04:33 elapsed`. The countdown number is
  tabular-nums.
- The user (Kira's cursor) hovers the chip, and at frame 460 a small
  tooltip floats up: `started 4:59 before your slot — predicted from your
  posting cadence`. **This is the product-causal surprise**: the system
  guessed correctly when she'd schedule.
- The chip pulses gently (1px box-shadow spread loop) — alive.

### 3C — Browser silhouette (510–569)
- The right 60% of screen briefly turns translucent (opacity → 0.6) and a
  small browser overlay materializes in the foreground showing the
  Instagram explore feed scrolling.
- Hearts fly out of posts into a counter in the top-right `+47 likes given,
  +312 scrolls, +18 watches` — exactly like the v1 shot 5B but in 60
  frames instead of 90.

### 3D — Countdown completes (570–599)
- The countdown ring (small, top-right corner) ticks `00:03 → 00:00`. At
  00:00 the schedule card LIFTS off the calendar and pulses with a green
  ring — the moment is the publish trigger.
- The card continues motion into shot 4 (shared-element transition).

### Surprise moment
The tooltip at frame 460 ("started 4:59 before your slot — predicted from
your posting cadence"). This reframes the entire feature from a *gimmick*
to a *system that anticipates you*.

---

## Shot 4 — Publish — fan-out + reach spike (600–869) — 9 s

### Intent
Same card from shot 3 fans out to IG/TT/YT (v1 shot 4 motion), then
**immediately** the reach chart spikes (v1 shot 5C, now in shot 4) — the
warmup's payoff is now tied to publishing, not split across two shots.

### Sub-shots
- **4A (600–659, 2 s)**: Card splits into 3, lands on platform glyphs.
- **4B (660–719, 2 s)**: Status pills cascade `scheduled → publishing →
  live`.
- **4C (720–809, 3 s)**: Reach line chart spikes 4.2× — tied EXPLICITLY to
  the warmup with a callout: `4.2× initial reach · warmup paying off`.
- **4D (810–869, 2 s)**: Pull back to calendar view, posts populating
  across the week.

### 4A — Fan-out (600–659)
- Verbatim v1 shot 4B motion (card splits, taffy stretch, lands on
  IG/TT/YT). Compressed from 4 s to 2 s by tightening stagger from 6 frames
  to 3 frames.
- Eyebrow `PUBLISHING` rotates color IG-pink → TT-black → YT-red as each
  child lands.

### 4B — Status pills (660–719)
- Verbatim v1 4C — 3D-flip pills cascading. Tightened to 2 s.

### 4C — Reach spike (720–809)
- A `PerformanceGraph`-style line chart materializes below the 3 platform
  versions. The line draws left to right over 30 frames.
- Frame 750: **the line spikes** at the moment-of-publish marker, jumping
  to 4.2× baseline. Emerald color `#059669`.
- Frame 770: callout label: `4.2× initial reach · warmup paying off
  ←` with a tiny arrow pointing BACK to the warmup chip (still visible at
  the top-right corner from shot 3).
- This is the **causal payoff**: viewers SEE warmup → publish → spike as
  one chain.

### 4D — Calendar pullback (810–869)
- Verbatim v1 4D — zoom out to calendar. Tightened by 2 frames.

### Surprise moment (v2)
The arrow at frame 770 pointing back to the warmup chip — visually
*proving* causality across shots. Not just "warmup is a feature", but
"warmup CAUSED this spike."

---

## Shot 5 — Earn (870–1199) — 11 s

### Intent
Kira's post earned money. Same view counter ticks up — and BECOMES her
payout. Counter is the protagonist (v1 shot 3 motion, retimed).

### Sub-shots
- **5A (870–929, 2 s)**: View counter from shot 4 morphs into earnings
  counter.
- **5B (930–1019, 3 s)**: View-bonus chip snaps in.
- **5C (1020–1109, 3 s)**: Payout drawer slides.
- **5D (1110–1199, 3 s)**: Confetti + "Paid out" notification.

### 5A — Counter morph (870–929)
- The view-counter from shot 4 (the "894,772 views" number) sits center-
  screen at 64 px. At frame 880, **the unit changes**: `894,772 views`
  recolor pulses, then digit by digit the value transforms into
  `$1,341.50 earned` over 24 frames (1 digit per 3 frames). Color emerald.
- Eyebrow `EARNINGS` emerald `#059669` dot.
- Headline materializes at 96 px: `Track *every* dollar.`

### 5B — View-bonus chip (930–1019)
- Verbatim v1 3B — campaign card right side, magnetic-snap chip with
  conic ring pulse. Tightened slightly.
- The chip's text now reads: `+$0.50/1K @ 500K threshold reached
  ✓ — Spring Cosmetics`, matching the campaign from shot 2 (the very
  format she picked).

### 5C — Payout drawer (1020–1109)
- Verbatim v1 3C — slide-in payout table from right edge. Table values:
  | Spring Cosmetics S/26 | 894K | $1.50/1K | $1,341 |
  | Snackfit Q2 | 412K | $2.00/1K | $824 |
  | Skinjoy | 1.2M | $1.00/1K | $1,200 |
  | Tier 3 bonus | — | — | $500 |
  | **Total May** | | | **$3,865** |

### 5D — Paid out (1110–1199)
- Verbatim v1 3D — confetti, `CheckCircle2`, `Paid out to bank ending 4831
  ✓`. Then at frame 1180, a Toast slides from top-right: `Brand request:
  Ribbon Studio wants 1 more clip · 💬 open in Discord` (we'll use the
  lucide `MessageCircle` icon, not an emoji, in implementation).
- The toast is the **causal bridge to shot 6**: the brand is asking for
  more.

### Surprise moment (v2)
The view-counter morphing INTO the earnings counter (not just appearing as
a new number). The same number that drove reach drives revenue — the
viewer sees the economics directly.

---

## Shot 6 — Feedback + Portfolio payoff (1200–1589) — 13 s

### Intent
Discord shows the brand's next-clip request. The thread reveals a
*portfolio link auto-generated from Kira's posted work* as a one-line
flex — collapsing v1 shot 7 into a payoff inside this scene.

### Sub-shots
- **6A (1200–1259, 2 s)**: Discord embed materializes, brand types
  request.
- **6B (1260–1379, 4 s)**: Kira responds. Brand asks "got more like this?".
- **6C (1380–1469, 3 s)**: Portfolio link auto-generates — a small chip
  appears with conic-border. Clicking it opens a tiny browser frame
  showing kira.ripplesite.app.
- **6D (1470–1559, 3 s)**: Portfolio site populates (compressed v1 7C —
  hero + brands grid + CTA) in a single column inside the chat embed —
  60% scale.
- **6E (1560–1589, 1 s)**: Brand approves with a checkmark, "you're paid
  + booked".

### 6A — Discord embed (1200–1259)
- LEFT 40%: eyebrow `FEEDBACK` `#5865F2` dot. Headline:
  `Feedback that *finds you*.`
- RIGHT 60%: Discord window materializes (verbatim v1 6A motion). The
  channel: `# ripple-reviews · 142 members`.
- First message from `@brand_jess`: "Love this drop, Kira. Got more in
  this format?" (frame 1230).

### 6B — Conversation (1260–1379)
- Frame 1280: Kira replies "Yep — here's everything else 👇" (we'll use a
  lucide `ArrowDown` icon in implementation, not an emoji).
- Frame 1320: a third message from her: "fresh portfolio live now →
  kira.ripplesite.app"
- Frame 1340: the URL chip in her message **starts to glow** with conic
  border — it's a live preview that's still loading.

### 6C — Portfolio link materializes (1380–1469)
- Frame 1380: the chip expands into a portfolio preview card embedded in
  the chat — like a Twitter/X URL preview but with motion.
- Frame 1395: a tiny `LiveLogStream` overlays for 15 frames showing:
  `[14:32:09] generating portfolio... ✓` (lucide `Check` icon for the
  checkmark, not an emoji).
- Frame 1410: the preview card fills with the portfolio content
  (compressed paint-in over 60 frames).

### 6D — Portfolio paint-in (1470–1559)
- Hero header: `Kira Studio` Caslon italic 56 px center, with the actual
  cosmetics-y placeholder gradient.
- Sub-headline: `Beauty content for digital-first brands.`
- Brands logo row: 5 greyscale logo placeholders (BRAND ONE, TWO, THREE,
  FOUR, FIVE) materializing with stagger.
- A footer `Get in touch →` chip with a soft `y: -2 px` hover bounce.

### 6E — Approval (1560–1589)
- Frame 1560: `@brand_jess` posts a final message: "Booked. Sending brief
  ✉️" (lucide `Mail` icon in actual implementation).
- Frame 1575: a small chip appears at the bottom of the embed: `+$500
  briefing · Spring Cosmetics S/26 → contracted`.
- Frame 1585: gentle conic-border pulse on the kira.ripplesite.app URL —
  the URL is the bridge into shot 7.

### Surprise moment (v2)
At frame 1395 — the 15-frame `LiveLogStream` flash showing
"`generating portfolio... ✓`". The viewer sees the *act* of generation
embedded in the chat thread, not as a separate scene. The portfolio
"makes itself" inside the conversation. This is the Codex-flagged
"product-causal" surprise.

### Why this isn't a generic Discord scene
- Causal chain: brand requests → Kira shares URL → URL generates live →
  embed renders → brand books
- Portfolio isn't a feature tour — it's a flex inside a conversation
- Approval ends with money + future work, not just an "approved" stamp

---

## Shot 7 — Outro CTA (1590–1739) — UNCHANGED motion from v1 shot 8

### Intent
Same as v1. Brand mark + CTA.

### Single change for v2
At frame 1590 (start of shot 7), the URL chip from shot 6
(`kira.ripplesite.app`) does a Notion-style logotype-morph: the literal
letters of the URL **rearrange and dissolve** into the letters of
`RippleUGC` over 30 frames. This is the brand-as-conclusion-to-the-story.

Frame 1620 onwards: identical to v1 shot 8 (wordmark assembles, sub-line,
URL chip `ripple-ugc.com`, CTA button, micro recap thumbnails).

### Surprise moment (v2)
The URL → wordmark morph at frame 1590. The viewer has been looking at
`kira.ripplesite.app` for 5 seconds; suddenly the letters rearrange to
spell `RippleUGC`, revealing the brand IS the service that built the
preceding 58 seconds.

---

## v2 — Updated checks

### 3-second rule (v2)
| Shot | Max static | Pass? |
|---|---|---|
| 1 | 8 frames | ✓ |
| 2 | 12 frames (cards summoning) | ✓ |
| 3 | 14 frames (between hearts) | ✓ |
| 4 | 12 frames | ✓ |
| 5 | 18 frames | ✓ |
| 6 | 30 frames (Discord pauses) | ✓ |
| 7 | 25 frames | ✓ |

### Surprise quota (v2) — all product-causal
| Shot | Surprise | Type |
|---|---|---|
| 1 | RGB-split on "?" | (animation — kept; cold open earns a stylistic surprise) |
| 2 | Cards grey out, ONE rises | causal (agent is opinionated) |
| 3 | Tooltip "warmup started 4:59 before your slot — predicted" | causal |
| 4 | Reach spike with arrow pointing back to warmup | causal cross-shot |
| 5 | View counter morphs into earnings counter | causal |
| 6 | Portfolio generates live inside the chat embed | causal |
| 7 | URL letters rearrange to spell RippleUGC | causal (brand IS the service) |

### Average shot length (v2)
58s / 7 shots = 8.3s. Within shots, sub-shots are 2–3 s. Cut count: ~22.
Average cut interval: 2.6 s.

### Frame budget (v2)
1740 frames, 58 s. Under 75 s cap.

---

## v2 — Outstanding open question for build

The portfolio paint-in inside shot 6 is dense (89 frames). If render-time
shows it feels rushed, we can extend shot 6 to 14 s by stealing 1 s from
shot 5 (compress payout drawer). Decision deferred until first render.

---

---

# v1 — preserved for animation choreography reference
# (do NOT use v1 canvas/timing — refer to v2 above; below is the motion catalog)

---

# RippleUGC Demo Video — Shooting Plan (v1, superseded)

> v1 plan preserved below for reference. The animation choreographies,
> spring configs, and per-element motion details are still valid — only the
> shot ordering and pacing changed in v2.
>
> **Format**: 1920×1080 at 30 fps. Target duration: 67 s (2010 frames). Hard
> cap: 75 s (2250 frames).

---

## Global Rules

- **Default canvas**: `#f7f7f8` (light mode `--background`) except cold open
  + outro which are dark `#09090b`.
- **Default body font**: Inter. Emphasis word per shot uses Caslon Display
  italic at 1.08–1.12× size (the `<Italicize>` component).
- **Spring physics**: every UI element entry is `spring(stiffness=200,
  damping=12, mass=1)` UNLESS a different spring is explicitly named.
- **Default mount choreography**: `clipPath: inset(8% 0 0 0) → inset(0 0 0 0)`
  combined with `opacity 0 → 1` AND a 12 px upward `y` settle. This is a mask
  wipe + slide, NOT a fade.
- **Cuts**: hard cuts on quantized beats. Beat grid = 30 frames (1 s) at 100
  BPM-equivalent. No cross-dissolves.
- **Parallax**: every full-screen shot has 3 depth planes. BG (grid pattern,
  −12 px on Y-translate parallax), MID (cards), FG (UI overlays + labels,
  +20 px on Y).
- **3-second rule**: NO single composition holds for more than 90 frames
  without internal change (numbers ticking, cursor moving, secondary card
  arriving).
- **Maximum-3-seconds-without-movement**: enforced via per-shot timeline
  diagrams below — every shot has at least one micro-event per second.
- **Surprise quota**: each shot has at least one moment that does something
  unexpected (specified per shot below).
- **Type scale mix**: every shot must mix at least 3 distinct type sizes
  (e.g. 200 px headline + 24 px subhead + 11 px tracked eyebrow). No
  uniform-size compositions.
- **Color discipline**: only RippleUGC brand tokens
  (`#2563eb`, `#059669` emerald, `#d97706` amber, `#dc2626` red, IG pink
  `#E1306C`, TT indigo `#6366f1`, YT red `#FF0000`). No neon purple, no
  magenta gradients.

---

## Shot Table (master)

| # | Title | Frames | Duration | Canvas |
|---|---|---|---|---|
| 1 | Cold open — "What if your UGC posted itself?" | 0–119 | 4.0 s | Dark `#09090b` |
| 2 | Inspiration on tap | 120–479 | 12.0 s | Light `#f7f7f8` |
| 3 | Track every dollar | 480–779 | 10.0 s | Light `#f7f7f8` |
| 4 | Publish everywhere | 780–1079 | 10.0 s | Light `#f7f7f8` |
| 5 | Auto-warmup | 1080–1319 | 8.0 s | Light `#f7f7f8` |
| 6 | Feedback that finds you | 1320–1559 | 8.0 s | Light `#f7f7f8` (Discord dark embed in foreground) |
| 7 | Portfolio, automatically | 1560–1859 | 10.0 s | Light `#f7f7f8` |
| 8 | Outro CTA | 1860–2009 | 5.0 s | Dark `#09090b` |
| **Total** | | **2010** | **67.0 s** | |

---

## Shot 1 — Cold Open (0–119)

### Intent
Hook in 3 seconds. Question, not statement. Brand mark reveal.

### Composition
- **BG (z=0)**: dark canvas `#09090b`. Subtle grid pattern at 10% opacity, 40 px
  cell, slowly drifting `−12 px Y` over the full shot (Linear-style depth).
- **MID (z=1)**: at frame 30, three ghost UI cards (IG post, TT post, YT
  short) materialize at different Z (translateZ ±60 px) with `blur(8px)`,
  faintly visible in the background. Each card barely visible at 12% opacity.
  Each rotates 1.5° in opposite directions over the shot.
- **FG (z=2)**: kinetic typography headline.

### Text on screen
1. **Frame 6**: 11 px eyebrow, top-left at (96, 96):
   `RIPPLEUGC` in `Inter Medium`, tracking `0.14em`, color
   `rgba(244,244,245,0.6)`.
   - Animation: letter-by-letter typewriter, 1 frame per char (~6 frames
     total).
2. **Frame 12**: headline starts assembling at center-screen anchored to
   bottom-left of viewport (left margin 96 px, baseline at vertical center
   ~540 px).
   - Line 1 (frames 12–48): `What if your UGC` — Inter Extrabold, 144 px,
     letter-spacing −0.02em, color `#f4f4f5`.
   - Word-by-word reveal: each word `opacity 0→1, y 60→0, blur 12→0,
     spring(stiffness=180, damping=14)`, stagger 6 frames per word.
3. **Frame 48**: line break.
4. **Frame 48–72**: `posted` reveals in Inter Extrabold 144 px.
5. **Frame 72–96**: `itself?` reveals — but `itself` is **Caslon Display
   italic, 160 px, shimmer gradient** (`.text-shimmer`). The `?` is Inter
   Extrabold 144 px in dim grey `rgba(244,244,245,0.4)`.
6. **Frame 90–104**: under the headline, a 13 px Inter Medium dimmed line
   appears with character-by-character typewriter:
   `→ now it can.` at color `rgba(244,244,245,0.5)`, left-aligned with the
   headline.

### Surprise moment
At **frame 84**, the question mark briefly glitches: it splits into two
overlapping copies offset by 4 px horizontally for 3 frames before snapping
back to a single glyph. Color cycles `#f4f4f5 → #2563eb → #f4f4f5` across
those 3 frames. (A "Vercel-style" RGB-split glitch repurposed.)

### Camera / parallax behavior
The whole MID layer (the three ghost cards) gently drifts `−4 px Y` and
`+1.5°` rotation across the full shot, so the headline reads as
*foreground* to a living background. No actual camera move.

### Exit
Hard cut to white at frame 119. The cut is jarring on purpose — the brand
flips from "question in the dark" to "answer in the light".

### Why this isn't PowerPoint
- 3 simultaneous depth planes
- Headline assembles word-by-word, not "fades in"
- Glitch surprise at frame 84
- The exit cut from dark to light is a tonal shift, not a transition

### Section eyebrow color accent
Section beat color: **brand blue `#2563eb`** (held back here — emphasis word
shimmer is the only blue).

---

## Shot 2 — Inspiration On Tap (120–479)

### Intent
Show the Inspiration page in motion. The richest feature visually. Establish
the editorial canvas.

### Sub-shots
- **2A (120–179, 2 s)**: Header materialization.
- **2B (180–269, 3 s)**: Creator cards stream in (left → right diagonal).
- **2C (270–359, 3 s)**: Trending formats fan out.
- **2D (360–419, 2 s)**: Trending creators horizontal scroll.
- **2E (420–479, 2 s)**: AskPanel typewriter + citation cards.

### 2A — Header materialization (120–179)

**Composition**:
- Top: 11 px Inter Medium uppercase `tracking-[0.14em]` eyebrow at top-left
  (96, 64): `INSPIRATION` in `#6b7280`. Preceded by a 6 px accent dot in
  `#2563eb`.
- Title: `text-2xl` (24 px) bold becomes 56 px display headline:
  `*Inspiration* on tap.`
  - `Inspiration` is `font-display italic shimmer 1.08×` (60 px effective).
  - Rest is Inter Bold 56 px in `#111111`.
  - Reveals word-by-word, stagger 4 frames per word.
- Sub-line at 18 px Inter `#6b7280`: `the agent finds what's working — before
  you have to ask.`
  - Reveals at frame 156 with mask-wipe `clip-path: inset(0 100% 0 0) → 0`.

**Parallax BG**: subtle dot grid pattern (Linear style) at 6% opacity, base
canvas `#f7f7f8`.

### 2B — Creator cards stream (180–269)

**Layout**: 4-column grid of `PopularCreatorCard`s entering with stagger.
Grid starts at left x=96, top y=320, card width 296 px, gap 16 px.

**Animation per card** (8 cards staggered):
- Stagger: 6 frames per card.
- Entry: `opacity 0→1`, `y 36→0`, `rotate −2°→0`, `clipPath inset(0 100% 0 0)
  → inset(0 0 0 0)`. Spring (220/14).

**Card content** — pull verbatim from `PopularCreatorCard.tsx`:
- 44 px circular avatar (we use a flat-color placeholder with initial letters
  for now — see Phase 5 notes for real screenshot)
- Display name (semibold 14 px) + `@handle` (12 px dim)
- IG or TT glyph in corner
- Stats: `Users 12.4M  Eye 240K`
- 3 thumbnail strip at the bottom (54 px each, 8 px gap)

**Cards' creators** (placeholder data):
1. `@elliemc · 12.4M followers` (TT)
2. `@sirellie · 4.1M` (IG)
3. `@hank.green · 8.6M` (TT)
4. `@nasdailystudio · 18.2M` (IG)
5. `@ryanreynolds · 60.1M` (IG)
6. `@bellapoarch · 92.7M` (TT)
7. `@thewildcontentcollective · 2.3M` (TT)
8. `@mrbeast · 250M` (YT)

### 2C — Trending formats fan out (270–359)

**Layout**: 3 `TrendingFormatCard`s emerge from a single collapsed stack at
center-screen and fan out to a row.

**Animation**:
- Frame 270: cards stacked perfectly on top of each other at center.
- Frames 270–305: cards fan out — left card translates `−420 px X` with
  rotate `−6°`, center card stays, right card translates `+420 px X` with
  rotate `+6°`. Spring (180/14).
- Frame 305 onwards: cards rotate back to 0° while sliding to grid positions.
- Frame 330: hover ring (conic-gradient border) lights on the center card
  with 3-second loop.

**Card content** (verbatim from `TrendingFormatCard.tsx`):
1. `Get Ready With Me — Niche Edition` · "vlog-style outfit + product
   showcase as you get ready" · 🔥 8.4K · `↗ rising`
2. `Three-Tip Tutorial` · "fast cuts, 3 actionable tips in 15 s" · 🔥 6.1K ·
   `→ steady`
3. `POV Day in My Life` · "first-person life snapshot, low-fi B-roll" · 🔥
   11.2K · `↗ rising`

### 2D — Trending creators scroll (360–419)

**Layout**: Below the format cards, a single horizontal row of 12 mini
creator cards scrolls **right-to-left** at 80 px/s using the existing
`animate-scroll` infinite keyframes pattern. Logo-fade mask on both edges so
they enter/exit gracefully.

**Composition**:
- 11 px tracked eyebrow above: `TRENDING NOW — UPDATED 5 MIN AGO` with a
  pulsing accent dot.
- Each mini card: 192 px wide, 80 px tall, just avatar + handle + view-count.

### 2E — Ask panel typewriter (420–479)

**Composition**: full-bleed shift. Background dims to `#f0f0f2` with the
preceding cards still faintly visible at 30% opacity behind a `backdrop-
blur(12px)`. The AskPanel renders centered, occupying 60% of the width.

**Sequence**:
1. Frame 420: AskPanel surface card scales in `0.94 → 1` spring (220/14).
2. Frame 426: a visible mouse cursor (the SF Symbol arrow shape) **flies**
   from the bottom-right of frame to the AskPanel input field on a curved
   path (Notion-style). Spring (140/16).
3. Frame 444: cursor clicks (scale `1→0.86→1` in 3 frames).
4. Frame 450–474: the question typewrites:
   `What hooks are working best right now?` — Inter 24 px, color `#111111`.
   1 char per frame (24 chars over 24 frames; we elide spaces). Caret
   blinks at 0.5 Hz.
5. Frame 474: question disappears upward by 12 px, becomes the user-turn
   chip at the top of the panel. AI is "thinking" — a `Sparkles` icon
   appears with `Loader2` rotating beside.
6. Frame 477: 3 `CitationCard`s materialize one by one (every 4 frames),
   each `clipPath: inset(0 100% 0 0) → 0` mask wipe, with a 1-line answer
   typewriting above them: `Here are the 3 hooks getting the most replays
   right now:`
7. Frame 479: hold frame — last citation card pulses its "↗ open" arrow.

### Surprise moment
The mouse cursor on its way to the input briefly **passes over a creator
card from 2B**, causing that card to lift `y: −4 px` and conic-border glow
for 6 frames. The cursor is interacting with the existing UI, not just the
target.

### Section eyebrow color accent
**Section beat color: brand blue `#2563eb`** (Inspiration is the primary
feature).

### Why this isn't PowerPoint
- 5 sub-beats inside 12 seconds — never sits still
- The cursor as a character driving the scene
- Cards stagger-rotate as they arrive (not a uniform grid drop-in)
- The format-card fan-out is a memorable kinetic moment, not a card grid
- The brief "cursor interacts with bystander card" surprise

---

## Shot 3 — Track Every Dollar (480–779)

### Intent
Show that earnings are visible, granular, automated. Counter-as-protagonist.

### Sub-shots
- **3A (480–539, 2 s)**: Section title + ticking counter materializes.
- **3B (540–629, 3 s)**: View-bonus calculator floats over a campaign card.
- **3C (630–719, 3 s)**: Payout drawer slides in with breakdown.
- **3D (720–779, 2 s)**: Confetti micro-burst on payout milestone.

### 3A — Section title + counter (480–539)

**Composition**: 60/40 split horizontally.
- LEFT (60% = 1152 px):
  - 11 px tracked eyebrow `PAYMENTS` with `#2563eb` dot at (96, 96).
  - Headline at (96, 160): `Track *every* dollar.`
    - "Track" Inter Extrabold 96 px `#111111`.
    - "every" Caslon Display italic 104 px shimmer.
    - "dollar." Inter Extrabold 96 px `#111111`.
  - Below at (96, 320): the **counter**.
    - `$0.00 → $4,287.50` over 60 frames using `interpolate` + spring at
      the final 8 frames. Format `tabular-nums` 128 px Inter Extrabold
      `#059669` (emerald).
    - Above the counter, 13 px Inter Medium uppercase tracked `EARNED THIS
      MONTH` in `#9ca3af`.
- RIGHT (40% = 768 px):
  - Empty for now — will be filled in 3B with the campaign card.
  - But not totally empty: a faint floating chart pattern (PerformanceGraph
    silhouette) at 8% opacity, gently translating `+8 px Y → 0` parallax.

### 3B — View-bonus calculator (540–629)

**Composition**: RIGHT side now hosts a `CampaignStatsCard`-style card at
(1200, 160), 600 px wide.
- Card content:
  - Header: 18 px semibold "Campaign — Spring Cosmetics"
  - 12 px dim "$1.50 per 1K views • cap $500"
  - A live ticking sub-counter: `Views ↗ 312,094 → 894,772` over 30 frames.
  - Below: `Earned: $468.21` (emerald, semibold 32 px).
  - At frame 600, a **view-bonus calculator chip** floats in from below-
    right, attaches to the card with a magnetic snap (spring 280/18). Chip
    shows `+$0.50/1K @ 500K threshold reached ✓` with emerald background.

**Surprise moment at 615**: the chip momentarily pulses its border via
conic-gradient spin (6 frames) and the campaign card's "Earned" number
bumps up to `$1,138.79` with a digit-by-digit slot-machine roll (each digit
spins through 0-9 once before landing).

### 3C — Payout drawer slides in (630–719)

**Composition**: a `SlideoutPanel` slides in from RIGHT edge at frame 630.
- Spring (260/22).
- Width 720 px, full height, `glass-panel` rounded-2xl. Background
  `var(--glass-bg)` blurred.
- Header: 18 px semibold `Payout — May 2026` + `Download invoice` ghost button.
- Body: a Notion-style table:
  | Campaign | Views | Rate | Earned |
  | Cosmetics S/26 | 894K | $1.50/1K | $1,341 |
  | Snackfit Q2 | 412K | $2.00/1K | $824 |
  | Skinjoy | 1.2M | $1.00/1K | $1,200 |
  | Brand-bonus | — | tier 3 | $500 |
  | **Total** | | | **$3,865** |
- Each row reveals stagger 6 frames, mask wipe from left.
- Frame 700: `Pay out $3,865 → Stripe Connect` button at bottom appears with
  a spring pop. Button has the conic-border glow on its perimeter.

### 3D — Confetti milestone (720–779)

**Composition**: at frame 720, the `Pay out` button presses (whileTap scale
0.96 in 4 frames), then a soft `Confetti` burst (already in
`components/ui/Confetti.tsx`) of 24 particles in brand blue + emerald.
- Replace button with: a `CheckCircle2` icon at 64 px in emerald, with text
  `Paid out to bank ending 4831 ✓`.
- Subtle dim of the rest of the screen by 20% to focus attention on this
  card.
- Frame 750: a small `Stripe` watermark fades in lower-right.
- Frame 770: shared-element exit — the **Pay-out card slides RIGHT off
  screen at +35 px/frame**, becoming the entry of shot 4.

### Surprise moment
The shared-element exit (frame 770–780). The card doesn't dissolve — it
physically leaves the frame, and the next shot opens with what looks like
the SAME card transformed into an IG post mockup.

### Section eyebrow color accent
**Section beat color: emerald `#059669`** (money).

### Why this isn't PowerPoint
- Counter is the protagonist, not a chart
- Magnetic-snap chip mechanic
- Slot-machine digit roll surprise
- Confetti tied to a button press (not decorative confetti)
- Shared-element exit hands off into next shot

---

## Shot 4 — Publish Everywhere (780–1079)

### Intent
The CORE feature. Single video uploads, fans out to IG/TT/YT, status pills
flip live.

### Sub-shots
- **4A (780–839, 2 s)**: Shared-element entry — payout card morphs into IG
  post mockup. Reveals the platform fan-out concept.
- **4B (840–959, 4 s)**: Single video drops onto a drop zone, splits into 3
  identical floating versions that fan out to IG/TT/YT glyphs.
- **4C (960–1019, 2 s)**: 3-platform Trello-card-style status pills flip
  `scheduled → publishing → live`.
- **4D (1020–1079, 2 s)**: Pull back camera reveals a `PostCalendar` grid
  with 47 posts scheduled across 14 days.

### 4A — Shared-element entry (780–839)

**Composition**: the card sliding in from off-screen-left is the EX-payout
card; it morphs mid-flight into an Instagram post mockup (the morph happens
over 12 frames: rounded corners stay constant, but the inner content
crossfades from the payout table → an IG post: square image + caption
"Spring Cosmetics drop launches Friday").

**Below the morph**, the section eyebrow + headline reveal:
- `PUBLISHING` eyebrow with IG-pink dot at top-left.
- Headline at center: `Publish *everywhere*.`
  - "Publish" Inter Extrabold 120 px.
  - "everywhere" Caslon Display italic 132 px shimmer.
  - Period Inter Extrabold 120 px.

### 4B — Fan-out (840–959)

**Composition**:
- A single video mockup (a vertical 9:16 thumbnail showing a cosmetics-y
  visual — a soft pink gradient placeholder for now) appears centered at
  (864, 360), 192 px × 342 px.
- A drop-zone target glows with conic-border at the bottom of the video
  thumbnail. The video drops `y: 0→60` with a spring landing.
- Frame 870: video **splits into 3 identical copies** (the split happens via
  a clip-path division — left third, middle third, right third), each shrinks
  to 144 px wide and flies to one of three platform glyph targets:
  - Left target at (320, 540): Instagram glyph (96 px, color `#E1306C`).
  - Center target at (960, 540): TikTok glyph (96 px, color `#010101`).
  - Right target at (1600, 540): YouTube glyph (96 px, color `#FF0000`).
- Each video tile arrives at its glyph and **wraps around it** (the glyph
  pulses scale 1→1.15→1 in 6 frames when its video arrives), then the video
  shape morphs into the platform's native post shape:
  - IG: square 1:1
  - TT: portrait 9:16
  - YT Shorts: portrait 9:16 with a YT play overlay
- A connecting line (1 px `#9ca3af`, dashed) draws between the parent video
  thumbnail and each child, stroke-dasharray animation from `(0,1000)` to
  `(1000,0)` over 18 frames.

### 4C — Status pills flip (960–1019)

**Composition**: under each of the 3 platform versions, a status pill
appears (PostCard-style `Badge` chip at 14 px).

**Sequence per pill**:
1. Frame 960: pill appears with text `scheduled` in muted grey, dot
   `#9ca3af`.
2. Frame 980: pill flips (3D rotateX 180° over 12 frames) to reveal
   `publishing…` with `Loader2` icon spinning, amber `#d97706` text.
3. Frame 1000: pill flips again to `live` with `CheckCircle2`, emerald
   `#059669`, and a 4-frame green ripple expands from the pill.

The three pills don't flip simultaneously — they cascade left to right with
8-frame stagger so the eye reads movement.

### 4D — Pull-back to calendar (1020–1079)

**Composition**: at frame 1020, the camera does a **fake zoom-out** — the
three post cards scale to `0.4×` (16 frames) and slot into a `PostCalendar`
grid that fills the screen. Now we see 47 posts arrayed across 14 days,
color-coded by platform.
- Calendar header: `May 2026` Inter Bold 32 px, weekday columns.
- Posts represented as 32 × 32 px chips with platform glyph + tiny
  thumbnail.
- Animation: 16 frames of zoom + 12 frames of remaining posts populating
  the grid (stagger 1 frame per post).
- Frame 1060: subtle hover scrubber sweeps across one row showing a tooltip
  `Wed May 13 — 4 posts scheduled · 0 conflicts`.

### Surprise moment
Frame 880: as the video splits into 3, it briefly stretches like taffy
between the children before snapping (`scaleX 1 → 1.4 → 1` with spring),
giving the split a satisfying "release" feel — not a teleport.

### Section eyebrow color accent
**Section beat color: rotates across IG-pink → TT-black → YT-red** in 4B
(per platform target).

### Why this isn't PowerPoint
- The video physically splits and travels to targets (not "3 platforms
  appear in a row")
- 3D flipping status pills
- Cascade timing between pills
- Pull-back zoom-out reveals the bigger picture (calendar)

---

## Shot 5 — Auto-warmup (1080–1319)

### Intent
Show that RippleUGC silently primes accounts (scrolls, likes, watches) on
your behalf so the algorithm boosts your posts. Counter-intuitive feature —
needs a clear visualization.

### Sub-shots
- **5A (1080–1139, 2 s)**: Clock countdown UI materializes — "warming up
  starts in 4:59".
- **5B (1140–1229, 3 s)**: Browser silhouette scrolls a fake feed, hearts +
  watches accumulate.
- **5C (1230–1289, 2 s)**: Post lands. Algorithm chart spikes.
- **5D (1290–1319, 1 s)**: Second warmup countdown ticks in lower-right
  ("next: 4:59…").

### 5A — Clock countdown (1080–1139)

**Composition**:
- LEFT 50%:
  - Eyebrow `AUTO-WARMUP` with violet `#6366f1` accent dot.
  - Headline: `Warm. Then *post*.`
    - "Warm." Inter Extrabold 144 px `#111111`. Period included for
      cinematic effect.
    - "Then" Inter Extrabold 144 px `#9ca3af` (dimmed).
    - "post." Inter Extrabold 144 px shimmer (the verb is the hero).
  - Sub-line at (96, bottom-300): "Each post is preceded by 5 minutes of
    organic warmup — likes, scrolls, watches — so your reach starts higher."
    18 px `#6b7280`.
- RIGHT 50%:
  - A large circular countdown ring at (1440, 540) with 320 px diameter.
  - SVG circle stroke animated with `strokeDashoffset` from full → 0 over
    60 frames (so the ring drains).
  - Inside the ring, a monospace `JetBrains Mono` countdown:
    `04:59 → 00:00` in 64 px tabular-nums `#111111`.
  - Below the ring: `warming @ribbon_studio_official` in 14 px dim.

### 5B — Browser silhouette scrolling (1140–1229)

**Composition**: the right-side ring shrinks to 80 px and translates to
upper-right corner. The left headline shrinks to 56 px and translates to
upper-left. The CENTER of the screen now hosts a stylized browser window
(rounded corners, 3 macOS dots in the corner, URL bar showing
`instagram.com/explore`).
- The browser window is 1280 × 720, centered.
- A fake feed scrolls vertically inside (using `translateY` infinite over
  90 frames). Each "post" is a colored block with avatar + caption silhouettes.
- **Foley pings**: every 12 frames, a tiny heart icon `+` flies from a post
  to the warming account's counter in the top-right (a `+1` counter that
  ticks up: `0 → 47 likes given`). Hearts use spring(180/14) and curve along
  a bezier.
- A second counter: `scrolls 0 → 312`.
- A third: `watches 0 → 18`.

### 5C — Post lands + algorithm spike (1230–1289)

**Composition**: at frame 1230, the browser collapses (scale → 0.3 over 8
frames, exits top-right) and is replaced by:
- Left: the warmed @ribbon_studio_official's profile mockup with a freshly
  posted Reel (top of the grid). Pulses once.
- Right: an algorithm "reach" line chart (`PerformanceGraph`-style). The
  line draws from left to right over 24 frames, then **spikes** at frame
  1254 (the moment the post lands). The spike line color: emerald
  `#059669`, with a label sliding in "Initial reach: 4.2× normal · +318%
  watch time".
- The label uses Inter Bold 24 px + lucide TrendingUp icon.

### 5D — Next warmup ticks (1290–1319)

**Composition**: in the lower-right, a small chip materializes:
- `Next warmup in 04:59 · @kira.studio` at 13 px Inter Medium, with a tiny
  ring icon next to a tabular-nums countdown.
- Around it, 3 more chips stack downward for `@thefitclub_co`,
  `@noir_skincare`, `@petlife_official` — implying the feature operates
  across your portfolio of accounts.
- All chips arrive with stagger 6 frames + spring (240/18).

### Surprise moment
At frame 1140 (the transition into the browser), the headline + ring don't
just shrink — they **fold-origami** style (rotateX 70° + translateZ +
shrink) into the upper-left corner respectively, with motion-blur 4 px.
The browser window opens with an `clip-path: circle(0% at 50% 50%) → 100%`
iris-reveal (a 1990s cinematic device, repurposed cleanly).

### Section eyebrow color accent
**Section beat color: violet/indigo `#6366f1`** (TT brand secondary).

### Why this isn't PowerPoint
- Countdown ring as protagonist
- Hearts flying out of a fake feed into a counter
- Iris reveal transition
- Origami fold motion of headline
- Multi-account stack at the end implies scale

---

## Shot 6 — Feedback That Finds You (1320–1559)

### Intent
Show RippleUGC's brand-feedback workflow on Discord. Material UI integrates
with where creators already live.

### Sub-shots
- **6A (1320–1379, 2 s)**: Section title + a `Discord` window materializes
  from the right side.
- **6B (1380–1469, 3 s)**: Comments slide in with avatar pings, threading.
- **6C (1470–1529, 2 s)**: Approve button stamps "✓ approved" — card flips
  with a stamp animation.
- **6D (1530–1559, 1 s)**: Push notification chip appears in upper-right
  ("📌 1 video approved for tomorrow").

### 6A — Section title + Discord window (1320–1379)

**Composition**:
- LEFT 40%:
  - Eyebrow `FEEDBACK` with `#5865F2` (Discord blurple) accent dot.
  - Headline: `Feedback that *finds you*.`
    - "Feedback that" Inter Extrabold 88 px.
    - "finds you" Caslon Display italic 96 px shimmer.
- RIGHT 60%: Discord-style window appears with `clip-path` mask wipe from
  the right edge over 18 frames.
  - Background: Discord's actual dark `#36393F` (one shot allowed to break
    light-mode discipline because we're showing a third-party UI).
  - Header bar: `# ripple-reviews · 142 members`.
  - Below: an embed showing a `UnifiedVideoCard`-style preview of an
    uploaded video, with thumbnail + caption + "Awaiting review" badge.

### 6B — Comments slide in (1380–1469)

**Composition**: the Discord chat populates with 3 messages, each
materializing with avatar ping + Toast-style spring entrance:
- Frame 1380: Avatar (Brand A) "@brand_jess" — "Love the hook! Can we cut
  the second 0.5 s?" with a `Heart` reaction count `3`.
- Frame 1410: Avatar (Brand B) "@brand_alex" — "Approve once we tighten the
  edit ✂️"
- Frame 1440: a thread indicator opens — the creator @kira.studio responds:
  "On it — uploading v2 in 30 min." (Sentinel: this is a creator quote, so
  the avatar is the bigger one with `font-display italic` `@kira.studio`
  label.)

Each message slides in `x: 40 → 0`, opacity 0→1, spring(240/22), with a
small "+1" reaction floating up.

### 6C — Approve stamp (1470–1529)

**Composition**:
- Frame 1470: a `Button` (variant `primary` with `CheckCircle2` icon)
  appears at the bottom of the embed: `Approve final cut`.
- Frame 1485: invisible cursor flies in, clicks. Button scales 1→0.93→1.
- Frame 1500: a giant **APPROVED stamp** (Inter Extrabold 96 px, color
  emerald `#059669`, with a slight rotation `−7°`) slams onto the embed
  preview with `scale 2.5 → 1` over 8 frames (a high-stiffness spring
  400/18) and bounces. Below it, the muted Inter 18 px caption "May 27,
  2026 · 14:32 GMT · jess@ribbonstudio.com".
- The embed card itself recolors: border switches to emerald, "Awaiting
  review" badge swaps to "Approved" emerald badge with checkmark.

### 6D — Push notification (1530–1559)

**Composition**: a Toast slides from top-right of the FULL canvas (not the
Discord window) at frame 1530:
- Toast width 480 px, glass-panel rounded-2xl with surface card content.
- Content: `📌 1 video approved · scheduled for tomorrow 10:00 AM` (we'll
  use the lucide `Pin` icon, not an emoji, in implementation).
- Spring (400/25), `y: -40 → 0, scale: 0.95 → 1`.
- The Toast click-through indicator pulses.

### Surprise moment
The APPROVED stamp at frame 1500. It's a deliberately high-energy moment in
an otherwise calm shot — the stamp **slightly overshoots the embed**
(extends 12 px beyond the right edge for 4 frames before settling), with a
4-frame paper-crinkle motion-blur effect. A subtle gradient ring expands
outward (radial-blur ring expanding from `#059669` to transparent) for 8
frames, then dissipates.

### Section eyebrow color accent
**Section beat color: Discord blurple `#5865F2`** for the eyebrow only;
emerald `#059669` for the approve stamp.

### Why this isn't PowerPoint
- Discord chat populates message-by-message with avatars and reactions
- Real-feeling community thread, not just a screenshot
- Approve stamp is a visceral kinetic moment
- Push notification crosses over from the Discord window into the global
  canvas — breaks the frame

---

## Shot 7 — Portfolio, Automatically (1560–1859)

### Intent
Show the auto-portfolio builder: drop your assets in, get a live portfolio
site. Split reveal.

### Sub-shots
- **7A (1560–1619, 2 s)**: Section title + split-pane reveals.
- **7B (1620–1739, 4 s)**: Left pane — `AssetUploader` + `FormStepper` +
  `LiveLogStream`.
- **7C (1740–1819, 3 s)**: Right pane fills in — finished portfolio site
  appears with depth-shift scroll.
- **7D (1820–1859, 1 s)**: Camera pulls back, both panes settle.

### 7A — Section title + split-pane (1560–1619)

**Composition**:
- Top-bar: eyebrow `PORTFOLIO` with amber `#d97706` accent dot, plus
  headline at 56 px Inter Bold: `Your portfolio, *automatically*.`
- The screen splits horizontally at frame 1590 — a 4 px hairline divider
  (`#9ca3af` 60% opacity) animates from `clip-path: inset(0 50% 0 50%) → 0`
  to a vertical line splitting the canvas 50/50.
- LEFT and RIGHT panes are introduced as empty surfaces of `#ffffff` with
  hairline borders.

### 7B — Left pane: builder (1620–1739)

**Composition**: the left pane (960 px wide) hosts the portfolio builder UI:
- Top: `FormStepper` shows 4 dots: `Assets · Brands · Style · Deploy` (the
  current step "Deploy" is highlighted blue).
- Middle: a stylized `AssetUploader` drop zone. At frame 1620, **5 file
  cards** drop in from above (`y: -200 → 0`, spring 220/14, stagger 4
  frames). Files: `hero.mp4`, `about.md`, `brand-1.png`, `brand-2.png`,
  `testimonial-1.txt`. Each shows a small file-type chip.
- Bottom 1/3: a `LiveLogStream` panel scrolling at 1 line per 4 frames.
  Lines:
  - `[14:32:08] reading assets...`
  - `[14:32:09] generating sections (hero, about, brands, contact)...`
  - `[14:32:11] selecting palette: warm-cream + brand-blue...`
  - `[14:32:14] building site...`
  - `[14:32:18] deployed → kira.ripplesite.app · live`
- Each log line is `font-mono` 11 px `#6b7280`, with timestamp in dim and
  message in muted.

### 7C — Right pane: live portfolio (1740–1819)

**Composition**: at frame 1740, the right pane (960 px wide) starts
populating from the top with a **portfolio site mockup**:
- Frame 1740: a small browser frame appears at the top of the right pane
  (showing URL `kira.ripplesite.app`).
- Frame 1746: the hero section of the portfolio paints in — a large
  cream-tinted background with `Kira Studio` Caslon italic 72 px center-
  aligned, `*Beauty content for digital-first brands.*` subhead, and a
  large hero image (placeholder: a rectangle with a soft pink gradient).
- Frame 1770: an `About` section paints in below with 18 px body text and a
  portrait shot placeholder.
- Frame 1790: a `Brands I've worked with` row paints with 5 logo
  placeholders (greyscale `#9ca3af` rectangles labeled `BRAND ONE`, `BRAND
  TWO`, etc.).
- Frame 1810: a `Get in touch` CTA card paints at the bottom with a `Send`
  button.

**Depth-shifted scroll**: as new sections paint in, the right pane scrolls
naturally — but with a 3-layer parallax: hero image moves at 1×, headline
at 0.7×, brand logos at 1.2×. Subtle but adds richness.

### 7D — Camera pulls back (1820–1859)

**Composition**: at frame 1820, both panes scale to 0.85× simultaneously
(spring 200/16). The hairline divider lights up briefly with a `text-
shimmer` blue sweep. Below the panes (now at the bottom 1/8 of the screen),
a single 13 px tracked label appears: `1 PORTFOLIO BUILT IN 12 SECONDS — NO
CODE`.

### Surprise moment
At frame 1810, when the portfolio's `Get in touch` CTA paints in, the
**send button on the portfolio momentarily highlights** with a hover state
(button shifts y -2px with spring) — as if some invisible visitor is about
to click it. Tiny narrative tease.

Also: the conic-gradient border ring spins on the hairline divider for 2 s
during the pane reveal (1620–1680), giving it premium energy.

### Section eyebrow color accent
**Section beat color: amber `#d97706`** (curated content tier).

### Why this isn't PowerPoint
- Genuine 2-pane composition with active animation on both sides
  simultaneously
- LiveLogStream with timestamps + monospace gives technical credibility
- Right pane is a working portfolio rendering, not a screenshot
- Parallax depth on the right pane content
- The "invisible visitor hover" surprise

---

## Shot 8 — Outro CTA (1860–2009)

### Intent
Brand mark, URL, call-to-action. Dark mode for cinematic close.

### Composition
- Background: `#09090b` (dark canvas). A faint dot grid pattern at 5%.
- Frame 1860: a low-resolution ghost playback of all 7 previous shots
  rapid-cuts in a corner thumbnail strip at the bottom-left (16 frames
  total — barely visible). This is the "everything you just saw" recap
  flash. Each thumbnail at 80 × 45 px, opacity 30%, blur 2 px.
- Frame 1880: the **wordmark assembles**:
  - "Ripple" — Caslon Display italic, 240 px, `.text-shimmer` blue gradient,
    centered horizontally, vertical center 540 px.
  - "UGC" — Inter Extrabold, 240 px, `#f4f4f5`, immediately following
    "Ripple" (kerned tight).
  - The "Ripple" letters reveal one-by-one with `clip-path inset(0 100% 0 0)
    → 0` mask wipe, then UGC slams in (`opacity 0→1, scale 0.7→1, blur 8→0`,
    spring 280/14).
- Frame 1925: a small line under the wordmark, 18 px Inter Medium
  `#a1a1aa`:
  `Automate your UGC. Sell your content. Get paid.`
- Frame 1955: URL chip:
  `ripple-ugc.com → start free · no card required` — Inter Medium 22 px,
  with the URL portion in blue `#3b82f6` and an underline that draws in
  left-to-right.
- Frame 1980: a single CTA button: `Start automating →` — primary blue
  (`#2563eb`), `h-14 px-8 text-lg` (per design system), with a soft glow
  underneath (`box-shadow: 0 8px 32px rgba(37,99,235,0.4)`).
- Frame 1995: the button's right arrow `→` slides 4 px right and back in a
  spring loop (240/18) — subtle "tap me" gesture.

### Surprise moment
Frame 1860 — the corner-thumbnail recap is the surprise: barely-noticed
flash of the entire video that just played, suggesting "everything you saw
is the product." 20 frames of subliminal recall.

Also: when the wordmark assembles, **the shimmer gradient on "Ripple"
syncs** with the underline draw on the URL (both finish at the same frame
1965), creating a satisfying tied-end.

### Section eyebrow color accent
**Brand blue `#2563eb`** — the only saturated color in the dark canvas.
Everything else is `#f4f4f5` or `#a1a1aa`.

### Why this isn't PowerPoint
- Wordmark isn't just static text — it assembles letter by letter
- The micro-recap in the corner is unusual and rewards attention
- Shimmer + underline sync is a subtle craft moment
- Button gestures (arrow slide) keep the final frame alive

---

## Global Production Notes

### Music tempo bracket
Even though v1 ships silent, every cut lands on a 100-BPM-equivalent beat
grid. 1 beat = 18 frames (at 30 fps, 100 BPM = 50 frames/beat but we use
30-frame beats = 60 BPM-equivalent for cinematic pacing). Sub-beats every 15
frames. Reference tracks for tempo:
- 12rod / Bonobo / Tycho — instrumental electronic, 90–105 BPM.

### The "Maximum 3 seconds without movement" rule
Per-shot timeline check (longest static window):
- Shot 1: max 8 frames hold (post-glitch) — pass.
- Shot 2: max 9 frames between sub-shot transitions — pass.
- Shot 3: max 14 frames between counter increments — pass.
- Shot 4: max 12 frames between status flips — pass.
- Shot 5: max 15 frames between heart pings — pass.
- Shot 6: max 30 frames between comment slides — pass.
- Shot 7: max 30 frames between paint-ins on the right pane — pass.
- Shot 8: max 25 frames between micro-events — pass.

### Type-size variance per shot (the "no monotony" rule)
| Shot | Sizes used (px) |
|---|---|
| 1 | 11, 13, 144, 160 |
| 2 | 11, 12, 18, 24, 56, 60 |
| 3 | 11, 13, 18, 24, 32, 96, 104, 128 |
| 4 | 11, 13, 18, 32, 120, 132 |
| 5 | 14, 18, 64 (mono), 144 |
| 6 | 11, 13, 18, 24, 88, 96 |
| 7 | 11, 13, 18, 56, 72 |
| 8 | 18, 22, 240 |

Every shot ≥ 3 distinct sizes — passes.

### Surprise quota check
| Shot | Surprise |
|---|---|
| 1 | Glitch RGB-split on "?" |
| 2 | Cursor flies past a bystander card and animates it |
| 3 | Slot-machine digit roll + shared-element exit |
| 4 | Taffy stretch on video split |
| 5 | Origami fold of headline + iris reveal of browser |
| 6 | APPROVED stamp overshoot + radial ring |
| 7 | Invisible-visitor hover on portfolio CTA + conic divider |
| 8 | Subliminal recap thumbnails |

8/8 shots have a defined surprise.

### Avoid-PowerPoint checklist (already verified per shot, repeated here)
- [x] No centered title over flat background — every shot has parallax layers
- [x] Mask wipes / spring overshoots replace fades — fades not used as
      primary transition
- [x] Type sizes vary wildly within shots (chart above)
- [x] One unexpected moment per shot
- [x] Brand palette only — no generic motion-design colors
- [x] Average shot length 2.5 s or less (12s/5sub = 2.4s for shot 2; 10s/4 =
      2.5s for shots 3,4,7; 8s/4 = 2s for shots 5,6; 5s = 5s for shot 8.
      Average ≈ 2.3 s.)

### Frame budget summary
| Shot | Start | End | Frames | Seconds |
|---|---|---|---|---|
| 1 | 0 | 119 | 120 | 4.0 |
| 2 | 120 | 479 | 360 | 12.0 |
| 3 | 480 | 779 | 300 | 10.0 |
| 4 | 780 | 1079 | 300 | 10.0 |
| 5 | 1080 | 1319 | 240 | 8.0 |
| 6 | 1320 | 1559 | 240 | 8.0 |
| 7 | 1560 | 1859 | 300 | 10.0 |
| 8 | 1860 | 2009 | 150 | 5.0 |
| **Total** | 0 | 2009 | **2010** | **67.0** |

Under the 75 s hard cap.

### Assets needed
- Inter (400, 500, 600, 700, 800) — via `@remotion/google-fonts/Inter`.
- Libre Caslon Display (400) — via
  `@remotion/google-fonts/LibreCaslonDisplay`.
- JetBrains Mono (400, 500) for monospace shot 5 countdown — via
  `@remotion/google-fonts/JetBrainsMono`.
- Lucide-react icons as React components (works in Remotion).
- Platform SVG paths from `components/ui/PlatformIcon.tsx` (verbatim copy).
- Discord blurple `#5865F2` for the Discord embed.
- Placeholder thumbnails: solid gradient blocks (no copyrighted imagery).

### Render target
1920 × 1080 @ 30 fps, H.264, 8 Mbps. Output: `demo-video/out/ripple-demo-v1.mp4`.

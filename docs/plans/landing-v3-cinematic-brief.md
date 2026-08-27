# Ripple Landing v3 — "Ripple" cinematic scroll page

Status: **BRAINSTORM / NOT APPROVED TO BUILD.** Owner brief captured 2026-08-25.
Sift Q ticket: `54abc2aa` (landing page redesign — owner does this one WITH us).
Reference teardown: `docs/inspo/pear-no-scroll-teardown.md`.
Current page: `app/page.tsx` + `components/landing/InteractiveDemo.tsx`.

⚠️ History: a landing redesign shipped alone once and was reverted (#1446). This one is
built with the owner, in stages, behind a separate route until it earns `/`.

---

## The concept in one line

A single unbroken dive: a raindrop hits calm water, you fall through the surface into an
ocean that *is* the UGC grind (feeds, a shark, a broken phone), each feature rescues you from
one part of it, you land on the ocean floor in the founder's story, then ascend and break the
surface into a calculator that prices the time Ripple gives back.

Three acts:

| Act | World | Job |
|---|---|---|
| 1 — The Dive | Underwater, cinematic | Hook + the 6 features |
| 2 — The Story | Screen / white / terminal | Founder credibility + testimonials |
| 3 — The Ascent | Surface, then flat UI | Questionnaire → math → pricing → footer |

---

## Shot list (as briefed)

Numbering is for production reference. "Scrub" = pre-rendered frame sequence driven by scroll.
"Live" = real-time rendered or DOM.

### ACT 1 — THE DIVE

| # | Shot | Tech | Copy / UI on top |
|---|---|---|---|
| 1 | Hero. Calm water, top-down. Mouse drag puts realistic pressure on the water | **Live WebGL** (interactive fluid/ripple sim) | `You Create we ___` — morphs: edit / warmup / post / ideate |
| 2 | A ripple/droplet falls from the sky; camera swings to the SIDE, extreme close-up of the droplet | Scrub | — |
| 3 | Droplet strikes water — top-down, zoomed in. Dip forms, ripple spreads | Scrub | — |
| 4 | The dip goes deeper; an **outward glitch** radiates from the impact and reveals "the other side" | Scrub + glitch shader | — |
| 5 | Now underwater. Top-down, fish crossing. Screen goes glassy / blurry | Scrub | — |
| 6 | Three social feeds — TikTok, Instagram, YouTube — side by side, centered. They scroll as you scroll. A **5:00 timer counts to 0**, then everything fades | DOM over scrub | (timer is the message: time being eaten) |
| 7 | A great white faces you, opens its mouth, comes forward until you are **inside the mouth**. Black | Scrub | — |
| 8 | A broken iPhone screen flickers on. Camera drifts slightly left; copy sits right | Scrub + DOM | **FEATURE 1 — Auto Warmup + Posting.** Right side: a UGC video on a phone posting to all platforms |
| 9 | Reverse out of the mouth; shark closes, turns, swims upward away from you | Scrub (reverse of 7) | — |
| 10 | Deeper. Darker. Open water → full black | Scrub | — |
| 11 | **Blink.** First person: on your bed, staring at the ceiling, phone in hand, TikTok editor open, cutting footage. You look around the room | Scrub | Copy in a corner |
| 12 | **Blink.** Now at your laptop — the video finished editing on Ripple | Scrub | **FEATURE 2 — Auto Editing** |
| 13 | **Blink.** Back in the water, swimming deeper. A yellow light in the distance grows until the screen goes white | Scrub | — |
| 14 | A trail of videos rides across the screen in a wave | DOM/canvas | **FEATURE 3 — Ideation.** Copy under the wave |
| 15 | The light tilts — it is a **submarine** surfacing. You dodge it | Scrub | — |
| 16 | A **bottle** drifts past, labelled. Floats away | Scrub or 3D | **FEATURE 4 — Ripple Agent** |
| 17 | A **cereal box** drifts past, labelled. Floats up and away | Scrub or 3D | **FEATURE 5 — Tracking, analytics & payment** |
| 18 | A **metal tin can** drifts past, labelled. Floats away | Scrub or 3D | **FEATURE 6 — Auto-updating portfolio** |
| 19 | Ocean bed. A laptop half-buried in sand. It powers on; the white screen grows until it fills the viewport | Scrub | — |

### ACT 2 — THE STORY

| # | Shot | Tech | Copy / UI |
|---|---|---|---|
| 20 | White screen world | DOM | *"Fuuuuck, why the fuh did I take 30 mins posting a video"* — repeating. Right: a bad UGC video |
| 21 | Left half: sliding rows of the founder's viral UGC videos | DOM | Eason intro — 4 months UGC, **$20k earned, 15M+ views**, "but getting there was hella hard" |
| 22 | Back to white | DOM | — |
| 23 | Failed-video thumbnails fly in **left → right**, then rearrange into the centre. Copy **trails behind the last card** | DOM | *"No standardized workflow — 2 months of shit videos, barely paid."* + a cursed-reaction meme |
| 24 | Cards continue right and exit. **Blue matrix rain**, mono terminal font: `launching ripple ugc` then fake code, line by line, down to mid-screen | DOM/canvas | — |
| 25 | Line break. The real copy loads into the terminal | DOM | *"Instead of 2 months, I built a tool that does it in minutes. Ripple optimizes your workflow and can get you to 10k months."* + 10k-months graphic + Ripple interface |
| 26 | More gibberish fills to the bottom; screen goes black | DOM | — |
| 27 | **Testimonial wall.** 4 rows of UGC-creator cards scrolling horizontally. Click a card → rows stop, card flies to centre, flips, shows a written description → exit button → rows resume | DOM | Ryan, Spencer, Thanush, Maria, Gabriel, Kamil. Each: circular photo + name, status line (`$10k+/month UGC creator`), body. Active testimonial cycles bottom-left |

### ACT 3 — THE ASCENT & THE OFFER

| # | Shot | Tech | Copy / UI |
|---|---|---|---|
| 28 | Camera pulls out of the computer screen. First-person look **upward** — surface light, wave underside. You ascend | Scrub | — |
| 29 | You breach. The water particle rises above the surface; camera zooms into it again | Scrub | — |
| 30 | Guide-lines appear and intersect to frame a rectangle; it glitches; **blue floods outward** until it owns the screen. *Exit the 3-D world* | Scrub + glitch shader | — |
| 31 | Flat UI | DOM | Heading **"Is Ripple For You"** + questionnaire, revealed as you type |
| 32 | — | DOM | **The math** (below) |
| 33 | — | DOM | **Pricing cards** |
| 34 | — | DOM | Footer |

### The questionnaire (shot 31)

Per-video time defaults in brackets; each answer × videos/day → hours.

1. How many videos a day are you making for UGC?
2. What is each one's base pay? (broken down)
3. Time spent **ideating**? [5 min/video default]
4. Time spent **filming**? [10 min/video default]
5. Time spent **editing**? [15 min/video default]
6. Time spent **warming up + posting** across platforms? [10 min/video default]

**The pitch:** Ripple takes ideating, editing, posting and warmup to **0 minutes**. Filming
stays with the creator.

### The math (shot 32)

Reclaimed time → how many extra videos/day that buys → × the **lowest base pay they entered**
→ × 30 days = extra monthly revenue.

### Pricing (shot 33)

- Each plan's cost expressed **in UGC videos** ("this plan costs you 1.5 videos a month").
- Each card shows how many extra videos that plan enables and what that converts to in money.
- **No free trial.** Instead: **30-day refund, no questions asked.**

---

## Asset manifest (first pass)

| Class | Shots | Source | Risk |
|---|---|---|---|
| Interactive water | 1 | Live WebGL fluid sim (hand-written) | Medium — perf on low-end |
| Underwater cinematic | 2–5, 7, 9, 10, 13, 15, 28, 29 | **Higgsfield** video → extracted webp frames | **HIGH — style/lighting consistency across ~11 shots** |
| Shark | 7, 9 | Higgsfield | **HIGHEST — creature realism + POV into the mouth** |
| First-person bedroom / laptop | 11, 12 | Higgsfield **or filmed by owner** | Medium — authenticity may favour filming |
| Floating objects | 16–18 | Higgsfield or real 3-D (GLB) | Low–medium |
| Broken phone screen | 8 | Higgsfield + DOM overlay | Low |
| Feeds mock | 6 | DOM (synthetic UI) or screen recordings | Low |
| Founder's videos (viral + failed) | 21, 23 | **Owner's own footage — exists** | Low |
| Ripple interface | 8, 25 | Screen recordings, or reuse existing `InteractiveDemo` | Low |
| Creator photos + testimonials | 27 | **Needs real people + permission** | Medium — consent/assets |
| Matrix terminal | 24, 26 | Pure canvas/DOM — cheap | None |
| Glitch transitions | 4, 30 | Fragment shader (dither/threshold, per pear.no) | Low |

---

## Engine plan (from the pear.no teardown)

1. **Two renderers, not one.** Hero = live interactive fluid sim. Everything cinematic =
   scroll-scrubbed frame sequences on a sticky canvas. Do not try to make one do both.
2. **Sticky stage + tall spacer** per act: `position: sticky` canvas inside a `NNNvh` spacer;
   `scrollY` → normalised progress → frame index. (pear.no uses `5350vh` and `7300vh`.)
3. **Dyadic preload** (every 32nd frame, then 16th, 8th…) so scenes are scrubbable instantly
   and sharpen as they load. This is the single most important borrowed technique.
4. **One shader** for cross-fade + dither/halftone + the outward glitch — reused at every
   scene seam, driven by float uniforms.
5. **All copy stays real DOM** over the canvas — SEO and accessibility.
6. `img.decode()` before use, `fetchPriority` hints, `AbortController` to cancel scenes
   scrolled away from.

---

## LOCKED DECISIONS (owner, 2026-08-25)

| Question | Answer |
|---|---|
| Route | **Separate route** first, not `/` |
| Deadline | **ASAP** |
| Goal metric | **"People think it's cool."** Wow is the KPI |
| Audience | Creators, mostly |
| Signup / auth | **Unchanged.** Only the landing page is redone |
| Copy | **Keep as written.** Voice stays raunchy |
| Claims evidence | Owner has general screenshots |
| Testimonials | Permissions secured for all six |
| Visual world | **Photoreal first-person POV. As realistic as possible** |
| Skip path | Nav bar **"Pricing"** item jumps to pricing |
| Bedroom shots (11, 12) | **Owner films them.** Needs a shot list |
| Three feeds (6) | **Screen recorded** |
| Floating objects (16–18) | **Confirmed.** Labels generated as separate images, then composited onto the objects |
| Platform priority | **Desktop first**, cut-down mobile |
| Scroll direction | **Both ways** |
| Testimonial wall on mobile | **Display only** — no card clicking |
| Questionnaire | **One question at a time** |
| Per-video minutes | **User-editable** (the 5/10/15/10 are defaults) |
| Weak-math path | Not needed |
| Prices | **V2 prices** — `lib/pricing-display.ts` |
| Questionnaire → pricing | Answers drive the **potential-earnings figure on the pricing cards**, math shown; user then hits sign-up (existing flow) |
| Monthly / annual toggle | Already exists — reuse |
| Currency selector | **No** |
| Existing landing work | **Fully replaced** |
| Founder video stills | Owner has failed + viral screenshots |
| Higgsfield budget | **1,170 credits** |

### Pricing already exists in code — do not rebuild it

`lib/pricing-display.ts` already ships everything the brief's pricing section asks for:

- `PRICING` — Pro **$69/mo** (**$49/mo** annual, $588/yr), Max **$99/mo** (**$79/mo** annual, $948/yr)
- `UGC_VIDEO_RATE = 25` and `vidsForPrice()` — the "this plan costs you N UGC videos" framing
- `computePlanEarnings()` — extra videos and extra monthly earnings per plan, with a test at
  `lib/__tests__/pricing-earnings.test.ts`
- `PLAN_LANDING_INCLUDED`, `PLAN_CARD_TAGLINES`, `PLAN_CARD_HIGHLIGHTS`

**The only new work** is a variant of `computePlanEarnings()` that takes the questionnaire's real
inputs (their videos/day, their lowest base pay, their edited minutes) instead of the hardcoded
`EARNINGS_ASSUMPTIONS`. Same shape out, personalised numbers in.

⚠️ The current landing page still advertises a **7-day trial**. The new page must not: no trial,
**30-day no-questions refund** instead.

---

## Asset strategy under a 1,170-credit ceiling

**The key realisation from the pear.no teardown: their motion is not generated.** The 362-frame
"renaissance" sequence is a *still* with the camera move applied in-shader (`uPan`, `uZoom`,
`uSpin`). Generated video is only needed where something genuinely *moves on its own*.

So the budget rule is:

> **Generate stills, not video. Create motion in our shader. Spend video credits only on
> creatures and vehicles.**

| Shot | Cheapest honest technique | Credits |
|---|---|---|
| 1 Hero water | **Our own live WebGL fluid sim** | 0 |
| 2 Droplet falls | Our own 3-D / particle | 0 |
| 3–4 Impact, ripple, glitch | **Same fluid sim** + dither shader | 0 |
| 5 Underwater + fish | Generated **still** + fish as separate drifting sprites | low (image) |
| 6 Three feeds | Owner's screen recordings | 0 |
| **7 Shark** | **Generated VIDEO — unavoidable, and the single most important spend** | high |
| 9 Shark exits | **Shot 7 played backwards.** Free | 0 |
| 10, 13 Descent / darkening | Procedural: gradient + particulate + light shafts in shader | 0 |
| 11–12 Bedroom, laptop | **Owner films** | 0 |
| 14 Video wave | DOM/canvas over owner's stills | 0 |
| 15 Submarine | Generated still + heavy parallax push | low (image) |
| 16–18 Bottle / box / can | Generated stills + drift; labels composited as a separate editable layer | low (image) |
| 19 Laptop in sand | Generated still + push-in | low (image) |
| 20–26 Story, terminal | Pure DOM/canvas + owner's screenshots | 0 |
| 27 Testimonials | Owner's photos | 0 |
| 28–29 Ascent, breach | Procedural + one generated still | low (image) |
| 30 Glitch exit | Shader | 0 |

**Result: roughly 3–5 video generations (shark first) and 6–10 stills.** Everything else is
code the engine needs anyway. That fits 1,170 credits with retry headroom.

⚠️ Labels on the trash objects go on as a **separate composited layer**, never baked into the
generated image — feature names change, and a re-generation costs credits.

---

## Build order — skeleton first, then dress it

Optimised for "ASAP" *and* for never repeating the #1446 revert.

**Stage 1 — The spine.** All 34 beats exist on the new route, end to end, with placeholder
visuals, **real copy, real questionnaire, real pricing**. Ugly but complete and shippable.
**Stage 2 — The engine.** Sticky-canvas frame scrub, dyadic preload, the cross-fade/dither/glitch
shader, the hero fluid sim. Proven at 60 fps with junk frames.
**Stage 3 — The shark test.** One video generation. If Higgsfield cannot do a photoreal
great-white POV, Act 1's spine changes — so this happens early, not late.
**Stage 4 — Dress the shots**, in story order, upgrading placeholders to real assets.
**Stage 5 — Mobile cut, reduced-motion path, SEO, perf.**
**Stage 6 — Take over `/`.**

At every stage after 1 there is a working page. Nothing is all-or-nothing.

## Known hard constraints

- **Weight.** pear.no spends ~950 frames on 8 scenes. This brief has ~19 cinematic shots.
  Naive execution lands 1,500+ frames / 50 MB+. Frame budget must be set per shot up front.
- **Mobile.** A 50 MB scroll epic is unusable on a phone. Mobile needs its own plan: smaller
  frame bucket, fewer shots, or a condensed cut.
- **The conversion half (31–34) is the part that earns money** and is completely independent
  of the cinematic. It should be shippable on its own.
- **Fast scrollers** must still reach pricing. Needs a skip affordance.
- `prefers-reduced-motion` needs a real static path, not a broken one.

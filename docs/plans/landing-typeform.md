# The V2 landing typeform — merged earnings flow + pricing

Status: **PLAN ONLY. Nothing here is built.**
Branch: `v2/catchup`. Base SHA at time of writing: `541b1d915703c8115bf466058f29c4837f4a94e4`.
Scope of this document: one section on the V2 landing page (`app/page.tsx`,
`<section id="pricing">`, lines ~2476–2748) and the component it renders,
`components/pricing/EarningsFlow.tsx`.

---

## 1. The settled decisions

These came from the owner across several messages. They are **not** open, and a
builder must not re-litigate them.

1. **Merge, do not add.** The existing earnings-flow section and the existing
   pricing section become ONE section. No new third section, no page-load modal.
2. **Full viewport means "when you scroll down to it."** The section fills the
   screen when the visitor arrives at it by normal scrolling. There is an **X**
   to leave it.
3. **The questions are already decided.** They are read verbatim off the current
   `EarningsFlow` component (§2). No new question set is invented.
4. **No email capture.** The flow ends in the price cards. It is not a lead form
   and must never grow an email field.
5. **The ending is the visitor's own projected income set against the
   subscription price**, with an **info icon** whose hover/tap panel explains
   exactly how that income was calculated.
6. **Typeform feel**: one question per screen, animated transitions, a graphic
   per screen, tuned to UGC creators. Design ambition is high — but inside the
   V2 design system (`docs/design/ripple-v2-visual-spec.md`), not outside it.

### One thing the owner said that needs a stated reading

> *"the copy that you proposed is fine. You're leaving 650 months on the table"*

That is a voice transcription. At the model's own defaults the reveal produces
**$6,650/month all-in** and **$2,900/month of that is the part they are not
currently earning**. "650" is almost certainly the tail of **$6,650**.

**Ruling used by this plan:** the phrase *"leaving on the table"* is bound to
`extraMonthlyEarnings` — the money they do **not** have today — because that is
what the words mean. The `$6,650` figure is the reveal headline
(`totalMonthlyEarnings`). Both numbers appear on the ending screen, so whichever
the owner meant, it is on the page. Listed again in §9 as a one-line
confirmation, not a blocker.

---

## 2. The current question list, verbatim

Source: `components/pricing/EarningsFlow.tsx`, the `STEPS` const and
`LEG_LABELS`. Copied exactly, punctuation included.

```ts
const STEPS = [
  {
    id: "volume",
    question: "How many videos do you make in a day?",
    hint: "Across every brand you work with.",
  },
  {
    id: "pay",
    question: "What's your base pay per video?",
    hint: "The flat fee a brand pays you for one video, before any bonuses.",
  },
  {
    id: "time",
    question: "How long does one video actually take you?",
    hint: "Minutes on each step, start to finish.",
  },
] as const;

const LEG_LABELS: Record<VideoLeg, string> = {
  ideate: "Ideating it",
  film:   "Filming it",
  edit:   "Editing it",
  post:   "Posting it",
};
```

Field labels, verbatim, from the same file:

| Step | Field label | Prefix / suffix | Bound field |
| --- | --- | --- | --- |
| volume | `Videos per day` | suffix `= {N} a month` | `videosPerDay` |
| pay | `Base pay per video` | prefix `$` | `basePayPerVideo` |
| time | `Ideating it` | suffix `min` | `minutesPerLeg.ideate` |
| time | `Filming it` | suffix `min` | `minutesPerLeg.film` |
| time | `Editing it` | suffix `min` | `minutesPerLeg.edit` |
| time | `Posting it` | suffix `min` | `minutesPerLeg.post` |

So: **three questions, six answers.**

> ### ⚠️ A live copy defect, found while reading
> `app/page.tsx` line ~2511 says:
> *"Four questions about your videos, your pay and your hours."*
> There are **three** `STEPS`, carrying **six** inputs. Four is wrong today and
> will still be wrong after the rebuild. The typeform copy must state the real
> count. See §4 for which count the plan lands on.

---

## 3. The earnings model — the real constants

Every number on the ending screen comes from `lib/landing/earnings-flow.ts`. No
new model, no second month length, no arithmetic in JSX. Quoted from source:

```ts
export const DAYS_PER_MONTH = 30;
export const DAYS_PER_WEEK  = 7;
export const WORKDAY_MINUTES = 8 * 60;               // 480

export const VIDEO_LEGS    = ["ideate", "film", "edit", "post"] as const;
export const AUTOMATED_LEGS: readonly VideoLeg[] = ["edit", "post", "ideate"];
//   FILM IS DELIBERATELY ABSENT. A human still points the camera.

export const FLOW_DEFAULTS: EarningsFlowInput = {
  videosPerDay: 5,
  basePayPerVideo: 25,
  minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
};

export const INPUT_LIMITS = {
  videosPerDay:   { min: 1, max: 50 },
  basePayPerVideo:{ min: 1, max: 2_000 },
  minutesPerLeg:  { min: 0, max: 480 },
} as const;

export const AUTOMATED_CAPABILITIES = [
  { label: "Auto-editing", leg: "edit"  },
  { label: "Auto-posting", leg: "post"  },
  { label: "Auto-warm-up", leg: null    },   // real feature, ZERO saved minutes
  { label: "Ideation",     leg: "ideate"},
];
```

Prices, from `lib/pricing-display.ts`:

```ts
MONTHLY_LIST_PRICE     = { lite: 49,  pro: 149, max: 349 }
YEARLY_MONTHLY_PRICE   = { lite: 44,  pro: 119, max: 259 }   // ×12 = 528 / 1428 / 3108
ANNUAL_DISCOUNT_PERCENT= { lite: 10,  pro: 20,  max: 26  }   // guarded, must ascend
UGC_VIDEO_RATE = 25          // vidsForPrice(price) = round(price / 25)
```

`vidsForPrice` at monthly list: **Lite 2, Pro 6, Max 14** UGC videos. Yearly:
2 / 5 / 10. That headline is a **price expressed in video-units**, not a
capacity — the existing card already says so in a caption and that caption stays.

Plan ceilings from `computePlanCeiling` (hand-verified against the source):

| Plan | brands | videos/day | bound by | min saved/video | hrs back/mo | extra videos/mo | "Make up to" |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Lite | 1 | 3 | demand | 10 (post only) | 15.0 | 20 | **$500** |
| Pro | 3 | 9 | demand | 35 | 157.5 | 210 | **$5,250** |
| Max | 10 | 10 | working-day | 35 | 175.0 | 233 | **$5,825** |

These power `PlanEarningsBadge` on the cards. **They are not touched by this
work** — see §7.9 for why the card badge and the personalised reveal are allowed
to be different numbers.

---

## 4. Screen-by-screen design

### 4.1 How many screens

**Decision: 6 question screens + 1 reveal + the pricing block as the terminal
screen.**

The three `STEPS` are preserved exactly. Step 3 (`time`) is presented as a
**chapter of four screens** — one per leg — because:

- "One question per screen" is an explicit owner requirement, and a screen with
  four number boxes is not one question;
- "a graphic per question" is impossible for a screen holding four questions;
- no question is invented: the four legs already exist as four separately
  labelled inputs with their own copy.

The parent question copy `"How long does one video actually take you?"` becomes
the chapter eyebrow shown above all four leg screens, so the owner's approved
sentence survives on screen.

The landing copy therefore changes from *"Four questions…"* to
**"Six quick answers about your videos, your pay and your hours."** — which is
finally true. Flagged in §9 for a one-word owner nod.

### 4.2 The stage

Every screen is the same **stage**: a `min-h-[100svh]` flex column inside
`<section id="pricing">`.

```
┌──────────────────────────────────────────────────────── 100svh ────┐
│ [ 03 / 06 ]  ▁▁▁▂▂▂▃▃▃░░░░░░░░░           [ ✕ Skip to pricing ]    │ 56px bar
├────────────────────────────────────────────────────────────────────┤
│                                                                    │
│   ┌───── left column, 7/12 ─────┐   ┌── right column, 5/12 ──┐     │
│   │ HOW LONG DOES ONE VIDEO…    │   │                        │     │
│   │ (chapter eyebrow, micro)    │   │   the graphic          │     │
│   │                             │   │   (§4.4)               │     │
│   │ Editing it.                 │   │                        │     │
│   │ (display-2, 34–48px)        │   │                        │     │
│   │                             │   │                        │     │
│   │ Minutes you spend cutting   │   │                        │     │
│   │ one video. (body, muted)    │   │                        │     │
│   │                             │   │                        │     │
│   │ [ 5 ] [ 10 ] [ 15 ] [ 30 ]  │   │                        │     │
│   │ [ other → ▢ min ]           │   │                        │     │
│   └─────────────────────────────┘   └────────────────────────┘     │
│                                                                    │
├────────────────────────────────────────────────────────────────────┤
│ ← Back                                        Next →   (or ⏎)      │ 64px bar
└────────────────────────────────────────────────────────────────────┘
```

Design-system compliance, non-negotiable:

- radius **0** everywhere; 2px only under 24px tall (the chips are 40px → 0).
- **no pills**, no glass, no blur, no drop shadow, no gradient. The one legal
  shadow in the system is `.overlay-shadow` on a genuinely floating popover —
  the info panel in §5 uses it and nothing else does.
- one Klein/sky primary per screen: that is `Next`. `Back` is a 1px `border`
  outline. The X is ghost.
- all numerals `text-mono-data` with `tabular-nums`.
- the eyebrow and the `03 / 06` counter are `micro` mono caps. **No control is
  ever set in caps** — `Next`, `Back`, the chips and the X are sentence case at
  `text-control`.
- the stage is a **display surface**. ⚠️ **Use the production class and token
  names, not the spec document's.** Verified against `app/globals.css`:

  | The spec / first draft says | Production actually has |
  | --- | --- |
  | `.dl-grid` | **`.graticule`** |
  | `.dl-shield` | **`.shield`** |
  | (unnamed) | **`.surface-display`** — the near-black plate |
  | `--color-warn` | **`--color-warning`** (`--color-warn` does not exist) |
  | `--loud: #0C1428` | **`--loud: #02093a`** |

  The last row is a real **spec-vs-live drift**, not a typo in this plan: the
  visual spec's contrast table is computed against `#0C1428` while the shipped
  token is `#02093a`. Every "on loud" ratio quoted in §7.5 is therefore
  **unverified against the colour that actually renders**. The builder must
  re-measure chalk / muted / `loud-link` against `#02093a` before shipping, and
  the drift itself is logged as defect D3 (§8b). Do not "fix" it by editing the
  spec to match, or by editing the token to match the spec — that is an owner
  call about which one is right.
- Every piece of sub-display text on the stage (hint, chips, buttons) sits on an
  opaque `.shield` plate. ⚠️ `e2e/visual/design-language-audit.mjs` audits
  **only `/review/harness/design-language`** — it will never visit the landing
  page, so citing it as this section's guard is wrong. A landing-scoped visual
  check has to be added or this rule is unenforced.

### 4.3 The six screens

| # | Question (copy) | Hint | Input | Feeds |
| --- | --- | --- | --- | --- |
| 1 | **How many videos do you make in a day?** | Across every brand you work with. | chips `1 · 3 · 5 · 10` + `other` numeric. Live suffix `= {N} a month`. | `videosPerDay` (1–50) |
| 2 | **What's your base pay per video?** | The flat fee a brand pays you for one video, before any bonuses. | chips `$15 · $25 · $50 · $100` + `other` numeric, `$` prefix | `basePayPerVideo` (1–2000) |
| 3 | **Ideating it.** | Coming up with the concept, the hook, the script. | chips `5 · 10 · 20 · 30` min + `other` | `minutesPerLeg.ideate` (0–480) |
| 4 | **Filming it.** | Camera on, camera off. | chips `5 · 10 · 20 · 45` min + `other` | `minutesPerLeg.film` |
| 5 | **Editing it.** | Cuts, captions, sound, export. | chips `10 · 15 · 30 · 60` min + `other` | `minutesPerLeg.edit` |
| 6 | **Posting it.** | Uploading, captioning and scheduling on every platform. | chips `5 · 10 · 15 · 30` min + `other` | `minutesPerLeg.post` |

Screens 3–6 carry the chapter eyebrow **HOW LONG DOES ONE VIDEO ACTUALLY TAKE
YOU?** and a 4-dot sub-rail so the visitor can see it is one question in four
parts, not four questions.

> ⚠️ **HONESTY ABOUT WHAT IS "VERBATIM" HERE.** §2 is verbatim. This table is
> **derived**, and the review was right to call the difference out. What is
> owner-approved and unchanged: the three question sentences, the two hints for
> `volume` and `pay`, and the four leg labels. What is **new and needs a nod**:
> - turning four field *labels* into four question *screens*, and the added
>   full stops (`Ideating it.`);
> - the four per-leg hints (screens 3–6) — all invented here. The original
>   single hint *"Minutes on each step, start to finish."* belongs to the
>   chapter, and is kept as the eyebrow's sub-line rather than discarded;
> - **every chip preset value** — invented. Presets anchor answers, so these
>   are a product decision, not styling. They are owner question O6.
>
> No test may be titled "the six verbatim questions". The test asserts the three
> approved sentences and the four approved labels survive; the derived copy is
> asserted separately so a copy change is a copy change, not a broken contract.

The chip presets **must** include each leg's `FLOW_DEFAULTS` value, and that
chip is pre-selected on entry. That preserves the current "Next, Next, Next is a
complete run" property.

**No price, no plan name, no dollar figure for Ripple, and not the word
"credits" appears on screens 1–6.** The only dollars are the visitor's own base
pay. This is the requirement that regresses most easily; §8 pins a test on it.

### 4.4 The graphics

One per screen, drawn from the existing motif — **the signal**: a static SVG
polyline of one impulse decaying to both sides, on the graticule. Not stock
illustration, not a lottie, no new dependency.

| Screen | Graphic |
| --- | --- |
| 1 volume | N impulse spikes on one baseline, one per video/day, redrawn as the answer changes. At 10/day the trace is crowded — that IS the message. |
| 2 pay | One spike, its amplitude scaled to the chosen fee, with a mono `$25` readout on the peak. |
| 3 ideate | The wave train before the impulse — the run-up. |
| 4 film | The impulse itself, drawn solid, labelled `stays yours`. It is the only leg that survives. |
| 5 edit | The largest decay lobe, 15 min at default — the biggest single bite. |
| 6 post | Four small lobes, one per platform (IG / TT / YT / FB), in the brand hues, which the spec pins as graphic-weight. |

All static. The spec: *"The signal trace is static for everyone — it is a
diagram, not an ambience."* The only thing that moves is the redraw when an
answer changes, which is a 120ms state transition, not an animation loop.

At `min-height < 640px` (a phone with the keyboard up) the graphic column is
`hidden`. It is decoration; it is never the only carrier of information.

### 4.5 The reveal screen (screen 7)

⚠️ **Reshaped by the owner ruling of §5.5** (*"cap projections per plan based on
plan posting"*). The reveal no longer carries one uncapped all-in headline,
because there is no such thing as a plan-free projection: three of the four legs
are only automated on Pro and Max, and every plan has a posting ceiling.

```
┌───────────────────────────────────────────────── 100svh ───┐
│ [ 07 / 07 ]  ████████████████████████     [ ✕ ]            │
├────────────────────────────────────────────────────────────┤
│  YOUR MONTH, AS IT STANDS                                  │
│                                                            │
│  $3,750                     ← display-1, mono, tabular     │
│  for 112.5 hours of work.                                  │
│  150 videos over 30 days, 45 minutes each.                 │
│                                                            │
│  ─────────────────────────────────────────────────────     │
│  Ripple takes 35 of those 45 minutes.                      │
│  ✓ Auto-editing −15  ✓ Auto-posting −10                    │
│  ✓ Ideation −10      ✓ Auto-warm-up (included, 0 min)      │
│  Filming stays yours — 10 minutes a video.                 │
│                                                            │
│  ┌──────────┐ ┌──────────┐                                 │
│  │  87.5    │ │   116    │      ← facts about THEM,        │
│  │ hrs back │ │ more vids│         no plan involved        │
│  └──────────┘ └──────────┘                                 │
│                                                            │
│  On Pro, that's $2,900 a month you're leaving  (ⓘ)         │
│  on the table.                    ↑ --color-success  ↑ §5  │
│                                                            │
│  [ See what each plan gets you ↓ ]      [ ↺ Start over ]   │
└────────────────────────────────────────────────────────────┘
```

- `$3,750` = `monthlyBasePay`. `112.5` = `hoursPerMonthToday`. `45` =
  `minutesPerVideoToday`. `87.5` = `hoursSavedPerMonth`. All plan-free facts
  about the visitor's own answers — these need no cap and get none.
- The **one plan-shaped number** on this screen is the push line, and it is
  explicitly labelled with the plan that delivers it: *"On Pro"*. It is
  `extraMonthlyEarnings` for `pro` under the capped model of §5.5. Pro because
  it is the `MOST POPULAR` card; naming Max would be the biggest number and the
  least honest default.
- The 116 "more videos" figure is the **uncapped** reclaimed-time figure and is
  labelled as capacity, not income — *"116 more videos you'd have time for"*.
  Whether you can post them is the plan's business, and that is the next screen.
- Every per-plan projection lives on the cards (§4.6), where the plan it belongs
  to is right next to it.

### 4.6 The terminal BLOCK — the pricing cards

`#plans` is the **existing pricing block, unmoved and unchanged in content**:
the `PLAN_RAILS_SUMMARY` line, the billing Monthly/Yearly toggle, the trial
card (`Your first 5 videos, free`), then the three plan cards with
`PlanEarningsBadge`, `PLAN_LANDING_INCLUDED` bullets and the Lite absences from
`PLAN_LANDING_NOT_INCLUDED_LITE`.

⚠️ It is a **scrollable block, not a screen** — the trial card plus three plan
cards cannot fit one viewport, least of all at 390px, and calling it a screen
implied a snap target it can never honour. It carries `scroll-snap-align: start`
so arriving at it is tidy, and then it scrolls normally.

It is always in the DOM and always reachable. It is where the flow ends for
someone who completed it, and simply the lower half of the section for someone
who never started it. **One DOM, two entry paths** — that is how §7.9 is satisfied without duplicating a card.

**What changes on the cards once the flow is complete** (owner ruling, §5.5):
each card's `PlanEarningsBadge` swaps from the generic plan-ceiling figure to
**this visitor's own capped projection for that plan**, computed by §5.5. Before
the flow is run — and for anyone who never runs it — the badge shows exactly
what it shows today (`computePlanCeiling`: $500 / $5,250 / $5,825). Nothing is
hidden behind the flow; the flow only makes the number personal.

One bridge line above the cards, rendered only after completion:

> *You'd post 5 a day. Here's what each plan actually gets you.*

And on any card whose posting ceiling clips the visitor's stated volume, a
`--color-warning` line inside the card (§7.10):

> *Lite posts 40 a day. You said 50 — 10 a day wouldn't go out.*

---

## 5. The earnings math, worked end to end

Visitor answers the defaults (`5 / $25 / 10 / 10 / 15 / 10`). Every step below is
a line in `computeEarningsFlow`.

```
1.  minutesPerVideoToday   = ideate 10 + film 10 + edit 15 + post 10   = 45 min
2.  minutesSavedPerVideo   = AUTOMATED_LEGS = edit 15 + post 10 + ideate 10 = 35 min
                             (film is NOT in AUTOMATED_LEGS)
3.  minutesPerVideoWithRipple = 45 − 35                                 = 10 min
4.  videosPerMonth         = 5 × DAYS_PER_MONTH(30)                     = 150
5.  monthlyBasePay         = 150 × $25                                  = $3,750
6.  hoursPerMonthToday     = 150 × 45 / 60                              = 112.5 h
7.  hoursPerMonthWithRipple= 150 × 10 / 60                              = 25 h
8.  savedMinutesPerMonth   = 150 × 35                                   = 5,250 min
9.  hoursSavedPerMonth     = 5,250 / 60                                 = 87.5 h
10. extraVideosPerMonth    = floor(5,250 / 45)   ← divide by TODAY's 45  = 116
11. extraMonthlyEarnings   = 116 × $25                                  = $2,900
12. totalMonthlyEarnings   = $3,750 + $2,900                            = $6,650
```

Line 10 is the load-bearing conservative choice and the plan does not change it.
Dividing by the post-automation 10 min instead would give 525 extra videos and
$13,125/month on an unstated assumption that brand demand exists for 675 videos
a month. There is no demand model in this codebase and the page will not invent
one. `Math.floor`, not round — a fractional video is not a video.

### 5.5 The per-plan cap — OWNER RULING

> Owner: *"cap projections per plan based on plan posting"*

This is **decided**, not open. A plan that can post N videos a month must not
project income from more than N videos.

#### Where the cap comes from — checked against the code, not assumed

`PLAN_LIMITS[plan].postsPerDay` in `lib/plan-features.ts` — **lite 40, pro 60,
max 100** — is the owner's own number, is enforced by the product, and is
already printed on every card as a bullet. That is the input the ruling names.

⚠️ **A finding the ruling exposes.** `computePlanCeiling` already takes
`postsPerDay` as one of three bounds, but at `FLOW_DEFAULTS` **it never binds**:

| Plan | by demand | posting cap | by 8-hr day | winner | `boundBy` |
| --- | --- | --- | --- | --- | --- |
| Lite | 3 | 40 | 10 | 3 | `demand` |
| Pro | 9 | 60 | 10 | 9 | `demand` |
| Max | 30 | 100 | 10 | 10 | `working-day` |

So the published $500 / $5,250 / $5,825 headlines are **demand- and
working-day-derived, not posting-derived**. `MODELLED_BRANDS` (1 / 3 / 10) is a
marketing judgement, not a product limit — its own docblock says so. The
personalised projection must therefore **not** reuse `computePlanCeiling`: it
would silently substitute a modelled brand count for the visitor's own stated
volume. It reuses the *shape*, fed the visitor's answers.

#### The capped model

⚠️ **Revised after the Codex review.** The first draft capped *base pay* by the
plan's posting limit, which produced a projection **below the visitor's current
income** — at 50 videos/day it showed Lite at $30,000 against a current $37,500.
That is both wrong and insulting: a creator already posting 50 a day does not
stop posting 10 of them because they bought Lite. The cap belongs on the
**uplift**, never on the income they already have.

For each sold tier `P`, given the visitor's answers:

```
minutesPerVideoToday = Σ all four legs                             (plan-free)
minutesSaved_P       = Σ PLAN_AUTOMATED_LEGS[P]      ← lite is ["post"] ONLY = 10 min

basePay              = answers.videosPerDay × 30 × basePayPerVideo
                       ↑ UNCAPPED, ALWAYS. A statement of fact about today.

videosAutomated_P    = min(answers.videosPerDay, PLAN_LIMITS[P].postsPerDay)
videosManual_P       = answers.videosPerDay − videosAutomated_P    ← still by hand
savedMinutes_P       = videosAutomated_P × 30 × minutesSaved_P
                       ↑ only the videos the plan actually posts save any time

uncappedExtra_P      = floor(savedMinutes_P / minutesPerVideoToday)   ← conservative divisor
postingHeadroom_P    = (PLAN_LIMITS[P].postsPerDay − videosAutomated_P) × 30
extraVideos_P        = min(uncappedExtra_P, postingHeadroom_P)        ← THE CAP
total_P              = basePay + extraVideos_P × basePayPerVideo
```

⚠️ **`minutesPerVideoToday === 0` must short-circuit** — Grok's catch, and a
real one. Every leg's `INPUT_LIMITS.min` is `0`, so all four at zero is a legal
answer, and `floor(0 / 0)` is `NaN`: every card would render `$NaN` and the
invariant below would be false. `computeEarningsFlow` already guards this
(`minutesPerVideoToday > 0 ? … : 0`); the per-plan model must too.
`minutesPerVideoToday === 0` ⇒ `extraVideos_P = 0`, no divide. Note this is
*not* the same as `film: 0` with the automated legs non-zero, which is a
perfectly sensible answer and must keep working.

**Invariant, and it must be a test:** `total_P >= basePay` and `total_P` is
finite, for every input in `INPUT_LIMITS` — including all-zero minutes, the
`videosPerDay` and `basePayPerVideo` extremes, and every combination of them.
The projection can be flat; it can never go down and it can never be `NaN`.

Two caps, both posting-derived — one on how many videos the plan will automate,
one on how many the reclaimed hours may buy — and `PLAN_AUTOMATED_LEGS` decides
how much each automated video actually saves.

#### Worked, at the defaults (5/day, $25, 10/10/15/10)

| | Lite | Pro | Max |
| --- | --- | --- | --- |
| posts/day allowed | 40 | 60 | 100 |
| videos automated | 5 | 5 | 5 |
| min saved / video | **10** (post only) | 35 | 35 |
| base pay (uncapped) | $3,750 | $3,750 | $3,750 |
| hours back / month | 25.0 | 87.5 | 87.5 |
| uncapped extra videos | 33 | 116 | 116 |
| posting headroom | 1,050 | 1,650 | 2,850 |
| **extra videos** | 33 | 116 | 116 |
| **extra income** | **$825** | **$2,900** | **$2,900** |
| **total** | **$4,575** | **$6,650** | **$6,650** |
| cap binds? | no | no | no |

At 5 a day the posting ceiling binds on nothing and Pro and Max produce the
identical number. The page must **say so** rather than manufacture a gap. Max's
card reads: *"Same as Pro at this volume."* — computed, with no number in it.

⚠️ **NO CROSSOVER THRESHOLD MAY APPEAR IN COPY.** Three drafts of this plan got
this wrong in three different ways and that is the argument for the rule:
*"above 60"* (reasoning from raw `postsPerDay` — wrong, reclaimed-time videos
eat the same headroom), then *"once you pass 33"* (wrong, 33 is where **Lite's**
headroom binds and where Pro and Max are still **equal** at 770 each). The real
figure at the default minutes is **34** — Pro binds to 780 while Max reaches 793
— and it moves the moment any leg's minutes change, which the visitor controls.
A hard-coded threshold is a number that is only true for one answer set.
**Compute the leader at the visitor's own volume and name it, or say they tie.**

⚠️ **"Leads" is decided NET of the subscription price, not gross.** Pro and Max
automate the identical legs; Max buys only `postsPerDay` 100 vs 60, and costs
**$200/month more**. At a low `basePayPerVideo` a gross comparison hands the
visitor Max for a $13/month gain against a $200/month price rise. So the leader
is `argmax(total_P − MONTHLY_LIST_PRICE[P])`, and when that delta is ≤ 0 for the
higher tier the page says the cheaper plan is the better buy. The headline
figure stays **gross** — it is what they'd earn — but the *recommendation* is
net, because that is the decision the visitor is actually making.

#### Worked, at a volume that clips (50/day — the `INPUT_LIMITS` maximum)

| | Lite | Pro | Max |
| --- | --- | --- | --- |
| videos automated | **40** (of 50) | 50 | 50 |
| videos left manual | **10** | 0 | 0 |
| base pay (uncapped) | $37,500 | $37,500 | $37,500 |
| hours back / month | 200 | 875 | 875 |
| uncapped extra videos | 266 | 1,166 | 1,166 |
| posting headroom | **0** | **300** | 1,500 |
| **extra videos** | **0** | **300** | **1,166** |
| **extra income** | **$0** | **$7,500** | **$29,150** |
| **total** | **$37,500** | **$45,000** | **$66,650** |
| cap binds? | **yes, hard** | **yes** | no |

Lite is flat, not down — the invariant holding. This is the ladder the ruling
was for, and the case §7.10 designs.

### The info-icon panel, verbatim

One `.overlay-shadow` popover on hover **and** on click/tap (both, because hover
does not exist on a phone), `role="dialog"` is wrong here — it is
`aria-describedby` content revealed by a `<button aria-expanded>`; Esc closes it.
Every figure interpolated from the same `result` object that produced the
headline, so no sentence can be true of a number the screen is not showing:

There is now **one panel per plan**, on the card, because after §5.5 there is
one number per plan. Every figure is interpolated from the same call that
produced the headline beside it, so no sentence can be true of a number the card
is not showing. The Pro panel, at the defaults:

> **How we got to $2,900 more on Pro**
>
> You make **5 videos a day**, so **150 a month** over the 30 days we model.
> At **$25** each, that is the **$3,750** you already earn — for **112.5 hours**
> of work, at **45 minutes** a video.
>
> Pro automates three of those four jobs: **editing (15 min)**, **posting
> (10 min)** and **ideating (10 min)** — **35 of your 45 minutes**. Filming
> stays yours. That is **87.5 hours** a month back.
>
> We value those hours at **your own pace today — 45 minutes a video, not the
> 10 Ripple leaves you.** That is **116 more videos**, or **$2,900**.
>
> **Pro posts up to 60 a day — 1,800 a month — and you'd be using 150, so
> nothing here is capped by the plan.**
>
> Auto-warm-up is included and saves you no time here, because almost nobody
> was doing it by hand. A rough estimate — you still need the campaigns to
> fill the hours.

The **fourth paragraph is the cap disclosure and it is mandatory** (owner:
the icon must explain *"how we got to that projected income"*, and after §5.5
the cap is part of how). It has three forms, and the component picks by state —
never omits:

| State | Sentence |
| --- | --- |
| cap does not bind | *"Pro posts up to 60 a day — 1,800 a month — and you'd be using 150, so nothing here is capped by the plan."* |
| headroom binds | *"Pro posts up to 60 a day. You'd already be using 50 of them, so the reclaimed hours can only buy **300** more videos, not the 1,166 you'd have time for."* |
| volume clipped | *"Lite posts **40** a day and you make **50**. We only counted the 40 it would actually publish, and it leaves no room to post anything the saved time buys."* |

The Lite panel additionally must say **which legs it does not automate**, because
that is why its number is smaller and hiding it would be the dishonest option:

> *Lite automates posting only — **10** of your 45 minutes. Editing and ideation
> stay with you. Pro takes those too.*

The last paragraph is not optional. The current component already ships both
caveats and removing them to make the number look better would make the number
a lie.

---

## 6. Motion

| Event | Duration | Curve | Notes |
| --- | --- | --- | --- |
| screen → screen | 200ms | `cubic-bezier(0.2,0,0,1)` | outgoing fades out (opacity only); incoming fades in + `translateY(8px → 0)`. Never both sliding — that reads as a carousel and doubles the perceived latency. |
| chip select | 120ms | same | border sharpen + `sel` tint |
| Next hover | 600ms | `cubic-bezier(0,0,0.2,1)` | the **echo** — the one-shot expanding square outline the system already owns. One-shot on intent, never a loop. |
| graphic redraw | 120ms | same | `stroke-dashoffset` / point interpolation |
| progress rail fill | 120ms | same | width transition |
| reveal number | 600ms | same | a single count-up to `monthlyBasePay` — the *today* figure, which is what the redesigned reveal (§4.5) actually headlines. ⚠️ The first draft counted to a `totalMonthlyEarnings` headline the cap ruling removed. **One-shot only.** |

Reduced motion: `--duration-state` is already forced to `0ms` under
`prefers-reduced-motion: reduce` in `app/globals.css` (~line 1503), and every
transition above is written against that token, never a literal. ⚠️ **But that
token's live value is `200ms`/`ease` — one value, not three.** The 120ms and
600ms rows above therefore need their own tokens (`--duration-fast`,
`--duration-echo`) defined next to it and zeroed by the same media query, or
they will silently render at 200ms and survive reduced-motion. Do not hard-code
them at the call site; that is exactly what the existing token comment forbids. Three things
need a **JS-level** branch as well, because a token cannot fix them:

1. the reveal count-up must render the **final value immediately**, not animate
   through it;
2. the graphic redraw must be an instant swap;
3. no `translateY` on the incoming screen — opacity swap only.

Use one `useReducedMotion()` read (framer-motion is already a dependency on this
page) and gate all three. Zero `animation-iteration-count: infinite` anywhere —
the design-language audit fails closed on it outside `RippleLoader`.

---

## 7. The hard problems, and the answers

### 7.1 Taking the viewport without scroll-jacking

**Answer: no JavaScript touches the scroll position. At all.**

The section is a normal-flow element whose stage is `min-h-[100svh]`. When the
visitor scrolls to it, it fills the screen because it is that tall — not because
anything intercepted a wheel event.

```html
<!-- app/globals.css, guarded by the media query below -->
<!-- html { scroll-snap-type: y proximity; }                                -->
<!-- scroll-snap-type MUST sit on the SCROLL CONTAINER. A <section> in normal -->
<!-- flow is not one, so putting it there does nothing at all.               -->

<section id="pricing">
  <div class="stage min-h-[100svh] [scroll-snap-align:start]"> …screens 1–7… </div>
  <div id="plans" class="min-h-[100svh] [scroll-snap-align:start]"> …trial card + 3 cards… </div>
</section>
```

- `scroll-snap-type: y proximity` goes on `html`, the page's scroll container —
  **proximity, never `mandatory`**. Proximity settles the stage to full-bleed
  when the visitor stops near it and does nothing at all when they scroll
  straight past. Mandatory is a trap and is forbidden here.
- **The snap is scoped by ALIGNMENT, not by container.** Only these two children
  carry `scroll-snap-align`, so no other section on the page snaps. ⚠️ The
  consequence a builder must know: `html` is now a snap container for the whole
  document, so any element that later gains a `scroll-snap-align` anywhere on
  this page will start snapping too. That trade is accepted; the alternative
  (making the section its own `overflow-y: auto` scroller) creates a nested
  scroll region, which is worse for keyboards, screen readers and iOS momentum.
- `scroll-snap-stop` stays at its default `normal`. `always` would force a stop
  at the stage and is a scroll-jack by another name.
- **Browser reality, corrected after review.** `proximity` is *discretionary in
  the spec* — Chromium, Firefox **and** WebKit may all decline to snap depending
  on distance, velocity and input device. Safari is not the special case; none
  of them guarantee it. **So the plan does not promise alignment.** What is
  guaranteed is `min-height: 100svh` — the stage is at least a viewport tall.
  What is best-effort is that its top edge lands flush. Nothing in the design,
  the copy or the tests may depend on the snap firing.
  ⚠️ If the owner requires *guaranteed* alignment, that is a different
  mechanic — a one-shot, user-interruptible `scrollIntoView` on entry — and it
  must be an explicit decision, not smuggled in. It is owner question O1.

- ⚠️ **THE FIXED NAV EATS THE TOP 56px, AND THE FIRST DRAFT MISSED IT.**
  `app/page.tsx` renders `<nav className="fixed top-0 inset-x-0 z-50 … h-14">`
  — 56px, always on top, `z-50`. A `100svh` stage whose own progress/X bar is
  also 56px puts that bar **underneath the nav**, so the step counter and the
  exit are invisible at the exact moment a snap succeeds. Two fixes, pick one
  and state it:
  1. the stage is `min-h-[calc(100svh-56px)]` with
     `scroll-margin-top: 56px` (so a snap or an anchor lands below the nav),
     and the section gets `scroll-padding-top: 56px`; **or**
  2. the nav hides while the stage is the active section.
  This plan takes **(1)** — it is CSS-only, it does not fight the nav's own
  scroll behaviour, and a disappearing nav removes the site's only escape route
  for someone who did not want the flow. The 56px is read from one shared
  constant, not typed twice.
- Snap is enabled only at `@media (min-width: 768px) and (min-height: 640px)`.
  On a phone, and on any short viewport, it is off — see §7.4.
- Advancing a question is a **button press**, never a scroll event. There is no
  `wheel`, `touchmove` or `keydown` listener that calls `preventDefault`.
- Consequences, all preserved for free: the back button, `Page Down`, `Home`,
  `End`, spacebar scrolling, browser find-in-page, screen-reader virtual cursor,
  and reader mode.

Rejected alternative: pinning the stage with a scroll-driven state machine
(`IntersectionObserver` + `body { overflow: hidden }`). It breaks keyboard
scrolling, strands a screen reader mid-document, and is exactly the trap the
brief names.

### 7.2 The X

`✕ Skip to pricing` — a real `<a href="#plans">`, styled as a ghost icon button,
`aria-label="Skip the questions and go to pricing"`, sitting top-right of the
stage bar on every screen 1–7.

- It navigates in-page to the plans block. It does **not** unmount anything, so
  a visitor who scrolls back up finds their answers where they left them.
- `Escape` anywhere in the stage does the same thing.
- It is the **first** focusable element in the stage's tab order after the
  progress readout, so a keyboard user meets the exit before the questions.
- It does **not** push a history entry — see §7.6.

### 7.3 What "release" means

There is nothing to release, because nothing was captured. Scrolling past the
stage is ordinary scrolling. That is the entire point of §7.1.

### 7.4 Mobile at 390px, with the keyboard up

The single most likely thing to be wrong. Rules:

- **`svh`, never `vh`** — `100vh` on iOS Safari is the *large* viewport, so a
  `100vh` stage is taller than the screen and the bottom `Next` button sits under
  the browser chrome. `min-h-[100svh]` is the small viewport and is correct.
- ⚠️ **BUT `svh` DOES NOT SOLVE THE KEYBOARD, AND THE FIRST DRAFT CLAIMED IT
  DID.** Since Chrome 108 on Android — and on iOS Safari — the on-screen
  keyboard shrinks only the **visual** viewport; the layout viewport and every
  viewport unit stay put. So a `100svh` stage does **not** shrink when the
  keyboard opens, `@media (min-height: …)` does **not** re-evaluate, and a
  `sticky` footer stays positioned against the layout viewport — i.e. behind the
  keyboard. The real mechanism is **`window.visualViewport`**:
  - subscribe to `visualViewport.resize` / `scroll`, write
    `--kb-inset: {innerHeight - visualViewport.height}px` onto the stage;
  - the stage's usable height becomes
    `calc(100svh - 56px - var(--kb-inset, 0px))`;
  - the question body is the scrollable region inside that height, so the field
    and the `Next` bar can never become mutually unreachable;
  - the graphic hides when `--kb-inset > 0`, which is the real signal — the
    `min-height: 640px` media query in the first draft never fires with a
    keyboard open and was the wrong trigger.
  - `visualViewport` is unsupported nowhere that matters, but guard it anyway:
    absent → `--kb-inset: 0px`, which is exactly today's behaviour.
- Layout at 390px is a single column: bar / eyebrow / question / hint / chips /
  bar. The graphic column is `hidden` below `md`.
- **Do not autofocus a text input on entering a screen on mobile.** It raises the
  keyboard immediately, eats ~45% of the viewport, and the visitor never sees the
  question they are answering. Focus moves to the screen heading instead (§7.5).
  Autofocus of the `other` field happens only when the visitor taps the `other`
  chip, which is an explicit request for the keyboard.
- Desktop (`pointer: fine`) may autofocus the first control, because there is no
  keyboard cost.
- The `Next` bar is `position: sticky; bottom: 0` with
  `padding-bottom: env(safe-area-inset-bottom)`. Sticky, not fixed: fixed
  elements and the iOS keyboard are a known fight.
- **`pattern` is ignored on `type="number"`** — the first draft paired them,
  which does nothing. Use `type="text" inputmode="numeric"` plus explicit
  parsing and the existing `INPUT_LIMITS` clamp; that also gets rid of the
  spinner arrows (a 12px tap target) without an `appearance: none` hack, and
  avoids `type="number"`'s empty-string-on-invalid behaviour, which would
  otherwise let a stray keystroke blank the field and silently clamp to `min`.
- ⚠️ **Every text input is ≥16px on mobile.** Below 16px, iOS Safari zooms the
  page on focus — which pushes `document.scrollingElement.scrollWidth` past 390
  and fails this section's own done-check on a real iPhone while passing in
  Playwright. The design system's `body` is 14px, so the `other` field is an
  explicit exception at 16px on small viewports.
- ⚠️ **`pointer: fine` is the wrong autofocus test.** An iPad with a trackpad
  reports `pointer: fine` and `hover: hover`, and focusing an input still raises
  the on-screen keyboard when no hardware keyboard is attached. **Simplest
  correct rule: never autofocus an input on any device.** Focus the fieldset
  (§7.5); the visitor opens the keyboard by tapping `other`, which is the only
  moment they have asked for it.
- Chips are ≥44×44px tap targets in a 2-column grid; four chips = two rows,
  which fits above the fold with the keyboard closed.
- Snap is off below `md` (§7.1) so momentum scrolling is never fought.
- Verification: a Playwright run at 390×844 covering screen 1, screen 5, the
  reveal and the plans block, asserting
  `document.scrollingElement.scrollWidth === 390` on each.
  ⚠️ **Playwright cannot render a real OS keyboard**, so it can only simulate
  the shrunken viewport (drive `visualViewport` by resizing). The keyboard case
  needs **one real-device pass on iOS Safari and one on Android Chrome** before
  this is called done. Saying "the screenshots passed" is not evidence about the
  keyboard.

### 7.5 Accessibility

- The stage is one `<form>` that never submits (`onSubmit → preventDefault`;
  Enter advances). No email field, ever (settled decision 4).
- Each screen is a `<fieldset>` whose `<legend>` carries the question. The
  visible heading **is** that legend, styled — there is no second element.
  ⚠️ The first draft put `aria-hidden` on the same `<h2 tabindex="-1">` that
  receives focus. That is invalid (`aria-hidden` on a focusable element is
  explicitly prohibited) and it focuses "nothing" for a screen reader. The
  question is never both hidden and focused.
- **Focus on advance:** move focus to the incoming screen's **`<fieldset>`**
  (`tabindex="-1"`, named by its own legend) and call
  `.focus({ preventScroll: true })`. Focusing the group announces the question
  and the controls' context in one move, and keeps everything in the
  accessibility tree. `preventScroll` matters — without it the browser scrolls
  the element into view. ⚠️ **WebKit does not reliably honour `preventScroll`**,
  so treat that scroll as possible rather than prevented: keep the stage aligned
  so that even when iOS Safari scrolls the focused fieldset into view, the
  destination is where the screen already was. Nothing may break if it happens.
- **Focus on Back:** same, to the previous screen's heading.
- **Progress announcement:** one `aria-live="polite"` region containing
  `Question 3 of 6` (and `Your result` on screen 7). It is the region, not the
  heading, that carries the count, so the count is announced without re-reading
  the question. The visible `03 / 06` rail is `aria-hidden`.
- The chips are **native `<input type="radio">`** styled as chips, inside the
  fieldset — not `role="radio"` on buttons. Native gets arrow-key roving,
  grouping, form semantics and forced-colors support for free, and the first
  draft's hand-rolled version got the keyboard contract wrong anyway: in a real
  radio group **arrow keys move focus AND select**, they do not merely move.
  `other` is the last radio in the same group, and checking it reveals a
  labelled numeric input immediately after it (`aria-controls` not needed —
  DOM adjacency plus a real `<label>` is enough).
- Selecting a chip must **not** auto-advance — auto-advance on selection is a
  screen-reader trap and steals the visitor's chance to change their mind.
- **Enter does not advance from every descendant.** Enter submits the form only
  from the radio group and the `Next` button; inside the `other` numeric field
  Enter commits the value and moves focus to `Next`, it does not skip a screen.
- The whole flow is completable keyboard-only: `Tab` reaches X → chips → other →
  Back → Next; `Enter` on Next advances; `Enter` anywhere in the form advances.
- Focus ring is the global `:focus-visible` `2px solid` accent at `offset: 2px`.
  On the `--loud` stage the ring uses `loud-link` `#7C96FF` (6.69:1 on the
  display fill) — Day's `accent` is 3.10:1 there and fails.
- Contrast on the stage: chalk `#E6E8EE` 14.95:1, muted `#A3AABF` 7.90:1,
  `#7C96FF` 6.69:1 — all from the spec's `loud` row, already measured.
- The info popover (§5) is a plain **disclosure**: a `<button aria-expanded>`
  with the panel as the next sibling. Not `role="note"`, not `aria-describedby`
  — expanding a described-by target announces nothing, which is the bug the
  first draft shipped. Requirements, all three from WCAG 1.4.13 and all three
  mandatory because the trigger is hover-capable:
  1. **dismissible** — Esc closes it without moving the pointer;
  2. **hoverable** — it stays open while the pointer is over the panel *or* the
     trigger, so a magnification user can travel to it;
  3. **persistent** — it stays until dismissed, focus leaves, or the value it
     describes changes. It opens on hover **and** on focus **and** on click, so
     keyboard and touch reach it by the same control.

### 7.6 State: refresh, back, skip

⚠️ Rewritten after the Codex review, which found six mutual inconsistencies in
the first draft. The rules below are the contract.

**Storage schema.** One `sessionStorage` key, `ripple.landing.flow.v1`, holding
a **versioned** object: `{ v: 1, step, answers, completed }`. On read: parse in
`try/catch`, then **validate** — a well-formed but stale or corrupt object (a
renamed leg, a string where a number belongs, a `v` that is not 1) is discarded,
not clamped. `INPUT_LIMITS` clamping is arithmetic protection; it is not schema
validation and must not be used as such. Discard → screen 1, defaults.

**Hydration.** Screen 1 renders server-side with `FLOW_DEFAULTS`. Restoration
happens in an effect after mount, never during the first client render — reading
`sessionStorage` during render is a hydration mismatch. The visible consequence
is one frame of screen 1 before a restored screen appears; that is accepted and
is why restoration also sets `completed` so the reveal does not re-animate.

| Event | Behaviour |
| --- | --- |
| Refresh mid-flow | Restores `step`, `answers` and `completed` from the validated key. |
| Refresh after completion | Returns to the reveal with the same numbers, and the cards keep the personalised badges (§7.9). |
| Browser Back | **The flow never pushes a history entry.** Back leaves the landing page — what Back on a landing page means. In-flow Back is the `← Back` button. |
| Both in-page anchors | The X (`#plans`) and `See what each plan gets you` (`#plans`) go through **one shared handler**: `preventDefault → history.replaceState → scrollIntoView`. The first draft gave the handler only to the X and then claimed "no JavaScript touches the scroll position", which contradicted itself twice. The honest statement is narrower and is the one that matters: **nothing listens to `wheel`, `touchmove` or `scroll` and nothing moves the page except a click the visitor made on a link.** |
| No-JS | Both anchors fall back to plain fragment navigation, which **does** create normal history entries. That is correct no-JS behaviour and is not a defect; it is stated so nobody "fixes" it. |
| Hash precedence | An explicit fragment **wins over stored state**: arriving at `#plans` shows the plans; arriving at `#pricing` starts at screen 1 and **clears** the stored key. Deep links are deliberate acts; silently resuming someone else's session from a shared link is the wrong default. No fragment → restore. |
| Skipping a question | Every screen is pre-filled from `FLOW_DEFAULTS`, so `Next` is always valid and "Next ×6" is a complete run. No separate Skip control — a second control doing what Next already does is noise. |
| Invalid / pasted input | Clamped to `INPUT_LIMITS`, and the field **echoes the clamped value on blur** so the visitor sees what was actually used. A pasted `1e9` cannot produce a headline. |
| Start over | Resets to `FLOW_DEFAULTS`, step 0, `completed: false`, **removes** the key, and reverts the cards to the generic ceilings. ⚠️ The write-on-change effect must not immediately re-create the key it just cleared: the reset sets a `skipNextPersist` ref, or the effect early-returns while state is deep-equal to the initial state. The first draft would have re-written it on the same tick. |

`sessionStorage`, not `localStorage`: a returning visitor next week should meet a
fresh flow, not a stale month from a job they no longer have.

### 7.7 No-JS and first paint

Screen 1 and the entire plans block render server-side. With JS off, the visitor
sees question 1 (inert) and can still scroll to every price. The flow is an
enhancement, not the only path to a price.

### 7.8 Bundle

No new dependency. `framer-motion` and `lucide-react` are already on this page.
The graphics are inline SVG. If the six graphics push the page weight, they move
behind a `dynamic()` import keyed to the current screen — but only if measured,
not pre-emptively.

### 7.9 The visitor who never opens the flow

They scroll past the stage and land on the plans block, which is unchanged and
always rendered: rails summary, billing toggle, trial card, three cards with
prices, bullets and `PlanEarningsBadge` showing the existing generic ceilings
($500 / $5,250 / $5,825 from `computePlanCeiling`). **No price and no earnings
claim is behind the flow.** Running the flow swaps those three badge numbers for
the visitor's own capped projections (§5.5) and nothing else on the card moves.

⚠️ The two models must not be presented as the same claim, because they are not:
the generic badge is *"up to, for a modelled creator serving 1/3/10 brands"*; the
personalised one is *"for you, at the volume you just told us"*. The badge label
changes with the state — `Make up to $5,250/mo` before, `You'd make $6,650/mo on
Pro` after — so a visitor never sees one number silently replaced by a different
number under the same words.

### 7.10 When the visitor's own answers exceed a plan's cap

The case most likely to be got wrong, and the one the owner ruling creates.
**A silently shrunken number reads as the product being weak.** The ceiling has
to be legible, and the next plan has to be the obvious answer.

Rules for a card where `clipped_P > 0` or the headroom binds:

1. **Never silently substitute the smaller number.** The card states the clip in
   its own line, in `--color-warning` (`#8A5A00` Day / `#E2C14B` Night, both text-safe), directly under the projection:
   *"Lite posts 40 a day. You said 50 — 10 a day wouldn't go out."*
2. **Name the plan that clears it.** One line, one link:
   *"Pro posts 60. Max posts 100."* — the ceiling becomes a reason to move up,
   which is what a ceiling is for.
3. **A plan that is clipped to zero uplift says so plainly** rather than showing
   `$0` with no explanation: at 50/day Lite yields **$0** extra because its
   posting headroom is 0. The card reads *"At 50 a day, Lite is already full —
   the time it saves you has nowhere to go."* Showing a bare `$0` beside a
   `$49/mo` price with no sentence is the version that looks broken.
4. **The clip never rewrites the visitor's own answer.** Screens 1–6 keep
   `50 videos a day`; the reveal keeps their plan-free facts. Only the per-plan
   projection is capped, and only where the cap is named.
5. **Order is not re-ranked.** Cards stay Lite / Pro / Max. Hiding or reordering
   a clipped plan would be deciding for the visitor.
6. `--color-warning` here is a **fact**, not an error: no danger crimson, no icon
   that reads as a failure. The visitor has not done anything wrong.

⚠️ **Rules 1–6 only covered the posting cap. Grok found three more ways a card
lands on a small or zero number, and reusing the "already full" sentence for any
of them would be a lie.** There is **one clip line per binding constraint**, and
the component picks by which one actually bound:

| Constraint | When | The line |
| --- | --- | --- |
| **posting cap** | `videosPerDay > postsPerDay_P` | *"Lite posts 40 a day. You said 50 — 10 a day would stay manual."* |
| **posting headroom** | `uncappedExtra_P > postingHeadroom_P` | *"Pro's 60 a day is full at 50 — there's room for 300 more, not the 1,166 you'd have time for."* |
| **missing leg** | `minutesSaved_P < minutesSaved_max` and nothing else bound | *"Lite automates posting only — 10 of your 45 minutes. Editing and ideating stay with you."* ⚠️ never *"already full"*: nothing is full, the plan simply does less. |
| **impossible day** | `videosPerDay × minutesPerVideoToday > 1440` | see §7.11 |

- **Both can bind at once.** `videosPerDay > postsPerDay_P` forces
  `postingHeadroom_P = 0`, so the cap and headroom states are simultaneously
  true. **Precedence: posting cap wins the line**, because it is the one the
  visitor can act on. It must be a stated precedence and not left to whichever
  `if` a builder writes first.
- **The missing-leg line is not conditional on a cap.** A Lite card can show a
  small number with `clipped_P === 0` purely because edit and ideate are not
  automated. That needs its own explanation or the number looks arbitrary.
- ⚠️ **When `edit` and `ideate` are answered `0`**, Lite, Pro and Max save the
  *same* minutes and the missing-leg line becomes **false**. Suppress it — the
  copy is generated from `minutesSaved_P`, never from the plan's name.
- **Max can be clipped too** (`videosPerDay > 100` is outside `INPUT_LIMITS`, so
  not reachable today — but the headroom **is** reachable). There is no fourth
  plan, so rule 2 has no target: the Max card says *"Max is our ceiling — 100 a
  day."* and stops. It must never invent a plan that does not exist.
- **Rule 2's link points at exactly one card** (`#plan-pro` / `#plan-max`), the
  cheapest plan that clears **that specific constraint**. On mobile the cards
  stack, so *"Pro posts 60. Max posts 100."* with no href is two suggestions and
  no action.

### 7.11 The impossible working day

⚠️ Grok's catch. The flow deliberately does **not** apply `WORKDAY_MINUTES`
(480) — the visitor states their own day and the model reflects it back, which
is right. But `INPUT_LIMITS` then permits answers that print a physically
impossible fact:

- `videosPerDay: 50` at the default 45 min ⇒ **37.5 hours a day**, and the
  reveal renders "1,125 hours of work" as a statement about them;
- every leg at `480` ⇒ 1,920 min a video ⇒ **1,600 hours a day**, and with
  `basePayPerVideo: 2000` a base pay of **$3,000,000/month**.

The owner ruled the cap is **posting**, not an 8-hour day, so the *arithmetic*
stays as it is. What must not happen is the page asserting the impossible day as
fact. Rule: when `videosPerDay × minutesPerVideoToday > 1440`, the reveal
**stops printing the hours figure** and says instead:
*"That's more than a day's worth of work per day — check your minutes?"* with the
answers left exactly as given and a link back to screen 3. The money figures are
still computed and shown; only the hours *claim* is withheld, and nothing is
silently rewritten.

---

## 7b. The second surface: the in-app upgrade path — OWNER REQUIREMENT

> Owner: *"Will people be told to upgrade in the nav bar and that links to a
> decision page? [if] the user hasnt entered info into the typeform before,
> trigger the typeform instead of the payment cards. If the user already has
> from the landing page just show the pricing cards with the results"*

This widens the feature materially: **the typeform is no longer only a landing
section.** It is also the gate on the in-app upgrade path.

```
nav "Upgrade"  →  /pricing/decide  →  answers on file? ──no──→ run the typeform
                                            │                        │
                                           yes                   on finish
                                            ↓                        ↓
                                    price cards, personalised ←──────┘
```

**The decision page already exists**: `app/pricing/decide/page.tsx`, and it
already renders the three plan cards and `PlanEarningsBadge`. This is a new
branch on an existing surface, not a new page. That is the cheap version and it
is the right one.

### 7b.1 Where answers live

Three storage tiers, because the visitor crosses an auth boundary in the middle:

| Who | Where | Key / shape |
| --- | --- | --- |
| Logged-out visitor, mid-flow | `sessionStorage` | `ripple.landing.flow.v1` — §7.6, unchanged |
| Logged-out visitor, **completed** | `localStorage` | `ripple.flow.answers.v1` = `{ v: 1, answers, answeredAt: ISO }` |
| Signed-in user | **server, on the account** | §7b.3 |

⚠️ **This reverses §7.6's "sessionStorage, not localStorage".** That ruling was
right when the flow was a landing-page toy and a stale month was worse than a
fresh start. It is wrong now: the whole point of this requirement is that a
visitor fills the form on a laptop on Monday and clicks Upgrade on Tuesday. The
split above keeps both properties — **in-progress** state stays session-scoped
(a half-finished flow should not haunt a new tab), **completed** answers persist.

### 7b.2 How answers reach the account

⚠️ **`localStorage` alone cannot satisfy this requirement and must not be
presented as if it does.** It is per-browser, per-device and per-profile. A
visitor who fills the form on a laptop and signs up on their phone has no local
answers on the phone; so does anyone who cleared site data, used a private
window, or switched browsers. `localStorage` is a **carrier**, not the store.

The hand-off, on first authenticated page load after signup or login:

1. Client reads `ripple.flow.answers.v1`.
2. If present, `POST /api/creator/earnings-profile` with the answers and their
   `answeredAt`. Idempotent — safe to retry, safe to fire on every login.
3. Server applies the conflict rule (§7b.4) and returns the winning record.
4. Client overwrites local with the winner, so the two agree from then on.

**No answers anywhere is a normal, common state, not an error.** The
laptop→phone visitor simply runs the typeform on the decision page. That is
exactly the branch the owner specified, so the fallback *is* the feature.

### 7b.3 ⚠️ This needs a schema change, and it is NOT pre-approved

There is nowhere to put six numbers per user today. `User` has no preferences
JSON worth reusing (`brandColors` and `marketplaceProfile` are unrelated
feature blobs). **Stating the ask precisely, and not building it:**

```prisma
model CreatorEarningsProfile {
  id              String   @id @default(cuid())
  userId          String   @unique
  user            User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  videosPerDay    Int
  basePayPerVideo Int
  minutesIdeate   Int
  minutesFilm     Int
  minutesEdit     Int
  minutesPost     Int
  answeredAt      DateTime
  updatedAt       DateTime @updatedAt
}
```

- **Why a model and not a JSON column:** six typed fields with real bounds
  (`INPUT_LIMITS`), read by a surface that prints money. A JSON blob gets no
  column types and no validation, and this is the one place a bad value becomes
  a wrong dollar figure on a page.
- **Why 1:1 and not history:** the product needs "their current answers". Nobody
  has asked for an answer log, so there isn't one (§7b.5 handles staleness with
  one timestamp).
- **Is this a money model? No — and the distinction matters.** It stores
  questionnaire answers. No price, no balance, no transaction, no entitlement;
  nothing in it can change what anyone is charged. It *feeds* a money-shaped
  **display**, which is why it is called out here rather than assumed.
- ⛔ **Not built, not migrated, not assumed approved.** The standing grant covers
  editing, batch idempotency, Discord and roadmap models. This is none of those.
  It is **owner question O10**.
- **If the answer is no**, the fallback that needs no schema: keep answers in
  `localStorage` only and accept that the decision page re-runs the typeform for
  anyone on a new device. That satisfies the owner's literal branch on most
  visits and costs nothing — it just cannot keep the promise across devices.

### 7b.4 When local and server disagree

`answeredAt` decides, newest wins — the visitor's most recent statement about
their own work is the true one.

| Case | Resolution |
| --- | --- |
| local only | Upload it. It becomes the server record. |
| server only | Use it. Write it down to local so the next visit is offline-clean. |
| both, server newer or equal | Server wins. Overwrite local. |
| both, local newer | Local wins — they just refilled it on this device. Upload. |
| both, equal `answeredAt`, different answers | Server wins. A tie is a clock artefact, and the server copy is the one another device already agreed with. |

Never merge field-by-field. Six numbers describing one working week are one
answer; a half-laptop, half-phone hybrid describes nobody.

### 7b.5 Stale answers

Answers age. Someone who answered six months ago has different rates now, and
showing that as current is the dishonest failure this whole plan keeps guarding
against.

- **Threshold: 90 days** (owner question O11 — it is a judgement, and it is the
  one number here nothing in the code implies).
- **Under 90 days:** show the cards with the personalised numbers, plus a quiet
  micro line — *"Based on the numbers you gave us on 12 Mar. Update them."* The
  link reruns the typeform pre-filled with their saved answers, so it is a quick
  correction and not a re-interrogation.
- **Over 90 days:** the numbers are **not** shown as current. The page leads
  with the typeform, pre-filled from the stale answers and captioned *"Still
  about right? These are from 12 Mar."* One `Next ×6` confirms them and stamps a
  new `answeredAt`. This is a re-consent, not a re-entry.
- **Never** silently show an old projection with today's date on it.

### 7b.6 What the nav prompt says

**It says `Upgrade`. No number.** Reasoning, and it follows directly from the
capping ruling:

- After §5.5 there is **no plan-free income figure**. Every honest number is
  per-plan. The nav cannot name a plan without picking one for the visitor.
- For a visitor with **no** answers the number does not exist at all, so half the
  audience would see a different nav from the other half — and the half with a
  number would be the half we have data on, which is backwards as an incentive.
- A number in a 56px global nav is also the single easiest place for a stale or
  uncapped figure to survive a later refactor, on every page in the product.

So the nav is a plain control and the number lives on the decision page, where
there is room to name the plan, show the cap, and put the info icon next to it.
If the owner wants a number in the nav, that is **owner question O12** — and the
only version that survives §5.5 is one that names its plan, e.g.
*"You're leaving $2,900/mo on the table with Pro"*, which does not fit a nav bar.

### 7b.7 What this adds to scope

Beyond §8's owned paths: `app/pricing/decide/page.tsx` (the branch), a new
`app/api/creator/earnings-profile/route.ts`, the nav component that renders the
Upgrade prompt, and — **only if O10 is approved** — one Prisma migration. The
typeform component itself must be extracted so both surfaces mount the same
thing; a second copy on the decision page is how the two flows drift.

---

## 8. What this touches, and the tests that must move with it

Owned paths for whoever builds this — **widened after the Codex review, which
was right that the first list could not build what the plan describes**:

- `components/pricing/EarningsFlow.tsx` — rewritten as the stage, and **extracted
  so both surfaces mount the same component** (§7b).
- new `components/pricing/flow/` — the screens and the six SVG graphics.
- `components/pricing/PlanEarningsBadge.tsx` — it renders the per-plan number,
  so it cannot stay outside the scope that changes what that number is.
- `app/page.tsx`, `<section id="pricing">` **only**.
- `app/pricing/decide/page.tsx` — the §7b branch.
- new `app/api/creator/earnings-profile/route.ts` — §7b.2. **Only if O8 passes.**
- the nav component carrying the Upgrade prompt (§7b.6).
- `app/globals.css` — the root snap rule and the two new motion tokens.
- **`lib/landing/earnings-flow.ts` — YES, and this is a change from the first
  draft.** It said the model must not be touched; that was wrong, because §5.5
  is a new pure function and the alternative is business arithmetic inside JSX,
  which the file's own header forbids. Add
  `computePersonalizedPlanProjection(input, plan): PlanProjection` beside
  `computePlanCeiling`. **Do not modify any existing exported function** —
  `computeEarningsFlow` and `computePlanCeiling` keep their current behaviour
  and their guards. Adding is in scope; editing is a discrepancy.

**State contract**, so the cards do not reach into the flow's internals: the
flow owns its answers and exposes `onComplete(result)` and `onReset()`. The
parent holds `completed` + `result` and passes the projection down. Restoring
from storage must also restore `completed`, or a refresh shows personalised
numbers with a flow that thinks it never ran.

⚠️ **Prisma is NOT in scope** unless O8 is answered yes, and even then it is one
additive model and one migration — see §7b.3.

Existing guards that will fail and must be **updated, never deleted**:

- `app/__tests__/landing-pricing-lite-tier.test.ts` →
  `"the flow comes first and the price comes after it"` pins the literal source
  order `<EarningsFlow />` → `"And what it costs"` → trial card →
  `md:grid-cols-3`. That order survives; the string anchors move. Its other
  assertion — no `PRICING` / `PlanEarningsBadge` / `vidsForPrice` / `formatPrice`
  before the flow — **must still hold**.
- ⚠️ **`components/pricing/__tests__/EarningsFlow.test.tsx` ALREADY EXISTS** and
  already contains a `NO PRICE, PLAN NAME OR PLAN COST BEFORE THE REVEAL` suite
  that reads the live `PRICING` record. The first draft claimed no such test
  existed and proposed writing one — that would have been a duplicate. **Extend
  this file**; do not add a second.
- `__tests__/design/typography-hierarchy.test.ts` — no caps at ≥14px, none on a
  control.
- `__tests__/design/palette-contrast.test.ts`, `radius-vocabulary-guard.test.ts`.
- `app/__tests__/landing-*.test.ts` (no marketplace, no AI feedback, no
  competitor comparison, no ultra tier, no "coming soon") — all still apply.
- ⚠️ `e2e/visual/design-language-audit.mjs` visits **only**
  `/review/harness/design-language`. It will never see this section, so it is
  **not** a guard for it. A landing-scoped visual check has to be added.

New tests worth their cost:

1. the three approved question sentences and four approved leg labels survive
   (derived copy asserted separately — §4.3);
2. screens 1–6 contain no Ripple price, plan name or the word "credits"
   (extend the existing suite);
3. **the pure per-plan model**: defaults, 33/day (Pro ties Max), 34/day (Pro
   binds), 50/day (Lite clipped), all-zero minutes (no `NaN`), and both
   `basePayPerVideo` extremes;
4. **the invariant**, property-style over the `INPUT_LIMITS` corners:
   `total_P >= basePay` and `Number.isFinite(total_P)`, always;
5. no `wheel` / `touchmove` / `scrollTo` / `scrollBy` listener and no
   `body { overflow: hidden }` in the flow source — the anti-scroll-jack guard;
6. `100vh` never appears in the stage source (`svh` only);
7. focus lands on the incoming fieldset and off-screen fieldsets are `inert`;
8. storage: restore, schema rejection of a corrupt payload, hash precedence, and
   Start-over not re-creating the key it cleared;
9. badges revert to the generic ceilings on Start over.

Gate before merge, per the project CLAUDE.md: forward-merge `origin/main` first,
then `NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit` and the full
`npx vitest run`. Plus the 390px screenshots from §7.4 in both themes.

---

## 8b. Known defects found while reading — NOT fixed here

Both are live on the real site today. **Neither is fixed by this task**:
`app/page.tsx`, `app/LandingClient.tsx`, `components/` and `lib/` are owned by
other agents right now (i18n and editing work), and touching them would collide.
Logged so they are not lost.

### D1 — "Four questions" is wrong. There are three.

- **File:** `app/page.tsx`, inside `<section id="pricing">` (~line 2511).
- **Exact string:** `Four questions about your videos, your pay and your hours. No sign-up, nothing to read first.`
- **Why it is wrong:** `STEPS` in `components/pricing/EarningsFlow.tsx` has
  **three** entries (`volume`, `pay`, `time`). The `time` step holds four
  inputs, so the page shows 3 questions / 6 fields. Four is neither.
- **Fix when the file is free:** `Three questions` (today's shape), or the count
  this plan lands on if the typeform ships first. It is one word.

### D2 — the live earnings reveal shows an UNCAPPED, plan-free projection

- **Files:** `lib/landing/earnings-flow.ts` (`computeEarningsFlow`) and
  `components/pricing/EarningsFlow.tsx` (the reveal branch).
- **What is wrong, two separate faults:**
  1. **No plan cap.** `computeEarningsFlow` applies no
     `PLAN_LIMITS[plan].postsPerDay` bound at all. `computePlanCeiling`, right
     below it in the same file, does — the flow simply does not use it. This is
     the exact thing the owner's ruling (§5.5) forbids.
  2. **It silently assumes Pro/Max automation.** It hard-codes `AUTOMATED_LEGS`
     = `edit, post, ideate` = 35 of 45 minutes. `PLAN_AUTOMATED_LEGS.lite` is
     `["post"]` — **10** minutes. So the reveal's number is a Pro number shown
     to everyone, with no plan named anywhere on the screen.
- **What a visitor sees today:** the reveal renders **$6,650 a month, all in**
  at the defaults, and roughly 300px below it the Lite card says **"Make up to
  $500+/mo"** and the Max card says **"$5,825+"**. The headline exceeds every
  plan's own published ceiling, including Max's. The two numbers come from the
  same file and contradict each other on the same screen.
- **Severity:** an earnings claim on a public marketing page that no plan can
  deliver. Higher than a copy typo.
- **Fix when the files are free:** it is the §5.5 model. Either this typeform
  ships and carries it, or `computeEarningsFlow` gains a plan argument and the
  reveal names the plan. Do not "fix" it by lowering the number without naming
  the plan — an unlabelled smaller number is the same defect, quieter.

---

## 9. Critiques

### 9.0 What was actually obtained — read this before trusting §9.3

| Reviewer | Ran? | What came back |
| --- | --- | --- |
| **Codex** (`gpt-5.6-sol`, `xhigh`, `--sandbox read-only`) | ✅ **yes** | 10 ranked findings + 9 owner questions, with file:line citations it read from the tree itself. **Not empty — this was a real review.** |
| **Grok** (`~/.grok/bin/grok`, effort high) | ✅ **yes, in two passes** | Pass A (earnings math): 10 findings + 3 owner questions. Pass B (interaction/a11y/state): 8 findings + 6 owner questions. |

⚠️ **Process notes, so the next person does not lose an hour.** Grok's headless
mode (`-p` / `--prompt-file`) answers from the **first turn only** — it does not
loop, so it cannot read files. Asking it to "read the plan at path X" returns a
sentence saying it is about to. Everything must be **inlined**. It also silently
truncates a large prompt and then reports the input as cut off: 84KB and 49KB
and 42KB all failed, ~12–15KB per pass worked. Hence two passes, split by topic.
Codex has no such limit and read the repo directly.

⚠️ Codex's cited line numbers drifted from this tree — another agent is editing
`app/page.tsx` live. **Every Codex code claim below was re-verified by hand
against the working tree**, and the verdicts say which survived.

⚠️ **Both reviewers saw the plan through §8b.** Neither saw §7b (the nav →
decision-page requirement, which arrived after they ran) and neither saw the
fixes their own reviews produced. §7b is therefore **unreviewed by either** and
is called out as such in §10.

### 9.1 Codex — what it said

Ten findings. The sharpest, in its order:

1. **The base arithmetic is right; the surrounding claims are not.** §5's worked
   example matches `computeEarningsFlow` exactly. But the reveal called 87.5
   hours and 116 videos "plan-free" when they assume Pro/Max automation (Lite is
   25 hrs / 33 videos); "Max earns its price above 60" is false; and at 50/day
   the capped model showed **Lite at $30,000 against a current $37,500** — a
   projection *below* the visitor's own income.
2. **The per-plan model cannot be built inside the declared scope** — it needs a
   pure model function and `PlanEarningsBadge`, neither of which was in the
   owned paths, and flow state is private to `EarningsFlow` while the cards live
   in `app/page.tsx`.
3. **Proximity snap guarantees nothing** in *any* engine, not just Safari — and
   the page's **fixed 56px `z-50` nav** covers the stage's own 56px bar when a
   snap succeeds.
4. **`svh` does not track the keyboard.** Since Chrome 108 (and on iOS) the
   keyboard shrinks only the *visual* viewport; a `100svh` stage does not shrink,
   height media queries do not fire, and a sticky footer sits behind the
   keyboard. `pattern` is ignored on `type="number"`. Playwright cannot render a
   real keyboard.
5. **`aria-hidden` on the focused heading is invalid** and focuses "nothing";
   the hand-rolled radio group's keyboard contract was wrong (arrows select).
6. **The popover was not an accessible disclosure** — `aria-describedby` does
   not announce on expand, and hover content must also be dismissible, hoverable
   and persistent.
7. **Seven mutually inconsistent state rules** — hydration flash, no schema
   validation, no hash precedence, "no JS touches scroll" vs `scrollIntoView`,
   the handler on only one of two anchors, and a write-effect that re-creates
   the key Start-over just cleared.
8. **Class and token names that do not exist**: `.dl-grid`/`.dl-shield` are
   harness-only (production: `.graticule`/`.shield`/`.surface-display`),
   `--color-warn` does not exist (`--color-warning` does), and `--loud` is
   `#02093a` live while the spec says `#0C1428`.
9. **"Verbatim" was overclaimed** — four hints, the four question screens and
   every chip preset are invented, not owner-approved.
10. **Stale sections**: the pricing "screen" cannot fit one viewport, the motion
    table still counted to a headline the redesign removed, and
    `EarningsFlow.test.tsx` already contains the pre-reveal price guard the plan
    said was missing.

**Owner questions Codex raised:** auto-align or not; nav over/under; full-bleed
width; what happens to the 10/day Lite cannot post; gross vs net vs
after-subscription; approve the hints and presets; resume vs restart on
`#pricing`; is landing dark mode in scope; may the pricing block span viewports.

### 9.2 Grok — what it said

**Pass A, the earnings math (10 findings).** The three that changed the plan:

1. **The revised cap is not the cap the owner's words describe.** By keeping
   `basePay` uncapped, Lite at 50/day projects $37,500 from 1,500 videos on a
   plan capped at 1,200 — the extra 10/day "smuggled through as still by hand".
   Grok's demand: pick one rule and say it in the copy, *"do not ship (b) with
   (a)'s words."*
2. **`minutesPerVideoToday = 0` is legal and yields `NaN`** — all four legs at
   `0` is inside `INPUT_LIMITS`, `floor(0/0)` is `NaN`, and the plan's own
   `total_P >= basePay` invariant is then false.
3. **"The crossover is 33" is wrong**, and the same paragraph both banned and
   hard-coded a threshold. At 33 Pro and Max are *equal* (770 each); Pro binds at
   **34** (780 vs 793); 33 is where *Lite* binds. Three different 33s.
4. **Naming a leader on gross recommends Max when Max is the worse buy** — Pro
   and Max automate identically, Max costs $200/mo more, and at a low
   `basePayPerVideo` Max wins by $13/mo.
5. **Legal inputs print impossible days**: 50/day × 45 min = a **37.5-hour day**
   asserted as fact; every leg at 480 gives a 1,600-hour day and, at
   `basePayPerVideo: 2000`, a $3,000,000 base.
6. **The info panel breaks its own rule** — it cites 1,166, a number the card is
   not showing; and at Lite 50/day its causal chain reads "200 hours back → 0
   more videos", the panel insulting its own number.

**Pass B, interaction (8 findings).** The three that changed the plan:

1. **`scroll-snap-type` on `html` alone is dead in Firefox** and on any page
   whose `body` has `overflow-x: hidden` — the root scroller is `body`.
2. **The stage is inside `w-[90vw] max-w-[1200px]`**, so "full viewport" was
   already false *horizontally* before snapping was discussed.
3. **Six fieldsets in one form, none `inert`** — a screen reader meets six
   legends and six radio groups, and the tab order is the intended one ×6. Plus:
   `<button>` defaults to `type="submit"`, so Enter on **Back** advances; and
   Escape is claimed by both the popover and the skip with no precedence.
4. Also: iOS zooms on inputs under 16px (breaking the plan's own 390px
   done-check on a real phone), and `pointer: fine` is true on a trackpad iPad
   that still raises a software keyboard.

**Owner questions Grok raised:** the ruling-vs-insult choice; what happens to the
old card ceilings; gross vs net for "leads"; nav over/under the stage; full-bleed
width; what Max says when Max is also over cap; when the badges switch; is
"dismiss the keyboard then tap Next" acceptable; workday vs posting cap wording.

### 9.3 Triage — one ranked list

Ranked by what it would cost to find later. **A = accepted and already folded
into this document. R = rejected, with the reason. O = owner decision.**

| # | Finding | From | Verdict |
| --- | --- | --- | --- |
| 1 | Capped model projected **below** current income at ≥45/day | Codex 1, Grok A1 | **A.** Reproduced: Lite at 50/day gave $30,000 vs $37,500 current. §5.5 rewritten — the cap moved onto the **uplift**, `basePay` is never capped, and `total_P >= basePay` is now a required test. Grok's rider accepted too: the Lite card must **say** the other 10/day stay manual, so the words match the model (§7.10). |
| 2 | `minutesPerVideoToday === 0` ⇒ `NaN` on every card | Grok A2 | **A.** Legal input, real crash. Guarded in §5.5; the existing `computeEarningsFlow` already does this, which is the proof it is real. |
| 3 | Fixed 56px `z-50` nav covers the stage bar and the X | Codex 3, Grok B3 | **A.** Verified: `fixed top-0 inset-x-0 z-50 … h-14`. §7.1 now specifies `calc(100svh - 56px)` + `scroll-margin-top` + `scroll-padding-top`, from one shared constant. |
| 4 | `svh` does not track the on-screen keyboard | Codex 4, Grok B2 | **A.** The first draft's central mobile claim was simply wrong. §7.4 rebuilt on `window.visualViewport` with a `--kb-inset` custom property; the graphic now hides on `--kb-inset > 0`, not on a height media query that never fires. |
| 5 | `aria-hidden` on the focused heading; fake radio group | Codex 5, Grok B1/B5 | **A.** Both. Focus moves to the `<fieldset>`, which stays in the accessibility tree; chips become **native `<input type="radio">`**. Native was the lazy answer all along — it gets roving focus, arrow-selects and forced-colors for free. |
| 6 | Six non-`inert` fieldsets; `type="submit"` default; Escape has two owners | Grok B5 | **A.** Grok-only, and the kind of thing that ships and then gets reported as "the form is weird with a screen reader". All three specified in §7.5. |
| 7 | Class/token names that do not exist (`--color-warn`, `.dl-grid`, `.dl-shield`) | Codex 8 | **A.** Verified by grep: `--color-warn` has **0** occurrences, `--color-warning` has 3; production classes are `.graticule` / `.shield` / `.surface-display`. Correction table added to §4.2. |
| 8 | `--loud` is `#02093a` live but `#0C1428` in the spec | Codex 8 | **A** as a finding, **O** as a fix. Verified. Every "on loud" contrast ratio quoted from the spec is therefore unverified against the colour that renders. Logged as **defect D3**; which of the two is correct is not mine to decide. |
| 9 | "Max earns its price above 60" / "above 33" — hard-coded threshold, wrong | Codex 1, Grok A3 | **A.** I got this wrong twice. Verified: Pro/Max tie at 33 (770), Pro binds at 34 (780 vs 793). Rule is now absolute — **no threshold in copy**, compute the leader live. |
| 10 | "Leads" on gross recommends the worse buy | Grok A4 | **A.** Pro and Max automate identically; Max is +$200/mo for `postsPerDay` alone. Recommendation is now `argmax(total_P − MONTHLY_LIST_PRICE[P])`; the headline stays gross. Grok-only and a genuine sales-integrity catch. |
| 11 | Legal inputs assert an impossible working day (37.5 h, 1,600 h) | Grok A5 | **A**, narrowly. §7.11: above 1,440 min/day the page **withholds the hours claim** and asks them to check their minutes. It does not silently rewrite the answer and it does not reinstate an 8-hour cap the owner declined. |
| 12 | Seven inconsistent state rules | Codex 7 | **A.** §7.6 fully rewritten: versioned+validated schema, `completed` flag, hash precedence, one shared anchor handler, the Start-over re-write bug, and the no-JS history fork stated rather than denied. |
| 13 | Info panel cites numbers the card is not showing; "200 hrs → 0 videos" | Grok A6 | **A.** Panel title is bound to the figure the card shows; cap sentence comes **before** the reinvestment sentence when the uplift is clipped; the missing-leg reason is suppressed when `minutesSaved_P` ties. |
| 14 | §7.10 only covered the posting cap | Grok B7 | **A.** Four constraints now, with a stated precedence, a "Max is our ceiling" terminal case, and one `href` per line. |
| 15 | The stage sits inside `w-[90vw] max-w-[1200px]` | Grok B4 | **A** as a finding, **O2** as a decision. Verified. "Full viewport" was false horizontally and nobody had noticed. The plan now specifies a `100vw` breakout — but it changes the desktop composition, so the owner sees it. |
| 16 | `scroll-snap-type` on `html` alone dies in Firefox / `overflow-x:hidden` | Grok B3 | **A.** One extra selector (`html, body`). Cheap, removes a whole failure class. |
| 17 | iOS zooms inputs < 16px, breaking the plan's own 390px check | Grok B2 | **A.** A done-check that passes in Playwright and fails on a real iPhone is worse than no check. |
| 18 | `pattern` ignored on `type="number"`; `type="number"` accepts `e`/`+`/`-` | Codex 4, Grok B2 | **A.** `type="text" inputmode="numeric"` + explicit parse + the existing clamp. |
| 19 | Popover was not an accessible disclosure | Codex 6 | **A.** Real disclosure, plus all three WCAG 1.4.13 behaviours (dismissible, hoverable, persistent), open on hover **and** focus **and** click. |
| 20 | Proximity snap guarantees nothing in any engine | Codex 3, Grok B3 | **A** as a correction to the *claim*, **R** as a call to abandon the mechanic. The plan no longer promises alignment — `min-height` is the guarantee, snap is a nicety, and no copy or test may depend on it. Replacing it with a scripted scroll is precisely the scroll-jack the brief forbids, so it does not happen by default — it is **O1**. |
| 21 | Scope is short: pure model fn, `PlanEarningsBadge`, flow-state contract | Codex 2 | **A.** §8 owned paths extended; the model function is named, and the flow exposes `onComplete(result)` / `onReset()` rather than the cards reaching into its state. |
| 22 | "Verbatim" overclaimed for hints, screens and chip presets | Codex 9 | **A.** §4.3 now separates approved copy from derived copy, and forbids a test titled "six verbatim questions". Presets are **O6** — they anchor answers, so they are a product decision. |
| 23 | Pricing "screen" cannot fit one viewport | Codex 10 | **A.** It is a scrollable terminal **block**, not a screen. Renamed throughout. |
| 24 | `EarningsFlow.test.tsx` already has the pre-reveal price guard | Codex 10 | **A.** Verified — the file exists and contains a `NO PRICE, PLAN NAME OR PLAN COST BEFORE THE REVEAL` suite. §8 now says **extend** it, not write it. Writing a duplicate would have been pure waste. |
| 25 | Old ceilings ($500/$5,250/$5,825) vs new personalised ($4,575/$6,650/$6,650) | Grok A2 | **A** in mechanism, **O5** in framing. §7.9 already swaps the badge *and its label*, so the two claims are never shown under the same words. Grok is right that both unlabelled would be a lie; that the badge is labelled is what makes it legal. |
| 26 | Landing page forces light mode, so "both themes" is impossible | Codex 10 | **R — not reproduced.** No `classList` theme forcing exists in `app/page.tsx` on this tree. Codex was reading a version another agent was mid-edit on. Both-theme verification stays. Re-check at build time. |
| 27 | Cite the design-language audit as this section's guard | Codex 8 | **A.** It only visits `/review/harness/design-language` and will never see the landing page. Citing it was false assurance; a landing-scoped check is now required. |
| 28 | Drop the `aria-live` progress region because focus wins the race | Grok B1 | **R, partially.** Grok is right that a live region and a focus move can race. But dropping the count entirely loses progress for screen-reader users, which the brief explicitly asks for. Taken instead: the count goes **into the fieldset's accessible name** ("Question 3 of 6: …"), which the focus move announces — one announcement, no race, nothing lost. This is Grok's own alternative, chosen over its primary. |
| 29 | Abandon the cap and just show one uncapped number | — | **R.** Nobody proposed it, and it is the tempting shortcut. It is the live defect D2 and the owner ruled against it. |

**Where the two disagreed, and who I sided with.**

- **The cap's semantics (Grok A1 vs the owner's literal words).** Grok says
  keeping `basePay` uncapped contradicts *"must not project income from more
  than N videos"*. Codex says capping it produces a number below the visitor's
  current income. **They are both right, and they are the same finding from
  opposite ends.** I sided with **Codex on the arithmetic** — a projection that
  goes *down* when you buy the product is indefensible — and with **Grok on the
  words**: the card must state that the surplus videos stay manual, so the page
  never implies Lite is publishing 50 a day. That is the only reading that is
  both non-insulting and non-lying. Surfaced as **O4** because it is the owner's
  ruling being interpreted.
- **Snap (Codex 3 "decide honestly" vs Grok B3 "keep proximity").** Sided with
  **Grok**: keep proximity, drop the promise. Codex's "authorize a one-shot
  scroll" is a real option but it is scroll-jacking by invitation, and the brief
  named that as the trap. It becomes O1 rather than a default.
- **Progress announcement (Grok B1 "drop the live region").** Sided against
  Grok's primary fix, for the reason in row 28.

**What neither reviewer caught**, found by re-verification: Codex's line numbers
were stale because `app/page.tsx` is being edited concurrently, and its
forced-light-mode claim (row 26) did not reproduce. A review is evidence, not a
verdict.

## 10. Genuinely open — for the owner

_(filled in below)_

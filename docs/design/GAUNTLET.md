## Good morning

The app is already running. Open this:

**http://localhost:3477**

Sign in with `e2e-test@example.com` and the password `TestPassword123!`.

Do not stop the dev server. It is part of what was left for you.

### Switching light and dark

Two ways.

1. In the app. Go to Settings, find the Appearance card, click the Theme switch.
2. By hand. Open the browser console and run `localStorage.setItem("theme","dark")`, then reload. Use `"light"` to go back. The setting adds or removes a `dark` class on the `html` tag, and everything follows from that class.

### Where to look first

Start with the two token pages. They show the whole visual language on one screen.

- `http://localhost:3477/review/harness/design-tokens` is every colour, size and spacing value.
- `http://localhost:3477/review/harness/design-primitives` is every button, badge, input and card.

Then look at the two surfaces that came out best.

- The scheduled post list at the bottom of a campaign page. Try `http://localhost:3477/campaigns/cmt0o777a0002s506flve1j9d`. Rows are 44px with hairline dividers. Thirteen posts fit without scrolling. This is denser than Linear's own list, which was the bar.
- The stat strip at the top of `http://localhost:3477/dashboard`. Six numbers, one row, thin dividers, no boxes.

### What is done

- One set of colour and spacing tokens. Light and dark both work on every page that was checked.
- Buttons, badges, inputs, cards and toggles all come from one place now.
- Lists got tighter across the app. The campaign post list is the best example.
- Loading uses the Ripple mark. The spinning circles are gone.
- Colour now means something. Blue is for actions. Green is for money that actually exists. A zero is grey.
- Short cards no longer stretch. Before tonight, a card holding one switch was blown up to 407px and looked broken. It is 140px now. Seven card rows were fixed this way.
- The light chart colours are fixed. This was the last gap the gauntlet named. In light mode three of the five series used to render as the same near-black line, because they had been darkened until they cleared a big contrast number against the card, and darkening a colour is how you take its hue away. The five series are now blue, teal, violet, amber and azure, all at roughly the same lightness, so hue is what tells them apart. You can see it on the campaign page under Engagement over time. The guard that let this through was rewritten too, so it now measures colour separation with lightness removed, and it goes red on the old values.
- The whole app got tighter, and one line did most of it. The base text size was
  set to grow with the window. On a normal laptop screen that made it 19.76px
  instead of 16px, so every size in the app was about a quarter too big. Small
  text was rendering at 17.3px. It is a flat 16px now. If the app looks denser
  than you remember, this is why.
- - The test suite passes. Type check passes. Both were run tonight, in full, and both came back clean.

### What is rough

- Some rows have a blank right half. The settings page has two: Auto editing, and Setup Guide. There are three cards in a two column row, so one card sits alone. It is empty space, not a broken card, but it is untidy.
- The dashboard holds about 1500px of empty chart frames. The test account has never posted, so there is nothing to draw. It fills in the moment a real creator posts. It looks bad right now.
- Six tiles sit in a four column grid on the dashboard. Two are left over on a second row.
- The Ripple orb in the bottom right corner overlaps the page content by about 8px. Moving it shifts every page, so it was left alone.
- `/analytics` and `/accounts` return 404. Those pages do not exist. That is a missing feature, not a design problem.
- The loose helper scripts are dealt with. They were hidden `.mjs` files sitting at the top of the folder. They are now committed under `e2e/visual/tools/` with a README, because every round needed them.
- The file holding a live login session, `e2e/visual/screenshots/redesign-slice/.storage-state.json`, is now in `.gitignore`, so git will not offer it up again.

### What was never reached

Be careful here. These parts were never judged by anyone.

- Hover, pressed and focus states. Not once, in any of the fourteen rounds. Nobody moved a mouse over a button and looked at what happened. This is the biggest hole.
- Phone width. 390px was only checked for things falling off the edge. Nobody asked whether it looks good.
- Every analytics panel and every earnings panel was seen empty. The test account has zero published posts. Nobody has seen these with real numbers in them.
- `/inspiration`, `/finances`, and the org and admin pages were never put through the gauntlet at all.

### The full trail

Everything below this section is the fourteen round record. Every verdict is in it, including the rounds where Linear won.

---

# The gauntlet: Ripple vs Linear

> Live trail. Every round: what changed, what the critic said, what is next.
> Read this first in the morning. It is the honest record, including the rounds
> where the reference still won.

## The bar

**linear.app itself**, captured as real pixels, not described. A critic that
reasons about CSS is not looking at anything.

```
/private/tmp/gauntlet-ref/linear-home-1440.png      full page
/private/tmp/gauntlet-ref/linear-plan-1440.png      full page
/private/tmp/gauntlet-ref/linear-pricing-1440.png   full page
```

What the reference actually does, read off the capture rather than the spec:

- Headline at ~64px, weight ~510. **Not bold.** Tracking visibly tight.
- The secondary CTA is a **link with an arrow**, not a button. One white pill in
  the nav is the only filled chrome above the fold.
- The hero is **real product UI** in a hairline-bordered frame. No illustration,
  no gradient, no glow.
- Nav is pure typography. No fills, no boxes, no active-state chrome.
- Enormous vertical breathing room before the headline, then dense product UI
  below it. The contrast between the two is the composition.

## The rules this loop runs by

1. The builder never judges its own work. Critics are separate agents with
   fresh context and never see the builder's reasoning.
2. The critic looks at **real pixels** — our screenshot beside Linear's — and
   answers one question: **does the reference still win?**
3. If it wins, the critic names the **single largest gap**, not a list.
4. No fixed round count. Stop on a plateau, not a counter.
5. One gap at a time.

## Order of play, and why

**The foundation is gauntleted first.** Tokens and type cascade into 654
components; a wrong value there is inherited everywhere and gets 100x more
expensive to fix after the surfaces are built.

Then per-surface, as each lands. Judging only at the end means every surface
carries the same systemic flaw.

## Rounds

| # | Piece | Verdict | Largest gap named | Closed? |
|---|---|---|---|---|
| 1 | Token foundation + primitives | **Reference still wins.** Dark close, light loses, primitives unjudgeable. | The light surface ladder inverts | mostly, see round 2 |
| 2 | Light ladder fix, both themes, 1440 + 390 | **Reference still wins, "by one decision now, not by a list of them."** | The accent is unmodified Tailwind blue, and dark primary fails WCAG AA | yes, round 3 |
| 3 | Accent chosen + last inverted rung | build only | — | — |
| 4 | Accent + primitive kit, FIRST judgement of the kit | **Reference still wins, "narrowly, and now on execution, not on thinking."** | The 8-colour chart ramp cannot produce 8 readable series | yes, round 5 |
| 5 | Four functional defects | build only | — | — |
| 6 | REAL PAGES: /, /pricing, /login, /register, /verify-email, chrome | **Reference wins clearly on `/`. Close to a draw on /pricing and the chrome.** | The landing headline system: bold weight, and the same serif device eight times | already fixed by a parallel agent, see round 7 |
| 7 | Auth canvas + landing cleanup | build only | — | — |
| 8 | SIGNED-IN SURFACES, 9 routes, both themes, 1440 + 390 | **Reference still wins, "but only on one axis now: what is allowed to have colour."** | The accent mapping is inverted: `--primary` is spent on toggles and nav states while primary ACTIONS use `--secondary` | yes, round 9 |
| 9 | Accent given back to actions | build only | — | — |
| 10 | Accent verification + plateau check, 4 routes, both themes | **Reference still wins, "but the margin is now one page, not the whole app."** | The campaign-detail post list is 154px bordered cards while the planner is already 50px hairline rows | yes, round 11 |
| 11 | List treatment propagated | build only | — | — |
| 12 | PLATEAU CHECK, 5 routes, both themes, scrolled | **Reference still wins "but only just, and only on one axis": whitespace discipline.** NOT plateaued. | Two-column card rows stretch the short card to the tall card's height | yes, round 13 verified |
| 13 | Final confirmation, 3 routes, both themes, scrolled and stitched | Stretch fix **landed and nothing regressed**. **NOT plateaued.** | In LIGHT mode three of five chart series render as the same near-black line | yes, round 14 |
| 14 | Light chart palette rebuilt, guard rewritten | build only | — | — |

### Round 13 detail — the same failure mode as round 1, on a different axis

**The stretch fix verified live**, grid classes read out of the DOM and heights
measured with `getBoundingClientRect`: Appearance 407 -> **140**, Earnings
breakdown 648 -> **135**, YouTube 280 -> **209**. Nothing clipped, nothing
collapsed below its content, both themes painting the right background.

Two rows are now ragged and the critic judged both the right trade: YouTube sits
71px shorter than Facebook because Facebook genuinely has more empty-state copy,
and Revenue Tracking's right column is empty below the Earnings card, which was
previously an over-tall empty bordered box. **Losing the border is an
improvement, not a regression.**

**The remaining gap, and why every guard missed it:**

```
light   --chart-1  #0a66ed  L* 46.6  C* 79.5  blue     reads blue
        --chart-2  #03343c  L* 19.2  C* 15.3  "teal"   reads BLACK
        --chart-3  #8046c9  L* 43.0  C* 77.9  violet   reads violet
        --chart-4  #5a3400  L* 25.7  C* 37.9  "amber"  reads BLACK
        --chart-5  #002357  L* 14.9  C* 36.7  "blue"   reads BLACK

dark    L* 55-73 across the set, every series a real colour
```

Round 5 measured these against the **background** and recorded 12.02:1, 9.73:1
and 13.60:1 in the comments beside them. **That is the wrong axis for a
categorical palette.** Those ratios were achieved precisely by making three
series nearly black. Round 5 also measured delta-E between neighbours and passed
at 26.6 minimum, but delta-E counts lightness, so three colours all sitting at
L* 15-26 can be far apart numerically and still every one of them reads as black
in a 2px stroke. `--chart-2` at C* 15.3 is functionally a dark grey.

**This is the same failure mode as round 1's inverted ladder: a correct
measurement on the wrong axis, passing a guard that was asking the wrong
question.**

**It was proved, not asserted.** The critic took the one chart on the page with
real data, swapped only its two stroke tokens to `--chart-2` and `--chart-4` as a
page-level style with no code touched, and captured both. Real tokens gave a pink
curve and a cyan baseline, both legible; the swapped tokens gave two black lines
indistinguishable from each other.

**Why no earlier round could have caught it:** the test account has zero
engagement data, so no filled multi-series chart existed to look at until
someone forced one.

**Where a creator hits it:** `/campaigns/[id]` "Engagement over time" assigns
exactly these five tokens to Views, Likes, Comments, Shares and Saved.

**A near-miss the critic checked and did NOT file:** the two dashboard selects
looked like light-grey pills on a dark card in the 1x capture. Re-shot at 2x and
with a tight 1x clip, both render dark with white text, correctly. It was a
downscaling artifact.

### Round 14 detail, the gap closed

The four-hue two-lightness-step structure could not be rescued in light. A light
series has to clear 3:1 on white, which caps it near L* 61.6, and the accent
pins the other end at L* 46.6. Teal only reaches about C* 30 inside that band,
so a teal PAIR had nothing but ~15 L* to separate it, which is why round 5 sent
the second step downward into black. Dark keeps its families only because its
band is 30 L* wide. Light now gets one hue per series.

```
light   --chart-1  #0a66ed  L* 46.6  C* 79.5  h 291  blue        the accent
        --chart-2  #0e8188  L* 49.0  C* 28.6  h 205  teal
        --chart-3  #a46bd3  L* 55.2  C* 61.8  h 313  violet
        --chart-4  #a76a0c  L* 50.2  C* 57.8  h  72  amber
        --chart-5  #038ecd  L* 55.9  C* 42.1  h 258  azure
        --chart-6  #039c69  L* 56.9  C* 50.2  h 160  emerald
        --chart-7  #c8389e  L* 49.0  C* 69.8  h 340  magenta
        --chart-8  #d66039  L* 55.0  C* 62.2  h  45  terracotta

        L* band 46.6 to 56.9, spread 10.3. Min C* 28.6. Min CIE76 dE 28.8.
        Min dE with LIGHTNESS REMOVED 28.4. Every series clears 3:1 on
        #ffffff, --surface and --background. Dark untouched.
```

**The guard was fixed, not just the values.** Three floors were added, scoped to
series 1 to 5, which is the set `/campaigns/[id]` actually draws: chroma at
least 25 C*, lightness spread at most 20 L*, and pairwise CIE76 dE with the
lightness term removed at least 25. Reverting `globals.css` to the shipped
values turns the first two red, which was checked by actually reverting them and
running the test. Dark satisfies all three already, at C* 30.7, spread 18.1 and
32.1. Nothing existing was weakened.

**Proved the way it was disproved.** The five tokens were forced as 2px strokes
onto the real light-mode Engagement over time chart and the capture was looked
at: five distinct colours, no blacks. The rig is
`e2e/visual/tools/forcechart.mjs`.

### Round 12 detail — the plateau check says not yet

**Verdict:** *"At row level Ripple has caught up... Where Linear still wins is
whitespace discipline. Linear never ships a panel that is mostly empty. Ripple
ships two."*

All three of round 11's claims independently verified: 13 rows at 44px in one
container with no pagination (**denser than the reference's 56px**), four
campaign tiles now sharing one shell, and the two planner states readable apart
by shape in both themes.

**The gap, measured in both themes:**

```
/settings          Appearance          407px card, 123px content, 284px blank (70%)
/campaigns/[id]    Earnings breakdown  648px card, 117px content, 531px blank (82%)
```

One line causes it: `grid grid-cols-1 gap-4 md:grid-cols-2` with the default
`align-items: stretch`. The Password card is genuinely 407px, so it drags
Appearance to match.

**Why it is not cosmetic:** *"Appearance holds one toggle row and will never hold
more. Every user, forever, sees a 407px card that is 70% empty. It reads as
content that failed to load, the one thing a quiet interface must never do."*
Earnings breakdown will fill for a creator with posts; Appearance never will.

**A correction to an earlier framing of mine.** I had been calling `/editing`
"the most reference-like surface" and telling builders to converge on it. Round
12: it is now the **least dense** surface, and that is correct, because it is a
three-item decision surface. *"The rest of the app did not converge on
`/editing`. It converged on Linear, and passed `/editing` on density."* Leave
`/editing` alone.

**Genuinely good, read before touching anything:** the campaign Scheduled Posts
list is the best list in the product, 44px rows, hairline separators, 13 of 13
visible - **do not add padding to it**. The dashboard stat strip, six metrics
hairline-divided in one ~80px row, is the reference language correctly applied.
The planner has one focal action per row and nothing competing. Dark is real:
class on `<html>`, real token swap, no borrowed light values, `overflowX = false`
on all five routes.

**Near-misses round 12 deliberately did NOT file**, so no later round
re-litigates them: the dashboard reserving ~1500px of chart shells for zero data
(disappears the moment a creator posts), six tiles in a four-column grid leaving
two orphans, 155px stat tiles being loose against Linear's rows, and the planner
underlining the date on all 18 rows. All cosmetic.

### Round 11 build

**Campaign post list: 154px -> 45px pitch. All 13 posts on ONE 900px screen.
Pagination removed entirely** (page size 5 -> 25). One `rounded-xl border`
container with `divide-y`, matching the planner's `[28px][name][status][date]`
grid.

It **matched** the planner rather than reusing its component, and explained why:
`PostPlannerTable`'s `Row` is unexported and welded to dnd-kit (`useSortable`
needs a `SortableContext` ancestor) plus five mutation callbacks the campaign
page has neither handlers nor permission for.

**The fourth stat tile is a peer now.** The period toggle shared the label's line
and wrapped in a 174px cell, which was the actual cause. Moved to its own line;
all four tiles now measure identically: icon@26, label@17, value@34, height 116.

**One reported defect was not a defect.** The "sidebar avatar 1px from the name"
is the **Next.js dev-tools indicator** - a 36px circle in the `nextjs-portal`
shadow root painted over the avatar. The real element has a **10px gap**. It does
not ship. A round would have been wasted chasing it.

**Editing vs Filming separated by SHAPE, not a second hue.** Editing gains a 1px
`--link` outline, Filming stays a flat wash. `outline` rather than `border` or
`ring`, so there is no layout shift and no clash with the row's
`ring-transparent`. The two inline actions moved inline with the status chip
instead of stacking under it: 78px -> 58px and 60px -> 58px.

**Gate fully green:** 2243 files, 28,632 passed, 0 failed, no flakes hit.

### Round 10 detail — the accent is fixed, measured not guessed

Saturated blue fills counted in the DOM (alpha >= 0.8, >= 6px, in viewport),
identical in both themes:

```
/settings         0 filled blue   CORRECT, a settings page has no focal action
/dashboard        1               "Create a campaign"
planner           8 dots, 0 buttons   CORRECT, 6x6px campaign dots are the
                                      reference's own idiom
/campaigns        1               "New Campaign", peer is a white button
/campaigns/[id]   0 buttons       the one blue swatch is the campaign colour,
                                  i.e. data
```

**Status tracks value, and better than asked.** On campaign detail the icon chip
fills only when the value is non-zero: `Scheduled 13` filled, `Published 0` and
`Failed 0` empty. **Peers look like peers** - the four Connect buttons are
pixel-identical, and the range control is one white pill on a grey track with no
blue at all. **The inversion is fixed. Do not revisit it.**

### The named gap, and a correction to my own brief

**MY DEFERRED GAP WAS STALE.** I had been carrying "planner rows are 78px pitch,
each its own bordered card" as the thing to fix later. Measured now:

```
planner              49-50px pitch, hairline dividers inside ONE outer border
reference            ~56px
campaign post list   154px, each row its OWN rounded bordered card + 12px gap
```

**The planner already beats the reference on density.** The gap moved to
`/campaigns/[id]`, which still builds its post list the exact way the planner
just stopped doing. Five posts fill a 900px viewport. Thirteen posts paginate
across **three pages** that the planner would fit on one screen with room left.
Each card is roughly 90% dead air.

*"This is not a taste call. It is the same defect the planner was cured of,
sitting one click away, and the cure is already written."*

Second-order on the same page: the fourth stat tile (`Earnings (This month)`) is
structurally a different component from its three siblings - right-aligned label
instead of left, a segmented control where the value should sit, the icon at a
different vertical position.

**Genuinely good, do not undo:** the planner list is now the house style and
should be propagated, not touched. The dashboard stat strip (one bordered
container, vertical hairline dividers, muted icons) is textbook. Value-driven
icon fills. Dark mode holds across all four routes with nothing reading
backwards. And **zero blue on settings** - resisting the urge to put a blue
button there was the right instinct.

### Round 9 build — and one decision that argued back

**Focal action chosen per view, deliberately:**

- **`/settings`** -> the billing action. Every panel's Save is disabled until its
  form is dirty, and disabled already paints a flat neutral plate, so at rest
  there is exactly one blue; the moment you edit a panel, THAT panel's Save
  becomes the one blue. Proven with a dirty-state capture.
- **`/dashboard`** -> "Create a campaign", which was a grey plate. `Refresh
  Views` was primary and is now ghost, because it is maintenance.
- **The planner -> NO page-level filled blue, on purpose.** The builder pushed
  back on the brief here and was right: *"A list you are reviewing has no single
  focal action; manufacturing one would have been a lie."* The tab lost its solid
  fill and took `/editing`'s idiom (neutral plate, accent on the label only), and
  "Approve video" (green) and "Review the edit" (amber) became one identical
  neutral plate.

**Zero-value status tiles fixed at the root.** Each tile still declares the tone
it wears when it has something to report, but a `hasValue` check decides whether
it gets to wear it. Published 0 and Failed 0 are neutral; Scheduled 13 keeps its
blue. **A campaign earns red only when it has failures.** On the same page the
four peer Connect buttons became one neutral hairline button (were blue, blue,
grey, red) and platform brand colour moved to the glyph alone: **seven hues down
to three.** The "You did nothing wrong" notice lost its red rule.

**The sidebar Analytics item was a LABEL problem, not a link problem.** The link
was honest, `/dashboard` really is that account's overview and the icon was
already `LayoutDashboard`. Promising "Analytics" for a route that does not exist
was the dishonest half. Renamed to "Dashboard", with three unit assertions and a
harness locator following it.

**16 captures at 1440 and 390, dark and light, all read. `overflowX = false` on
all 16**, so 390 did not regress.

### Round 8 detail — first judgement of the product itself

**Structure has largely closed the gap.** One hairline token does **97 of the
102 borders** on the densest page. `tabular-nums` on every headline number.
**Zero horizontal overflow on all 9 routes at 390.** Theme seeded before paint,
no flash.

**Colour has not.** *"Linear's plan screen spends colour on exactly one thing:
the value of a status. Our surfaces spend it on containers."*

The named gap, measured:

```
/settings   "Save" x2, "Update password", "Manage Subscription"
            dark  #161718 on card #0f1011      = --secondary
            light #ffffff on card #f8f9fa      = 1.05:1 surface delta
            defined only by a hairline, so it READS AS DISABLED
            meanwhile 3 preference toggles are solid --primary #0a66ed
```

The brightest object on the page is a toggle that is already on, and the four
things you came to press are the least visible surfaces in their own panels.
The same inversion repeats on `/dashboard` (blue on eyebrows and heatmap legend
swatches, neutral on "Create a campaign") and on the planner (solid blue on the
Planner TAB, a nav state, while "Approve video" and "Review the edit" are green
and amber tints).

**Status colour marks the LABEL, not the STATE.** On `/campaigns/[id]` the
"Failed" tile is `rgba(248,113,113,.1)` with a red glyph while its value is
**0**, and "Published" is green while that value is **also 0**. A healthy
campaign therefore shows a red badge, and red stops meaning anything.

**Density reads LOOSE, not cramped** - the opposite of what we feared when
choosing compact. Planner rows are 70px of content plus an 8px gap = **78px
pitch**, each row its own bordered rounded card. The reference is ~56px, one
frame, a 1px hairline between rows, no gap. Scanning 18 rows means crossing 18
card borders instead of 17 hairlines. Empty dashboard panels are 390-450px tall
to hold one sentence.

**Two routes do not exist.** `/analytics` and `/accounts` both 404, and the
sidebar item labelled "Analytics" points at `/dashboard`. Product gap, not
design, but the sidebar link is a real bug.

**Genuinely good, do not undo:** the single divider weight; `tabular-nums`
everywhere; 390 as a real target rather than an afterthought; quiet status chips
at 5.86:1 dark / 4.93:1 light; specific calm empty-state copy ("Views land here
once a campaign of yours has published posts"); correct theme handling. And
**`/editing` is the best surface in the product and is already reference-grade**
- monospace uppercase status labels with a small square glyph, one amber left
rule on only the row that needs you, one tinted action block. **Copy that page's
discipline outward.**

### Round 7 build — and a lesson about parallel agents

**The auth white slab is fixed, and it was the only severe live bug.**
`ThemeProvider` adds the `dark` class inside a `useEffect`, which runs AFTER the
canvas mounts, so the canvas sampled `--surface` once, got light `#f8f9fa`, and
never read again. Fixed with a `MutationObserver` on the `<html>` class list
that re-reads `--surface` and `--color-primary`, covering both the animated path
and the `prefers-reduced-motion` path. The misleading comment that dismissed
this as a toggle problem was rewritten. Verified on clean loads with the theme
set BEFORE navigating: 1440 body `rgb(8,9,10)`, and at 390 the white wordmark
now reads on a dark navy band.

**MOST OF ROUND 6's CRITIQUE WAS ALREADY STALE.** A parallel agent had rewritten
`app/page.tsx` between the critic's capture and the builder's arrival. On
inspection: headlines were already weight 500, there were ZERO serif italic
words to remove, eyebrows were already neutral grey with no hues, stat chips
were plain typography, only one pricing plan carried a badge and it was a tinted
outline rather than a filled blue. The "Earnings Over Time" chart, the 390 hero
overlap and the carousel **no longer exist on that page at all**.

**My own standing ruling was stale too.** I had recorded "`/` is light-only ON
PURPOSE, do not fix it". That forced light mode had since been deliberately
removed, and `/` now renders correctly in dark. A ruling written from one
snapshot outlived the snapshot.

**This is the real cost of running builders and critics in parallel on one
tree:** a critic judges a moment, and by the time a builder arrives the moment
has passed. Nothing was broken by it, but roughly half of round 6's findings
were spent on work already done.

**Logo plates: fixed, and it was FOUR not two.** `turbo ai` and `bloom` carry
dark plates, `ape` and `Methods` white ones; the strip's `grayscale dark:invert`
then flips each plate rather than removing it, which is why only two looked
wrong in dark. The builder keyed the plates out of the source webps with alpha
feathering (a hard key left a halo), flipped the dark-plate marks to one
polarity, and re-cropped each so `object-contain` sizes them alike.

**Gate: fully green.** 2243 files, 28,632 tests passed, no `Errors` line.

### Round 6 detail — first judgement of real pages

**Verdict, verbatim:** *"The accent is not a flashlight any more. It is room
lighting."*

Above the fold Linear has ONE filled thing, a white pill in the nav. Our `/`
fold has a dark nav pill, a second dark pill in the hero, a blue italic serif
word, and a full-bleed animated blue constellation whose lines run through the
sub-headline text. Down the page: eyebrow chips in FOUR hues, six stat chips in
six colours, three-across card rows, and a pricing band where **two of three
plans wear a filled blue badge**, so neither reads as recommended. `/pricing`
shows five saturated blue fills in one screen; Linear's has one filled button
and ghosts the rest.

**The named gap: `app/page.tsx`, the section headline system.** Eight bands, all
the same device: bold sans plus one blue italic serif word.

- **Weight.** Ours renders ~700-800. Linear's headline is large but NOT bold,
  which is the single most copyable thing in the reference, and we did the
  opposite. Drop landing headlines to 500, keep the size.
- **Repetition.** Used once the serif word is a signature; used eight times it
  is a tic, and it makes every band shout at one volume. That is WHY the page
  reads flat despite plenty of white space. Keep it in the hero and the closing
  CTA, delete the other six. The same edit kills the rainbow chips, which exist
  only to give each band an identity the headline should carry.

**A false defect the critic caught itself making:** `/` looks identical in dark
because `app/page.tsx:1374` calls `setTheme("light")` on mount and restores on
unmount. The landing page is light-only ON PURPOSE, as Linear's is dark-only.
Not a bug.

**Four more defects, the first more severe than the named gap:**

1. **`components/auth/RippleField.tsx:53` paints a white slab over 67% of the
   auth viewport in dark.** It reads `--surface` once at mount, before
   ThemeProvider puts `dark` on `<html>`, so it paints `#f8f9fa` and never
   repaints. Proof: resize by 1px and it renders correctly, revealing a genuinely
   excellent navy pixel-ripple underneath. At 390 the band is 96px and the white
   `Ripple` wordmark sits on it, invisible. The file's own comment predicted this
   and waved it off.
2. Landing "Earnings Over Time" chart **draws 22% of its plot**; both series stop
   near Dec while the axis runs to Apr. Still broken after a 4s settle.
3. **390 hero product shot has overlapping text** - the desktop dashboard is
   scaled, not re-laid-out. `156` collides with `Earnings`, `$2,840` with the
   `Failed` icon.
4. Two logos in the creator strip carry their own grey plates while six are
   transparent.

**Genuinely good:** the **app chrome is done** - sidebar is pure typography, no
boxes or pills, active item a thin blue bar plus blue text, receding exactly as
asked in both themes and widths. The **closing CTA band** is the one band that
matches the reference and is the template for the rest. `/pricing` is fully on
the token system and correct in dark. **No horizontal scroll on any route at
390.**

**A product gap, not a design gap:** `/pricing` is the in-app plan picker with
no nav, no footer, and a `< Settings` back link that means nothing to a
logged-out visitor. It shows 2 tiers while the landing band shows 3.

### Round 5 build — and two root causes the critic had wrong

**Charts: four hues, two steps each.** Floor is 3.97:1 light / 4.41:1 dark
against each theme's own grounds. Crucially it also measured **CIE76 delta-E**,
because a luminance ratio cannot see hue: closest pair in the whole set is 26.6
light / 27.2 dark, and no adjacent pair is under 43. Interleaved order kept,
`--chart-1` is still the accent.

**The guard that let the failure through has been rewritten.** The old test
asserted 1.4:1 against WHITE for both themes: it measured dark series on a
canvas they never appear on, at a threshold far below the floor that made
`--chart-8` invisible. It now asserts 3:1 on each theme's own grounds, pairwise
delta-E of at least 25, and that disabled is darker than enabled.

**The table premise in my brief was WRONG.** I said the Dense panel handled
overflow correctly, copy it. The builder checked: *"The Dense panel does nothing
special. It just has two columns, so it never overflows."* It fixed the shared
`table.tsx` wrapper instead, so every table benefits: two `local` gradients that
scroll with the content masking two `scroll` shadows, so a fade appears only on
a side that really has more table and vanishes at the ends.

**Disabled: it fixed the rule, not the token.** `--surface-3` is CORRECT as-is,
because hover should advance, which means darkening in light and lightening in
dark. Disabled was simply borrowing the wrong token. New `--field-disabled-bg`,
darker than the input plate in both themes.

**The keyboard trap was not Radix.** Round 4 blamed the always-open dropdown.
The dropdown was innocent. It was **sonner's Toaster**, which restores focus into
its own list on blur, with its viewport fixed at page level over the alert rows.
Now `inert` and scoped to its section. Measured after: focus leaves in 3 presses
and continues through the page. Overlap audit: 0 overlaps, 0 off-viewport at
1440 and 390, both themes.

### Round 4 detail

**Verdict, verbatim:** *"The system is right. Greyscale plus one blue. Hairlines
instead of shadows. Weight capped at 590. A surface ladder that climbs. This is
the same grammar Linear uses, and the artifact speaks it correctly. What Linear
still has that this does not is finish."*

**Two things the critic expected to fail, and PROVED pass:**

- **Focus rings are complete.** 11 primitive types, both themes, all on the one
  accent. Two deliberate idioms: controls get a detached halo, fields get a blue
  edge. That split is correct and must not be "unified".
- **Touch targets are genuinely handled.** Measured by `elementFromPoint`, not
  bounding box: checkbox 16px visual / **45px hit**, radio 45, switch 46, button
  50. A naive audit reports "90 of 96 targets under 44px" and is WRONG. Do not
  "fix" the 16px checkboxes by enlarging them.

**Method warning for later rounds:** the focus ring is transitioned. Reading
`getComputedStyle().boxShadow` immediately after Tab returns transparent layers
and looks like no ring. Wait ~400ms or screenshot. The critic nearly filed a
false defect on this and caught itself.

**The largest gap: eight series, one hue, does not work.**

```
--chart-8  #a2c5ff   1.75:1 vs white   invisible on a white card
--chart-6  #83b2fe   2.15:1 vs white   nearly so
closest pair 6/8     1.23:1 light, 1.19:1 dark
four pairs under 1.35:1
```

One hue yields about five usable lightness steps above the 3:1 floor. Eight is
not reachable. The set reads as roughly four series, not eight.

**And the reference does not follow this rule.** Linear's own scatter plot uses
two clearly different hues, blue and red-orange. The build adopted a discipline
stricter than the thing it is measured against and paid legibility for it.

**Three more functional defects, not cosmetic:**

1. **The table loses a whole column at 390, silently.** Wrapper 308px, table
   463px. The VIEWS column sits entirely outside the visible area and STATUS is
   sliced mid-badge. It scrolls, but with no fade, no shadow, no sticky column,
   and macOS hides overlay scrollbars, so nothing tells a user the data exists.
   The Dense-panel table on the same page handles this correctly; the main one
   does not.
2. **In dark, a disabled field is ~3.8x BRIGHTER than an enabled one.** Disabled
   uses `--surface-3`, the interaction tint. In light that tint darkens so
   disabled recedes; in dark it lightens so disabled advances and becomes the
   loudest field in the row. One token, opposite meanings.
3. **The floating-overlays section traps keyboard focus.** An always-open Radix
   menu captures Tab; 60 consecutive presses never escape it. Keyboard
   navigation is dead on that page until it closes. Harness composition rather
   than component quality, but it is what renders.

Also: light alert plates out-shout the accent, breaking the kit's own flashlight
rule. In dark the same alerts are restrained, so the light values are wrong, not
the idea.

**Seams, minor:** `sm 32` and `compact 32` are the same value under two names;
Ghost and Secondary are near-indistinguishable at 1440; three different "current"
idioms across tabs, pagination and the command palette.

**Genuinely good, do not undo:** the accent reads as chosen; `--link` being
theme-tuned while `--primary` stays fixed is the right instinct; the flashlight
rule holds in every composed example; the ladder climbs with the tint separate
and **no reversal remains**; the 44px hit-area technique; the focus rings; the
empty/loading/error trio, called "the most Linear-like moment on either page";
and the dark theme overall, which is close to finished. The sheet in dark is the
best-looking screen in either page.

**The critic explicitly says this has NOT plateaued.** Three functional defects
justify one more focused round that fixes those values and nothing else.

### Round 3 build

**The accent is now `#0A66ED`, chosen rather than inherited.** One value in BOTH
themes; the 600/500 swap that caused the AA failure is gone.

Candidates measured (white label / on dark `#08090A` / on light `#F1F2F4`):

```
#2563EB  blue-600   5.17  3.86  4.61   works, but a framework default
#3B82F6  blue-500   3.68  5.42  3.28   FAILED AA, the shipped bug
#1D4ED8  blue-700   6.70  2.97  5.98   dies on the dark canvas
#036AE4             5.02  3.97  4.48   good, a touch flat
#0D61FF             5.03  3.96  4.49   too electric
#026DEA             4.80  4.15  4.28   only 0.30 over the floor
#0A66ED  WINNER     5.08  3.93  4.53   mid-band, headroom both directions
```

The band is closed on both sides: white at 4.5 caps luminance from above, 3:1 on
`#08090A` floors it from below. The winner sits mid-band. Hue is 3 degrees off
blue-600 with chroma pushed to the sRGB edge, draining red (`0x25` to `0x0a`)
into a purer cobalt. Same family as the owner's blue, in no framework palette.

`--chart-1..8` now derive from the accent's own hue and chroma, light end capped
at L .83. Old dark `--chart-8` was `#EFF6FF` at 1.06:1 against white and would
have read as text; the new one is 1.69:1 and unmistakably blue. Interleaved
order untouched, per round 2's ruling.

**The missing guard case was added.** `palette-contrast.test.ts` was green
throughout the AA failure because it never covered primary-on-white. It does now.

**Rung 3:** took the second route. `--surface-3` was already a translucent tint
in light; the harness had been presenting it as a fourth rung, which is what read
as a reversal. The ladder is now three rungs with the tint shown separately, and
the ladder swatches moved off their surface-1 panel onto the canvas so rung 1
finally shows its own body rather than only a hairline.

**Gate: fully green.** 2243 files, 28,628 tests passed, 0 failed. The two tests
that were red under the live shadcn agent now pass.

### Round 2 detail

**Verdict, verbatim:** *"The neutrals, the type scale, the hairline discipline
and the mobile layout are at the bar. The colour is not. Linear picked an accent
value that exists nowhere else. This system picked the Tailwind default, and
then used it ten times."*

**Ladder: almost closed, one rung still inverts.** Measured from pixels:

```
        surface-0   surface-1   surface-2   surface-3
dark    #08090A  →  #0F1011  →  #161718  →  #23252A     climbs every step
light   #F1F2F4  →  #F8F9FA  →  #FFFFFF  →  #EBECEE     climbs, then DROPS
```

Rung 3 lands below rung 0. On mobile, where the four stack in a column, the eye
reads grey, invisible, white, grey. Root cause is structural: **rung 2 is
`#FFFFFF`, the ceiling, so rung 3 has nowhere up to go.** Also rung 1 has no
body anywhere on the harness because the section panels are surface-1 too, so
the most common surface in the system is unproven by the page meant to prove it.

**The gap that decides round 3 is an accessibility failure, not a taste call:**

```
--primary light  #2563EB (blue-600)  white label  5.17:1   passes
--primary dark   #3B82F6 (blue-500)  white label  3.68:1   FAILS AA (needs 4.5)
--chart-1..8     literally blue-600/500/700/400/800/300/900/200
--chart-8 dark   #EFF6FF, which is white and will read as text, not data
```

The mechanism: the accent steps UP the Tailwind scale in dark (600 → 500) to
stay visible, and that step is exactly what loses the contrast.

**The fix is one decision:** pick one off-palette blue, dark enough to carry
white at 4.5:1 or better, and use the SAME value in both themes. Stop swapping
600/500. Rebuild `--chart-1..8` from that hex rather than from `blue-*`.

**Critic's own correction to an earlier note:** the 8-swatch set being "loud" is
NOT a problem and should not be acted on. Its interleaved order is correct for a
categorical palette; adjacent series stay separable. Only the word "ramp" was
wrong. Round 1 deprioritised it; round 2 says drop it entirely.

**Genuinely good, do not undo:** the dark ladder (four rungs, strictly
ascending, ~1.05-1.06:1 each, carried by a hairline); hairline-not-shadow with
measured parity between themes (light 1.21-1.28:1, dark 1.17-1.24:1); every
status colour clearing AA on its own tint plate (success 4.97/4.98, warning
4.95/6.32, danger 4.95/4.65); the type scale with its 590 cap; muted text at
4.93/5.86. **Mobile at 390 is clean** and needed no fix, which round 1 never
checked.

### Round 1 detail

**Verdict, verbatim:** *"Yes. The reference still wins. But not by much in dark.
The dark half is a close, honest copy of the bar. The light half is where it
loses, and the primitive kit could not be judged at all because it does not
render."*

**The gap.** Light rungs measured `#fcfcfd -> #ffffff -> #f7f8f9 -> #eef0f2`:
up 1.1, down 2.9, down 3.5. Dark goes strictly up. So a nested panel reads
raised in dark and sunken in light. Root cause: white was rung 1 of 4, leaving
no room above it. Also rung 0 to 1 was 3/255, invisible, so a card had no body.

**This was the spec's error, not the builder's.** The first draft of
RIPPLE-LINEAR-SPEC.md specified that ladder. The spec has been corrected at
source so no later surface inherits it.

**What the critic said is genuinely good, keep it:** the dark substrate
(`#08090A` is exactly the bar's black, steps +7/+7/+13 correctly spaced), the
dark hairline `#23252A`, the type system (display 72 at weight 510, tracking
-0.022em, and a hard 590 ceiling so `font-bold` cannot make anything heavy),
and the muted grey `#8A8F98` which is the bar's own grey.

**Deliberately deprioritised, not forgotten:** the blue is stock Tailwind
600/500 and reads as a shadcn default rather than a brand; the 8-swatch chart
ramp is the loudest object on the light page and fights "one blue per view".
Both are real. Neither is the largest gap, so neither gets this round.

## Honesty log

Things that are true and unflattering go here, so the morning read is real:

- **Round 1 judged zero primitives.** `/review/harness/design-primitives` does
  not render: it throws `Slot failed to slot onto its children` (a Radix
  `asChild` misuse) and shows the error boundary. "Precision-machined or merely
  small" is unanswered. That work is also uncommitted (`components/shadcn/button.tsx`
  modified, harness dir untracked), so a live agent may still be in it. Not
  touched this round to avoid a collision. Must be judged before the kit can be
  called done.
- Round 1 looked at desktop 1440 only, in static states. No 390px, no hover,
  focus or pressed states, and only the `home` reference capture was used.
- Band 2 of the light tokens page (type specimens in light) was not captured.
- **Round 2 found a real WCAG AA failure shipped by round 1's foundation**: the
  dark primary button at 3.68:1. It passed the palette-contrast guard because
  that guard does not cover this pair. A green test suite did not mean an
  accessible palette.
- Input placeholders use `--glass-text-dim` at 2.73:1 light / 3.30:1 dark, and
  the token is documented "decorative only". A placeholder is not decoration.
  Named but not yet fixed.
- Still unjudged after two rounds: hover, focus and active states; whether
  display 72px clamps on a real mobile heading (the harness word is too short to
  test it); and `Libre Caslon Display` is loaded on `<html>` but never used.
- **Round 5's full-suite run exited 1**, on 2 dashboard tests it proved were not
  its own by stashing. Another agent was live in `app/dashboard/page.tsx` and
  HEAD moved underneath it mid-run. Its own areas passed 276/276.
- **The whole app was returning 500 during round 6.** A code comment in
  `AccountsContent.tsx` contained a literal Tailwind class string with a `*` in
  it; the scanner reads comments, emitted invalid CSS, and Turbopack failed the
  entire stylesheet. The critic worked around it on a copy rather than fixing it.
  A live agent has since fixed it; all seven routes now serve 200 with zero
  error markers.
- **A commit in round 7 swept in another agent's staged deletion** of
  `components/landing/InteractiveDemo.tsx`, 1097 lines. `git add <path>` does not
  limit what `git commit` takes from the index, and this is a shared worktree.
  Verified harmless: the file is unreferenced, tsc is clean, the suite is green
  and all routes serve 200. Flagged rather than unwound, because unwinding would
  clobber whoever staged it.
- **Focus rings are incomplete on real pages.** Every sidebar nav link and the
  notification bell fall back to Chrome's default `outline: 1px auto #005FCC`,
  about 3.2:1 on `#0f1011`. The critic waited 500ms per Tab, so this is NOT the
  transition artifact that fooled an earlier round.
- Round 8's account had **0 published posts**, so every analytics and earnings
  panel was empty. A critic on a data-rich account would see things it did not.
- Loading states still unjudged; all captures were at `networkidle`.
- **Two of round 9's edits were swept into OTHER agents' commits** while its
  files sat in the shared working tree. The work is in history and verified on
  disk, but not under its own commit messages. This is the same shared-index
  hazard as round 7, running the other direction.
- Round 9's full-suite run exited 1 on failures it proved were not its own,
  including **a live syntax error another agent had in
  `InspirationPickerPanel.tsx`** and a doubled `]` in `PostPlannerTable.tsx` that
  compiled to no CSS. Both have since been fixed by their owner and all routes
  serve 200 again. A scoped run over the 94 suites touching its own files: exit 0.
- Three small things round 10 found and explicitly did NOT call a reason for
  another round: the sidebar footer avatar sits **1px** from the name text (a
  missing gap, not an overlap, measured at 2x); the floating Ripple orb parks
  ~1px from a live data value and is the brightest object on screen in dark; and
  in the planner `Editing` and `Filming` share **one blue tint** for two
  different states, while the two inline action buttons are quieter than the
  status chip beside them and inflate those rows from 50px to ~70px.
- Round 10 judged only the first 900px of `/settings`, `/dashboard` and the
  planner, because the app scrolls an inner container so `fullPage` returns just
  the viewport. Only campaign detail was scrolled.
- Its script hit a **login rate limit after ~8 logins** and never recovered, so
  the "peers look like peers" claim rests on 1x and 2x pixels rather than
  computed styles.
- **The Ripple orb still overlaps the content column by 8px at every scroll
  position.** Round 11 moved it from 1px to 9px clearance but flagged the real
  cause honestly: the layout reserves no gutter for a persistent FAB. At xl the
  content box ends 56px from the viewport edge and the orb needs 72px. Closing it
  fully means adding a right gutter to `AppLayout`'s scroll wrapper, which shifts
  every page. The builder deliberately did not make that call.
- **A third set of edits was swept into another agent's commit** (`3a71cfdc1`).
  The code is correct and on the branch, just not under its author's message. As
  that builder put it, `git status` before committing is not enough when another
  agent commits between your edit and your commit.
- Hover, pressed and focus states remain unjudged after ELEVEN rounds.
- Login trap worth knowing: `getByRole('button', {name:/Sign In/i})` matches
  "Sign in with Google" FIRST and redirects to an OAuth notice. Use
  `button[type=submit]`.
- Round 6 read no signed-in page except the chrome harness. Focus was the
  floor and is now covered; hover and active are not.
- Round 4 read dark crops for only two primitive bands and inferred family
  consistency for the rest from light captures.
- Primitives remained judged ZERO times through round 3. The harness crash is
  now FIXED (commit 3c893bcf9) and both harnesses render clean, so round 4 can
  judge the kit for the first time.
- **Round 3's captures were not of the live page.** The dev server had died and
  starting one was blocked by the permission classifier, twice, so the builder
  rendered the token decisions from values extracted out of `globals.css`.
  Exact hexes and real compositing, but not the real route. Colour is proven;
  the live layout around it was not re-proven that round. A working server is
  now running on 3477 and round 4 judges the real pages.

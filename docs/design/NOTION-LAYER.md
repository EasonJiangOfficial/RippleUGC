# The Notion layer — an amendment to RIPPLE-LINEAR-SPEC.md

> Read `RIPPLE-LINEAR-SPEC.md` FIRST. This file amends it. Where the two
> disagree, THIS file wins. Where this file is silent, the spec still rules.
> Owner brief, 2026-08-23.

## What the owner asked for, verbatim

> "for the redesign can you also incorporate notion's design language, I like
> the playfulness of the colors and font with linear's compactness"

Three words carry the whole brief: **colors**, **font**, **compactness**.
They asked for Notion's colour and type personality on Linear's skeleton.
They did NOT ask for Notion's spacing, and they did not ask for its
illustrations.

## The one-line rule

**Linear decides the SKELETON. Notion decides the SKIN.**

Spacing, density, rhythm and information design stay Linear. Colour, type
personality and motion become Notion. When a decision is about *how much
room something takes*, Linear wins. When it is about *how something feels*,
Notion wins.

---

## The six conflicts, ruled

These are real contradictions between the two references. Each is ruled once,
here, so no agent has to guess and no two agents rule differently.

### 1. Density — LINEAR WINS, no exceptions

Notion is documented "comfortable": 24px card padding, 80px section gaps,
generous everything. **Ignore all of it.** The owner named Linear's
compactness explicitly.

Keep every spacing value from the spec. Keep 12px compact-panel padding.
Keep the 44px scheduled-post rows. Notion's spacing scale in the reference is
for the record only — do not import it.

**A Notion port that loosens spacing has failed the brief.**

### 2. Accent colour — BOTH systems already agree, so this is easy

The spec says blue is the only chromatic accent. Notion appears to break that
with marigold, coral, sky and midnight. It does not, and this is the key
insight of the whole amendment:

> Notion's own rule: "#0075de is the only filled button; **color variety
> belongs in card backgrounds**."

So both references say the same thing. The split is by JOB, not by hue:

| Job | Colour |
|---|---|
| **Actions** — buttons, active nav, focus ring, selected state, links | **Blue only.** Unchanged. |
| **Surfaces** — feature-card backgrounds, highlight pills, section panels | **The accent cast is now allowed.** |
| **Status** — success, danger, warning | Semantic colours. Unchanged, and they track VALUE not label. |
| **Charts** | One hue per series, as already ruled. Unchanged. |

This is the identical exemption charts already have, extended consistently:
*blue is the only accent for ACTIONS; other hues are allowed where the job is
different.*

**Ripple's blue stays `#0a66ed`.** Do NOT adopt Notion's `#0075de`. The owner
said "I like the blue that we have going on. Keep that" and has not changed
that.

**One filled blue element per view still holds.** An accent-coloured surface
is not a filled blue element and does not count against it.

### 3. The off-white canvas — CORRECTED. It is a hint of warmth, not paper.

> **This ruling was wrong once and the owner caught it.** It first said "warm
> the light ladder toward Notion's paper", cited `#f6f5f4`, and produced
> `#f4f2ef`. Owner: *"I dont like the tan make it slightly off white for the
> background, not even notion in the app has it tan."* They were right.

**The mistake was taking the wrong reference for the job.** There are two
Notions and they do not agree:

| | canvas | R−B |
|---|---|---|
| Notion's **marketing site** — long scrolling pages, big type, editorial | `#f6f5f4` | +2 warm paper |
| Notion's **app** — the product, dense, all day | `#f7f7f5` | +2, but near-neutral in use |

The marketing value was read off a page that is mostly white space between
sections. In an app the canvas is the whole background behind dense panels,
so the same warmth covers far more area and stops reading as a temperature.
It becomes a tint you can name. **This is an app.**

Our ladder keeps its shape — canvas below, white on top, `--surface-3` an
interaction tint and not a rung — and keeps the SIGN (R ≥ B at every rung,
which is what makes it paper rather than cool grey). Only the amount is cut:

```
v1   #f1f2f4  ->  #f8f9fa  ->  #ffffff   R−B  −3, −2, 0   cool blue grey
v2   #f4f2ef  ->  #faf9f7  ->  #ffffff   R−B  +5, +3, 0   warm paper  ← WRONG
now  #f7f7f5  ->  #fbfbfa  ->  #ffffff   R−B  +2, +1, 0   off-white
```

The text ladder moves WITH it, because the PAIRING is what reads dirty, not
either half alone. Cool blue-grey type on warm paper turns the ground yellow;
type at R−B +14 on a near-neutral canvas leaves the type the warmest thing on
the page, which is the same fault mirrored. Both were cut together:

```
v2   --text-body #3f3d39  --glass-text-muted #6d6862  --glass-text-dim #9a948c
now  --text-body #3d3c3a  --glass-text-muted #6a6866  --glass-text-dim #96948f
```

Every contrast number went UP for the second time running, because each tier
also got slightly darker: body 8.90 → 9.70 → **10.27**, muted 4.64 → 4.94 →
**5.17**, faint 2.57 → 2.69 → **2.83**. Temperature was never traded against
legibility in either direction.

**Do NOT re-warm this by reading notion.so's marketing pages again.** That is
exactly how it happened the first time, and the marketing site will still be
warm paper in six months. Judge it against Notion's *app*, and against one
question the owner asked: would anyone call this tan?

**Dark is unaffected.** It keeps Linear's near-black and is not warmed. The
dark chart palette is untouched.

Do NOT make the light page background pure white. That was true before and
Notion says it twice. White cards on a white page have no hierarchy at all.

### 4. Dark theme — Notion has NONE, so we invent it, and it gets equal care

The Notion reference is explicitly light-only. That is a hole, not a licence
to skip dark. The owner's standing ruling is **both themes, equal care**, and
nothing here changes it.

- Dark keeps Linear's near-black substrate. Do NOT warm dark toward paper —
  a warm dark canvas reads as muddy, and the reference gives no support for it.
- **Every accent-cast hue needs a dark variant** that holds contrast on the
  dark substrate. The light values below will NOT work unchanged on `#08090a`.
- **The dark chart palette is correct and must not be touched.**

A surface that looks right in light and was never opened in dark is not done.
That failure has already happened twice on this project.

### 5. Type weight — RAISE THE CEILING, but only for display

The spec says "Nothing above weight 590. Ever." Notion uses 600–700 for
display headings, and the owner likes Notion's font.

**Amended:**

| Role | Weight ceiling |
|---|---|
| Display sizes (40px and above) | **700** |
| Everything else — UI, labels, body, nav, buttons, table text | **590**, unchanged |

Also adopt Notion's aggressive negative tracking at display sizes — it is a
large part of why the type reads confident rather than airy:

```
96px  -0.048em      54px  -0.035em      42px  -0.036em
72px  -0.028em      22px  -0.011em      body  normal
```

Body text stays at normal tracking. Do not track-tighten small text.

We already use Inter, which is what NotionInter substitutes to. Keep the
existing `font-feature-settings`.

### 6. The editorial serif — MARKETING ONLY

Notion pairs a serif (Lyon Text) for editorial moments, used sparingly — four
instances on the entire page. Substitute: **Source Serif Pro**.

- Allowed: landing page, marketing sections, auth pages. Section intros and
  pull-quote moments at 18px.
- **Forbidden: the product UI.** Never a label, never nav, never a table,
  never a form, never a button.

If you cannot name the editorial reason a serif is there, it should not be.

---

## What we are NOT taking from Notion

Ruled deliberately. Do not re-file these as gaps.

**The illustrated character marks, squiggles, sparkles and arrows.** Notion
scatters round illustrated faces and hand-drawn marks as decorative
punctuation that "never carry information". The spec's rule — *nothing
decorative that does not carry information* — stands. The owner named colours
and font, not illustrations.

The one exception: the **landing page** may use a restrained amount of
decorative mark, because marketing has a different job than product UI. If
you use them there, they must not appear on any authenticated surface.

**Notion's spacing scale.** See conflict 1.

**Notion's blue `#0075de`.** See conflict 2.

**Gradients.** Both references ban them. Still banned.

**Shadows on content cards.** Both references ban them. Hairline borders only.
Notion permits a shadow on the sticky nav and on product-UI mockups; that
matches our existing "floating overlays only" rule.

---

## The accent cast

Light values from the reference. **Every one needs a dark counterpart you
derive and verify — the reference does not supply them.**

```
--accent-marigold   #ffb110     --accent-sky        #62aef0
--accent-coral      #f64932     --accent-midnight   #02093a
--accent-saffron    #e89d01     --accent-mocha      #b18164
--accent-vermillion #e32d14
--accent-sky-tint   #e6f3fe     (ghost/secondary wash)
```

### `--accent-signal` #097fe8 is NOT in the cast. Do not re-add it.

An earlier draft of this file listed a ninth hue, `--accent-signal`
`#097fe8`. It is gone, and it must not come back from the reference.

Measured against the action blue `#0a66ed` with the lightness term removed
— the only axis on which "does this read as blue" is a meaningful question —
signal is **22.2** away in light and **31.8** in dark. Every other member of
the cast is at least 42.9 away. Rendered as a panel it does not look like an
accent surface, it looks like a very large primary button.

That breaks the rule this entire system rests on: **blue means action.** A
user learns that in the first minute and then trusts it everywhere.

It was first kept with a warning comment telling authors to prefer `sky`
near an action. Documented hazards get missed, and this project has already
shipped that exact class of defect once (gauntlet round 8: primary actions
wearing `--secondary` while toggles wore blue). So the hazard is removed
rather than managed.

`sky` and `sky-tint` already cover the blue-family surface need, and eight
hues was more cast than any one screen should show anyway.

`__tests__/design/accent-cast-contrast.test.ts` enforces this: every
`--accent-` token DISCOVERED in `app/globals.css` (not a hand-written list,
so a hue added later is covered too) must sit at least 38 away from
`--color-primary` in the a\*b\* plane. Re-adding signal turns the suite red.

Rules for using them:

1. **Surfaces and pills only.** Never a button fill, never a focus ring,
   never an active nav indicator, never a link.
2. **One accent hue per view**, unless the view is a deliberate rotating grid
   of feature panels. Two random accent panels on one screen is noise.
3. **Text on an accent surface must clear contrast** — black or white
   depending on the fill. Verify it; do not assume.
4. **Not a substitute for semantic colour.** A coral panel must never mean
   "error". Status colour still tracks value.
5. **Every hue is a token.** A hardcoded hex is a bug even if it looks right.

---

## Icon colour is IDENTITY

> Owner: *"across the ui icons and stuff need color, make it like notion"*,
> then twice more: *"like why isnt the money symbol on this component green"*
> and *"also make revenue tracking icon green"*.

This is the Notion quality being asked for, and the amendment already permits
it. Conflict 2 says the accent cast belongs on **surfaces and pills**; an icon
tile is a surface. This is not new licence, it is applying what is ruled.

**But it needs a system before it needs a sweep.** Two hundred
individually-chosen icon colours is worse than the grey it replaces, because
grey at least tells you consistently that a colour means nothing.

### The one rule

**One colour per MEANING, applied everywhere, never rotated for variety.**

The same concept wears the same colour across the whole product. Money is
always the same hue. Scheduling is always the same hue. A colour that varies
carries no information, and the spec bans decoration that carries no
information.

This is the single most important rule here and the one most likely to be
broken by "it looked nicer varied". If a surface wants a different green for
its dollar sign, the answer is no.

### The map

Named by MEANING, never by hue. A call site asks for `money` and is handed a
colour; it never asks for green. `lib/design/icon-meaning.ts` is the single
source and the only file allowed to name an `--icon-` token.

| Meaning | Light | Dark | Covers |
|---|---|---|---|
| `money` | `#06795b` | `#2ed3a6` | Payouts, revenue, earnings, balances, invoices, pricing, budget |
| `schedule` | `#0b6f9e` | `#4fb3e8` | Calendars, posting times, deadlines, queues — anything with a clock |
| `people` | `#a8306e` | `#f07ab0` | Creators, members, roster, invites, assignment |
| `content` | `#c33a22` | `#ff8a70` | Videos, clips, drafts, posts, images — the thing being made |
| `performance` | `#9a6a00` | `#e8b13c` | Views, reach, engagement, trends, leaderboards — analytics that is not money |
| `idea` | `#9c2fae` | `#dc7ee4` | Inspiration, AI assistance, suggestions, templates |
| `brand` | `#8a5a3c` | `#c99a76` | Organisations, campaigns, workspaces — the client side |

### Not every icon gets a colour

**Colouring every icon is the same as colouring none.** The colour only means
something while most of the page is quiet. Three groups stay as they are:

- **Toolbar verbs** — edit, delete, search, filter, upload, close, chevrons.
  These are ACTIONS. They stay `--text-muted`, and if one is the primary
  affordance it wears blue like every other action.
- **Status icons** — the semantic trio still owns success, warning, danger.
- **Platform marks** — Instagram, TikTok, YouTube keep their own brand colour
  through `PlatformIcon`. They are already identity colour, correctly.

### Where a coloured icon goes, and where it does not

Colour identifies a THING at a glance. It is not a way to brighten a line of
text. Three placements earn it, one does not:

- **Stat tiles and metric cards** — the icon is the card's subject. Yes.
- **Section headings** — the icon labels what the section is about. Yes.
- **Row leads and empty-state subjects** — the icon stands for the missing
  thing. Yes.
- **Inline inside a run of muted text** (`· 40 videos · 99.5K views`) — no.
  At 12px beside grey type a coloured glyph reads as a typo, not a category,
  and there are dozens per screen. These stay `--text-muted`.

If in doubt: would a reader use this icon to FIND something? Colour it. Are
they already reading the words next to it? Leave it grey.

### Money is green, and it is the EMERALD not the success green

The cast has **no green on purpose** — green is reserved as the semantic
success colour. The owner asked for green money twice, money-is-green is close
to universal, and refusing it to keep the rule pure would be pedantry. So it is
granted, and the collision it creates is resolved rather than hoped away.

**Which green: a new `--icon-money`, not `--color-success`.** Two reasons.
`--color-success` is a token whose *job* is "this succeeded"; borrowing it for
a subject would make its meaning ambiguous at every existing call site, not
just the new ones. And it is the wrong shape — success is tuned as badge text
on a 15% plate, not as a standalone glyph on a bare card.

They are told apart two ways:

- **By hue.** `--color-success` is a FOREST green (147.4°). `--icon-money` is
  an EMERALD (166.8°). 19.4° apart in light, 25.0° in dark. Side by side they
  read as two different greens, not one green doing two jobs. Guarded at a
  15° floor in both themes.
- **By job, which is a rule and not a number.** Success is a **state** and
  wears a badge, a dot or a status word. Money is a **subject** and wears the
  icon beside a money label. A money glyph must never say "succeeded"; a
  success colour must never say "money".

### A coloured icon must never look pressable

**Blue `#0a66ed` remains the only ACTION accent.** Every icon hue is held at
least 38 from it in the a\*b\* plane — the same floor and the same
measurement the accent cast uses, for the same reason `--accent-signal` was
deleted.

That floor is not decorative. The first drafts of `people` and `idea` were
indigo `#4b4fa6` and violet `#7245c4`, which measure **26.9** and **23.6** —
inside signal's territory (22.2). They were moved to rose and a
magenta-leaning purple **because the guard failed them**. "Pick a nice colour
per meaning" walks straight into the action blue, which is precisely why this
is enforced and not written down.

### Density does not change

This is colour, not layout. No icon tile grows. `MeaningIcon`'s tile defaults
to the 28px well the compact panels already use.

### The mechanism

```tsx
<MeaningIcon meaning="money" icon={DollarSign} />        // bare glyph
<MeaningIcon meaning="money" icon={DollarSign} tile />   // Notion icon tile
```

The tile is a 12% `color-mix` wash of the same hue, so tile and glyph are one
decision made once. `color-mix`, never a Tailwind opacity suffix — Tailwind
3.4 compiles a slash-opacity arbitrary value to zero CSS, silently.

### Guarded by `__tests__/design/icon-meaning-colour.test.ts`

Which **discovers** the family from `app/globals.css` rather than iterating a
list, exactly as the accent-cast guard does, and for the same reason: a
hardcoded list can only guard what someone remembered to add to it.

1. Every icon colour clears **3:1** (WCAG 1.4.11 non-text) on the canvas, on a
   card, on white, **and on its own 12% tile**, in both themes.
2. No icon hue sits within **38** of the action blue in the a\*b\* plane.
3. `--icon-money` stays **≥ 15°** from `--color-success`, and stays a green.
4. Each hue keeps its hue angle across the theme flip (≤ 12°), so the dark
   family is provably a re-lightening rather than a fresh guess.
5. **No file except `lib/design/icon-meaning.ts` may name an `--icon-` token.**
   This is the one that keeps it a system: the others stop a bad colour getting
   in, this one stops two hundred good ones getting in one file at a time.

All five were proven by breaking them and watching them fail.

---

### The highlight pill — Notion's signature device

A single word inside a heading wrapped in a coloured pill. Full radius,
`8px 24px` padding at display sizes.

Use it **at most once per page**, on marketing surfaces. It is a signature,
and a signature used twice is a pattern used badly.

---

## Motion

Notion is springy where Linear is restrained. The owner asked for
playfulness, so:

- **200ms, ease** for hovers, and state transitions. This becomes the default.
- Spring or bounce is allowed on a **small, named** set of moments — a hero
  element, a mark, a celebratory confirmation. Not on tables, not on rows,
  not on anything a user triggers dozens of times an hour.
- **`prefers-reduced-motion` must be honoured** on every animation added.
  This is not optional and it is not a nicety.
- `animate-spin` is still banned repo-wide. Use `RippleLoader`.

---

## Radius

One change: **buttons move 6px -> 8px** to match Notion. Everything else holds.

```
cards 12  ·  buttons 8  ·  inputs 8  ·  badges 4  ·  pills 9999
```

Nothing above 12px on a card. Pills and cards remain the only two shapes on
rectangular content.

---

## Definition of done — amended

Everything in the spec's section 9 still applies. Added:

9.  Density is unchanged from the Linear pass. If a surface got roomier, it
    regressed.
10. Any accent hue used is a token, has a verified dark counterpart, and is
    on a SURFACE, not an action. It also clears the guard's minimum distance
    from the action blue — a surface hue that merely LOOKS like the action
    colour breaks the rule just as thoroughly as one that is it.
11. Weight above 590 appears only at 40px and up.
12. A serif appears only on marketing or auth, never in product UI.
13. Any new animation honours `prefers-reduced-motion`.

## The gauntlet bar for this pass

The critic compares real Ripple pixels against **real Notion pixels and real
Linear pixels**, and answers one question: does the reference still win?

Judge on: does it feel warmer and more playful than the Linear-only pass,
**without having got any roomier**? That tension is the whole brief. A
surface that gained personality and lost density has failed. So has a
surface that stayed compact and gained nothing.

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

### 3. The warm canvas — ADOPT, but keep our ladder

Notion's signature is a warm off-white canvas with white cards on top. Our
light ladder, corrected in gauntlet round 1, is already that exact shape:

```
current   --surface-0 #f1f2f4  ->  --surface-1 #f8f9fa  ->  --surface-2 #ffffff
Notion            #f6f5f4      ->                          #ffffff
```

Same structure — canvas below, white on top. Only the temperature differs:
ours is cool grey, Notion's is warm paper.

**Warm the light ladder. Do not restructure it.** White stays the TOP rung.
`--surface-3` stays an interaction tint, not a rung.

Do NOT make the light page background pure white. That was true before and
Notion says it twice.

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

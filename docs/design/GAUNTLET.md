# The gauntlet — Ripple vs Linear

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
| — | — | awaiting the foundation build | — | — |

## Honesty log

Things that are true and unflattering go here, so the morning read is real:

- (nothing yet)

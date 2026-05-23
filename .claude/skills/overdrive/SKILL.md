---
name: overdrive
description: Push designs past conventional limits — maximalist typography (display sizes 8rem+), extreme contrast, layered motion, statement-making moments. Use when a design is competent but timid and the brief calls for editorial / cultural / vibrant / maximalist energy. /overdrive goes further than /bolder — /bolder amplifies within a tasteful frame; /overdrive intentionally breaks the safe-template feel.
user-invocable: true
argument-hint: "[target]"
---

Push a competent-but-timid design past the conventional limits of "tasteful". Where /bolder amplifies a design while still respecting the safe-template frame, /overdrive intentionally breaks that frame to deliver a statement piece: maximalist display type, brutalist scale contrast, layered scroll-driven motion, deliberate rule-breaking moves.

## MANDATORY PREPARATION

Invoke /frontend-design — it contains design principles, anti-patterns, and the **Context Gathering Protocol**. Follow the protocol before proceeding — if no design context exists yet, you MUST run /teach-impeccable first.

If the brief is for a UGC portfolio (ugc-portfolio-maker), also re-read `<workdir>/plan.md` first — the plan is the source of truth for which sections render and which statement moments are sanctioned. /overdrive intensifies what the plan calls for; it does NOT invent new sections.

---

## When to invoke /overdrive vs /bolder

| Signal | /bolder | /overdrive |
| --- | --- | --- |
| Brief vibe | any | `BOLD_EDITORIAL`, `VIBRANT`, `PLAYFUL`, cultural/editorial briefs |
| Design feels | bland, safe, generic | competent but timid, "looks like every other portfolio" |
| User goal | "make it more interesting" | "I want this to feel like a statement piece" |
| Risk budget | tasteful drama within a safe frame | break the safe-template feel intentionally |
| Type scale | 3–5x jumps | 8–14x jumps, display sizes 8rem+ |
| Motion | refined transitions | layered parallax + scroll-driven choreography |
| Output reads as | "polished and confident" | "memorable, distinctive, talked-about" |

/overdrive is NEVER appropriate for `MINIMAL`, `LUXURY`, or `DARK_MODE` briefs where restraint IS the design language. On those vibes, do not apply this skill at all — its moves contradict the brief.

## The /overdrive moves

Apply these systematically. Every move below has a concrete recipe — don't paraphrase, don't soften.

### 1. Typography goes maximalist

The single biggest /overdrive lever is display type that escapes ordinary scale.

- **Display size:** `clamp(3rem, 12vw, 14rem)` ranges for hero name / section heads. On a 1440px viewport that lands around 170px (Hero name) and 140px (section heads). On 375px mobile it stays at ~45px so it still fits.
- **Weight:** `font-weight: 900` for display (Black). Body stays at 400–500 — the contrast is the point.
- **Tracking:** `letter-spacing: -0.02em` on display (tight crash); `0.18em` (or wider) on eyebrows (loose stretch). The contrast between display and eyebrow is the rhythm.
- **Line height:** `line-height: 0.85` on display so descenders kiss the next line — gives the type weight without leaving lazy air.

```css
.display-overdrive {
  font-size: clamp(3rem, 12vw, 14rem);
  font-weight: 900;
  letter-spacing: -0.02em;
  line-height: 0.85;
}
.eyebrow-overdrive {
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
}
```

### 2. Contrast as primary structure

Don't decorate with contrast — STRUCTURE with it.

- **Color blocks:** Pure black bands or pure accent bands cutting across the page. Not subtle tinted sections — full color blocks.
- **Single-accent rule:** Pick ONE statement color from the brief's palette. The rest is black + white + the accent. Resist the AI-slop urge to add a second "supporting" color.
- **Intentional stark transitions:** Section-to-section transitions are abrupt color flips (white → black → accent → white) NOT gentle gradient fades.
- **Hero contrast:** Black background + display name in white + tiny accent eyebrow. Or accent background + black display + white eyebrow. Pick a side and commit.

```css
.section-block-black { background: rgb(var(--neutral-1000)); color: rgb(var(--neutral-100)); }
.section-block-accent { background: rgb(var(--accent)); color: rgb(var(--neutral-1000)); }
.section-block-white { background: rgb(var(--neutral-50)); color: rgb(var(--neutral-1000)); }
```

### 3. Asymmetric off-grid layout

The grid exists to be broken. Choose ONE move per section, don't stack them.

- **Off-axis grids:** 13-column or 7-column instead of 12. Place display heading in columns 2–8 with empty 9–13.
- **Whitespace pockets:** Leave entire halves of a section blank as compositional weight. Empty space is content.
- **Text overlapping images:** Display name overlaps onto a portrait by ~10–15%. Z-index the text above. Reduces to side-by-side at 375px (NEVER overlap on mobile).
- **Large numerals as visual elements:** Section numbers (`01`, `02`, `03`) rendered at `clamp(8rem, 24vw, 24rem)` as background ornaments, opacity 0.06–0.12 so they don't fight the foreground.
- **Sideways / vertical text:** `writing-mode: vertical-rl` on the eyebrow of one or two sections. Use ONCE per page — twice is gimmick.
- **Scroll-driven layout shifts:** Sticky element offsets that change with scroll (one stays, one moves at 0.5x rate). Pure composition, no JS data.

```css
.section-numeral-bg {
  position: absolute;
  inset: 0;
  font-size: clamp(8rem, 24vw, 24rem);
  font-weight: 900;
  color: rgb(var(--neutral-1000) / 0.08);
  pointer-events: none;
  z-index: 0;
}
.eyebrow-vertical {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
}
```

### 4. Layered scroll-driven motion

Motion is the depth dimension. Layer motion BY GROUP, don't apply one global stagger.

- **Scroll-triggered layered parallax:** Hero portrait moves at 0.3 ratio, hero text at 0.7 ratio, background numerals at 0.1 ratio. Three layers, three rates.
- **Sticky elements with variant offsets:** Sticky section heading offsets differently than sticky nav — heading "holds" for half the section length, then releases.
- **Multiple stagger groups:** Within ONE section, cascading stagger (0.08s steps) for a numbered list AND simultaneous stagger (0 delay) for a grid. Two different rhythms reinforce different content types.
- **Scaled-up reveal distances:** 60–80px reveal distance instead of the 28px default. Reveals feel like content arriving, not nudging.
- **GPU-only properties:** `transform` and `opacity` ONLY. Never animate `top`, `left`, `width`, `height`, `padding` — those force layout and tank frame rate.
- **`prefers-reduced-motion` HONOR:** When set, all scroll-triggered reveals collapse to instant (`transition: none`, content visible immediately). The maximalist look stays — the motion budget zeroes out.

```css
@media (prefers-reduced-motion: reduce) {
  .reveal-overdrive { transition: none !important; transform: none !important; opacity: 1 !important; }
}
```

### 5. Effects palette — the statement moments

Pick 1–3 of these per page. NOT all of them. Restraint inside the maximalism is what stops it being chaos.

- **Gradient masks:** `mask-image: linear-gradient(...)` on hero portrait edges so it bleeds into the section. Use sparingly — once on hero.
- **Blur layers on hero:** A blurred copy of the display name behind the sharp one, offset 8px x 8px, opacity 0.3. Reads as type-as-poster, not text-shadow.
- **Scroll-driven scale/rotate:** Subtle (`scale(1.02)` → `scale(1)`, `rotate(-0.5deg)` → `rotate(0deg)`) on a single hero element as it crosses viewport center. The motion is felt more than seen.
- **Accent ↔ neutral cycling on hover:** Statement headline cycles between the single accent and the neutral foreground (black or white) on hover (0.6s ease, accent → neutral → back) — never between two different accents (that violates the single-accent rule above). Use ONCE per page, on the hero CTA or a single named link.
- **Large-numeral overlays:** See "Large numerals as visual elements" above — counts as ONE statement moment.

```css
.hero-blur-stack {
  position: relative;
}
.hero-blur-stack::before {
  content: attr(data-blur-text);
  position: absolute;
  inset: 0;
  filter: blur(16px);
  opacity: 0.32;
  transform: translate(8px, 8px);
  z-index: -1;
}
```

### 6. Frame rate discipline (60fps non-negotiable)

Maximalism only works when it runs smoothly. A laggy /overdrive page reads as cheap, not statement.

- **GPU-accelerated only:** `transform` (`translate3d`, `scale`, `rotate`) and `opacity` are the only properties in `transition:` or `@keyframes`. Period.
- **`will-change`:** Add `will-change: transform` on parallax targets. REMOVE it after the animation finishes (long-lived `will-change` leaks memory).
- **No layout-triggering CSS in transitions:** `width`, `height`, `top`, `left`, `padding`, `margin`, `font-size` — none of these in `transition:` lists. If you need to animate size, use `scale()`.
- **Image strategy:** Hero portrait `loading="eager"` + `fetchpriority="high"`. Everything else `loading="lazy"` and `decoding="async"`. Without this, scroll-driven parallax stutters during the initial image decode.

## Anti-patterns — NEVER do these

- **Break accessibility.** Text/background contrast under WCAG AA (4.5:1 for body, 3:1 for large text) is NOT acceptable, even in service of mood. Focus rings stay. Semantic HTML stays. Skip-to-content stays. `/overdrive` is loud, not user-hostile.
- **Break the scaffold contracts.** In ugc-portfolio-maker generations, statement moves happen at the composition + tokens layer (`tokens.css`, `tailwind.config.ts`'s `skill-customizable` region, `index.astro`, and the per-skill-allowed scaffold-shell touchpoints like `Base.astro` font links and `public/assets/` copies that the main skill already documents). NEVER edit `src/components/**` — those have a fixed component contract that the parent skill protects. Defer to the parent ugc-portfolio-maker SKILL.md for the authoritative list of allowed touchpoints when in doubt.
- **Contradict the brief's creator personality.** If the brief says LUXURY / MINIMAL / DARK_MODE, /overdrive does NOT apply. Pushing a MINIMAL creator into maximalism is a personality mismatch, not a bold move.
- **Stack every statement move on every page.** Pick 1–3 statement moments and JUSTIFY each. A page with 8 "wow" moments has zero wow moments.
- **Animate layout-triggering properties.** `width`/`height`/`top`/`left` in `transition:` is a frame-rate killer. Always use `transform` instead.
- **Skip reduced-motion handling.** Every motion move documented above MUST collapse to instant under `prefers-reduced-motion: reduce`. The visual maximalism stays; the motion goes.
- **Mistake chaos for character.** Five fonts, twelve colors, four animation styles is NOT /overdrive — it's noise. /overdrive is ONE big move (maximalist type) + ONE big contrast move (stark color blocks) + ONE big motion move (layered parallax) + restrained everything else.

## Verify

Before declaring an /overdrive pass complete:

- [ ] One clear hero statement move (display type, blur stack, color block — pick one).
- [ ] Type scale crosses 8rem at desktop (`clamp(3rem, 12vw, 14rem)` or larger).
- [ ] Single-accent color rule applied — palette is black + white + one statement color.
- [ ] Layered motion present — at least two different parallax rates OR two different stagger rhythms on the page.
- [ ] All animated properties are `transform` or `opacity` only.
- [ ] `prefers-reduced-motion: reduce` collapses every motion to instant.
- [ ] 375px viewport renders cleanly — overlapping text reduces to side-by-side; display type rescales down to ~45px; no horizontal scroll.
- [ ] Contrast meets WCAG AA on every text/background pair.
- [ ] Restraint check: count the statement moments. If > 3, drop the weakest.
- [ ] Scaffold contracts respected (in ugc-portfolio-maker runs): no `src/components/**` edits.

/**
 * ENGLISH — the `testimonials.*` block of the `landing` namespace: the
 * furniture around the creator quotes in `components/landing/Testimonials.tsx`.
 *
 * ═══ FOUR KEYS, AND NOT ONE QUOTE ═════════════════════════════════════════
 *
 * ⬅️ IT WAS SIX. Owner, 2026-09-04, pointing at the eyebrow "IN THEIR OWN
 * WORDS" and the sub line "Five people who post with Ripple every week, on
 * what changed.": *"remove these"*. `testimonials.eyebrow` and
 * `testimonials.caption` are deleted here first and in hi, tl, ur and id in
 * the same commit; the ledger in `lib/i18n/__tests__/id-catalogue.test.ts`
 * records the fall from 416 to 414. The heading stays and is now the whole
 * header.
 * The five testimonials themselves live in
 * `components/landing/testimonials-data.ts` and are rendered `lang="en"`,
 * deliberately. A testimonial is a QUOTATION: translating one puts words a
 * real creator never said inside their quotation marks, under their real name.
 * What IS translated is Ripple's own voice around them, which is these four
 * strings.
 *
 * It is a FRAGMENT, not a namespace: `lib/i18n/en/landing/index.ts` spreads it
 * beside `landingPage`, `landingDemo`, `landingPricing` and `landingEditors`,
 * and a key defined twice across the five is a TYPE error there rather than a
 * silent last-one-wins. Every key is under `testimonials.` for that reason.
 */
export const landingTestimonials = {
  "testimonials.heading": "Creators who run on Ripple",
  /** The caption line under every name. Never a handle, never a company. */
  "testimonials.role": "UGC creator",
  /** Shown only on a quote too long for nine lines. */
  "testimonials.readMore": "Read the rest",
  "testimonials.readLess": "Show less",
} as const;

/**
 * ENGLISH — the `testimonials.*` block of the `landing` namespace: the
 * furniture around the creator quotes in `components/landing/Testimonials.tsx`.
 *
 * ═══ SIX KEYS, AND NOT ONE QUOTE ══════════════════════════════════════════
 * The five testimonials themselves live in
 * `components/landing/testimonials-data.ts` and are rendered `lang="en"`,
 * deliberately. A testimonial is a QUOTATION: translating one puts words a
 * real creator never said inside their quotation marks, under their real name.
 * What IS translated is Ripple's own voice around them, which is these six
 * strings.
 *
 * It is a FRAGMENT, not a namespace: `lib/i18n/en/landing/index.ts` spreads it
 * beside `landingPage`, `landingDemo`, `landingPricing` and `landingEditors`,
 * and a key defined twice across the five is a TYPE error there rather than a
 * silent last-one-wins. Every key is under `testimonials.` for that reason.
 */
export const landingTestimonials = {
  "testimonials.eyebrow": "In their own words",
  "testimonials.heading": "Creators who run on Ripple",
  "testimonials.caption":
    "Five people who post with Ripple every week, on what changed.",
  /** The caption line under every name. Never a handle, never a company. */
  "testimonials.role": "UGC creator",
  /** Shown only on a quote too long for nine lines. */
  "testimonials.readMore": "Read the rest",
  "testimonials.readLess": "Show less",
} as const;

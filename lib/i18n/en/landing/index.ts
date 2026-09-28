/**
 * lib/i18n/en/landing/index.ts — THE LANDING PAGE'S ENGLISH STRINGS.
 *
 * ═══ WHY THE MARKETING SITE HAS A CATALOGUE AT ALL ═════════════════════════
 * Owner, 2026-08-31: *"also have it on the landing page nav bar too to
 * translate the landing page"*. Until that sentence, i18n was deliberately
 * "ONE confined surface" — the editor route and nothing else (the reasoning is
 * still in `lib/i18n/locales.ts`, now amended). The boundary moved because the
 * owner moved it: an editor from Lahore or Jakarta meets the LANDING page
 * before they ever meet the editor workspace.
 *
 * ⛔ IT IS STILL ONE MECHANISM. This is a fifth NAMESPACE in the same
 * catalogue, read by the same `useEditorT`, resolved by the same
 * `translate()`, mounted by the same `EditorLocaleProvider`. Nothing about a
 * second i18n system was added, and nothing should be.
 *
 * ═══ WHY FOUR FILES AND ONE SPREAD ═══════════════════════════════════════
 * A namespace is a FLAT `Record<string, string>` (see catalogue.ts). Splitting
 * the English side by the component it serves let three extractions run at
 * once without any two of them editing the same file, and it keeps a 300-key
 * namespace readable. The spread is the only place they meet, and a duplicate
 * key across two fragments is a TYPE error, not a silent last-one-wins.
 *
 * ⚠️ THE TRANSLATIONS ARE NOT SPLIT THIS WAY. `lib/i18n/<locale>/landing.ts`
 * is ONE file per language, because translation parallelises by LANGUAGE, not
 * by component. Only the English side needed the split.
 */
import { landingPage } from "./page";
import { landingDemo } from "./demo";
import { landingPricing } from "./pricing";
import { landingEditors } from "./editors";
import { landingTestimonials } from "./testimonials";
import { landingFaq } from "./faq";

export const landing = {
  ...landingPage,
  ...landingDemo,
  ...landingPricing,
  ...landingEditors,
  ...landingTestimonials,
  ...landingFaq,
} as const;

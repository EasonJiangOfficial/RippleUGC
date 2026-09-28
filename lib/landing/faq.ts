/**
 * lib/landing/faq.ts — THE LANDING PAGE'S FAQ: ONE LIST, TWO RENDERINGS.
 *
 * Owner, 2026-09-28: *"think up some frequent questions people might have
 * about this product, how does warmup and posting work, how does editing
 * work, and other questions and create an faq section right above the
 * footer"*.
 *
 * ═══ ONE ARRAY, SO THE PAGE AND THE JSON-LD CANNOT DRIFT ═══════════════════
 * `LANDING_FAQ_GROUPS` is the only list of questions. The visible accordion
 * (`components/landing/LandingFaq.tsx`) maps it through the visitor's
 * translator; the FAQPage structured data (`components/seo/FaqJsonLd.tsx`)
 * maps the SAME array through the English translator. Adding a question here
 * adds it to both; there is no second list to forget.
 *
 * ═══ EVERY NUMBER IS READ, NEVER TYPED ═════════════════════════════════════
 * The copy lives in the `landing` catalogue (`lib/i18n/en/landing/faq.ts`)
 * with `{token}`s, and `LANDING_FAQ_VARS` fills them from the constants the
 * product itself enforces: the credit rate table, the editor clocks, the plan
 * prices and allotments, the trial's length. A price in a string cannot fail,
 * it can only lie; a token cannot.
 *
 * PURE: no React, no request context. Server and client both import it.
 */
import { priceCredits } from "@/lib/credits/rates";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { INCLUDED_BOOSTED_CAMPAIGNS } from "@/lib/plan/boosted-campaigns";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
import {
  EDIT_REQUEST_CLAIM_WINDOW_HOURS,
  EDIT_REQUEST_DELIVERY_WINDOW_HOURS,
} from "@/lib/editor/windows";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import { translatorFor, type Translator, type Vars } from "@/lib/i18n/catalogue";
import type { landingFaq } from "@/lib/i18n/en/landing/faq";

type FaqKey = keyof typeof landingFaq;

export interface LandingFaqItem {
  /** Stable DOM id stem, and the anchor a support reply can link to. */
  readonly id: string;
  readonly q: FaqKey;
  readonly a: FaqKey;
}

export interface LandingFaqGroup {
  readonly id: string;
  readonly title: FaqKey;
  readonly items: readonly LandingFaqItem[];
}

/** `$49` — the `$` travels INSIDE the value so an RTL locale cannot flip it. */
const usd = (n: number) => `$${n}`;

export const LANDING_FAQ_VARS: Vars = {
  editCredits: priceCredits("EDIT"),
  boostedCredits: priceCredits("PREMIUM_POST"),
  claimHours: EDIT_REQUEST_CLAIM_WINDOW_HOURS,
  deliveryHours: EDIT_REQUEST_DELIVERY_WINDOW_HOURS,
  proCredits: MONTHLY_CREDIT_ALLOTMENT.PRO,
  maxCredits: MONTHLY_CREDIT_ALLOTMENT.MAX,
  proBoosted: INCLUDED_BOOSTED_CAMPAIGNS.PRO,
  maxBoosted: INCLUDED_BOOSTED_CAMPAIGNS.MAX,
  lite: usd(MONTHLY_LIST_PRICE.lite),
  pro: usd(MONTHLY_LIST_PRICE.pro),
  max: usd(MONTHLY_LIST_PRICE.max),
  days: TRIAL_TOTAL_DAYS,
  posts: TRIAL_FREE_POSTS,
};

const item = (group: string, name: string): LandingFaqItem => ({
  id: `${group}-${name}`,
  q: `faq.${group}.${name}.q` as FaqKey,
  a: `faq.${group}.${name}.a` as FaqKey,
});

export const LANDING_FAQ_GROUPS: readonly LandingFaqGroup[] = [
  {
    id: "start",
    title: "faq.group.start",
    items: [item("start", "what"), item("start", "platforms")],
  },
  {
    id: "posting",
    title: "faq.group.posting",
    items: [item("posting", "how"), item("posting", "warmup")],
  },
  {
    id: "editing",
    title: "faq.group.editing",
    items: [item("editing", "how"), item("editing", "time")],
  },
  {
    id: "plans",
    title: "faq.group.plans",
    items: [
      item("plans", "price"),
      item("plans", "credits"),
      item("plans", "trial"),
      item("plans", "cancel"),
    ],
  },
  {
    id: "accounts",
    title: "faq.group.accounts",
    items: [item("accounts", "safe"), item("accounts", "support")],
  },
];

/** Every question and answer, resolved through one translator. */
export function resolveLandingFaq(
  t: Translator<"landing">,
): { question: string; answer: string }[] {
  return LANDING_FAQ_GROUPS.flatMap((g) =>
    g.items.map((i) => ({
      question: t(i.q, LANDING_FAQ_VARS),
      answer: t(i.a, LANDING_FAQ_VARS),
    })),
  );
}

/**
 * schema.org FAQPage, in English (the language search engines index this
 * page in). Built from the same array the accordion renders.
 */
export function landingFaqJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: resolveLandingFaq(translatorFor("en", "landing")).map(
      ({ question, answer }) => ({
        "@type": "Question",
        name: question,
        acceptedAnswer: { "@type": "Answer", text: answer },
      }),
    ),
  };
}

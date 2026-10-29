/**
 * lib/i18n/en/landing/faq.ts — THE LANDING FAQ'S ENGLISH STRINGS (`faq.`).
 *
 * Rendered by `components/landing/LandingFaq.tsx` and, in English only, by
 * the FAQPage JSON-LD. The question list itself is `lib/landing/faq.ts`.
 *
 * ⛔ NO DIGIT THE PRODUCT ENFORCES IS TYPED HERE. Every price, credit cost,
 * clock and allotment is a `{token}` filled by `LANDING_FAQ_VARS` from the
 * constant that actually charges or enforces it.
 * `components/landing/__tests__/landing-faq.test.tsx` pins the editing answer
 * byte-for-byte to `EDITOR_DELIVERY_PROMISE` + `EDITOR_CLAIM_WINDOW_NOTE`.
 *
 * ⚠️ NO WARM-UP. It was the boosted rail's real phones, and that rail has
 * ended (owner, 2026-10-21). Plans sell editing, not credits (owner,
 * 2026-10-23: *"Just offer editing services for Pro and Max. Don't offer any
 * credits."*), so there is no "What are credits?" item; the one credit figure
 * left is the pack price of an extra edit, in the editing answer.
 *
 * ⚠️ NO EM DASHES, matching every other landing fragment.
 */
export const landingFaq = {
  "faq.eyebrow": "FAQ",
  "faq.heading": "Questions, answered.",
  "faq.lede": "How posting and editing work, and what they cost. Anything else, use Contact below.",

  "faq.group.start": "Getting started",
  "faq.group.posting": "Posting",
  "faq.group.editing": "Editing",
  "faq.group.plans": "Plans",
  "faq.group.accounts": "Accounts and support",

  "faq.start.what.q": "What is Ripple?",
  "faq.start.what.a":
    "Ripple is the workflow tool for UGC creators. You schedule your videos and Ripple posts them to your own accounts. You send raw clips to editors and get finished videos back. You track your views and earnings in one place.",

  "faq.start.platforms.q": "Which platforms does Ripple post to?",
  "faq.start.platforms.a":
    "Instagram, TikTok, YouTube and Facebook. You connect each one in the Accounts panel, through that platform's own login.",

  "faq.posting.how.q": "How does posting work?",
  "faq.posting.how.a": "Upload a video, write the caption, pick your accounts and a time. Ripple posts it for you at that time. Posting is on every plan, up to your plan's daily limit.",


  "faq.editing.how.q": "How does editing work?",
  "faq.editing.how.a": "Pro and Max include monthly editing. Need more? Buy a credit pack ({editCredits} credits an edit).",

  "faq.editing.time.q": "How long does an edit take?",
  "faq.editing.time.a":
    "Once an editor takes your job, the finished video comes back within {deliveryHours} hours. If no editor takes it within {claimHours} hours, it is cancelled.",

  "faq.plans.price.q": "How much does Ripple cost?",
  "faq.plans.price.a": "There are three plans, Lite, Pro and Max, billed monthly or yearly. Every plan posts to all four platforms. Pro and Max add editing done for you, and Max adds the most UGC deals and the AI research agent. See Pricing above for what each one costs. There is no free plan.",

  "faq.plans.trial.q": "Is there a free trial?",
  "faq.plans.trial.a": "Yes. {days} days of full Max access, no card required, with {edits} edited videos. When the {days} days are up you pick a plan to keep going. Nothing is charged automatically.",

  "faq.plans.cancel.q": "Can I cancel any time?",
  "faq.plans.cancel.a":
    "Yes. Open Billing, press Cancel subscription and confirm on the Stripe page that opens. You can change or downgrade your plan from the same place.",

  "faq.accounts.safe.q": "Is my account safe?",
  "faq.accounts.safe.a":
    "Ripple never asks for your social media passwords. You log in on each platform's own page, so your password never reaches us. The access tokens we keep are encrypted with AES-256-GCM.",

  "faq.accounts.support.q": "How do I get help?",
  "faq.accounts.support.a":
    "Every creator gets a private Discord channel with the Ripple team. The Support page in the app has quick answers and a one-click way into that channel. Not signed up yet? Use Contact below.",
} as const;

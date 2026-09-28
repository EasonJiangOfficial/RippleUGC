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
 * ⚠️ VOCABULARY (owner, 2026-09-05): "boosted posting" and "boosted UGC deal"
 * only. Warmup is the Ripple team's real phones on boosted posting (owner,
 * 2026-08-26); there is no bot warmup and none is described.
 *
 * ⚠️ NO EM DASHES, matching every other landing fragment.
 */
export const landingFaq = {
  "faq.eyebrow": "FAQ",
  "faq.heading": "Questions, answered.",
  "faq.lede":
    "How posting, warmup and editing work, and what they cost. Anything else, use Contact below.",

  "faq.group.start": "Getting started",
  "faq.group.posting": "Posting and warmup",
  "faq.group.editing": "Editing",
  "faq.group.plans": "Plans and credits",
  "faq.group.accounts": "Accounts and support",

  "faq.start.what.q": "What is Ripple?",
  "faq.start.what.a":
    "Ripple is the workflow tool for UGC creators. You schedule your videos and Ripple posts them to your own accounts. You send raw clips to editors and get finished videos back. You track your views and earnings in one place.",

  "faq.start.platforms.q": "Which platforms does Ripple post to?",
  "faq.start.platforms.a":
    "Instagram, TikTok, YouTube and Facebook. You connect each one in the Accounts panel, through that platform's own login.",

  "faq.posting.how.q": "How does posting work?",
  "faq.posting.how.a":
    "Upload a video, write the caption, pick your accounts and a time. Ripple posts it for you at that time. Normal posting is on every plan and never costs a credit, up to your plan's daily limit.",

  "faq.posting.warmup.q": "How does warmup work?",
  "faq.posting.warmup.a":
    "Warmup comes with boosted posting. The Ripple team warms your accounts up on real phones and posts for you, so there is nothing to schedule or publish yourself. A boosted UGC deal is a deal that runs on boosted posting. Pro includes {proBoosted} boosted UGC deal and Max includes {maxBoosted}. Normal posting has no warmup, so it needs an account that is already warmed up.",

  "faq.editing.how.q": "How does editing work?",
  "faq.editing.how.a":
    "Attach your raw clips to a post and send them to Ripple editors, or to your own assigned editor. Send one video, or many at once. The finished video comes back onto the post, and revisions are free and unlimited. Ripple editors cost {editCredits} credits per video, taken when you send the job. Your assigned editor costs no credits.",

  "faq.editing.time.q": "How long does an edit take?",
  "faq.editing.time.a":
    "Once an editor takes your job, the finished video comes back within {deliveryHours} hours. If no editor takes it within {claimHours} hours, it is cancelled and your credits come back.",

  "faq.plans.price.q": "How much does Ripple cost?",
  "faq.plans.price.a":
    "Lite is {lite} a month, Pro is {pro} and Max is {max}. Every plan includes normal posting to all four platforms. Pro and Max add editing and boosted posting. There is no free plan.",

  "faq.plans.credits.q": "What are credits?",
  "faq.plans.credits.a":
    "One credit is one US dollar. Credits pay for two things only: Ripple editors, at {editCredits} credits a video, and boosted posting, at {boostedCredits} credits for each platform a video goes to. Pro comes with {proCredits} credits a month and Max with {maxCredits}. Credits never expire. Lite has no credits.",

  "faq.plans.trial.q": "Is there a free trial?",
  "faq.plans.trial.a":
    "Yes. {days} days of full Max access, no card required. It comes with enough credits for {posts} videos edited and posted with boosted posting. When the {days} days are up you pick a plan to keep going. Nothing is charged automatically.",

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

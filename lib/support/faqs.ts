/**
 * lib/support/faqs.ts — the answers on `/support`.
 *
 * Owner, 2026-08-15: *"in the menu that pops up if someone clicks the name in
 * the nav bar should be a support page with faqs on what to do, most
 * communication will happen in the discord private chat of the user for
 * support"*. So the FAQs exist to stop a question being asked at all; anything
 * they cannot answer goes to the creator's private Discord channel.
 *
 * ═══ EVERY NUMBER IS READ, NEVER TYPED ═════════════════════════════════════
 * The same discipline `app/credits/page.tsx` and `FulfilmentChoice.tsx` state
 * for themselves, and for the same reason: a price in a string does not
 * participate in arithmetic, so a stale one cannot fail — it just lies to a
 * customer. `priceCredits` is the SAME versioned table the ledger charges
 * against, `TRIAL_FREE_POSTS` is the SIZE of the trial's credit grant (it
 * ends nothing — see lib/trial-gate.ts), and
 * `CREDIT_METERED_PLANS` is the list the credit system itself checks.
 *
 * ═══ WORDING IS REUSED, NOT REDRAFTED ══════════════════════════════════════
 * The boosted answer IS `BOOSTED_BENEFIT_HEADLINE` + `BOOSTED_BENEFIT_POINTS`
 * (lib/plan/boosted-campaigns.ts), imported verbatim. That module is the single
 * place the boost benefit is worded, precisely so the slot picker, the
 * fulfilment choice, the boost panel and this page cannot drift; a fourth
 * phrasing is the failure it exists to prevent.
 *
 * ⚠️ AND ITS VOCABULARY RULE APPLIES HERE TOO — this is the most
 * customer-facing surface in the app. "Phone farm", "partner rail" and
 * "fulfilment" are OUR words, not a customer's, so they do not appear in these
 * answers. That is also why `PLAN_RAILS_SUMMARY` (lib/plan-features.ts) is NOT
 * reused: the sentence is correct but it is written in that internal
 * vocabulary. The FACT it carries — auto-posting free, credits only for
 * boosting and editing — is stated below in the customer's words, and the
 * prices beside it are read from the rate table, so it cannot drift silently.
 *
 * ═══ WHAT IS DELIBERATELY NOT HERE ═════════════════════════════════════════
 * - Credit PACK dollar prices. The pack sizes live in `lib/credits/packs.ts`
 *   but their prices live in Stripe, behind env-var price ids, and nothing in
 *   this repo can assert them. The answer links to `/credits`, which reads the
 *   live list, instead of quoting a number this file cannot verify.
 * - How many boosted campaigns a plan includes. That is per-plan
 *   (`includedBoostedCampaigns`) and this page does not know the viewer's plan;
 *   the campaign wizard already states it at the point of choosing.
 *
 * PURE: constants in, plain data out. No React, no DB, no request context —
 * `lib/support/__tests__/faqs.test.ts` asserts the numbers directly.
 */
import { priceCredits } from "@/lib/credits/rates";
import { CREDIT_METERED_PLANS } from "@/lib/credits/plans";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

/**
 * The trial's day bound, in whole days, derived from the constant that actually
 * stamps `trialEndsAt`. Never typed as a digit here — the same rule
 * `TRIAL_FREE_POSTS` follows, and for the same reason: five surfaces once
 * hand-typed the trial's size and three of them disagreed.
 */
const TRIAL_TOTAL_DAYS = Math.round(TRIAL_DURATION_MS / (24 * 60 * 60 * 1000));
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/lib/plan/boosted-campaigns";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

export interface SupportFaqLink {
  readonly href: string;
  readonly label: string;
}

export interface SupportFaq {
  /** Stable anchor id — a Discord reply can link straight at one answer. */
  readonly id: string;
  readonly question: string;
  /** One string per paragraph. */
  readonly answer: readonly string[];
  /** An in-app destination that actually resolves the question, if any. */
  readonly link?: SupportFaqLink;
}

export interface SupportFaqSection {
  readonly id: string;
  readonly title: string;
  readonly items: readonly SupportFaq[];
}

/** `0.5 -> "$0.50"`. One credit is exactly $1.00 (lib/credits/cash-value.ts). */
function dollars(credits: number): string {
  return `$${credits.toFixed(2)}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function buildSupportFaqs(): readonly SupportFaqSection[] {
  const editCredits = priceCredits("EDIT");
  const premiumPostCredits = priceCredits("PREMIUM_POST");
  const boostedCredits = priceCredits("BOOSTED_CAMPAIGN");
  // "Pro and Max" — read from the list the credit system itself checks, so a
  // tier that starts (or stops) holding credits moves this sentence with it.
  const meteredPlans = CREDIT_METERED_PLANS.map(
    (p) => p.charAt(0) + p.slice(1).toLowerCase(),
  );

  return [
    {
      id: "credits",
      title: "Credits",
      items: [
        {
          id: "what-are-credits",
          question: "What is a credit?",
          answer: [
            "One credit is one US dollar. Credits are a prepaid balance you spend on two things only: editing, and boosted posting.",
            `Only ${meteredPlans.join(" and ")} hold credits. On Lite there is no credit balance at all: Lite sits outside the credit system, so nothing on Lite can spend one.`,
          ],
          link: { href: "/credits", label: "See your balance and buy more" },
        },
        {
          id: "what-costs-credits",
          question: "What costs credits, and what is free?",
          answer: [
            "Normal auto-posting is free on every plan, however many posts you schedule. Credits buy exactly two things: boosting, and editing.",
            `Editing costs ${plural(editCredits, "credit")} (${dollars(editCredits)}) per video. A boosted post costs ${plural(premiumPostCredits, "credit")} (${dollars(premiumPostCredits)}) for every platform you post it to. An extra boosted campaign costs ${plural(boostedCredits, "credit")} (${dollars(boostedCredits)}) a month.`,
            "If you never boost and never send a video for editing, you never spend a credit.",
          ],
        },
        {
          id: "credits-expire",
          question: "Do my credits expire?",
          answer: [
            "No. Credits roll over and nothing expires at the end of a billing cycle. Your monthly credits are added to what you already have; they never replace it.",
          ],
        },
      ],
    },
    {
      id: "campaigns",
      title: "UGC Deals and posting",
      items: [
        {
          id: "normal-vs-boosted",
          question: "What is the difference between a normal and a boosted UGC Deal?",
          answer: [
            "Normal: non-phone posting. Free, and unlimited, on every plan. It needs an account that is already warmed up.",
            // Verbatim from lib/plan/boosted-campaigns.ts — same split the
            // wizard, boost panel and picker already render. Joining them
            // into one paragraph is how a fourth phrasing starts.
            `Boosted: ${BOOSTED_BENEFIT_HEADLINE}`,
            ...BOOSTED_BENEFIT_POINTS,
            `Both go out on your own connected accounts. Boosting is ${meteredPlans.join(" and ")} only, and it is the part that spends credits.`,
          ],
          link: { href: "/campaigns", label: "Go to your UGC Deals" },
        },
      ],
    },
    {
      id: "editing",
      title: "Editing",
      items: [
        {
          id: "how-editing-works",
          question: "How does editing work?",
          answer: [
            "You send a video and a brief from the Editing page. It goes into the queue, an editor claims it, and they deliver the cut back to you there.",
            `The ${plural(editCredits, "credit")} come off your balance when you make the request, not when the edit lands. If the charge cannot go through, the request is never created, so you are never billed for a request that does not exist.`,
          ],
          link: { href: "/editing", label: "Request an edit" },
        },
        {
          id: "revisions",
          question: "How many revisions do I get?",
          answer: [
            "Unlimited, and free. Ask for a change as many times as you need on the same edit; there is no cap and no second charge.",
          ],
        },
      ],
    },
    {
      id: "trial",
      title: "Your trial",
      items: [
        {
          id: "trial-length",
          question: "How long does the free trial last?",
          answer: [
            // ⚠️ BOTH BOUNDS AGAIN (owner, 2026-08-31), REVERSING THE 08-15
            // EDIT THAT REMOVED THE DAY HALF. Verbatim: *"When I said there was
            // no clock, I didn't think about the system enough back then.
            // Override that and implement the seven-day trial thing again"*.
            //
            // A support page is the one surface a creator reads BECAUSE they are
            // confused, so it must state exactly what `needsTrialDecision`
            // enforces — which is `isTrialOver`, and since 2026-08-31 that is
            // the CLOCK ALONE. Owner: *"it should be 7 days, theres no 5 posts
            // and the trial is over, the person can use normal api posting,
            // they have enough credits for 5 boosted posts"*. Two earlier
            // wordings are retired: "There is no time limit" (2026-08-15) and
            // "whichever comes first" (2026-08-31, earlier the same day).
            //
            // ⚠️ THE DAY COUNT IS DERIVED FROM `TRIAL_DURATION_MS`, NEVER TYPED.
            `Your trial ends ${plural(TRIAL_TOTAL_DAYS, "day")} after it starts. That is the only thing that ends it.`,
            `Non-phone posting is free on every plan, so publishing does not use the trial up. However many videos you send out, the trial runs its ${plural(TRIAL_TOTAL_DAYS, "day")}.`,
            `The trial's credits cover about ${TRIAL_FREE_POSTS} videos edited and posted on the boosted rail. When the ${plural(TRIAL_TOTAL_DAYS, "day")} are up you pick a plan before you carry on. Nothing is charged automatically.`,
          ],
          link: { href: "/pricing", label: "See the plans" },
        },
      ],
    },
    {
      id: "accounts",
      title: "Connected accounts",
      items: [
        {
          id: "connect-accounts",
          question: "How do I connect Instagram, TikTok, YouTube or Facebook?",
          answer: [
            "Open the Accounts panel in Auto Poster and connect each platform there. There is no separate accounts page: connect, reconnect and disconnect all live in that panel.",
          ],
          link: { href: ACCOUNTS_SURFACE_PATH, label: "Open the Accounts panel" },
        },
        {
          id: "reconnect",
          question: "An account says it needs reconnecting. What do I do?",
          answer: [
            "Platform logins expire on their own. An Instagram session lasts about 60 days, a TikTok one about 24 hours. When one lapses, posting to that platform fails until you reconnect it; your other platforms keep working.",
            "Open the Accounts panel, reconnect that platform, approve every permission it asks for, then retry the failed post.",
            "One exception: if Meta is asking you to confirm your identity, reconnecting will not clear it. Complete the identity confirmation in Meta Account Quality first, then retry.",
          ],
          link: { href: ACCOUNTS_SURFACE_PATH, label: "Open the Accounts panel" },
        },
      ],
    },
  ];
}

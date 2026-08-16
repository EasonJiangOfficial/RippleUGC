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
 * against, `TRIAL_FREE_POSTS` is the one the trial gate counts against, and
 * `CREDIT_METERED_PLANS` is the list the credit system itself checks.
 *
 * ═══ WORDING IS REUSED, NOT REDRAFTED ══════════════════════════════════════
 * The normal-vs-boosted answer repeats `PLAN_RAILS_SUMMARY` (lib/plan-features.ts)
 * and the wizard's own two-rail sentences verbatim. There were already three
 * surfaces saying this (the campaign wizard, the boost panel, the pricing page);
 * a fourth phrasing is how they drift apart.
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
import { PLAN_RAILS_SUMMARY } from "@/lib/plan-features";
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
            "One credit is one US dollar. Credits are a prepaid balance you spend on two things only: editing, and the phone-farm posting rail.",
            `Only ${meteredPlans.join(" and ")} hold credits. On Lite there is no credit balance at all — Lite is outside the credit system, so nothing on Lite can spend one.`,
          ],
          link: { href: "/credits", label: "See your balance and buy more" },
        },
        {
          id: "what-costs-credits",
          question: "What costs credits, and what is free?",
          answer: [
            PLAN_RAILS_SUMMARY,
            `Editing costs ${plural(editCredits, "credit")} (${dollars(editCredits)}) per video. A boosted post costs ${plural(premiumPostCredits, "credit")} (${dollars(premiumPostCredits)}) for every platform you post it to. An extra boosted campaign costs ${plural(boostedCredits, "credit")} (${dollars(boostedCredits)}) a month.`,
            "Normal auto-posting costs nothing, on every plan, however many posts you schedule.",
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
      title: "Campaigns and posting",
      items: [
        {
          id: "normal-vs-boosted",
          question: "What is the difference between a normal and a boosted campaign?",
          answer: [
            "Normal: auto-posting. Posts go out through the API, automatically. Free, and unlimited, on every plan.",
            "Boosted: auto-posting + auto-warmup. Your connected accounts are warmed up and the posts are placed by hand on our partner's phone farm, so the platform treats them the way it treats a real person posting.",
            `Both post to your own connected accounts. Boosting runs on the partner rail, so it is ${meteredPlans.join(" and ")} only, and it is the part that spends credits.`,
          ],
          link: { href: "/campaigns", label: "Go to your campaigns" },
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
            `The ${plural(editCredits, "credit")} come off your balance when you make the request, not when the edit lands. If the charge cannot go through, the request is never created — you are never billed for a request that does not exist.`,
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
            // ⚠️ NO DAY BOUND (owner ruling, 2026-08-15). This line used to read
            // "Your trial ends at whichever comes first: 5 published videos, or
            // 7 days. It is both bounds, not one." The day bound is gone from
            // `needsTrialDecision` (lib/trial-gate.ts), so the sentence would be
            // a support page telling creators a false thing about their own
            // account. The QUESTION's wording is kept, because "how long" is
            // what a creator actually types; the answer now says there is no
            // length rather than quoting a number that ends nothing.
            `There is no time limit. Your trial ends once you have posted ${plural(TRIAL_FREE_POSTS, "video")}, however long that takes.`,
            "Only videos that actually published count against the five. A post that failed does not use one up, and one video sent to several platforms is still one of the five.",
            "When the five are used you pick a plan before you carry on posting. Nothing is charged automatically.",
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
            "Open the Accounts panel in Auto Poster and connect each platform there. There is no separate accounts page — connect, reconnect and disconnect all live in that panel.",
          ],
          link: { href: ACCOUNTS_SURFACE_PATH, label: "Open the Accounts panel" },
        },
        {
          id: "reconnect",
          question: "An account says it needs reconnecting. What do I do?",
          answer: [
            "Platform logins expire on their own — an Instagram session lasts about 60 days, a TikTok one about 24 hours. When one lapses, posting to that platform fails until you reconnect it; your other platforms keep working.",
            "Open the Accounts panel, reconnect that platform, approve every permission it asks for, then retry the failed post.",
            "One exception: if Meta is asking you to confirm your identity, reconnecting will not clear it. Complete the identity confirmation in Meta Account Quality first, then retry.",
          ],
          link: { href: ACCOUNTS_SURFACE_PATH, label: "Open the Accounts panel" },
        },
      ],
    },
  ];
}

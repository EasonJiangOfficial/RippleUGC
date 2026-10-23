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
 * The same discipline `app/credits/page.tsx` states for itself, and for the same reason: a price in a string does not
 * participate in arithmetic, so a stale one cannot fail — it just lies to a
 * customer. `priceCredits` is the SAME versioned table the ledger charges
 * against, `TRIAL_FREE_POSTS` is the SIZE of the trial's credit grant (it
 * ends nothing — see lib/trial-gate.ts), and
 * `CREDIT_METERED_PLANS` is the list the credit system itself checks.
 *
 * ═══ BOOSTED POSTING ENDED 2026-10-21 ════════════════════════════════════
 * Owner: "disable the credits system except for editing ... boosted posting no
 * longer exists". Credits are spent on editing only, posting is free on every
 * plan, and the one boosted answer left says it has ended and what to do.
 * "Phone farm", "partner rail" and "fulfilment" are OUR words, not a
 * customer's, so they still never appear in these answers.
 *
 * ═══ WHAT IS DELIBERATELY NOT HERE ═════════════════════════════════════════
 * - Credit PACK dollar prices. The pack sizes live in `lib/credits/packs.ts`
 *   but their prices live in Stripe, behind env-var price ids, and nothing in
 *   this repo can assert them. The answer links to `/credits`, which reads the
 *   live list, instead of quoting a number this file cannot verify.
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
            "One credit is one US dollar. Credits are a prepaid balance you spend on one thing only: editing.",
            `Only ${meteredPlans.join(" and ")} hold credits. On Lite there is no credit balance at all: Lite sits outside the credit system, so nothing on Lite can spend one.`,
          ],
          link: { href: "/credits", label: "See your balance and buy more" },
        },
        {
          id: "what-costs-credits",
          question: "What costs credits, and what is free?",
          answer: [
            "Auto-posting is free on every plan, however many posts you schedule. Credits buy exactly one thing: editing.",
            `Editing costs ${plural(editCredits, "credit")} (${dollars(editCredits)}) per video.`,
            "If you never send a video for editing, you never spend a credit.",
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
          id: "boosted-ended",
          question: "Can I still use boosted posting?",
          answer: [
            "No. Boosted posting has ended. Every UGC Deal now posts through your own connected accounts, free on every plan.",
            "If one of your deals was boosted, open it and connect your own accounts to keep posting.",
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
          id: "who-can-edit",
          question: "Who can use editing?",
          answer: [
            `Ripple's editors are on ${meteredPlans.join(" and ")}. On any plan, if an editor is assigned to you, you can send your clips to that editor.`,
          ],
          link: { href: "/editing", label: "Go to Editing" },
        },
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
            // they have enough credits for 5 boosted posts"*; boosted posting
            // ended 2026-10-21, so the grant now covers edits only. Two earlier
            // wordings are retired: "There is no time limit" (2026-08-15) and
            // "whichever comes first" (2026-08-31, earlier the same day).
            //
            // ⚠️ THE DAY COUNT IS DERIVED FROM `TRIAL_DURATION_MS`, NEVER TYPED.
            `Your trial ends ${plural(TRIAL_TOTAL_DAYS, "day")} after it starts. That is the only thing that ends it.`,
            `Posting is free on every plan, so publishing does not use the trial up. However many videos you send out, the trial runs its ${plural(TRIAL_TOTAL_DAYS, "day")}.`,
            `The trial's credits cover about ${TRIAL_FREE_POSTS} videos edited and posted, at ${plural(editCredits, "credit")} an edit. When the ${plural(TRIAL_TOTAL_DAYS, "day")} are up you pick a plan before you carry on. Nothing is charged automatically.`,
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

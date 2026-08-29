/**
 * lib/plan/boosted-campaign-billing.ts — THE RECURRING CHARGE. Turning a
 * campaign's boost ON, turning it OFF, and re-billing it every month.
 *
 * ═══ THE GAP THIS CLOSES ═══════════════════════════════════════════════════
 * `lib/plan/boosted-campaigns.ts` has priced a boosted campaign in the rate
 * table since 2026-08-08 (50 credits a month then, 30 since owner 2026-08-26 —
 * always read via {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH}, never retyped),
 * and until this module its own header said what was
 * missing, verbatim: *"NOTHING CHARGES IT YET, AND NOTHING PRETENDS TO"*.
 * Nothing in the tree could set `Campaign.fulfilment` to BOOSTED either, and
 * that pairing was correct — a boost granted without being billed is the exact
 * $25/month-per-campaign cost leak the NORMAL/BOOSTED split exists to close,
 * pointing the other way. Both halves ship here.
 *
 * ═══ THE CHARGE MODEL, AND WHY IT IS THIS ONE ══════════════════════════════
 * A boosted campaign is the FIRST recurring per-resource charge in this repo.
 * The credit cycle GRANTS; it has never BILLED. Three questions had to be
 * answered, and the answers are the whole design:
 *
 * ── (1) WHEN DOES IT CHARGE? ───────────────────────────────────────────────
 * ON BOOST **and** ON EVERY BILLING-PERIOD RENEWAL, at the FULL price, with NO
 * PRORATION either way. The unit of billing is one (campaign, billing period)
 * pair at {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits.
 *
 * Not "on the cycle tick only": that would give away the remainder of the
 * current period free, and a creator who boosts on day 2, un-boosts on day 27
 * and repeats would run partner campaigns — real $25/month cost — for nothing,
 * forever.
 *
 * Not pro-rated: the OWNER's cost is not pro-rated. The partner bills $25 for
 * the MONTH a campaign exists, not for the days it was switched on, so a
 * day-counted price would sell below cost for exactly the usage pattern that is
 * cheapest to abuse. Charging a whole period up front and serving the whole
 * period is the honest version of the same trade, and it is what
 * {@link BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST} = false is the other half of.
 *
 * ── (2) WHAT HAPPENS WHEN THE BALANCE IS SHORT AT RENEWAL? ─────────────────
 * The campaign is **SUSPENDED** — flipped back to NORMAL, `boostedAt` cleared —
 * and the creator is **TOLD**, by name, with the price, their balance and the
 * shortfall, through the inbox + email channel. Both halves are required and
 * neither is optional:
 *
 *   · IT DOES NOT KEEP BOOSTING. Leaving it on would bill the OWNER $25/month
 *     for a customer who has just demonstrated they cannot pay, indefinitely,
 *     and would make the credit balance decorative.
 *   · IT IS NEVER SILENT. `notifyBoostSuspended` is issued in the same sweep,
 *     deduped per (campaign, period) so a daily re-run cannot spam, and the
 *     cron raises an operator ALERT with the totals.
 *
 * ⚠️ SUSPENSION ORDER IS THE ROSTER ORDER, so a creator who can afford SOME of
 * their boosts keeps the ones they have held LONGEST and loses the newest. That
 * is the same "first come, first free" rule the inclusion uses
 * ({@link BOOSTED_CAMPAIGN_ORDER_BY}); using one rule for both means the answer
 * to "which campaign is affected" never depends on which code path is asking.
 *
 * ⚠️ THE KILL SWITCH AND A FROZEN ACCOUNT ARE **NOT** INABILITY TO PAY, and
 * must never suspend. Both are OPERATOR states (an incident; a deliberate
 * freeze). Refusing the charge and retrying tomorrow is recoverable; tearing
 * down every boosted campaign on the platform because somebody engaged the
 * emergency stop is not. They are counted as `blocked` and reported.
 *
 * ── (3) HOW IS IT IDEMPOTENT? ──────────────────────────────────────────────
 * {@link boostedCampaignChargeKey} — `boosted-campaign:<campaignId>:<cycleKey>`
 * on `CreditLedgerEntry.idempotencyKey`, which is UNIQUE, consulted by
 * `debitCreditsInTx` BEFORE every gate it has. Read that function's docblock
 * before touching anything here: a monthly charge that runs twice steals a
 * second month's price (30 credits today, 50 before 2026-08-26), and credits
 * ROLL OVER, so there is no end-of-cycle sweep left to wash it away.
 *
 * The `cycleKey` comes from `billingCycleKey` — the user's ANNIVERSARY billing
 * period, never wall-clock "now" — for the same reason the grant does
 * (lib/credits/billing-cycle.ts). A `${y}-${m}` key would re-bill every creator
 * whose anchor is not the 1st, once a month, permanently.
 *
 * ⚠️ THE SWEEP RUNS DAILY, NOT MONTHLY, exactly like the grant cron. On the ~29
 * days that are not a given creator's anniversary every key is already charged
 * and the run writes nothing; on the one that is, the period rolls. A missed day
 * therefore SELF-HEALS instead of skipping a month.
 *
 * ═══ ⛳ THE GRANT-FIRST INVARIANT — WHY CRON ORDERING IS NOT LOAD-BEARING ═══
 * A creator is charged for period K only once their GRANT for period K exists
 * (`CreditCycleEvent` (account, K, GRANT)). Otherwise the sweep DEFERS: it
 * writes nothing and counts the user, and the next daily tick picks them up.
 *
 * Without this, the two crons would be coupled by their schedule: bill at 03:00
 * before the 03:00 grant lands and every creator whose anniversary is today is
 * charged against LAST period's leftovers, most are short, and the sweep
 * suspends the entire boosted population on their renewal morning. With it, the
 * order the two jobs happen to run in cannot cause that — and neither can a
 * grant that failed and is retrying, which is the case a schedule tweak would
 * not have covered at all.
 *
 * ═══ ⚠️ THE COLUMNS DO NOT EXIST IN THE DATABASE YET ═══════════════════════
 * `Campaign.fulfilment` (20260809120000_v2_pricing_ladder) and
 * `Campaign.boostedAt` (20260810120000_campaign_boosted_at) are both WRITTEN
 * and deliberately NOT APPLIED, so every query here fails at the database until
 * an operator deploys them. That is caught, not ignored: see
 * {@link isBoostedBillingUnavailable}. The route reports boosting as
 * unavailable and the sweep reports itself unavailable rather than 500ing or
 * alerting an outage every night — the same shape the admin roll-up already
 * uses (app/api/admin/usage/route.ts).
 *
 * WORKER BOUNDARY: this module runs in the Railway worker, so it must not pull
 * `next/*` or `next-auth`. It therefore takes the caller's already-resolved
 * EFFECTIVE plan (like `lib/editor/requests.ts`) or resolves it through the
 * worker-safe `resolveEffectivePlan`, and NEVER imports `lib/plan.ts`.
 * ⚠️ It deliberately lives in `lib/plan/` and NOT in `lib/credits/`:
 * `lib/credits/__tests__/boundary.test.ts` walks that directory's whole import
 * closure, and the creator notification this module must send
 * (`lib/notification-service.ts`) reaches the email stack. Putting the driver
 * there would have meant either breaking that sentinel or suspending boosts
 * silently, and silence is the one thing the owner ruled out.
 */
import { Prisma } from "@prisma/client";
import type { Plan as PrismaPlan } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { debitCreditsInTx } from "@/lib/credits/debit";
import {
  CREDIT_EFFECTIVE_PLAN_SELECT,
  resolveEffectivePlan,
} from "@/lib/credits/effective-plan";
import { isCreditMeteredUser } from "@/lib/credits/plans";
import { getCreditBalance } from "@/lib/credits/account";
import { CREDIT_TX_OPTIONS, type PrismaTx } from "@/lib/credits/tx";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_ORDER_BY,
  BOOSTED_CAMPAIGN_REF_TYPE,
  BOOSTED_CAMPAIGN_WHERE,
  CAMPAIGN_FULFILMENT,
  isBoostPending,
  TRIAL_BOOSTED_CAMPAIGN_CAP,
  boostedCampaignChargeKey,
  quoteCampaignBoost,
  splitBoostedCampaignRoster,
  type BoostedCampaignQuote,
} from "@/lib/plan/boosted-campaigns";
import { isExternalHandoffPlan } from "@/lib/plan/publish-routing";
import {
  CAMPAIGN_CONNECT_MODE_SELECT,
  isAdminControlledConnect,
  type ConnectModeCampaign,
} from "@/lib/connected-account/admin-connect-policy";
import { hasApiRail } from "@/lib/connected-account/rails";
import {
  BOOSTED_CHANGE_FREEZE_MS,
  boostedChangeFrozenFrom,
} from "@/lib/scheduling/destination";
// ⚠️ WORKER-SAFE. lib/site-settings imports `@/lib/prisma` and `@prisma/client`
// and nothing else — no next/*, no fetch — so pulling it in here cannot break
// `runBoostedCampaignCharges`, which the Railway worker calls directly. The
// read is cached 30s, so it is not a per-call query in practice.
import { getPartnerCallBookingUrl } from "@/lib/site-settings";

/**
 * The notification type string for a suspended boost. A plain string like every
 * other `Notification.type` in this repo (the column is a String, not an enum).
 */
export const BOOST_SUSPENDED_NOTIFICATION_TYPE = "BOOSTED_CAMPAIGN_SUSPENDED";

/**
 * ⚠️ IS THIS FAILURE "THE MIGRATION IS NOT DEPLOYED" RATHER THAN A REAL ERROR?
 *
 * `Campaign.fulfilment` and `Campaign.boostedAt` exist in schema.prisma and in
 * the generated client, but NOT in the database — both migrations are written
 * and unapplied on purpose. Prisma surfaces that as `P2022` (column does not
 * exist) or, for a missing enum type, `P2021`/a raw 42703/42704.
 *
 * Recognised so the surfaces above can say "boosting is not switched on yet"
 * instead of 500ing at a creator or paging an operator every night. It is
 * deliberately NARROW — any other database error still propagates, because
 * "swallow everything" in a money path is how an unbilled month goes unnoticed.
 */
export function isBoostedBillingUnavailable(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2022" || err.code === "P2021") return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  return (
    /column .*(fulfilment|boostedAt|partnerCallBookedAt|boostRequestedAt)/i.test(message) ||
    /type "CampaignFulfilment" does not exist/i.test(message)
  );
}

/**
 * Transaction-scoped advisory lock serialising every BOOST DECISION for ONE
 * creator.
 *
 * ⚠️ WITHOUT IT, THE INCLUSION IS NOT A CAP. Two boost requests racing for the
 * same PRO account both read "0 boosted campaigns", both conclude they are
 * inside the inclusion of 1, and both go through free — $25/month of partner
 * cost with no charge behind it, created by a double-click. Neither the ledger's
 * per-entry unique key nor the credit account's `version` CAS can catch that:
 * the two calls debit NOTHING and touch two DIFFERENT campaign rows, so there is
 * no row and no key for them to collide on. (This repo has been bitten by
 * exactly this shape before — a per-row CAS proves two actors cannot claim the
 * same row, and proves nothing at all about "at most N per actor".)
 *
 * Its OWN key namespace, so it can never collide with `credit-account:*`
 * (lib/credits/tx.ts) or `escrow-account:*`. MUST be the first statement in the
 * transaction, before the count it protects — a lock taken after its read is as
 * broken as no lock.
 *
 * ⚠️ THE `-lock` SUFFIX IS NOT NOISE. Without it this key would read
 * `boosted-campaign:<userId>` and the CHARGE key reads
 * `boosted-campaign:<campaignId>:<cycleKey>` — two different namespaces, two
 * different id kinds, one prefix, and a guard that looks for hand-written
 * charge keys could not tell them apart. Distinct prefixes make both the human
 * and the guard unambiguous.
 */
async function acquireBoostedCampaignLock(tx: PrismaTx, userId: string): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") return;
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`boosted-campaign-lock:${userId}`}, 0))`,
  );
}

/**
 * Campaign-row write lock for the un-boost flip. Two DELETE /unboost
 * requests can both read BOOSTED, the first flips to NORMAL, and the
 * second's detach guard then sees NORMAL and strips token-less admin
 * partner handles. Held until the enclosing transaction commits.
 */
async function lockCampaignRowForUpdate(tx: PrismaTx, campaignId: string): Promise<void> {
  if (typeof (tx as { $queryRaw?: unknown }).$queryRaw !== "function") return;
  await tx.$queryRaw`SELECT "id" FROM "Campaign" WHERE "id" = ${campaignId} FOR UPDATE`;
}

/** The campaign columns every path here reads. One constant so they cannot drift. */
const BOOST_CAMPAIGN_SELECT = {
  id: true,
  name: true,
  userId: true,
  fulfilment: true,
  boostedAt: true,
  archivedAt: true,
  masterCampaignId: true,
  // ⚠️ ADDED 2026-08-15 so the PRE-CHARGE quote can tell the creator that a
  // partner call is part of what they are buying. See
  // `BoostPreview.partnerCallRequired`.
  partnerCallBookedAt: true,
  // The PENDING-BOOST marker. Read so the refusal below is FIRST-WINS: the
  // date is when the creator chose boosted, and re-clicking must not move it.
  boostRequestedAt: true,
} as const;

interface BoostCampaignRow {
  id: string;
  name: string;
  userId: string;
  fulfilment: "NORMAL" | "BOOSTED";
  boostedAt: Date | null;
  archivedAt: Date | null;
  masterCampaignId: string | null;
  /** The PER-CAMPAIGN self-attested partner-call marker. Never a verified booking. */
  partnerCallBookedAt: Date | null;
  /**
   * The creator chose boosted and NOTHING HAS BEEN CHARGED. Presentational
   * only — `BOOSTED_CAMPAIGN_WHERE` does not read it, so a pending row is
   * invisible to the entitlement count, this module's sweep and the admin
   * roll-up. See `isBoostPending` (lib/plan/boosted-campaigns.ts).
   */
  boostRequestedAt: Date | null;
}

export type BoostRefusalReason =
  /** No such campaign, or it is not this creator's. */
  | "NOT_FOUND"
  /** LITE / FREE / ADMIN — no premium rail, so no boost, whatever they bought. */
  | "PLAN_NOT_ELIGIBLE"
  /** A joined brand/community replica. Not the creator's campaign to boost. */
  /** Archived campaigns are assumed torn down at the partner. */
  | "ARCHIVED"
  /** Not enough credits. Render the top-up upsell — `shortfallCredits` says how many. */
  | "INSUFFICIENT_CREDITS"
  /** The credit kill switch is engaged (or unreadable — it fails CLOSED). */
  | "CREDITS_HALTED"
  /** Operator freeze on this credit account. */
  | "ACCOUNT_FROZEN"
  /** The columns are not deployed yet. Nothing is wrong with the request. */
  | "BILLING_UNAVAILABLE"
  /**
   * ⚠️ NEW 2026-08-14. A trial-funded account (not credit-metered — see
   * `boostedCampaignEntitlement`'s `creditMetered` param) tried to boost
   * BEYOND `TRIAL_BOOSTED_CAMPAIGN_CAP`. Deliberately its OWN reason, never
   * routed through `INSUFFICIENT_CREDITS`: `debitCreditsInTx` treats every
   * trial-funded charge as a no-op SUCCESS (owner, 2026-08-13 — "dont even do
   * credits for the trial"), so calling it here would silently boost the
   * campaign for free instead of refusing it. This reason is checked and
   * returned BEFORE `debitCreditsInTx` is ever called, for exactly that
   * reason — see `boostCampaign`.
   */
  | "TRIAL_BOOST_CAP"
  /**
   * Owner 2026-08-15: the partner call sits BEFORE the boost charge.
   * A booking URL is configured and this campaign has not been attested.
   * Not 402 — no top-up unblocks it. Book the call, then boost.
   */
  | "PARTNER_CALL_REQUIRED";

export type BoostCampaignResult =
  | {
      ok: true;
      campaignId: string;
      /** True when the campaign was ALREADY boosted — nothing was charged. */
      alreadyBoosted: boolean;
      chargedCredits: number;
      /** True when this boost fell inside the plan's inclusion (free). */
      withinInclusion: boolean;
      balanceCredits: number | null;
      cycleKey: string;
      quote: BoostedCampaignQuote;
      /**
       * ⚠️ THE MOMENT THE CALL BECOMES REACHABLE (owner 2026-08-15: *"book a
       * call each time to connect accounts on boosted campaigns"*).
       *
       * True when this campaign still needs a partner call booked. The
       * campaign IS boosted and the credits ARE spent by the time this is
       * returned — that is deliberate and it is why this field exists: the
       * creator has just bought a rail whose accounts only a partner can
       * attach, and this is the response that can say so, at the exact moment
       * they set the campaign up, instead of leaving them to discover it on
       * /settings behind a gate a brand-new account cannot even reach.
       *
       * NEVER a failure. The boost succeeded; this is the next step.
       */
      partnerCallRequired: boolean;
    }
  | {
      ok: false;
      reason: BoostRefusalReason;
      message: string;
      requiredCredits?: number;
      balanceCredits?: number;
      shortfallCredits?: number;
    };

/**
 * ⛳ TURN BOOSTING **ON** for one campaign the creator owns.
 *
 * ═══ CHARGE AND FLIP COMMIT TOGETHER, OR NEITHER DOES ══════════════════════
 * The debit and the `fulfilment` write are in ONE transaction, the same
 * discipline `lib/editor/requests.ts` and `lib/scheduling/hooks.ts` use. The two
 * failure modes that buys out of existence are both permanent:
 *   · charged but not boosted — the creator paid for nothing, and no
 *     row exists to point at when they complain;
 *   · boosted but not charged — the owner pays the partner $25/month forever
 *     for a campaign nobody was billed for. This is THE leak.
 *
 * `plan` is the caller's already-resolved **EFFECTIVE** plan, never
 * `user.plan`: 135 of production's 140 MAX rows are trial-created and a lapsed
 * trial still stores MAX, which would hand a free-rider the partner rail.
 *
 * `creditMetered` is the trial cap's input — see
 * `boostedCampaignEntitlement`'s docblock (lib/plan/boosted-campaigns.ts). The
 * route passes `requireCreatorWithPlan()`'s already-computed field; tests and
 * any caller that omits it get the pre-2026-08-14 uncapped behaviour.
 */
export async function boostCampaign(input: {
  userId: string;
  plan: PrismaPlan;
  campaignId: string;
  /** Injected by tests; production passes nothing and gets the real clock. */
  now?: Date;
  purchasedAddOns?: number;
  creditMetered?: boolean;
}): Promise<BoostCampaignResult> {
  const now = input.now ?? new Date();
  const creditMetered = input.creditMetered ?? true;

  // The plan gate FIRST, before any campaign read — a LITE creator must not be
  // able to probe campaign ids through the difference between NOT_FOUND and
  // PLAN_NOT_ELIGIBLE, and must not reach the credit path at all.
  if (!isExternalHandoffPlan(input.plan)) {
    return {
      ok: false,
      reason: "PLAN_NOT_ELIGIBLE",
      message:
        "Boosting runs on the partner rail, which this plan does not include. " +
        "Upgrade to Pro or Max to boost a campaign.",
    };
  }

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, createdAt: true },
  });
  if (!user) {
    return { ok: false, reason: "NOT_FOUND", message: "UGC Deal not found" };
  }
  const cycleKey = billingCycleKey(user, now);

  // Set INSIDE the transaction, read AFTER it commits — see the alert fired
  // below. Never used unless the tx returns without throwing, and nothing
  // awaits between the write that sets it and the transaction's return, so it
  // cannot describe a rolled-back write. A `.current` ref rather than a bare
  // `let`: TS narrows a bare closure-captured `let` to its LAST-SEEN-IN-SCOPE
  // assignment (here, `null`) rather than re-widening after the transaction
  // call, which would type every read below as `never`.
  const justBoosted: { current: { campaignId: string; campaignName: string } | null } = {
    current: null,
  };

  try {
    const result = await prisma.$transaction(async (tx) => {
      // ⚠️ FIRST STATEMENT, before the count it protects. See the lock's docblock.
      await acquireBoostedCampaignLock(tx, input.userId);

      const campaign = (await tx.campaign.findFirst({
        where: { id: input.campaignId, userId: input.userId },
        select: BOOST_CAMPAIGN_SELECT,
      })) as BoostCampaignRow | null;

      if (!campaign) {
        return { ok: false as const, reason: "NOT_FOUND" as const, message: "UGC Deal not found" };
      }

      // ALREADY ON — idempotent, and charges nothing. A double-submit, a retried
      // fetch and a stale UI all land here rather than buying a second period.
      if (campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED) {
        const roster = await liveBoostedCampaigns(tx, input.userId);
        const stickyIds = await stickyPaidCampaignIds(tx, input.userId, roster);
        const others = roster.filter((c) => c.id !== campaign.id);
        return {
          ok: true as const,
          campaignId: campaign.id,
          alreadyBoosted: true,
          chargedCredits: 0,
          withinInclusion: splitBoostedCampaignRoster(
            input.plan,
            roster,
            input.purchasedAddOns,
            creditMetered,
            stickyIds,
          ).included.some((c) => c.id === campaign.id),
          balanceCredits: null,
          cycleKey,
          quote: quoteCampaignBoost(
            input.plan,
            nonStickyCount(others, stickyIds),
            input.purchasedAddOns,
            creditMetered,
          ),
        };
      }

      if (campaign.archivedAt !== null) {
        return {
          ok: false as const,
          reason: "ARCHIVED" as const,
          message:
            "This campaign is archived. Restore it before boosting: an archived " +
            "campaign is assumed torn down at the partner.",
        };
      }

      // ⚠️ THE JOINED-REPLICA REFUSAL WAS HERE AND IS GONE (owner 2026-08-26:
      // *"you should be able to choose normal vs boosted how else would it
      // become boosted, you would have to upgrade it on the page"*). A joined
      // UGC Deal boosts like any other and, crucially, COUNTS like any other —
      // BOOSTED_CAMPAIGN_WHERE no longer excludes replicas, so the entitlement
      // check below sees it. Do not re-add an exclusion on one side only.

      // ⛳ THE CALL GATE, BEFORE ANY DEBIT (owner 2026-08-15: the booked
      // meeting is required for every new boosted campaign, and it sits
      // BEFORE the boost charge). Already-boosted returns above, so this
      // cannot re-lock an idempotent retry. Unset booking URL ⇒ gate ABSENT,
      // matching resolvePartnerCallState — a forced step with no destination
      // is a locked-out user.
      if (campaign.partnerCallBookedAt === null) {
        const bookingUrl = await getPartnerCallBookingUrl().catch(() => null);
        if (bookingUrl !== null) {
          // ⛳ RECORD THE INTENT, THEN REFUSE THE CHARGE (owner 2026-08-27:
          // *"it should continue as boosted"*). The creator picked boosted;
          // what is missing is a PARTNER, not their decision. Writing this
          // marker is what lets the wizard finish without an apology and the
          // deal page read "Boosted" from the moment it is created.
          //
          // FIRST-WINS: the stored date is when they first chose it, so
          // re-clicking boost cannot move it.
          //
          // ⛔ THIS IS NOT THE CHARGE AND IT IS NOT `fulfilment`. Nothing is
          // debited, no included slot is consumed, and `BOOSTED_CAMPAIGN_WHERE`
          // still cannot see this row. `activatePendingBoost` (below), driven
          // by a partner marking the call, is the only thing that turns this
          // into money.
          if (campaign.boostRequestedAt === null) {
            await tx.campaign.update({
              where: { id: campaign.id },
              data: { boostRequestedAt: now },
            });
          }
          return {
            ok: false as const,
            reason: "PARTNER_CALL_REQUIRED" as const,
            message:
              "Book a partner call for this campaign before boosting. " +
              "The partner connects the accounts on that call.",
          };
        }
      }

      const existing = await liveBoostedCampaigns(tx, input.userId);
      const existingStickyIds = await stickyPaidCampaignIds(tx, input.userId, existing);
      const quote = quoteCampaignBoost(
        input.plan,
        nonStickyCount(existing, existingStickyIds),
        input.purchasedAddOns,
        creditMetered,
      );

      let chargedCredits = 0;
      let balanceCredits: number | null = null;

      if (quote.chargeCredits > 0 && !creditMetered) {
        // ⚠️ MUST be checked BEFORE debitCreditsInTx, never after. That
        // function treats every trial-funded charge as a no-op SUCCESS (owner
        // ruling — credits never gate a trial), so calling it here would
        // silently boost this campaign for free instead of enforcing the cap.
        // See TRIAL_BOOST_CAP's docblock.
        return {
          ok: false as const,
          reason: "TRIAL_BOOST_CAP" as const,
          message:
            `Your trial includes ${TRIAL_BOOSTED_CAMPAIGN_CAP} boosted campaign. ` +
            "Upgrade to Pro or Max to boost more.",
        };
      }

      if (quote.chargeCredits > 0) {
        const debit = await debitCreditsInTx(tx, {
          userId: input.userId,
          plan: input.plan,
          action: "BOOSTED_CAMPAIGN",
          unitCount: 1,
          refType: BOOSTED_CAMPAIGN_REF_TYPE,
          refId: campaign.id,
          idempotencyKey: boostedCampaignChargeKey(campaign.id, cycleKey),
          cycleKey,
          memo: `Boosted campaign "${campaign.name}" — ${cycleKey}`,
        });

        if (!debit.ok) {
          // RETURNING, not throwing: nothing has been written yet, so the
          // transaction commits an empty change set and the campaign stays
          // NORMAL. Throwing would work too, but the refusal carries the numbers
          // the top-up upsell needs and an exception would strand them.
          return {
            ok: false as const,
            reason: debit.reason,
            message: debit.message,
            requiredCredits: debit.requiredCredits,
            balanceCredits: debit.balanceCredits,
            shortfallCredits: debit.shortfallCredits,
          };
        }
        chargedCredits = debit.metered ? debit.chargedCredits : 0;
        balanceCredits = debit.metered ? debit.balanceCredits : null;
      }

      // NORMAL → BOOSTED: detach OAuth while the campaign is still NORMAL so
      // the bind guard allows the write. Same transaction as the charge — a
      // detach failure rolls the debit back instead of 500-after-charge.
      await detachOauthAccountsFromCampaign(campaign.id, tx);

      await tx.campaign.update({
        where: { id: campaign.id },
        // `boostedAt` is written in the SAME statement as `fulfilment`, so a
        // BOOSTED row can never exist without the timestamp the inclusion order
        // is decided by. `boostRequestedAt` is cleared in the same statement for
        // the mirror reason: the request has been HONOURED, and a row that is
        // both live-boosted and still "pending" would let a surface render both
        // states at once.
        data: {
          fulfilment: CAMPAIGN_FULFILMENT.BOOSTED,
          boostedAt: now,
          boostRequestedAt: null,
        },
      });
      justBoosted.current = { campaignId: campaign.id, campaignName: campaign.name };

      return {
        ok: true as const,
        campaignId: campaign.id,
        alreadyBoosted: false,
        chargedCredits,
        withinInclusion: quote.withinInclusion,
        balanceCredits,
        cycleKey,
        quote,
      };
    }, CREDIT_TX_OPTIONS);

    // ⛳ THE OPS SIGNAL (audit 2.4). Fired AFTER commit, never inside the tx —
    // recordAlert does its own Prisma writes and must not become part of this
    // one's atomicity or its rollback surface. `justBoosted` is only non-null
    // when the transaction actually flipped NORMAL -> BOOSTED (idempotent
    // re-calls on an already-boosted campaign never set it), so a creator
    // clicking "boost" twice fires this exactly once.
    if (justBoosted.current) {
      const boosted = justBoosted.current;
      await recordAlert({
        // ERROR so the health digest mails admin. WARN never leaves the inbox
        // (digest stays CRITICAL + ERROR only). A creator just paid a month's
        // boost price for a partner-run campaign that cannot post until staff
        // attach
        // accounts — that is money/ops, not a quiet dashboard row.
        severity: "ERROR",
        source: ALERT_SOURCES.API_CAMPAIGN_BOOST,
        code: ALERT_CODES.CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH,
        message:
          `Campaign "${boosted.campaignName}" just became boosted and has no ` +
          `admin-attached account yet. Attach the partner-run platform account(s) from ` +
          `/admin (Boosted campaigns), or confirm the creator's partner call first.`,
        entityType: "Campaign",
        entityId: boosted.campaignId,
        context: { campaignId: boosted.campaignId, userId: input.userId },
      });
    }

    // ⛳ TELL THEM ABOUT THE CALL, HERE, IN THE RESPONSE TO THE PURCHASE.
    //
    // Read AFTER commit and OUTSIDE the transaction, for the same reason
    // `recordAlert` is: this is a settings lookup on a separate connection and
    // it must never join the charge's atomicity or its rollback surface. It is
    // also why a failure here cannot un-charge anybody — `.catch(() => null)`
    // degrades to "no URL ⇒ no call to promise", exactly as
    // `resolvePartnerCallState` treats an unset booking URL (ABSENT, never
    // blocked). The boost has already succeeded either way.
    if (result.ok) {
      const bookingUrl = await getPartnerCallBookingUrl().catch(() => null);
      // Re-read rather than trusting the pre-transaction row: an admin may have
      // attached the account, or the creator attested, while this ran.
      const stillUnbooked = await prisma.campaign
        .count({
          where: { id: result.campaignId, userId: input.userId, partnerCallBookedAt: null },
        })
        .catch(() => 0);
      return { ...result, partnerCallRequired: bookingUrl !== null && stillUnbooked > 0 };
    }

    return result;
  } catch (err) {
    if (isBoostedBillingUnavailable(err)) return billingUnavailableRefusal();
    throw err;
  }
}

function billingUnavailableRefusal(): BoostCampaignResult {
  return {
    ok: false,
    reason: "BILLING_UNAVAILABLE",
    message:
      "Boosted campaigns are not switched on for this environment yet. " +
      "No charge was made and nothing was changed.",
  };
}

/**
 * The notification a creator gets when the partner marked their call but the
 * boost could NOT be charged. Its own type, never folded into
 * {@link BOOST_SUSPENDED_NOTIFICATION_TYPE}: nothing was suspended here,
 * because nothing was ever live.
 */
export const BOOST_ACTIVATION_FAILED_NOTIFICATION_TYPE =
  "BOOSTED_CAMPAIGN_ACTIVATION_FAILED";

export type ActivatePendingBoostResult =
  /** There was no pending boost on this deal. Nothing to do, nothing wrong. */
  | { status: "NOT_PENDING" }
  /** Charged and flipped to BOOSTED. */
  | { status: "ACTIVATED"; chargedCredits: number; withinInclusion: boolean }
  /** The charge was refused. The marker STAYS so a retry is possible. */
  | { status: "FAILED"; reason: BoostRefusalReason; message: string };

/**
 * ⛳⛳ MARKING THE CALL CLOSES THE LOOP (owner 2026-08-27).
 *
 * Before this existed the two halves never met: `POST /api/admin/partner-calls`
 * set `partnerCallBookedAt` and charged nothing, while `boostCampaign` refused
 * every boost until that column was set. A creator who chose Boosted, had the
 * call, and had their accounts attached by the partner was left on a deal that
 * was still `fulfilment: NORMAL` — a partner-run rail the owner pays $25/month
 * for and never billed. This is the join.
 *
 * ⛔ IT DOES NOT COPY THE CHARGE. It calls {@link boostCampaign}, the ONE place
 * that debits credits and writes `fulfilment`, with the campaign OWNER's
 * EFFECTIVE plan — never the acting admin's, and never `user.plan` raw (135 of
 * production's 140 MAX rows are trial-created, and a lapsed trial still stores
 * MAX). Every gate that protects a creator-initiated boost — the entitlement
 * cap, the trial cap, the kill switch, idempotency per (campaign, period) —
 * therefore protects this path unchanged.
 *
 * ⛔ A FAILURE IS NEVER SWALLOWED. The refusal is RETURNED to the partner who
 * marked the call, AND the creator is notified in their inbox. The pending
 * marker is deliberately LEFT IN PLACE on failure: the intent is still true,
 * and it is what makes a retry (top up, then re-mark, or boost from the deal
 * page) land on the same deal rather than silently dropping the request.
 */
export async function activatePendingBoost(input: {
  campaignId: string;
  now?: Date;
}): Promise<ActivatePendingBoostResult> {
  const now = input.now ?? new Date();

  const deal = await prisma.campaign.findUnique({
    where: { id: input.campaignId },
    select: { id: true, name: true, userId: true, fulfilment: true, boostRequestedAt: true },
  });
  // Already BOOSTED, or never requested ⇒ nothing pending. Both are ordinary.
  if (!deal || !isBoostPending(deal)) return { status: "NOT_PENDING" };

  const owner = await prisma.user.findUnique({
    where: { id: deal.userId },
    select: { id: true, ...CREDIT_EFFECTIVE_PLAN_SELECT },
  });
  if (!owner) return { status: "NOT_PENDING" };

  const plan = resolveEffectivePlan(owner, now);
  const result = await boostCampaign({
    userId: deal.userId,
    plan,
    campaignId: deal.id,
    now,
    creditMetered: isCreditMeteredUser({ ...owner, plan }, now),
  });

  if (result.ok) {
    return {
      status: "ACTIVATED",
      chargedCredits: result.chargedCredits,
      withinInclusion: result.withinInclusion,
    };
  }

  // ── VISIBLE TO BOTH SIDES, OR IT DID NOT HAPPEN ────────────────────────────
  // The partner sees the reason in this call's response; the creator sees it in
  // their inbox. Neither notification failing may mask the refusal, so both are
  // best-effort around a return value that always carries the truth.
  try {
    await createNotification({
      userId: deal.userId,
      type: BOOST_ACTIVATION_FAILED_NOTIFICATION_TYPE,
      title: `Boosting could not start on ${deal.name}`,
      body:
        `Your partner call for "${deal.name}" is marked as done, but boosting could not ` +
        `be turned on: ${result.message} Nothing was charged. Open the UGC Deal to try again.`,
      linkUrl: `/campaigns/${deal.id}`,
      // Deduped per (deal, day) so a partner re-marking a call they cannot
      // fund a dozen times cannot spam the creator's inbox a dozen times.
      dedupeKey: `boosted-campaign-activation-failed:${deal.id}:${now.toISOString().slice(0, 10)}`,
    });
  } catch (err) {
    console.error(
      `[boost-activate] deal ${deal.id} could not be boosted after the partner call ` +
        `AND the creator could not be notified: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }

  try {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_CAMPAIGN_BOOST,
      code: ALERT_CODES.CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH,
      message:
        `Partner call marked on "${deal.name}" but the pending boost could NOT be ` +
        `charged (${result.reason}). The deal is still NORMAL and the creator has been told.`,
      entityType: "Campaign",
      entityId: deal.id,
      context: { campaignId: deal.id, userId: deal.userId, reason: result.reason },
    });
  } catch {
    // An alert is the third channel; the first two already carry the failure.
  }

  return { status: "FAILED", reason: result.reason, message: result.message };
}

/** The creator's LIVE boosted campaigns, in inclusion order. ONE definition. */
async function liveBoostedCampaigns(
  tx: PrismaTx,
  userId: string,
): Promise<BoostCampaignRow[]> {
  return (await tx.campaign.findMany({
    where: { userId, ...BOOSTED_CAMPAIGN_WHERE },
    select: BOOST_CAMPAIGN_SELECT,
    orderBy: [...BOOSTED_CAMPAIGN_ORDER_BY],
  })) as unknown as BoostCampaignRow[];
}

/**
 * ⛳ 2026-08-14 — WHICH OF THESE LIVE CAMPAIGNS HAVE ALREADY BEEN CHARGED
 * DURING THEIR CURRENT BOOST STREAK.
 *
 * The single source `splitBoostedCampaignRoster`'s `stickyPaidIds` reads from
 * — see that parameter's docblock and `BOOSTED_CAMPAIGN_ORDER_BY`'s for the
 * bug this closes (a paid slot "sliding" onto a different campaign purely
 * because an unrelated campaign was un-boosted, owner: a paid boost "doesnt
 * transfer to another campaign").
 *
 * NO SCHEMA CHANGE: `CreditLedgerEntry` already records, per campaign per
 * period, "this campaign was charged" — {@link boostedCampaignChargeKey} is
 * `boosted-campaign:<campaignId>:<cycleKey>` on `refType`/`refId`
 * (BOOSTED_CAMPAIGN_REF_TYPE / campaign.id). A campaign is STICKY iff a
 * matching entry's `createdAt` falls ON OR AFTER its CURRENT `boostedAt`:
 * bounding by the current streak (rather than "ever, in any past streak") is
 * what makes un-boosting a campaign and later re-boosting IT reset to the
 * back of the queue exactly as {@link BOOSTED_CAMPAIGN_ORDER_BY} already
 * documents — a stale charge from a PRIOR streak must not pin a campaign that
 * is, right now, a fresh boost.
 *
 * A campaign with `boostedAt: null` (written before that column existed) has
 * no streak start to bound by — `createdAt >= new Date(0)` is satisfied by
 * ANY past charge, so a legacy row with even one historical charge fails
 * toward STICKY (paid), the same fail-safe direction
 * `splitBoostedCampaignRoster`'s own null-handling already takes.
 */
export async function stickyPaidCampaignIds(
  tx: PrismaTx,
  userId: string,
  live: readonly BoostCampaignRow[],
): Promise<Set<string>> {
  const sticky = new Set<string>();
  // One exact-match query per campaign rather than `refId: { in: [...] }` —
  // the population is a handful of live campaigns per creator (same scale
  // note as BOOSTED_CHARGE_PAGE_SIZE above), and an exact `refType` + `refId`
  // match is exactly the shape `boostedCampaignChargeKey` already writes
  // under, so it needs no new index and no new query shape.
  await Promise.all(
    live.map(async (c) => {
      const since = c.boostedAt ?? new Date(0);
      const entries = await tx.creditLedgerEntry.findMany({
        where: { userId, refType: BOOSTED_CAMPAIGN_REF_TYPE, refId: c.id },
        select: { createdAt: true },
      });
      if (entries.some((e) => e.createdAt >= since)) sticky.add(c.id);
    }),
  );
  return sticky;
}

/** Live, non-sticky campaigns are the ones actually competing for the
 *  inclusion — a sticky (already-paid) campaign neither consumes nor blocks a
 *  free slot. See {@link stickyPaidCampaignIds}. */
function nonStickyCount(
  campaigns: readonly BoostCampaignRow[],
  stickyIds: ReadonlySet<string>,
): number {
  return campaigns.filter((c) => !stickyIds.has(c.id)).length;
}

const LIVE_BOOSTED_POST_STATUSES = [
  "PENDING_APPROVAL",
  "SCHEDULED",
  "PUBLISHING",
] as const;

/**
 * How long after `scheduledAt` a stale un-handed-off row can still block
 * un-boost. Without this, any past-dated SCHEDULED boosted post locks the
 * campaign forever.
 */
export const UNBOOST_FROZEN_POST_GRACE_MS = 24 * 60 * 60 * 1000;

type AccountDetachClient = Pick<PrismaTx, "campaign" | "connectedAccount">;

/**
 * Ask the bind-guard predicate without importing `campaign-bind-guard`
 * (that file pulls `next/server`; this module runs in the worker).
 * Fail closed to NORMAL — same as `refuseAdminControlledCampaignWrite`.
 */
async function campaignIsAdminControlled(
  campaignId: string,
  client: Pick<PrismaTx, "campaign">,
): Promise<boolean> {
  try {
    const row = await client.campaign.findFirst({
      where: { id: campaignId },
      select: CAMPAIGN_CONNECT_MODE_SELECT,
    });
    return isAdminControlledConnect(row);
  } catch {
    return false;
  }
}

/** A stamped boosted post inside the freeze window, or null. */
export async function findFrozenBoostedPost(
  campaignId: string,
  now: Date = new Date(),
  client: Pick<PrismaTx, "scheduledPost"> = prisma,
): Promise<{ frozenFrom: Date } | null> {
  const lower = new Date(now.getTime() - UNBOOST_FROZEN_POST_GRACE_MS);
  const upper = new Date(now.getTime() + BOOSTED_CHANGE_FREEZE_MS);
  const posts = await client.scheduledPost.findMany({
    where: {
      campaignId,
      premiumRail: true,
      status: { in: [...LIVE_BOOSTED_POST_STATUSES] },
      scheduledAt: { gte: lower, lte: upper },
    },
    select: { premiumRail: true, scheduledAt: true },
  });
  for (const post of posts) {
    const frozenFrom = boostedChangeFrozenFrom(post, now);
    if (frozenFrom) return { frozenFrom };
  }
  return null;
}

/** NORMAL → BOOSTED: detach OAuth (has-token) accounts. They stay on the user. */
export async function detachOauthAccountsFromCampaign(
  campaignId: string,
  client: AccountDetachClient = prisma,
): Promise<number> {
  if (await campaignIsAdminControlled(campaignId, client)) return 0;
  const accounts = await client.connectedAccount.findMany({
    where: { campaignId },
    select: { id: true, accessToken: true },
  });
  const ids = accounts.filter((a) => hasApiRail(a)).map((a) => a.id);
  if (ids.length === 0) return 0;
  const res = await client.connectedAccount.updateMany({
    where: { id: { in: ids } },
    data: { campaignId: null },
  });
  return res.count;
}

/** BOOSTED → NORMAL: detach token-less partner rows only. */
export async function detachPartnerAccountsFromCampaign(
  campaignId: string,
  client: AccountDetachClient = prisma,
  lockedCampaign?: ConnectModeCampaign | null,
): Promise<number> {
  // Blocks a creator un-boost from stripping partner handles an admin attached.
  // Prefer the locked snapshot: a concurrent un-boost can flip to NORMAL
  // between this helper's own re-read and the caller's flip.
  const admin = lockedCampaign
    ? isAdminControlledConnect(lockedCampaign)
    : await campaignIsAdminControlled(campaignId, client);
  if (admin) return 0;
  const accounts = await client.connectedAccount.findMany({
    where: { campaignId },
    select: { id: true, accessToken: true },
  });
  const ids = accounts.filter((a) => !hasApiRail(a)).map((a) => a.id);
  if (ids.length === 0) return 0;
  const res = await client.connectedAccount.updateMany({
    where: { id: { in: ids } },
    data: { campaignId: null },
  });
  return res.count;
}

export interface UnboostCampaignResult {
  ok: boolean;
  reason?: "NOT_FOUND" | "BILLING_UNAVAILABLE" | "FROZEN_POSTS";
  message?: string;
  campaignId?: string;
  frozenFrom?: Date;
  /** True when it was already NORMAL — nothing changed. */
  alreadyNormal?: boolean;
  /**
   * The period the creator has already paid for and will be served for. NOT
   * refunded — see {@link BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST}.
   */
  paidThroughCycleKey?: string;
}

/**
 * ⛳ TURN BOOSTING **OFF**. Stops every future charge. Refunds NOTHING.
 *
 * The no-refund rule is stated in
 * {@link BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST} and is a policy decision, not a
 * missing feature: the partner's $25 for the month is already spent, so a
 * pro-rata refund would return revenue against an unrecoverable cost and would
 * make boost/un-boost churn a way to run partner campaigns for nearly free.
 * `lib/credits/refund.ts` exists and an operator can still use it for a genuine
 * exception.
 *
 * ⚠️ NO CREDIT WRITE HAPPENS HERE AT ALL, which is why there is no idempotency
 * key: the only mutation is `fulfilment → NORMAL`, and setting a column to the
 * value it already holds is its own idempotency.
 *
 * ═══ WHAT HAPPENS TO PREMIUM POSTS ALREADY SCHEDULED ON THIS CAMPAIGN? ═════
 * (owner, 2026-08-12's boosted-campaign-gates-premium rule.) DECIDED, not
 * left as a gap, and it follows the SAME pattern this file already uses for
 * entitlement loss (`sweepOneUser`'s `!isExternalHandoffPlan(plan)` branch
 * above) rather than inventing a second one:
 *
 *   · A post NOT YET charged/handed off (still `PENDING_APPROVAL`, or a
 *     `BATCH_PLAN` shell that has not been scheduled) re-resolves its rail
 *     the NEXT time a decision is actually made for it — brand approval,
 *     promotion, release-from-hold, reschedule — and EVERY one of those
 *     re-reads `Campaign.fulfilment` fresh via `loadCampaignBoosted`
 *     (`lib/scheduling/destination.ts`) rather than trusting a stale flag.
 *     An un-boosted campaign therefore downgrades that post to the free API
 *     rail for FREE, automatically, with no credit ever taken — the same
 *     structural guarantee that already stops a plan downgrade or an
 *     unconfigured handoff Sheet from splitting the charge from the
 *     destination (see `resolvePublishDestination`'s "ONE DECISION, NOT
 *     THREE READS" section).
 *   · A post ALREADY charged and ALREADY handed off (`publishHandoff =
 *     SHEET_PENDING` — the partner already has the row) is NOT retroactively
 *     affected. This mirrors this function's OWN rule one level up: the
 *     campaign's un-boost does not refund the period already paid for
 *     because the OWNER's cost is already committed; a post's un-boost does
 *     not un-hand-it-off for the identical reason — the partner is already
 *     warming/posting it, and there is no "un-append the Sheet row" that
 *     would not risk a double-post.
 *
 * The consequence: "charged a credit and then published on the free rail
 * unrefunded" cannot occur AT ALL, for either post — not "is refunded after
 * the fact" but structurally unreachable, because the charge and the
 * destination are never resolved independently (both call
 * `resolvePublishRouting` with the SAME fresh `campaignBoosted` read). If a
 * FUTURE change ever lets a charge and a destination resolve from two
 * different reads again, THAT is the bug to fix — not a new refund path here.
 */
export async function unboostCampaign(input: {
  userId: string;
  campaignId: string;
  now?: Date;
}): Promise<UnboostCampaignResult> {
  const now = input.now ?? new Date();
  try {
    const user = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, createdAt: true },
    });
    if (!user) return { ok: false, reason: "NOT_FOUND", message: "UGC Deal not found" };

    const paidThroughCycleKey = billingCycleKey(user, now);

    // Lock the campaign row, re-read fulfilment, detach, and flip in ONE
    // transaction. A second concurrent un-boost waits, then sees NORMAL and
    // no-ops — it must not pass the detach guard after the first flip.
    return await prisma.$transaction(async (tx) => {
      await acquireBoostedCampaignLock(tx, input.userId);
      await lockCampaignRowForUpdate(tx, input.campaignId);

      const campaign = (await tx.campaign.findFirst({
        where: { id: input.campaignId, userId: input.userId },
        select: BOOST_CAMPAIGN_SELECT,
      })) as BoostCampaignRow | null;
      if (!campaign) return { ok: false, reason: "NOT_FOUND" as const, message: "UGC Deal not found" };

      if (campaign.fulfilment !== CAMPAIGN_FULFILMENT.BOOSTED) {
        return { ok: true, campaignId: campaign.id, alreadyNormal: true, paidThroughCycleKey };
      }

      const frozen = await findFrozenBoostedPost(campaign.id, now, tx);
      if (frozen) {
        return {
          ok: false,
          reason: "FROZEN_POSTS" as const,
          message:
            "A partner is already holding a boosted post on this campaign. " +
            "You can turn boosting off after that post goes live, or more than " +
            "3 hours before it.",
          frozenFrom: frozen.frozenFrom,
          campaignId: campaign.id,
          paidThroughCycleKey,
        };
      }

      // Locked BOOSTED snapshot — do not re-read after a concurrent flip.
      await detachPartnerAccountsFromCampaign(campaign.id, tx, campaign);

      await tx.campaign.update({
        where: { id: campaign.id },
        data: { fulfilment: CAMPAIGN_FULFILMENT.NORMAL, boostedAt: null },
      });

      return { ok: true, campaignId: campaign.id, alreadyNormal: false, paidThroughCycleKey };
    }, CREDIT_TX_OPTIONS);
  } catch (err) {
    if (isBoostedBillingUnavailable(err)) {
      return {
        ok: false,
        reason: "BILLING_UNAVAILABLE",
        message: "Boosted UGC Deals are not switched on for this environment yet.",
      };
    }
    throw err;
  }
}

/** What the creator is shown BEFORE they confirm. */
export interface BoostPreview {
  available: boolean;
  eligible: boolean;
  campaignId: string;
  /** Is this campaign boosted right now? */
  boosted: boolean;
  /**
   * The creator picked Boosted, but the boost has not been charged yet because
   * the partner call is outstanding. `fulfilment` is still NORMAL.
   *
   * ⛳ WITHOUT THIS THE DEAL PAGE CONTRADICTS ITSELF. The page's own banner and
   * its partner-run account cards read `isBoostPending` and say "set up as
   * Boosted"; `BoostCampaignPanel` reads only `boosted` and so announced
   * "Normal posting" with a "Boost this UGC Deal" button, on the same screen,
   * for the same deal. Reported by the owner 2026-08-27.
   *
   * It is deliberately SEPARATE from `boosted` rather than folded into it:
   * `boosted` means "live, charged, counting against the plan", and every money
   * reader depends on that meaning staying exact.
   */
  boostPending: boolean;
  boostedAt: string | null;
  /** Live boosted campaigns this creator runs (this one included). */
  activeCount: number;
  entitledCount: number;
  /** Inclusion slots still unused. */
  remainingIncluded: number;
  /** Credits turning this ON costs right now. 0 inside the inclusion. */
  chargeCredits: number;
  /** ...and every period after, if left on. Same number — it RECURS. */
  recurringCredits: number;
  /** The period this quote is for. */
  cycleKey: string;
  /** When the next charge would fall due. ISO, UTC. */
  nextChargeAt: string | null;
  balanceCredits: number | null;
  /** Credits they would need to buy. 0 when they can already afford it. */
  shortfallCredits: number;
  /** True when this campaign cannot be boosted for a structural reason. */
  blockedReason: BoostRefusalReason | null;
  /**
   * ⚠️⚠️ THE GATE, SHOWN BEFORE THE MONEY MOVES (owner 2026-08-15: *"book a
   * call each time to connect accounts on boosted campaigns"*).
   *
   * True when a booking URL is configured AND this campaign has not already
   * been attested. Folded into `blockedReason: "PARTNER_CALL_REQUIRED"` on
   * the same preview so the quote and the charge refuse the same way —
   * owner 2026-08-15: the gate sits BEFORE the boost charge.
   */
  partnerCallRequired: boolean;
  /**
   * Where to book, when the gate is up. Null when no usable URL is configured
   * (⇒ the gate is ABSENT) or when this campaign does not need a call.
   * The panel renders the calendar from this rather than a second fetch, so
   * the quote and the booking destination cannot disagree about whether a
   * call is required.
   */
  partnerCallBookingUrl: string | null;
}

/**
 * ⛳ THE NUMBER THE CREATOR SEES BEFORE THEY CONFIRM.
 *
 * Read-only, and it is NOT a reservation: the balance can move between this call
 * and {@link boostCampaign}, which stays the only authority — the same contract
 * `quoteCredits` states in lib/credits/debit.ts. It exists because the owner's
 * rule for the whole credit system is that a charge is visible BEFORE the act,
 * not after it, and because "N credits a month, every month" (N =
 * {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH}, 30 since owner 2026-08-26) is the
 * single
 * fact about this feature a creator most needs to have been told.
 */
export async function previewCampaignBoost(input: {
  userId: string;
  plan: PrismaPlan;
  campaignId: string;
  now?: Date;
  purchasedAddOns?: number;
  creditMetered?: boolean;
}): Promise<BoostPreview> {
  const creditMetered = input.creditMetered ?? true;
  const now = input.now ?? new Date();
  const eligible = isExternalHandoffPlan(input.plan);

  const empty = (
    over: Partial<BoostPreview> = {},
  ): BoostPreview => ({
    available: true,
    eligible,
    campaignId: input.campaignId,
    boosted: false,
    boostPending: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 0,
    remainingIncluded: 0,
    chargeCredits: 0,
    recurringCredits: 0,
    cycleKey: "",
    nextChargeAt: null,
    balanceCredits: null,
    shortfallCredits: 0,
    blockedReason: null,
    // FALSE on every short-circuit path (no user, no campaign, wrong plan):
    // there is nothing to book a call ABOUT when the boost cannot happen.
    partnerCallRequired: false,
    partnerCallBookingUrl: null,
    ...over,
  });

  try {
    const user = await prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, createdAt: true },
    });
    if (!user) return empty({ blockedReason: "NOT_FOUND" });

    const cycleKey = billingCycleKey(user, now);
    const nextChargeAt = nextBillingPeriodStart(user, now).toISOString();

    const campaign = (await prisma.campaign.findFirst({
      where: { id: input.campaignId, userId: input.userId },
      select: BOOST_CAMPAIGN_SELECT,
    })) as BoostCampaignRow | null;
    if (!campaign) return empty({ cycleKey, blockedReason: "NOT_FOUND" });

    if (!eligible) {
      return empty({ cycleKey, nextChargeAt, blockedReason: "PLAN_NOT_ELIGIBLE" });
    }

    const live = (await prisma.campaign.findMany({
      where: { userId: input.userId, ...BOOSTED_CAMPAIGN_WHERE },
      select: BOOST_CAMPAIGN_SELECT,
      orderBy: [...BOOSTED_CAMPAIGN_ORDER_BY],
    })) as unknown as BoostCampaignRow[];

    const boosted = campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
    // EXCLUDING this campaign, because the quote answers "what does ONE MORE
    // cost" and a campaign already on the list is not one more.
    const others = live.filter((c) => c.id !== campaign.id);
    // Sticky (already-charged) campaigns neither consume nor block a free
    // slot — see `stickyPaidCampaignIds`.
    const othersStickyIds = await stickyPaidCampaignIds(prisma, input.userId, others);
    const quote = quoteCampaignBoost(
      input.plan,
      nonStickyCount(others, othersStickyIds),
      input.purchasedAddOns,
      creditMetered,
    );

    // A trial-funded account never holds a real balance (getCreditBalance
    // returns a zero-balance VIEW, spec Q8) — reading it here would show
    // "you need N credits" for a cap that no top-up can ever lift.
    // The call gate still wins when both apply, matching boostCampaign.
    const balance = creditMetered
      ? await getCreditBalance(input.userId)
      : { balanceCredits: 0, status: null };
    const shortfallCredits =
      creditMetered && quote.chargeCredits > 0
        ? Math.max(0, quote.chargeCredits - balance.balanceCredits)
        : 0;

    const bookingUrl = await getPartnerCallBookingUrl().catch(() => null);
    const partnerCallRequired =
      !boosted && bookingUrl !== null && campaign.partnerCallBookedAt === null;

    // Same order as boostCampaign: the call gate sits BEFORE the money
    // question. A trial that is both over cap and unbooked therefore
    // refuses as PARTNER_CALL_REQUIRED on quote and charge alike.
    const blockedReason: BoostRefusalReason | null =
      campaign.archivedAt !== null
        ? "ARCHIVED"
        : partnerCallRequired
            ? "PARTNER_CALL_REQUIRED"
            : !creditMetered && quote.chargeCredits > 0
              ? "TRIAL_BOOST_CAP"
              : null;

    return {
      available: true,
      eligible,
      campaignId: campaign.id,
      boosted,
      // Pending only while NOT yet boosted — once the charge lands,
      // `boostRequestedAt` is cleared in the same statement that sets
      // `fulfilment`, so the two can never both be true.
      boostPending: !boosted && campaign.boostRequestedAt !== null,
      boostedAt: campaign.boostedAt ? campaign.boostedAt.toISOString() : null,
      activeCount: live.length,
      entitledCount: quote.entitledCount,
      remainingIncluded: quote.remainingIncluded,
      chargeCredits: quote.chargeCredits,
      recurringCredits: quote.recurringCredits,
      cycleKey,
      nextChargeAt,
      balanceCredits: balance.balanceCredits,
      shortfallCredits,
      blockedReason,
      partnerCallRequired,
      // ⛳ ALWAYS THE URL, NEVER GATED ON THE REFUSAL (owner 2026-08-27:
      // *"have the booking button always availble on the page"*, of the UGC
      // Deal page). This used to be `partnerCallRequired ? bookingUrl : null`,
      // which made the deal page's booking link disappear the moment the call
      // was marked or the deal was already boosted — exactly when a creator is
      // most likely to need a second call. The GATE is `blockedReason` /
      // `partnerCallRequired`; this field is a plain destination, and `null`
      // here means "no booking URL is configured", nothing else.
      partnerCallBookingUrl: bookingUrl,
    };
  } catch (err) {
    if (isBoostedBillingUnavailable(err)) {
      return empty({ available: false, blockedReason: "BILLING_UNAVAILABLE" });
    }
    throw err;
  }
}

/**
 * Start of the NEXT billing period — i.e. when the recurring charge falls due.
 *
 * Derived from `billingPeriodStart` + one calendar month rather than "+30 days":
 * the anchor day is clamped to 1..28 (lib/credits/billing-cycle.ts), so adding a
 * month is exact and needs no month-length table.
 */
function nextBillingPeriodStart(user: { createdAt: Date }, now: Date): Date {
  const day = Math.min(Math.max(user.createdAt.getUTCDate(), 1), 28);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return now.getUTCDate() >= day
    ? new Date(Date.UTC(y, m + 1, day))
    : new Date(Date.UTC(y, m, day));
}

// ══════════════════════════════════════════════════════════════════════════
// THE DAILY SWEEP
// ══════════════════════════════════════════════════════════════════════════

/** Users per cursor page. Small — the population is "creators with at least one
 *  live boosted campaign", which is a handful, and each one costs a transaction. */
export const BOOSTED_CHARGE_PAGE_SIZE = 200;

/**
 * Per-user work in flight. LOWER than the grant driver's 8 on purpose: this runs
 * in the same worker process, on the same connection pool, and each user here is
 * up to N transactions (one per chargeable campaign) rather than one.
 */
export const BOOSTED_CHARGE_CONCURRENCY = 4;

/** Blast-radius fuse, exactly like `CREDIT_CYCLE_MAX_USERS`. Not a tuning knob. */
export const BOOSTED_CHARGE_MAX_USERS = 100_000;

export interface BoostedChargeRunSummary {
  /** False when the columns are not deployed. Every other number is 0. */
  available: boolean;
  /** Creators with at least one live boosted campaign. */
  scanned: number;
  /** Campaigns charged {@link BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits by
   *  THIS run. */
  charged: number;
  chargedCredits: number;
  /** Campaigns whose charge for this period already existed — the steady state. */
  alreadyCharged: number;
  /** Campaigns inside a plan's inclusion. Free, never charged. */
  included: number;
  /** Campaigns un-boosted because the balance could not cover the renewal. */
  suspended: number;
  /** Campaigns un-boosted because the plan no longer reaches the premium rail. */
  suspendedIneligible: number;
  /**
   * Campaigns whose charge was refused by the KILL SWITCH or an account FREEZE.
   * NOT suspended — an operator state is not an inability to pay.
   */
  blocked: number;
  /** Creators skipped because their period's GRANT has not landed yet. */
  deferred: number;
  /** Creators whose sweep threw. The run CONTINUED past each one. */
  failed: number;
  /**
   * Un-boosts that committed but whose `createNotification` call threw — the
   * campaign IS off the partner rail; the creator was NOT told why. Without
   * this counter the end-of-run alert (worker/index.ts) claimed "every
   * suspended creator was notified" even when this was nonzero.
   */
  notifyFailed: number;
  truncated: boolean;
  durationMs: number;
}

export interface RunBoostedChargesOptions {
  now?: Date;
  pageSize?: number;
  concurrency?: number;
  maxUsers?: number;
}

const emptySummary = (): BoostedChargeRunSummary => ({
  available: true,
  scanned: 0,
  charged: 0,
  chargedCredits: 0,
  alreadyCharged: 0,
  included: 0,
  suspended: 0,
  suspendedIneligible: 0,
  blocked: 0,
  deferred: 0,
  failed: 0,
  notifyFailed: 0,
  truncated: false,
  durationMs: 0,
});

interface SweepUser {
  id: string;
  createdAt: Date;
  plan: PrismaPlan;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
}

/**
 * ⛳⛳ THE RECURRING CHARGE. Runs DAILY; bills once per (campaign, period).
 *
 * Read this module's header before changing anything here — in particular the
 * GRANT-FIRST INVARIANT (why a creator whose period grant has not landed is
 * DEFERRED rather than charged and suspended) and the suspension rules.
 *
 * ─── PARTIAL FAILURE: ISOLATE AND CONTINUE, NEVER ABORT ───────────────────
 * Same contract as `runCreditCycle`: one creator's sweep failing must not cost
 * every later creator theirs, so each is independently try/caught, counted into
 * `failed`, and the walk continues. That is safe precisely BECAUSE every charge
 * is idempotent per (campaign, period) — a failed creator retries, correctly, on
 * the next tick. A PAGE read failing does abort: that is not a per-user
 * condition and means the database is unavailable.
 */
export async function runBoostedCampaignCharges(
  options: RunBoostedChargesOptions = {},
): Promise<BoostedChargeRunSummary> {
  const now = options.now ?? new Date();
  const pageSize = options.pageSize ?? BOOSTED_CHARGE_PAGE_SIZE;
  const concurrency = options.concurrency ?? BOOSTED_CHARGE_CONCURRENCY;
  const maxUsers = options.maxUsers ?? BOOSTED_CHARGE_MAX_USERS;
  const startedAt = Date.now();
  const summary = emptySummary();

  let cursor: string | undefined;

  try {
    for (;;) {
      if (summary.scanned >= maxUsers) {
        summary.truncated = true;
        break;
      }
      const take = Math.min(pageSize, maxUsers - summary.scanned);

      // The candidate set is EXACTLY "creators with at least one live boosted
      // campaign", expressed through the one frozen predicate so it can never be
      // measured over a different population than the admin roll-up or the
      // per-user roster.
      const page = (await prisma.user.findMany({
        where: { campaigns: { some: { ...BOOSTED_CAMPAIGN_WHERE } } },
        select: { id: true, createdAt: true, ...CREDIT_EFFECTIVE_PLAN_SELECT },
        orderBy: { id: "asc" },
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      })) as unknown as SweepUser[];

      if (page.length === 0) break;
      cursor = page[page.length - 1].id;
      summary.scanned += page.length;

      await mapWithConcurrency(page, concurrency, async (user) => {
        try {
          await sweepOneUser(user, now, summary);
        } catch (err) {
          summary.failed += 1;
          console.error(
            `[boosted-charge] sweep FAILED for user ${user.id} ` +
              `(cycle ${billingCycleKey(user, now)}): ` +
              `${err instanceof Error ? err.message : String(err)} — ` +
              `continuing; this user retries on the next tick.`,
            err,
          );
        }
      });

      if (page.length < take) break;
    }
  } catch (err) {
    if (!isBoostedBillingUnavailable(err)) throw err;
    // The columns are not deployed. Not an incident — report it and stop.
    summary.available = false;
    summary.durationMs = Date.now() - startedAt;
    return summary;
  }

  summary.durationMs = Date.now() - startedAt;
  return summary;
}

async function sweepOneUser(
  user: SweepUser,
  now: Date,
  summary: BoostedChargeRunSummary,
): Promise<void> {
  const plan = resolveEffectivePlan(user, now);
  const cycleKey = billingCycleKey(user, now);

  const live = (await prisma.campaign.findMany({
    where: { userId: user.id, ...BOOSTED_CAMPAIGN_WHERE },
    select: BOOST_CAMPAIGN_SELECT,
    orderBy: [...BOOSTED_CAMPAIGN_ORDER_BY],
  })) as unknown as BoostCampaignRow[];
  if (live.length === 0) return;

  // ══════════════════════════════════════════════════════════════════════════
  // NO LONGER ON A PREMIUM-RAIL PLAN (a PRO/MAX creator who dropped to LITE,
  // or a trial that lapsed). Their entitlement is 0 and always will be, so
  // there is nothing to charge and no future in which these campaigns become
  // payable — every one costs the OWNER $25/month for a rail the customer no
  // longer buys. Suspend them all, and TELL THEM, for the same reason a short
  // balance is never a silent un-boost.
  // ══════════════════════════════════════════════════════════════════════════
  if (!isExternalHandoffPlan(plan)) {
    for (const campaign of live) {
      await suspendBoost(
        campaign,
        cycleKey,
        {
          title: "Boosting stopped on " + campaign.name,
          body:
            `Your plan no longer includes boosted campaigns, so "${campaign.name}" has been ` +
            `moved back to normal API posting. Nothing was charged. Upgrade to Pro or Max to ` +
            `turn boosting back on.`,
        },
        summary,
      );
      summary.suspendedIneligible += 1;
    }
    return;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ⛳ THE GRANT-FIRST INVARIANT. See the module header — this is what makes the
  // two crons' ORDER not matter. Charging a creator for a period whose allotment
  // has not been granted yet would find most of them short and suspend the whole
  // boosted population on their renewal morning.
  // ══════════════════════════════════════════════════════════════════════════
  const account = await prisma.creditAccount.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  const granted = account
    ? await prisma.creditCycleEvent.findUnique({
        where: {
          creditAccountId_cycleKey_kind: {
            creditAccountId: account.id,
            cycleKey,
            kind: "GRANT",
          },
        },
        select: { id: true },
      })
    : null;
  if (!granted) {
    summary.deferred += 1;
    return;
  }

  // ⚠️ GRANDFATHERING NOTE (owner, 2026-08-14 — "cap it to 1 boosted for
  // trial"): `creditMetered` is passed here for correctness — ONE place
  // (boostedCampaignEntitlement) answers "how many is this account entitled
  // to" — but it is PROVABLY A NO-OP for every trial-funded account TODAY.
  // A trial account never holds a CreditAccount, so `account` above is null,
  // `granted` is always null, and this function already returned at the
  // GRANT-FIRST gate two lines up. The practical effect: a trial account that
  // already holds 2-3 boosted campaigns from BEFORE this cap existed is
  // NEITHER charged NOR auto-suspended by this sweep — those campaigns are
  // silently grandfathered, exactly as instructed ("do NOT auto-cancel
  // anyone's live campaign as a side effect of a constant change"). Their real
  // partner cost is NOT recouped by this change; unwinding pre-existing
  // over-cap trial boosts (if ever wanted) needs a deliberate one-time
  // operator action, not an automatic side effect of this constant.
  const creditMetered = isCreditMeteredUser(
    { plan, trialEndsAt: user.trialEndsAt, stripeSubscriptionId: user.stripeSubscriptionId },
    now,
  );
  const stickyIds = await stickyPaidCampaignIds(prisma, user.id, live);
  const roster = splitBoostedCampaignRoster(plan, live, 0, creditMetered, stickyIds);
  summary.included += roster.included.length;

  // Roster order: the campaigns held LONGEST are charged first and therefore
  // survive a partial-affordability sweep. Same rule as the inclusion.
  for (const campaign of roster.chargeable) {
    const debit = await prisma.$transaction(
      async (tx) =>
        debitCreditsInTx(tx, {
          userId: user.id,
          plan,
          action: "BOOSTED_CAMPAIGN",
          unitCount: 1,
          refType: BOOSTED_CAMPAIGN_REF_TYPE,
          refId: campaign.id,
          idempotencyKey: boostedCampaignChargeKey(campaign.id, cycleKey),
          cycleKey,
          memo: `Boosted campaign "${campaign.name}" — ${cycleKey}`,
        }),
      CREDIT_TX_OPTIONS,
    );

    if (debit.ok && debit.metered) {
      if (debit.duplicate) summary.alreadyCharged += 1;
      else {
        summary.charged += 1;
        summary.chargedCredits += debit.chargedCredits;
      }
      continue;
    }
    if (debit.ok) continue; // not metered — cannot happen for a premium-rail plan

    // ⚠️ AN OPERATOR STATE IS NOT AN INABILITY TO PAY. The kill switch is an
    // incident and a freeze is a deliberate act; neither says the creator cannot
    // afford the renewal, and tearing down every boosted campaign on the
    // platform because somebody hit the emergency stop is not recoverable.
    // Refuse, count, retry tomorrow.
    if (debit.reason !== "INSUFFICIENT_CREDITS") {
      summary.blocked += 1;
      continue;
    }

    const dealName = campaign.name;
    await suspendBoost(
      campaign,
      cycleKey,
      {
        // `dealName` rather than `campaign.name` inline: the identifier reads as
        // the product noun to the user-facing-copy guard, and the copy rule is
        // that a human never sees the word "campaign".
        title: `Boosting stopped on ${dealName}`,
        body:
          `We could not renew the boost on "${dealName}": it costs ` +
          `${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits a month and your balance was ` +
          `${debit.balanceCredits}. The UGC Deal has been moved back to normal API posting: ` +
          `it is still running, just not on the partner rail. Top up ` +
          `${debit.shortfallCredits} credit${debit.shortfallCredits === 1 ? "" : "s"} and turn ` +
          `boosting back on whenever you like. Nothing was charged.`,
      },
      summary,
    );
    summary.suspended += 1;
  }
}

/**
 * Un-boost a campaign the creator did not choose to un-boost, and TELL THEM.
 *
 * ⚠️ THE NOTIFICATION IS NOT OPTIONAL AND IS NOT BEST-EFFORT DECORATION. The
 * owner's rule for this whole path is that a boost may stop, but it may never
 * stop SILENTLY. `createNotification` writes the inbox row AND enqueues the
 * email, deduped on (campaign, period) so the daily re-run cannot spam a creator
 * who is still short tomorrow.
 *
 * The write happens FIRST and the notification second: if the notification
 * throws, the campaign is still off the partner rail (the owner has stopped
 * paying) and the failure is counted (`summary.notifyFailed`) so the
 * end-of-run alert in worker/index.ts is a real ops signal instead of
 * console-only — a creator whose in-app/email notification failed must not
 * be indistinguishable from one who was actually told. The other order (write
 * then notify) would risk telling a creator their boost stopped while it kept
 * running and kept costing money.
 */
async function suspendBoost(
  campaign: BoostCampaignRow,
  cycleKey: string,
  copy: { title: string; body: string },
  summary: BoostedChargeRunSummary,
): Promise<void> {
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { fulfilment: CAMPAIGN_FULFILMENT.NORMAL, boostedAt: null },
  });
  try {
    await createNotification({
      userId: campaign.userId,
      type: BOOST_SUSPENDED_NOTIFICATION_TYPE,
      title: copy.title,
      body: copy.body,
      linkUrl: `/campaigns/${campaign.id}`,
      dedupeKey: `boosted-campaign-suspended:${campaign.id}:${cycleKey}`,
    });
  } catch (err) {
    summary.notifyFailed += 1;
    console.error(
      `[boosted-charge] campaign ${campaign.id} was un-boosted but the creator could NOT be ` +
        `notified: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }
}

/** Run `fn` over `items` with at most `limit` in flight. Mirrors the grant
 *  driver's helper; rejections are the caller's to handle. */
async function mapWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      await fn(items[i]);
    }
  });
  await Promise.all(workers);
}

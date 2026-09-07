/**
 * `/api/campaigns/boosted-picker` — the server side of the one-time "you have
 * free boosted campaign slots, pick which campaigns get them" screen.
 *
 *   GET   the creator's real entitlement + their own live campaigns, each
 *         marked whether it is already boosted
 *   POST  apply a selection — routes through `boostCampaign`, the SAME and
 *         ONLY charging path `/api/campaigns/[id]/boost` uses. This route
 *         adds NO second way to set `fulfilment = BOOSTED`.
 *
 * ═══ SERVER-AUTHORITATIVE, ON PURPOSE ═══════════════════════════════════════
 * `lib/plan/boosted-slot-picker.ts`'s notification (and any client copy) is
 * UX only. This route re-derives `boostedCampaignEntitlement` itself from the
 * caller's session-resolved EFFECTIVE plan + `creditMetered` — never from a
 * client-supplied count — and refuses a selection larger than the REMAINING
 * allowance (entitlement minus campaigns already boosted), exactly the same
 * discipline `reconcileDowngrade` (lib/campaign-archive.ts) applies to its own
 * client-supplied `keepIds`.
 *
 * ⚠️ REMAINING, NOT TOTAL — the 2026-08-15 fix. This used to compare the
 * selection against the TOTAL entitlement, which let a creator who had
 * already used every included slot (elsewhere, or on an earlier visit here)
 * pick MORE "free" campaigns than were actually left. `boostCampaign` prices
 * every one of those correctly against the REMAINING count (the same
 * arithmetic `quoteCampaignBoost` uses) — so the route and the quoter
 * disagreed about what the selection would cost, and the disagreement always
 * favoured a silent charge on a screen that promised "free". See the POST
 * handler for the fix and the regression tests in `__tests__/route.test.ts`.
 *
 * ═══ WITHIN THE ALLOWANCE MEANS FREE, NOT "PRICED AT 50" ════════════════════
 * This screen's entire point is "these are the campaigns your plan already
 * pays for". Unlike the general boost route (which will happily charge 50
 * credits for a campaign beyond the inclusion, with its own confirm step),
 * this one REFUSES any selection beyond the real REMAINING allowance rather
 * than silently spending the creator's credits on a screen that never showed
 * them a price. A creator who wants to pay for an EXTRA boosted campaign uses
 * the individual campaign page (`BoostCampaignPanel`), where the cost is
 * quoted and confirmed.
 *
 * ═══ ON THE STICKY RE-CHARGE, FOR A CAMPAIGN THIS BUG AFFECTED ═════════════
 * `stickyPaidCampaignIds` (lib/plan/boosted-campaign-billing.ts) pins any
 * campaign with a real, already-written `CreditLedgerEntry` as chargeable
 * forever, and unboosting refunds nothing (`BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST`).
 * DECISION: that stays exactly as it is, including for a campaign this bug
 * pushed through before this fix shipped. The charge itself was NOT wrong —
 * `boostCampaign` re-reads live state per call and only ever debits when the
 * REAL remaining allowance was genuinely 0, so a campaign charged through
 * this route really was the creator's Nth boosted campaign beyond their
 * plan's real inclusion, and the rate table's price for that month is the
 * correct price for it (30 credits/month today; it was 50 when this bug ran).
 * The bug was CONSENT, not ARITHMETIC: this screen let that charge happen
 * without ever showing a price. The fix for consent is refusing the request
 * before `boostCampaign` runs (below) — after this change, a selection this
 * route accepts can never cost anything, so this class of sticky charge
 * cannot recur. Any already-written charge from before this fix shipped is a
 * production-data question (refund it or don't) for the owner to decide, not
 * a code path to add here — this route has no privileged access to reverse a
 * ledger entry, and guessing would be worse than asking.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import {
  boostCampaign,
  isBoostedBillingUnavailable,
} from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  boostedCampaignCeilingEntitlement,
  boostedCampaignEntitlement,
  BOOSTED_CAMPAIGN_WHERE,
  includedCountForWire,
  planBoostCapMessage,
} from "@/lib/plan/boosted-campaigns";

export async function GET() {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ⚠️ `!trialFunded`, NOT `creditMetered`, SINCE 2026-08-31. Everything the
  // boosted path does with this flag is the TRIAL CAP — the one included
  // campaign, the `TRIAL_BOOST_CAP` refusal, and skipping the balance read for
  // a ceiling no top-up can lift. `isCreditMeteredUser` answered "is this not a
  // trial?" only as a side effect of the trial being outside the credit system;
  // the owner put the trial back on credits (*"but still issue credits"*), so
  // it now says `true` for a trialing MAX. Passing it would hand every trial
  // MAX's full inclusion of three boosted campaigns, each with a real partner
  // cost. `trialFunded` asks the question this path actually means, and keeps
  // the boosted domain behaving exactly as it did before credits came back.
  const boostedNotTrial = !trialFunded;

  const entitledCount = boostedCampaignEntitlement(plan, 0, boostedNotTrial);
  // ⛔ A SECOND, DIFFERENT NUMBER. `entitledCount` is how many are FREE (Pro
  // 1); this is how many they may HAVE (Pro 3). The picker only ever spends
  // free slots, but the page needs the ceiling to know whether "boost another
  // for 30 credits a month" is still true or whether the answer is Max.
  const ceilingCount = boostedCampaignCeilingEntitlement(plan, 0, boostedNotTrial);

  try {
    // The creator's OWN, live campaigns — the population this ONBOARDING
    // picker offers. Joined brand/community replicas stay out of THIS LIST on
    // purpose: the picker is the "which of your own deals do you want on the
    // rail" step. Since 2026-08-26 a joined deal CAN be boosted, just not from
    // here (its own page, or the join wizard's Step 1).
    const [campaigns, usedIncluded] = await Promise.all([
      prisma.campaign.findMany({
        where: { userId, archivedAt: null, masterCampaignId: null },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, color: true, fulfilment: true },
      }),
      // ⛳ THE LIVE "how many slots are already gone" FIGURE, measured with the
      // ONE counting predicate so it can never disagree with what the charge
      // path prices against. Joined boosted deals ARE included here, because
      // they are billed (BOOSTED_CAMPAIGN_WHERE).
      prisma.campaign.count({ where: { userId, ...BOOSTED_CAMPAIGN_WHERE } }),
    ]);

    return NextResponse.json({
      available: true,
      eligible: entitledCount > 0,
      // ⛳ Infinity → null, EXPLICITLY, on BOTH numbers — but only the CEILING
      // is ever unbounded now. MAX's INCLUSION became a plain 3 on 2026-09-01
      // (owner: *"3 boosted ugc deals are included in the subscription … theres
      // no cap of how many they can pay for"*), so `entitledCount` crosses as a
      // real number and `ceilingCount` is the one that becomes `null`. Mapped
      // rather than left to `JSON.stringify`, which would turn Infinity into
      // `null` by accident. See BoostPreview.entitledCount for why `?? 0` on
      // the far side is banned.
      entitledCount: includedCountForWire(entitledCount),
      ceilingCount: includedCountForWire(ceilingCount),
      usedIncluded,
      campaigns: campaigns.map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        // ⛔ `fulfilment` RAW, DELIBERATELY — THIS IS A GATE, NOT A MARK. The
        // picker page splits on it: `!boosted` is the list of deals the free
        // included slot may be SPENT on. Widening it to include a pending
        // boost would remove those deals from the picker, which is a change to
        // what a creator may charge, not to what a screen says. Escalated
        // (2026-08-27) rather than changed here — note the gap it leaves: a
        // deal already awaiting its partner call still appears as pickable.
        boosted: c.fulfilment === "BOOSTED",
      })),
    });
  } catch (err) {
    if (isBoostedBillingUnavailable(err)) {
      return NextResponse.json({
        available: false,
        eligible: false,
        entitledCount: 0,
        ceilingCount: 0,
          usedIncluded: 0,
        campaigns: [],
      });
    }
    throw err;
  }
}

const bodySchema = z.object({
  // Empty array is the explicit "skip / choose nothing" case — always valid.
  boostIds: z.array(z.string().min(1)).max(50),
});

export async function POST(req: NextRequest) {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ⛔ NOT WHILE LOGGED IN AS SOMEBODY ELSE (admin "Log in as").
  //
  // The SIBLING door already refuses this: `POST /api/campaigns/[id]/boost`
  // calls the same guard (that file, ~:161). This route reaches the SAME
  // `boostCampaign` — it is the same one-way flip of `fulfilment`, it consumes
  // the same included slot the owner then pays the partner for, and the
  // creator cannot undo it (un-boost is admin-only, owner 2026-08-26). Two
  // doors onto one charging path must answer the act-as question the same way,
  // or the wall is decoration: an admin refused at the deal page just opens
  // the picker.
  //
  // Placed AFTER `requireCreatorWithPlan` so an anonymous or non-creator caller
  // still gets its 401/403 — the act-as answer is only interesting once we know
  // there is a creator being acted upon.
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  // ⚠️ `!trialFunded`, NOT `creditMetered`, SINCE 2026-08-31. Everything the
  // boosted path does with this flag is the TRIAL CAP — the one included
  // campaign, the `TRIAL_BOOST_CAP` refusal, and skipping the balance read for
  // a ceiling no top-up can lift. `isCreditMeteredUser` answered "is this not a
  // trial?" only as a side effect of the trial being outside the credit system;
  // the owner put the trial back on credits (*"but still issue credits"*), so
  // it now says `true` for a trialing MAX. Passing it would hand every trial
  // MAX's full inclusion of three boosted campaigns, each with a real partner
  // cost. `trialFunded` asks the question this path actually means, and keeps
  // the boosted domain behaving exactly as it did before credits came back.
  const boostedNotTrial = !trialFunded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid boostIds" }, { status: 400 });
  }

  const entitledCount = boostedCampaignEntitlement(plan, 0, boostedNotTrial);
  const ceilingCount = boostedCampaignCeilingEntitlement(plan, 0, boostedNotTrial);
  const ids = Array.from(new Set(parsed.data.boostIds));

  // ⛔ REGRESSION (the 150-credit bug): this used to refuse only
  // `ids.length > entitledCount` — the TOTAL allowance. A campaign already
  // boosted (from a previous visit here, or boosted directly from
  // BoostCampaignPanel) already spent part of that allowance, so comparing
  // against the total let a creator with every slot already used pick MORE
  // "free" campaigns than were actually left. Each of those then went through
  // `boostCampaign` below, which prices correctly against the REMAINING count
  // (same arithmetic as `quoteCampaignBoost`) — so the picker silently
  // produced a real charge (the boost price × however many were over) on a
  // screen
  // that said "N free included" and never showed a price. Comparing against
  // REMAINING here closes the gap: the route and the quoter now agree, and a
  // selection this route accepts can never cost anything.
  const alreadyBoostedIds = await prisma.campaign.findMany({
    where: { userId, ...BOOSTED_CAMPAIGN_WHERE },
    select: { id: true },
  });
  const remainingIncluded = Math.max(0, entitledCount - alreadyBoostedIds.length);

  // SERVER-AUTHORITATIVE refusal — never trust the client's count. Re-derived
  // from the session's own effective plan and live campaign state, not
  // anything the request body said.
  if (ids.length > remainingIncluded) {
    return NextResponse.json(
      {
        error:
          entitledCount === 0
            ? "Your plan doesn't include any free boosted campaigns."
            : remainingIncluded === 0
              ? // ⛳ TWO ANSWERS, BECAUSE THERE ARE TWO LIMITS. Out of FREE
                // slots but under the ceiling, there IS another to buy (Pro's
                // 2nd and 3rd, 30 credits a month, from that deal's own page).
                // At the ceiling there is not, and the answer is Max — the
                // same shared sentence the deal page prints, so this route and
                // that screen cannot disagree.
                alreadyBoostedIds.length >= ceilingCount
                ? planBoostCapMessage(ceilingCount)
                : `You've already used all ${entitledCount} of your plan's included boosted ` +
                  `campaign${entitledCount === 1 ? "" : "s"}. Boosting another costs ` +
                  `${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits a month — do that from that ` +
                  `campaign's own page.`
              : `You can pick at most ${remainingIncluded} more included boosted ` +
                `campaign${remainingIncluded === 1 ? "" : "s"}. You selected ${ids.length}.`,
        entitledCount: includedCountForWire(entitledCount),
        remainingIncluded: includedCountForWire(remainingIncluded),
      },
      { status: 400 },
    );
  }

  // Route every selection through the ONE charging path. `boostCampaign` is
  // itself idempotent (an already-boosted campaign charges nothing — see its
  // "ALREADY ON" branch), so re-submitting the same selection twice, or a
  // selection that overlaps a campaign boosted separately via
  // BoostCampaignPanel in the meantime, can never double-apply.
  const results: Array<{ campaignId: string; ok: boolean; reason?: string }> = [];
  for (const id of ids) {
    const result = await boostCampaign({ userId, plan, campaignId: id, creditMetered: boostedNotTrial, maxChargeCredits: 0 });
    results.push(
      result.ok
        ? { campaignId: id, ok: true }
        : { campaignId: id, ok: false, reason: result.reason },
    );
  }

  // Mapped, like every other boundary in this file: `JSON.stringify(Infinity)`
  // happens to be `null` anyway, but relying on the accident is how the next
  // field added here ships raw.
  return NextResponse.json({
    ok: true,
    entitledCount: includedCountForWire(entitledCount),
    results,
  });
}

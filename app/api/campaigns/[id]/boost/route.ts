/**
 * `/api/campaigns/[id]/boost` — THE ONLY WAY A CAMPAIGN BECOMES BOOSTED.
 *
 *   GET     what boosting this campaign costs, BEFORE the creator confirms
 *   POST    turn boosting ON  (charges 50 credits if beyond the inclusion)
 *   DELETE  turn boosting OFF (stops future charges; refunds nothing)
 *
 * ═══ WHY THIS ROUTE EXISTS ═════════════════════════════════════════════════
 * `Campaign.fulfilment` shipped on 2026-08-08 with a price, a counting
 * predicate, an entitlement table and an admin cost roll-up — and NOTHING in
 * the tree that could write BOOSTED. That was correct while there was no charge
 * (a boost granted without being billed is the leak the split exists to close),
 * and it is this route plus `lib/plan/boosted-campaign-billing.ts` that make it
 * safe to write. Read that module's header for the charge model, the idempotency
 * key and the short-balance rule; this file is a thin HTTP skin over it.
 *
 * ═══ THE PLAN IS THE **EFFECTIVE** PLAN ════════════════════════════════════
 * `requireCreatorWithPlan` resolves `effectivePlan(user)`. 135 of production's
 * 140 MAX rows are trial-created and a lapsed trial still STORES MAX — reading
 * the raw column here would hand the partner rail, at $25/month of real cost per
 * campaign, to every expired trial.
 *
 * ═══ STATUS CODES, AND WHY 402 IS NOT 403 ══════════════════════════════════
 * `402 Payment Required` means "buy credits and this works" — the client shows
 * the top-up upsell and the response carries the numbers it needs
 * (`requiredCredits` / `balanceCredits` / `shortfallCredits`). `403` means "no
 * amount of money changes this" (LITE has no premium rail; a joined replica is
 * not yours to boost). Mixing them sends a LITE creator to a checkout that
 * cannot unblock them — the same distinction `lib/editor/requests.ts` draws
 * between TRIAL_EDIT_LIMIT (403) and INSUFFICIENT_CREDITS (402).
 *
 * `503` is reserved for BILLING_UNAVAILABLE: the `fulfilment` / `boostedAt`
 * migrations are written and deliberately unapplied, so until an operator
 * deploys them this feature is off. Nothing is wrong with the request, nothing
 * was charged, and a retry after the deploy succeeds.
 *
 * ═══ FULFILMENT TRANSITIONS DETACH THE RIGHT ROWS (owner 2026-08-15) ═══════
 * The rail belongs to the campaign. NORMAL → BOOSTED detaches OAuth accounts
 * (they survive at account level). BOOSTED → NORMAL detaches token-less
 * partner rows only — a token-less row left attached looks linked and
 * silently produces nothing. Un-boost is refused while a stamped boosted
 * post is inside the 3-hour freeze.
 */
import { NextResponse } from "next/server";

import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { hasApiRail } from "@/lib/connected-account/rails";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import {
  boostCampaign,
  previewCampaignBoost,
  unboostCampaign,
  type BoostRefusalReason,
} from "@/lib/plan/boosted-campaign-billing";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

/**
 * Refusal → HTTP status. A `Record` rather than a chain of ifs so a NEW refusal
 * reason is a compile error here instead of silently defaulting to 400 — which,
 * for a money path, would mean a payment problem rendering as a validation bug.
 */
const REFUSAL_STATUS: Record<BoostRefusalReason, number> = {
  NOT_FOUND: 404,
  PLAN_NOT_ELIGIBLE: 403,
  JOINED_REPLICA: 403,
  ARCHIVED: 409,
  INSUFFICIENT_CREDITS: 402,
  CREDITS_HALTED: 503,
  ACCOUNT_FROZEN: 403,
  BILLING_UNAVAILABLE: 503,
  // "No amount of money changes this right now" — same bucket as
  // PLAN_NOT_ELIGIBLE, not 402: a trial account cannot top up its way past
  // the cap, only upgrade past being trial-funded at all.
  TRIAL_BOOST_CAP: 403,
};

/** NORMAL → BOOSTED: detach OAuth (has-token) accounts. They stay on the user. */
export async function detachOauthAccountsFromCampaign(
  campaignId: string,
): Promise<number> {
  const accounts = await prisma.connectedAccount.findMany({
    where: { campaignId },
    select: { id: true, accessToken: true },
  });
  const ids = accounts.filter((a) => hasApiRail(a)).map((a) => a.id);
  if (ids.length === 0) return 0;
  const res = await prisma.connectedAccount.updateMany({
    where: { id: { in: ids } },
    data: { campaignId: null },
  });
  return res.count;
}

export async function GET(_req: Request, { params }: Params) {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await params;
  const preview = await previewCampaignBoost({ userId, plan, campaignId: id, creditMetered });
  return NextResponse.json(preview);
}

export async function POST(_req: Request, { params }: Params) {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  // Money-moving: turning boosting ON spends this creator's credits. An
  // admin acting as this creator must never be able to spend them.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { id } = await params;
  const result = await boostCampaign({ userId, plan, campaignId: id, creditMetered });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message,
        reason: result.reason,
        // Present only on a balance refusal, and that is what the client keys
        // its upsell off — never on the status code alone.
        ...(result.requiredCredits !== undefined
          ? {
              requiredCredits: result.requiredCredits,
              balanceCredits: result.balanceCredits,
              shortfallCredits: result.shortfallCredits,
            }
          : {}),
      },
      { status: REFUSAL_STATUS[result.reason] },
    );
  }

  await detachOauthAccountsFromCampaign(id);
  return NextResponse.json(result);
}

export async function DELETE(_req: Request, { params }: Params) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await params;
  const result = await unboostCampaign({ userId, campaignId: id });

  if (!result.ok) {
    if (result.reason === "FROZEN_POSTS") {
      return NextResponse.json(
        {
          error: result.message,
          reason: result.reason,
          frozenFrom: result.frozenFrom?.toISOString(),
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: REFUSAL_STATUS[result.reason ?? "NOT_FOUND"] },
    );
  }

  return NextResponse.json(result);
}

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
 * client-supplied count — and refuses a selection larger than that, exactly
 * the same discipline `reconcileDowngrade` (lib/campaign-archive.ts) applies
 * to its own client-supplied `keepIds`.
 *
 * ═══ WITHIN THE ALLOWANCE MEANS FREE, NOT "PRICED AT 50" ════════════════════
 * This screen's entire point is "these are the campaigns your plan already
 * pays for". Unlike the general boost route (which will happily charge 50
 * credits for a campaign beyond the inclusion, with its own confirm step),
 * this one REFUSES any selection beyond the real allowance rather than
 * silently spending the creator's credits on a screen that never showed them
 * a price. A creator who wants to pay for an EXTRA boosted campaign uses the
 * individual campaign page (`BoostCampaignPanel`), where the cost is quoted
 * and confirmed.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import {
  boostCampaign,
  isBoostedBillingUnavailable,
} from "@/lib/plan/boosted-campaign-billing";
import { boostedCampaignEntitlement } from "@/lib/plan/boosted-campaigns";

export async function GET() {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  const entitledCount = boostedCampaignEntitlement(plan, 0, creditMetered);

  try {
    // The creator's OWN, live campaigns — the same population the picker may
    // choose among. Joined brand/community replicas (masterCampaignId set)
    // are excluded: they are not the creator's own to boost (mirrors
    // BoostCampaignPanel's JOINED_REPLICA refusal).
    const campaigns = await prisma.campaign.findMany({
      where: { userId, archivedAt: null, masterCampaignId: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, color: true, fulfilment: true },
    });

    return NextResponse.json({
      available: true,
      eligible: entitledCount > 0,
      entitledCount,
      campaigns: campaigns.map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        boosted: c.fulfilment === "BOOSTED",
      })),
    });
  } catch (err) {
    if (isBoostedBillingUnavailable(err)) {
      return NextResponse.json({
        available: false,
        eligible: false,
        entitledCount: 0,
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
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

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

  const entitledCount = boostedCampaignEntitlement(plan, 0, creditMetered);
  const ids = Array.from(new Set(parsed.data.boostIds));

  // SERVER-AUTHORITATIVE refusal — never trust the client's count. Re-derived
  // from the session's own effective plan, not anything the request body said.
  if (ids.length > entitledCount) {
    return NextResponse.json(
      {
        error:
          entitledCount === 0
            ? "Your plan doesn't include any free boosted campaigns."
            : `You can pick at most ${entitledCount} included boosted campaign${
                entitledCount === 1 ? "" : "s"
              }. You selected ${ids.length}.`,
        entitledCount,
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
    const result = await boostCampaign({ userId, plan, campaignId: id, creditMetered });
    results.push(
      result.ok
        ? { campaignId: id, ok: true }
        : { campaignId: id, ok: false, reason: result.reason },
    );
  }

  return NextResponse.json({ ok: true, entitledCount, results });
}

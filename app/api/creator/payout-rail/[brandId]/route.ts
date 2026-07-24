/**
 * GET   /api/creator/payout-rail/[brandId] — the CALLING creator's own rail
 *       choice for one brand (BrandMembership.payoutRailOverride).
 * PATCH /api/creator/payout-rail/[brandId] — set/clear it.
 *
 * Owner directive (2026-07-23): "The creator on their end should be able to
 * set up their payment method. On the brand side it shouldn't be set. It
 * should be set on the creator side." Before this route, the ONLY writer of
 * BrandMembership.payoutRailOverride was the brand-OWNER-only
 * PATCH /api/brand/members/[creatorId]/payout-rail (see that route — it now
 * rejects a `rail` key outright). This route is the creator-scoped
 * replacement for the rail half of that endpoint; `autoPayout` (whether the
 * brand automatically DISPATCHES money at all) stays a brand decision and is
 * untouched here — this route only ever writes `payoutRailOverride`.
 *
 * Money-lane semantics are UNCHANGED (lib/payout/rail-resolution.ts reads
 * this same column): a null rail is always the manual bucket; a set rail is
 * gated by that rail's own prerequisites at close time (an unready lane
 * falls to manual, never silently reroutes) — this route does not gate the
 * WISE prerequisite the old brand endpoint enforced (CONNECTED Wise
 * integration) because that is the BRAND's prerequisite, not something the
 * creator can see or fix; the existing roster `warning` already surfaces it
 * to the brand, and the existing close-time fallback already makes an
 * unready lane a no-op rather than a broken state.
 *
 * "PAYPAL" is deliberately NOT a valid rail value here — PayPal has no
 * automatic close-time lane (it rides the existing manual "Pay Now" flow off
 * CreatorPayoutInfo, unchanged by this route). The creator-facing "How you
 * get paid" surface (components/creator/PayoutInfoCard.tsx) is the thing
 * that composes this endpoint + /api/creator/brand-payout-info into one
 * "PayPal" choice: it PATCHes rail:null and separately POSTs the PayPal
 * email to brand-payout-info.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ brandId: string }> };

const patchSchema = z.object({
  rail: z.enum(["STRIPE_CONNECT", "WISE"]).nullable(),
});

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Mirrors /api/creator/brand-payout-info/[brandId]: an admin act-as must
  // never read this creator's payout routing either.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { brandId } = await params;

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId: userId! } },
    select: { payoutRailOverride: true },
  });
  // Same 404 for "not a member" and "unknown brand" — no existence oracle.
  if (!membership) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({
    brandId,
    rail: membership.payoutRailOverride,
  });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { brandId } = await params;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "rail must be STRIPE_CONNECT, WISE, or null" },
      { status: 400 },
    );
  }

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId: userId! } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const updated = await prisma.brandMembership.update({
    where: { id: membership.id },
    data: { payoutRailOverride: parsed.data.rail },
    select: { payoutRailOverride: true },
  });

  return NextResponse.json({ ok: true, rail: updated.payoutRailOverride });
}

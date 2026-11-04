/**
 * GET /api/campaigns/joinable — open campaigns a creator can browse and join
 * (campaign overhaul Phase 2; plan: docs/plans/admin-campaigns-and-join.md).
 *
 * Returns MASTER campaigns flagged `isJoinable` (admin's OPEN join mode — no
 * invite code needed), minus any the creator already holds (exact
 * masterCampaignId link or a same-name campaign already grouped), and minus
 * COMMUNITY-org masters (discovery only). The rules live in
 * lib/campaign/joinable-list.ts, shared with a community coach's picker for a
 * student, so the two can never show different deals.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { listJoinableDeals, toJoinableCard } from "@/lib/campaign/joinable-list";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // A non-capable account (dedicated VA, non-enabled BRAND) sees an empty
  // list, not an error.
  const masters = await listJoinableDeals(userId!);
  const campaigns = await Promise.all(masters.map(toJoinableCard));
  return NextResponse.json({ campaigns });
}

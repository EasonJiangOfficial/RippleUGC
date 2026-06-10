/**
 * POST /api/brand/alerts/[id]/dismiss — dismiss one creator trend alert and
 * snooze its re-fire.
 *
 * Sets `dismissedAt: now` and pushes `cooldownUntil` to at least
 * `now + snoozeDays` (default 7; optional JSON body `{ snoozeDays?: 1–30 }`,
 * invalid values → 400). Idempotent: re-dismissing changes nothing and still
 * returns `{ success: true }`. Foreign/missing ids → 404 (no existence leak);
 * COMMUNITY orgs → 403 (their surface is /api/community/alerts).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community/gating";
import {
  SNOOZE_DEFAULT_DAYS,
  SNOOZE_MAX_DAYS,
  SNOOZE_MIN_DAYS,
  dismissCreatorTrendAlert,
} from "@/lib/alerts/creator-trends/queries";

const bodySchema = z.object({
  snoozeDays: z
    .number()
    .int()
    .min(SNOOZE_MIN_DAYS)
    .max(SNOOZE_MAX_DAYS)
    .optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const blocked = await blockIfCommunityOrg(brand.brandId);
  if (blocked) return blocked;

  // Body is optional; when present it must validate.
  let snoozeDays = SNOOZE_DEFAULT_DAYS;
  const raw = await req.json().catch(() => null);
  if (raw !== null) {
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "snoozeDays must be an integer between 1 and 30" },
        { status: 400 },
      );
    }
    snoozeDays = parsed.data.snoozeDays ?? SNOOZE_DEFAULT_DAYS;
  }

  const { id } = await params;
  const result = await dismissCreatorTrendAlert(brand.brandId, id, snoozeDays);
  if (result === "not-found") {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}

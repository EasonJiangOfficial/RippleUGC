/**
 * POST /api/community/alerts/[id]/dismiss — dismiss + snooze one creator
 * trend alert (community mirror of the brand route).
 *
 * `assertNotImpersonatingMutation` runs FIRST (defense-in-depth alongside the
 * middleware block): a leader in "View as" gets 403 "Read-only session…".
 * Then `requireCommunityLeader()` + the same idempotent dismiss keyed on the
 * leader's org id. Optional body `{ snoozeDays?: 1–30 }` (default 7);
 * invalid values → 400; foreign/missing ids → 404.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import {
  SNOOZE_DEFAULT_DAYS,
  SNOOZE_MAX_DAYS,
  SNOOZE_MIN_DAYS,
  dismissOrgTrendAlert,
} from "@/lib/alerts/org-trend-feed";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const bodySchema = z.object({
  snoozeDays: z
    .number()
    .int()
    .min(SNOOZE_MIN_DAYS)
    .max(SNOOZE_MAX_DAYS)
    .optional(),
});

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const blocked = assertNotImpersonatingMutation(req);
  if (blocked) return blocked;

  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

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
  const result = await dismissOrgTrendAlert(
    leader.communityId,
    id,
    snoozeDays,
  );
  if (result === "not-found") {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}

export const POST = withJsonErrorBoundary("community/alerts/[id]/dismiss POST", postHandler);

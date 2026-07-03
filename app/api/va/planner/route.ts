/**
 * GET /api/va/planner — the VA's restricted, read-mostly post planner.
 *
 * Returns `{ campaigns, posts }` in the reused-planner wire shape, scoped to the
 * VA's assigned creators' handed-off (non-NOT_STARTED) posts (lib/va/planner.ts).
 *
 * SECURITY:
 *   - AUTH: requireVa (401 anon / 403 non-VA), DB-asserted role.
 *   - IDOR: bounded to requireVa()'s creatorIds — a post outside the VA's
 *     assignments can never be returned.
 *   - MONEY-SAFETY: no hashtags, no connected accounts / tokens, no pay field;
 *     VAs also never receive the raw video url (thumbnail only).
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { getVaPlanner } from "@/lib/va/planner";

export async function GET() {
  const { creatorIds, error } = await requireVa();
  if (error) return error;

  const planner = await getVaPlanner(creatorIds);
  return NextResponse.json(planner);
}

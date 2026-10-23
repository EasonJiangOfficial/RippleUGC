/**
 * POST /api/editor/orgs/join-by-code — an editor redeems a team CODE their
 * brand or community handed them, joining that org directly (no opt-in
 * browse list, no apply/accept round trip). See
 * lib/editor/org-applications.ts `redeemTeamInviteCode` for the
 * authorization + seat-grant logic this reuses (the SAME TeamInvite
 * mechanism org owners already use to invite staff).
 *
 * EDITOR-ONLY (requireEditor()). Rate-limited per caller — a short
 * crypto-random token is already infeasible to brute force, but guessing
 * attempts are still bounded, matching the posture of every other
 * credential-adjacent route on `lib/rate-limit.ts` (e.g. /api/auth/register).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  redeemTeamInviteCode,
  isOrgApplicationHttpError,
} from "@/lib/editor/org-applications";
import { routeHandler } from "@/lib/api/json-boundary";

const bodySchema = z.object({
  code: z.string().trim().min(1).max(200),
});

async function handlePost(req: NextRequest): Promise<NextResponse> {
  const guard = await requireEditor();
  if (guard.error) return guard.error;

  const rl = await checkRateLimit(`editor-join-code:${guard.userId}`, {
    maxRequests: 10,
    windowSec: 60,
    failClosed: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${rl.retryAfterSec} seconds.` },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_code" }, { status: 400 });
  }

  try {
    const org = await redeemTeamInviteCode(guard.userId, parsed.data.code);
    return NextResponse.json({ org });
  } catch (err) {
    if (isOrgApplicationHttpError(err)) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}

export const POST = routeHandler("editor/orgs/join-by-code POST", handlePost);

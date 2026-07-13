/**
 * POST /api/warmup-qa/bot-toggle — leader opts the automated warmup BOT in/out.
 * Body: { enabled: boolean }.
 *
 * AUTHZ: org OWNER/MANAGER ONLY (requireOrgManager → TRUE BrandTeamMember.role,
 * so a VA/EDITOR collapsed to "MANAGER" is 403'd). NOT under /api/va
 * (VA-confined). MONEY-SAFETY: this writes ONLY `WarmupEntitlement.botRunEnabled`,
 * and only when the org already holds an ACTIVE (paid) entitlement —
 * setBotRunEnabled's `active` guard means a leader without the paid add-on
 * toggles nothing (409). It can NEVER set `active`, so a leader can't grant
 * themselves warmup; a VA has no leader session and can't reach this route.
 *
 * The bot stays OFF regardless of this toggle: the bot engine itself was
 * deleted in the Tier B warmup-strip cleanup (owner decision 2026-07-12: VAs
 * do warmups, not a bot). `botRunEnabled` is now inert data — this route (and
 * the column) are kept so a future revert has a leader-facing toggle to write
 * to, but nothing reads `botRunEnabled` to start any automated run today.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgManager } from "@/lib/community/auth";
import { setBotRunEnabled } from "@/lib/warmup/entitlement";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const schema = z.object({ enabled: z.boolean() });

async function postHandler(req: Request) {
  // Raw-role gate — a VA/EDITOR must not arm/disarm the warmup bot (session
  // teamRole collapses them to MANAGER; requireOrgManager re-checks the real
  // BrandTeamMember.role).
  const { orgId, error } = await requireOrgManager();
  if (error) return error;

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const toggled = await setBotRunEnabled(orgId, parsed.data.enabled);
  if (!toggled) {
    return NextResponse.json(
      { error: "An active warmup add-on is required first" },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true, botRunEnabled: parsed.data.enabled });
}

export const POST = withJsonErrorBoundary("warmup-qa/bot-toggle POST", postHandler);

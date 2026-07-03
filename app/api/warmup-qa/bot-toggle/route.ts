/**
 * POST /api/warmup-qa/bot-toggle — leader opts the automated warmup BOT in/out.
 * Body: { enabled: boolean }.
 *
 * AUTHZ: org-leader ONLY (requireOrgLeader → OWNER/MANAGER). NOT under /api/va
 * (VA-confined). MONEY-SAFETY: this writes ONLY `WarmupEntitlement.botRunEnabled`,
 * and only when the org already holds an ACTIVE (paid) entitlement —
 * setBotRunEnabled's `active` guard means a leader without the paid add-on
 * toggles nothing (409). It can NEVER set `active`, so a leader can't grant
 * themselves warmup; a VA has no leader session and can't reach this route.
 *
 * The bot stays OFF by default even after opt-in: warmupBotEnabledForOrg also
 * requires the global WARMUP_FEATURE_ENABLED kill-switch (the bot is shelved),
 * so this toggle only ARMS the opt-in — it does not start any global auto-run.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOrgLeader } from "@/lib/community/auth";
import { setBotRunEnabled } from "@/lib/warmup/entitlement";

const schema = z.object({ enabled: z.boolean() });

export async function POST(req: Request) {
  const { orgId, error } = await requireOrgLeader();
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

/**
 * GET /api/admin/discord-health — LIVE, READ-ONLY health checks for Ripple's
 * own Discord server.
 *
 * There is no POST, PUT, PATCH or DELETE here, and there must never be one:
 * every finding this route reports is fixed by a human in Discord's own UI.
 * A config screen that can also mutate a live guild is one misclick away from
 * a permission incident, and the whole value of this panel is that it is safe
 * to hit whenever something looks wrong.
 *
 * ⚠️ IT RUNS ON A CLICK, NOT ON RENDER. The checks make up to seven live
 * Discord requests, so this is deliberately NOT wired to a page mount. See
 * lib/discord/health.ts for the batching argument and for the three-state
 * (pass / fail / cannot tell) contract.
 *
 * ⚠️ NO SECRET CROSSES THIS BOUNDARY. The bot token is used server-side to
 * authenticate and is never part of the response. Env vars come back as
 * `{ name, set }` — presence only.
 *
 * Auth: requireAdmin("page:settings") — a full admin, or a scoped admin granted
 * the Settings page (lib/admin/surfaces.ts). Read-only, so no action grant.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { runDiscordHealthChecks } from "@/lib/discord/health";

export const runtime = "nodejs";
/** Live probes. A cached answer would be worse than no answer. */
export const dynamic = "force-dynamic";

export async function GET() {
  const { error } = await requireAdmin("page:settings");
  if (error) return error;

  const report = await runDiscordHealthChecks();
  return NextResponse.json(report);
}

/**
 * POST /api/telemetry/oauth
 *
 * Thin 204 sink for the CLIENT-side OAuth failure branches that can't reach the
 * server logger from the browser: `popup_blocked_fallback` (a desktop popup was
 * blocked and we fell back to a same-tab redirect) and `opener_null_selfnav`
 * (the completion page found no live opener and self-navigated). The launcher /
 * callback `navigator.sendBeacon` a small JSON body here so those populations
 * show up in the same `evt=oauth_failure` grep as the server branches.
 *
 * Unauthenticated on purpose: sendBeacon fires during a page unload / from the
 * OAuth completion page where the session may already be gone — the whole point
 * is to observe exactly those degraded contexts. It writes NOTHING but a log
 * line, validates the branch against the closed allow-list, and never echoes
 * arbitrary client text.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  logOAuthFailure,
  OAUTH_FAILURE_BRANCHES,
  type OAuthFailureBranch,
} from "@/lib/oauth-telemetry";
import { normalizeTransport } from "@/lib/oauth-transport";

/** Bound a free-text field so a malicious/oversized beacon can't bloat logs. */
function boundedString(v: unknown, max = 64): string | null {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = (await req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const branch = typeof body?.branch === "string" ? body.branch : "";
    // Reject anything not in the closed set — never log a client-forged branch.
    if (OAUTH_FAILURE_BRANCHES.has(branch)) {
      logOAuthFailure({
        branch: branch as OAuthFailureBranch,
        platform: boundedString(body?.platform, 32),
        transport: normalizeTransport(
          typeof body?.transport === "string" ? body.transport : null,
        ),
        reason: boundedString(body?.reason, 128),
      });
    }
  } catch {
    // Never throw from a telemetry sink — a bad beacon is a no-op.
  }
  return new NextResponse(null, { status: 204 });
}

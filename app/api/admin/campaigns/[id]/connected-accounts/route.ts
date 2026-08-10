/**
 * `/api/admin/campaigns/[id]/connected-accounts` — ADMIN-CONTROLLED ACCOUNT
 * CONNECTION, and the ONLY surface that can perform it.
 *
 *   GET   which accounts an admin has bound to this campaign, who bound them,
 *         and whether the campaign is still boosted
 *   POST  bind one of the CREATOR's accounts to this BOOSTED campaign,
 *         attributed to the acting admin
 *
 * ═══ SCOPE ════════════════════════════════════════════════════════════════
 * Every write refuses unless the campaign is PROVEN boosted. Nothing here can
 * touch a NORMAL campaign, and a campaign whose state cannot be established
 * reads as NORMAL. The refusal happens in
 * `adminConnectAccountToCampaign`, not in this file — a route-level check is a
 * check one caller can forget, and the scope test asserts the DRIVER writes
 * nothing on a normal campaign.
 *
 * ═══ WHY `requireAdmin` AND NOT `requireSession` ══════════════════════════
 * `requireSession` resolves the EFFECTIVE user (lib/admin/effective-user.ts):
 * while an admin is "logged in as" a creator it returns the CREATOR. Using it
 * here would do two wrong things at once — it would let the impersonation path
 * reach an admin-only power, and it would write the CREATOR's id into
 * `connectedByAdminId`, producing an audit row that says the creator granted
 * themselves an account. `requireAdmin` never swaps, by construction.
 *
 * ═══ NO OAUTH, NO METERED CALL ════════════════════════════════════════════
 * This binds an account that ALREADY exists to a campaign. It exchanges no
 * token and calls no provider. What is "admin-controlled" is WHICH account
 * runs the boosted campaign and the fact that the creator cannot re-point it —
 * not the OAuth handshake, which still happens wherever it happened before.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { requireAdmin } from "@/lib/admin-auth";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import {
  CAMPAIGN_CONNECT_MODE,
  NOT_ADMIN_CONTROLLED_MESSAGE,
} from "@/lib/connected-account/admin-connect-policy";
import {
  adminConnectAccountToCampaign,
  listAdminConnections,
  resolveCampaignConnectMode,
  type AdminConnectRefusal,
} from "@/lib/connected-account/admin-connect";

type Params = { params: Promise<{ id: string }> };

/**
 * Refusal → HTTP status, as an exhaustive `Record` rather than a chain of ifs,
 * so a NEW refusal reason is a compile error here instead of silently
 * defaulting to 400.
 *
 * 409 (not 403) for NOT_BOOSTED: the request is well-formed and the caller is
 * authorised — the CAMPAIGN is in the wrong state, and boosting it makes the
 * same request succeed.
 */
const REFUSAL_STATUS: Record<AdminConnectRefusal, number> = {
  NOT_BOOSTED: 409,
  CAMPAIGN_NOT_FOUND: 404,
  ACCOUNT_NOT_FOUND: 404,
  ACCOUNT_DISCONNECTED: 409,
  PLATFORM_SLOT_TAKEN: 409,
};

const schema = z.object({
  accountId: z.string().min(1),
  note: z.string().max(500).optional(),
});

async function getHandler(_req: Request, { params }: Params) {
  const { error } = await requireAdmin();
  if (error) return error;

  const { id: campaignId } = await params;
  const resolved = await resolveCampaignConnectMode(campaignId);
  const connections = await listAdminConnections(campaignId);

  // ⚠️ STALE ROWS ARE REPORTED, NEVER HIDDEN AND NEVER AUTO-CLEARED. An account
  // an admin bound while the campaign was boosted STAYS BOUND if the campaign
  // later goes back to NORMAL (un-boosted by the creator, or suspended by the
  // recurring-charge sweep when the balance is short) — detaching it silently
  // would stop a live campaign from publishing, on a schedule, with no
  // notification. So the account keeps working and control returns to the
  // creator, and THIS FLAG is how an operator sees that it happened. See the
  // "what happens on un-boost" section of the report / the module docblock.
  const stale =
    resolved.mode !== CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED &&
    connections.some((c) => c.detachedAt === null);

  return NextResponse.json({
    campaignId,
    connectMode: resolved.mode,
    /** False when the mode is a FAIL-CLOSED fallback rather than a read row. */
    determined: resolved.determined,
    /** True when the boosted migrations are not deployed in this environment. */
    unavailable: resolved.unavailable,
    connections,
    /**
     * True when this campaign holds LIVE admin-connected accounts but is no
     * longer boosted — the account still posts, the creator can now re-point
     * it, and an operator should decide what they want.
     */
    hasStaleAdminConnections: stale,
  });
}

async function postHandler(req: Request, { params }: Params) {
  const { userId: adminUserId, error } = await requireAdmin();
  if (error) return error;

  const { id: campaignId } = await params;

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const result = await adminConnectAccountToCampaign({
    // The REAL admin — `requireAdmin` never resolves an act-as swap.
    adminUserId: adminUserId!,
    campaignId,
    connectedAccountId: parsed.data.accountId,
    note: parsed.data.note ?? null,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message ?? NOT_ADMIN_CONTROLLED_MESSAGE,
        reason: result.reason,
      },
      { status: REFUSAL_STATUS[result.reason ?? "NOT_BOOSTED"] },
    );
  }

  return NextResponse.json(result);
}

export const GET = withJsonErrorBoundary(
  "admin/campaigns/[id]/connected-accounts GET",
  getHandler,
);
export const POST = withJsonErrorBoundary(
  "admin/campaigns/[id]/connected-accounts POST",
  postHandler,
);

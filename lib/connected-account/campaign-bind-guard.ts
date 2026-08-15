/**
 * lib/connected-account/campaign-bind-guard.ts — THE ONE ASKING-POINT for
 * "may a CREATOR-initiated request write `ConnectedAccount.campaignId` here?"
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * `isAdminControlledConnect` (admin-connect-policy.ts) has been the single
 * PREDICATE since the boosted feature shipped. What was missing was that most
 * write paths never ASKED it. The invariant reached 4 of 7 creator-reachable
 * write paths because each new path re-derived its own campaign lookup and the
 * connect-mode question simply never came up:
 *
 *   ✓ POST   /api/campaigns/[id]/accounts        — asked (target only)
 *   ✓ GET    /api/oauth/instagram/callback       — asked via creatorBindableCampaignId
 *   ✓ GET    /api/oauth/tiktok/callback          — asked via creatorBindableCampaignId
 *   ✓ GET    /api/oauth/youtube/callback         — asked via resolveCreatorCampaignBinding
 *   ✗ PATCH  /api/accounts/[id]                  — never asked
 *   ✗ DELETE /api/campaigns/[id]/accounts/[accountId] — never asked
 *   ✗ POST   /api/webhooks/post-for-me           — checked OWNERSHIP, never connect mode
 *
 * Patching those three would leave the same shape behind, so this is the shared
 * check every one of them now routes through, and
 * `lib/connected-account/__tests__/campaign-bind-guard-coverage.test.ts` scans
 * the source tree to prove an eighth writer cannot appear without it.
 *
 * ═══ BOTH ENDS OF THE MOVE, NOT JUST THE TARGET ════════════════════════════
 * A check that only looks at the campaign being written TO is half a check. The
 * damage in the report was a DETACH — writing `null` — and a detach has no
 * target at all. So this takes every campaign id a request touches (the
 * account's CURRENT one and the one it is moving to) and refuses if EITHER is
 * admin-controlled. That also closes the sibling hole the attach route had:
 * moving an admin-bound account from a BOOSTED campaign onto a NORMAL one
 * passed a target-only check cleanly.
 *
 * ═══ FAILS CLOSED TO "NORMAL", LIKE THE POLICY IT WRAPS ════════════════════
 * A database error here — most realistically the `fulfilment` column not
 * existing yet — returns "allowed", exactly as `campaignConnectMode` returns
 * CREATOR_CONNECTED for a row it cannot read. The new power is the ADMIN's; a
 * bad read must never lock every creator out of their own accounts. See
 * admin-connect-policy.ts's docblock for the full argument.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  ADMIN_CONTROLLED_CONNECT_MESSAGE,
  CAMPAIGN_CONNECT_MODE_SELECT,
  isAdminControlledConnect,
} from "@/lib/connected-account/admin-connect-policy";

/** Minimal Prisma surface — injectable so unit tests stay hermetic. */
type CampaignReader = {
  campaign: {
    findMany: (args: unknown) => Promise<
      Array<{
        id: string;
        fulfilment?: string | null;
        archivedAt?: Date | null;
        masterCampaignId?: string | null;
      }>
    >;
  };
};

export interface CampaignBindRefusal {
  /** The admin-controlled campaign that blocked the write. */
  readonly campaignId: string;
  readonly message: string;
}

/**
 * Refuse a creator-initiated write to `ConnectedAccount.campaignId` when ANY of
 * the campaigns it touches is admin-controlled (boosted).
 *
 * Pass EVERY campaign id the request moves the account between — typically
 * `[account.campaignId, requestedCampaignId]`. `null`, `undefined` and `""` are
 * dropped; an empty list is trivially allowed.
 *
 * Returns `null` when the write may proceed.
 */
export async function refuseAdminControlledCampaignWrite(
  campaignIds: ReadonlyArray<string | null | undefined>,
  db: CampaignReader = prisma as unknown as CampaignReader,
): Promise<CampaignBindRefusal | null> {
  const ids = Array.from(
    new Set(
      campaignIds.filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      ),
    ),
  );
  if (ids.length === 0) return null;

  let rows: Awaited<ReturnType<CampaignReader["campaign"]["findMany"]>>;
  try {
    rows = await db.campaign.findMany({
      where: { id: { in: ids } },
      select: CAMPAIGN_CONNECT_MODE_SELECT,
    });
  } catch {
    // Fail closed to NORMAL — see the docblock. An unreadable campaign is not
    // evidence of a boost, and the pre-feature behaviour is the safe one.
    return null;
  }

  const blocked = rows.find((row) => isAdminControlledConnect(row));
  return blocked
    ? { campaignId: blocked.id, message: ADMIN_CONTROLLED_CONNECT_MESSAGE }
    : null;
}

/**
 * The 403 every creator route returns for it. One place so the status, the
 * message and the machine-readable `reason` cannot drift between routes — the
 * client keys its "contact support" card off `reason`, not off the prose.
 */
export function adminControlledCampaignWriteResponse(
  refusal: CampaignBindRefusal,
): NextResponse {
  return NextResponse.json(
    { error: refusal.message, reason: "ADMIN_CONTROLLED" },
    { status: 403 },
  );
}

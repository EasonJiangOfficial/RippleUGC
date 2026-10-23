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
 * ═══ 2026-08-29 — WHAT IT GUARDS NARROWED FROM THE CAMPAIGN TO THE ACCOUNT ═
 * A boosted deal now carries TWO account sets (the owner's ask), so "boosted
 * campaign ⇒ hands off" was too wide: it locked the creator out of connecting
 * their own OAuth accounts for the normal-posting rail the same deal is now
 * meant to offer. The refusal now needs BOTH an admin-controlled campaign AND a
 * token-less partner account. See {@link refuseAdminControlledCampaignWrite}.
 *
 * ⚠️ EVERYTHING ELSE ABOUT THIS FILE IS UNCHANGED, INCLUDING THE SCAN. All
 * seven writers still route through here, `campaign-bind-guard-coverage.test.ts`
 * still proves an eighth cannot appear, and both ends of a move are still
 * checked. Only the ANSWER for one input changed.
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
import { hasApiRail } from "@/lib/connected-account/rails";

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
  /** Read ONLY on the admin-controlled branch, to tell the two account sets
   *  apart. Never returned to a caller — see the docblock. */
  connectedAccount: {
    findUnique: (args: unknown) => Promise<{ accessToken: string | null } | null>;
  };
};

export interface CampaignBindRefusal {
  /** The admin-controlled campaign that blocked the write. */
  readonly campaignId: string;
  readonly message: string;
}

/**
 * Refuse a creator-initiated write to `ConnectedAccount.campaignId` when it
 * touches a PARTNER-managed account on an admin-controlled (boosted) campaign.
 *
 * Pass EVERY campaign id the request moves the account between — typically
 * `[account.campaignId, requestedCampaignId]`. `null`, `undefined` and `""` are
 * dropped; an empty list is trivially allowed.
 *
 * ═══ THE `account` ARGUMENT — NARROWED 2026-08-29, NOT UNLOCKED ════════════
 * Until now this refused EVERY creator write touching a boosted campaign, so a
 * boosted deal had exactly one account set: the partner handles an admin bound.
 * The owner asked for two (verbatim: *"for normal api posting they have to
 * connect their accounts again through api, there would be 2 sets of accounts
 * for a ugc deal"*), and the second set is the creator's OWN OAuth accounts —
 * which they must therefore be able to connect to a boosted deal.
 *
 * So the question moved from "is this campaign boosted" to "is this ACCOUNT the
 * partner's". The two sets are already structurally distinct and this reuses
 * that existing predicate rather than inventing a marker:
 *
 *   hasApiRail === true   the creator's own OAuth account. Their property,
 *                         their rail, ALLOWED — this is the new
 *                         normal-posting set.
 *   hasApiRail === false  a token-less `provider: "PARTNER"` handle
 *                         (`accessToken: ""`), sourced and worked by the
 *                         partner's phone farm. REFUSED, exactly as before.
 *                         Admin-set only.
 *
 * ⚠️ IT TAKES AN `accountId` AND READS THE TOKEN ITSELF — IT DOES NOT ACCEPT
 * THE ROW. That looks like the more expensive design and is the only correct
 * one: `accessToken` is in `CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS`, so an
 * impersonation-readable route may not even SELECT it, and select-shape
 * sentinels enforce that. Asking the caller to hand over the rail evidence
 * would push a secret into four route projections to satisfy a guard. This
 * module is not a response path, so it reads the column here and never returns
 * it.
 *
 * ⚠️ IT COSTS NOTHING ON A NORMAL CAMPAIGN. The account read happens ONLY after
 * the campaign read has already found an admin-controlled campaign — i.e. never
 * on any of the 195 normal campaigns, and never on the empty-id fast path.
 *
 * ⚠️ `accountId: null` MEANS "I CANNOT PROVE WHAT THIS IS" AND REFUSES, as does
 * an account that cannot be read. It is REQUIRED, not optional-defaulting-to-
 * null, so an eighth writer is a COMPILE ERROR that forces the decision rather
 * than silently inheriting the permissive arm — the same reasoning as
 * `assertApiRailForProviderAccountIds`: missing evidence must never read as
 * "fine".
 *
 * ⚠️ THE RAIL PREDICATE IS THE TOKEN, NOT `provider`. `lib/connected-account/
 * rails.ts` explains why at length — `provider: "PARTNER"` is a DISPLAY marker
 * a future response shape may rename, and `accessToken` is what actually makes
 * an API call possible. Do not re-spell this as `provider !== "PARTNER"`.
 *
 * Returns `null` when the write may proceed.
 */
export async function refuseAdminControlledCampaignWrite(
  campaignIds: ReadonlyArray<string | null | undefined>,
  accountId: string | null,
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
  if (!blocked) return null;

  // ⛳ THE CAMPAIGN IS ADMIN-CONTROLLED. The write is still allowed if the
  // account is the CREATOR'S OWN (has an OAuth token) — the normal-posting set
  // a boosted deal now also carries. Only the partner's token-less handles are
  // the admin's to move. See the docblock: this read is reached only here.
  if (accountId) {
    try {
      const account = await db.connectedAccount.findUnique({
        where: { id: accountId },
        select: { accessToken: true },
      });
      if (account && hasApiRail(account)) return null;
    } catch {
      // Unreadable account ⇒ unproven ⇒ refuse. The opposite of the campaign
      // read's fail-open, and deliberately: there the safe default is the OLD
      // behaviour (creator-connected), here the safe default is the OLD
      // behaviour too — which is the REFUSAL.
    }
  }

  return { campaignId: blocked.id, message: ADMIN_CONTROLLED_CONNECT_MESSAGE };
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

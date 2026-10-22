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
 * ═══ NO OAUTH; PARTNER ATTACH HAS A READ-ONLY ADVISORY ═══════════════════
 * Existing-account binding exchanges no token and calls no provider. New
 * partner handles receive a bounded, metered public-read probe after saving.
 * A failed probe never undoes the attachment. "Admin-controlled" is WHICH account
 * runs the boosted campaign and the fact that the creator cannot re-point it —
 * not the OAuth handshake, which still happens wherever it happened before.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { partnerInstagramFacebookDefault } from "@/lib/connected-account/boosted-facebook-crosspost";
import { facebookResourceKind } from "@/lib/partner-analytics/facebook-resource-kind";
import { requireAdmin } from "@/lib/admin-auth";
import { listAnalyticsAccountLinks } from "@/lib/connected-account/analytics-account-link";
// Opted in to the SCOPED admin layer (owner 2026-08-26): "the admin partner
// ... attaching social media accounts". SOCIAL_ACCOUNTS, on all three verbs —
// a partner who may attach must be able to list and detach too, or the screen
// is unusable. Full admins reach it exactly as before.
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import {
  CAMPAIGN_CONNECT_MODE,
} from "@/lib/connected-account/admin-connect-policy";
import {
  adminDetachAccountFromCampaign,
  listAdminConnections,
  resolveCampaignConnectMode,
  type AdminDetachRefusal,
} from "@/lib/connected-account/admin-connect";

type Params = { params: Promise<{ id: string }> };

/** Refusal → HTTP status, as an exhaustive map, not an if-chain. */
const DETACH_REFUSAL_STATUS: Record<AdminDetachRefusal, number> = {
  NOT_FOUND: 404,
  UNAVAILABLE: 409,
};

const detachSchema = z
  .object({
    accountId: z.string().min(1),
  })
  .strict();

/**
 * Campaign identity (id, name, owner) + the owner's LIVE connected accounts —
 * what the attach picker needs to render an "attach one of THEIR accounts"
 * dropdown.
 *
 * ⚠️ DELIBERATELY A SEPARATE, NARROW QUERY that does NOT select `fulfilment`.
 * `Campaign` and `ConnectedAccount` are baseline tables that exist in every
 * environment; `fulfilment` is the one column that might not. Splitting this
 * out means the picker still works — an admin can still SEE who owns the
 * campaign and what they could attach — even in an environment where
 * `resolveCampaignConnectMode` above has fallen back to `determined: false`
 * because the boosted-detection column itself is missing. The ATTACH action
 * is still correctly refused in that state (NOT_BOOSTED /
 * "not switched on for this environment yet") — this only affects what the
 * screen can SHOW, never what it will DO.
 */
async function loadCampaignAndCreatorAccounts(campaignId: string): Promise<{
  campaignName: string | null;
  campaignUnavailable: boolean;
  creatorAccountsUnavailable: boolean;
  creatorAccounts: Array<{
    id: string;
    platform: string;
    username: string;
    provider: string;
    disconnectedAt: string | null;
    campaignId: string | null;
    boostedFacebookCrosspost?: boolean | null;
    swelloFacebookLinked?: boolean | null;
    /** Swello's observed trial-reel eligibility (Instagram only; null = unknown). */
    swelloTrialReelEligible?: boolean | null;
    facebookScrapeUrl?: string | null;
    facebookResourceKind?: "PAGE" | "PROFILE";
  }>;
}> {
  let campaign;
  try {
    campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { id: true, name: true, userId: true, boostedFacebookCrosspost: true } });
  } catch {
    return { campaignName: null, creatorAccounts: [], campaignUnavailable: true, creatorAccountsUnavailable: true };
  }
  if (!campaign) return { campaignName: null, creatorAccounts: [], campaignUnavailable: false, creatorAccountsUnavailable: false };

  let creatorAccountsUnavailable = false;
  const accounts = await prisma.connectedAccount
    .findMany({
      where: { userId: campaign.userId, disconnectedAt: null },
      select: {
        id: true,
        platform: true,
        username: true,
        provider: true,
        disconnectedAt: true,
        campaignId: true,
        boostedFacebookScrapeUrl: true,
        boostedFacebookSyncState: true,
        swelloAccountMapping: { select: { facebookLinked: true, trialReelEligible: true } },
      },
      orderBy: { platform: "asc" },
    })
    .catch((error: unknown) => {
      // Missing newly-required metadata must be visible to operators instead
      // of rendering a blank URL that looks like a successful empty value.
      if ((error as { code?: unknown })?.code === "P2022") throw error;
      creatorAccountsUnavailable = true;
      return [];
    });

  return {
    campaignName: campaign.name,
    campaignUnavailable: false,
    creatorAccountsUnavailable,
    creatorAccounts: accounts.map((a) => ({
      id: a.id,
      platform: String(a.platform),
      username: a.username,
      provider: a.provider,
      disconnectedAt: a.disconnectedAt ? a.disconnectedAt.toISOString() : null,
      campaignId: a.campaignId,
      // The deal default, shown only on this deal's partner Instagram row.
      boostedFacebookCrosspost: a.campaignId === campaign.id ? partnerInstagramFacebookDefault(a, campaign.boostedFacebookCrosspost) : null,
      swelloFacebookLinked: a.swelloAccountMapping?.facebookLinked ?? null,
      swelloTrialReelEligible: a.swelloAccountMapping?.trialReelEligible ?? null,
      ...(a.platform === "INSTAGRAM" ? {
        facebookScrapeUrl: a.boostedFacebookScrapeUrl ?? null,
        facebookResourceKind: facebookResourceKind(a.boostedFacebookSyncState),
      } : {}),
    })),
  };
}

async function getHandler(_req: Request, { params }: Params) {
  const { error } = await requireAdmin("boosted-accounts.attach");
  if (error) return error;

  const { id: campaignId } = await params;
  const resolved = await resolveCampaignConnectMode(campaignId);
  const { rows: connections, unavailable: connectionsUnavailable } = await listAdminConnections(campaignId);
  const { campaignName, creatorAccounts, campaignUnavailable, creatorAccountsUnavailable } = await loadCampaignAndCreatorAccounts(campaignId);
  const targetAccountIds = creatorAccounts.filter(a => a.provider === "PARTNER" && a.campaignId === campaignId).map(a => a.id);
  const analyticsAccountLinks = await listAnalyticsAccountLinks(targetAccountIds);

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
    campaignName,
    connectMode: resolved.mode,
    /** False when the mode is a FAIL-CLOSED fallback rather than a read row. */
    determined: resolved.determined,
    /** True when the boosted migrations are not deployed in this environment. */
    unavailable: resolved.unavailable,
    connections,
    connectionsUnavailable,
    campaignUnavailable,
    creatorAccountsUnavailable,
    /**
     * True when this campaign holds LIVE admin-connected accounts but is no
     * longer boosted — the account still posts, the creator can now re-point
     * it, and an operator should decide what they want.
     */
    hasStaleAdminConnections: stale,
    /** The campaign owner's live connected accounts — the attach picker's options. */
    creatorAccounts,
    analyticsAccountLinks,
  });
}

/**
 * DELETE — unbind an admin-connected account from this campaign (the mirror
 * of POST). Same `requireAdmin` guard, same "the real admin, never an
 * impersonation swap" rule as POST — see {@link adminDetachAccountFromCampaign}.
 *
 * Deliberately NOT gated on the campaign still being boosted: a STALE admin
 * connection (campaign un-boosted since the attach) must still be
 * detachable, or `hasStaleAdminConnections` would be a flag an operator can
 * see but never act on from this screen.
 */
async function deleteHandler(req: Request, { params }: Params) {
  const { userId: adminUserId, error } = await requireAdmin("boosted-accounts.attach");
  if (error) return error;

  const { id: campaignId } = await params;

  const body = await parseJsonBody(req);
  const parsed = detachSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const result = await adminDetachAccountFromCampaign({
    adminUserId: adminUserId!,
    campaignId,
    connectedAccountId: parsed.data.accountId,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: DETACH_REFUSAL_STATUS[result.reason ?? "NOT_FOUND"] },
    );
  }

  return NextResponse.json(result);
}

export const GET = routeHandler(
  "admin/campaigns/[id]/connected-accounts GET",
  getHandler,
);
/**
 * ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21, verbatim): "turn off boosted
 * posting across the board for everyone, swello is disconinuiign services".
 * The partner-attach verbs (POST attaches an account or a partner handle to a
 * boosted deal, PATCH sets its Facebook / analytics sideband) are retired. GET
 * and DELETE stay, so an operator can still see and detach a stale binding.
 */
// Variadic so every existing caller (Next, old tests) still type-checks.
async function boostedRetired(..._args: unknown[]): Promise<NextResponse> {
  return NextResponse.json(
    { code: "BOOSTED_RETIRED", error: "Boosted posting has ended" },
    { status: 410 },
  );
}

export const POST = boostedRetired;
export const DELETE = routeHandler(
  "admin/campaigns/[id]/connected-accounts DELETE",
  deleteHandler,
);
export const PATCH = boostedRetired;

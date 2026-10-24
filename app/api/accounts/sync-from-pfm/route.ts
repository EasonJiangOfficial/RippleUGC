/**
 * POST /api/accounts/sync-from-pfm
 *
 * Reconciliation endpoint: pulls every Post for Me social account
 * associated with this user (via `external_id` = userId) and creates
 * matching ConnectedAccount rows + kicks off a feed sync for each.
 *
 * Called by the /accounts page on mount so that users who connected
 * on PFM's hosted success page (because redirect_url_override is off
 * by default — see lib/providers/post-for-me.ts header) don't get
 * stranded with no row in our DB.
 *
 * This is idempotent: re-running it for the same user finds the same
 * sa_* IDs, upserts the rows, and no-ops on already-synced posts.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import axios from "axios";
import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";
import type { Platform } from "@prisma/client";

// Must cover every platform the Connect buttons can pass via ?platform=.
// Keep in sync with VALID_PLATFORMS in app/api/oauth/post-for-me/callback/
// route.ts — omitting one here silently drops the typed-connect check
// (connectedPlatform stays null → requestedPlatformPresent is always false
// → post-connect polling shows a wrong-account error for that platform).
const VALID_PLATFORMS: Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

function getApiKey(): string | null {
  return process.env.POST_FOR_ME_API_KEY ?? null;
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Two modes:
  //   - Passive reconciliation (no attach query param): just sync rows;
  //     never write campaignId. Used on campaign-page mount so we don't
  //     re-attach accounts the user has explicitly unlinked.
  //   - Explicit attach (?attach=true&campaignId=...): the user clicked
  //     Connect from a specific campaign — write campaignId for both
  //     newly-created and existing rows. Used by the OAuth completion
  //     handler only.
  const { searchParams } = new URL(req.url);
  const campaignIdParam = searchParams.get("campaignId") || null;
  const attachExplicit = searchParams.get("attach") === "true";
  // The platform the user actually clicked to connect. REQUIRED for an
  // explicit attach: the reconciler only binds an account to the campaign
  // when its platform matches this, so a "TikTok" connect can never attach a
  // stray YouTube channel PFM happened to import. Passive sync omits it.
  const platformRaw = searchParams.get("platform")?.toUpperCase();
  const connectedPlatform =
    platformRaw && VALID_PLATFORMS.includes(platformRaw as Platform)
      ? (platformRaw as Platform)
      : null;

  // Validate the campaign actually belongs to this user before we assign
  // rows to it — defense against URL-tampering trying to attach an
  // account to someone else's campaign.
  let validCampaignId: string | null = null;
  if (campaignIdParam) {
    const camp = await prisma.campaign.findFirst({
      where: { id: campaignIdParam, userId: userId! },
      select: { id: true },
    });
    if (camp) validCampaignId = camp.id;
  }
  // Only allow campaignId writes when the caller explicitly opted in.
  const writeCampaignId = attachExplicit && validCampaignId !== null;

  const apiKey = getApiKey();
  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "POST_FOR_ME_API_KEY is not configured, so non-admin posting via Post for Me is disabled.",
      },
      { status: 503 },
    );
  }

  try {
    // All the upsert / adopt-only-campaign / conflict-guard logic lives in
    // the shared reconciler so this route and the OAuth callback can't
    // diverge. `attachCampaignId` is null in passive mode.
    const {
      created,
      updated,
      pfmCount,
      requestedPlatformPresent,
      boundElsewhere,
      facebookPagePick,
      accountPick,
    } = await reconcilePfmAccounts({
        userId: userId!,
        attachCampaignId: writeCampaignId ? validCampaignId : null,
        connectedPlatform,
      });

    return NextResponse.json({
      created,
      updated,
      total: created.length + updated.length,
      pfmCount,
      // false when a typed connect (platform param present) returned no
      // account on that platform → the client shows a wrong-account message.
      requestedPlatformPresent,
      // Non-empty when the connected account is actively bound to another
      // campaign → the client renders an explicit "already connected to
      // <campaign>" state instead of looping on a silent no-op.
      boundElsewhere,
      // true → several Facebook Pages came back and none was attached: the
      // deal page opens its Page picker instead of waiting for an account.
      facebookPagePick,
      // true → any other platform: several free accounts, none attached,
      // nothing said which one was picked. The deal page says so.
      accountPick,
    });
  } catch (err: unknown) {
    const detail =
      axios.isAxiosError(err) && err.response?.data
        ? typeof err.response.data === "string"
          ? err.response.data
          : JSON.stringify(err.response.data)
        : err instanceof Error
          ? err.message
          : "Unknown error";
    console.error("[sync-from-pfm] failed:", detail);
    return NextResponse.json(
      { error: `Failed to reconcile PFM accounts: ${detail}` },
      { status: 500 },
    );
  }
}

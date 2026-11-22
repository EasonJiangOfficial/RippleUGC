/**
 * GET /api/accounts/[id]/tiktok-creator-info
 *
 * Calls TikTok's /v2/post/publish/creator_info/query/ endpoint to fetch
 * the creator's allowed privacy options, interaction settings, and max
 * video duration. The PlannerSlideout uses this to:
 *   - Populate the privacy dropdown (no default — user must select)
 *   - Grey out comment/duet/stitch toggles the creator has disabled
 *   - Validate uploaded video duration before submit
 *
 * Required by TikTok's content sharing guidelines (Point 1 of "Required
 * UX Implementation in your app").
 *
 * Docs: https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info
 */
import { NextRequest, NextResponse } from "next/server";
import axios, { isAxiosError } from "axios";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { requireSession } from "@/lib/session";
import { refreshAccountToken } from "@/lib/token-refresh";
import {
  holdsPlaceholderToken,
  AGGREGATOR_TIKTOK_PRIVACY_OPTIONS,
  PARTNER_TIKTOK_PRIVACY_OPTIONS,
} from "@/lib/providers/placeholder-token";
import {
  isPartnerRailAccount,
  isTrackingOnlyAccount,
  trackingOnlyPostingMessage,
  TRACKING_ONLY_CODE,
} from "@/lib/connected-account/rails";

const TIKTOK_CREATOR_INFO_URL =
  "https://open.tiktokapis.com/v2/post/publish/creator_info/query/";

interface CreatorInfoResponse {
  data?: {
    creator_avatar_url?: string;
    creator_username?: string;
    creator_nickname?: string;
    privacy_level_options?: string[];
    comment_disabled?: boolean;
    duet_disabled?: boolean;
    stitch_disabled?: boolean;
    max_video_post_duration_sec?: number;
  };
  error?: { code: string; message: string; log_id: string };
}

interface Params {
  params: Promise<{ id: string }>;
}

export async function GET(
  _req: NextRequest,
  { params }: Params,
): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId!, platform: "TIKTOK" },
  });
  if (!account) {
    return NextResponse.json(
      { error: "TikTok account not found" },
      { status: 404 },
    );
  }

  // Rides along on EVERY error payload below. The composer's Advanced-settings
  // panel renders an inline Reconnect button on these errors, and that button
  // has to carry the campaign the account belongs to — otherwise the
  // reconnected row lands orphaned. The value is read from a row already
  // scoped to `userId`, so it can only ever be a campaign this creator owns.
  const campaignId = account.campaignId ?? null;

  // Aggregator providers (see lib/providers/placeholder-token.ts) hold the real
  // TikTok token themselves; `account.accessToken` is an encrypted PLACEHOLDER.
  // It decrypts fine, so nothing here throws — TikTok simply answers "The access
  // token is invalid or not found in the request." for every such account,
  // forever, and the UI told the creator to reconnect, which rewrites the same
  // placeholder and cannot help. Return a synthetic payload instead of calling
  // TikTok.
  //
  // `privacyLevelOptions` states what the aggregator can ACTUALLY honour, not
  // what TikTok natively supports — see AGGREGATOR_TIKTOK_PRIVACY_OPTIONS for
  // why, and for the per-provider capabilities.
  if (holdsPlaceholderToken(account.provider)) {
    return NextResponse.json({
      creatorAvatarUrl: account.profilePictureUrl ?? null,
      creatorUsername: account.username,
      creatorNickname: account.displayName ?? account.username,
      privacyLevelOptions: AGGREGATOR_TIKTOK_PRIVACY_OPTIONS[account.provider],
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      maxVideoPostDurationSec: null,
    });
  }

  // ─── PARTNER: NO TOKEN, AND A PERSON POSTS IT BY HAND ────────────────────
  //
  // The THIRD case, not a variant of the two above. A boosted handle carries
  // `accessToken: ""` — there is no credential, placeholder or otherwise — so
  // it used to fall into the `!account.accessToken` branch below and answer
  // "Account is not authenticated, please reconnect". The creator does not own
  // that account and can never OAuth it, so that advice is impossible to
  // follow and no reconnect will ever produce a token.
  //
  // The privacy list is the FULL TikTok set (see
  // PARTNER_TIKTOK_PRIVACY_OPTIONS) and comment/duet/stitch are all enabled:
  // a human picks these in the TikTok app, so nothing is mapped through an API
  // and nothing can be silently dropped.
  //
  // ⚠️ `isPartnerRailAccount` is the DISPLAY predicate and its docblock forbids
  // using it as a safety predicate. This use is safe in the only direction that
  // matters: returning true PREVENTS an outbound platform call. Nothing reaches
  // TikTok because it said yes.
  if (isPartnerRailAccount(account)) {
    return NextResponse.json({
      creatorAvatarUrl: account.profilePictureUrl ?? null,
      creatorUsername: account.username,
      creatorNickname: account.displayName ?? account.username,
      privacyLevelOptions: PARTNER_TIKTOK_PRIVACY_OPTIONS,
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      maxVideoPostDurationSec: null,
    });
  }

  // ─── TRACKING ONLY: ADDED BY USERNAME, NO LOGIN YET ──────────────────────
  // Ripple reads this account and can never post to it, so there are no
  // posting settings to fetch. The way forward is the student's own login,
  // never "reconnect" (it was never connected by login).
  if (isTrackingOnlyAccount(account)) {
    return NextResponse.json(
      {
        error: trackingOnlyPostingMessage([account.username]),
        code: TRACKING_ONLY_CODE,
        trackingOnly: true,
      },
      { status: 409 },
    );
  }

  if (!account.accessToken) {
    return NextResponse.json(
      { error: "Account is not authenticated, please reconnect", campaignId },
      { status: 400 },
    );
  }

  // Auto-refresh expired tokens (TikTok access tokens last 24 hours)
  if (account.tokenExpiresAt && new Date(account.tokenExpiresAt) < new Date()) {
    try {
      await refreshAccountToken(account);
    } catch {
      return NextResponse.json(
        { error: "Token refresh failed, please reconnect this account", campaignId },
        { status: 401 },
      );
    }
  }

  const fresh = await prisma.connectedAccount.findUnique({
    where: { id },
    select: { accessToken: true },
  });
  const decryptedToken = decrypt(fresh!.accessToken);

  try {
    const res = await axios.post<CreatorInfoResponse>(
      TIKTOK_CREATOR_INFO_URL,
      {},
      {
        headers: {
          Authorization: `Bearer ${decryptedToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        timeout: 10_000,
      },
    );

    if (res.data.error?.code && res.data.error.code !== "ok") {
      return NextResponse.json(
        {
          error: `TikTok API error: ${res.data.error.message}`,
          tiktokErrorCode: res.data.error.code,
          campaignId,
        },
        { status: 502 },
      );
    }

    const data = res.data.data;
    if (!data) {
      return NextResponse.json(
        { error: "TikTok returned no creator info data", campaignId },
        { status: 502 },
      );
    }

    return NextResponse.json({
      creatorAvatarUrl: data.creator_avatar_url ?? null,
      creatorUsername: data.creator_username ?? null,
      creatorNickname: data.creator_nickname ?? null,
      privacyLevelOptions: data.privacy_level_options ?? [],
      commentDisabled: data.comment_disabled === true,
      duetDisabled: data.duet_disabled === true,
      stitchDisabled: data.stitch_disabled === true,
      maxVideoPostDurationSec: data.max_video_post_duration_sec ?? null,
    });
  } catch (err: unknown) {
    if (isAxiosError(err)) {
      const tiktokError = (err.response?.data as { error?: { message?: string; code?: string } } | undefined)?.error;
      const detail = tiktokError?.message ?? err.message;
      console.error(
        `[tiktok-creator-info] Failed for account ${id}: HTTP ${err.response?.status} ${detail}`,
      );
      // TikTok answers a dead token with HTTP 401 (`access_token_invalid`),
      // which axios throws: carry its code here too, so a caller can tell
      // "reconnect" from "TikTok is down" without reading TikTok's text.
      return NextResponse.json(
        { error: `TikTok API failed: ${detail}`, ...(tiktokError?.code ? { tiktokErrorCode: tiktokError.code } : {}), campaignId },
        { status: 502 },
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[tiktok-creator-info] Failed for account ${id}:`, msg);
    return NextResponse.json(
      { error: "Failed to fetch creator info", campaignId },
      { status: 500 },
    );
  }
}

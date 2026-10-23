import { DRIVE_FOLDER_ROLLOUT_MESSAGE, isDriveFolderRolloutRefusal } from "@/lib/drive/folder-rollout";
/**
 * GET /api/oauth/google-drive/callback
 * Exchanges Google OAuth code for tokens, encrypts and stores them
 * on the DriveWatchFolder for the given campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import { addSeconds } from "date-fns";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { verifyOAuthNonce } from "@/lib/oauth-state";
import {
  popupCloseOrRedirect,
  sessionExpiredResponse,
} from "@/lib/oauth-callback";
import {
  buildOAuthResumePath,
  readOAuthTransportCookie,
} from "@/lib/oauth-transport";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export async function GET(req: NextRequest) {
  // Google Drive auto-import is a Pro-marketed feature. Gate the OAuth
  // callback BEFORE the token exchange (and before any DB write) so a Free
  // user can't connect Drive credentials — matches the requireSoftwareFeatureUser gate on
  // the drive-watch POST/PATCH routes.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) {
    // Session-absent (401) is the "nothing happens" case — degrade gracefully
    // (transport-aware) instead of stranding the popup on a bare JSON 401. A
    // plan denial (403) / other is a REAL authz outcome and keeps its existing
    // JSON response (a Free user cannot reach this callback without a mid-flow
    // downgrade, and the drive-watch routes gate the same way).
    if (error.status === 401) {
      // Resume the ACTUAL Drive connect (campaignId rides in the OAuth state),
      // not a generic /campaigns landing.
      const stateForResume = new URL(req.url).searchParams.get("state");
      const resumeCampaignId = stateForResume?.includes(":")
        ? stateForResume.split(":")[1]
        : null;
      return sessionExpiredResponse(
        req,
        "google-drive",
        buildOAuthResumePath(
          "google-drive",
          resumeCampaignId,
          readOAuthTransportCookie(req),
        ),
      );
    }
    return error;
  }

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // Verify OAuth state nonce to prevent CSRF
  const nonceValid = await verifyOAuthNonce(userId!, state);
  if (!nonceValid) {
    return popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}/campaigns?error=invalid_state`,
      "google-drive",
      false,
    );
  }

  // Extract campaignId from the state param (format: "nonce:campaignId")
  const campaignId = state?.includes(":") ? state!.split(":")[1] : null;

  const watchFolderId = state?.split(":")[2] ?? null;

  if (errorParam || !code) {
    return popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId ?? ""}?error=google_drive_denied`,
      "google-drive",
      false,
    );
  }

  if (!campaignId) {
    return popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}/campaigns?error=missing_campaign`,
      "google-drive",
      false,
    );
  }

  try {
    // Verify the campaign belongs to this user AND is not archived. An archived
    // campaign is excluded from the plan count and rejects new posts, so we must
    // not persist a Drive token binding for it — otherwise a downgraded user
    // could complete OAuth and store Drive credentials on a campaign that the
    // drive-watch POST/batch routes already block. The `archivedAt: null` here
    // mirrors `verifyActiveCampaignOwnership` on the drive-watch POST route.
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId!, archivedAt: null },
    });
    if (!campaign) {
      return popupCloseOrRedirect(
        req,
        `${process.env.NEXTAUTH_URL}/campaigns?error=campaign_not_found`,
        "google-drive",
        false,
      );
    }

    // Exchange code for tokens
    const tokenRes = await axios.post(GOOGLE_TOKEN_URL, {
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      code,
      grant_type: "authorization_code",
      redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/google-drive/callback`,
    });

    const {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: expiresIn,
    } = tokenRes.data as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    const encryptedAccess = encrypt(accessToken);
    const encryptedRefresh = refreshToken ? encrypt(refreshToken) : null;
    const tokenExpiry = addSeconds(new Date(), expiresIn);

    // Revalidate the selected folder after OAuth; never rotate a sibling's credentials.
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${campaignId} AND "userId"=${userId!} FOR UPDATE`;
      const folders = watchFolderId === "new" ? [] : await tx.driveWatchFolder.findMany({
        where: { campaignId, userId: userId!, ...(watchFolderId ? { id: watchFolderId } : {}) }, take: 2,
      });
      if (folders.length > 1 || (watchFolderId && watchFolderId !== "new" && !folders.length)) {
        throw new Error("Choose a Drive folder and reconnect it");
      }
      const existing = folders[0];
      const tokens = { driveAccessToken: encryptedAccess, ...(encryptedRefresh ? { driveRefreshToken: encryptedRefresh } : {}), driveTokenExpiry: tokenExpiry };
      if (existing) await tx.driveWatchFolder.update({ where: { id: existing.id, campaignId, userId: userId! }, data: tokens });
      else await tx.driveWatchFolder.create({ data: { userId: userId!, campaignId, folderId: "", folderName: "", ...tokens, isActive: false } });
    });

    return popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?success=google_drive`,
      "google-drive",
      true,
    );
  } catch (err: unknown) {
    const detail =
      isDriveFolderRolloutRefusal(err) ? DRIVE_FOLDER_ROLLOUT_MESSAGE : err instanceof Error ? err.message : "Unknown error";
    console.error("[google-drive/callback] OAuth error:", detail);
    const errorMsg = encodeURIComponent(detail);
    return popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId ?? ""}?error=google_drive_failed&detail=${errorMsg}`,
      "google-drive",
      false,
    );
  }
}

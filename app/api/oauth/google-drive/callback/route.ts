/**
 * GET /api/oauth/google-drive/callback
 * Exchanges Google OAuth code for tokens, encrypts and stores them
 * on the DriveWatchFolder for the given campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import dayjs from "dayjs";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { verifyOAuthNonce } from "@/lib/oauth-state";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/**
 * If the callback was opened in a popup, render an HTML page that
 * notifies the opener via postMessage and closes itself.
 * If opened as a normal redirect, fall back to a standard redirect.
 */
function popupCloseOrRedirect(
  fallbackUrl: string,
  platform: string,
  success: boolean,
): NextResponse {
  const safeData = JSON.stringify({ type: "oauth_complete", platform, success });
  const safeFallback = JSON.stringify(fallbackUrl);
  const safeOrigin = JSON.stringify(process.env.NEXTAUTH_URL ?? "");
  const html = `<!DOCTYPE html><html><body><script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${safeData}, ${safeOrigin});
        setTimeout(function() { window.close(); }, 500);
      } else {
        window.location.href = ${safeFallback};
      }
    } catch(e) {
      window.location.href = ${safeFallback};
    }
  </script><noscript><a href="${encodeURI(fallbackUrl)}">Click here to continue</a></noscript></body></html>`;

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html" },
  });
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // Verify OAuth state nonce to prevent CSRF
  const nonceValid = await verifyOAuthNonce(userId!, state);
  if (!nonceValid) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/campaigns?error=invalid_state`,
      "google-drive",
      false,
    );
  }

  // Extract campaignId from the state param (format: "nonce:campaignId")
  const campaignId = state?.includes(":") ? state!.split(":").slice(1).join(":") : null;

  if (errorParam || !code) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId ?? ""}?error=google_drive_denied`,
      "google-drive",
      false,
    );
  }

  if (!campaignId) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/campaigns?error=missing_campaign`,
      "google-drive",
      false,
    );
  }

  try {
    // Verify the campaign belongs to this user
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId! },
    });
    if (!campaign) {
      return popupCloseOrRedirect(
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
    const tokenExpiry = dayjs().add(expiresIn, "second").toDate();

    // Upsert the DriveWatchFolder with the new tokens
    await prisma.driveWatchFolder.upsert({
      where: { campaignId },
      create: {
        userId: userId!,
        campaignId,
        folderId: "",       // will be set when user picks a folder
        folderName: "",     // will be set when user picks a folder
        driveAccessToken: encryptedAccess,
        driveRefreshToken: encryptedRefresh,
        driveTokenExpiry: tokenExpiry,
        isActive: false,    // not active until folder is selected
      },
      update: {
        driveAccessToken: encryptedAccess,
        ...(encryptedRefresh ? { driveRefreshToken: encryptedRefresh } : {}),
        driveTokenExpiry: tokenExpiry,
      },
    });

    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?success=google_drive`,
      "google-drive",
      true,
    );
  } catch (err: unknown) {
    const detail =
      err instanceof Error ? err.message : "Unknown error";
    console.error("[google-drive/callback] OAuth error:", detail);
    const errorMsg = encodeURIComponent(detail);
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId ?? ""}?error=google_drive_failed&detail=${errorMsg}`,
      "google-drive",
      false,
    );
  }
}

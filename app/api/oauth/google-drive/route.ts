/**
 * GET /api/oauth/google-drive?campaignId=xxx
 * Initiates Google OAuth to grant Drive read-only access for a campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { storeOAuthNonce } from "@/lib/oauth-state";
import {
  OAUTH_TRANSPORT_PARAM,
  normalizeTransport,
  setOAuthTransportCookie,
} from "@/lib/oauth-transport";
import {
  detectInAppWebview,
  providerBlocksWebview,
  webviewOpenInBrowserInterstitial,
  WEBVIEW_ACK_PARAM,
} from "@/lib/oauth-webview";
import { logOAuthFailure } from "@/lib/oauth-telemetry";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export async function GET(req: NextRequest) {
  // Connecting a Drive account is only useful for the Pro-only batch/auto-import
  // suite — gate the OAuth entry point Pro so Free users can't even start it.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  if (!campaignId) {
    return NextResponse.json(
      { error: "campaignId is required" },
      { status: 400 },
    );
  }

  // In-app webview guard (see instagram/route.ts) — Google returns
  // 403 disallowed_useragent in embedded webviews; webview_ack=1 is the hatch.
  if (
    detectInAppWebview(req.headers.get("user-agent")) &&
    providerBlocksWebview("google-drive") &&
    searchParams.get(WEBVIEW_ACK_PARAM) !== "1"
  ) {
    logOAuthFailure({
      branch: "webview_blocked",
      platform: "google-drive",
      userId,
    });
    return webviewOpenInBrowserInterstitial(req, "google-drive");
  }

  const watchFolderId = searchParams.get("watchFolderId");
  if (watchFolderId && watchFolderId !== "new") {
    const folder = await prisma.driveWatchFolder.findFirst({ where: { id: watchFolderId, campaignId, userId: userId! }, select: { id: true } });
    if (!folder) return NextResponse.json({ error: "Drive folder not found" }, { status: 404 });
  }
  // Generate nonce and store in Redis for CSRF verification on callback
  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = `${nonce}:${campaignId}${watchFolderId ? `:${watchFolderId}` : ""}`;

  const redirectUri = `${process.env.NEXTAUTH_URL}/api/oauth/google-drive/callback`;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    // ⚠️ `select_account` IS LOAD-BEARING — DO NOT REDUCE THIS BACK TO "consent".
    //
    // A creator connects a DIFFERENT social account per UGC deal, and the
    // browser is usually already signed into one Google account. With
    // prompt=consent alone Google silently reuses that signed-in account and
    // never offers a chooser, so the creator can only ever connect the account
    // their browser happens to hold. Reported from production 2026-08-26.
    //
    // Space-delimited prompt values compose: `select_account` restores the
    // chooser, `consent` keeps the refresh_token guarantee below.
    // access_type=offline + prompt=consent guarantees a refresh_token on every connect
    access_type: "offline",
    prompt: "select_account consent",
    state,
  });

  const fullUrl = `${GOOGLE_AUTH_URL}?${params.toString()}`;
  const res = NextResponse.redirect(fullUrl);
  // Persist the launcher's transport choice (see instagram/route.ts).
  setOAuthTransportCookie(
    res,
    normalizeTransport(searchParams.get(OAUTH_TRANSPORT_PARAM)),
  );
  return res;
}

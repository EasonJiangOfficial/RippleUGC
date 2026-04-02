/**
 * GET /api/oauth/instagram/callback
 * Instagram Login API (instagram.com/oauth) — works with Business & Creator accounts.
 * Exchanges code for long-lived token and saves ConnectedAccount.
 */
import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import dayjs from "dayjs";
import { encrypt } from "@/lib/encrypt";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { requireDefined } from "@/lib/guards";

const IG_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const IG_GRAPH = "https://graph.instagram.com";

export async function GET(req: NextRequest) {
  // Debug: log cookies to diagnose session issues
  const allCookies = req.cookies.getAll();
  console.log("[instagram/callback] cookies:", allCookies.map(c => c.name));

  const { userId, error } = await requireSession();
  if (error) {
    console.error("[instagram/callback] Session check failed — no valid session. userId:", userId);
    return error;
  }
  console.log("[instagram/callback] Session OK, userId:", userId);

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  const cookieStore = await cookies();
  const savedState = cookieStore.get("ig_oauth_state")?.value;
  const campaignId = cookieStore.get("ig_oauth_campaign")?.value ?? null;
  cookieStore.delete("ig_oauth_state");
  cookieStore.delete("ig_oauth_campaign");

  requireDefined(code, 'OAuth authorization code');
  requireDefined(userId, 'authenticated session');

  console.log("[instagram/callback] Received params — code:", code ? `${code.substring(0, 10)}...` : "MISSING", "error:", errorParam ?? "none");
  console.log("[instagram/callback] Full URL:", req.url);

  if (errorParam || !code || state !== savedState) {
    console.error("[instagram/callback] Denied or no code. errorParam:", errorParam, "error_reason:", searchParams.get("error_reason"), "error_description:", searchParams.get("error_description"));
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=instagram_denied`
    );
  }

  try {
    // Step 1: Exchange code for short-lived token
    console.log("[instagram/callback] Step 1: Exchanging code for short-lived token...");
    const tokenForm = new URLSearchParams({
      client_id: process.env.INSTAGRAM_APP_ID!,
      client_secret: process.env.INSTAGRAM_APP_SECRET!,
      grant_type: "authorization_code",
      redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/instagram/callback`,
      code,
    });

    const shortRes = await axios.post(IG_TOKEN_URL, tokenForm.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    const shortToken: string = shortRes.data.access_token;
    const igUserId: string = String(shortRes.data.user_id);
    console.log("[instagram/callback] Step 1 OK — got short-lived token, igUserId:", igUserId);

    // Step 2: Exchange for long-lived token (60 days)
    console.log("[instagram/callback] Step 2: Exchanging for long-lived token...");
    console.log("[instagram/callback] Using INSTAGRAM_APP_SECRET:", process.env.INSTAGRAM_APP_SECRET ? `${process.env.INSTAGRAM_APP_SECRET.substring(0, 6)}...` : "MISSING");
    const longRes = await axios.get(`${IG_GRAPH}/access_token`, {
      params: {
        grant_type: "ig_exchange_token",
        client_secret: process.env.INSTAGRAM_APP_SECRET!,
        access_token: shortToken,
      },
    });
    const longToken: string = longRes.data.access_token;
    const expiresIn: number = longRes.data.expires_in;
    console.log("[instagram/callback] Step 2 OK — got long-lived token, expires in:", expiresIn, "seconds");

    // Step 3: Get Instagram username
    const userRes = await axios.get(`${IG_GRAPH}/me`, {
      params: { fields: "id,username", access_token: longToken },
    });
    const username: string = userRes.data.username;

    const encryptedToken = encrypt(longToken);

    await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: "INSTAGRAM",
          platformUserId: igUserId,
        },
      },
      create: {
        userId: userId!,
        platform: "INSTAGRAM",
        platformUserId: igUserId,
        username,
        accessToken: encryptedToken,
        tokenExpiresAt: dayjs().add(expiresIn, "second").toDate(),
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        username,
        accessToken: encryptedToken,
        tokenExpiresAt: dayjs().add(expiresIn, "second").toDate(),
        ...(campaignId ? { campaignId } : {}),
      },
    });

    // Fire-and-forget initial sync of all Instagram posts
    const savedAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, platform: "INSTAGRAM", platformUserId: igUserId },
    });
    if (savedAccount) {
      syncInstagramPosts(savedAccount.id, igUserId, longToken).catch((err) =>
        console.error("[instagram/callback] Initial sync failed:", err)
      );
    }

    const redirect = campaignId
      ? `/campaigns/${campaignId}?success=instagram`
      : `/accounts?success=instagram`;
    return NextResponse.redirect(`${process.env.NEXTAUTH_URL}${redirect}`);
  } catch (err: any) {
    const detail = err?.response?.data?.error_message
      ?? err?.response?.data?.error?.message
      ?? err?.message
      ?? "Unknown error";
    const status = err?.response?.status ?? "unknown";
    const step = err?.config?.url?.includes("oauth/access_token")
      ? "token_exchange"
      : err?.config?.url?.includes("ig_exchange_token") || err?.config?.url?.includes("/access_token")
      ? "long_lived_token"
      : err?.config?.url?.includes("/me")
      ? "fetch_profile"
      : "unknown_step";
    console.error(`[instagram/callback] ===== INSTAGRAM OAUTH ERROR =====`);
    console.error(`[instagram/callback] Step: ${step}`);
    console.error(`[instagram/callback] HTTP Status: ${status}`);
    console.error(`[instagram/callback] Detail: ${detail}`);
    console.error(`[instagram/callback] Response body:`, JSON.stringify(err?.response?.data, null, 2));
    console.error(`[instagram/callback] Request URL:`, err?.config?.url);
    console.error(`[instagram/callback] Request params:`, JSON.stringify(err?.config?.params));
    console.error(`[instagram/callback] Error message:`, err?.message);
    console.error(`[instagram/callback] ================================`);
    const errorMsg = encodeURIComponent(`${step}: ${detail} (HTTP ${status})`);
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=instagram_failed&detail=${errorMsg}`
    );
  }
}

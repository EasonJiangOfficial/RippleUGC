/**
 * GET /api/oauth/instagram?campaignId=xxx
 * campaignId is optional — if provided the new account will be assigned to that campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { cookies } from "next/headers";
import crypto from "crypto";

const INSTAGRAM_AUTH_URL = "https://www.instagram.com/oauth/authorize";

export async function GET(req: NextRequest) {
  const { error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  const state = crypto.randomUUID();
  const cookieStore = await cookies();
  const isSecure = process.env.NEXTAUTH_URL?.startsWith("https") ?? false;
  cookieStore.set("ig_oauth_state", state, {
    httpOnly: true,
    secure: isSecure,
    maxAge: 600,
    path: "/",
  });
  if (campaignId) {
    cookieStore.set("ig_oauth_campaign", campaignId, {
      httpOnly: true,
      secure: isSecure,
      maxAge: 600,
      path: "/",
    });
  }

  const redirectUri = `${process.env.NEXTAUTH_URL}/api/oauth/instagram/callback`;
  const params = new URLSearchParams({
    client_id: process.env.INSTAGRAM_APP_ID!,
    redirect_uri: redirectUri,
    scope: [
      "instagram_business_basic",
      "instagram_business_content_publish",
    ].join(","),
    response_type: "code",
    state,
  });

  const fullUrl = `${INSTAGRAM_AUTH_URL}?${params.toString()}`;
  console.log("[instagram/oauth] Redirecting to Instagram authorization");
  console.log("[instagram/oauth] INSTAGRAM_APP_ID:", process.env.INSTAGRAM_APP_ID ?? "MISSING");
  console.log("[instagram/oauth] redirect_uri:", redirectUri);
  console.log("[instagram/oauth] Full URL:", fullUrl);

  return NextResponse.redirect(fullUrl);
}

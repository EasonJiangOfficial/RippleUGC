/**
 * GET /api/oauth/tiktok?campaignId=xxx
 * campaignId is optional — if provided the new account will be assigned to that campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { createId } from "@paralleldrive/cuid2";
import { cookies } from "next/headers";

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";

export async function GET(req: NextRequest) {
  const { error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  const state = createId();
  const cookieStore = await cookies();
  const isSecure = process.env.NEXTAUTH_URL?.startsWith("https") ?? false;
  cookieStore.set("tiktok_oauth_state", state, {
    httpOnly: true,
    secure: isSecure,
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  if (campaignId) {
    cookieStore.set("tiktok_oauth_campaign", campaignId, {
      httpOnly: true,
      secure: isSecure,
      sameSite: "lax",
      maxAge: 600,
      path: "/",
    });
  }

  const params = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY!,
    scope: "user.info.basic,user.info.profile,user.info.stats,video.list,video.publish,video.upload",
    response_type: "code",
    redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/tiktok/callback`,
    state,
    // Always show the authorization page so users can pick which account to connect
    disable_auto_auth: "1",
  });

  return NextResponse.redirect(`${TIKTOK_AUTH_URL}?${params.toString()}`);
}

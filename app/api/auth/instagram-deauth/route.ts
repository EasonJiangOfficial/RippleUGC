/**
 * POST /api/auth/instagram-deauth
 *
 * Meta calls this endpoint when a user revokes RippleUGC's access from
 * within their Instagram settings (Settings → Apps and websites → Active →
 * Remove). Required for App Review approval.
 *
 * Meta sends a `signed_request` form parameter — we verify the HMAC-SHA256
 * signature using INSTAGRAM_APP_SECRET, then mark the matching
 * ConnectedAccount as disconnected so the user is prompted to reconnect
 * if they ever come back.
 *
 * Docs: https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback/
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyMetaSignedRequest } from "@/lib/meta-signed-request";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const appSecret = process.env.INSTAGRAM_APP_SECRET;
  if (!appSecret) {
    console.error("[ig-deauth] INSTAGRAM_APP_SECRET is not configured");
    return NextResponse.json({ error: "Server misconfigured" }, { status: 500 });
  }

  let signedRequest: string | null = null;
  try {
    const form = await req.formData();
    const value = form.get("signed_request");
    signedRequest = typeof value === "string" ? value : null;
  } catch {
    // Fall through — handled below
  }

  if (!signedRequest) {
    return NextResponse.json(
      { error: "Missing signed_request" },
      { status: 400 },
    );
  }

  const payload = verifyMetaSignedRequest(signedRequest, appSecret);
  if (!payload || !payload.user_id) {
    console.error("[ig-deauth] Invalid signed_request");
    return NextResponse.json(
      { error: "Invalid signed_request" },
      { status: 400 },
    );
  }

  const igUserId = payload.user_id;
  const now = new Date();

  // Mark all ConnectedAccount rows for this IG user as disconnected. There
  // can be multiple if the same IG account was connected by different
  // RippleUGC users (rare but allowed by the schema).
  const result = await prisma.connectedAccount.updateMany({
    where: { platform: "INSTAGRAM", platformUserId: igUserId },
    data: { disconnectedAt: now, accessToken: "", tokenExpiresAt: new Date(0) },
  });

  console.log(
    `[ig-deauth] User ${igUserId} deauthorized — disconnected ${result.count} ConnectedAccount row(s)`,
  );

  return NextResponse.json({ success: true });
}

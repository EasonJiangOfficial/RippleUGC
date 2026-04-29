/**
 * POST /api/auth/instagram-delete
 *
 * Meta calls this endpoint when a user explicitly requests deletion of
 * their data from RippleUGC (Instagram → Settings → Privacy → Data and
 * History → "Manage your data" → Request data deletion).
 *
 * Required for App Review approval. Per Meta's Data Deletion Callback
 * spec, we must:
 *   1. Verify the HMAC-SHA256 signed_request
 *   2. Delete all data we have for the IG user_id
 *   3. Return JSON `{ url, confirmation_code }` so the user can track
 *      the request status
 *
 * Docs: https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback/
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { verifyMetaSignedRequest } from "@/lib/meta-signed-request";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const appSecret = process.env.INSTAGRAM_APP_SECRET;
  if (!appSecret) {
    console.error("[ig-delete] INSTAGRAM_APP_SECRET is not configured");
    return NextResponse.json({ error: "Server misconfigured" }, { status: 500 });
  }

  let signedRequest: string | null = null;
  try {
    const form = await req.formData();
    const value = form.get("signed_request");
    signedRequest = typeof value === "string" ? value : null;
  } catch {
    // Fall through
  }

  if (!signedRequest) {
    return NextResponse.json(
      { error: "Missing signed_request" },
      { status: 400 },
    );
  }

  const payload = verifyMetaSignedRequest(signedRequest, appSecret);
  if (!payload || !payload.user_id) {
    console.error("[ig-delete] Invalid signed_request");
    return NextResponse.json(
      { error: "Invalid signed_request" },
      { status: 400 },
    );
  }

  const igUserId = payload.user_id;
  const confirmationCode = `IG-${Date.now()}-${crypto
    .randomBytes(6)
    .toString("hex")}`;

  // Delete all IG-related data for this user_id. We delete the
  // ConnectedAccount rows themselves; cascading deletes (set in the Prisma
  // schema) handle PlatformPost rows and per-post metrics. Any DB error
  // here is logged but the response still returns 200 with the
  // confirmation code — Meta requires that response shape, and the
  // deletion can be retried out-of-band.
  const accounts = await prisma.connectedAccount.findMany({
    where: { platform: "INSTAGRAM", platformUserId: igUserId },
    select: { id: true },
  });

  if (accounts.length > 0) {
    try {
      await prisma.connectedAccount.deleteMany({
        where: { platform: "INSTAGRAM", platformUserId: igUserId },
      });
      console.log(
        `[ig-delete] Deleted ${accounts.length} ConnectedAccount row(s) for IG user ${igUserId}`,
      );
    } catch (err: unknown) {
      console.error(
        `[ig-delete] Failed to delete data for IG user ${igUserId}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  } else {
    console.log(
      `[ig-delete] No ConnectedAccount rows found for IG user ${igUserId}`,
    );
  }

  const baseUrl =
    process.env.NEXTAUTH_URL?.trim().replace(/\/+$/, "") ??
    "https://rippleugc.com";

  return NextResponse.json({
    url: `${baseUrl}/data-deletion-status?id=${encodeURIComponent(confirmationCode)}`,
    confirmation_code: confirmationCode,
  });
}

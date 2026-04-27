/**
 * POST /api/oauth/facebook/select-page
 *
 * Body: { pageId, igBusinessAccountId, campaignId? }
 *
 * Called by the /accounts page when the user has chosen a Page from the
 * picker UI. Resolves the pending OAuth state stashed in Redis, validates the
 * pageId/igBusinessAccountId match a stored page, and runs the same finalize
 * logic as the auto-finalize path in the callback.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import {
  getFbOauthPending,
  deleteFbOauthPending,
} from "@/lib/oauth-state";
import { connectFacebookPage } from "@/lib/instagram/connect-fb-page";

const bodySchema = z.object({
  pageId: z.string().min(1),
  igBusinessAccountId: z.string().min(1),
  campaignId: z.string().nullish(),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const { pageId, igBusinessAccountId, campaignId } = parsed.data;

  const pending = await getFbOauthPending(userId!);
  if (!pending) {
    return NextResponse.json({ error: "no_pending_oauth" }, { status: 400 });
  }

  const matchedPage = pending.pages.find(
    (p) =>
      p.pageId === pageId && p.igBusinessAccountId === igBusinessAccountId,
  );
  if (!matchedPage) {
    return NextResponse.json({ error: "invalid_page" }, { status: 400 });
  }

  try {
    const result = await connectFacebookPage({
      userId: userId!,
      igBusinessAccountId: matchedPage.igBusinessAccountId,
      pageId: matchedPage.pageId,
      pageName: matchedPage.pageName,
      pageAccessToken: matchedPage.pageAccessToken,
      userAccessToken: pending.userToken,
      userTokenExpiresIn: pending.userTokenExpiresIn,
      campaignId: campaignId ?? pending.campaignId ?? null,
    });

    await deleteFbOauthPending(userId!);

    return NextResponse.json({
      success: true,
      account: {
        id: result.id,
        username: result.username,
        igBusinessAccountId: result.igBusinessAccountId,
        pageId: result.pageId,
        pageName: result.pageName,
      },
    });
  } catch (err: unknown) {
    console.error(
      "[facebook/select-page] finalize failed:",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ error: "finalize_failed" }, { status: 500 });
  }
}

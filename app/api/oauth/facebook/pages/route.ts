/**
 * GET /api/oauth/facebook/pages
 *
 * Returns the pending Pages list stashed by the OAuth callback when a user
 * has 2+ Pages with linked IG Business Accounts and needs to pick one.
 *
 * Never returns the user-level access token — only the page metadata needed
 * for the picker UI.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getFbOauthPending } from "@/lib/oauth-state";

export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const pending = await getFbOauthPending(userId!);
  if (!pending) {
    return NextResponse.json({ error: "no_pending_oauth" }, { status: 404 });
  }

  return NextResponse.json({
    pages: pending.pages.map((p) => ({
      pageId: p.pageId,
      pageName: p.pageName,
      igBusinessAccountId: p.igBusinessAccountId,
    })),
    campaignId: pending.campaignId,
  });
}

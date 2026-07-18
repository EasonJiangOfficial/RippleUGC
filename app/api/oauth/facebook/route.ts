/**
 * GET /api/oauth/facebook?campaignId=xxx
 * campaignId is optional — if provided the new account is assigned to that
 * campaign.
 *
 * Facebook connect — Phase 1 is Post-for-Me ONLY (no direct provider):
 *   - EVERYONE (USER / ADMIN / REVIEWER) → POST_FOR_ME. PFM holds its own
 *     approved Meta credentials, so Facebook Pages connect through PFM's
 *     hosted OAuth with zero Meta App Review on our side.
 *   - FACEBOOK_DIRECT (our own Meta app, reviewer-only — mirroring the
 *     META_DIRECT/TIKTOK_DIRECT/YOUTUBE_DIRECT pattern) is explicitly
 *     Phase 2: see docs/plans/facebook-integration.md §3.4. Until it ships,
 *     this route does NOT consult resolveProviderForNewConnection — there
 *     is no direct provider for FACEBOOK to route a reviewer to
 *     (resolveDirectProviderFor would throw).
 *
 * Mirrors the PFM branch of the Instagram/TikTok/YouTube start routes:
 * build PFM's hosted auth URL, then stash platform + campaign in the
 * `pfm_return` cookie (PFM Quickstart ignores per-request redirect
 * overrides, so the callback gets no query params).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getProvider } from "@/lib/providers/registry";
import {
  setPfmReturnCookie,
  safeWizardReturnUrl,
} from "@/lib/oauth-pfm-return";
import { setPfmPendingAttach } from "@/lib/oauth-pfm-pending-attach";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") || null;
  // Account-level connect (no campaignId) may request an allow-listed return
  // destination — the join wizard's inline connect returns to
  // /campaigns/join?master=<id> after a same-tab OAuth round-trip.
  const returnUrl = safeWizardReturnUrl(searchParams.get("returnUrl"));

  try {
    const provider = await getProvider("POST_FOR_ME");
    const url = await provider.buildAuthRedirectUrl({
      userId: userId!,
      platform: "FACEBOOK",
      campaignId,
      returnUrl: campaignId ? `/campaigns/${campaignId}` : "/accounts",
    });
    console.log(
      `[oauth/facebook] routing to provider=POST_FOR_ME user=${userId}`,
    );
    const res = NextResponse.redirect(url);
    // PFM Quickstart ignores per-request redirect overrides, so the
    // callback gets no query params — stash the return destination in a
    // cookie it can read instead.
    setPfmReturnCookie(res, { platform: "FACEBOOK", campaignId, returnUrl });
    // Reliable campaign bind via the PFM webhook (see oauth-pfm-pending-attach).
    await setPfmPendingAttach(userId!, "FACEBOOK", campaignId);
    return res;
  } catch (err: unknown) {
    console.error(
      "[oauth/facebook] provider=POST_FOR_ME init failed:",
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to initiate Facebook OAuth",
      },
      { status: 500 },
    );
  }
}

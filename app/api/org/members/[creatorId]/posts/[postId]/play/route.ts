/**
 * GET /api/org/members/[creatorId]/posts/[postId]/play?orgKind=brand|community[&probe=1]
 *   Inline playback of one member post in the coach slideout. `postId` is the
 *   PlatformPost ROW id. Owner, 2026-10-24, verbatim: "I should be able to
 *   play these videos on ripple".
 *
 * The probe contract of the inspiration play route
 * (app/api/inspiration/video/[id]/play), so `InlineVideoPlayer` drives it
 * unchanged through its `playUrl` prop:
 *   - `probe=1` -> 200 `{ state, reason, url? }` ALWAYS (`url` only when
 *     playable: the presigned GET the <video> points straight at, so Range
 *     and 206 come from S3, never through this route);
 *   - bare -> 302 to the bytes (`Cache-Control: private, no-store`), 501
 *     unsupported, 503 unavailable.
 *
 * Gate: lib/org/post-detail.ts, exactly (400 bad orgKind, 401 no session, 403
 * not an OWNER/MANAGER of that org or creator not on its roster, 404 post
 * outside the org's account lens). Resolution: lib/org/post-playback.ts.
 * Money-free and email-free; never writes storage itself and never logs a
 * URL. Rate-limited per signed-in person (`gate.userId`).
 *
 * Owner, 2026-10-25, "Yes, fetch and save (Recommended)": an imported
 * Instagram or TikTok post with no live Ripple clip is fetched ONCE through
 * the paid provider (Looter2 / tiktok-api23, existing daily caps) and
 * mirrored to S3 by the worker (enqueue only, source PLATFORM_POST); every
 * later play presigns the mirror for free. The spend bound and its proof
 * live in lib/org/post-playback.ts's module doc. `retry=1` (the player's
 * Retry) may override a failed attempt's 24h lockout, 10/min per person and
 * one forced fetch per post per 10 minutes, under a hard 24 Looter2 calls per
 * post per day.
 *
 * Owner, 2026-10-29: "sometimes ... it doesn't allow me to play the video".
 * A copy with no bytes of its own (a Facebook copy, say) plays another copy
 * of the same video in this same lens; the probe names it `playedPostId`.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import {
  NO_STORE,
  findPostForPlayback,
  findSiblingCopiesForPlayback,
  playOrgPost,
} from "@/lib/org/post-playback";
import { checkRateLimit } from "@/lib/rate-limit";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; postId: string }> },
) {
  const { creatorId, postId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;
  const { gate } = gated;

  const probe = req.nextUrl.searchParams.get("probe") === "1";
  // The inspiration play route's two buckets and numbers: the player polls
  // `probe=1`, the <video> fallback src hits the bare route.
  const rl = probe
    ? await checkRateLimit(`org-post-video-probe:${gate.userId}`, { maxRequests: 240, windowSec: 60 })
    : await checkRateLimit(`org-post-video-play:${gate.userId}`, { maxRequests: 60, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: NO_STORE });
  }

  const post = await findPostForPlayback(gate, creatorId, postId);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404, headers: NO_STORE });
  }

  return playOrgPost(
    post,
    {
      userId: gate.userId,
      probe,
      retry: req.nextUrl.searchParams.get("retry") === "1",
    },
    // The same video's other copies, read only when this copy has no bytes of
    // its own: through the slideout's group read and this same lens.
    { siblings: () => findSiblingCopiesForPlayback(gate, creatorId, post) },
  );
}

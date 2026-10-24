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
 * Money-free and email-free; never calls a paid API, never writes storage,
 * never logs a URL. Rate-limited per signed-in person (`gate.userId`).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOrgMemberGate } from "@/lib/org/post-detail";
import { findPostForPlayback, resolveOrgPostPlayback } from "@/lib/org/post-playback";
import { checkRateLimit } from "@/lib/rate-limit";

/** Every answer can carry, or lead to, a presigned URL: never cache one. */
const NO_STORE = { "Cache-Control": "private, no-store" } as const;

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

  const resolution = await resolveOrgPostPlayback(post);

  if (resolution.status === "playable") {
    if (probe) {
      return NextResponse.json(
        { state: "playable", reason: resolution.origin, url: resolution.url },
        { headers: NO_STORE },
      );
    }
    return NextResponse.redirect(resolution.url, { status: 302, headers: NO_STORE });
  }

  if (probe) {
    return NextResponse.json(
      { state: resolution.status, reason: resolution.reason },
      { headers: NO_STORE },
    );
  }
  if (resolution.status === "preparing") {
    return NextResponse.json(
      { state: "preparing", reason: resolution.reason },
      { status: 202, headers: NO_STORE },
    );
  }
  if (resolution.status === "unsupported") {
    return NextResponse.json(
      { error: "Playback not supported for this post", reason: resolution.reason },
      { status: 501, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { error: "Playback temporarily unavailable", reason: resolution.reason },
    { status: 503, headers: NO_STORE },
  );
}

/**
 * GET /api/posts/handoff-video/[token] — the ONLY consumer of the `video_url`
 * cell in the staff handoff Sheet (lib/sheets/handoff-writer.ts).
 *
 * The sheet holds a stable link to THIS route, never a raw S3 signed URL (see
 * lib/sheets/handoff-video-link.ts for why). Verifying the token proves the
 * link was minted by us for this exact (post, video) pair; it does NOT by
 * itself grant access to the file. This handler mints a FRESH, short-lived
 * signed URL on every request and 302-redirects — so nothing fetchable sits in
 * a spreadsheet the owner says is currently world-readable.
 *
 * No session/login check: staff who publish from the sheet have no Ripple
 * account, and the token itself — unforgeable, scoped to one post+video — is
 * the capability, exactly like the existing public brand review link
 * (`app/api/public/review/[token]/route.ts`). The trust boundary is "you have
 * the link", which is the same boundary the sheet itself already sits behind
 * (Q9: one shared internal fulfilment sheet, staff-only).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyHandoffVideoToken } from "@/lib/sheets/handoff-video-link";
import { createSignedDownloadUrl } from "@/lib/storage";

/** Short — this URL is fetched immediately by the browser following the 302. */
const SIGNED_URL_TTL_SEC = 300;

/**
 * ═══ THE POINTER IS ONLY AS ALIVE AS THE WORK IT POINTS AT ══════════════════
 * The token lives 180 days and the link sits in an EXTERNAL sheet cell, so the
 * ONLY revocation we have is this handler refusing at click time. It used to
 * ask one question — "is this still the post's video?" — which meant a creator
 * cancelling a boosted post, or an admin retracting its handoff, left the
 * sheet's link minting fresh presigned S3 URLs for the rest of the token's
 * life. A pointer that cannot be revoked when the work is cancelled is a
 * credential, which is the exact thing this module was written not to put in
 * the sheet (lib/sheets/handoff-video-link.ts).
 *
 * ALLOW-LIST, NOT DENY-LIST: a status this route has never heard of must
 * refuse, not serve. CANCELLED and REJECTED are the two live terminal-dead
 * states today; anything added later starts refused and has to be added here
 * deliberately.
 */
const SERVEABLE_POST_STATUSES: readonly string[] = [
  "PENDING_APPROVAL",
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
];

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const verified = verifyHandoffVideoToken(token);
  if (!verified) {
    return NextResponse.json(
      { error: "This video link is invalid or has expired." },
      { status: 404 },
    );
  }

  // The video must STILL be the one attached to the post the token names — a
  // post whose video was detached/replaced since the row was written must not
  // keep serving the old file under a link that looks current.
  const post = await prisma.scheduledPost.findUnique({
    where: { id: verified.postId },
    select: { videoId: true, status: true, publishHandoff: true },
  });
  if (!post || post.videoId !== verified.videoId) {
    return NextResponse.json(
      { error: "This post's video is no longer available." },
      { status: 404 },
    );
  }

  /**
   * Read FRESH on every click (see SERVEABLE_POST_STATUSES above), so both
   * revocations land the moment they happen:
   *   · `publishHandoff === null` — the handoff was RETRACTED and the post is
   *     back on Ripple's own rail; no staff member should be publishing it by
   *     hand. This is the same `IS NULL` fact every other consumer of a
   *     handed-off post already consults (`NOT_HANDED_OFF_WHERE`).
   *   · a retired `status` — the creator cancelled it, or it was rejected.
   * A non-null `publishHandoff` INCLUDES the terminal SHEET_PUBLISHED: staff
   * already posted it, and re-opening the row's link is a legitimate read.
   *
   * ⚠️ A signed URL already handed out stays valid for its own
   * SIGNED_URL_TTL_SEC (5 min) after a cancel — that window is inherent to
   * presigning and is why the TTL is short, not something this check removes.
   */
  if (
    post.publishHandoff === null ||
    !SERVEABLE_POST_STATUSES.includes(post.status)
  ) {
    return NextResponse.json(
      { error: "This video link is no longer active." },
      { status: 404 },
    );
  }

  const video = await prisma.video.findUnique({
    where: { id: verified.videoId },
    select: { storagePath: true },
  });
  if (!video) {
    return NextResponse.json(
      { error: "This post's video is no longer available." },
      { status: 404 },
    );
  }

  const url = await createSignedDownloadUrl(video.storagePath, SIGNED_URL_TTL_SEC);
  return NextResponse.redirect(url, { status: 302 });
}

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
    select: { videoId: true },
  });
  if (!post || post.videoId !== verified.videoId) {
    return NextResponse.json(
      { error: "This post's video is no longer available." },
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

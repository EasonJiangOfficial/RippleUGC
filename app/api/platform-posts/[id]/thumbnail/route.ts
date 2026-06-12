/**
 * GET /api/platform-posts/[id]/thumbnail — CREATOR-lens self-healing
 * thumbnail for one PlatformPost (B4). `id` is the PlatformPost ROW id.
 *
 * Creator-side twin of /api/brand/posts/[id]/thumbnail, serving the shared
 * matching panel (ManualMatchPanel) when it runs against the creator's own
 * /api/unified-videos family. Heal design (stored-URL fast path → per-
 * platform refresh → persist → bytes; in-flight dedupe + failure negative-
 * cache) lives in lib/platform-posts/thumbnail-heal.ts.
 *
 * AUTH: strict OWNERSHIP — the post must live on one of the session user's
 * own connected accounts (`connectedAccount.userId`), enforced in the WHERE
 * clause so a foreign id 404s without an existence leak. Mirrors the
 * /api/unified-videos family's scope: a creator can heal exactly the
 * thumbnails of their own posts, nothing more.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { servePlatformPostThumbnail } from "@/lib/platform-posts/thumbnail-heal";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // 120/min: onError-fallback traffic only (see the brand twin's comment).
  const rl = await checkRateLimit(`pp-thumbnail:creator:${userId}`, {
    maxRequests: 120,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;
  // Ownership IN the where clause — never query-then-check (IDOR guard).
  const post = await prisma.platformPost.findFirst({
    where: { id, connectedAccount: { userId: userId! } },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      mediaUrl: true,
      permalinkUrl: true,
      connectedAccount: {
        select: { username: true, provider: true, accessToken: true },
      },
    },
  });
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  return servePlatformPostThumbnail({
    id: post.id,
    platform: post.platform,
    platformPostId: post.platformPostId,
    mediaUrl: post.mediaUrl,
    permalinkUrl: post.permalinkUrl,
    account: {
      username: post.connectedAccount.username,
      provider: post.connectedAccount.provider,
      accessToken: post.connectedAccount.accessToken,
    },
  });
}

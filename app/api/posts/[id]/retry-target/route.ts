/**
 * POST /api/posts/[id]/retry-target
 * Immediately retry publishing a single failed PostTarget.
 * Skips warmup — goes straight to platform API.
 *
 * This route owns SESSION AUTH + OWNERSHIP + RATE LIMITING. The actual guarded
 * publish flow (FAILED guard, atomic claim, PFM still-processing adoption,
 * publish, status recompute, cap handling) lives in the shared
 * `retryPublishTarget` (lib/posts/retry-publish.ts) so the public, token-gated
 * email "Retry" link reuses the EXACT same behavior.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { retryPublishTarget } from "@/lib/posts/retry-publish";

const schema = z.object({
  targetId: z.string().min(1),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`retry-target:${userId}`, { maxRequests: 10, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many retries. Wait a moment." }, { status: 429 });

  const { id: postId } = await params;
  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "targetId is required" }, { status: 400 });
  }

  const { targetId } = parsed.data;

  // Ownership check — confirm this post belongs to the session user before
  // touching the target. A non-owner gets 404 (not 403) so we don't leak the
  // existence of someone else's post. The shared retry fn does NOT re-scope by
  // user (it trusts the caller to authorize), so this gate is the boundary.
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId: userId! },
    select: { id: true },
  });
  if (!post) return NextResponse.json({ error: "Post not found" }, { status: 404 });

  const result = await retryPublishTarget({ postId, targetId });

  if (result.ok) {
    return NextResponse.json({ ok: true, platformPostId: result.platformPostId });
  }

  // Preserve the original response shape: cap responses carry a `code`.
  if (result.code) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status },
    );
  }
  return NextResponse.json({ error: result.error }, { status: result.status });
}

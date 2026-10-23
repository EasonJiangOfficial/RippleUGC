/**
 * GET /api/posts/[id]/events — SSE stream for real-time post status updates.
 *
 * Subscribes to the Redis `post-events:<id>` channel and pushes each message
 * to the client as a Server-Sent Event.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { scopeRowAdmission } from "@/lib/community/session-scope";
import { createSubscriber } from "@/lib/redis-pubsub";
import { postEventsChannel } from "@/lib/redis-namespace";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // SSE needs Node.js runtime, not Edge

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  // Ownership check — verify the post belongs to the authenticated user
  // before letting them subscribe to its event channel. Without this, any
  // authenticated user could subscribe to ANY post id and watch its
  // status / creativePhase fan-out. (Codex review on creativePhase merge:
  // expanding the event payload reinforces the need for this guard.)
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    select: { id: true, campaignId: true },
  });
  if (!post) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND / auth seam, P1-GATE2 F2): the acting id is
  // the impersonated member M, so a bare `{ id, userId }` match would let a leader
  // "viewing as" M subscribe to the live status / creative-phase / footage /
  // scheduling event stream of a post on a campaign owned by ANOTHER brand M
  // belongs to. Admit iff the post's CAMPAIGN is owned by the bound org
  // (`scopeOrgId`). This runs BEFORE the subscriber is created, so a denied
  // request opens no Redis connection. 404 (never reveal a foreign id exists).
  // No-op / byte-identical when not impersonating.
  if (impersonating) {
    // Campaignless posts follow the SHARED rule (`scopeRowAdmission`): admitted
    // under a COMMUNITY scope, denied under a BRAND one — the same answer the
    // list surfaces give, so a post the leader can SEE listed never 404s here.
    const admission = await scopeRowAdmission(scopeOrgId!, [post.campaignId]);
    if (!admission.admits(post.campaignId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const sub = createSubscriber();
      // Same derivation as the publisher — see postEventsChannel().
      const channel = postEventsChannel(id);

      sub.subscribe(channel).catch((err) => {
        console.error("[sse] Failed to subscribe:", err);
      });

      sub.on("message", (_ch: string, message: string) => {
        try {
          controller.enqueue(encoder.encode(`data: ${message}\n\n`));
        } catch {
          // Stream may already be closed
        }
      });

      // Send heartbeat every 30s to keep connection alive
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: heartbeat\n\n`));
        } catch {
          clearInterval(heartbeat);
        }
      }, 30_000);

      // Clean up when client disconnects
      req.signal.addEventListener("abort", () => {
        clearInterval(heartbeat);
        sub.unsubscribe(channel).catch(() => {});
        sub.quit().catch(() => {});
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

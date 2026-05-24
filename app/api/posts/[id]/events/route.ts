/**
 * GET /api/posts/[id]/events — SSE stream for real-time post status updates.
 *
 * Subscribes to the Redis `post-events:<id>` channel and pushes each message
 * to the client as a Server-Sent Event.
 */
import { NextRequest } from "next/server";
import { requireSession } from "@/lib/session";
import { createSubscriber } from "@/lib/redis-pubsub";

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // SSE needs Node.js runtime, not Edge

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const sub = createSubscriber();
      const channel = `post-events:${id}`;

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

/**
 * GET /api/engagement/warmup/:sessionId/live
 *
 * SSE endpoint that streams live screenshots from a running warmup session.
 * The warmup bot publishes JPEG screenshots (base64) to a Redis pub/sub
 * channel `warmup-live:{sessionId}` every ~3 seconds.
 */
import { NextRequest } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSubscriber } from "@/lib/redis-pubsub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { sessionId } = await params;

  // Verify the session exists and belongs to this user
  const session = await prisma.engagementSession.findFirst({
    where: {
      id: sessionId,
      connectedAccount: { userId: userId! },
    },
    select: { id: true, status: true },
  });

  if (!session) {
    return new Response(JSON.stringify({ error: "Session not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Set up SSE stream
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const channel = `warmup-live:${sessionId}`;
      const sub = createSubscriber();
      let closed = false;

      function cleanup() {
        if (closed) return;
        closed = true;
        sub.unsubscribe(channel).catch(() => {});
        sub.disconnect();
      }

      // Subscribe to the warmup screenshot channel
      sub.subscribe(channel).catch((err) => {
        console.error("[warmup-live] Subscribe error:", err);
        cleanup();
        controller.close();
      });

      sub.on("message", (ch: string, message: string) => {
        if (ch !== channel || closed) return;
        try {
          const data = JSON.stringify({ screenshot: message });
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        } catch {
          // Stream may have been closed by the client
          cleanup();
        }
      });

      // Also listen for session completion via a status check interval
      const statusInterval = setInterval(async () => {
        try {
          const current = await prisma.engagementSession.findUnique({
            where: { id: sessionId },
            select: { status: true },
          });
          if (
            !current ||
            current.status === "COMPLETED" ||
            current.status === "FAILED" ||
            current.status === "CANCELLED"
          ) {
            const endData = JSON.stringify({ done: true, status: current?.status ?? "UNKNOWN" });
            controller.enqueue(encoder.encode(`data: ${endData}\n\n`));
            clearInterval(statusInterval);
            cleanup();
            controller.close();
          }
        } catch {
          // Non-fatal — will retry on next interval
        }
      }, 5000);

      // Handle client disconnect via the request abort signal
      _req.signal.addEventListener("abort", () => {
        clearInterval(statusInterval);
        cleanup();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

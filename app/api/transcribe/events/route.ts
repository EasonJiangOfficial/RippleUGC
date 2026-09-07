/**
 * GET /api/transcribe/events?videoId=…&referenceType=… — SSE stream that
 * fires once, the moment a transcribe worker job finishes.
 *
 * ## Why
 *
 * `POST /api/transcribe` answers 202 while a worker job runs, and the client
 * polls on a backing-off schedule (components/posts/transcript-poll.ts). The
 * job itself takes ~3 s; the poll can take a whole interval longer to NOTICE
 * that. This route removes the wait: the worker publishes on completion and
 * the client re-POSTs immediately.
 *
 * ## What it does NOT do
 *
 * It never carries transcript text — only `{ status: "ready" | "failed" }`.
 * The transcript is read back through the unchanged POST contract, which keeps
 * every cache, rate limit and ASR-budget rule in exactly one place. The poll
 * stays live alongside this stream (SSE is routinely killed by corporate
 * proxies), and whichever arrives first wins.
 *
 * Auth mirrors POST /api/transcribe: `requireSession()` and nothing more.
 * Reference videos are SHARED inspiration content, not user-owned rows, so
 * there is no per-row ownership check to make — the same reasoning documented
 * on the POST route. The event is a bare "done" flag either way.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { createSubscriber } from "@/lib/redis-pubsub";
import { transcriptEventsChannel } from "@/lib/redis-namespace";

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // SSE needs the Node.js runtime, not Edge

const querySchema = z.object({
  videoId: z.string().min(1),
  referenceType: z
    .enum(["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"])
    .default("PUBLIC_CREATOR_VIDEO"),
});

export async function GET(req: NextRequest) {
  const { error } = await requireSession();
  if (error) return error;

  const parsed = querySchema.safeParse({
    videoId: req.nextUrl.searchParams.get("videoId") ?? "",
    referenceType:
      req.nextUrl.searchParams.get("referenceType") ?? "PUBLIC_CREATOR_VIDEO",
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid query" }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const sub = createSubscriber();
      // Same derivation as the publisher — see transcriptEventsChannel().
      const channel = transcriptEventsChannel(
        parsed.data.videoId,
        parsed.data.referenceType,
      );

      sub.subscribe(channel).catch((err) => {
        console.error("[transcribe-sse] Failed to subscribe:", err);
      });

      sub.on("message", (_ch: string, message: string) => {
        try {
          controller.enqueue(encoder.encode(`data: ${message}\n\n`));
        } catch {
          // Stream may already be closed
        }
      });

      // Keep intermediaries from reaping an idle connection.
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: heartbeat\n\n`));
        } catch {
          clearInterval(heartbeat);
        }
      }, 30_000);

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

/**
 * POST /api/inspiration/ask — LightReel-style RAG chat (async).
 *
 * The Claude Code CLI cannot run inside a Vercel serverless function, so the
 * LLM step is async via the Railway worker. This route:
 *   1. Embeds the question + retrieves the top-K most similar TrendVideos.
 *   2. Creates a pending TrendAskQuery row.
 *   3. Enqueues an inspiration-ask job carrying the question + retrieved
 *      context.
 *   4. Returns the row id — the client polls GET /api/inspiration/ask/[id].
 *
 * Max-gated. Degrades gracefully:
 *  - 503 when OPENAI_API_KEY is missing (no embeddings → no retrieval).
 *  - When retrieval finds nothing, the row is created already `done` with a
 *    grounded "no data" answer (no job, no CLI call).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireMaxUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { inspirationAskQueue } from "@/lib/queue";
import type { InspirationAskJobData } from "@/lib/queue";
import {
  retrieveAskContext,
  ASK_NO_RESULTS_ANSWER,
} from "@/lib/inspiration/ask";
import { MissingOpenAIKeyError } from "@/lib/inspiration/search";

const askSchema = z.object({
  question: z.string().trim().min(3, "Question is too short").max(1000),
  nicheId: z.string().trim().min(1).optional(),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireMaxUser();
  if (error) return error;

  // Per-user rate limit (scenarios P0-6). Each Ask shells out to the Claude
  // CLI on the worker + runs pgvector retrieval — the free 7-day Pro trial is
  // NOT an abuse boundary (trials are unlimited to create), so cap regardless
  // of plan. 10/hour is generous for genuine research use.
  const rl = await checkRateLimit(`inspiration-ask:${userId}`, {
    maxRequests: 10,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "You've reached the hourly limit for Ask. Please try again later." },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = askSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    // 1. Retrieve grounding context via semantic search.
    const context = await retrieveAskContext(parsed.data.question, {
      nicheId: parsed.data.nicheId,
    });

    // 2. No corpus hits — return a grounded "no data" answer immediately.
    //    The row is created already resolved; the client's first poll sees it.
    if (context.videoBlocks.length === 0) {
      const row = await prisma.trendAskQuery.create({
        data: {
          userId: userId!,
          question: parsed.data.question,
          answer: ASK_NO_RESULTS_ANSWER,
          status: "done",
        },
      });
      return NextResponse.json({
        id: row.id,
        status: row.status,
        citations: [],
      });
    }

    // 3. Create the pending row, then enqueue the worker job.
    const row = await prisma.trendAskQuery.create({
      data: {
        userId: userId!,
        question: parsed.data.question,
        status: "pending",
      },
    });

    await inspirationAskQueue.add(
      "answer",
      {
        askQueryId: row.id,
        question: parsed.data.question,
        context,
      } satisfies InspirationAskJobData,
      { jobId: `ask-${row.id}` },
    );

    // Return the citations alongside the id — the worker's answer cites these
    // by [n], and the client renders them while polling for the answer text.
    return NextResponse.json({
      id: row.id,
      status: row.status,
      citations: context.citations,
    });
  } catch (err) {
    if (err instanceof MissingOpenAIKeyError) {
      return NextResponse.json(
        { error: "The Ask assistant is not available — the server is missing an OpenAI key." },
        { status: 503 },
      );
    }
    console.error("[inspiration/ask] Failed:", err);
    return NextResponse.json(
      { error: "The Ask assistant failed to start. Please try again." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/inspiration/ask — LightReel-style RAG chat.
 *
 * Embeds the question, retrieves the top-K most similar TrendVideos, and has
 * Claude answer grounded in (and citing) those real videos. Pro-gated.
 *
 * Degrades gracefully:
 *  - 503 when OPENAI_API_KEY is missing (no embeddings → no retrieval).
 *  - 503 when ANTHROPIC_API_KEY is missing (no chat model).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireProUser } from "@/lib/plan";
import { askInspiration } from "@/lib/inspiration/ask";
import { hasAnthropicKey } from "@/lib/inspiration/anthropic";
import { MissingOpenAIKeyError } from "@/lib/inspiration/search";

const askSchema = z.object({
  question: z.string().trim().min(3, "Question is too short").max(1000),
  nicheId: z.string().trim().min(1).optional(),
});

export async function POST(req: NextRequest) {
  const { error } = await requireProUser();
  if (error) return error;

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

  if (!hasAnthropicKey()) {
    return NextResponse.json(
      { error: "The Ask assistant is not available — the server is missing an Anthropic key." },
      { status: 503 },
    );
  }

  try {
    const result = await askInspiration(parsed.data.question, {
      nicheId: parsed.data.nicheId,
    });
    return NextResponse.json({
      answer: result.answer,
      citations: result.citations,
      noResults: result.noResults,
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
      { error: "The Ask assistant failed to respond. Please try again." },
      { status: 500 },
    );
  }
}

/**
 * POST /api/inspiration/search — semantic search over the TrendVideo corpus.
 *
 * Embeds the query (OpenAI text-embedding-3-small) and runs a pgvector cosine
 * search with optional niche / platform / recency filters. Pro-gated.
 *
 * Returns 503 when OPENAI_API_KEY is not configured — search degrades to a
 * clear "not available" rather than a 500.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { searchTrendVideos, MissingOpenAIKeyError } from "@/lib/inspiration/search";

const searchSchema = z.object({
  query: z.string().trim().min(1, "Query is required").max(500),
  nicheId: z.string().trim().min(1).optional(),
  platform: z.enum(["INSTAGRAM", "TIKTOK", "YOUTUBE"]).optional(),
  recencyDays: z.number().int().min(1).max(365).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export async function POST(req: NextRequest) {
  const { error } = await requireSoftwareFeatureUser();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = searchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const results = await searchTrendVideos(parsed.data.query, {
      nicheId: parsed.data.nicheId,
      platform: parsed.data.platform,
      recencyDays: parsed.data.recencyDays,
      limit: parsed.data.limit,
    });
    return NextResponse.json({ results });
  } catch (err) {
    if (err instanceof MissingOpenAIKeyError) {
      return NextResponse.json(
        { error: "Semantic search is not available: the server is missing an OpenAI key." },
        { status: 503 },
      );
    }
    console.error("[inspiration/search] Failed:", err);
    return NextResponse.json(
      { error: "Search failed. Please try again." },
      { status: 500 },
    );
  }
}

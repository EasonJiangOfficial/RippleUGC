import { EMBEDDING_DIMENSIONS, embedText } from "./openai";

/** Format a JS number array as a pgvector literal: '[0.1,0.2,...]'. */
export function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => Number(n)).join(",")}]`;
}

/**
 * Structural identity text for a TrendingFormat.
 *
 * The name carries the concise template label ("Would You Rather") and the
 * description carries the mechanic. We intentionally omit niche/video examples
 * so the embedding compares structure rather than topic.
 */
export function buildFormatDescriptionEmbeddingInput(parts: {
  name: string;
  description: string;
}): string {
  return `${parts.name.trim()}. ${parts.description.trim()}`.trim();
}

/** Embed the structural identity text for a TrendingFormat. */
export async function embedFormatDescriptionIdentity(parts: {
  name: string;
  description: string;
}): Promise<number[] | null> {
  const input = buildFormatDescriptionEmbeddingInput(parts);
  if (!input) return null;

  const embedding = await embedText(input);
  if (!embedding) return null;
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Format description embedding has unexpected dimension ${embedding.length}`,
    );
  }
  return embedding;
}

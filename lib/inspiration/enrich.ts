/**
 * Enrichment — layer 3 of the LightReel-style pipeline.
 *
 * For each un-enriched video:
 *   1. Transcribe the media via Groq ASR (skipped gracefully if no media/key).
 *   2. Extract the `hook` — the opening line (first sentence of the
 *      transcript, falling back to the first line of the caption).
 *   3. Classify a short `format` label via a keyword heuristic.
 *   4. Embed `caption + transcript + hook` into a pgvector column (OpenAI).
 *
 * `enrichVideo` is the table-agnostic orchestrator the workers call. It takes
 * an `EnrichableVideo` (whatever the source row looks like) plus a `persist`
 * callback that writes the enriched columns back to whichever table the video
 * came from (TrendVideo or PublicCreatorVideo). The pure helpers
 * (`extractHook`, `buildEmbeddingInput`) are exported for unit testing.
 *
 * `enrichTrendVideo` is kept as a thin backwards-compat wrapper so the
 * existing trend-enrich worker keeps working unchanged.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { embedText, hasOpenAIKey } from "./openai";
import { transcribeFromUrl } from "./transcribe";
import { classifyFormat } from "./classify";
import { lookupCachedEnrichment } from "./transcript-cache";

// ─── Hook extraction (pure) ─────────────────────────────────────────────────

/**
 * The hook is the opening line of a UGC video — the first thing the viewer
 * hears. We take the first sentence of the transcript; if there's no
 * transcript we fall back to the first non-empty line of the caption.
 *
 * Returns `null` when neither source yields anything usable.
 */
export function extractHook(
  transcript: string | null | undefined,
  caption: string | null | undefined,
): string | null {
  const fromTranscript = firstSentence(transcript);
  if (fromTranscript) return fromTranscript;

  const fromCaption = firstLine(caption);
  if (fromCaption) return fromCaption;

  return null;
}

/** First sentence of a block of text, trimmed and length-capped. */
function firstSentence(text: string | null | undefined): string | null {
  if (!text) return null;
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  // Split on sentence terminators; keep the first non-trivial chunk.
  const match = normalized.match(/^.*?[.!?](?:\s|$)/);
  const sentence = (match ? match[0] : normalized).trim();

  // Guard against a transcript that's one giant run-on with no punctuation —
  // cap at a reasonable hook length (~180 chars).
  return capLength(sentence, 180);
}

/** First non-empty line of a caption, hashtags/handles stripped, capped. */
function firstLine(text: string | null | undefined): string | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (const line of lines) {
    // Drop a line that's only hashtags / @mentions — not a real hook.
    const stripped = line.replace(/[#@][\w.]+/g, "").trim();
    if (stripped.length >= 3) return capLength(stripped, 180);
  }
  return null;
}

function capLength(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, "").trim() + "…";
}

// ─── Embedding input (pure) ─────────────────────────────────────────────────

/**
 * Build the text blob that gets embedded. Hook is repeated up front because
 * it's the most search-relevant signal; caption and transcript follow.
 */
export function buildEmbeddingInput(parts: {
  hook: string | null;
  caption: string | null;
  transcript: string | null;
}): string {
  const segments: string[] = [];
  if (parts.hook) segments.push(`Hook: ${parts.hook}`);
  if (parts.caption) segments.push(`Caption: ${parts.caption}`);
  if (parts.transcript) segments.push(`Transcript: ${parts.transcript}`);
  return segments.join("\n").trim();
}

// ─── Abstract enrichment ────────────────────────────────────────────────────

/**
 * The minimum a row must expose to flow through the enrichment pipeline.
 * Either `TrendVideo` or `PublicCreatorVideo` (and future tables) can satisfy
 * this shape — the pipeline doesn't care which table it came from.
 */
export interface EnrichableVideo {
  id: string;
  caption: string | null;
  mediaUrl: string | null;
  /** Existing transcript, if a prior run already produced one. */
  transcript?: string | null;
  /**
   * Platform + platformVideoId enable the cross-table cached-transcript
   * lookup at the top of `enrichVideo` — when the same real-world video
   * already has a transcript in another enrichment-bearing table (e.g.
   * `PublicCreatorVideo`), we copy it instead of paying for ASR again.
   * Optional for backwards compat; cache-lookup is skipped when missing.
   */
  platform?: string | null;
  platformVideoId?: string | null;
  /**
   * Direct link to the source post (shortcode-bearing). Consumed only by the
   * re-scrape-on-stale-URL recovery override (`options.transcribe`) so it can
   * re-resolve the CURRENT mediaUrl when the stored one has expired. Optional —
   * callers that don't wire recovery never read it.
   */
  postUrl?: string | null;
}

export interface EnrichResult {
  enriched: boolean;
  skippedReason?: string;
  hook?: string | null;
  format?: string | null;
  hasTranscript: boolean;
  hasEmbedding: boolean;
}

/**
 * Setter callbacks the caller provides — invoked inside `enrichVideo` once
 * the scalar fields are computed. `persistScalars` writes
 * `transcript / hook / format / enrichedAt` back to whichever table this row
 * came from. `persistEmbedding` writes the vector column separately because
 * Prisma cannot express `Unsupported("vector(1536)")`-typed writes.
 */
export interface EnrichPersist {
  persistScalars: (data: {
    transcript: string | null;
    hook: string | null;
    format: string | null;
    enrichedAt: Date;
  }) => Promise<void>;
  persistEmbedding: (embedding: number[]) => Promise<void>;
}

/**
 * Run the enrichment pipeline against any `EnrichableVideo`. Each step
 * degrades gracefully:
 *  - no media / no ASR key → transcript stays null, hook from caption.
 *  - format classification is a pure heuristic — never fails.
 *  - no OpenAI key → embedding skipped (search just won't find this video).
 *
 * Always invokes `persist.persistScalars` (which should set `enrichedAt`) so
 * the worker doesn't re-pick the same video — unless there is genuinely
 * nothing to do (no caption and no media), in which case we still mark
 * enriched to break the re-scan loop.
 *
 * Skips transcription when `options.skipTranscription` is true — the
 * popular-creator worker uses this to enforce the 180s shorts-only guard
 * without losing the rest of the enrichment (caption-only hook + format +
 * embedding still run).
 */
export async function enrichVideo(
  video: EnrichableVideo,
  persist: EnrichPersist,
  options: {
    skipTranscription?: boolean;
    /**
     * Override for the transcription step. When provided, it replaces the
     * default `transcribeFromUrl(video.mediaUrl)` call — the popular-creator
     * worker + transcript backfill pass `recoverAwareTranscribe` here so a
     * stale/expired media URL is re-scraped and ASR retried once (see
     * lib/inspiration/transcript-recovery.ts). Callers that omit it get the
     * unchanged plain-transcription behaviour. Returns the transcript or null.
     */
    transcribe?: (video: EnrichableVideo) => Promise<string | null>;
  } = {},
): Promise<EnrichResult> {
  // 0. Cross-table cached-transcript lookup — BEFORE any paid API call.
  //    The same (platform, platformVideoId) can land in multiple tables
  //    (TrendVideo + PublicCreatorVideo). If another table already has a
  //    transcript for this exact video, copy it over and short-circuit.
  //    Skipped silently when the caller doesn't supply platform identifiers
  //    or when the row already has its own transcript (reuse local).
  if (
    !video.transcript &&
    video.platform &&
    video.platformVideoId
  ) {
    const cached = await lookupCachedEnrichment(
      video.platform,
      video.platformVideoId,
    );
    if (cached) {
      // Reuse: write transcript/hook/format + embedding (if available) and
      // mark the row as enriched. Skip ASR + OpenAI classify entirely.
      await persist.persistScalars({
        transcript: cached.transcript,
        hook: cached.hook,
        format: cached.format,
        enrichedAt: new Date(),
      });

      // If the cached row predates the embedding column, regenerate cheaply
      // (text-embedding-3-small is ~$0.00002 / video).
      let embedding: number[] | null = cached.embedding;
      if (!embedding && hasOpenAIKey()) {
        const embeddingInput = buildEmbeddingInput({
          hook: cached.hook,
          caption: video.caption,
          transcript: cached.transcript,
        });
        if (embeddingInput) {
          try {
            embedding = await embedText(embeddingInput);
          } catch (err) {
            console.warn(
              `[enrich] cached-row embedding regen failed for ${video.id}:`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }
      if (embedding) {
        await persist.persistEmbedding(embedding);
      }

      console.log(
        `[enrich] cached transcript hit for ${video.platform}:${video.platformVideoId} (source=${cached.source})`,
      );

      return {
        enriched: true,
        skippedReason: "cached",
        hook: cached.hook,
        format: cached.format,
        hasTranscript: true,
        hasEmbedding: Boolean(embedding),
      };
    }
  }

  // Nothing to work with — mark enriched so we don't keep re-scanning it.
  if (!video.caption && !video.mediaUrl) {
    await persist.persistScalars({
      transcript: null,
      hook: null,
      format: null,
      enrichedAt: new Date(),
    });
    return {
      enriched: true,
      skippedReason: "no-content",
      hasTranscript: false,
      hasEmbedding: false,
    };
  }

  // 1. Transcribe via Groq ASR (reuse an existing transcript if a prior run
  //    got one). Skipped gracefully when GROQ_API_KEY is absent, when no
  //    media URL is present, or when the caller asked us to skip (cost
  //    guard — e.g., popular-creator videos > 180s).
  let transcript: string | null = video.transcript ?? null;
  if (!transcript && video.mediaUrl && !options.skipTranscription) {
    transcript = options.transcribe
      ? await options.transcribe(video)
      : await transcribeFromUrl(video.mediaUrl);
  }

  // 2. Hook.
  const hook = extractHook(transcript, video.caption);

  // 3. Format classification (pure keyword heuristic).
  const format = await classifyFormat({
    hook,
    caption: video.caption,
    transcript,
  });

  // 4. Embedding.
  let embedding: number[] | null = null;
  const embeddingInput = buildEmbeddingInput({
    hook,
    caption: video.caption,
    transcript,
  });
  if (embeddingInput && hasOpenAIKey()) {
    try {
      embedding = await embedText(embeddingInput);
    } catch (err) {
      console.warn(
        `[enrich] embedding failed for ${video.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  await persist.persistScalars({
    transcript,
    hook,
    format,
    enrichedAt: new Date(),
  });

  if (embedding) {
    await persist.persistEmbedding(embedding);
  }

  return {
    enriched: true,
    hook,
    format,
    hasTranscript: Boolean(transcript),
    hasEmbedding: Boolean(embedding),
  };
}

// ─── TrendVideo wrapper (backwards-compat) ──────────────────────────────────

/**
 * Enrich one TrendVideo. Thin wrapper kept for backwards compat with the
 * existing trend-enrich worker — the real work lives in `enrichVideo`.
 */
export async function enrichTrendVideo(trendVideoId: string): Promise<EnrichResult> {
  const video = await prisma.trendVideo.findUnique({
    where: { id: trendVideoId },
    select: {
      id: true,
      caption: true,
      mediaUrl: true,
      transcript: true,
      platform: true,
      platformVideoId: true,
    },
  });

  if (!video) {
    return {
      enriched: false,
      skippedReason: "not-found",
      hasTranscript: false,
      hasEmbedding: false,
    };
  }

  return enrichVideo(
    {
      id: video.id,
      caption: video.caption,
      mediaUrl: video.mediaUrl,
      transcript: video.transcript,
      platform: video.platform,
      platformVideoId: video.platformVideoId,
    },
    {
      persistScalars: async ({ transcript, hook, format, enrichedAt }) => {
        await prisma.trendVideo.update({
          where: { id: trendVideoId },
          data: { transcript, hook, format, enrichedAt },
        });
      },
      persistEmbedding: async (embedding) => {
        await writeEmbedding(trendVideoId, embedding);
      },
    },
  );
}

/**
 * Write a vector into the TrendVideo `embedding` column. Prisma's
 * `Unsupported` type has no typed setter, so this goes through raw SQL with
 * the pgvector literal format: a bracketed comma-separated list cast to
 * `vector`.
 */
export async function writeEmbedding(
  trendVideoId: string,
  embedding: number[],
): Promise<void> {
  // pgvector literal: '[0.1,0.2,...]'. Numbers are sanitised by toString — no
  // injection surface, but we still parameterise the id and the literal.
  const literal = `[${embedding.map((n) => Number(n)).join(",")}]`;
  await prisma.$executeRaw`
    UPDATE "TrendVideo"
    SET "embedding" = ${literal}::vector
    WHERE "id" = ${trendVideoId}
  `;
  // Touch updatedAt separately — $executeRaw bypasses Prisma's @updatedAt.
  await prisma.$executeRaw(
    Prisma.sql`UPDATE "TrendVideo" SET "updatedAt" = NOW() WHERE "id" = ${trendVideoId}`,
  );
}

/**
 * Write a vector into the PublicCreatorVideo `embedding` column. Mirrors
 * `writeEmbedding` for TrendVideo — same pgvector literal format, same raw
 * SQL approach, just a different table.
 */
export async function writePublicCreatorVideoEmbedding(
  publicCreatorVideoId: string,
  embedding: number[],
): Promise<void> {
  const literal = `[${embedding.map((n) => Number(n)).join(",")}]`;
  await prisma.$executeRaw`
    UPDATE "PublicCreatorVideo"
    SET "embedding" = ${literal}::vector
    WHERE "id" = ${publicCreatorVideoId}
  `;
  await prisma.$executeRaw(
    Prisma.sql`UPDATE "PublicCreatorVideo" SET "updatedAt" = NOW() WHERE "id" = ${publicCreatorVideoId}`,
  );
}

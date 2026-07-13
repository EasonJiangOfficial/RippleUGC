/**
 * Hook extraction — a PURE, dependency-free leaf module.
 *
 * Extracted out of `lib/inspiration/enrich.ts` (which pulls in Prisma,
 * OpenAI, transcription, and redis-pubsub via its worker-side dependency
 * graph) so this heuristic can be imported from CLIENT-bundled code without
 * dragging any of that server-only machinery into the browser bundle.
 *
 * `lib/planner/format-context.ts` (rendered inside the client component
 * `PlannerSlideout`/`PostPlannerTable`) imports `extractHook` from HERE, not
 * from `enrich.ts` — do not add any Node-only import (prisma, ioredis,
 * openai SDK, fs, etc.) to this file. `enrich.ts` re-exports `extractHook`
 * from here for backwards compatibility with its existing callers/tests.
 */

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

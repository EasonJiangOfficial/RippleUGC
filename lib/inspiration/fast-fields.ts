/**
 * FAST-PATH enrichment fields — the half of `enrichVideo` that costs nothing.
 *
 * ## Why this module exists
 *
 * Owner requirement (2026-07-26): *"every time a video is scraped from any
 * source it should be enriched; if it takes a while to enrich then scrape
 * necessary things first for the user then queue an enrichment of the videos
 * automatically."*
 *
 * That is a two-phase split, and the honest boundary is NOT "cheap fields vs
 * expensive fields" — it is **"fields the scraper already handed us"** vs
 * **"fields that need a second, per-video, metered network call"**:
 *
 *   PHASE 1 (synchronous, at upsert):  caption, thumbnailUrl (+ S3 mirror),
 *                                      mediaUrl, postUrl, counts, postedAt,
 *                                      **and `hook` + `format` — this module**.
 *   PHASE 2 (background queue):        transcript (Groq ASR, metered, 120 s),
 *                                      embedding (OpenAI, one round-trip).
 *
 * `hook` ({@link extractHook}) and `format` ({@link heuristicFormat}) were on
 * the WRONG side of that line. Both are pure functions — zero I/O, zero cost,
 * no provider, no key required — yet they only ran inside `enrichVideo`, so a
 * freshly-scraped row waited up to 15 minutes (the enrich worker's repeatable
 * tick) for two values that could have been computed in the same microtask as
 * the upsert. Computing them inline is free and makes the card useful
 * immediately.
 *
 * ## What this does NOT do
 *
 * It does **not** write `enrichedAt`. The row still owes a transcript and an
 * embedding, so it must stay `enrichedAt IS NULL` and remain claimable by
 * `worker/popular-creator-enrich.ts` / `worker/trend-enrich.ts`. Marking it
 * enriched here would silently drop every video out of the ASR + vector
 * pipeline — the exact opposite of the requirement.
 *
 * ## Idempotency / overwrite discipline
 *
 * Call sites spread the result into the **create** branch of their upsert
 * ONLY, never the update branch. Rationale: once `enrichVideo` runs it
 * recomputes both values from the *transcript* (a strictly better signal than
 * the caption), and a later re-scrape must not clobber that transcript-derived
 * hook with a caption-derived guess. Create-only also keeps the write
 * idempotent: re-scraping an existing row changes nothing here.
 *
 * ## Client-safety
 *
 * Deliberately a LEAF module, exactly like `extract-hook.ts` (whose docblock
 * spells out the same constraint): it imports only the two pure heuristics and
 * nothing server-only. Do not add prisma / ioredis / openai / fs imports here —
 * `lib/planner/format-context.ts` reaches `extractHook` from client-bundled
 * code, and this file must stay equally safe to pull into that graph.
 */
import { extractHook } from "@/lib/inspiration/extract-hook";
import { heuristicFormat } from "@/lib/inspiration/classify";

/** Everything the fast path needs. All optional — every field degrades to null. */
export interface FastFieldsInput {
  caption?: string | null;
  /**
   * Only ever set by a caller that ALREADY has a transcript (e.g. a cached
   * cross-table hit). Scrapers never do, which is the whole point of phase 2.
   */
  transcript?: string | null;
}

/** The two scalar columns the fast path can fill with no I/O. */
export interface FastFields {
  hook: string | null;
  format: string | null;
}

/**
 * Compute the zero-cost enrichment scalars for a row being created.
 *
 * Mirrors steps 2 and 3 of `enrichVideo` exactly — same `extractHook`, same
 * `heuristicFormat`, same argument order — so a row created here and a row
 * enriched later from the same caption produce the SAME values. That identity
 * is what makes running this at ingest a pure latency win rather than a
 * behaviour change.
 *
 * Returns `{ hook: null, format: null }` when there is nothing to work with,
 * which is the same shape Prisma would have written by default.
 */
export function fastFields(input: FastFieldsInput): FastFields {
  const transcript = input.transcript ?? null;
  const caption = input.caption ?? null;
  const hook = extractHook(transcript, caption);
  return {
    hook,
    format: heuristicFormat({ hook, caption, transcript }),
  };
}

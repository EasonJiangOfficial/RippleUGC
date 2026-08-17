/**
 * Script retrieval — the engine behind "Pull the scripts".
 *
 * Every other Ask retrieval path returns a video's METADATA: `format`, `hook`
 * and a 300-char caption (see `formatVideoBlock` in ./ask.ts). None of them
 * returns the spoken words, so a research agent asked for scripts could only
 * ever hand back hooks. This module is the one door script text comes through.
 *
 * ─── What a "script" is here ────────────────────────────────────────────────
 * The ASR transcript stored on the row itself: `TrendVideo.transcript` and
 * `PublicCreatorVideo.transcript`, both written by the enrich pipeline
 * (./enrich.ts). `TranscriptCache` is deliberately NOT consulted — it is a
 * cross-table write-avoidance cache for the ENRICH path, and every cache hit
 * is copied onto the row in the same transaction (./enrich.ts, step 0), so a
 * cached transcript with a null row column would be a bug in the writer, not a
 * retrieval gap to paper over.
 *
 * ─── What this module does NOT do ───────────────────────────────────────────
 * It returns ROWS AND EXCERPTS, never model-facing prose. No prompt blocks, no
 * "… [transcript truncated]" markers pasted into the data, no framing of these
 * rows as evidence. The TIER 1 cited-evidence vs TIER 2 reasoning discipline
 * lives upstream in ./ask.ts and stays there; a caller that wants a prompt
 * block builds one from `AskScript` the way `formatUserVideoBlock`
 * (./ask-links.ts) builds one from a resolved link.
 */
import { prisma } from "@/lib/prisma";
import { canonicalCreatorUsername } from "./creator-identity";
import type { AskCitationSource } from "./ask";
import type { SearchFilters } from "./search";

/**
 * Hard cap on rows returned, whatever the caller asks for.
 *
 * ─── The arithmetic, so the next person raising this knows what it is sized
 * against ───────────────────────────────────────────────────────────────────
 *   25 rows × {@link ASK_SCRIPT_EXCERPT_CHARS} = 30,000 chars of script,
 *   ≈ 7,500 tokens at the ~4-chars-per-token rule for English prose.
 *
 * That is not a new budget — it is the EXISTING one. The pasted-link path
 * already inlines up to `MAX_ASK_VIDEO_LINKS` (5) × `MAX_TRANSCRIPT_PROMPT_CHARS`
 * (6,000) = the same 30,000 chars of transcript into the same prompt, and
 * `ASK_LLM_TIMEOUT_MS` (./ask-budgets.ts) is tuned for that. This path spreads
 * the identical ceiling across 25 shorter excerpts instead of 5 long ones, so
 * neither the prompt budget nor the timeout needs re-tuning.
 *
 * Raising either constant breaks that equivalence. If you raise one, lower the
 * other or re-check `ASK_LLM_TIMEOUT_MS` — 25 × 6,000 would be 150,000 chars,
 * five times what the timeout was measured against.
 */
export const MAX_ASK_SCRIPT_RESULTS = 25;

/** Per-transcript excerpt ceiling. See {@link MAX_ASK_SCRIPT_RESULTS}. */
export const ASK_SCRIPT_EXCERPT_CHARS = 1200;

/** One retrieved video, WITH its script. */
export interface AskScript {
  /** Source-specific row id — `TrendVideo.id` or `PublicCreatorVideo.id`. */
  id: string;
  /**
   * Which corpus this row came from. Reuses `AskCitationSource` rather than a
   * parallel naming, so a caller that turns these into citations does not have
   * to translate between two vocabularies for the same two tables.
   * `TRENDING_FORMAT_EXAMPLE` is simply never produced here — that table has no
   * transcript column.
   */
  source: Extract<
    AskCitationSource,
    "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO"
  >;
  platform: string;
  creatorHandle: string;
  postUrl: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  viewCount: number;
  likeCount: number;
  postedAt: Date;
  /**
   * The script, excerpted to {@link ASK_SCRIPT_EXCERPT_CHARS}. Null only when
   * the caller passed `hasTranscript: false` and this row has none.
   *
   * No ellipsis, no truncation marker — this is data. `transcriptTruncated`
   * and `transcriptLength` carry that fact instead, so a caller rendering a
   * prompt block adds the marker in its own style and a caller doing anything
   * else is not handed prose it has to strip.
   */
  transcript: string | null;
  /** TRUE when the full transcript was longer than the excerpt ceiling. */
  transcriptTruncated: boolean;
  /** Length of the FULL transcript, before excerpting. 0 when there is none. */
  transcriptLength: number;
}

export type FindScriptsFilters = Pick<
  SearchFilters,
  | "nicheId"
  | "platform"
  | "creatorHandles"
  | "postedAfter"
  | "postedBefore"
  | "limit"
> & {
  /**
   * Require a non-empty transcript. DEFAULTS TO TRUE — a "script" result with
   * no script in it is not a result. Roughly a quarter of recent rows have no
   * transcript (76% of `PublicCreatorVideo` rows from the last 30 days have
   * one, 70% all-time, 59% of `TrendVideo` — measured 2026-08-16), so this
   * filter is what makes the shortfall real rather than hypothetical, and why
   * {@link AskScriptOutcome} has to report it.
   */
  hasTranscript?: boolean;
};

/**
 * Outcome envelope for script retrieval.
 *
 * Same discipline as `AskSearchOutcome` (./ask.ts): retrieval that quietly
 * returns less than it was asked for makes the answer a liar, so the numbers
 * ride back with the items instead of the caller having to guess. Not literally
 * that interface — it requires a `widenedTokens` channel this path never uses
 * (there is no token widening here: widening past `hasTranscript` would return
 * scriptless rows to a script request), and a permanently-null field is worse
 * than an honest one.
 *
 * Everything a caller needs to state out loud is derivable from three numbers:
 *   - cap applied  → `appliedLimit < requestedLimit`
 *   - shortfall    → `items.length < appliedLimit`
 */
export interface AskScriptOutcome {
  items: AskScript[];
  /** What the caller asked for, verbatim — including an over-large number. */
  requestedLimit: number;
  /** What was actually queried, after {@link MAX_ASK_SCRIPT_RESULTS}. */
  appliedLimit: number;
}

/**
 * Cut a transcript to the excerpt ceiling.
 *
 * A plain leading slice, matching `formatUserVideoBlock`'s existing convention
 * (./ask-links.ts). Deterministic by construction: a pure function of the
 * string with no clock, no randomness and no sampling, so the same video
 * produces byte-identical output on every call and two identical questions
 * cannot get different answers. A PREFIX rather than a middle or "most
 * relevant" window for the same reason relevance-ranking the excerpt was
 * rejected — a query-dependent window makes the excerpt a function of the
 * question, and the hook, which is what a script request is usually after,
 * lives at the start anyway.
 */
export function excerptScript(transcript: string): {
  text: string;
  truncated: boolean;
} {
  if (transcript.length <= ASK_SCRIPT_EXCERPT_CHARS) {
    return { text: transcript, truncated: false };
  }
  return {
    text: transcript.slice(0, ASK_SCRIPT_EXCERPT_CHARS),
    truncated: true,
  };
}

/**
 * Canonicalise a caller-supplied handle list — `@LJ_Tradez` → `lj_tradez`.
 *
 * Deduped, blanks dropped. Lives here rather than in ./search.ts so the
 * dependency points the harmless way: ./search.ts pulls this in, and this
 * module stays free of search.ts's OpenAI/Redis transitive graph (see the
 * header comment there — the planner picker must not acquire it, and the
 * planner is a plausible future caller of {@link findScripts}).
 */
export function canonicalHandleList(
  handles: readonly string[] | undefined,
): string[] {
  if (!handles || handles.length === 0) return [];
  return Array.from(
    new Set(handles.map(canonicalCreatorUsername).filter((h) => h.length > 0)),
  );
}

/**
 * Top videos WITH their scripts, across BOTH transcript-bearing corpora.
 *
 * Ranked by `viewCount DESC` — a script request is a "what worked" request,
 * and our own view count is the answer to that; there is no question text to
 * rank semantically against (and `searchTrendVideos` would need an embedding
 * and an OpenAI key for a query this path does not have).
 */
export async function findScripts(
  filters: FindScriptsFilters = {},
): Promise<AskScriptOutcome> {
  const requestedLimit = Math.max(1, Math.trunc(filters.limit ?? 10));
  // An over-large request is honoured out loud, not refused: answer at the cap
  // and let `appliedLimit < requestedLimit` say so.
  const appliedLimit = Math.min(requestedLimit, MAX_ASK_SCRIPT_RESULTS);

  const handles = canonicalHandleList(filters.creatorHandles);
  const requireTranscript = filters.hasTranscript !== false;
  // Half-open [after, before) — the same interval convention ./ask-time.ts
  // resolves, so two adjacent windows never both claim the same instant.
  const postedAt = {
    ...(filters.postedAfter ? { gte: filters.postedAfter } : {}),
    ...(filters.postedBefore ? { lt: filters.postedBefore } : {}),
  };
  const window = Object.keys(postedAt).length > 0 ? { postedAt } : {};

  // `transcript: { not: null }` only — an empty-string transcript is dropped in
  // the mapper below rather than in SQL, because Prisma's `not: ""` on a
  // nullable column is null-unsafe. A blank row therefore consumes a slot; that
  // is exactly the shortfall `AskScriptOutcome` exists to report.
  const transcriptWhere = requireTranscript
    ? { transcript: { not: null } }
    : {};
  // Confirmed permanently unrecoverable — the post is gone from the platform,
  // so citing its script as inspiration is wrong. Every sibling retrieval path
  // filters this (./search.ts, ./ask.ts, ./trending-formats.ts).
  const alive = { thumbnailDeadAt: null };

  const [trendRows, publicRows] = await Promise.all([
    prisma.trendVideo.findMany({
      where: {
        ...transcriptWhere,
        ...alive,
        ...window,
        ...(filters.nicheId ? { nicheId: filters.nicheId } : {}),
        ...(filters.platform ? { platform: filters.platform } : {}),
        // Case-folded because `TrendVideo.creatorHandle` carries no
        // canonical-form guarantee — unlike `PublicCreator.username`, whose
        // schema comment pins it to `lower(btrim(strip-@(raw)))`.
        ...(handles.length > 0
          ? {
              creatorHandle: { in: handles, mode: "insensitive" as const },
            }
          : {}),
      },
      select: {
        id: true,
        platform: true,
        creatorHandle: true,
        caption: true,
        hook: true,
        format: true,
        postUrl: true,
        viewCount: true,
        likeCount: true,
        postedAt: true,
        transcript: true,
      },
      orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
      take: appliedLimit,
    }),
    prisma.publicCreatorVideo.findMany({
      where: {
        ...transcriptWhere,
        ...alive,
        ...window,
        creator: {
          // The 2026-07-29 owner ruling keeps off-corpus rows out of Ask
          // answers — but a NAMED handle is not an off-corpus row, it is the
          // scope the caller chose. Requiring popularity on top of it would
          // make "get me @x's top 10" silently return nothing for a creator
          // the user added themselves, which is the failure the ruling was
          // meant to prevent, not cause.
          ...(handles.length > 0
            ? { username: { in: handles } }
            : { isPopular: true }),
          // PublicCreatorVideo has no nicheId or platform of its own — both
          // live on the creator, same as every other PCV retrieval path.
          ...(filters.nicheId ? { popularNicheId: filters.nicheId } : {}),
          ...(filters.platform ? { platform: filters.platform } : {}),
        },
      },
      select: {
        id: true,
        caption: true,
        hook: true,
        format: true,
        postUrl: true,
        viewCount: true,
        likeCount: true,
        postedAt: true,
        transcript: true,
        creator: { select: { platform: true, username: true } },
      },
      orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
      take: appliedLimit,
    }),
  ]);

  const items = [
    ...trendRows.map((r) =>
      toScript({ ...r, source: "TREND_VIDEO" as const }),
    ),
    ...publicRows.map((r) =>
      toScript({
        ...r,
        platform: r.creator.platform,
        creatorHandle: r.creator.username,
        source: "PUBLIC_CREATOR_VIDEO" as const,
      }),
    ),
  ]
    .filter((s) => !requireTranscript || s.transcript !== null)
    // Each table was ranked independently; rank the merged set so a caller
    // asking for the top 25 gets the top 25 overall, not 25 of each.
    .sort(
      (a, b) =>
        b.viewCount - a.viewCount || b.postedAt.getTime() - a.postedAt.getTime(),
    )
    .slice(0, appliedLimit);

  return { items, requestedLimit, appliedLimit };
}

function toScript(row: {
  id: string;
  source: AskScript["source"];
  platform: string;
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  postedAt: Date;
  transcript: string | null;
}): AskScript {
  // Trim first: a row enriched with whitespace-only ASR output has no script,
  // and `{ not: null }` cannot see that.
  const full = row.transcript?.trim() ?? "";
  const excerpt = full.length > 0 ? excerptScript(full) : null;
  return {
    id: row.id,
    source: row.source,
    platform: row.platform,
    creatorHandle: row.creatorHandle,
    postUrl: row.postUrl,
    caption: row.caption,
    hook: row.hook,
    format: row.format,
    viewCount: row.viewCount,
    likeCount: row.likeCount,
    postedAt: row.postedAt,
    transcript: excerpt?.text ?? null,
    transcriptTruncated: excerpt?.truncated ?? false,
    transcriptLength: full.length,
  };
}

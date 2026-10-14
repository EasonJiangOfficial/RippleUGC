/**
 * Drop text Whisper invented over non-speech (music beds, silent tails, tones).
 *
 * Pure. Runs once, in lib/groq-transcription.ts's `requestGroqTranscription`,
 * which every Groq caller goes through (worker file upload, the route's inline
 * upload, the URL path used by enrichment / post transcripts / Ask).
 *
 * ## Governing rule (coordinator ruling, 2026-10-13, final)
 *
 * Precision over recall. A real line dropped silently is worse than an
 * invented word kept. When in doubt, keep.
 *
 * ## Rules
 *
 * A segment is dropped ONLY when:
 *   - it has no letters or digits at all ("." / "..." / "♪" — Whisper's music
 *     marker, not script text), or
 *   - (a) ALL of:
 *     1. its whole normalised text is a stock Whisper filler phrase (exact
 *        match, see {@link STOCK_PHRASES}) OR an exact repeat of the previous
 *        KEPT segment (a loop);
 *     2. it is stretched thin: >= 3 s holding < 0.5 words/s;
 *     3. at least one of: isolated (starts >= 2 s after the previous
 *        segment ended; segment 0 never is), an exact repeat of the previous
 *        segment (kept or not), or avg_logprob < -0.4; or
 *   - it is STOCK-ONLY text and
 *     (b) isolated by >= 10 s AND avg_logprob < -0.4 (a filler invented over
 *         a long music tail: measured gaps 14.8-15.8 s, logprob -0.47..-0.81;
 *         the largest gap in any real-speech case is 2.5 s), or
 *     (c) very thin: >= 10 s holding < 0.2 words/s (2 words over ~30 s of
 *         tone; real speech never below 2.12 words/s).
 * Non-stock text is never dropped except by the loop rule in (a).
 *
 * ## Measured (2026-10-13, Groq whisper-large-v3-turbo, verbose_json,
 * temperature 0), what this drops and keeps
 *
 *   - Tone (no speech): "Thank you." segments of 7-57 s at 0.03-0.14 words/s,
 *     repeating each other: all dropped (segment 0 by rule c).
 *   - The music tail of a 7.9 / 15.5 minute talk: "Thank you." over 10.9 s,
 *     4.9 s after the last line: dropped.
 *   - The music tail of a 59 s clip: " you" (0.5 s) and a second
 *     " Thank you." (0.9 s), 15 s after the last line: dropped (rule b).
 *   - Real speech: slowest real segment 2.12 words/s; a real "Thank you."
 *     right after the last line: kept.
 *   - no_speech_prob was 0.000 on every segment, invented or real: unused.
 */

/** The verbose_json segment fields this filter reads. */
export interface AsrSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number;
  no_speech_prob?: number;
}

/** Below this many words per second, a segment of >= MIN_THIN_SEGMENT_SEC is stretched thin. */
export const MIN_WORDS_PER_SEC = 0.5;
/** Only segments at least this long can be "stretched thin". */
export const MIN_THIN_SEGMENT_SEC = 3;
/** A segment starting this long after the previous one ended is isolated. */
export const ISOLATED_GAP_SEC = 2;
/** avg_logprob below this is a low-confidence decode window. */
export const LOW_CONFIDENCE_LOGPROB = -0.4;
/** Rule (b): a stock phrase this far from the previous segment, at low confidence. */
export const FAR_ISOLATED_GAP_SEC = 10;
/** Rule (c): a stock phrase over at least this long ... */
export const VERY_THIN_SEGMENT_SEC = 10;
/** ... holding fewer words per second than this. */
export const VERY_THIN_WORDS_PER_SEC = 0.2;

/** Whole-segment phrases Whisper emits over non-speech, compared after {@link normalize}. */
const STOCK_PHRASES = new Set([
  "you",
  "thank you",
  "thank you very much",
  "thanks for watching",
  "thank you for watching",
  "please subscribe",
]);
/** The caption-credit family is the only prefix match ("Subtitles by the Amara.org community"). */
const STOCK_CREDIT_PREFIXES = ["subtitles by", "amara org"];

/** Lowercase, punctuation stripped, whitespace collapsed. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Scripts written without spaces between words: each character counts as a word. */
const UNSPACED_SCRIPT_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

function wordCount(normalized: string): number {
  if (!normalized) return 0;
  const tokens = normalized.split(" ").length;
  const unspaced = normalized.match(UNSPACED_SCRIPT_CHAR)?.length ?? 0;
  return Math.max(tokens, unspaced);
}

function isStock(normalized: string): boolean {
  return (
    STOCK_PHRASES.has(normalized) ||
    STOCK_CREDIT_PREFIXES.some((p) => normalized.startsWith(p))
  );
}

export type DropReason = "empty" | "stock" | "loop";

export interface FilteredTranscript {
  /** Groq's text verbatim when nothing was dropped; else the kept segments. */
  text: string;
  dropped: Array<{ start: number; end: number; text: string; reason: DropReason }>;
  segmentCount: number;
}

/**
 * Filter Groq's verbose_json segments. With no segments (an older response
 * shape, or a mocked one) or nothing dropped, `groqText` is returned
 * verbatim. When something is dropped, the kept segments' texts are joined
 * with "" (Groq segment texts carry their own leading spaces; CJK carries
 * none, so no space is invented) and trimmed.
 */
export function filterHallucinatedSegments(
  segments: readonly AsrSegment[] | null | undefined,
  groqText: string,
): FilteredTranscript {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { text: groqText, dropped: [], segmentCount: 0 };
  }
  const kept: string[] = [];
  const dropped: FilteredTranscript["dropped"] = [];
  let prevKeptNorm: string | null = null;

  segments.forEach((seg, i) => {
    const norm = normalize(seg.text);
    const words = wordCount(norm);
    let reason: DropReason | null = null;

    if (words === 0) {
      reason = "empty";
    } else {
      const loop = prevKeptNorm !== null && norm === prevKeptNorm;
      const repeat = i > 0 && norm === normalize(segments[i - 1].text);
      const stock = isStock(norm);
      const dur = Math.max(0, seg.end - seg.start);
      const thin = dur >= MIN_THIN_SEGMENT_SEC && words / dur < MIN_WORDS_PER_SEC;
      const gap = i > 0 ? seg.start - segments[i - 1].end : 0; // segment 0 is never isolated
      const isolated = gap >= ISOLATED_GAP_SEC;
      const lowConfidence =
        typeof seg.avg_logprob === "number" && seg.avg_logprob < LOW_CONFIDENCE_LOGPROB;
      const ruleA = (stock || loop) && thin && (isolated || repeat || lowConfidence);
      const ruleB = stock && gap >= FAR_ISOLATED_GAP_SEC && lowConfidence;
      const ruleC =
        stock && dur >= VERY_THIN_SEGMENT_SEC && words / dur < VERY_THIN_WORDS_PER_SEC;
      if (ruleA || ruleB || ruleC) {
        reason = stock ? "stock" : "loop";
      }
    }

    if (reason) {
      dropped.push({ start: seg.start, end: seg.end, text: seg.text, reason });
    } else {
      kept.push(seg.text);
      prevKeptNorm = norm;
    }
  });

  return {
    text: dropped.length === 0 ? groqText : kept.join("").trim(),
    dropped,
    segmentCount: segments.length,
  };
}

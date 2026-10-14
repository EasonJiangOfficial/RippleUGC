/**
 * Drop text Whisper invented over non-speech (music beds, silent tails, tones).
 *
 * Pure. Runs once, in lib/groq-transcription.ts's `requestGroqTranscription`,
 * which every Groq caller goes through (worker file upload, the route's inline
 * upload, the URL path used by enrichment / post transcripts / Ask).
 *
 * ## Measured (2026-10-13, Groq whisper-large-v3-turbo, verbose_json,
 * temperature 0, word + segment timestamps)
 *
 *   | sample                                   | invented text            | signals on it                                   |
 *   | 59 s speech + music bed, 15 s music tail | " you" at 58.88-59.38    | gap 15.8 s, avg_logprob -0.81/-0.77             |
 *   | same, script ends "Thank you."           | " Thank you." 58.88-59.82| gap 14.8 s, avg_logprob -0.47/-0.50, repeat     |
 *   | 125 s / 200 s 440 Hz tone, no speech     | "Thank you." x4 / x7     | 0.03-0.14 words/s over 7-57 s segments, repeats |
 *
 *   Real speech in the 59 s files: 2.84-4.05 words/s per segment,
 *   avg_logprob -0.07 to -0.14. The REAL spoken "Thank you." at 43.54-44.12
 *   sat 0.38 s after the previous line, at avg_logprob -0.12, 3.45 words/s.
 *   no_speech_prob was 0.000 on EVERY segment, invented or not, so it is not
 *   used here.
 *
 * ## Rules (a segment is dropped when any rule fires)
 *
 *   1. No words at all ("." / "..."): nothing to keep.
 *   2. Implausible speaking rate: a segment of >= 3 s holding < 0.5 words/s.
 *      Invented text measured 0.03-0.14; real speech never below 2.12
 *      (the slowest real segment in 15 minutes of speech). The 3 s floor
 *      keeps a real one-word segment: "back", 2.4 s, 0.42 words/s. In
 *      Chinese/Japanese/Thai each character counts as a word.
 *   3. A stock hallucination phrase ("Thank you.", "you", "Thanks for
 *      watching", "Please subscribe", "Subtitles by...") ONLY when two of
 *      these also say it was not spoken: isolated (>= 2 s after the previous
 *      segment ended; real 0.38 s, invented 14.8-15.8 s), low confidence
 *      (avg_logprob < -0.4; real -0.07..-0.14, invented -0.47..-0.81), or a
 *      repeat of the previous segment's text (or its tail).
 *   4. Any other text repeated from the previous segment AND at low
 *      confidence: a repetition loop.
 *
 * A real "thank you" right after the last line survives (rule 3 needs two
 * signals; it has none). avg_logprob is reported per decode window, so text
 * invented inside a window that also holds real speech inherits the good
 * score — rules 2 and 3 do not depend on it alone.
 */

/** The verbose_json segment fields this filter reads. */
export interface AsrSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number;
  no_speech_prob?: number;
}

/** Below this many words per second, a segment of >= MIN_RATE_SEGMENT_SEC is not speech. */
export const MIN_WORDS_PER_SEC = 0.5;
/** The rate rule only judges segments at least this long (a lone "Okay." is short). */
export const MIN_RATE_SEGMENT_SEC = 3;
/** A segment starting this long after the previous one ended is isolated. */
export const ISOLATED_GAP_SEC = 2;
/** avg_logprob below this is a low-confidence decode window. */
export const LOW_CONFIDENCE_LOGPROB = -0.4;

/**
 * Normalised whole-segment phrases Whisper is known to emit over non-speech.
 * Compared after {@link normalize} (lowercase, no punctuation).
 */
const STOCK_PHRASES = [
  "you",
  "thank you",
  "thank you so much",
  "thank you very much",
  "thanks",
  "thank you for watching",
  "thanks for watching",
  "thank you for watching and see you next time",
  "please subscribe",
  "subscribe",
  "like and subscribe",
  "please like and subscribe",
  "bye",
  "bye bye",
];
/** Matches any stock phrase as whole words, longest first, so a loop of them ("thank you thank you") empties out. */
const STOCK_RE = new RegExp(
  `\\b(?:${[...STOCK_PHRASES].sort((a, b) => b.length - a.length).join("|")})\\b`,
  "g",
);
const STOCK_PREFIXES = ["subtitles by", "transcribed by", "transcription by", "captions by"];

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Scripts written without spaces between words: each character counts as a word. */
const UNSPACED_SCRIPT_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

/**
 * Words for the rate rule. Space-separated tokens, except in Chinese,
 * Japanese, Thai and the like, where a 6 s line is ONE token: there each
 * character counts, so a real line is never judged "too slow to be speech".
 */
function wordCount(normalized: string): number {
  if (!normalized) return 0;
  const tokens = normalized.split(" ").length;
  const unspaced = normalized.match(UNSPACED_SCRIPT_CHAR)?.length ?? 0;
  return Math.max(tokens, unspaced);
}

function isStock(normalized: string): boolean {
  return (
    normalized.replace(STOCK_RE, "").trim() === "" ||
    STOCK_PREFIXES.some((p) => normalized.startsWith(p))
  );
}

export type DropReason = "empty" | "rate" | "stock" | "loop";

export interface FilteredTranscript {
  /** Kept segments joined, whitespace collapsed. */
  text: string;
  dropped: Array<{ start: number; end: number; text: string; reason: DropReason }>;
  segmentCount: number;
}

/** Decide why (if at all) segment `i` is invented. */
function dropReason(segments: readonly AsrSegment[], i: number): DropReason | null {
  const seg = segments[i];
  const norm = normalize(seg.text);
  const words = wordCount(norm);
  if (words === 0) return "empty";

  const dur = Math.max(0, seg.end - seg.start);
  if (dur >= MIN_RATE_SEGMENT_SEC && words / dur < MIN_WORDS_PER_SEC) return "rate";

  const prev = i > 0 ? segments[i - 1] : null;
  const prevNorm = prev ? normalize(prev.text) : "";
  const repeat =
    prevNorm !== "" && (prevNorm === norm || prevNorm.endsWith(` ${norm}`));
  const lowConfidence =
    typeof seg.avg_logprob === "number" && seg.avg_logprob < LOW_CONFIDENCE_LOGPROB;
  const isolated = seg.start - (prev ? prev.end : 0) >= ISOLATED_GAP_SEC;

  if (isStock(norm)) {
    const votes = Number(repeat) + Number(lowConfidence) + Number(isolated);
    if (votes >= 2) return "stock";
  } else if (repeat && lowConfidence) {
    return "loop";
  }
  return null;
}

/**
 * Filter Groq's verbose_json segments. With no segments (an older response
 * shape, or a mocked one) the given `fallbackText` is returned untouched, so
 * nothing changes for a caller that never got segments.
 */
export function filterHallucinatedSegments(
  segments: readonly AsrSegment[] | null | undefined,
  fallbackText: string,
): FilteredTranscript {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { text: fallbackText, dropped: [], segmentCount: 0 };
  }
  const kept: string[] = [];
  const dropped: FilteredTranscript["dropped"] = [];
  segments.forEach((seg, i) => {
    const reason = dropReason(segments, i);
    if (reason) dropped.push({ start: seg.start, end: seg.end, text: seg.text, reason });
    else kept.push(seg.text);
  });
  return {
    text: kept.join(" ").replace(/\s+/g, " ").trim(),
    dropped,
    segmentCount: segments.length,
  };
}

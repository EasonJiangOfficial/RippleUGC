/**
 * Turn "videos like this" into a hook/script search — for ANY format.
 *
 * Owner report 2026-09-19: the agent was matching leftover request words
 * against captions ("three", "website") instead of reading the opening
 * the user described. A listicle-only special case is not enough: the
 * same miss happens for POV, GRWM, storytime, or a pasted hook.
 *
 * The shared rule: strip the request frame ("give me 5 videos"). What
 * remains — a pasted opening, or the leftover description — is the
 * thing to search in `hook` / `transcript` / `format`. Embed it as
 * `Hook: …` so it matches ./enrich.ts#buildEmbeddingInput.
 *
 * Pure — no I/O. A real view-ranking ("top 10 videos") still returns
 * null so those keep ordering by viewCount.
 */

import { heuristicFormat } from "./classify";

export type AskFormatPatternKind = "example" | "content";

export interface AskFormatPattern {
  readonly kind: AskFormatPatternKind;
  /** Spoken opening or leftover format description. */
  readonly hook: string;
  /** Words that described the FORMAT and must not become caption keywords. */
  readonly consumedTokens: readonly string[];
  /** Substrings to match against hook / transcript / format columns. */
  readonly needles: readonly string[];
}

const NUMBER_WORDS = new Set([
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
]);

const ENTITY_NOUNS = new Set([
  "video",
  "videos",
  "vid",
  "vids",
  "clip",
  "clips",
  "reel",
  "reels",
  "post",
  "posts",
  "footage",
  "creator",
  "creators",
  "account",
  "accounts",
  "influencer",
  "influencers",
  "channel",
  "channels",
  "profile",
  "profiles",
  "format",
  "formats",
  "structure",
  "structures",
  "template",
  "templates",
]);

const RANK_MODIFIERS = new Set([
  "viral",
  "trending",
  "popular",
  "new",
  "latest",
]);

const REQUEST_LEAD_RE =
  /^(?:please\s+)?(?:(?:what|who|which|how)\s+(?:are|is|were|was)?\s*|(?:give me|find me|show me|get me|pull me|give|find|show|get|pull|list|tell me)\s+(?:\d+\s+)?)/i;

const TIME_TAIL_RE =
  /\b(?:this week|this month|today|right now|from this week|for me)\b/gi;

const ASPECT_RE =
  /\b(?:hooks?|scripts?|openers?|openings?|transcripts?|captions?|voiceovers?)\b/gi;

const ENTITY_RE =
  /\b(?:videos?|vids?|clips?|reels?|posts?|footage|creators?|accounts?)\b/gi;

const LIKE_RE =
  /\b(?:like|similar to|in the style of)\s+["“']?(.+?)["”']?\s*$/i;

const EXAMPLE_LEAD_RE =
  /(?:starts?(?:\s+\w+){0,6}\s+(?:to|with|like)|(?:the\s+)?(?:hook|script|opener|opening)(?:\s+\w+){0,6})\s*[:\-–]?\s*["“']?(.+?)["”']?\s*$/i;

const RANKING_ONLY_RE =
  /^(?:the\s+)?(?:top|best|most\s+popular|most\s+viewed)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)?\s*(?:viral|trending|popular|new|latest)?$/i;

function unique(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const t = v?.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function singularize(word: string): string {
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ses") || word.endsWith("xes") || word.endsWith("zes")) {
    return word.slice(0, -2);
  }
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function pluralize(word: string): string {
  if (word.endsWith("s")) return word;
  if (word.length > 1 && word.endsWith("y") && !/[aeiou]y$/.test(word)) {
    return `${word.slice(0, -1)}ies`;
  }
  return `${word}s`;
}

function tokensFor(...words: string[]): string[] {
  const out = new Set<string>();
  for (const raw of words) {
    const t = raw.toLowerCase().replace(/[^a-z0-9'-]/g, "");
    if (t.length < 3) continue;
    out.add(t);
    const stem = singularize(t);
    out.add(stem);
    out.add(pluralize(stem));
  }
  return [...out];
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function stripFrame(question: string): string {
  return collapse(
    question
      .replace(REQUEST_LEAD_RE, "")
      .replace(TIME_TAIL_RE, " ")
      .replace(ASPECT_RE, " ")
      .replace(ENTITY_RE, " ")
      .replace(/[?!.]+$/g, ""),
  );
}

function extractExample(question: string): string | null {
  const quoted = question.match(/[“"]([^”"]{16,})[”"]/);
  if (quoted?.[1]) return quoted[1]!.trim();
  const afterLead = question.match(EXAMPLE_LEAD_RE);
  if (afterLead?.[1]) {
    const text = afterLead[1]!.trim().replace(/^["“']|["”']$/g, "");
    if (text.length >= 12) return text;
  }
  const like = question.match(LIKE_RE);
  if (like?.[1]) {
    const text = collapse(like[1]!.replace(ENTITY_RE, " "));
    if (text.length >= 8) return text;
  }
  return null;
}

function isRankingOnly(phrase: string): boolean {
  const folded = collapse(phrase.toLowerCase());
  if (!folded) return true;
  if (RANKING_ONLY_RE.test(folded)) return true;
  const rankingLead =
    /^(?:the\s+)?(?:top|best|most\s+popular|most\s+viewed)\b/.exec(folded);
  if (rankingLead) {
    const rest = collapse(
      folded.slice(rankingLead[0].length).replace(/\bfor\b/g, " "),
    );
    const restWords = rest.split(" ").filter(Boolean);
    if (restWords.length <= 1) return true;
    if (
      restWords.every(
        (w) =>
          RANK_MODIFIERS.has(w) ||
          ENTITY_NOUNS.has(w) ||
          NUMBER_WORDS.has(w) ||
          /^\d+$/.test(w),
      )
    ) {
      return true;
    }
  }
  const words = folded.split(" ");
  const content = words.filter(
    (w) =>
      !ENTITY_NOUNS.has(w) &&
      !RANK_MODIFIERS.has(w) &&
      !NUMBER_WORDS.has(w) &&
      !/^\d+$/.test(w) &&
      w !== "top" &&
      w !== "best" &&
      w !== "most" &&
      w !== "the" &&
      w !== "for",
  );
  return content.length === 0;
}

function needlesFor(hook: string): string[] {
  const label = heuristicFormat({
    hook,
    caption: null,
    transcript: null,
  });
  return unique([
    hook,
    label && label !== "Voiceover demo" ? label : null,
  ]);
}

function toPattern(
  kind: AskFormatPatternKind,
  hook: string,
): AskFormatPattern {
  return {
    kind,
    hook,
    consumedTokens: tokensFor(...hook.split(/\s+/)),
    needles: needlesFor(hook),
  };
}

/**
 * Detect a video-FORMAT ask: a pasted opening, a "videos like …" clause,
 * or leftover words after the request frame that describe how the video
 * starts or how it is built.
 *
 * Returns null for a real view-ranking ("top 10 videos", "most popular
 * vids") so those keep ordering by `viewCount`.
 */
export function detectAskFormatPattern(
  question: string,
): AskFormatPattern | null {
  const example = extractExample(question);
  if (example) return toPattern("example", example);

  const leftover = stripFrame(question);
  if (!leftover || isRankingOnly(leftover)) return null;
  if (!isDescribedFormat(leftover)) return null;
  return toPattern("content", leftover);
}

/**
 * Leftover words after the request frame are a FORMAT when they name
 * how the video is built or how it starts — not a brand + topic
 * ("gymshark studying") or a ranking + campaign ("most popular Phrasly").
 */
function isDescribedFormat(leftover: string): boolean {
  const label = heuristicFormat({
    hook: leftover,
    caption: null,
    transcript: null,
  });
  // Voiceover is the generic default. "Trend / challenge" lights up on
  // "trending this week", which is a freshness ask, not a format.
  if (label && label !== "Voiceover demo" && label !== "Trend / challenge") {
    return true;
  }
  return /^(?:top|best)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+\S+/i.test(
    leftover,
  );
}

/**
 * Text to embed for video search. A format ask is rewritten to the same
 * `Hook: …` blob the enrich worker stores, so cosine matches the spoken
 * opening rather than the request sentence. Ordinary asks pass through.
 */
export function rewriteAskVideoSearchQuery(question: string): string {
  const pattern = detectAskFormatPattern(question);
  if (!pattern) return question;
  return `Hook: ${pattern.hook}\nCaption: ${pattern.hook}`;
}

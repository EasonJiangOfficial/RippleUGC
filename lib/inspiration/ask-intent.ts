/**
 * Ask-agent intent classification + question tokenization.
 *
 * ─── Why this module exists (owner report, 2026-07-29) ──────────────────────
 * The Ask agent was asked *"What are the most popular vids for Phrasly right
 * now?"* and answered with a mixed bag of two videos AND two creators — one of
 * which (@steveknowsfr, niche "Gambling") has nothing to do with Phrasly — and
 * a prose answer recommending two third-party analytics products
 * (viewlify.app, totalviews.co) for view counts that were *already on the
 * cards it rendered*. Owner ruling:
 *
 *   "If I'm asking about videos, it should only show videos. If it's asking
 *    for creators, it should only show creators. If it's asking for formats,
 *    only show formats. It should know which campaign the creator is attached
 *    to and what niche the creator is in."
 *
 *   "Everything should be related to a trending creator, which is related to
 *    trending videos, which is related to trending formats. The other creators
 *    on the platform that are linked and that are not popular, their info
 *    should not really be used for inspiration."
 *
 * This module is deliberately PURE (no Prisma, no network) so every rule below
 * is unit-testable without a database, and so client components can import the
 * intent type without pulling `@/lib/prisma` into the browser bundle.
 *
 * ─── The `@steveknowsfr` mechanism, for the record ──────────────────────────
 * `searchCreators` ILIKE-matched every token of the question against
 * `PublicCreator.username`. Tokenization produced `["most","popular","vids",
 * "phrasly","right","now"]`, and `"now"` is a SUBSTRING of `"steveknowsfr"`
 * (ste-ve-k-**now**-sfr). That is the entire reason a Gambling creator was
 * cited for a Phrasly question. Two independent guards below close it:
 *   1. `ASK_STOP_WORDS` now swallows the popularity/freshness/question-frame
 *      vocabulary ("most", "popular", "right", "now", …) that carries no
 *      entity-name signal at all.
 *   2. `ASK_NAME_TOKEN_MIN_LENGTH` — substring matching against a *name*
 *      column requires a token of at least 4 characters, so even a stop word
 *      this list forgets can never smuggle a 3-letter substring into a handle.
 * Guard 2 exists precisely because guard 1 is a blocklist and blocklists leak.
 */
// ./ask-time.ts is pure too (zero imports, no Prisma), so taking its type and
// formatter here keeps this module's Prisma-free / client-importable promise.
import {
  COUNT_WORD_PATTERN,
  describeAskTimeWindow,
  parseCountToken,
  type AskTimeWindow,
} from "./ask-time";
import {
  describeAskFallback,
  type AskFallbackReport,
} from "./ask-fallback";

/**
 * The most items ONE ask may retrieve, whatever number it names.
 *
 * ─── Why a ceiling exists at all ────────────────────────────────────────────
 * Every retrieved entity is rendered into the RAG prompt as a numbered block,
 * so the count is a direct prompt-budget multiplier. The repo already has a
 * measured equivalence for that budget (./ask.ts#ASK_SCRIPT_EXCERPT_CHARS):
 * the pasted-link path spends MAX_ASK_VIDEO_LINKS (5) x
 * MAX_TRANSCRIPT_PROMPT_CHARS (6,000) = 30,000 chars on the SAME prompt, and
 * ASK_LLM_TIMEOUT_MS was tuned against that. A script ask renders 1,200 chars
 * per video, so 25 videos is exactly 30,000 — the ceiling is that equivalence,
 * not a round number. Raising it means re-measuring the timeout.
 *
 * ─── Why it is DECLARED and not silent ──────────────────────────────────────
 * The defect this replaces was a hard `RETRIEVAL_K = 8` pin: "find me 12
 * videos" returned eight and said nothing. A cap the answer states is a limit
 * the creator can work with; a cap it hides is a wrong answer delivered
 * confidently. `describeAskScope`'s `requestedCount` is the honesty channel,
 * the same contract `widenedTokens` and `widenedTimeWindow` already carry.
 */
export const ASK_MAX_REQUESTED_COUNT = 25;

/** A count the question stated, and what retrieval could actually honour. */
export interface AskRequestedCount {
  /** What the question asked for, verbatim. */
  readonly requested: number;
  /** What retrieval will use — `min(requested, ASK_MAX_REQUESTED_COUNT)`. */
  readonly resolved: number;
  /** True when the ceiling bound, i.e. `resolved < requested`. */
  readonly clamped: boolean;
}

/**
 * Nouns that make a preceding number a COUNT OF THINGS TO RETRIEVE.
 *
 * The noun is REQUIRED, which is what keeps "the first 3 seconds" and "a
 * 60-second video" out. Deliberately the retrievable entities and the things
 * an answer is made of — never a unit of time or length.
 */
const COUNTABLE_NOUNS =
  "videos?|vids?|clips?|reels?|posts?|creators?|accounts?|influencers?|" +
  "channels?|profiles?|formats?|templates?|examples?|ideas?|hooks?|scripts?";

/**
 * Units that make a preceding number a SPAN, not a count. Checked as the word
 * IMMEDIATELY after the number, so "the last 2 weeks of videos" is a two-week
 * window and not a request for two videos — ./ask-time.ts owns that number and
 * two parsers must never both claim it.
 */
const SPAN_UNITS =
  "seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?";

/**
 * `\d{1,4}` in {@link COUNT_WORD_PATTERN} would let "find me 9999 videos"
 * through to the clamp, which is correct — the clamp is the answer to a joke
 * number, and {@link AskRequestedCount.requested} keeps what was actually
 * typed so the scope note can quote it back.
 *
 * Up to three filler words are allowed between the number and the noun ("the
 * top 10 best performing videos"); the span-unit guard runs on the FIRST of
 * them, which is the only position a duration can occupy.
 */
const REQUESTED_COUNT_RE = new RegExp(
  `\\b(${COUNT_WORD_PATTERN})\\s+((?:[a-z][a-z-]*\\s+){0,3}?)(?:${COUNTABLE_NOUNS})\\b`,
  "i",
);
const SPAN_UNIT_RE = new RegExp(`^(?:${SPAN_UNITS})\\b`, "i");

/**
 * How many items the question asked for, or null when it named no number.
 *
 * Null is the load-bearing case: a question with no count must retrieve
 * exactly as it did before this existed. Inventing a count would be this
 * function's own version of the bug it fixes.
 */
export function parseAskRequestedCount(
  question: string,
): AskRequestedCount | null {
  const match = REQUESTED_COUNT_RE.exec(question);
  if (!match) return null;
  // "in the last 2 weeks of videos" — the number belongs to ./ask-time.ts.
  if (SPAN_UNIT_RE.test(match[2]!.trim())) return null;
  const requested = parseCountToken(match[1]!);
  if (requested === null) return null;
  const resolved = Math.min(requested, ASK_MAX_REQUESTED_COUNT);
  return { requested, resolved, clamped: resolved < requested };
}

/** Which entity type the user is asking about. */
export type AskEntityIntent = "video" | "creator" | "format" | "mixed";

export interface AskIntent {
  /**
   * The entity type(s) to retrieve. `"mixed"` means the user genuinely named
   * more than one type ("show me creators and their best videos") — it is NOT
   * the fallback for an unrecognised question (see `ambiguous`).
   */
  readonly entity: AskEntityIntent;
  /**
   * True when the question named NO entity type at all, so `entity` is this
   * module's default pick rather than something the user asked for. The
   * retrieval layer still narrows to that single type — the owner's rule is
   * "pick one and say which", never "return all three" — and threads
   * {@link describeAskScope}'s note into the prompt so the answer states the
   * interpretation out loud.
   */
  readonly ambiguous: boolean;
  /**
   * True when the question asks for a *ranking* — "most popular", "top",
   * "best", "highest views". These are answerable from our own view counts by
   * ORDER BY, and must NOT be routed through vector similarity (which ranks by
   * semantic closeness to the question text, not by performance) nor to the
   * web.
   */
  readonly popularityRanked: boolean;
  /**
   * The ASPECT of an entity the question is really about — a HOOK or a SCRIPT.
   *
   * Not an entity type, deliberately: neither is a row you can cite. Both are
   * COLUMNS on the video corpora (`TrendVideo.hook` / `.transcript`, and the
   * same pair on `PublicCreatorVideo`, populated by lib/inspiration/enrich.ts),
   * so "what hooks are working" is answered by retrieving VIDEOS and reading
   * their hooks — it is not a fourth citation kind.
   *
   * It exists because of a narrow, real misreport (owner list, 2026-08:
   * *"it should understand time, formats, hooks, scripts, niches,
   * creators"*): with no hook/script vocabulary anywhere in the classifier,
   * *"what hooks are working this week?"* named NO entity token, fell to the
   * ambiguous default, and {@link describeAskScope} then opened the answer with
   * "the question did not say which kind of thing to look up" — which is
   * simply untrue. The user named the subject precisely.
   *
   * Scoped as narrowly as possible: it NEVER changes `entity` when the question
   * also names a real entity noun, so `allowedEntityKinds` — the owner's
   * "only show what I asked for" gate — is untouched for every question that
   * already resolved one.
   */
  readonly aspect: AskEntityAspect;
}

/** A property of a video the question can be about — see {@link AskIntent.aspect}. */
export type AskEntityAspect = "hook" | "script" | null;

/** Tokens that name VIDEOS as the subject. */
const VIDEO_INTENT_TOKENS: ReadonlySet<string> = new Set([
  "video", "videos", "vid", "vids", "clip", "clips", "reel", "reels",
  "post", "posts", "footage",
]);

/** Tokens that name CREATORS as the subject. */
const CREATOR_INTENT_TOKENS: ReadonlySet<string> = new Set([
  "creator", "creators", "who", "account", "accounts", "influencer",
  "influencers", "channel", "channels", "profile", "profiles",
]);

/** Tokens that name FORMATS as the subject. */
const FORMAT_INTENT_TOKENS: ReadonlySet<string> = new Set([
  "format", "formats", "structure", "structures", "template", "templates",
]);

/**
 * Tokens naming the HOOK aspect — the opening line of a video
 * (`TrendVideo.hook` / `PublicCreatorVideo.hook`, written by
 * ./enrich.ts + ./extract-hook.ts).
 */
const HOOK_ASPECT_TOKENS: ReadonlySet<string> = new Set([
  "hook", "hooks", "opener", "openers", "opening", "openings",
]);

/**
 * Tokens naming the SCRIPT aspect — what is actually said in a video
 * (`TrendVideo.transcript` / `PublicCreatorVideo.transcript`, written by
 * ./transcribe.ts). "Caption" belongs here too: it is the same kind of
 * per-video text, on the same rows.
 */
const SCRIPT_ASPECT_TOKENS: ReadonlySet<string> = new Set([
  "script", "scripts", "transcript", "transcripts", "voiceover", "voiceovers",
  "caption", "captions", "dialogue",
  // The VERB as well as the noun, so "transcribe this" scores the same as
  // "the transcript of this".
  //
  // ⚠️ `aspect` currently has NO consumer. It briefly had one — a regex gate
  // that decided whether to demand a verbatim transcript — and that gate was
  // deleted on 2026-08-14 after five rounds of review found real requests it
  // inverted; the judgement moved into the prompt instead (see
  // lib/inspiration/ask.ts#ASK_LINKED_VIDEO_NOTE). These tokens are kept
  // because they make the classification correct if anything reads it again,
  // but nothing does today.
  "transcribe", "transcribes", "transcribing", "transcription",
]);

/**
 * Superlative/ranking cues. Kept separate from {@link ASK_STOP_WORDS} on
 * purpose: these words are useless for NAME matching (so they are stop words
 * too) but highly meaningful for deciding HOW to rank, which is why the
 * popularity check runs over the raw question, before tokenization.
 */
const POPULARITY_RANK_PATTERNS: readonly RegExp[] = [
  /\bmost\s+(popular|viewed|watched|liked|successful)\b/i,
  /\bmost\s+views\b/i,
  /\bpopular\b/i,
  /\btop\b/i,
  /\bbest\b/i,
  /\bhighest\b/i,
  /\bbiggest\b/i,
  /\bviral\b/i,
  /\bbest[-\s]?performing\b/i,
  /\btop[-\s]?performing\b/i,
  /\bblowing up\b/i,
];

/**
 * Words dropped before any keyword search.
 *
 * Five groups, all of which produced observed false positives:
 * - English function words (the original list).
 * - POPULARITY + FRESHNESS vocabulary — "most", "popular", "top", "right",
 *   "now", "latest". Every real Ask contains these and none of them names an
 *   entity; `"now"` matching `"steveknowsfr"` is the reported bug.
 * - The ENTITY nouns themselves ("creator", "format", "video") — the intent
 *   classifier above has already consumed them, so leaving them in only lets
 *   them substring-match a handle that happens to contain them.
 * - QUESTION-FRAME verbs and filler (added 2026-07-31) — "about", "make",
 *   "making", "work", "working", "doing", "good", "help", "use", "using" and
 *   their obvious siblings. These carry no entity signal either, and they are
 *   the words that survive in almost every real ask: *"what's working for
 *   Duolingo"* previously reduced to `["what's", "working", "duolingo"]`, so
 *   the video keyword fallback — a flat OR of `caption contains <token>`
 *   ordered by `viewCount DESC` — could promote the highest-view UNRELATED
 *   videos on the strength of the word "working" alone. Note the guard the
 *   file's header already states: this is a blocklist, and blocklists leak.
 *   The structural defences are `ASK_NAME_TOKEN_MIN_LENGTH` (names) and the
 *   low-signal-match flag in ./ask.ts (captions).
 * - CONTRACTED forms of the above, matched apostrophe-insensitively (see
 *   {@link isAskStopWord}) — "what's" is the single most common opening token
 *   in this product's asks and it was passing straight through both floors.
 */
export const ASK_STOP_WORDS: ReadonlySet<string> = new Set([
  // ─── function words ──────────────────────────────────────────────────────
  "a", "an", "and", "any", "are", "as", "at", "be", "been", "being", "but",
  "by", "can", "could", "did", "do", "does", "for", "from", "get", "give",
  "had", "has", "have", "how", "i", "if", "in", "into", "is", "it", "its",
  "just", "know", "like", "list", "look", "me", "much", "many", "my", "need",
  "not", "of", "on", "or", "our", "out", "over", "see", "should", "show",
  "some", "tell", "than", "that", "the", "their", "them", "then", "there",
  "these", "they", "this", "those", "to", "up", "want", "was", "we", "were",
  "what", "when", "where", "which", "while", "who", "whom", "whose", "why",
  "will", "with", "would", "you", "your",
  // ─── popularity / ranking / freshness ────────────────────────────────────
  "best", "better", "biggest", "current", "currently", "greatest", "high",
  "highest", "hot", "lately", "latest", "low", "month", "most", "new",
  "newest", "now", "performing", "popular", "recent", "recently", "right",
  "today", "top", "trend", "trending", "trends", "viral", "week", "worst",
  "year",
  // ─── entity nouns (consumed by the intent classifier) ────────────────────
  "account", "accounts", "channel", "channels", "clip", "clips", "content",
  "creator", "creators", "footage", "format", "formats", "influencer",
  "influencers", "post", "posts", "profile", "profiles", "reel", "reels",
  "structure", "structures", "template", "templates", "vid", "video",
  "videos", "vids",
  // ─── metric nouns ────────────────────────────────────────────────────────
  "comment", "comments", "engagement", "follower", "followers", "likes",
  "stat", "stats", "statistic", "statistics", "view", "views",
  // ─── question-frame verbs + filler (2026-07-31) ──────────────────────────
  "about", "bad", "doing", "done", "good", "great", "help", "helping",
  // "find"/"search" are the same class as the "show"/"list"/"tell" frame verbs
  // already here, and were missing: the owner's *"Find the top 10 viral videos
  // in Ai tool from this week"* left "find" as a subject token, where it both
  // clears the 4-character NAME floor (so it can substring-match a handle) and
  // pollutes the unmatched-subject note added for that same report.
  "find", "finding", "finds", "search", "searching",
  "helps", "made", "make", "makes", "making", "nice", "really", "something",
  "stuff", "thing", "things", "use", "used", "uses", "using", "way", "ways",
  "well", "work", "worked", "working", "works",
  // ─── COMMAND VERBS (2026-08-24) ──────────────────────────────────────────
  // The imperative half of an ACTION ask is an INSTRUCTION TO US, never a
  // description of the content wanted. Owner report: *"Add 7 videos to Phrasly
  // from the top trending Ai tool videos this week"* tokenized to
  // `["add","phrasly","tool"]`; "phrasly" was consumed by campaign-scope
  // resolution, so retrieval ran `caption ILIKE '%add%'`, matched nothing, and
  // the widen-on-miss in ./ask.ts handed back the top of the corpus instead —
  // two name-list videos with 177k views, which then appeared on a
  // CONFIRM-TO-SCHEDULE card. The verb never had content meaning; it named the
  // tool being invoked.
  //
  // Scoped to the planner-action vocabulary the agent actually exposes (add /
  // attach / plan / remove), plus the inflections that clear the 3-character
  // caption floor. Words that could plausibly be ABOUT content ("write",
  // "edit", "post") are deliberately NOT here — "post"/"posts" already sit in
  // the entity-noun group above for a different reason.
  "add", "added", "adding", "adds", "attach", "attached", "attaching",
  "create", "created", "creating", "delete", "deleted", "deleting", "detach",
  "detached", "detaching", "draft", "drafted", "drafting", "find", "grab",
  "include", "included", "including", "insert", "pick", "picked", "picking",
  "plan", "planned", "planner", "planning", "plans", "prepare", "prepared",
  "propose", "proposed", "pull", "pulled", "pulling", "put", "queue",
  "queued", "remove", "removed", "removing", "schedule", "scheduled",
  "schedules", "scheduling", "select", "selected", "selecting",
  // ─── contractions, apostrophe-stripped (see isAskStopWord) ───────────────
  "arent", "cant", "cannot", "didnt", "doesnt", "dont", "heres", "hows",
  "im", "isnt", "ive", "lets", "shouldnt", "thats", "theres", "theyre",
  "wasnt", "werent", "whats", "wheres", "whos", "wont", "wouldnt", "youre",
  "youve",
]);

/**
 * Stop-word test that also sees through an apostrophe: `"what's"` and
 * `"whats"` are the same frame word, and the raw token form was passing both
 * length floors untouched ("what's" is 6 characters, so it cleared even the
 * stricter name floor and could substring-match a handle).
 */
export function isAskStopWord(token: string): boolean {
  return (
    ASK_STOP_WORDS.has(token) || ASK_STOP_WORDS.has(token.replace(/'/g, ""))
  );
}

/**
 * Minimum token length for matching against a NAME column
 * (`PublicCreator.username` / `displayName`, `TrendingFormat.name`).
 *
 * A `contains` match is a substring match, so a short token matches inside
 * unrelated words — the reported `"now"` ⊂ `"steveknowsfr"` leak. Four
 * characters is the shortest length at which substring collisions against real
 * handles stopped appearing in a production probe of this corpus. Captions are
 * free prose and keep the looser 3-character floor
 * ({@link ASK_TOKEN_MIN_LENGTH}) — a bad caption match costs relevance, not
 * scope correctness.
 */
export const ASK_NAME_TOKEN_MIN_LENGTH = 4;

/** Minimum token length for matching against free-prose columns (captions). */
export const ASK_TOKEN_MIN_LENGTH = 3;

/** Split a question into lowercase word tokens, punctuation stripped. */
function rawTokens(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Tokenize a free-form question into keyword search terms.
 *
 * @param minLength floor on token length — pass {@link ASK_NAME_TOKEN_MIN_LENGTH}
 *   when the tokens will be substring-matched against a name column.
 */
export function tokenizeAskQuestion(
  question: string,
  minLength: number = ASK_TOKEN_MIN_LENGTH,
): string[] {
  const kept = rawTokens(question).filter(
    (t) => t.length >= minLength && !isAskStopWord(t),
  );
  // Dedupe + cap so a verbose user can't blow up the WHERE clause.
  return Array.from(new Set(kept)).slice(0, 8);
}

/** Tokens safe to substring-match against a name column. */
export function tokenizeAskQuestionForNames(question: string): string[] {
  return tokenizeAskQuestion(question, ASK_NAME_TOKEN_MIN_LENGTH);
}

/** Whether the question asks for a performance RANKING. */
export function isPopularityRankedAsk(question: string): boolean {
  return POPULARITY_RANK_PATTERNS.some((re) => re.test(question));
}

/**
 * SCRIPT cues — the question wants the SPOKEN WORDS, not a summary of them.
 *
 * Every corpus retrieval path renders a video as `format` + `hook` + a
 * 300-char caption (./ask.ts#formatVideoBlock). None of them renders the ASR
 * transcript, so a question asking for scripts could only ever be answered
 * with hooks — the model was handed opening lines and asked for full scripts.
 * A match here tells retrieval to prefer transcript-bearing rows and tells
 * the prompt formatter to inline the stored transcript excerpt.
 *
 * Deliberately NARROWER than ./ask.ts#CREATIVE_ASK_PATTERNS, which also
 * matches `/\bhook(s)?\b/` and routes the model TIER. Tier routing wants a
 * loose "is this creative" signal; this decides whether every block in the
 * prompt carries ~1.2k characters of transcript, so a hook question must not
 * match. That asymmetry is the whole point: "write me hooks in this style"
 * stays a hook answer, "pull the scripts" gets scripts.
 */
const SCRIPT_ASK_PATTERNS: readonly RegExp[] = [
  /\bscripts?\b/i,
  /\bscripting\b/i,
  /\btranscripts?\b/i,
  /\btranscrib(e|ed|ing)\b/i,
  /\bword[- ]for[- ]word\b/i,
  /\bverbatim\b/i,
  /\bvoice[- ]?overs?\b/i,
  /\bdialogue\b/i,
  /\bwhat (do|does|did|are|is) (they|he|she|it|the creators?) (say|saying|said)\b/i,
  /\bfull (text|wording)\b/i,
];

/**
 * Does this ask want the stored transcript rather than metadata?
 *
 * Pure — no I/O — so retrieval, the prompt formatter and the tests all read
 * the same rule from one place.
 */
export function isScriptAsk(question: string): boolean {
  return SCRIPT_ASK_PATTERNS.some((re) => re.test(question));
}

/**
 * Classify which entity type(s) an Ask question is about.
 *
 * A question that names exactly ONE type gets that type. A question that names
 * two or more gets `"mixed"` — the user really did ask for a combination.
 * A question that names NONE resolves to `"video"` with `ambiguous: true`:
 * videos are the corpus's primary artefact and the historical default, and
 * the caller announces the interpretation rather than quietly widening scope.
 */
export function classifyAskEntityIntent(question: string): AskIntent {
  const tokens = new Set(rawTokens(question));
  const named: AskEntityIntent[] = [];
  let aspect: AskEntityAspect = null;
  for (const t of tokens) {
    if (FORMAT_INTENT_TOKENS.has(t) && !named.includes("format")) {
      named.push("format");
    }
    if (CREATOR_INTENT_TOKENS.has(t) && !named.includes("creator")) {
      named.push("creator");
    }
    if (VIDEO_INTENT_TOKENS.has(t) && !named.includes("video")) {
      named.push("video");
    }
    // Aspect detection is INDEPENDENT of entity detection and never adds to
    // `named` — see AskIntent.aspect. Hook wins when both appear: "write a
    // hook for this script" is a hook request.
    if (aspect !== "hook" && HOOK_ASPECT_TOKENS.has(t)) aspect = "hook";
    if (aspect === null && SCRIPT_ASPECT_TOKENS.has(t)) aspect = "script";
  }
  const popularityRanked = isPopularityRankedAsk(question);
  if (named.length === 1) {
    return { entity: named[0]!, ambiguous: false, popularityRanked, aspect };
  }
  if (named.length > 1) {
    return { entity: "mixed", ambiguous: false, popularityRanked, aspect };
  }
  // No entity noun. A HOOK/SCRIPT question still named its subject precisely —
  // both live on video rows — so it resolves to videos WITHOUT the "you didn't
  // say which kind of thing" disclaimer. The retrieved kinds are identical
  // either way (the ambiguous default is also "video"); what changes is that
  // the answer stops apologising for a question the user asked clearly.
  if (aspect !== null) {
    return { entity: "video", ambiguous: false, popularityRanked, aspect };
  }
  return { entity: "video", ambiguous: true, popularityRanked, aspect };
}

/**
 * The entity kinds a given intent is allowed to retrieve. This is the single
 * gate that enforces the owner's "only show what I asked for" rule — the
 * retrieval layer iterates THIS, so an excluded kind is never queried, never
 * enters a prompt block, and never becomes a citation.
 */
export function allowedEntityKinds(
  intent: AskIntent,
): ReadonlyArray<"video" | "creator" | "format"> {
  switch (intent.entity) {
    case "video":
      return ["video"];
    case "creator":
      return ["creator"];
    case "format":
      return ["format"];
    case "mixed":
      return ["video", "creator", "format"];
  }
}

/**
 * A one-line scope declaration threaded into the RAG prompt so the answer
 * states what it restricted itself to instead of silently guessing. Covers
 * BOTH invariants the owner asked for: the entity narrowing and the
 * popular-creator-only corpus.
 */
export function describeAskScope(
  intent: AskIntent,
  scope: {
    campaignName?: string | null;
    nicheName?: string | null;
    /**
     * Keyword tokens that matched NOTHING in the corpus, causing retrieval to
     * WIDEN to the top of the scoped corpus instead of returning empty. The
     * note makes the answer state that honestly — the corpus still answers
     * (it holds the data the user is really after), but the answer must not
     * pretend the retrieved set specifically matched those words, and must
     * not wander off to a web topic that happens to share the name.
     */
    widenedTokens?: readonly string[] | null;
    /**
     * True when EVERY video the vector search returned scored below the
     * Ask-path similarity floor (see ./ask.ts#VIDEO_SEMANTIC_SIMILARITY_FLOOR).
     * The rows are still returned — a nearest-neighbour set is better context
     * than none — but they are the nearest AVAILABLE videos, not videos about
     * what was asked, and the answer must not present them as evidence for the
     * subject of the question. This is the video-side twin of
     * `widenedTokens`: same honesty contract, different retrieval path.
     */
    videosBelowSimilarityFloor?: boolean | null;
    /**
     * The single keyword that held a video keyword result set together when
     * the question offered several and only this one matched — and matched in
     * free-prose CAPTIONS only, never a creator handle. The rows are ranked by
     * `viewCount DESC`, so one incidental caption word is enough to promote the
     * corpus's highest-view videos regardless of topic. Reported so the answer
     * says which word it actually matched on instead of implying the set
     * answers the whole question.
     */
    weakMatchTokens?: readonly string[] | null;
    /**
     * The time window the question named, when retrieval was actually
     * narrowed to it (see ./ask-time.ts). Present ONLY when the videos below
     * really were filtered to `[start, end)` — never as decoration. Declaring
     * a window the query did not apply is the exact defect this whole path
     * exists to remove.
     */
    timeWindow?: AskTimeWindow | null;
    /**
     * The time window that matched NOTHING, forcing retrieval to widen past
     * it. Mutually exclusive with `timeWindow`: either the window held and is
     * announced as a filter, or it emptied the corpus and is announced as a
     * widening. The rows are still returned (never discarded — the same
     * contract as `widenedTokens`), but the answer MUST open by saying the
     * window is empty, or it would present older videos as this week's.
     */
    widenedTimeWindow?: AskTimeWindow | null;
    /**
     * True when the question asked for SCRIPTS and the retrieved blocks carry
     * real transcripts (see ./ask-intent#isScriptAsk).
     */
    scriptMode?: boolean | null;
    /**
     * True when a SCRIPT question found no transcript-bearing rows in scope,
     * so retrieval widened to rows WITHOUT transcripts. Roughly a quarter of
     * the corpus has no ASR transcript, so this is a real outcome, not a
     * hypothetical one.
     */
    widenedScripts?: boolean | null;
    /**
     * When a FORMAT retrieval was scoped by a campaign, formats carry no
     * campaign link of their own — the scope is derived through the campaign's
     * ATTACHED creators' niches. Announced so the model can explain the
     * derivation instead of implying formats are campaign-tagged.
     */
    formatNicheSource?: {
      campaignName: string;
      nicheNames: readonly string[];
    } | null;
    /**
     * The count the question named, when {@link ASK_MAX_REQUESTED_COUNT} had
     * to bind. Present ONLY when retrieval delivered fewer than were asked
     * for — a cap that did not bind is not news, and announcing one that did
     * not apply is the same dishonesty as hiding one that did.
     */
    requestedCount?: AskRequestedCount | null;
    /**
     * The account of a FALLBACK CLIMB — retrieval could not fill the stated
     * count from the tightest scope, so it walked the deal → niche →
     * other-niches and day → week → 2 weeks ladders and the returned set is
     * MIXED (./ask-fallback.ts).
     *
     * Null in the common case, where the tightest scope answered on its own. A
     * report that names only one rung and met its count is never passed here —
     * see `isReportableAskFallback` — because a ladder that never moved is not
     * news, and announcing a fallback that did not happen is the same
     * dishonesty as hiding one that did.
     */
    fallback?: AskFallbackReport | null;
  } = {},
): string {
  const parts: string[] = [];
  if (intent.ambiguous) {
    parts.push(
      "The question did not say which kind of thing to look up, so it was " +
        "interpreted as a question about VIDEOS — say so in one short clause " +
        "at the start of the answer, and offer creators or formats as a follow-up.",
    );
  } else if (intent.entity === "mixed") {
    parts.push(
      "The question asked about more than one kind of entity, so videos, " +
        "creators, and formats were all retrieved.",
    );
  } else {
    parts.push(
      `The question is about ${intent.entity.toUpperCase()}S, so ONLY ${intent.entity}s ` +
        `were retrieved. Do not answer about the other entity types, and do not ` +
        `apologise for their absence.`,
    );
  }
  if (intent.aspect) {
    // Hooks and scripts are COLUMNS on the retrieved video rows, not a fourth
    // citation kind — say which one the user asked about so the answer leads
    // with it rather than describing the videos generically.
    parts.push(
      intent.aspect === "hook"
        ? `The question is specifically about HOOKS — the opening line of each ` +
            `retrieved item (the "hook:" field on a video block). Lead with the ` +
            `hooks themselves, quoted, rather than describing the videos generally.`
        : `The question is specifically about SCRIPTS/what is said — lead with ` +
            `the spoken content and captions of the retrieved items rather than ` +
            `describing the videos generally.`,
    );
  }
  if (scope.campaignName) {
    parts.push(
      `Scope: creators attached to the "${scope.campaignName}" campaign only. ` +
        `Every retrieved item traces to one of those creators — treat the ` +
        `campaign attachment as established fact, not something to hedge about.`,
    );
  }
  if (scope.nicheName) {
    parts.push(`Niche filter applied: ${scope.nicheName}.`);
  }
  if (scope.timeWindow) {
    parts.push(
      `Time filter applied in the database query: ${describeAskTimeWindow(
        scope.timeWindow,
      )}. Every retrieved video was POSTED inside that window — treat their ` +
        `recency as established fact. Do not hedge about whether they are ` +
        `current, and do not describe anything here as older than the window.`,
    );
  }
  if (scope.widenedTimeWindow) {
    parts.push(
      `NOTHING in the corpus was posted in ${describeAskTimeWindow(
        scope.widenedTimeWindow,
      )} for this scope, so retrieval WIDENED past the time filter and what ` +
        `follows is from OUTSIDE ${scope.widenedTimeWindow.label}. Open the ` +
        `answer by saying plainly that we have nothing from ` +
        `${scope.widenedTimeWindow.label} yet, then answer from the older ` +
        `items while stating their dates. NEVER present these as ` +
        `${scope.widenedTimeWindow.label}'s videos — that is the single worst ` +
        `outcome for this question.`,
    );
  }
  if (scope.widenedScripts) {
    parts.push(
      `The question asked for scripts, but no retrieved video in this scope ` +
        `has a stored transcript, so retrieval widened to videos without one. ` +
        `Say so in one short clause, then work from the hooks and captions ` +
        `you do have. Do not invent a transcript for a video that has none.`,
    );
  } else if (scope.scriptMode) {
    parts.push(
      `The question asked for SCRIPTS, so each retrieved video below carries ` +
        `its stored transcript. Quote the transcripts as the scripts, ` +
        `attributed to the numbered video they came from. A transcript marked ` +
        `truncated continues past what is shown — do not present it as the ` +
        `complete script or invent an ending for it.`,
    );
  }
  if (scope.formatNicheSource) {
    const niches =
      scope.formatNicheSource.nicheNames.length > 0
        ? scope.formatNicheSource.nicheNames.join(", ")
        : "";
    parts.push(
      niches
        ? `Formats have no direct campaign link, so they were scoped through the ` +
            `"${scope.formatNicheSource.campaignName}" campaign's ATTACHED creators: ` +
            `formats tagged to those creators' niches (${niches}). State the ` +
            `derivation briefly when it matters.`
        : `The "${scope.formatNicheSource.campaignName}" campaign's attached ` +
            `creators carry no niche tags, so formats could not be narrowed to the ` +
            `campaign — the retrieved set is the platform-wide published trending ` +
            `format catalogue. Say so briefly, then answer from it.`,
    );
  }
  if (scope.requestedCount?.clamped) {
    parts.push(
      `The question asked for ${scope.requestedCount.requested} items, but one ` +
        `answer is capped at ${ASK_MAX_REQUESTED_COUNT}, so ` +
        `${scope.requestedCount.resolved} were retrieved. SAY SO plainly in one ` +
        `short clause — "here are the top ${scope.requestedCount.resolved}, ` +
        `which is the most I can pull at once" — and offer to continue from ` +
        `where the list stops. Never present these as all ` +
        `${scope.requestedCount.requested}.`,
    );
  }
  // The DATA is attached to every laddered retrieval (see
  // ./ask-fallback.ts#isReportableAskFallback), but the extra PROSE is only
  // worth prompt budget when the existing notes do not already cover the case:
  // a single-rung total widening past the creator's window is already stated,
  // verbatim and more forcefully, by the `widenedTimeWindow` note above.
  if (
    scope.fallback &&
    (scope.fallback.rungs.length > 1 ||
      scope.fallback.short ||
      scope.fallback.pastCreatorCap > 0)
  ) {
    parts.push(describeAskFallback(scope.fallback));
  }
  if (scope.widenedTokens && scope.widenedTokens.length > 0) {
    parts.push(
      `No corpus items matched the keyword(s) ${scope.widenedTokens
        .map((t) => `"${t}"`)
        .join(", ")} by name or text, so the retrieved set is the TOP of the ` +
        `corpus for this scope instead. Open the answer with one short clause ` +
        `saying nothing specifically matched those words, then answer the ` +
        `question from the retrieved items. Do NOT treat the keyword miss as ` +
        `"no data", and do NOT answer about an unrelated web product or topic ` +
        `that happens to share the name.`,
    );
  }
  if (scope.unmatchedSubjectTokens && scope.unmatchedSubjectTokens.length > 0) {
    const words = scope.unmatchedSubjectTokens
      .map((t) => `"${t}"`)
      .join(", ");
    parts.push(
      `NOTHING WAS FOUND FOR THE SUBJECT OF THIS QUESTION. The word(s) ` +
        `${words} match no niche, no campaign and no creator we hold, so ` +
        `retrieval could not be narrowed to what was asked about at all. Say ` +
        `that plainly and FIRST, in one short sentence: our corpus has no ` +
        `matching items yet — then offer to widen or rephrase the question. ` +
        `Anything listed below is the top of the UNFILTERED corpus, not ` +
        `material about ${words}: do not present it as an answer to the ` +
        `question, do not rank it as though it were, and do not pad the ` +
        `answer with it. A short honest "we don't have this yet" is the ` +
        `correct answer here.`,
    );
  }
  if (scope.videosBelowSimilarityFloor) {
    parts.push(
      `No video in the corpus is a close match for this question — every ` +
        `retrieved video scored BELOW the relevance floor, so what follows is ` +
        `the nearest available material, not videos about what was asked. Open ` +
        `with one short clause saying our corpus has nothing specifically on ` +
        `this yet, then answer from your own knowledge (and the web, if you ` +
        `have it), using the retrieved videos only as loose stylistic context. ` +
        `Do NOT claim these videos are examples of the thing the question ` +
        `named, and do NOT quote their stats as evidence about it.`,
    );
  }
  if (scope.weakMatchTokens && scope.weakMatchTokens.length > 0) {
    parts.push(
      `Only the keyword(s) ${scope.weakMatchTokens
        .map((t) => `"${t}"`)
        .join(", ")} matched anything, and only inside video captions — the ` +
        `rest of the question matched nothing, and the retrieved videos are ` +
        `the highest-VIEWED captions containing that word rather than a ` +
        `targeted match. Say which word the set actually matched on in one ` +
        `short clause, and do not present the items as being about the rest ` +
        `of the question.`,
    );
  }
  parts.push(
    "Every retrieved item comes from a POPULAR (trending) creator — that gate " +
      "is applied in the database query, so the retrieved set IS the complete " +
      "inspiration corpus for this question.",
  );
  return `Scope of this retrieval:\n- ${parts.join("\n- ")}`;
}

/** A resolved campaign scope: the display name plus every id it covers. */
export interface AskCampaignScope {
  /** The campaign name as the user's own row spells it — for the scope note. */
  readonly name: string;
  /**
   * EVERY campaign id the attachment could be recorded against for this name.
   *
   * This is a SET, not a single id, and that is load-bearing. A production
   * probe on 2026-07-29 found all 15 creators attached to "Phrasly" carrying
   * `popularCampaignId` = the **master** campaign
   * (`cmr5dy6bd0001ky04iz1u5wn2`, `isMaster: true`), while the same owner ALSO
   * has a separate non-master campaign row also called "Phrasly" with ZERO
   * attached creators. Resolving to a single row — especially with a
   * `isMaster: false` filter, which is what `GET /api/campaigns` uses for its
   * list UI — would have scoped the retrieval to an empty set and made the
   * agent answer "we have nothing for Phrasly". Every id here belongs to the
   * caller (or is the master their own replica names), so widening to a set
   * never widens tenancy.
   */
  readonly ids: readonly string[];
  /**
   * The normalized word tokens of the matched campaign NAME — the tokens the
   * scope resolution CONSUMED out of the question.
   *
   * Why this exists (owner report, 2026-07-31): the question *"what are the
   * most popular phrasly formats"* resolved "Phrasly" to a campaign, and then
   * the SAME token flowed on into `searchFormats`' keyword predicates as a
   * mandatory `name/description ILIKE '%phrasly%'` filter. No trending format
   * contains the string "phrasly", so retrieval over a 41-format catalogue
   * returned ZERO rows, the ask was flagged `corpusEmpty`, forced onto the
   * web-enabled tier, and the web read "Phrasly" as Phrasly.AI — an unrelated
   * SaaS — producing an essay citing opus.pro and aitoolnet.com while none of
   * our own formats appeared. A token that resolved to a platform entity is a
   * SCOPE, not a keyword: retrieval must drop it from every keyword predicate
   * (see `AskRetrievalFilters.consumedTokens` in ./ask.ts).
   */
  readonly nameTokens: readonly string[];
}

/**
 * Resolve a campaign NAME mentioned in the question to one of the caller's
 * campaigns.
 *
 * The Ask panel posts free text — *"the most popular vids for Phrasly right
 * now"* carries no `campaignId`, which is why the retrieval had no campaign to
 * restrict to and cited a Gambling creator. This recovers the structured filter
 * from the prose.
 *
 * Rules, in order:
 *  1. Longest name first, so "Phrasly Q3" wins over "Phrasly" when both exist
 *     and both appear — the more specific match is the intended one.
 *  2. Whole-token match only, case-insensitive: a campaign named "AI" must not
 *     match the word "said". Multi-word names match across whitespace runs.
 *  3. Names shorter than {@link ASK_NAME_TOKEN_MIN_LENGTH} are skipped
 *     entirely — a 1-3 character campaign name is far more likely to collide
 *     with ordinary English than to be what the user meant, and a wrong
 *     campaign scope is worse than none (none still leaves the popular-creator
 *     gate intact).
 *
 *  4. Every campaign of the caller's sharing the matched name contributes its
 *     id AND its `masterCampaignId` to the returned set — see
 *     {@link AskCampaignScope}`.ids` for the production evidence that the
 *     attachment lives on the master, not the replica the caller owns.
 *
 * @param campaigns candidate campaigns — the CALLER'S OWN only, masters
 *   included. This function never widens visibility; passing a campaign the
 *   user cannot see would leak its name through the answer's scope note.
 */
/**
 * Normalise a name or a question to the same comparable shape: lowercase, all
 * punctuation the two forms disagree about collapsed to single spaces.
 * Apostrophes and hyphens survive because they are part of real names
 * ("Chloe's", "Day-in-the-life"), not separators.
 */
function normaliseForNameMatch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Find the named row a question mentions: longest name first, whole-token
 * match only, names shorter than {@link ASK_NAME_TOKEN_MIN_LENGTH} skipped.
 *
 * Shared by {@link matchAskCampaign} and {@link matchAskNiche} because those
 * three rules are the SAME rules for the same reasons, and the one that
 * matters most is the length floor: a two-letter name ("AI") matching the word
 * "said" would silently scope a whole retrieval to the wrong thing, and a
 * wrong scope is worse than no scope — no scope still leaves the
 * popular-creator gate intact. Duplicating that floor in two functions is how
 * it eventually gets loosened in one of them.
 */
function matchNamedRow<T extends { name: string }>(
  question: string,
  rows: readonly T[],
): T | null {
  const haystack = ` ${normaliseForNameMatch(question)} `;
  const ranked = [...rows].sort((a, b) => b.name.length - a.name.length);
  for (const row of ranked) {
    const needle = normaliseForNameMatch(row.name);
    if (needle.length < ASK_NAME_TOKEN_MIN_LENGTH) continue;
    if (haystack.includes(` ${needle} `)) return row;
  }
  return null;
}

/**
 * A niche named in the prose — *"pull 5 trending hooks from my finance
 * niche"*.
 *
 * ⚠️ Until this existed, niche scope reached retrieval ONLY as an explicit
 * `nicheId` posted by the inspiration page's own filter UI. A creator typing
 * the niche name at the agent got no niche filter at all, silently — the
 * answer came back scoped to their whole corpus and looked perfectly
 * plausible. Campaigns have been recovered from prose since 2026-07-29
 * ({@link matchAskCampaign}); niches were the same gap, unnoticed because
 * nothing about the answer says which scope was applied.
 *
 * `Niche.name` is globally unique and admin-authored — the table is not
 * per-user — so unlike campaigns there is no same-name group to collect and no
 * tenancy question to answer: one name is one row.
 *
 * The matched name's tokens are returned for the same reason
 * {@link AskCampaignScope.nameTokens} exists: a token that resolved to a
 * platform entity is a SCOPE, not a keyword, and must be dropped from every
 * keyword predicate before it zeroes the retrieval it was meant to narrow.
 */
export function matchAskNiche<T extends { id: string; name: string }>(
  question: string,
  niches: readonly T[],
): { id: string; name: string; nameTokens: string[] } | null {
  const found = matchNamedRow(question, niches);
  if (!found) return null;
  return {
    id: found.id,
    name: found.name,
    nameTokens: campaignNameTokens(found.name),
  };
}

export function matchAskCampaign<
  T extends { id: string; name: string; masterCampaignId?: string | null },
>(question: string, campaigns: readonly T[]): AskCampaignScope | null {
  const c = matchNamedRow(question, campaigns);
  if (c) {
    const needle = normaliseForNameMatch(c.name);
    // Collect the whole same-named group: the caller may own both a master and
    // a replica called "Phrasly", and only one of them carries the attachment.
    const ids = new Set<string>();
    for (const sibling of campaigns) {
      if (normaliseForNameMatch(sibling.name) !== needle) continue;
      ids.add(sibling.id);
      if (sibling.masterCampaignId) ids.add(sibling.masterCampaignId);
    }
    return {
      name: c.name,
      ids: Array.from(ids),
      nameTokens: campaignNameTokens(c.name),
    };
  }
  return null;
}

/** A resolved niche scope: the row's own id and name, plus its tokens. */
export interface AskNicheScope {
  readonly id: string;
  /** The niche name as the row spells it — for the prompt's scope note. */
  readonly name: string;
  /**
   * The normalized tokens of the matched niche NAME, CONSUMED out of the
   * question for exactly the reason {@link AskCampaignScope.nameTokens}
   * documents: a token that resolved to a platform entity is a SCOPE, not a
   * keyword. Leaving "tool" in would re-enter retrieval as a mandatory
   * `caption ILIKE '%tool%'` predicate and zero out the very niche the scope
   * just selected.
   */
  readonly nameTokens: readonly string[];
}

/**
 * Resolve a NICHE named in the question to one of the real `Niche` rows.
 *
 * Owner report 2026-08-16: *"Find the top 10 viral videos in Ai tool from this
 * week"* returned a college video, a coding video, a gym video and a study
 * video — nothing about AI tools. `nicheId` arrived ONLY from the client's
 * dropdown, nothing parsed the niche out of the typed words, so "in Ai tool"
 * was silently dropped and the search ran across the whole corpus. This
 * recovers the structured filter from the prose, exactly as
 * {@link matchAskCampaign} already does for campaigns.
 *
 * Rules, in order:
 *  1. Longest name first, so "Social Media" wins over a hypothetical "Social".
 *  2. Whole-PHRASE match on singularized tokens, case-insensitive — so the
 *     row "Ai tool" matches "Ai tool", "ai tools" and "AI Tools" alike. This
 *     is the tolerance the owner's wording needed.
 *  3. Names shorter than {@link ASK_TOKEN_MIN_LENGTH} are skipped. The floor
 *     is looser than `matchAskCampaign`'s deliberately: campaign names are
 *     user-authored free text substring-matched against handles, while niches
 *     are a small curated global list matched WHOLE-TOKEN with boundaries, so
 *     "UGC" is safe where a 3-character campaign name would not be.
 *
 * @param niches the `Niche` table. Global and non-tenant — unlike campaigns
 *   there is nothing here that could leak another user's data.
 */
export function matchAskNiche<T extends { id: string; name: string }>(
  question: string,
  niches: readonly T[],
): AskNicheScope | null {
  const phrase = (s: string) =>
    ` ${campaignNameTokens(s).map(singularizeNicheToken).join(" ")} `;
  const haystack = phrase(question);
  const ranked = [...niches].sort((a, b) => b.name.length - a.name.length);
  for (const n of ranked) {
    const tokens = campaignNameTokens(n.name);
    if (tokens.join("").length < ASK_TOKEN_MIN_LENGTH) continue;
    if (!haystack.includes(phrase(n.name))) continue;
    return { id: n.id, name: n.name, nameTokens: tokens };
  }
  return null;
}

/**
 * Fold a trailing plural "s" so "tools" and "tool" are the same word.
 *
 * ponytail: naive suffix strip, not a stemmer. It is only ever applied to
 * both sides of the SAME comparison, so the worst case is a niche that fails
 * to match an irregular plural ("people"), never a wrong niche. Upgrade path
 * if a real niche name needs it: a two-entry irregular map, not a dependency.
 */
function singularizeNicheToken(token: string): string {
  return token.length > 3 && token.endsWith("s") && !token.endsWith("ss")
    ? token.slice(0, -1)
    : token;
}

/**
 * The normalized word tokens of a campaign name — the tokens scope resolution
 * CONSUMES so they never re-enter keyword retrieval as mandatory ILIKE
 * predicates (see {@link AskCampaignScope.nameTokens} for the production
 * failure this prevents). Exported so the route's explicit-`campaignId` branch
 * builds the same token set the free-text match does.
 */
export function campaignNameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

// ═══════════════════════════════════════════════════════════════════════════
// FILTER EXTRACTION — free text → `findScripts` filters (./ask-scripts.ts)
// ═══════════════════════════════════════════════════════════════════════════
//
// Three parsers, and deliberately only three. TIME is NOT here: it is already
// parsed by ./ask-time.ts#parseAskTimeWindow, and a second time parser is the
// exact drift this file's header warns about. NICHE and CAMPAIGN are not here
// either — `matchAskCampaign` above and the route's `nicheId` already resolve
// them. FORMAT tokens are not here for the same reason: they are consumed by
// `classifyAskEntityIntent`'s FORMAT_INTENT_TOKENS (and, for the hook/script
// distinction, by `AskIntent.aspect`), and `FindScriptsFilters` has no format
// field to feed anyway.

/**
 * Creator handles named in a question — the `creatorHandles` filter.
 *
 * Two shapes, both unambiguous:
 *   `@lj_tradez`  an explicit at-mention
 *   `lj_tradez`   a bare token carrying an UNDERSCORE
 *
 * ponytail: underscore-bearing bare tokens only. A bare single-word handle
 * ("show me hormozi's scripts") is NOT recovered, because every English word
 * is also a candidate at that point and `findScripts` turns a handle into a
 * mandatory `username IN (…)` predicate — a wrong handle returns zero rows,
 * which is worse than no handle filter at all. Upgrade path if it matters:
 * resolve candidate tokens against `PublicCreator.username` in the route
 * (a DB read, so it cannot live in this pure module) rather than guessing here.
 *
 * Returned RAW, in question order, deduped case-insensitively. Canonical form
 * is `findScripts`' job — it runs `canonicalHandleList` over whatever it gets,
 * so folding here would just be a second copy of that rule.
 */
export const MAX_ASK_FILTER_HANDLES = 5;

const ASK_HANDLE_PATTERN =
  /@([a-z0-9._]{2,30})|\b([a-z0-9]+(?:_[a-z0-9]+)+)\b/gi;

export function extractAskCreatorHandles(question: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of question.matchAll(ASK_HANDLE_PATTERN)) {
    const raw = (m[1] ?? m[2] ?? "").replace(/[.]+$/, "");
    if (raw.length < 2) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
    if (out.length >= MAX_ASK_FILTER_HANDLES) break;
  }
  return out;
}

/** Platform words → the `platform` filter. Same union as `SearchFilters`. */
const PLATFORM_BY_TOKEN: ReadonlyMap<string, "INSTAGRAM" | "TIKTOK" | "YOUTUBE"> =
  new Map([
    ["tiktok", "TIKTOK"],
    ["tiktoks", "TIKTOK"],
    ["instagram", "INSTAGRAM"],
    ["insta", "INSTAGRAM"],
    ["ig", "INSTAGRAM"],
    ["youtube", "YOUTUBE"],
    ["yt", "YOUTUBE"],
  ]);

/**
 * The single platform a question narrows to, or undefined.
 *
 * Undefined when the question names NONE **or more than one** — "compare my
 * tiktok and instagram scripts" is a request for both, and narrowing it to
 * whichever appeared first would silently answer a different question.
 * "reels"/"shorts" are deliberately absent: both are already VIDEO entity
 * nouns (see VIDEO_INTENT_TOKENS / ASK_STOP_WORDS), and creators use them as
 * generic words for short-form video far more often than as a platform.
 */
export function extractAskPlatform(
  question: string,
): "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | undefined {
  const found = new Set<"INSTAGRAM" | "TIKTOK" | "YOUTUBE">();
  for (const t of rawTokens(question)) {
    const p = PLATFORM_BY_TOKEN.get(t);
    if (p) found.add(p);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/**
 * Units that make a nearby number a DURATION, not a count — "the last 7 days"
 * must never become `limit: 7`. ./ask-time.ts owns that number; this parser
 * only has to decline it.
 */
const ASK_DURATION_UNIT =
  /^(?:d|h|w|m|mo|yr|yrs|hour|hours|min|mins|minute|minutes|day|days|week|weeks|month|months|year|years)$/;

/** Words that introduce a time span rather than a quantity. */
const ASK_DURATION_LEAD = /^(?:last|past|next|previous|within|since|over|ago)$/;

/**
 * The row count a question asked for — the `limit` filter. Undefined when the
 * question named no number, which leaves `findScripts` on its own default.
 *
 * NOT clamped here: `findScripts` already honours an over-large request out
 * loud (`appliedLimit < requestedLimit` in `AskScriptOutcome`), and clamping
 * here would destroy the very number that reporting depends on.
 */
export function extractAskQuantity(question: string): number | undefined {
  const words = rawTokens(question);
  for (let i = 0; i < words.length; i++) {
    if (!/^\d{1,3}$/.test(words[i]!)) continue;
    if (ASK_DURATION_UNIT.test(words[i + 1] ?? "")) continue;
    if (ASK_DURATION_LEAD.test(words[i - 1] ?? "")) continue;
    const n = Number(words[i]);
    if (n >= 1) return n;
  }
  return undefined;
}

// ═══════════════════════════════════════════════════════════════════════════
// PROPOSAL MARKER — how a stored proposal id reaches the browser
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The agent's answer is a single `TrendAskQuery.answer` TEXT column, and that
 * column is the ONLY channel the worker has to the panel: the poll route
 * (`GET /api/inspiration/ask/[id]`) serves `{question, status, answer,
 * citations}` and there is no column, and no field on that response, for a
 * proposal id. So when the agent proposes planner rows, the worker appends
 * this marker to the answer text and the card strips it back off.
 *
 * It lives in THIS module because this module is pure — no Prisma, no network
 * — which is what lets a client component import it (the same reason
 * `classifyRippleAgentRoute` reuses `classifyAskEntityIntent` from here). The
 * store itself, `lib/inspiration/ask-proposal.ts`, imports Redis and can never
 * be reached from a browser bundle.
 *
 * ⚠️ The marker is an ID, never a list. Everything the card renders comes back
 * from `GET /api/inspiration/ask/proposal/[id]`, server-side, which is the
 * whole point of the store being server-held (see that module's docblock).
 */
const ASK_PROPOSAL_MARKER_RE = /\n*\[\[ripple-proposal:([0-9a-fA-F-]{36})\]\]\s*$/;

/** Render the marker the worker appends to an answer that carries a proposal. */
export function formatAskProposalMarker(proposalId: string): string {
  return `\n\n[[ripple-proposal:${proposalId}]]`;
}

/**
 * Split an answer into its display text and the proposal id, if any.
 *
 * Always returns the text with the marker removed — a client that ignores
 * `proposalId` still renders clean prose, so an older panel against a newer
 * worker degrades to "no confirm card" rather than to a visible token.
 */
export function extractAskProposalMarker(answer: string | null | undefined): {
  text: string;
  proposalId: string | null;
} {
  if (!answer) return { text: answer ?? "", proposalId: null };
  const m = ASK_PROPOSAL_MARKER_RE.exec(answer);
  if (!m) return { text: answer, proposalId: null };
  return {
    text: answer.slice(0, m.index).trimEnd(),
    proposalId: m[1]!.toLowerCase(),
  };
}

/**
 * Whether the question is one our OWN tables answer authoritatively — a
 * popularity/ranking or plain stats lookup over videos, creators, or formats.
 *
 * This is the gate that stops the web-tool grant from hijacking a corpus
 * question (owner report: the agent recommended viewlify.app and totalviews.co
 * for view counts it had literally just been handed). "Right now" in *"the
 * most popular vids for Phrasly right now"* is a scope word, not a research
 * request — see `classifyAskModelTier` in ./ask.ts.
 */
export function isCorpusAnswerableAsk(question: string): boolean {
  const intent = classifyAskEntityIntent(question);
  // An ask that never NAMES an entity type is not something we can promise our
  // tables answer. "What's popular today?" could mean anything, so it keeps the
  // pre-existing web-tier behaviour; only a question that explicitly asks about
  // videos, creators, or formats earns the corpus guarantee. This narrowness is
  // deliberate — the gate exists to stop the web grant hijacking a query we KNOW
  // we can answer, not to switch the web off across the board.
  if (intent.ambiguous) return false;
  if (intent.popularityRanked) return true;
  return /\b(view|views|like|likes|follower|followers|stat|stats|statistics|engagement|how many)\b/i.test(
    question,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// PROPOSAL MARKER — how a stored proposal id reaches the browser
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The agent's answer is a single `TrendAskQuery.answer` TEXT column, and that
 * column is the ONLY channel the worker has to the panel: the poll route
 * (`GET /api/inspiration/ask/[id]`) serves `{question, status, answer,
 * citations}` and there is no column, and no field on that response, for a
 * proposal id. So when the agent proposes planner rows, the worker appends
 * this marker to the answer text and the panel strips it back off.
 *
 * It lives in THIS module because this module is PURE — no Prisma, no network
 * — which is what lets a client component import it (the same reason
 * `classifyRippleAgentRoute` reuses `classifyAskEntityIntent` from here). The
 * store itself, `lib/inspiration/ask-proposal.ts`, imports Redis and can never
 * be reached from a browser bundle.
 *
 * ⚠️ THE MARKER IS AN ID, NEVER A LIST. Everything the card renders comes back
 * from `GET /api/inspiration/ask/proposal/[id]`, server-side. A client that
 * carried the list would be a client that could change the list.
 */
const ASK_PROPOSAL_MARKER_RE = /\n*\[\[ripple-proposal:([0-9a-fA-F-]{36})\]\]\s*$/;

/** Render the marker the worker appends to an answer that carries a proposal. */
export function formatAskProposalMarker(proposalId: string): string {
  return `\n\n[[ripple-proposal:${proposalId}]]`;
}

/**
 * Split an answer into its display text and the proposal id, if any.
 *
 * ALWAYS returns the text with the marker removed — a client that ignores
 * `proposalId` still renders clean prose, so an older panel against a newer
 * worker degrades to "no confirm card" rather than to a visible token on
 * screen.
 */
export function extractAskProposalMarker(answer: string | null | undefined): {
  text: string;
  proposalId: string | null;
} {
  if (!answer) return { text: answer ?? "", proposalId: null };
  const m = ASK_PROPOSAL_MARKER_RE.exec(answer);
  if (!m) return { text: answer, proposalId: null };
  return {
    text: answer.slice(0, m.index).trimEnd(),
    proposalId: m[1]!.toLowerCase(),
  };
}

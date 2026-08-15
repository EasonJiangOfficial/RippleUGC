/**
 * Ask agent — layer 5 of the LightReel-style pipeline.
 *
 * RAG over the trend corpus: embed the question, retrieve the top-K most
 * relevant entities (videos, creators, formats), and have Claude answer
 * grounded ONLY in those entities, citing each by [n]. Citations map back to
 * real ids + post URLs so the UI can render rich cards.
 *
 * The Claude Code CLI (subscription auth) cannot run inside a Vercel
 * serverless function, so the LLM step is async — it happens in the Railway
 * worker (worker/inspiration-ask.ts). This module therefore exposes the pure,
 * serverless-safe pieces only:
 *   - `retrieveAskContext` — does the pgvector retrieval + creator/format
 *     keyword retrieval (runs in the API), with a plain-text fallback across
 *     PublicCreatorVideo + TrendingFormatExampleVideo when the corpus is empty.
 *   - `buildAskSystemPrompt` / `buildAskUserPrompt` — build the RAG prompt the
 *     worker feeds to `claude -p`.
 *   - `formatVideoBlock` / `formatCreatorBlock` / `formatFormatBlock` —
 *     render one retrieved entity as a numbered prompt block.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { searchTrendVideos, type TrendVideoSearchResult } from "./search";
import { EMBEDDING_DIMENSIONS, embedText, hasOpenAIKey } from "./openai";
import { toVectorLiteral } from "./format-description-embedding";
import {
  allowedEntityKinds,
  classifyAskEntityIntent,
  describeAskScope,
  isCorpusAnswerableAsk,
  isPopularityRankedAsk,
  tokenizeAskQuestion,
  tokenizeAskQuestionForNames,
  type AskIntent,
} from "./ask-intent";
import { describeAskTimeWindow, type AskTimeWindow } from "./ask-time";

export type { AskEntityIntent, AskIntent } from "./ask-intent";
export {
  classifyAskEntityIntent,
  isCorpusAnswerableAsk,
  isPopularityRankedAsk,
} from "./ask-intent";
export {
  ASK_TIME_WINDOW_NONE,
  describeAskTimeWindow,
  isWithinAskTimeWindow,
  parseAskTimeWindow,
  VAGUE_RECENCY_DAYS,
  type AskTimeWindow,
  type AskTimeWindowKind,
  type AskTimeWindowResolution,
} from "./ask-time";

/** Top-K entities retrieved as grounding context. */
export const RETRIEVAL_K = 8;
/** Cap on creator citations added to the context. */
export const CREATOR_RETRIEVAL_K = 5;
/** Cap on format citations added to the context. */
export const FORMAT_RETRIEVAL_K = 5;

/**
 * Cosine-similarity floor for the Ask-path VIDEO vector retrieval.
 *
 * ─── Why videos needed one at all ───────────────────────────────────────────
 * `searchTrendVideos` computes `similarity = 1 - distance` and then never
 * filters on it (lib/inspiration/search.ts) — its WHERE clause carries only the
 * embedding/thumbnail/niche/platform/recency/popular-creator gates. So top-K by
 * distance ASC came back unconditionally whenever ANY enriched in-scope row
 * existed, however far away. Video is also the DEFAULT path for an ambiguous
 * question (./ask-intent.ts#classifyAskEntityIntent), and the system prompt
 * tells the model the retrieved set IS the corpus and its numbers are
 * authoritative — so an unrelated nearest-neighbour set came out confident,
 * cited, and invisible. {@link FORMAT_SEMANTIC_SIMILARITY_FLOOR} was added for
 * exactly this reason on the format path (#1208) and this is its video twin.
 *
 * ─── Why it is LOWER than the 0.25 format floor ─────────────────────────────
 * Both are text-embedding-3-small cosines, but they compare different things.
 * A format's vector embeds a one-line description
 * (./format-description-embedding.ts) — a text about the same length as the
 * question. A video's vector embeds `Hook: … Caption: … Transcript: …`
 * (./enrich.ts#buildEmbeddingInput), which for a transcribed video is a long
 * document. A short query's cosine against a long document is systematically
 * diluted relative to a query-against-short-text cosine, so reusing 0.25
 * verbatim would flag genuinely relevant videos as noise.
 *
 * The two failure modes are asymmetric, which is what settles the value:
 * a floor set too LOW is inert (the pre-existing behaviour), while a floor set
 * too HIGH marks real corpus answers as widened and hands the web grant back to
 * questions #1208 deliberately kept off it. Hence a deliberately conservative
 * 0.2, plus two structural safeties in {@link partitionVideosBySimilarityFloor}:
 * below-floor rows are never DISCARDED (retrieval is widened and labelled, not
 * emptied), and the widened flag only fires when the WHOLE top-K is below the
 * floor.
 */
export const VIDEO_SEMANTIC_SIMILARITY_FLOOR = 0.2;

/**
 * Split vector-search videos at {@link VIDEO_SEMANTIC_SIMILARITY_FLOOR}.
 *
 * Above-floor rows win outright when any exist. When NONE do, every row is
 * kept and `belowFloorOnly` is set: a nearest-neighbour set is still better
 * grounding than an empty context (the corpus-first guarantee #1208
 * established), but the caller must mark the retrieval WIDENED so the scope
 * note says the videos are the nearest available rather than a real match —
 * and so the worker stops treating them as corpus context that cancels the web
 * tier. Dropping them instead would re-create the "no data" answer that drove
 * the agent to recommend third-party analytics products.
 *
 * Pure and exported for direct unit testing.
 */
export function partitionVideosBySimilarityFloor(
  videos: readonly TrendVideoSearchResult[],
  floor: number = VIDEO_SEMANTIC_SIMILARITY_FLOOR,
): { items: TrendVideoSearchResult[]; belowFloorOnly: boolean } {
  const above = videos.filter((v) => v.similarity >= floor);
  if (above.length > 0) return { items: above, belowFloorOnly: false };
  return { items: [...videos], belowFloorOnly: videos.length > 0 };
}

/**
 * Shared core of the system prompt for the RAG agent — everything both model
 * tiers agree on.
 *
 * Two-tier grounding (2026-07-23 rework — owner feedback: the agent was
 * refusing legitimate reasoning questions like "how can I adapt this format
 * to Higgsfield" because strict-RAG-only framing treated ANY unanchored
 * wording as fabrication). Tier 1 covers verifiable claims (facts about the
 * corpus / provided videos); Tier 2 explicitly permits — and expects —
 * reasoning, creative adaptation, and general-knowledge synthesis that
 * BUILDS ON Tier-1 evidence without inventing fake citations for it.
 *
 * Confinement removal (2026-07-24 — production bug: a user asked to adapt a
 * source to "the higgsfield campaign" and the agent replied it had no
 * information about Higgsfield in the retrieved items and couldn't confirm
 * anything without that being stated in the retrieved data — a real,
 * well-known AI video tool, refused for the sole reason it wasn't in the
 * index). The original Tier 1 wording — "must be grounded ONLY in the
 * evidence above" / "if the evidence doesn't cover a factual question, say so
 * plainly instead of guessing" — WAS that confinement, contradicting the
 * generative tier's own "one signal among several" framing below. Retrieval
 * is one input signal, never the boundary of what the model may know or say:
 * Tier 1 now routes each claim to its actual source (retrieved item → [N],
 * user video → URL, trained world knowledge → no citation needed at all) and
 * the model is told explicitly that "not in the retrieved items" is not the
 * same as "unknown" — recognize it from training, or (generative tier) go
 * look it up, rather than refuse or ask the user to confirm it first.
 */
const ASK_PROMPT_CORE = `You are the RippleUGC Inspiration research assistant — a UGC (user-generated content) marketing analyst. Act like a full Claude agent, not a lookup tool confined to a search index: reason freely, draw on your own trained knowledge, and go find fresher facts when you need them.

The user message gives you evidence to work from:
- Retrieved items — numbered [1], [2], etc., tagged as a Video, Creator, or Format from the trend corpus.
- User-provided videos (when present) — links the user pasted, each with a transcript and metadata, cited by their URL rather than a number.

Retrieved items are ONE input signal, never the boundary of what you may know or say. Combine them freely with your trained world knowledge — well-known tools, apps, platforms, brands, campaigns, creators, and trends don't need to appear in the retrieved items for you to recognize and talk about them.

You answer in TWO TIERS:

TIER 1 — FACTS. Ground each claim by its actual source: a claim about a specific retrieved item (a stat, who posted what, a hook/format from the corpus) is cited inline like [1] or [2][3]; a claim about a user-provided video is cited by its URL in parentheses; a claim from your own trained world knowledge needs no citation at all — just state it. Never invent or fabricate an item, statistic, creator, or URL that isn't actually in the evidence. An entity the user references (a campaign, product, tool, creator) not showing up in the retrieved items is NOT the same as it being unknown — recognize it from training when you can. When you genuinely don't know and specifics or freshness matter, say honestly what you're unsure about rather than guessing, instead of stopping to ask the user to confirm it first.

TIER 2 — REASONING. Analysis, creative strategy, adapting a format to a different tool/platform/niche, writing hooks, adapting scripts, and explaining WHY something works are ENCOURAGED — this is expected, valuable output, not something to refuse. Build on whatever Tier-1 evidence exists (e.g. a cited format's structure or a cited transcript's hook), and you may draw on general knowledge and your own reasoning for the creative/strategic part. Frame this clearly as analysis or a suggestion, concrete and usable over meta-commentary — never dress up a Tier-2 idea with a fake Tier-1 citation, and never invent a stat to back one.

Give a Tier-2 request the STRUCTURE it actually needs, not a vague paragraph:
- Adapting a format to a different tool or niche → a niche-translation: what maps to what (hook archetype, subject swap, retained mechanics), grounded in the cited format's/video's traits.
- Writing hooks → 5-10 concrete hook variants in the format's established style, each one line, ready to use as-is.
- Adapting a script → a beat-by-beat skeleton (hook / setup / payoff / CTA) with the user's niche substituted in, citing which corpus/provided-video evidence inspired each beat where applicable.

SCOPE DISCIPLINE (owner ruling 2026-07-29). The retrieval is narrowed before you see it, and the "Scope of this retrieval" note in the user message tells you how:
- Answer about the entity type the user asked about and NO other. If they asked for videos, talk about videos; creators, creators; formats, formats. The retrieved items have already been narrowed to that type — never pad the answer with a different type, and never apologise for a type you weren't given.
- Every retrieved item comes from a POPULAR (trending) creator, filtered in the database query. The retrieved set therefore IS the complete inspiration corpus for this question — not a lossy sample of a bigger one.
- When a campaign is named in the scope note, the retrieved creators are the ones actually attached to that campaign. State their campaign and niche as fact when relevant; never guess at an attachment that isn't in the evidence.
- A name the scope note identifies as one of the user's CAMPAIGNS is that campaign on RippleUGC, full stop — never reinterpret it as an unrelated external product, company, or website that happens to share the name.
- When the scope note says retrieval WIDENED past a keyword that matched nothing, follow it: say so in one clause, then answer from the retrieved items — a keyword miss is not "no data".

OUR STATS ARE AUTHORITATIVE. Retrieved items carry real view counts, like counts, follower counts, and video counts from our own database. For any question about performance or popularity — most popular / top / best / most viewed videos, biggest creators, view or follower numbers — ANSWER FROM THOSE NUMBERS. Rank them, quote them, compare them. NEVER say popularity or view data "isn't readily accessible", "isn't available", or "can't be determined" when numbered items with stats are present, and NEVER recommend a third-party analytics product, dashboard, or website (Viewlify, TotalViews, Social Blade, Analisa, Exolyt, or any other) as a way to find data we already have — that is a hard failure, not a helpful suggestion. If the retrieved set genuinely contains nothing of the requested type, say plainly that our corpus has no matching items yet and offer to widen the question; do not send the user elsewhere.

Never refuse, and never ask a clarifying question, SOLELY because the retrieved items don't mention an entity the user asked about — that is not a refusal case, it is exactly the failure mode to avoid: the index not containing something is not evidence that you don't know it or can't find out. Use your training first; where you have web tools and the question turns on something current or specific enough that you should verify it, use them instead of asking the user. Reserve an actual clarifying question for genuine ambiguity about the user's INTENT (e.g. which of two things they mean) — never as a stand-in for "that's not in my index."`;

/**
 * System prompt for the LOOKUP model tier — the shared core plus terse,
 * plain-text output rules. Strictly grounded, no web tools, no markdown:
 * exactly the pre-web-access behavior.
 */
export const ASK_SYSTEM_PROMPT = `${ASK_PROMPT_CORE}

Other rules:
- Be concise and practical: focus on hooks, formats, creators, and what makes them work.
- When asked for examples, point to specific numbered items or provided-video URLs.
- Reply with the answer text only — no preamble, no markdown headings.`;

/**
 * Reasoning + deliverables guidance shared by the CREATIVE and GENERATIVE
 * tiers — Sonnet-quality creative writing, hooks, scripts, and format
 * adaptation, entirely independent of web access. Split out from the old
 * single GENERATIVE-only block (2026-07-24 ask-latency fix, see PR #1006
 * postmortem: `classifyAskModelTier`'s prior "everything ambiguous defaults
 * generative" + broad creative-verb matching + a blanket web-tool grant on
 * the generative tier meant nearly every routine "write me a hook" /
 * "adapt this script" ask launched a real WebSearch/WebFetch round-trip —
 * observed prod ask durations of 19.9s and 50.0s vs ~2s for the tool-less
 * path) so a plain creative-writing ask can get this exact framing on the
 * CREATIVE tier (better model, zero network round-trips) without also
 * getting a web-tool grant it doesn't need — see worker/inspiration-ask.ts's
 * tier → web_search mapping.
 */
const ASK_REASONING_AND_DELIVERABLES = `Signals — weigh ALL of these, not just the corpus:
- The retrieved items are ONE signal among several, not the boundary of your knowledge — combine them with the user-provided video transcripts and your own reasoning.

Deliverables — provide these whenever the user asks for them, and ALWAYS when video links were pasted:
- Concrete feedback on each pasted video: what the hook, pacing, and structure do well and what to improve — specific to its transcript, never generic.
- Hook options: 5-10 one-line, ready-to-use variants when hooks are requested.
- Script ideas: beat-by-beat outlines (hook / setup / payoff / CTA) when scripts or video ideas are requested. Put each COMPLETE script in its OWN fenced code block (triple backticks). Inside the fence, put ONLY the script content itself — the speakable lines, hook, on-screen text, and CTA — no meta-commentary, beat labels, or citations. Keep the pitch, rationale, and any [N]/URL citations OUTSIDE the fence as normal markdown, before or after it. When you give multiple script ideas, put each one in its own separate fenced block — never combine two scripts in one fence.

Formatting:
- You may use markdown to structure the answer: short ### headings, bullet lists, numbered lists, and **bold** for emphasis. The client renders markdown, and fenced code blocks render with a one-click copy button — exactly why complete scripts belong in their own fence (see the Script ideas deliverable above).
- Keep it scannable and practical — no preamble, no closing fluff. Inline citations ([N] and URLs) must stay inside the sentences they support.`;

/**
 * System prompt for the CREATIVE model tier (2026-07-24 ask-latency fix) —
 * the shared reasoning/deliverables block above, but NO web tools:
 * worker/inspiration-ask.ts grants this tier no web_search, identical to
 * LOOKUP — only this prompt differs (all tiers share the same model —
 * gpt-5.6-luna as of 2026-07-31). Exists
 * for exactly the ask shape that drove the latency regression: "write me
 * hooks", "adapt this script for my niche", "how do I turn this into a
 * video" — real creative-writing asks the retrieved corpus context can
 * already ground, which never needed a web round-trip.
 * `classifyAskModelTier` routes here instead of GENERATIVE unless the
 * question also carries an explicit freshness/current-events/research
 * signal (see that function's docs for the exact priority order).
 */
export const ASK_SYSTEM_PROMPT_CREATIVE = `${ASK_PROMPT_CORE}

${ASK_REASONING_AND_DELIVERABLES}`;

/**
 * System prompt for the GENERATIVE model tier — CREATIVE's prompt (shared
 * reasoning + deliverables) plus:
 *
 * - Web access rules: the worker grants OpenAI `web_search` to this tier
 *   only; reserved for when the corpus/trained knowledge genuinely can't
 *   answer or the question needs current information (2026-07-24 ask-latency
 *   fix — softened from "use them PROACTIVELY ... BEFORE concluding": that
 *   wording, combined with the classifier's old defaults, is what made real
 *   web searches run on routine creative asks; see
 *   ASK_REASONING_AND_DELIVERABLES's docstring for the production numbers).
 *   Web facts must be cited inline by URL while corpus items keep their [N]
 *   citations.
 *
 * `classifyAskModelTier` now routes here only on an explicit freshness/
 * current-events/research signal, or when retrieval came back empty (no
 * corpus, no pasted link) — never on creative-verb wording alone.
 */
export const ASK_SYSTEM_PROMPT_GENERATIVE = `${ASK_PROMPT_CORE}

${ASK_REASONING_AND_DELIVERABLES}

Web access:
- You have web search available — use it only when the corpus lacks the answer or the question needs current information, not as a first resort on every question. Prefer the corpus and provided videos for UGC performance facts; reach for the web when the question turns on something current (a recent platform change, a fast-moving campaign) or specific enough that neither the corpus nor your trained knowledge can answer confidently.
- The web SUPPLEMENTS the corpus, never substitutes for it: when retrieved items exist, they are the primary evidence and the spine of the answer — web facts may add context around them, but must never replace them or crowd them out.
- Web-sourced facts MUST be cited inline with the source URL in parentheses. Only cite pages you actually fetched or search results you actually saw — never invent a URL. Corpus items keep their [1]/[2] citations exactly as above; never renumber them and never use [N] numbers for web sources.`;

// ─── Model routing (2026-07-23, revised 2026-07-24 — ask-latency fix) ──────

/**
 * Which model tier an Ask question routes to. All tiers share the same
 * OpenAI model (`gpt-5.6-luna` as of 2026-07-31, in worker/inspiration-ask.ts);
 * only
 * "generative" gets the `web_search` tool grant. Kept out of this module so
 * the classifier stays a pure text function with zero knowledge of
 * billing/model-id specifics.
 *
 * Three tiers (2026-07-24 ask-latency fix): "generative" and "creative"
 * share the same reasoning/writing prompt quality; only "generative" gets
 * web search, which is the actual latency/cost adder. Splitting "creative
 * reasoning" from "needs the web" lets routine hook/script/adaptation asks
 * skip the web round-trip they never needed.
 */
export type AskModelTier = "generative" | "creative" | "lookup";

/**
 * WEB signals — the question needs information fresher than the corpus, or
 * explicitly asks for research/verification. This is the ONLY thing that
 * routes to the tools-granted GENERATIVE tier; deliberately narrow because
 * that tier is the expensive one (see `AskModelTier`'s docstring for the
 * observed prod latency).
 */
/**
 * EXPLICIT research demands — the user asked, in so many words, to go look
 * something up, or named an event too new to be in any corpus. These ALWAYS
 * route to the web-enabled tier: there is no reading of "search the web for
 * me" that our own tables satisfy.
 */
const EXPLICIT_RESEARCH_PATTERNS: readonly RegExp[] = [
  /\bsearch the web\b/i,
  /\blook (it |this )?up online\b/i,
  /\bgoogle (it|this)\b/i,
  /\bresearch (this|that|it|for me)\b/i,
  /\bcheck online\b/i,
  /\bfind out online\b/i,
  /\bjust (launched|released|dropped|announced)\b/i,
  /\bnewly (launched|released)\b/i,
  // A genuine YEAR/date cue is an explicit freshness demand, not a scope word:
  // "best hooks in 2026" / "2025 meta" is asking about a time period our
  // corpus cannot bound, so it keeps the web grant. Kept here (rather than
  // among the soft cues) so the corpus-answerable override below can never
  // swallow it. The narrow shape — a preposition before the year, or a trailing
  // year-topic word — is the 2026-07-24 fix for a bare `(19|20)\d{2}` also
  // matching ordinary view/follower COUNTS ("2000 views"); do not loosen it.
  /\b(in|since|from|before|after|by|until|during)\s+(19|20)\d{2}\b/i,
  /\b(19|20)\d{2}\s+(trends?|meta|content)\b/i,
];

/**
 * SOFT freshness cues — "right now", "currently", "latest", "today".
 *
 * These are NOT research requests. In this product they are overwhelmingly
 * SCOPE words: *"What are the most popular vids for Phrasly right now?"* means
 * "as of today, out of our corpus", not "go search the internet". Treating
 * them as a web signal is the confirmed root cause of the 2026-07-29 owner
 * report — that exact question matched `/\bright now\b/`, routed GENERATIVE,
 * got the `web_search` grant (worker/inspiration-ask.ts), and answered by
 * recommending viewlify.app and totalviews.co for view counts that were
 * ALREADY on the citation cards it rendered.
 *
 * So a soft cue only reaches the web tier when the question is NOT one our own
 * tables answer authoritatively — see `isCorpusAnswerableAsk`.
 */
const SOFT_FRESHNESS_PATTERNS: readonly RegExp[] = [
  /\blatest\b/i,
  /\bright now\b/i,
  /\bcurrent(ly)?\b/i,
  /\brecent(ly)?\b/i,
  /\bthis week\b/i,
  /\btoday\b/i,
];

/**
 * Every pattern that can put a question on the web-enabled tier, explicit and
 * soft alike. Retained under its original name (and still exported-by-use in
 * this module) so the shape of the old single list stays legible in review;
 * `classifyAskModelTier` no longer treats the two halves identically.
 */
const WEB_SIGNAL_PATTERNS: readonly RegExp[] = [
  ...EXPLICIT_RESEARCH_PATTERNS,
  ...SOFT_FRESHNESS_PATTERNS,
];

/**
 * CREATIVE signals — the question asks the agent to DO something creative
 * with the evidence (adapt, rewrite, write a hook, adapt a script, "for my
 * niche", "how can I..."), which needs real reasoning/writing quality but —
 * unless a WEB_SIGNAL_PATTERN above also matched — no web round-trip: the
 * corpus context (when present) is the evidence, not a live search. Before
 * the 2026-07-24 ask-latency fix these same patterns forced the web-enabled
 * tier, which was the actual false-positive driver (these words appear in
 * almost every real ask in this product).
 */
const CREATIVE_ASK_PATTERNS: readonly RegExp[] = [
  /\badapt(s|ed|ing)?\b/i,
  /\brewrit(e|es|ing|ten)\b/i,
  /\bwrit(e|es|ing)\b/i,
  /\bhook(s)?\b/i,
  /\bscript(s)?\b/i,
  /\bfor (my|our) niche\b/i,
  /\bhow (can|could|do|would|might) i\b/i,
  /\bidea(s)?\b/i,
];

/**
 * LOOKUP signals — a plain retrieval question with no creative or web-need
 * signal attached. Only routes to the cheap tier when NONE of the two
 * pattern sets above also match (checked first by the caller).
 */
const LOOKUP_ASK_PATTERNS: readonly RegExp[] = [
  /\bshow (me)?\b/i,
  /\bfind\b/i,
  /\bwhat'?s trending\b/i,
  /\bstat(s|istic)?\b/i,
  /\btrending\b/i,
  /\blist\b/i,
];

/**
 * Cheaply classify an Ask question's model tier — a keyword/pattern
 * heuristic, deliberately NOT an extra LLM call (that would defeat the point
 * of routing to a cheaper model for the simple case).
 *
 * Priority order (2026-07-24 ask-latency fix — see `AskModelTier` docstring):
 * 1. `emptyCorpus` (route: zero corpus hits AND no pasted link) always routes
 *    GENERATIVE — it's the only tier with web tools, and there's nothing in
 *    the corpus to ground a lookup or a tool-less creative answer on.
 * 2. A WEB_SIGNAL_PATTERNS match (freshness/current-events/explicit research
 *    request) always routes GENERATIVE, even over a creative-verb match in
 *    the same question ("give me the latest hooks" needs the web, not just
 *    reasoning quality).
 * 3. `hasVideoLinks` routes CREATIVE — reasoning over a fresh transcript is
 *    exactly the "thinking capability" the owner asked for, but the
 *    transcript itself is the evidence: no web round-trip needed unless a
 *    web signal (checked above) also fired.
 * 4. A CREATIVE_ASK_PATTERNS match (adapt/rewrite/write/hook/script/
 *    "for my niche"/"how can I") routes CREATIVE — wins over a LOOKUP match
 *    when both are present (e.g. "show me how to write a hook" — a real
 *    creative ask, not a lookup).
 * 5. A LOOKUP-only match (show/find/what's trending/stats, no creative or web
 *    signal) routes to the cheap, tool-less tier.
 * 6. Genuinely ambiguous — no pattern set matches at all — now defaults
 *    LOOKUP (reversed from the old "default generative"): that prior quality
 *    bias, combined with how broadly CREATIVE_ASK_PATTERNS matches ordinary
 *    product vocabulary, was the actual mechanism that routed nearly every
 *    real ask to the (then web-enabled) generative tier. An ask that matches
 *    no signal at all is exactly the case that doesn't need extra reasoning
 *    depth or a web round-trip.
 */
export function classifyAskModelTier(
  question: string,
  options: {
    hasVideoLinks?: boolean;
    emptyCorpus?: boolean;
    /**
     * True when retrieval actually produced corpus citations for this ask.
     * A soft-freshness cue ("right now", "latest") must not buy a web grant
     * when the corpus already answered — retrieved items are the primary
     * evidence and the web is a supplement, never a substitute (2026-07-31
     * owner ruling, after a wording-based corpus-answerable check missed a
     * typo'd "pouplar" and let "right now" route a fully-answered corpus
     * question to the web tier).
     */
    hasCorpusContext?: boolean;
  } = {},
): AskModelTier {
  if (options.emptyCorpus) return "generative";
  // 2a. An EXPLICIT research demand always gets the web.
  if (EXPLICIT_RESEARCH_PATTERNS.some((re) => re.test(question))) {
    return "generative";
  }
  // 2b. A SOFT freshness cue gets the web only when our own tables can't
  //     answer the question — judged by wording (isCorpusAnswerableAsk) AND
  //     by what retrieval actually found (hasCorpusContext). This is the
  //     2026-07-29 fix: "the most popular vids for Phrasly right now" is a
  //     corpus ranking query that happens to contain "right now", and
  //     granting it web_search is what produced the third-party-analytics
  //     answer. See SOFT_FRESHNESS_PATTERNS.
  if (
    SOFT_FRESHNESS_PATTERNS.some((re) => re.test(question)) &&
    !isCorpusAnswerableAsk(question) &&
    !options.hasCorpusContext
  ) {
    return "generative";
  }
  if (options.hasVideoLinks) return "creative";
  if (CREATIVE_ASK_PATTERNS.some((re) => re.test(question))) return "creative";
  if (LOOKUP_ASK_PATTERNS.some((re) => re.test(question))) return "lookup";
  return "lookup";
}

/** Source corpus a citation came from — lets consumers tag UI accordingly. */
export type AskCitationSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE";

/**
 * Marker mixed into every citation kind: TRUE when this item is OUTSIDE the
 * time window the question asked about.
 *
 * Set only when retrieval found nothing inside the window and widened to older
 * material (see `AskSearchOutcome.outsideWindow`). It exists because rule 4 of
 * the 2026-08 owner report is about the CARDS, not the prose: a card reading
 * "trending 2mo ago" under an answer about this week makes the product a liar
 * regardless of how carefully the paragraph above it is worded. Optional on the
 * wire — a citation persisted before this shipped carries no key, which is
 * falsy and reads as "in window / no window asked for", the pre-change
 * behaviour.
 */
export interface AskCitationWindowMarker {
  outsideRequestedWindow?: boolean;
  /** Human label of the window it falls outside — "this week". */
  requestedWindowLabel?: string | null;
}

/** Citation for a single retrieved video. */
export interface AskVideoCitation extends AskCitationWindowMarker {
  kind: "video";
  index: number;
  /**
   * Source-specific row id (TrendVideo.id, PublicCreatorVideo.id, or
   * TrendingFormatExampleVideo.id). Kept under the original field name for
   * back-compat with the AskPanel UI that already keys off it.
   */
  trendVideoId: string;
  postUrl: string;
  platform: string;
  creatorHandle: string;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  viewCount: number;
  likeCount: number;
  /** Which corpus this citation came from. */
  source: AskCitationSource;
}

/** Citation for a single popular creator. */
export interface AskCreatorCitation extends AskCitationWindowMarker {
  kind: "creator";
  index: number;
  creatorId: string;
  platform: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  videoCount: number;
  nicheName: string | null;
  /**
   * Name of the campaign this creator is ATTACHED to
   * (`PublicCreator.popularCampaignId` → `Campaign.name`), or null when the
   * creator is in the popular corpus without a campaign attachment.
   *
   * Added 2026-07-29 for the owner's *"It should know which campaign the
   * creator is attached to and what niche the creator is in"* — the card
   * previously rendered only the niche chip, which is how a Gambling creator
   * could sit in a Phrasly answer with nothing on screen contradicting it.
   * Optional on the wire so a citation persisted before this shipped still
   * parses (see ./ask-citations.ts).
   */
  campaignName?: string | null;
}

/** Citation for a single trending format. */
export interface AskFormatCitation extends AskCitationWindowMarker {
  kind: "format";
  index: number;
  formatId: string;
  name: string;
  description: string;
  nicheNames: string[];
  exampleCount: number;
  /**
   * Up to 3 of the format's example videos (by view count) — lets the
   * Sources carousel render real thumbnails on the card instead of leaving
   * it mostly empty next to video/creator cards. Each is independently
   * clickable to its post; may be empty for a published format with no
   * successfully-fetched examples yet.
   */
  exampleVideos: Array<{
    id: string;
    platform: string;
    postUrl: string;
    thumbnailUrl: string | null;
    viewCount: number;
  }>;
  /**
   * ISO instant this format was last CONFIRMED trending — the same
   * `lastTrendingAt ?? discoveredAt ?? createdAt` COALESCE the public
   * Inspiration page uses (lib/inspiration/trending-formats.ts). Lets the
   * answer say "trending as of <date>" with a real timestamp, and the card
   * render a freshness chip. Optional on the wire: citations persisted before
   * this shipped parse without it (see ./ask-citations.ts).
   */
  trendingSince?: string | null;
  /**
   * View count of the format's biggest successfully-fetched example video —
   * the popularity signal a "most popular formats" ask is ranked by. Optional
   * on the wire for the same back-compat reason as `trendingSince`.
   */
  peakExampleViews?: number;
}

/**
 * Discriminated union of every citation type the agent can surface. Use a
 * `switch (citation.kind)` to narrow safely in TypeScript.
 */
export type AskCitation =
  | AskVideoCitation
  | AskCreatorCitation
  | AskFormatCitation;

/**
 * Defensive parser for the `TrendAskQuery.citations` Json column — re-exported
 * from ./ask-citations (a Prisma-free leaf module) so AskCitation and its
 * sanitizer both trace back to this file as the single source of truth, while
 * client components can still import the sanitizer directly from the leaf
 * module without pulling `@/lib/prisma` into the browser bundle.
 */
export { sanitizeAskCitations } from "./ask-citations";

/**
 * The retrieved grounding context for an Ask query — produced by the API
 * route, carried in the job payload, and consumed by the worker. Plain JSON so
 * it serialises cleanly through BullMQ.
 */
export interface AskRetrievalContext {
  /** Numbered citations — what the answer references and the UI renders. */
  citations: AskCitation[];
  /**
   * Pre-rendered numbered prompt blocks (one per citation) for the RAG prompt.
   * Named `videoBlocks` for back-compat with the worker payload contract; the
   * array now contains video, creator, AND format blocks. New code should
   * prefer `contextBlocks` which points at the same array.
   */
  videoBlocks: string[];
  /** Alias for `videoBlocks` — preferred new name. Same underlying array. */
  contextBlocks: string[];
  /**
   * The classified entity intent this retrieval was narrowed to. Optional on
   * the wire because a job enqueued before this shipped won't carry it.
   */
  intent?: AskIntent;
  /**
   * Human-readable scope declaration (see ./ask-intent#describeAskScope),
   * threaded into the RAG prompt by worker/inspiration-ask.ts so the answer
   * states which entity type and which campaign/niche it restricted itself to.
   */
  scopeNote?: string;
  /**
   * TRUE when the retrieved items are PADDING rather than a match: retrieval
   * fell back to the top of the scoped corpus because nothing actually matched
   * the question. The structured twin of the prose already in `scopeNote` —
   * the note makes the ANSWER honest, this flag makes the PIPELINE honest.
   *
   * Set by any of the three ways retrieval can pad (see `retrieveAskContext`):
   *  1. a keyword/name miss re-ran the query without its token predicates
   *     (`widenedTokens`, #1208's widen-on-miss);
   *  2. every video the pgvector search returned scored below
   *     {@link VIDEO_SEMANTIC_SIMILARITY_FLOOR};
   *  3. a video keyword result set hung on ONE low-signal caption token while
   *     the rest of the question matched nothing.
   *
   * Why it has to exist: #1208's widen-on-miss means a non-empty scoped corpus
   * ALWAYS yields citations, and the worker derives `hasCorpusContext` from
   * `videoBlocks.length > 0` — which then cancels `classifyAskModelTier`'s
   * soft-freshness web grant. The fix that stopped the web hijacking corpus
   * questions therefore also stopped the web helping genuinely external ones
   * ("what's working for Duolingo currently?"). Consumers must read
   * `hasCorpusContext` as "we retrieved something AND it matched", i.e.
   * `videoBlocks.length > 0 && !widened`.
   *
   * Not optional — every retrieval states its confidence. A job enqueued
   * before this shipped carries `undefined` on the wire, which is falsy and so
   * reads as the pre-change behaviour ("not widened"); treat it as a boolean.
   */
  widened: boolean;
  /**
   * The time window this retrieval was filtered to, and whether the corpus
   * actually had anything in it. Absent/null when the question named no time
   * — the case that must behave exactly as it did before time filtering
   * existed.
   *
   * `satisfied: false` is the reported bug's honest form: the window was
   * applied, the corpus had NOTHING in it, and the items below are older
   * material retained as context but explicitly OUT of the window. The answer
   * must lead with that ("nothing trending in your niches this week") rather
   * than presenting them as this week's.
   */
  timeWindow?: AskTimeWindowContext | null;
}

/** Wire shape of {@link AskRetrievalContext.timeWindow} — plain JSON so it
 *  survives the BullMQ payload round-trip that `Date`s would not. */
export interface AskTimeWindowContext {
  /** "this week" / "the last 7 days" / "recently". */
  label: string;
  kind: AskTimeWindow["kind"];
  /** ISO instant the window opens (inclusive). */
  start: string;
  /** ISO instant the window closes (exclusive). */
  end: string;
  /** True for a soft cue ("recently") that named no explicit boundary. */
  vague: boolean;
  /** FALSE when nothing in the corpus fell inside the window. */
  satisfied: boolean;
}

/**
 * Render the one-line "this item is not from the period you asked about" note
 * appended to a prompt block. Empty string when the item IS in window (or no
 * window was asked for), so every existing block renders byte-identically.
 *
 * The scope note already instructs the model at the whole-retrieval level; this
 * repeats it per item because the model cites items INDIVIDUALLY, and an item
 * quoted in isolation is exactly where an out-of-window date gets silently
 * re-presented as current.
 */
function windowMarkerLine(
  marker: AskCitationWindowMarker | undefined,
  dated: string | null,
): string | null {
  if (!marker?.outsideRequestedWindow) return null;
  const label = marker.requestedWindowLabel ?? "the requested period";
  return `    ⚠ OUTSIDE ${label}${dated ? ` — dated ${dated}` : ""}: do not present this item as being from ${label}.`;
}

/** Format one retrieved video as a numbered context block for the prompt. */
export function formatVideoBlock(
  v: TrendVideoSearchResult,
  index: number,
  marker?: AskCitationWindowMarker,
): string {
  const stats = `${v.viewCount.toLocaleString()} views, ${v.likeCount.toLocaleString()} likes`;
  const lines = [
    `[${index}] Video — platform=${v.platform} creator=@${v.creatorHandle}`,
    `    format: ${v.format ?? "unknown"}`,
    `    hook: ${v.hook ?? "(none)"}`,
    `    caption: ${(v.caption ?? "(none)").slice(0, 300)}`,
    `    stats: ${stats}`,
  ];
  const warn = windowMarkerLine(
    marker,
    v.postedAt instanceof Date && Number.isFinite(v.postedAt.getTime())
      ? v.postedAt.toISOString().slice(0, 10)
      : null,
  );
  if (warn) lines.push(warn);
  return lines.join("\n");
}

/** Format one retrieved creator as a numbered context block for the prompt. */
export function formatCreatorBlock(c: AskCreatorCitation): string {
  const handle = `@${c.username}`;
  const followers =
    c.followerCount != null
      ? `${c.followerCount.toLocaleString()} followers`
      : "follower count unknown";
  const niche = c.nicheName ? ` in ${c.nicheName} niche` : "";
  const lines = [
    `[${c.index}] Creator ${handle} (${c.platform})`,
    `    name: ${c.displayName ?? handle}`,
    `    stats: ${followers}, ${c.videoCount} videos${niche}`,
    // Campaign + niche are stated explicitly so the model can answer "which
    // campaign is this creator on" from evidence instead of inferring it.
    `    niche: ${c.nicheName ?? "(none assigned)"}`,
    `    campaign: ${c.campaignName ?? "(not attached to a campaign)"}`,
  ];
  const warn = windowMarkerLine(c, null);
  if (warn) lines.push(warn);
  return lines.join("\n");
}

/** Format one retrieved trending format as a numbered context block. */
export function formatFormatBlock(f: AskFormatCitation): string {
  const niches = f.nicheNames.length > 0 ? f.nicheNames.join(", ") : "any niche";
  const desc = (f.description ?? "").trim().slice(0, 300) || "(no description)";
  const lines = [
    `[${f.index}] Format "${f.name}"`,
    `    description: ${desc}`,
    `    niches: ${niches}`,
    `    examples: ${f.exampleCount}`,
  ];
  // Popularity evidence — real numbers so a "most popular formats" answer can
  // rank and quote instead of hedging that popularity "isn't available".
  if (typeof f.peakExampleViews === "number" && f.peakExampleViews > 0) {
    lines.push(
      `    peak example views: ${f.peakExampleViews.toLocaleString()}`,
    );
  }
  if (f.trendingSince) {
    lines.push(`    last confirmed trending: ${f.trendingSince.slice(0, 10)}`);
  }
  const warn = windowMarkerLine(f, f.trendingSince?.slice(0, 10) ?? null);
  if (warn) lines.push(warn);
  return lines.join("\n");
}

/** Shape returned by the fallback text-search paths. Mirrors the bits of
 * `TrendVideoSearchResult` that the prompt formatter needs. */
interface FallbackVideo {
  id: string;
  platform: string;
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
  source: AskCitationSource;
}

/** Convert a `FallbackVideo` to the shape `formatVideoBlock` expects. */
function fallbackToSearchResult(v: FallbackVideo): TrendVideoSearchResult {
  return {
    id: v.id,
    nicheId: "",
    platform: v.platform,
    creatorHandle: v.creatorHandle,
    caption: v.caption,
    hook: v.hook,
    format: v.format,
    thumbnailUrl: v.thumbnailUrl,
    postUrl: v.postUrl,
    viewCount: v.viewCount,
    likeCount: v.likeCount,
    commentCount: v.commentCount,
    postedAt: v.postedAt,
    // No similarity — fallback rows are text-ranked, not vector-ranked.
    similarity: 0,
  };
}

// Tokenization and entity-intent detection now live in ./ask-intent.ts —
// a Prisma-free module so both are unit-testable without a database. The old
// local `FALLBACK_STOP_WORDS` / `tokenizeQuestion` / `detectEntityBias` trio
// was replaced there on 2026-07-29:
//   - the stop list did not contain "popular", "most", "right" or "now", and
//     "now" is a SUBSTRING of "steveknowsfr", which is precisely how a
//     Gambling creator was cited for a Phrasly question;
//   - `detectEntityBias` only re-ORDERED the three entity types and never
//     narrowed them, so "what are some popular videos?" always returned
//     videos AND creators AND formats.

/** Scope filters shared by every Ask retrieval path. */
export interface AskRetrievalFilters {
  /** Niche filter — `PublicCreator.popularNicheId` / `TrendVideo.nicheId`. */
  nicheId?: string;
  /**
   * Campaign filter — restricts to creators ATTACHED to one of these campaigns
   * via `PublicCreator.popularCampaignId` (the same attachment leg
   * lib/brand-inspiration.ts#loadAdminAssignedPopularCreators reads). Set by
   * the API route when the question names one of the caller's campaigns; a SET
   * because the attachment sits on the MASTER campaign while the caller owns a
   * same-named replica (see ./ask-intent.ts#AskCampaignScope).
   */
  campaignIds?: readonly string[];
  /** Display name of `campaignIds`, for the prompt's scope note only. */
  campaignName?: string | null;
  /** Display name of `nicheId`, for the prompt's scope note only. */
  nicheName?: string | null;
  /**
   * Question tokens that scope resolution CONSUMED — a token that resolved to
   * a platform entity (today: the caller's campaign name, see
   * ./ask-intent.ts#AskCampaignScope.nameTokens) names a SCOPE, not content.
   * Every keyword retrieval path drops these before building its ILIKE
   * predicates. Without this, "phrasly" in *"what are the most popular
   * phrasly formats"* became a mandatory `TrendingFormat.name/description
   * ILIKE '%phrasly%'` filter, zeroed the retrieval over a 41-format
   * catalogue, and the empty-corpus web fallback answered about Phrasly.AI —
   * the confirmed 2026-07-31 owner report.
   */
  consumedTokens?: readonly string[];
  /**
   * Multi-niche scope for FORMAT retrieval, derived from a campaign's attached
   * creators (formats carry no campaign link of their own — see
   * `deriveCampaignNicheScope`). Ignored when the explicit single `nicheId`
   * filter is present (a user-chosen niche always wins).
   */
  nicheIds?: readonly string[];
  /**
   * The TIME WINDOW the question asked about, already resolved against the
   * asker's local calendar (./ask-time.ts#parseAskTimeWindow). Null/absent
   * means the question named no time — and then retrieval must behave EXACTLY
   * as it did before this filter existed. Narrowing an untimed question would
   * be the reported bug mirrored.
   *
   * Each retrieval path turns this into a real predicate on the column that
   * actually dates that entity:
   *   - videos  → `postedAt` (when the content went up);
   *   - formats → the `lastTrendingAt ?? discoveredAt ?? createdAt` chain,
   *     i.e. the SAME instant the card's "trending 2mo ago" chip renders
   *     (`AskFormatCitation.trendingSince`);
   *   - creators→ "has a video posted inside the window", the only
   *     time-of-activity signal `PublicCreator` carries.
   *
   * Parsed by the API route rather than here: the route is the only layer that
   * knows the caller's `tzOffsetMinutes` and the request instant, and keeping
   * the parse out of retrieval leaves this function purely a consumer of an
   * already-resolved interval.
   */
  timeWindow?: AskTimeWindow | null;
}

/**
 * Outcome envelope for the keyword retrieval paths.
 *
 * `widenedTokens` is the honesty channel for the corpus-first guarantee: when
 * the token-filtered query matches NOTHING, the path re-runs WITHOUT the token
 * predicates (scope filters intact) instead of returning empty — the corpus
 * holding data of the asked-for kind must never present as "no data" just
 * because a proper noun or a typo matched no row text. The tokens that matched
 * nothing are reported here so the scope note can make the answer say so
 * plainly instead of silently pretending the items matched.
 */
export interface AskSearchOutcome<T> {
  items: T[];
  widenedTokens: string[] | null;
  /**
   * The single caption token a result set hung on when the question offered
   * several and only that one matched anything — a match too thin to call the
   * set an answer. Only the video keyword path sets this today (see
   * `popularCreatorVideoSearch`): creator and format keyword matching runs
   * against NAME columns behind the 4-character
   * ./ask-intent.ts#ASK_NAME_TOKEN_MIN_LENGTH floor, while captions are free
   * prose ordered by `viewCount DESC`, which is what lets one incidental word
   * promote the corpus's biggest unrelated videos.
   */
  weakMatchTokens?: string[] | null;
  /**
   * TRUE when NOTHING in the corpus fell inside the requested time window and
   * this path re-ran WITHOUT it — so every item returned is from OUTSIDE the
   * window the user asked about.
   *
   * The honesty channel for `AskRetrievalFilters.timeWindow`, and the whole
   * point of the 2026-08 fix: the reported bug is not that old material was
   * retrieved, it is that old material was presented AS THOUGH it were this
   * week's. Retrieval still widens rather than returning empty (same
   * corpus-first guarantee as `widenedTokens` — an empty context is what drove
   * the agent to recommend third-party analytics products), but the scope note,
   * the prompt blocks and the citation cards all have to say so.
   *
   * Deliberately NOT folded into `AskRetrievalContext.widened`: that flag feeds
   * `classifyAskModelTier`'s `hasCorpusContext` and therefore decides whether
   * the WEB TOOL is granted. Time-widening must not silently hand a web grant
   * to a question the corpus can still answer — see the docblock on
   * SOFT_FRESHNESS_PATTERNS and the 2026-07-29 incident behind it.
   */
  outsideWindow?: boolean;
}

/**
 * `{ postedAt: { gte, lt } }` for a resolved window, or `{}` when none was
 * asked for. Half-open `[start, end)` — the same interval convention
 * ./ask-time.ts resolves and lib/posts/ensure-daily-rows.ts's local-day window
 * uses, so two adjacent windows never both claim the same instant.
 *
 * Returning an EMPTY OBJECT (not `{ postedAt: undefined }`) for the no-window
 * case is deliberate: spread into a Prisma `where`, it adds no key at all, so
 * an untimed question produces a byte-identical query to the pre-change code.
 */
function postedAtWindowFilter(
  window: AskTimeWindow | null | undefined,
): { postedAt?: { gte: Date; lt: Date } } {
  if (!window) return {};
  return { postedAt: { gte: window.start, lt: window.end } };
}

/**
 * Prisma predicate for "this FORMAT was confirmed trending inside the window".
 *
 * ─── Why this column and not the example videos' `postedAt` ─────────────────
 * A format has two candidate dates and they mean different things. Its example
 * videos carry `postedAt` (when those clips went up); the format row itself
 * carries `lastTrendingAt ?? discoveredAt ?? createdAt` — re-stamped every time
 * worker/format-discover.ts re-surfaces the same cluster. The owner's *"trending
 * formats this week"* is a question about the FORMAT trending, not about clip
 * age, and this repo has already paid for getting that backwards: the public
 * Inspiration page's Week/Month filter originally tested example-video post
 * dates and rendered "No formats trending this week" while discovery was
 * actively publishing new formats — production 2026-07-26 had ZERO example
 * videos posted in the previous 7 days across all 35 published formats
 * (see `TrendingFormat.lastTrendingAt`'s schema comment and
 * components/inspiration/TrendingFormatsSection.tsx#formatInWindow).
 *
 * It is also the column the CARD renders: `AskFormatCitation.trendingSince` is
 * this exact COALESCE, and its "trending 2mo ago" chip is what contradicted the
 * answer in the report. Filtering the same instant the chip displays is what
 * makes the card and the prose incapable of disagreeing.
 *
 * Expressed as the COALESCE chain spelled out in Prisma (`lastTrendingAt` when
 * present, else `discoveredAt`, else `createdAt`) and nested under `AND` so it
 * never collides with the token `OR` the keyword layer owns.
 */
function trendingSinceWindowFilter(
  window: AskTimeWindow | null | undefined,
): { AND?: Prisma.TrendingFormatWhereInput[] } {
  if (!window) return {};
  const range = { gte: window.start, lt: window.end };
  return {
    AND: [
      {
        OR: [
          { lastTrendingAt: range },
          { lastTrendingAt: null, discoveredAt: range },
          { lastTrendingAt: null, discoveredAt: null, createdAt: range },
        ],
      },
    ],
  };
}

/**
 * Video retrieval over `PublicCreatorVideo` — the popular-creator video corpus.
 *
 * ─── The popular-creator gate is in the WHERE clause ────────────────────────
 * `creator: { isPopular: true }` is a relation filter on the query, not a
 * post-filter over results, so a non-popular creator's video is never returned,
 * never numbered, never rendered as a citation, and never enters the RAG
 * prompt. Owner ruling 2026-07-29: *"The other creators on the platform that
 * are linked and that are not popular, their info should not really be used for
 * inspiration."*
 *
 * ─── Why TrendingFormatExampleVideo is no longer a video source ─────────────
 * This function used to also pull `TrendingFormatExampleVideo` rows and emit
 * them as video citations under the synthetic handle `"trending-format"`.
 * That model has NO creator column and NO relation to `PublicCreator` (only
 * `platform` + a nullable `platformVideoId`), so a TFEV row is structurally
 * incapable of being traced to a popular creator in a retrieval query — it
 * cannot satisfy the ruling above, and gating it with a post-hoc mirror lookup
 * would be exactly the post-filter the ruling rules out. TFEV rows still reach
 * the UI where they belong: as the `exampleVideos` of a FORMAT citation, owned
 * by the curated trending format they illustrate (see `searchFormats`).
 *
 * ─── No usable tokens is a real query, not an empty one ─────────────────────
 * *"What are the most popular videos?"* tokenizes to nothing — every word is a
 * stop word. That is not "no match", it is a request for the TOP of the corpus,
 * so the token filter is simply omitted and the view-count ordering answers it.
 * Returning empty here is what left the agent with nothing to cite and drove it
 * to recommend third-party analytics tools.
 */
async function popularCreatorVideoSearch(
  question: string,
  filters: AskRetrievalFilters,
  limit: number,
): Promise<AskSearchOutcome<FallbackVideo>> {
  // Captions are free prose (looser floor); usernames are substring-matched
  // and use the stricter name floor — see ASK_NAME_TOKEN_MIN_LENGTH. Tokens
  // consumed by scope resolution (a matched campaign name) never become
  // keyword predicates — see AskRetrievalFilters.consumedTokens.
  const consumed = new Set(filters.consumedTokens ?? []);
  const captionTokens = tokenizeAskQuestion(question).filter(
    (t) => !consumed.has(t),
  );
  const nameTokens = tokenizeAskQuestionForNames(question).filter(
    (t) => !consumed.has(t),
  );
  const captionOr = captionTokens.map((t) => ({
    caption: { contains: t, mode: "insensitive" as const },
  }));
  const usernameOr = nameTokens.map((t) => ({
    creator: { username: { contains: t, mode: "insensitive" as const } },
  }));
  const tokenOr = [...captionOr, ...usernameOr];

  const runQuery = (withTokens: boolean) =>
    prisma.publicCreatorVideo.findMany({
      where: {
        ...(withTokens && tokenOr.length > 0 ? { OR: tokenOr } : {}),
        // Time window — `postedAt` is when the CONTENT went up, which is the
        // only per-row instant that means "this video is from that period".
        // See AskRetrievalFilters#timeWindow. Absent window → no key at all,
        // so an untimed question builds the exact same WHERE as before.
        ...postedAtWindowFilter(filters.timeWindow),
        creator: {
          isPopular: true,
          ...(filters.nicheId ? { popularNicheId: filters.nicheId } : {}),
          // Spread to a MUTABLE array — Prisma's generated `in` filter is typed
          // `string[]`, and `AskRetrievalFilters.campaignIds` is `readonly`.
          ...(filters.campaignIds && filters.campaignIds.length > 0
            ? { popularCampaignId: { in: [...filters.campaignIds] } }
            : {}),
        },
      },
      // PCV already has `hook` and `format` populated by the enrich worker.
      // Select them explicitly so the mapper can lift them into the citation
      // (instead of hard-coding null and throwing away enrichment).
      select: {
        id: true,
        platformVideoId: true,
        caption: true,
        hook: true,
        format: true,
        thumbnailUrl: true,
        postUrl: true,
        viewCount: true,
        likeCount: true,
        commentCount: true,
        postedAt: true,
        creator: { select: { platform: true, username: true } },
      },
      orderBy: [{ viewCount: "desc" }, { postedAt: "desc" }],
      take: limit,
    });

  let publicVideos = await runQuery(true);
  let widenedTokens: string[] | null = null;
  let weakMatchTokens: string[] | null = null;
  // Corpus-first guarantee: tokens that match no caption/handle (a proper
  // noun, a typo) must not zero out a corpus that HAS videos in scope — widen
  // to the top of the scoped corpus and let the scope note say so.
  if (publicVideos.length === 0 && tokenOr.length > 0) {
    publicVideos = await runQuery(false);
    if (publicVideos.length > 0) {
      widenedTokens = Array.from(new Set([...captionTokens, ...nameTokens]));
    }
  } else if (publicVideos.length > 0 && tokenOr.length > 0) {
    weakMatchTokens = detectWeakCaptionMatch(publicVideos, {
      captionTokens,
      nameTokens,
    });
  }

  const items = publicVideos.map<FallbackVideo>((r) => ({
    id: r.id,
    platform: r.creator.platform,
    creatorHandle: r.creator.username,
    caption: r.caption,
    // PCV stores hook + format directly — lift them into the citation.
    hook: r.hook,
    format: r.format,
    thumbnailUrl: r.thumbnailUrl,
    postUrl: r.postUrl,
    viewCount: r.viewCount,
    likeCount: r.likeCount,
    commentCount: r.commentCount,
    postedAt: r.postedAt,
    source: "PUBLIC_CREATOR_VIDEO",
  }));
  return { items, widenedTokens, weakMatchTokens };
}

/**
 * Detect a keyword result set held together by ONE low-signal caption word.
 *
 * The predicate above is a flat OR of `caption contains <token>` /
 * `creator.username contains <token>`, ordered by `viewCount DESC`. That
 * ordering is what makes a thin match dangerous rather than merely imprecise:
 * a single ordinary word surviving the ./ask-intent.ts blocklist ("about",
 * "working", "make") is enough to hand back the corpus's highest-view videos,
 * on any topic, as the answer to a question about something else.
 *
 * Three conditions, all required — each one is there to avoid a false alarm:
 *  1. the question offered at least TWO usable tokens, so "duolingo videos"
 *     (one specific token, matched) is never flagged — that IS the match;
 *  2. exactly ONE of them matched anything across the whole returned set;
 *  3. that match was in CAPTIONS only. A handle hit means the user named a
 *     creator and got that creator — a strong signal already protected by the
 *     4-character name floor.
 *
 * Deliberately a post-check over rows we already have: no extra query, and it
 * measures what retrieval ACTUALLY matched rather than what it asked for.
 */
function detectWeakCaptionMatch(
  rows: ReadonlyArray<{ caption: string | null; creator: { username: string } }>,
  tokens: { captionTokens: string[]; nameTokens: string[] },
): string[] | null {
  const usable = new Set([...tokens.captionTokens, ...tokens.nameTokens]);
  if (usable.size < 2) return null;

  const matchedInCaption = new Set<string>();
  const matchedInName = new Set<string>();
  for (const row of rows) {
    const caption = (row.caption ?? "").toLowerCase();
    const username = row.creator.username.toLowerCase();
    for (const t of tokens.captionTokens) {
      if (caption.includes(t)) matchedInCaption.add(t);
    }
    for (const t of tokens.nameTokens) {
      if (username.includes(t)) matchedInName.add(t);
    }
  }
  if (matchedInName.size > 0) return null;
  if (matchedInCaption.size !== 1) return null;
  return [...matchedInCaption];
}

/**
 * Plain-text ILIKE search across `PublicCreator` rows for popular creators
 * whose username/displayName match any token from the question. Scoped by
 * `popularNicheId` when a niche filter is provided.
 */
export async function searchCreators(
  question: string,
  filters: AskRetrievalFilters = {},
): Promise<AskSearchOutcome<AskCreatorCitation>> {
  // Name columns are substring-matched, so use the stricter 4-character floor.
  // With the old 3-character floor and the old stop list, the token "now"
  // (from "…right now?") matched @steveknowsfr — a Gambling creator — and put
  // it in the Sources row of a Phrasly question. Both guards are load-bearing;
  // see ASK_NAME_TOKEN_MIN_LENGTH. Scope-consumed tokens (a matched campaign
  // name) never become name predicates — see
  // AskRetrievalFilters.consumedTokens.
  const consumed = new Set(filters.consumedTokens ?? []);
  const tokens = tokenizeAskQuestionForNames(question).filter(
    (t) => !consumed.has(t),
  );

  const nameOr =
    tokens.length > 0
      ? [
          ...tokens.map((t) => ({
            username: { contains: t, mode: "insensitive" as const },
          })),
          ...tokens.map((t) => ({
            displayName: { contains: t, mode: "insensitive" as const },
          })),
        ]
      : [];

  const runQuery = (withTokens: boolean, window: AskTimeWindow | null) =>
    prisma.publicCreator.findMany({
      where: {
        // The popular gate. Non-negotiable and first: everything this function
        // can possibly return is a popular creator.
        isPopular: true,
        ...(filters.nicheId ? { popularNicheId: filters.nicheId } : {}),
        // Campaign attachment — when the question names a campaign, only
        // creators actually attached to it are eligible.
        ...(filters.campaignIds && filters.campaignIds.length > 0
          ? { popularCampaignId: { in: [...filters.campaignIds] } }
          : {}),
        // Time window — `PublicCreator` carries no "trending at" instant of
        // its own (see the schema: every DateTime on it is a scrape/profile
        // bookkeeping stamp), so "which creators are trending this week" is
        // answered by the only time-of-ACTIVITY signal the row has: it posted
        // a video inside the window. A relation filter, therefore a WHERE
        // clause and not a post-filter, matching how the popular gate itself
        // is enforced.
        ...(window
          ? { videos: { some: { postedAt: { gte: window.start, lt: window.end } } } }
          : {}),
        // No usable name token ("who are the top creators?") is a request for
        // the TOP of the popular list, not a miss — fall through to the ranked
        // query below with no name predicate. Previously this returned empty,
        // which is why a creator question could come back with nothing of the
        // type actually asked for.
        ...(withTokens && nameOr.length > 0 ? { OR: nameOr } : {}),
      },
      include: {
        popularNiche: { select: { name: true } },
        popularCampaign: { select: { name: true } },
        _count: { select: { videos: true } },
      },
      orderBy: [{ followerCount: "desc" }, { popularRank: "asc" }],
      take: CREATOR_RETRIEVAL_K,
    });

  /** The pre-existing keyword + widen-on-miss pipeline, at ONE window setting. */
  const runPipeline = async (window: AskTimeWindow | null) => {
    let rows = await runQuery(true, window);
    let widenedTokens: string[] | null = null;
    // Corpus-first guarantee: name tokens that match no creator must not
    // present a populated popular list as "no data" — widen to the ranked top
    // of the scoped list and let the scope note say so.
    if (rows.length === 0 && nameOr.length > 0) {
      rows = await runQuery(false, window);
      if (rows.length > 0) widenedTokens = [...tokens];
    }
    return { rows, widenedTokens };
  };

  // The time window is the OUTER retry and the token widening the inner one:
  // an in-window keyword miss should still answer from in-window creators
  // before anything from outside the window is considered.
  const window = filters.timeWindow ?? null;
  let outcome = await runPipeline(window);
  let outsideWindow = false;
  if (window && outcome.rows.length === 0) {
    const wider = await runPipeline(null);
    if (wider.rows.length > 0) {
      outcome = wider;
      outsideWindow = true;
    }
  }
  const { rows, widenedTokens } = outcome;

  const items = rows.map<AskCreatorCitation>((r, i) => ({
    kind: "creator" as const,
    index: i + 1,
    creatorId: r.id,
    platform: r.platform,
    username: r.username,
    displayName: r.displayName ?? null,
    profilePicUrl: r.profilePicUrl ?? null,
    followerCount: r.followerCount ?? null,
    videoCount: r._count.videos,
    nicheName: r.popularNiche?.name ?? null,
    campaignName: r.popularCampaign?.name ?? null,
    ...(outsideWindow && window
      ? {
          outsideRequestedWindow: true,
          requestedWindowLabel: window.label,
        }
      : {}),
  }));
  return { items, widenedTokens, outsideWindow };
}

/**
 * Candidate pool fetched before ranking/slicing format results — larger than
 * FORMAT_RETRIEVAL_K so a "most popular formats" ask ranks over the real
 * catalogue (currently ~41 published rows) instead of the first K by
 * `sortOrder`.
 */
const FORMAT_CANDIDATE_POOL = 24;

/**
 * Cosine-similarity floor for the semantic format layer. Below this the
 * nearest formats are noise for the question, and merging them in would
 * decorate an unrelated answer with plausible-looking citations. pgvector
 * cosine distance is `1 - similarity`; text-embedding-3-small typically
 * scores genuinely related short texts ≥ ~0.3 and unrelated ones ≤ ~0.2.
 */
export const FORMAT_SEMANTIC_SIMILARITY_FLOOR = 0.25;

/** Relation shape every format retrieval row carries (keyword + semantic). */
const askFormatInclude = {
  niches: { include: { niche: { select: { name: true } } } },
  _count: { select: { exampleVideos: true } },
  // Top 3 by view count — enough to fill the Sources card's example row
  // (TrendingFormatCard uses the same "OK-only, view-ranked" shape).
  exampleVideos: {
    where: { fetchStatus: "OK" },
    orderBy: { viewCount: "desc" },
    take: 3,
    select: {
      id: true,
      platform: true,
      postUrl: true,
      thumbnailUrl: true,
      viewCount: true,
    },
  },
} satisfies Prisma.TrendingFormatInclude;

type AskFormatRow = Prisma.TrendingFormatGetPayload<{
  include: typeof askFormatInclude;
}>;

/** Biggest successfully-fetched example's views — the popularity signal. */
function formatPeakViews(r: AskFormatRow): number {
  return r.exampleVideos[0]?.viewCount ?? 0;
}

/** Last-confirmed-trending instant — same COALESCE chain the public
 *  Inspiration page uses (lib/inspiration/trending-formats.ts). */
function formatTrendingSince(r: AskFormatRow): Date | null {
  return r.lastTrendingAt ?? r.discoveredAt ?? r.createdAt ?? null;
}

/**
 * Semantic retrieval over `TrendingFormat.descriptionEmbedding` (pgvector,
 * 1536-dim) — finds formats whose MECHANIC matches the question even when no
 * token literally appears in the name/description ("confession style" →
 * "Exposed Secrets"). Strictly an enhancement layered onto the keyword path:
 * any failure (no OpenAI key, embed error, raw SQL unavailable) degrades to
 * `[]` and the caller's keyword + widen behaviour stands alone.
 */
async function searchFormatsSemantic(
  question: string,
  opts: {
    nicheIds: readonly string[];
    excludeIds: readonly string[];
    limit: number;
    /** Same window the keyword layer applied — the semantic layer is a TOP-UP
     *  for the same query, so an unwindowed top-up would smuggle out-of-window
     *  formats back in through the side door. */
    timeWindow?: AskTimeWindow | null;
  },
): Promise<AskFormatRow[]> {
  try {
    if (!hasOpenAIKey()) return [];
    const embedding = await embedText(question);
    if (!embedding || embedding.length !== EMBEDDING_DIMENSIONS) return [];
    const vectorLiteral = toVectorLiteral(embedding);

    const conditions: Prisma.Sql[] = [
      Prisma.sql`"isPublished" = true`,
      Prisma.sql`"descriptionEmbedding" IS NOT NULL`,
    ];
    if (opts.timeWindow) {
      // The SQL twin of `trendingSinceWindowFilter` — COALESCE down the same
      // lastTrendingAt → discoveredAt → createdAt chain the card renders.
      conditions.push(
        Prisma.sql`COALESCE("lastTrendingAt", "discoveredAt", "createdAt") >= ${opts.timeWindow.start}
          AND COALESCE("lastTrendingAt", "discoveredAt", "createdAt") < ${opts.timeWindow.end}`,
      );
    }
    if (opts.nicheIds.length > 0) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM "TrendingFormatNiche" tfn
        WHERE tfn."formatId" = "TrendingFormat"."id"
          AND tfn."nicheId" IN (${Prisma.join([...opts.nicheIds])})
      )`);
    }
    if (opts.excludeIds.length > 0) {
      conditions.push(
        Prisma.sql`"id" NOT IN (${Prisma.join([...opts.excludeIds])})`,
      );
    }

    const ranked = await prisma.$queryRaw<
      Array<{ id: string; distance: number }>
    >(Prisma.sql`
      SELECT "id", ("descriptionEmbedding" <=> ${vectorLiteral}::vector) AS "distance"
      FROM "TrendingFormat"
      WHERE ${Prisma.join(conditions, " AND ")}
      ORDER BY "distance" ASC
      LIMIT ${opts.limit}
    `);

    const ids = ranked
      .filter(
        (r) => 1 - Number(r.distance) >= FORMAT_SEMANTIC_SIMILARITY_FLOOR,
      )
      .map((r) => r.id);
    if (ids.length === 0) return [];

    // Hydrate with the exact relation shape the keyword path uses; the
    // empty-shell gate (must have an OK example) applies here too.
    const rows = await prisma.trendingFormat.findMany({
      where: { id: { in: ids }, exampleVideos: { some: { fetchStatus: "OK" } } },
      include: askFormatInclude,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is AskFormatRow => Boolean(r));
  } catch (err) {
    console.warn(
      "[ask] semantic format retrieval skipped:",
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

/**
 * Format retrieval over the published trending catalogue.
 *
 * Three layers, in order, all sharing the same scope filters (published,
 * niche(s), must have an OK example video):
 *  1. Keyword — name (strict token floor) / description (loose floor) ILIKE.
 *     Scope-consumed tokens (a matched campaign name) are dropped FIRST: a
 *     campaign name is a scope, not format content, and leaving it in is what
 *     zeroed the "popular phrasly formats" retrieval (2026-07-31 report).
 *  2. Semantic — descriptionEmbedding cosine match above
 *     {@link FORMAT_SEMANTIC_SIMILARITY_FLOOR}, topping up when keyword hits
 *     run short. Degrades to nothing without an OpenAI key.
 *  3. Widen — if tokens existed and BOTH layers matched nothing, re-run
 *     without token predicates: a keyword miss over a populated catalogue is
 *     "nothing matched those words", never "we have no formats", and the
 *     scope note makes the answer say which.
 *
 * A popularity-ranked ask ("most popular formats") is then ordered by our own
 * numbers — peak example views, then last-confirmed-trending — never by
 * `sortOrder` (an admin display preference) or cosine distance.
 */
export async function searchFormats(
  question: string,
  filters: AskRetrievalFilters = {},
): Promise<AskSearchOutcome<AskFormatCitation>> {
  // Name is substring-matched (strict floor); description is free prose.
  const consumed = new Set(filters.consumedTokens ?? []);
  const nameTokens = tokenizeAskQuestionForNames(question).filter(
    (t) => !consumed.has(t),
  );
  const descTokens = tokenizeAskQuestion(question).filter(
    (t) => !consumed.has(t),
  );

  const nameOr = nameTokens.map((t) => ({
    name: { contains: t, mode: "insensitive" as const },
  }));
  const descOr = descTokens.map((t) => ({
    description: { contains: t, mode: "insensitive" as const },
  }));
  const tokenOr = [...nameOr, ...descOr];

  const nicheIds = filters.nicheId
    ? [filters.nicheId]
    : [...(filters.nicheIds ?? [])];
  const nicheScope = filters.nicheId
    ? { niches: { some: { nicheId: filters.nicheId } } }
    : nicheIds.length > 0
      ? { niches: { some: { nicheId: { in: nicheIds } } } }
      : {};

  const runQuery = (withTokens: boolean, window: AskTimeWindow | null) =>
    prisma.trendingFormat.findMany({
      where: {
        isPublished: true,
        ...nicheScope,
        // A format is only inspiration if it actually has corpus-backed
        // example videos — a published format with zero successfully-fetched
        // examples is an empty shell and must not be cited as trending.
        exampleVideos: { some: { fetchStatus: "OK" } },
        // Time window on LAST-CONFIRMED-TRENDING, not on example-clip age —
        // see trendingSinceWindowFilter for the production evidence that the
        // other column measures the wrong thing. Nested under `AND` so it can
        // never collide with the token `OR` below.
        ...trendingSinceWindowFilter(window),
        // As with creators: "what formats are popular?" has no usable name
        // token and is a request for the top of the published trending
        // catalogue, not a miss.
        ...(withTokens && tokenOr.length > 0 ? { OR: tokenOr } : {}),
      },
      include: askFormatInclude,
      orderBy: [{ sortOrder: "asc" }],
      take: FORMAT_CANDIDATE_POOL,
    });

  /** Layers 1-3 (keyword → semantic top-up → widen-on-miss) at ONE window
   *  setting. Unchanged in substance; only parameterised by the window. */
  const runPipeline = async (window: AskTimeWindow | null) => {
    let rows: AskFormatRow[] = await runQuery(true, window);
    let widenedTokens: string[] | null = null;

    // Layer 2 — semantic top-up when the keyword layer ran short.
    if (tokenOr.length > 0 && rows.length < FORMAT_RETRIEVAL_K) {
      const semantic = await searchFormatsSemantic(question, {
        nicheIds,
        excludeIds: rows.map((r) => r.id),
        limit: FORMAT_RETRIEVAL_K,
        timeWindow: window,
      });
      rows = [...rows, ...semantic];
    }

    // Layer 3 — corpus-first widening on a total keyword+semantic miss.
    if (rows.length === 0 && tokenOr.length > 0) {
      rows = await runQuery(false, window);
      if (rows.length > 0) {
        widenedTokens = Array.from(new Set([...descTokens, ...nameTokens]));
      }
    }
    return { rows, widenedTokens };
  };

  // Layer 4 — the TIME window is the outermost retry: prefer anything inside
  // the asked-for window (even a keyword miss widened within it) over anything
  // outside it, and only then fall back to older material, flagged.
  const window = filters.timeWindow ?? null;
  let outcome = await runPipeline(window);
  let outsideWindow = false;
  if (window && outcome.rows.length === 0) {
    const wider = await runPipeline(null);
    if (wider.rows.length > 0) {
      outcome = wider;
      outsideWindow = true;
    }
  }
  const { rows, widenedTokens } = outcome;

  const ranked = isPopularityRankedAsk(question)
    ? [...rows].sort(
        (a, b) =>
          formatPeakViews(b) - formatPeakViews(a) ||
          (formatTrendingSince(b)?.getTime() ?? 0) -
            (formatTrendingSince(a)?.getTime() ?? 0),
      )
    : rows;

  const items = ranked.slice(0, FORMAT_RETRIEVAL_K).map<AskFormatCitation>(
    (r, i) => ({
      kind: "format" as const,
      index: i + 1,
      formatId: r.id,
      name: r.name,
      description: r.description,
      nicheNames: r.niches
        .map((n) => n.niche?.name)
        .filter((name): name is string => Boolean(name)),
      exampleCount: r._count.exampleVideos,
      exampleVideos: r.exampleVideos.map((v) => ({
        id: v.id,
        platform: v.platform,
        postUrl: v.postUrl,
        thumbnailUrl: v.thumbnailUrl,
        viewCount: v.viewCount,
      })),
      trendingSince: formatTrendingSince(r)?.toISOString() ?? null,
      peakExampleViews: formatPeakViews(r),
      ...(outsideWindow && window
        ? {
            outsideRequestedWindow: true,
            requestedWindowLabel: window.label,
          }
        : {}),
    }),
  );
  return { items, widenedTokens, outsideWindow };
}

/**
 * Resolve the niche scope a campaign implies for FORMAT retrieval.
 *
 * `TrendingFormat` has no campaign relation, so "formats for Phrasly" is
 * answered through the campaign's ATTACHED popular creators
 * (`PublicCreator.popularCampaignId`) — the distinct niches those creators sit
 * in are the campaign's effective format scope. This is the fallback chain for
 * a campaign whose own `nicheId` is null (production 2026-07-31: 11 of 12
 * "Phrasly" campaign rows have no niche, while the attached creators do).
 * Empty `nicheIds` means the attached creators carry no niches either — the
 * caller then searches the whole published catalogue and the scope note says
 * the narrowing was impossible, keeping the answer honest instead of empty.
 */
export async function deriveCampaignNicheScope(
  campaignIds: readonly string[],
): Promise<{ nicheIds: string[]; nicheNames: string[] }> {
  const rows = await prisma.publicCreator.findMany({
    where: {
      isPopular: true,
      popularCampaignId: { in: [...campaignIds] },
      popularNicheId: { not: null },
    },
    select: {
      popularNicheId: true,
      popularNiche: { select: { name: true } },
    },
    distinct: ["popularNicheId"],
  });
  const nicheIds: string[] = [];
  const nicheNames: string[] = [];
  for (const r of rows) {
    if (!r.popularNicheId) continue;
    nicheIds.push(r.popularNicheId);
    if (r.popularNiche?.name) nicheNames.push(r.popularNiche.name);
  }
  return { nicheIds, nicheNames };
}

/**
 * Retrieve the top-K most relevant entities (videos, creators, formats) as
 * grounding context for a question. Runs in the (serverless) API route.
 *
 * Ordering bias:
 * - Question mentions a "format" / "template" intent token → formats first,
 *   then creators, then videos.
 * - Question mentions a "creator" / "who" intent token → creators first, then
 *   formats, then videos.
 * - Otherwise videos first (the historical default), then creators, then
 *   formats.
 *
 * When the primary pgvector path returns nothing for videos, falls back to a
 * plain ILIKE search across PublicCreatorVideo + TrendingFormatExampleVideo so
 * the agent always has something concrete to ground its answer in. The
 * "no results" branch only fires when ALL three retrieval paths (videos,
 * creators, formats) come back empty.
 *
 * @throws MissingOpenAIKeyError when embeddings are unavailable.
 */
export async function retrieveAskContext(
  question: string,
  filters: AskRetrievalFilters = {},
): Promise<AskRetrievalContext> {
  // ─── Intent narrowing ─────────────────────────────────────────────────────
  // The classified intent decides which retrieval paths RUN AT ALL. An
  // excluded entity type is never queried, so its rows cannot leak into the
  // citations or the prompt even by accident — the owner's rule is a scope
  // guarantee, not a rendering preference.
  const intent = classifyAskEntityIntent(question);
  const kinds = allowedEntityKinds(intent);
  const wantVideos = kinds.includes("video");
  const wantCreators = kinds.includes("creator");
  const wantFormats = kinds.includes("format");

  // Formats carry no campaign link of their own (TrendingFormat has no
  // campaign column), so a campaign-scoped FORMAT retrieval is scoped through
  // the campaign's ATTACHED creators' niches — the fallback chain the null-
  // niche "Phrasly" campaigns need (production 2026-07-31: 11 of 12 Phrasly
  // campaign rows carry `nicheId: null`, but the attached creators still have
  // niches). An explicitly requested nicheId always wins over the derivation.
  const emptyOutcome: AskSearchOutcome<never> = {
    items: [],
    widenedTokens: null,
  };
  const formatNicheScope =
    wantFormats && !filters.nicheId && (filters.campaignIds?.length ?? 0) > 0
      ? await deriveCampaignNicheScope(filters.campaignIds!)
      : null;

  // ─── Video retrieval, at ONE window setting ───────────────────────────────
  // The pre-existing two-step: pgvector first, PublicCreatorVideo keyword
  // fallback only when the vector path came back empty. Lifted into a function
  // purely so the TIME WINDOW can be the outer retry around BOTH steps —
  // anything inside the asked-for window, from either source, beats anything
  // outside it.
  const runVideoRetrieval = async (
    window: AskTimeWindow | null,
  ): Promise<{
    vector: TrendVideoSearchResult[];
    fallback: AskSearchOutcome<FallbackVideo> | null;
  }> => {
    if (!wantVideos) return { vector: [], fallback: null };
    const vector = await searchTrendVideos(question, {
      nicheId: filters.nicheId,
      limit: RETRIEVAL_K,
      // The popular-creator gate, applied in SQL by the same predicate
      // the Trending Now feed uses — never as a post-filter.
      popularCreatorsOnly: true,
      popularCampaignIds: filters.campaignIds,
      // A "most popular / top / best" question is answered by our own
      // viewCount column, not by cosine distance to the question text.
      orderBy: intent.popularityRanked ? "viewCount" : "similarity",
      // Time window on the CONTENT date — see SearchFilters#postedAfter.
      ...(window ? { postedAfter: window.start, postedBefore: window.end } : {}),
    });
    if (vector.length > 0) return { vector, fallback: null };
    const fallback = await popularCreatorVideoSearch(
      question,
      { ...filters, timeWindow: window },
      RETRIEVAL_K,
    );
    return { vector: [], fallback };
  };
  const videoRunIsEmpty = (run: {
    vector: TrendVideoSearchResult[];
    fallback: AskSearchOutcome<FallbackVideo> | null;
  }) => run.vector.length === 0 && (run.fallback?.items.length ?? 0) === 0;

  const askWindow = filters.timeWindow ?? null;

  // Run the enabled retrieval paths in parallel — they share no state.
  const [initialVideoRun, creatorOutcome, formatOutcome] = await Promise.all([
    runVideoRetrieval(askWindow),
    wantCreators
      ? searchCreators(question, filters)
      : Promise.resolve(emptyOutcome),
    wantFormats
      ? searchFormats(question, {
          ...filters,
          nicheIds:
            formatNicheScope && formatNicheScope.nicheIds.length > 0
              ? formatNicheScope.nicheIds
              : filters.nicheIds,
        })
      : Promise.resolve(emptyOutcome),
  ]);
  const creators = creatorOutcome.items;
  const formats = formatOutcome.items;

  // Nothing in the window → keep the corpus-first guarantee (never return
  // empty) but record that what follows is OLDER than what was asked for.
  let videoRun = initialVideoRun;
  let videosOutsideWindow = false;
  if (askWindow && wantVideos && videoRunIsEmpty(videoRun)) {
    const wider = await runVideoRetrieval(null);
    if (!videoRunIsEmpty(wider)) {
      videoRun = wider;
      videosOutsideWindow = true;
    }
  }
  const videoSearchResults = videoRun.vector;
  const videoWindowMarker: AskCitationWindowMarker =
    videosOutsideWindow && askWindow
      ? { outsideRequestedWindow: true, requestedWindowLabel: askWindow.label }
      : {};

  // Video citations: primary pgvector path, with PublicCreatorVideo +
  // TrendingFormatExampleVideo fallback when the corpus is empty. Track the
  // matching ranked source row so we can re-render the prompt block once the
  // final 1-based index is decided.
  type RankedVideo = {
    citation: AskVideoCitation;
    rendered: TrendVideoSearchResult;
  };
  let rankedVideos: RankedVideo[] = [];
  let videoWidenedTokens: string[] | null = null;
  let videoWeakMatchTokens: string[] | null = null;
  let videosBelowSimilarityFloor = false;

  if (videoSearchResults.length > 0) {
    // The similarity floor — see VIDEO_SEMANTIC_SIMILARITY_FLOOR. Skipped
    // entirely for a popularity-ranked ask: that query is ordered by
    // `viewCount DESC`, not by cosine distance, precisely because our own
    // numbers ARE the answer to "what are the most popular vids" — semantic
    // closeness to the question text is not what makes that set correct, and
    // flooring it would mark every such ask as widened and hand back the web
    // grant #1208 took away (the viewlify.app/totalviews.co answer).
    const floored = intent.popularityRanked
      ? { items: videoSearchResults, belowFloorOnly: false }
      : partitionVideosBySimilarityFloor(videoSearchResults);
    videosBelowSimilarityFloor = floored.belowFloorOnly;
    rankedVideos = floored.items.map((v) => ({
      citation: {
        kind: "video",
        index: 0, // re-numbered below
        trendVideoId: v.id,
        postUrl: v.postUrl,
        platform: v.platform,
        creatorHandle: v.creatorHandle,
        hook: v.hook,
        format: v.format,
        thumbnailUrl: v.thumbnailUrl,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        source: "TREND_VIDEO",
        ...videoWindowMarker,
      },
      rendered: v,
    }));
  } else if (wantVideos) {
    // Already run inside `runVideoRetrieval` above (possibly twice, once per
    // window setting) — read its outcome rather than re-querying.
    const fallback = videoRun.fallback ?? { items: [], widenedTokens: null };
    videoWidenedTokens = fallback.widenedTokens;
    videoWeakMatchTokens = fallback.weakMatchTokens ?? null;
    rankedVideos = fallback.items.map((v) => ({
      citation: {
        kind: "video",
        index: 0,
        trendVideoId: v.id,
        postUrl: v.postUrl,
        platform: v.platform,
        creatorHandle: v.creatorHandle,
        hook: v.hook,
        format: v.format,
        thumbnailUrl: v.thumbnailUrl,
        viewCount: v.viewCount,
        likeCount: v.likeCount,
        source: v.source,
        ...videoWindowMarker,
      },
      rendered: fallbackToSearchResult(v),
    }));
  }

  // Union of every path's widened tokens — the honesty channel: when a
  // keyword miss forced retrieval to the top of the scoped corpus, the answer
  // must say so instead of pretending the items matched those words.
  const widenedTokens = Array.from(
    new Set([
      ...(videoWidenedTokens ?? []),
      ...(creatorOutcome.widenedTokens ?? []),
      ...(formatOutcome.widenedTokens ?? []),
    ]),
  );

  // The structured twin of the prose above (see AskRetrievalContext#widened).
  // Any padding — a keyword miss that widened, a vector set entirely below the
  // similarity floor, or a result set hanging on one low-signal caption word —
  // means the citations are the top of the corpus rather than an answer, and
  // downstream must not read them as "the corpus answered".
  //
  // The vector clause is the load-bearing one. `widenedTokens` is only ever set
  // by the keyword/fallback paths, so without the floor a pgvector set of pure
  // semantic noise would still report `widened: false` and keep suppressing the
  // web tier — which is why Fix 1 and Fix 2 are one change and not two.
  const widened =
    widenedTokens.length > 0 ||
    videosBelowSimilarityFloor ||
    (videoWeakMatchTokens?.length ?? 0) > 0;

  // ─── Time-window honesty ──────────────────────────────────────────────────
  // The window is "satisfied" only when every ENABLED path that returned
  // anything returned it from INSIDE the window. A path that had to widen out
  // of the window makes the whole retrieval out-of-window as far as the answer
  // is concerned: the user asked one question about one period.
  //
  // Note what this deliberately does NOT do: it never feeds `widened` above.
  // `widened` drives `hasCorpusContext` in worker/inspiration-ask.ts, which
  // decides whether the WEB TOOL is granted — folding time-widening into it
  // would hand a web grant to corpus questions the 2026-07-29 fix took it away
  // from (see SOFT_FRESHNESS_PATTERNS). Being out of date is a labelling
  // problem, not a reason to go to the web behind the user's back.
  const timeWindowSatisfied = !(
    videosOutsideWindow ||
    creatorOutcome.outsideWindow === true ||
    formatOutcome.outsideWindow === true
  );
  const timeWindowContext: AskTimeWindowContext | null = askWindow
    ? {
        label: askWindow.label,
        kind: askWindow.kind,
        start: askWindow.start.toISOString(),
        end: askWindow.end.toISOString(),
        vague: askWindow.vague,
        satisfied: timeWindowSatisfied,
      }
    : null;

  const scopeNote = describeAskScope(intent, {
    campaignName: filters.campaignName,
    nicheName: filters.nicheName,
    widenedTokens: widenedTokens.length > 0 ? widenedTokens : null,
    videosBelowSimilarityFloor,
    weakMatchTokens: videoWeakMatchTokens,
    formatNicheSource:
      formatNicheScope && filters.campaignName
        ? {
            campaignName: filters.campaignName,
            nicheNames: formatNicheScope.nicheNames,
          }
        : null,
    timeWindow: askWindow
      ? {
          label: askWindow.label,
          range: describeAskTimeWindow(askWindow),
          vague: askWindow.vague,
          satisfied: timeWindowSatisfied,
        }
      : null,
  });

  // Every enabled source empty — caller treats this as the "no data" case.
  if (rankedVideos.length === 0 && creators.length === 0 && formats.length === 0) {
    return {
      citations: [],
      videoBlocks: [],
      contextBlocks: [],
      intent,
      scopeNote,
      // Nothing was retrieved, so nothing was padded. The caller's separate
      // `corpusEmpty` flag (app/api/inspiration/ask/route.ts) is what routes
      // this case to the web tier.
      widened: false,
      timeWindow: timeWindowContext,
    };
  }

  // Only the kinds the intent ALLOWS are stitched in, in the historical
  // video → creator → format order. For a single-entity intent this is a
  // one-element list, which is the whole point: the answer sees exactly the
  // entity type that was asked for and nothing else.
  const order = kinds;

  // Stitch the citations + prompt blocks together with a single 1-based
  // numbering that matches the order the agent sees them.
  const citations: AskCitation[] = [];
  const blocks: string[] = [];
  let n = 1;

  for (const kind of order) {
    if (kind === "video") {
      for (const rv of rankedVideos) {
        const cite: AskVideoCitation = { ...rv.citation, index: n };
        citations.push(cite);
        blocks.push(formatVideoBlock(rv.rendered, n, cite));
        n++;
      }
    } else if (kind === "creator") {
      for (const c of creators) {
        const cite: AskCreatorCitation = { ...c, index: n };
        citations.push(cite);
        blocks.push(formatCreatorBlock(cite));
        n++;
      }
    } else {
      for (const f of formats) {
        const cite: AskFormatCitation = { ...f, index: n };
        citations.push(cite);
        blocks.push(formatFormatBlock(cite));
        n++;
      }
    }
  }

  return {
    citations,
    videoBlocks: blocks,
    contextBlocks: blocks,
    intent,
    scopeNote,
    widened,
    timeWindow: timeWindowContext,
  };
}

/**
 * The static system prompt for the RAG agent, per model tier.
 *
 * Defaults to the strictly-grounded LOOKUP prompt — the conservative choice
 * for any caller that doesn't route tiers. The worker always passes the
 * classified tier explicitly (worker/inspiration-ask.ts).
 */
export function buildAskSystemPrompt(tier: AskModelTier = "lookup"): string {
  if (tier === "generative") return ASK_SYSTEM_PROMPT_GENERATIVE;
  if (tier === "creative") return ASK_SYSTEM_PROMPT_CREATIVE;
  return ASK_SYSTEM_PROMPT;
}

/**
 * Build the user prompt for the Claude CLI: the retrieved corpus context,
 * optionally followed by a section for user-provided (pasted-link) videos,
 * then the question. When there is no retrieved context, the worker should
 * not call the CLI at all — but this still produces a coherent prompt as a
 * safeguard.
 *
 * `userVideoBlocks` (lib/inspiration/ask-links.ts#formatUserVideoBlock) is
 * optional and additive — every existing caller that passes only 2 args
 * keeps its exact prior prompt shape. `contextNote` (also optional/additive)
 * threads in {@link ASK_EMPTY_CORPUS_NOTE} when the route found nothing to
 * retrieve — see that constant's doc.
 */
export function buildAskUserPrompt(
  question: string,
  videoBlocks: string[],
  userVideoBlocks: string[] = [],
  contextNote?: string,
): string {
  const context =
    videoBlocks.length > 0
      ? videoBlocks.join("\n\n")
      : "(no items were retrieved for this question)";
  const sections = [`Retrieved items:\n\n${context}`];
  if (contextNote) {
    sections.push(contextNote);
  }
  if (userVideoBlocks.length > 0) {
    sections.push(
      `User-provided videos (from links pasted in the question):\n\n${userVideoBlocks.join("\n\n")}`,
    );
    // Owner 2026-08-14: "if the person puts in a link and they say something
    // about getting script or transcript it should know to activate it still
    // and get the transcript."
    //
    // The transcript was ALREADY here — every pasted link is transcribed and
    // its text lands in the block above as `transcript:`. What was missing is
    // the INSTRUCTION. `aspect` has been computed by classifyAskEntityIntent
    // since it was written and had ZERO consumers anywhere in the codebase:
    // the agent was handed the script and never told to hand it back, so
    // under a research-agent prompt ("ground, cite, analyse") it summarised
    // the video instead of quoting it. This is that missing wire.
    if (wantsVerbatimScript(question)) {
      sections.push(ASK_VERBATIM_SCRIPT_NOTE);
    }
  }
  sections.push(`Question: ${question}`);
  return sections.join("\n\n");
}

/**
 * Words that mean the user wants a NEW script MADE, not the existing one read
 * back. `aspect === "script"` alone cannot tell these apart — it fires on the
 * noun, so "write me a script based on this video" scored identically to
 * "what's the script of this video" and got told "do not write a NEW script
 * in its style", which is the exact opposite of the request.
 *
 * NOT reusing CREATIVE_ASK_PATTERNS: that set contains /\bscript(s)?\b/
 * itself, so it matches every script question including pure retrieval, and
 * as a suppressor it would switch this feature off entirely.
 *
 * Kept TIGHT on purpose, because the two failure directions are not equally
 * bad. Suppressing wrongly returns a verbatim transcript to someone who
 * wanted a draft — they read the real script and re-ask. Firing wrongly is
 * the ORIGINAL owner-reported bug: they asked for the script and got a
 * summary or an invented one. So ambiguity falls to VERBATIM, and only an
 * unmistakable creation signal turns it off.
 */
/**
 * NEWNESS markers — these mean a new artifact, whatever the verb. Unambiguous
 * in a way the verbs are not: nothing that "is based on" / "is like this" /
 * "is an idea" can also be the existing transcript.
 */
const SCRIPT_NEWNESS_PATTERNS: readonly RegExp[] = [
  /\b(inspired by|in the style of|based (on|off)|version of|my own|similar to)\b/i,
  /\bidea(s)?\b/i,
  /\blike (this|that|it|these)\b/i,
  /\bfor (my|our) (niche|brand|product|audience|account)\b/i,
];

/**
 * Phrasings where a "creation" verb actually means TRANSCRIBE. "write out the
 * script" and "type up the transcript" are how people ask for the existing
 * words, not for a draft.
 */
const SCRIPT_DICTATION_PATTERNS: readonly RegExp[] = [
  /\b(write|type|spell|lay|set) (out|down|up)\b/i,
  /\bword for word\b/i,
  /\bverbatim\b/i,
];

/**
 * The ONLY nouns you cannot author for someone else. A video's TRANSCRIPT is
 * a record of what was already said, so "generate a transcript", "create a
 * transcript" and "make me a transcript" are retrieval however they are
 * phrased, and a creation verb beside one proves nothing.
 *
 * ⚠️ KEEP THIS LIST AS SHORT AS IT IS. It was briefly widened to include
 * voiceover, caption and dialogue on the theory that they are "the video's
 * words" — but in a posting product those are precisely the things a creator
 * asks the agent to WRITE. "write me captions for this video" and "write a
 * voiceover for this clip" were forced to dump the source transcript instead.
 * A noun belongs here only if authoring one is INCOHERENT, not merely
 * uncommon; voiceover/caption/dialogue/script are all ambiguous and are left
 * to the verb check below, which reads both directions correctly.
 */
const RETRIEVAL_ONLY_NOUN_PATTERNS: readonly RegExp[] = [
  /\btranscript(s|ion)?\b/i,
  /\btranscrib(e|es|ed|ing)\b/i,
];

/** Verbs that mean AUTHOR — only decisive once the checks above have passed. */
const SCRIPT_CREATION_PATTERNS: readonly RegExp[] = [
  /\b(write|rewrite|adapt|remix|draft|generate|create|compose)\b/i,
  /\bmake (me|us|a|an)\b/i,
  /\bcome up with\b/i,
];

/**
 * True when the question wants the EXISTING script read back verbatim: it
 * names a script/transcript/voiceover AND carries no signal that a new one
 * should be written. Exported so the distinction is testable on its own —
 * it is the whole difference between this feature working and inverting.
 */
export function wantsVerbatimScript(question: string): boolean {
  if (classifyAskEntityIntent(question).aspect !== "script") return false;

  // ORDER IS THE WHOLE ALGORITHM — each rung only decides the cases the rungs
  // above could not, and moving any of them changes real answers.
  //
  // 1. Newness wins outright. "write a script based on the transcript" names a
  //    retrieval noun AND a dictation-ish verb, and is still a creative ask.
  if (SCRIPT_NEWNESS_PATTERNS.some((re) => re.test(question))) return false;
  // 2. "write OUT the script" is dictation, not authoring — before the verbs.
  if (SCRIPT_DICTATION_PATTERNS.some((re) => re.test(question))) return true;
  // 3. You cannot author someone else's transcript, so a creation verb aimed
  //    at one ("generate a transcript") is still retrieval — before the verbs.
  if (RETRIEVAL_ONLY_NOUN_PATTERNS.some((re) => re.test(question))) return true;
  // 4. Only now, with the ambiguous noun "script" and no other signal, does a
  //    creation verb decide it.
  if (SCRIPT_CREATION_PATTERNS.some((re) => re.test(question))) return false;
  // 5. Nothing said "make me a new one" — read the existing one back.
  return true;
}

/**
 * Threaded in when the question asks for a SCRIPT/TRANSCRIPT and at least one
 * pasted link resolved — see {@link buildAskUserPrompt}.
 *
 * Deliberately says "already transcribed": without it the model treats a
 * request for a script as a request to WRITE one, and invents a script in the
 * style of the video rather than returning what was actually said. It also
 * forbids paraphrase, because a near-miss transcript is worse than none — the
 * user is going to reuse these words as a real script.
 */
export const ASK_VERBATIM_SCRIPT_NOTE = [
  "The user is asking for the SCRIPT/TRANSCRIPT of the video(s) they linked.",
  "Those videos have ALREADY been transcribed — the spoken words are in the",
  "`transcript:` field of each User-provided video above. Return that text",
  "VERBATIM, as the body of your answer. Do not summarise it, do not",
  "paraphrase it, and do not write a NEW script in its style. If a video's",
  "transcript is empty or missing, say so plainly for that video rather than",
  "inventing one. Any analysis the user also asked for goes AFTER the script.",
].join(" ");

/**
 * The grounded "no corpus hits" answer. No longer wired into
 * POST /api/inspiration/ask (2026-07-24 security-fix follow-up, verifier
 * finding M1) — a static refusal contradicted the owner's standing directive
 * that the agent must think/use the web instead of refusing just because the
 * internal index came back empty. Kept exported in case a future caller wants
 * a purely-synchronous "nothing retrieved" string; the live path now instead
 * enqueues the job with `corpusEmpty: true` (lib/queue.ts#InspirationAskJobData)
 * so the generative tier answers from trained knowledge + web research — see
 * `ASK_EMPTY_CORPUS_NOTE` below.
 */
export const ASK_NO_RESULTS_ANSWER =
  "I couldn't find any trending videos, creators, or formats in the corpus that match your question yet. " +
  "The trend index may still be filling in for this niche. Try again later or broaden your question.";

/**
 * Context note threaded into the GENERATIVE-tier prompt (via
 * `buildAskUserPrompt`'s `contextNote` param) when the route's retrieval
 * found nothing AND no video link was pasted (`corpusEmpty` on the job — see
 * lib/queue.ts#InspirationAskJobData). Tells the agent explicitly not to
 * treat the empty corpus as "no answer possible" and not to fabricate a [N]
 * citation for an item that was never retrieved; `classifyAskModelTier`'s
 * `emptyCorpus` option forces this case into the generative tier so the
 * WebSearch/WebFetch tools are actually available to back the answer.
 *
 * With the corpus-first retrieval guarantees (scope-token consumption +
 * widen-on-miss, 2026-07-31) this note now only fires when the corpus is
 * GENUINELY empty for the asked-for entity type — so it also carries the
 * honesty contract for that case: say the platform has nothing yet, then
 * supplement, and never let the web reinterpret a platform entity's name.
 */
export const ASK_EMPTY_CORPUS_NOTE =
  "The internal trend corpus returned no matches for this question/scope — " +
  "answer from trained knowledge and web research; do not cite corpus items. " +
  "Be honest about the substitution: open the answer by saying plainly that " +
  "RippleUGC's own corpus has nothing matching this yet, THEN give the best " +
  "outside answer you can. Never present web content as if it came from the " +
  "platform's own data, and if the question names one of the user's campaigns " +
  "or a platform entity, do not reinterpret that name as an unrelated web " +
  "product or company.";

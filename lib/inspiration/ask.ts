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
// Imported from ./diversify DIRECTLY, not through ./search's re-export: the
// cap is pure and must not depend on search.ts's embedding/Redis module graph.
import { creatorKey, MAX_ASK_VIDEOS_PER_CREATOR } from "./diversify";
import { EMBEDDING_DIMENSIONS, embedText, hasOpenAIKey } from "./openai";
import { toVectorLiteral } from "./format-description-embedding";
import {
  allowedEntityKinds,
  ASK_MAX_REQUESTED_COUNT,
  classifyAskEntityIntent,
  describeAskScope,
  extractAskCreatorHandles,
  isCorpusAnswerableAsk,
  isPopularityRankedAsk,
  isScriptAsk,
  parseAskRequestedCount,
  tokenizeAskQuestion,
  tokenizeAskQuestionForNames,
  type AskIntent,
  type AskRequestedCount,
} from "./ask-intent";
import {
  detectAskFormatPattern,
  rewriteAskVideoSearchQuery,
} from "./ask-format-query";
import { parseAskTimeWindow, type AskTimeWindow } from "./ask-time";
import {
  ASK_MAX_LADDER_PROBES,
  askRungLabel,
  buildAskSubjectLadder,
  buildAskTimeLadder,
  describeAskTimeWindow as describeRungWindow,
  isReportableAskFallback,
  type AskFallbackRung,
  type AskFallbackReport,
  type AskRungNames,
  type AskSubjectRung,
} from "./ask-fallback";

export type { AskEntityIntent, AskIntent } from "./ask-intent";
export {
  ASK_MAX_REQUESTED_COUNT,
  classifyAskEntityIntent,
  isCorpusAnswerableAsk,
  isPopularityRankedAsk,
  isScriptAsk,
  parseAskRequestedCount,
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
export {
  ASK_TIME_LADDER_DAYS,
  ASK_MAX_LADDER_PROBES,
  askRungLabel,
  buildAskSubjectLadder,
  buildAskTimeLadder,
  describeAskFallback,
  isReportableAskFallback,
  type AskFallbackRung,
  type AskFallbackReport,
  type AskSubjectRung,
} from "./ask-fallback";
import { formatHandle } from "@/lib/platform-display";

/**
 * Top-K entities retrieved as grounding context when the question names NO
 * number of its own.
 *
 * ⚠️ A DEFAULT, NOT A CAP — changed 2026-08-23. This was a hard pin, so "find
 * me 12 videos" retrieved eight and nothing anywhere said the number had been
 * changed. A stated count now drives retrieval up to
 * {@link ASK_MAX_REQUESTED_COUNT} (./ask-intent.ts#parseAskRequestedCount),
 * and the ceiling is DECLARED in the scope note when it binds. This constant
 * still governs every question that asked for no particular number, which is
 * almost all of them.
 */
export const RETRIEVAL_K = 8;
/** Creator citations added to the context when no count is stated. */
export const CREATOR_RETRIEVAL_K = 5;
/** Format citations added to the context when no count is stated. */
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

PLANNER WRITES. You have TWO write-shaped tools, not one.
- propose_planner_rows adds NEW rows, each with a reference video attached.
- unplan_planner_rows clears EMPTY planner rows (no footage) or takes the reference video off EXISTING rows (including a named UGC Deal such as Phrasly).
Add is not the only planner write. NEVER say you can only propose new rows. NEVER say the available planner action only proposes new rows. NEVER tell the creator to open the planner and detach by hand when unplan_planner_rows is available.
Both tools propose a confirm card first. Nothing is written until the creator presses Confirm. Do not delete or detach on the chat turn itself. If the [Planner row n] list is empty, say you found no matching rows to clear or detach.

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
  /**
   * Which SUBJECT rung of the fallback ladder produced this video — the deal
   * that was asked for, the niche one step out, or another niche entirely
   * (./ask-fallback.ts).
   *
   * ⛳ THE STRUCTURED HALF OF "SAY WHAT YOU DID". The scope note already makes
   * the ANSWER honest; this makes the CARD honest, so a creator can see "3 from
   * Phrasly this week, 4 from the AI-tools niche last month" without reading a
   * paragraph. Present ONLY when a fallback actually happened — a retrieval
   * that answered from the tightest scope has no provenance worth rendering,
   * and a chip on every citation would be noise that teaches people to ignore
   * the chip.
   */
  subjectRung?: AskSubjectRung;
  /**
   * The short human label for this video's rung — `"Phrasly deal · this week"`,
   * `"adapted from other niches · the last 30 days"`. Rendered verbatim by the
   * Sources rail AND copied onto the proposal card
   * (lib/inspiration/ask-proposal.ts#AskProposalItem.rungLabel), so the chat
   * answer and the thing the creator presses Confirm on cannot disagree about
   * where a video came from. Set exactly when `subjectRung` is.
   */
  rungLabel?: string;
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
   * The campaign this retrieval was narrowed to, EXACTLY as it is named in the
   * caller's own `Campaign.name` — or null when the question named none.
   *
   * ⛳ THE SAME VALUE THE ANSWER PROSE USES. `scopeNote` already tells the model
   * "restricted to your Phrasly deal", and the model then says so to the
   * creator. Before this existed the resolved campaign died inside
   * `app/api/inspiration/ask/route.ts` and never reached the worker, so
   * `propose_planner_rows` could only attach a deal when the MODEL chose to
   * repeat the name back in its tool arguments. It usually did not, and the
   * rows landed with no deal under an answer that had just promised one. The
   * claim and the write now come from one value.
   *
   * Optional on the wire because a job enqueued before this shipped won't
   * carry it; absent reads as "no campaign", which is the old behaviour.
   */
  campaignName?: string | null;
  /**
   * The structured account of a fallback climb — which rungs contributed how
   * many videos, whether any are adaptations, and whether the ladder ran out
   * short (./ask-fallback.ts#AskFallbackReport).
   *
   * NULL when the tightest scope answered on its own, which is the common case:
   * a ladder that never moved is not news, and reporting a fallback that did
   * not happen is the same dishonesty as hiding one that did. `scopeNote`
   * carries the prose form of the same value.
   */
  fallback?: AskFallbackReport | null;
  /**
   * ⛳ THE TIME-WINDOW HONESTY CHANNEL (V2, restored in the catch-up merge).
   *
   * NULL when the question named no window. Otherwise the window as asked for,
   * plus `satisfied: false` when NO enabled retrieval path could answer inside
   * it and every item returned is older. The cards and the prose both key off
   * this, so an answer about "this week" cannot be rendered over two-month-old
   * material without saying so.
   *
   * Deliberately NOT folded into `widened`: that flag decides whether the WEB
   * TOOL is granted (worker/inspiration-ask.ts), and being out of date is a
   * labelling problem, not a reason to go to the web behind the user's back.
   */
  timeWindow?: AskTimeWindowContext | null;
}

/**
 * Per-video transcript ceiling for a SCRIPT question.
 *
 * The arithmetic, so the next person raising this knows what it is sized
 * against: RETRIEVAL_K (8) videos x 1,200 chars = 9,600 chars of script,
 * ~2,400 tokens at the ~4-chars-per-token rule for English prose. That sits
 * well inside the budget the pasted-link path already spends on the SAME
 * prompt — MAX_ASK_VIDEO_LINKS (5) x MAX_TRANSCRIPT_PROMPT_CHARS (6,000) =
 * 30,000 chars — which is what ASK_LLM_TIMEOUT_MS (./ask-budgets.ts) was
 * tuned for. Raising this past 3,750 would break that equivalence and the
 * timeout would need re-measuring.
 *
 * A leading PREFIX rather than a middle or "most relevant" window: a
 * query-dependent excerpt would make the same video read differently for two
 * questions, and the hook — which is what a script request is usually after —
 * lives at the start anyway.
 */
export const ASK_SCRIPT_EXCERPT_CHARS = 1200;

/**
 * Format one retrieved video as a numbered context block for the prompt.
 *
 * `includeTranscript` is set ONLY for a script question
 * (./ask-intent.ts#isScriptAsk). Every other ask keeps the historical block
 * verbatim — hook, format, and a 300-char caption — because the alternative is
 * eight transcripts padding a prompt that asked for hooks. That is the "do not
 * make every answer a wall of transcript" rule, enforced here rather than left
 * to the model.
 *
 * A row with no stored transcript renders NO transcript line at all rather
 * than an empty one: an absent script must look absent, so the model reports
 * the gap instead of inventing words for it. ~24% of recent corpus rows have
 * no transcript (measured 2026-08-22), so this branch is load-bearing.
 */
export function formatVideoBlock(
  v: TrendVideoSearchResult,
  index: number,
  options: { includeTranscript?: boolean; marker?: AskCitationWindowMarker } = {},
): string {
  const stats = `${v.viewCount.toLocaleString()} views, ${v.likeCount.toLocaleString()} likes`;
  const lines = [
    `[${index}] Video — platform=${v.platform} creator=${formatHandle(v.creatorHandle)}`,
    `    posted: ${v.postedAt.toISOString().slice(0, 10)}`,
    `    format: ${v.format ?? "unknown"}`,
    `    hook: ${v.hook ?? "(none)"}`,
    `    caption: ${(v.caption ?? "(none)").slice(0, 300)}`,
    `    stats: ${stats}`,
  ];
  if (options.includeTranscript) {
    const full = v.transcript?.trim() ?? "";
    if (full.length > 0) {
      const truncated = full.length > ASK_SCRIPT_EXCERPT_CHARS;
      lines.push(
        `    script (transcript${truncated ? ", truncated" : ""}): ${full.slice(
          0,
          ASK_SCRIPT_EXCERPT_CHARS,
        )}`,
      );
    } else {
      lines.push(`    script: (no transcript stored for this video)`);
    }
  }
  {
    // ⚠ OUTSIDE <window>, on the block the model actually reads. Same line the
    // creator and format blocks carry — a card badged "outside this week" under
    // a prompt that never said so is how the answer ends up calling old
    // material current.
    const warn = windowMarkerLine(
      options.marker,
      v.postedAt.toISOString().slice(0, 10),
    );
    if (warn) lines.push(warn);
  }
  return lines.join("\n");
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

/** Format one retrieved creator as a numbered context block for the prompt. */
export function formatCreatorBlock(c: AskCreatorCitation): string {
  const handle = `${formatHandle(c.username)}`;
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
  /** ASR transcript when the row has one — see TrendVideoSearchResult. */
  transcript: string | null;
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
    transcript: v.transcript,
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
   * Multi-niche scope, derived from a campaign's attached creators (formats
   * carry no campaign link of their own — see `deriveCampaignNicheScope`).
   * Ignored when the explicit single `nicheId` filter is present (a user-chosen
   * niche always wins).
   *
   * Originally FORMAT-only; the video fallback ladder's `niche` rung
   * (./ask-fallback.ts) now uses the same field for the same reason — a deal's
   * niche scope is routinely more than one niche, and picking the first would
   * be picking arbitrarily.
   */
  nicheIds?: readonly string[];
  /**
   * Niches to EXCLUDE — the `cross-niche` rung of the video fallback ladder,
   * which is defined as popular videos from niches OTHER than the creator's.
   * Without it that rung would re-return the niche rung's own rows and the
   * "adapted from a different niche" label would be a false claim.
   *
   * Video retrieval only. Never set by a caller outside
   * `retrieveVideosWithRelaxations`.
   */
  excludeNicheIds?: readonly string[];
  /**
   * The instant "this week" is resolved against. Injectable so a test can pin
   * a window without depending on the wall clock; production never sets it and
   * ./ask-time.ts falls back to `new Date()`.
   */
  now?: Date;
  /**
   * Override the window parsed from the question text.
   *
   * `undefined` (the normal case) means PARSE THE QUESTION. `null` means the
   * caller has decided there is no time scope and retrieval must not narrow —
   * distinct from `undefined` precisely so "no window" cannot be confused with
   * "not specified", which is the same discriminated-union discipline
   * ./ask-time.ts#AskTimeWindowResolution uses.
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
  scope: VideoRetrievalScope = { timeWindow: null, requireTranscript: false },
): Promise<AskSearchOutcome<FallbackVideo>> {
  // Captions are free prose (looser floor); usernames are substring-matched
  // and use the stricter name floor — see ASK_NAME_TOKEN_MIN_LENGTH. Tokens
  // consumed by scope resolution (a matched campaign name) never become
  // keyword predicates — see AskRetrievalFilters.consumedTokens.
  const formatPattern = detectAskFormatPattern(question);
  const consumed = new Set([
    ...(filters.consumedTokens ?? []),
    ...(formatPattern?.consumedTokens ?? []),
  ]);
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
  // Format asks live on hook / transcript / format — leftover words like
  // "three" or "website" must not be required in the caption.
  const formatOr = (formatPattern?.needles ?? [])
    .map((n) => {
      let next = n;
      for (const token of consumed) {
        next = next.replace(new RegExp(`\\b${token}\\b`, "ig"), " ");
      }
      return next.replace(/\s+/g, " ").trim();
    })
    .filter((n) => n.length >= 3)
    .flatMap((n) => [
      { hook: { contains: n, mode: "insensitive" as const } },
      { transcript: { contains: n, mode: "insensitive" as const } },
      { format: { contains: n, mode: "insensitive" as const } },
    ]);
  const tokenOr = [...captionOr, ...usernameOr, ...formatOr];

  // The time window and the transcript requirement sit OUTSIDE `withTokens`
  // on purpose: the keyword widen-on-miss below re-runs without the token
  // predicates, and it must NOT also drop the user's time scope. Relaxing the
  // window is a separate, separately-announced decision made one level up in
  // `retrieveVideosWithRelaxations` — if it happened silently here, "this
  // week" would quietly return older videos on any keyword miss, which is
  // precisely the defect being fixed.
  const windowWhere = scope.timeWindow
    ? {
        postedAt: {
          gte: scope.timeWindow.start,
          // Half-open [start, end) — see ./ask-time.ts.
          lt: scope.timeWindow.end,
        },
      }
    : {};
  // `not: null` in SQL; blank-but-present transcripts are dropped in the
  // mapper below, because Prisma's `not: ""` on a nullable column is
  // null-unsafe and would silently drop every null row too.
  const transcriptWhere = scope.requireTranscript
    ? { transcript: { not: null } }
    : {};

  const runQuery = (withTokens: boolean) =>
    prisma.publicCreatorVideo.findMany({
      where: {
        ...(withTokens && tokenOr.length > 0 ? { OR: tokenOr } : {}),
        ...windowWhere,
        ...transcriptWhere,
        creator: {
          isPopular: true,
          ...(filters.nicheId
            ? { popularNicheId: filters.nicheId }
            : filters.nicheIds && filters.nicheIds.length > 0
              ? { popularNicheId: { in: [...filters.nicheIds] } }
              : {}),
          // The cross-niche rung. `notIn` alone would ALSO drop every creator
          // with no niche at all: SQL's `NULL NOT IN (...)` is NULL, i.e. not
          // true. A creator outside every named niche is exactly what this rung
          // wants, so an unclassified creator belongs in it, not out of it.
          ...(filters.excludeNicheIds && filters.excludeNicheIds.length > 0
            ? {
                OR: [
                  { popularNicheId: null },
                  { popularNicheId: { notIn: [...filters.excludeNicheIds] } },
                ],
              }
            : {}),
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
        transcript: true,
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

  const items = publicVideos
    // A row enriched with whitespace-only ASR output has no script, and SQL's
    // `not: null` cannot see that. Dropped here so a script question never
    // renders an empty transcript as if it were one.
    .filter(
      (r) => !scope.requireTranscript || (r.transcript?.trim().length ?? 0) > 0,
    )
    .map<FallbackVideo>((r) => ({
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
      transcript: r.transcript,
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
  limit: number = CREATOR_RETRIEVAL_K,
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
      take: limit,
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
  limit: number = FORMAT_RETRIEVAL_K,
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
      // The candidate pool must never be smaller than what will be sliced off
      // it, or a stated count above the pool would be clipped by the pool
      // instead of by the ceiling — the same silent clip, one layer down.
      take: Math.max(FORMAT_CANDIDATE_POOL, limit),
    });

  /** Layers 1-3 (keyword → semantic top-up → widen-on-miss) at ONE window
   *  setting. Unchanged in substance; only parameterised by the window. */
  const runPipeline = async (window: AskTimeWindow | null) => {
    let rows: AskFormatRow[] = await runQuery(true, window);
    let widenedTokens: string[] | null = null;

    // Layer 2 — semantic top-up when the keyword layer ran short.
    if (tokenOr.length > 0 && rows.length < limit) {
      const semantic = await searchFormatsSemantic(question, {
        nicheIds,
        excludeIds: rows.map((r) => r.id),
        limit,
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

  const items = ranked.slice(0, limit).map<AskFormatCitation>(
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
 * Resolve the niche scope a campaign implies, for BOTH format retrieval and
 * the video ladder's niche rung.
 *
 * ⛳ THE CAMPAIGN'S OWN `nicheId` WINS. It is one stable column that states
 * what the deal is about, and no creator row can widen it. Only when it is
 * null do we fall back to the UNION of the distinct niches of the campaign's
 * ATTACHED popular creators (`PublicCreator.popularCampaignId`).
 *
 * That order is not cosmetic. The union is as wide as the widest tag ANY
 * attached creator carries, so two mistagged rows out of fifteen turned the
 * Phrasly deal (own niche: Study) into a "Gambling, Study, Ai tool niche" OR,
 * and a Gambling video then legitimately answered a request for Study content.
 * Measured on production 2026-08-24: of 23 campaigns with attached popular
 * creators, 22 carry their own `nicheId`, 6 of those had a union WIDER than
 * it, and in every one of those 6 the extra niches were one or two stragglers
 * against a clear majority — no campaign is deliberately cross-niche.
 *
 * ⛔ NOT an intersection. Four production campaigns (Nook, Mosaic, Meshy Ai,
 * Mathgpt) have an own-niche that NO attached creator carries, so intersecting
 * would empty their scope and delete the niche rung entirely.
 *
 * Empty `nicheIds` means neither source knows a niche — the caller then
 * searches the whole published catalogue and the scope note says the narrowing
 * was impossible, keeping the answer honest instead of empty.
 */
export async function deriveCampaignNicheScope(
  campaignIds: readonly string[],
): Promise<{ nicheIds: string[]; nicheNames: string[] }> {
  const own = await prisma.campaign.findMany({
    where: { id: { in: [...campaignIds] }, nicheId: { not: null } },
    select: { nicheId: true, niche: { select: { name: true } } },
    distinct: ["nicheId"],
  });
  if (own.length > 0) {
    const nicheIds: string[] = [];
    const nicheNames: string[] = [];
    for (const c of own) {
      if (!c.nicheId) continue;
      nicheIds.push(c.nicheId);
      if (c.niche?.name) nicheNames.push(c.niche.name);
    }
    return { nicheIds, nicheNames };
  }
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


// ─── Video retrieval, and the relaxation ladder around it ───────────────────

/**
 * The two NARROWING predicates a question can add to video retrieval, beyond
 * the scope filters every ask already carries.
 *
 * Both can legitimately empty a non-empty corpus, which is why they are
 * modelled together: the ladder in `retrieveVideosWithRelaxations` needs to
 * drop them one at a time, in a stated order, and say which one it dropped.
 */
interface VideoRetrievalScope {
  /**
   * The resolved `[start, end)` interval a time phrase in the question named
   * (./ask-time.ts), or null when it named none. NULL IS THE DEFAULT AND IT
   * MATTERS: a question with no time cue must retrieve exactly as it did
   * before this existed. Silently narrowing an untimed question would be this
   * feature's own bug, mirrored.
   */
  timeWindow: AskTimeWindow | null;
  /** Require a stored transcript — set for a script question. */
  requireTranscript: boolean;
}

/** One retrieved video plus the row the prompt block is rendered from. */
interface RankedVideo {
  citation: AskVideoCitation;
  rendered: TrendVideoSearchResult;
}

/** What one attempt at video retrieval produced. */
interface VideoRetrievalResult {
  rankedVideos: RankedVideo[];
  widenedTokens: string[] | null;
  weakMatchTokens: string[] | null;
  belowSimilarityFloor: boolean;
}

const EMPTY_VIDEO_RETRIEVAL: VideoRetrievalResult = {
  rankedVideos: [],
  widenedTokens: null,
  weakMatchTokens: null,
  belowSimilarityFloor: false,
};

/**
 * One-shot "we already said embeddings are down" latch, per ask.
 *
 * The ladder can probe up to ASK_MAX_LADDER_PROBES times and every probe hits
 * the same dead endpoint, so without this the log carries one identical line
 * per rung and reads like several different faults.
 */
interface SemanticSkipNotice {
  logged: boolean;
}

/**
 * ONE attempt at video retrieval under a given scope: the pgvector path, its
 * similarity floor, and the keyword fallback when the vector path is empty.
 *
 * Lifted out of `retrieveAskContext` (where it was inline) for one reason:
 * the ladder above it has to run this whole sequence more than once. Behaviour
 * is unchanged from the inline version when `scope` narrows nothing.
 *
 * ─── An unavailable embedding provider is a DEGRADE, not a 500 ─────────────
 * `searchTrendVideos` throws whenever the query cannot be embedded — no key
 * (`MissingOpenAIKeyError`), a 401/404 from a host with no embedding model, a
 * network fault. That throw used to escape all the way to the route, which
 * answered 500 "The Ask assistant failed to start", so the whole agent died
 * over the ranking layer of ONE of its three retrieval paths. The keyword +
 * view-count path below (`popularCreatorVideoSearch`) needs no embedding at
 * all and is already this function's fallback for an empty vector result — so
 * an embedding failure takes the same exit, exactly as `searchFormats`'s
 * semantic layer already degrades ("[ask] semantic format retrieval skipped").
 * The ask answers with a keyword-grounded corpus instead of nothing.
 */
async function retrieveVideosOnce(
  question: string,
  filters: AskRetrievalFilters,
  intent: AskIntent,
  scope: VideoRetrievalScope,
  limit: number,
  embedding: readonly number[] | null = null,
  notice: SemanticSkipNotice = { logged: false },
): Promise<VideoRetrievalResult> {
  let videoSearchResults: TrendVideoSearchResult[] = [];
  try {
    videoSearchResults = await searchTrendVideos(
      rewriteAskVideoSearchQuery(question),
      {
      nicheId: filters.nicheId,
      nicheIds: filters.nicheIds,
      excludeNicheIds: filters.excludeNicheIds,
      // Embedded ONCE by the ladder and reused across every rung — see
      // SearchFilters#embedding. Null on the single-rung path, where
      // `searchTrendVideos` embeds exactly as it always did.
      embedding: embedding ?? undefined,
      limit,
      // The popular-creator gate, applied in SQL by the same predicate
      // the Trending Now feed uses — never as a post-filter.
      popularCreatorsOnly: true,
      popularCampaignIds: filters.campaignIds,
      // THE FIX: the parsed window becomes a WHERE clause on `postedAt`, not a
      // sentence in the prompt. Before this, a time phrase only picked a model
      // tier (SOFT_FRESHNESS_PATTERNS) and retrieval searched the whole corpus.
      // SPREAD, not `postedAfter: undefined`. An untimed question must send a
      // byte-identical query to the pre-window code — and `{ postedAfter:
      // undefined }` still HAS the key, which is what a caller inspecting the
      // args sees. Same convention as `postedAtWindowFilter` returning `{}`.
      ...(scope.timeWindow
        ? {
            postedAfter: scope.timeWindow.start,
            postedBefore: scope.timeWindow.end,
          }
        : {}),
      requireTranscript: scope.requireTranscript,
      // A "most popular / top / best" question is answered by our own
      // viewCount column, not by cosine distance to the question text.
      orderBy: intent.popularityRanked ? "viewCount" : "similarity",
    });
  } catch (err) {
    // Logged ONCE per ask — see SemanticSkipNotice. The message carries the
    // status and (for an HTTP failure) the host that refused, so the next
    // reader sees "no embedding model at <host>", not a bare 401.
    if (!notice.logged) {
      notice.logged = true;
      console.warn(
        "[ask] semantic video retrieval skipped:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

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
    return {
      rankedVideos: floored.items.map((v) => ({
        citation: {
          kind: "video",
          index: 0, // re-numbered by the caller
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
        },
        rendered: v,
      })),
      widenedTokens: null,
      weakMatchTokens: null,
      belowSimilarityFloor: floored.belowFloorOnly,
    };
  }

  const fallback = await popularCreatorVideoSearch(
    question,
    filters,
    limit,
    scope,
  );
  return {
    rankedVideos: fallback.items.map((v) => ({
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
      },
      rendered: fallbackToSearchResult(v),
    })),
    widenedTokens: fallback.widenedTokens,
    weakMatchTokens: fallback.weakMatchTokens ?? null,
    belowSimilarityFloor: false,
  };
}

/**
 * Embed the question ONCE for a laddered retrieval.
 *
 * Returns null on every failure — no key, an embed error, a wrong-length
 * vector — and null simply means each probe embeds for itself, i.e. the exact
 * pre-ladder behaviour. In particular the `MissingOpenAIKeyError` contract is
 * untouched: it is still `searchTrendVideos` that throws it, so the route's
 * 503 branch (app/api/inspiration/ask/route.ts) fires from the same place it
 * always did rather than from a new one here.
 */
async function askQueryEmbedding(
  question: string,
): Promise<readonly number[] | null> {
  if (!hasOpenAIKey()) return null;
  try {
    const embedding = await embedText(
      rewriteAskVideoSearchQuery(question).trim(),
    );
    return embedding && embedding.length === EMBEDDING_DIMENSIONS
      ? embedding
      : null;
  } catch {
    return null;
  }
}

/** A completed video retrieval, plus which narrowings survived it. */
interface VideoRetrievalOutcome extends VideoRetrievalResult {
  /** The window that was actually APPLIED to the query, if any. */
  appliedTimeWindow: AskTimeWindow | null;
  /** The window that matched nothing and had to be dropped, if any. */
  widenedTimeWindow: AskTimeWindow | null;
  /** True when a script question had to drop its transcript requirement. */
  widenedScripts: boolean;
  /**
   * The structured account of the climb, or null when the tightest scope
   * answered on its own — see AskRetrievalContext#fallback.
   */
  fallback: AskFallbackReport | null;
}

/** How the ladder is allowed to climb for this particular ask. */
interface VideoLadderPlan {
  /**
   * The count the CREATOR stated, or null when they named none.
   *
   * ⛳ THE PARTIAL-FILL SWITCH, AND THE COST CONTROL. With a target the ladder
   * keeps climbing while it is short; with null it keeps the historical
   * behaviour and advances only past an EMPTY rung. `RETRIEVAL_K` is
   * deliberately NOT used as a target: it is a default ceiling, almost every
   * ask retrieves fewer than eight items, and treating it as a goal would fire
   * the whole ladder on essentially every question.
   */
  target: number | null;
  /** The subject rungs to walk, tightest first (./ask-fallback.ts). */
  subjectRungs: readonly AskSubjectRung[];
  /**
   * The deal's niche scope, resolved LAZILY: it costs a query, and the common
   * case never leaves the first subject rung. Memoised by the caller.
   */
  nicheScope: () => Promise<{ nicheIds: string[]; nicheNames: string[] }>;
  /** One embedding, reused by every probe — see SearchFilters#embedding. */
  embedding: readonly number[] | null;
}

/**
 * Video retrieval with a ladder of RELAXATIONS, each one announced.
 *
 * ─── Why a ladder and not a filter ──────────────────────────────────────────
 * "What is trending this week" against a week with no rows has exactly three
 * possible answers, and only one of them is a bug:
 *   1. "nothing this week" — honest;
 *   2. older videos, clearly labelled as outside the week — honest;
 *   3. older videos presented as this week's — the worst outcome there is,
 *      and the one the pre-fix code produced for every timed question,
 *      because retrieval was never filtered at all.
 * This function produces (2) whenever the corpus holds anything at all, and
 * lets the existing empty-corpus path produce (1) when it does not. It never
 * produces (3): a dropped window is reported on `widenedTimeWindow`, a MIXED
 * result is reported on `fallback`, and the scope note is required to open the
 * answer by saying which items came from where.
 *
 * ─── ⛳ THE ORDER OF RELAXATION, STATED ONCE ────────────────────────────────
 * Three things can give way, and they give way in this order:
 *
 *   1. THE TRANSCRIPT REQUIREMENT, first. A calendar window and a deal are
 *      things the creator typed; the transcript requirement is our own
 *      inference about what "scripts" needs. Our inference gives way before
 *      the creator's words do. Once dropped it STAYS dropped — re-imposing it
 *      at the next rung would double the probes to re-learn what we know.
 *   2. THE TIME WINDOW, next — day → week → 2 weeks → month → quarter → year →
 *      no window (./ask-fallback.ts#ASK_TIME_LADDER_DAYS).
 *   3. THE SUBJECT, last — deal → niche → other niches (adaptation material).
 *
 * Time before subject is the owner's "whatever direction is needed" resolved
 * deliberately: a slightly older video from the creator's OWN deal is a better
 * model to copy than a fresh video from somebody else's. The whole time ladder
 * is therefore walked inside each subject rung before the subject moves.
 *
 * ─── PARTIAL FILL ───────────────────────────────────────────────────────────
 * Rungs ACCUMULATE, deduplicated by video id, and the rung each video came
 * from is recorded at first sight. Asked for 7 with 3 in the deal this week,
 * the answer is those 3 plus 4 drawn from the next rung that has any — never 3
 * alone, and never 7 pretending to be from the deal.
 *
 * ─── The existing widen-on-miss is a SEPARATE, inner mechanism ──────────────
 * `popularCreatorVideoSearch` already widens past KEYWORDS that matched
 * nothing, and it keeps doing so inside every probe here. This ladder never
 * touches keywords; that layering is deliberate, so a keyword miss can never
 * silently take the creator's time or deal scope down with it.
 */
async function retrieveVideosWithRelaxations(
  question: string,
  filters: AskRetrievalFilters,
  intent: AskIntent,
  want: VideoRetrievalScope,
  limit: number,
  plan: VideoLadderPlan,
): Promise<VideoRetrievalOutcome> {
  const timeRungs = buildAskTimeLadder(want.timeWindow, { now: filters.now });

  /** One retrieved video, tagged with the rung that produced it. */
  type Pick = {
    rv: RankedVideo;
    subject: AskSubjectRung;
    window: AskTimeWindow | null;
  };
  const picked: Pick[] = [];
  /**
   * Videos held back by the per-creator cap, in the order they were retrieved.
   * NOT discarded: if the whole ladder runs out still short, these fill the
   * remainder rather than the ask returning two videos for a seven-video
   * question — see MAX_ASK_VIDEOS_PER_CREATOR.
   */
  const overflow: Pick[] = [];
  /** Videos already committed to `picked`, per creator. */
  const perCreator = new Map<string, number>();
  const seen = new Set<string>();

  let requireTranscript = want.requireTranscript;
  let widenedScripts = false;
  let widenedTokens: string[] | null = null;
  let weakMatchTokens: string[] | null = null;
  let belowSimilarityFloor = false;
  let probes = 0;
  let nicheScope: { nicheIds: string[]; nicheNames: string[] } | null = null;
  // Shared by every probe below so a dead embedding endpoint is reported once
  // for the ask, not once per rung — see SemanticSkipNotice.
  const semanticNotice: SemanticSkipNotice = { logged: false };

  // With a stated count the ladder fills to it; without one, the first rung
  // that produces anything at all wins — the pre-existing behaviour, verbatim.
  const enough = () =>
    plan.target !== null ? picked.length >= plan.target : picked.length > 0;

  outer: for (const subject of plan.subjectRungs) {
    // ─── The subject rung's filters ──────────────────────────────────────────
    // `deal` and `any` are the scope the caller already resolved. The two wider
    // rungs are derived from the deal's niches, which is why the lookup is
    // deferred to here: the common ask never reaches them.
    let rungFilters: AskRetrievalFilters = filters;
    if (subject === "deal-any-niche") {
      // ⛳ THE DEAL SURVIVES, THE NICHE DOES NOT. Rung 0 was
      // `campaign AND niche`; this is the SAME campaign with the niche
      // narrowing dropped, tried before the campaign itself is given up.
      //
      // The niche lives on `PublicCreator.popularNicheId` — the CREATOR — and
      // never on the video, so `campaign AND niche` is not "this deal's videos
      // about X", it is "the subset of this deal's creators we happened to tag
      // X". Measured on production 2026-08-24: that intersection was 1 of
      // Phrasly's 15 creators, and it hid 117 videos posted that week whose top
      // row had 659,100 views. See ./ask-fallback.ts#AskSubjectRung.
      rungFilters = { ...filters, nicheId: undefined, nicheIds: undefined };
    } else if (subject === "niche" || subject === "cross-niche") {
      nicheScope ??= await plan.nicheScope();
      const scopedNicheIds = filters.nicheId
        ? [filters.nicheId]
        : nicheScope.nicheIds;
      if (subject === "niche") {
        // Nothing to widen INTO — a deal whose attached creators carry no
        // niches has no niche rung, and inventing one by dropping the deal
        // filter would silently relabel a corpus-wide sweep as "your niche".
        if (scopedNicheIds.length === 0) continue;
        rungFilters = {
          ...filters,
          campaignIds: undefined,
          nicheIds: filters.nicheId ? undefined : scopedNicheIds,
        };
      } else {
        rungFilters = {
          ...filters,
          campaignIds: undefined,
          nicheId: undefined,
          nicheIds: undefined,
          excludeNicheIds:
            scopedNicheIds.length > 0 ? scopedNicheIds : undefined,
        };
      }
    }

    for (const window of timeRungs) {
      if (probes >= ASK_MAX_LADDER_PROBES) break outer;
      probes++;
      let result = await retrieveVideosOnce(
        question,
        rungFilters,
        intent,
        { timeWindow: window, requireTranscript },
        limit,
        plan.embedding,
        semanticNotice,
      );

      // Relaxation 1 — our inference before the creator's words. Once dropped
      // it stays dropped for every later rung.
      if (result.rankedVideos.length === 0 && requireTranscript) {
        if (probes >= ASK_MAX_LADDER_PROBES) break outer;
        probes++;
        const relaxed = await retrieveVideosOnce(
          question,
          rungFilters,
          intent,
          { timeWindow: window, requireTranscript: false },
          limit,
          plan.embedding,
          semanticNotice,
        );
        if (relaxed.rankedVideos.length > 0) {
          requireTranscript = false;
          widenedScripts = true;
          result = relaxed;
        }
      }

      if (result.rankedVideos.length === 0) continue;

      // The inner honesty flags belong to the FIRST probe that actually
      // returned rows: a later rung's keyword miss says nothing new about a set
      // the earlier rung already answered.
      widenedTokens ??= result.widenedTokens;
      weakMatchTokens ??= result.weakMatchTokens;
      belowSimilarityFloor ||= result.belowSimilarityFloor;

      for (const rv of result.rankedVideos) {
        if (seen.has(rv.citation.trendVideoId)) continue;
        seen.add(rv.citation.trendVideoId);
        // ─── The per-creator cap, applied INSIDE the climb ──────────────────
        // Held-back videos do NOT count toward `enough()`, so a rung that holds
        // seven videos from one creator still reads as SHORT and the ladder
        // keeps climbing to find other creators. That ordering is the whole
        // point: capping after the climb would let the first rung satisfy the
        // count with one account and the ladder would never run.
        const key = creatorKey(rv.citation.creatorHandle);
        const taken = perCreator.get(key) ?? 0;
        if (taken >= MAX_ASK_VIDEOS_PER_CREATOR) {
          overflow.push({ rv, subject, window });
          continue;
        }
        perCreator.set(key, taken + 1);
        picked.push({ rv, subject, window });
        // ⚠️ ONLY a STATED count stops mid-rung. With no target, `enough()` is
        // "anything at all", and breaking on it here would keep the first video
        // of the rung and throw the other seven away — the whole probe's result
        // set is the answer in that case, exactly as it was before the ladder.
        if (plan.target !== null && picked.length >= plan.target) break;
      }
      if (enough()) break outer;
    }
  }

  // ─── The cap is a preference, not a filter ──────────────────────────
  // The ladder is exhausted and we are still short, so the scope genuinely does
  // not hold other creators. Fill the remainder from the held-back videos
  // rather than returning short — a niche with ONE indexed creator must still
  // answer "give me 7" with seven — and record how many it took so the scope
  // note SAYS the cap bound (AskFallbackReport#pastCreatorCap).
  //
  // ⛳ The fill target with NO stated count is everything retrieved, not
  // `limit`. An uncounted ask never fires the ladder (that is the merged cost
  // control), so there are no other creators' videos to reach for and the cap
  // can only REORDER what one probe already returned. Filling to `limit` there
  // would turn a ceiling into a goal — the exact mistake VideoLadderPlan#target
  // exists to avoid.
  const fillTo = Math.min(
    plan.target ?? picked.length + overflow.length,
    limit,
  );
  const usedOverflow = overflow.slice(0, Math.max(0, fillTo - picked.length));
  const kept = [...picked, ...usedOverflow].slice(0, limit);

  // ─── What the climb has to declare ─────────────────────────────────────────
  // `appliedTimeWindow` and `widenedTimeWindow` keep their exact prior meaning:
  // the window held for EVERYTHING, or it held for NOTHING. A partial fill is
  // neither, and says so through `fallback` instead — announcing "time filter
  // applied" over a mixed set would be the very claim this path exists to stop.
  const wanted = want.timeWindow;
  const fromWantedWindow = kept.filter((p) => p.window === wanted).length;
  const appliedTimeWindow =
    wanted && kept.length > 0 && fromWantedWindow === kept.length
      ? wanted
      : null;
  const widenedTimeWindow =
    wanted && kept.length > 0 && fromWantedWindow === 0 ? wanted : null;

  const names: AskRungNames = {
    dealName: filters.campaignName ?? null,
    nicheNames:
      nicheScope && nicheScope.nicheNames.length > 0
        ? nicheScope.nicheNames
        : filters.nicheName
          ? [filters.nicheName]
          : [],
  };

  // Group CONSECUTIVE videos sharing a rung — the list is already in rung
  // order, so this is the "3 from here, then 4 from there" breakdown.
  const rungs: Array<{ -readonly [K in keyof AskFallbackRung]: AskFallbackRung[K] }> = [];
  for (const p of kept) {
    const label = askRungLabel(p.subject, p.window, names);
    const last = rungs[rungs.length - 1];
    if (last && last.label === label) {
      last.count++;
      continue;
    }
    rungs.push({
      subject: p.subject,
      time: p.window ? describeRungWindow(p.window) : null,
      label,
      count: 1,
    });
  }

  const report: AskFallbackReport = {
    requested: plan.target,
    delivered: kept.length,
    rungs,
    short: plan.target !== null && kept.length < plan.target,
    adapted: kept.some((p) => p.subject === "cross-niche"),
    // Rung 0 is the exact deal AND the exact window the creator named. A set
    // drawn entirely from one WIDER rung is still a total fallback — see
    // AskFallbackReport#relaxed.
    relaxed: kept.some(
      (p) => p.subject !== plan.subjectRungs[0] || p.window !== timeRungs[0],
    ),
    pastCreatorCap: usedOverflow.length,
  };

  return {
    rankedVideos: kept.map((p) =>
      isReportableAskFallback(report)
        ? {
            ...p.rv,
            citation: {
              ...p.rv.citation,
              subjectRung: p.subject,
              rungLabel: askRungLabel(p.subject, p.window, names),
            },
          }
        : p.rv,
    ),
    widenedTokens,
    weakMatchTokens,
    belowSimilarityFloor,
    appliedTimeWindow,
    widenedTimeWindow,
    widenedScripts,
    fallback: isReportableAskFallback(report) ? report : null,
  };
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
 * Unavailable embeddings no longer throw out of here: every semantic layer
 * (video AND format) degrades to its keyword path and logs the skip once, so
 * an ask still answers from the corpus it can reach. See
 * `retrieveVideosOnce`.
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
  //
  // Memoised because BOTH consumers want it and neither should pay twice: the
  // FORMAT path needs it up front, while the video fallback ladder needs it
  // only if it ever leaves the deal rung (./ask-fallback.ts) — which the common
  // ask never does.
  let campaignNichePromise: Promise<{
    nicheIds: string[];
    nicheNames: string[];
  }> | null = null;
  const campaignNicheScope = () => {
    campaignNichePromise ??=
      (filters.campaignIds?.length ?? 0) > 0
        ? deriveCampaignNicheScope(filters.campaignIds!)
        : Promise.resolve({ nicheIds: [], nicheNames: [] });
    return campaignNichePromise;
  };
  const formatNicheScope =
    wantFormats && !filters.nicheId && (filters.campaignIds?.length ?? 0) > 0
      ? await campaignNicheScope()
      : null;

  // ─── Time scope ───────────────────────────────────────────────────────────
  // "What is trending THIS WEEK" is a claim about a date range, and until now
  // the phrase only chose a model tier (SOFT_FRESHNESS_PATTERNS) while
  // retrieval searched the entire corpus — so the agent answered a "this week"
  // question with a two-month-old format. The phrase is parsed into a real
  // `[start, end)` interval here and pushed into the WHERE clause below.
  //
  // Videos only, deliberately. `postedAt` is a property of a video; a CREATOR
  // has no posted date, and a FORMAT's recency lives on a different column
  // with different semantics (`lastTrendingAt` — when the format was last
  // confirmed trending, not when anything was posted). Narrowing those two on
  // a video's date field would invent a filter the data does not support.
  const timeWindow = filters.timeWindow === undefined
    ? parseAskTimeWindow(question, { now: filters.now }).window
    : filters.timeWindow;
  // A script question wants the spoken words, so prefer rows that HAVE them.
  const scriptMode = isScriptAsk(question);

  // ─── How many ────────────────────────────────────────────────────────────
  // "Find me 12 videos" used to retrieve eight, because RETRIEVAL_K was a pin
  // rather than a default. The stated count now drives every retrieval path —
  // videos, creators AND formats — because "show me 12 creators" was clipped
  // by CREATOR_RETRIEVAL_K in exactly the same silent way, and fixing only the
  // path the report named would leave its two siblings broken.
  //
  // `requestedCount` is threaded to the scope note ONLY when the ceiling
  // bound; an honoured count needs no announcement.
  const requestedCount = parseAskRequestedCount(question);
  const videoLimit = requestedCount?.resolved ?? RETRIEVAL_K;
  const creatorLimit = requestedCount?.resolved ?? CREATOR_RETRIEVAL_K;
  const formatLimit = requestedCount?.resolved ?? FORMAT_RETRIEVAL_K;

  // ─── The fallback ladder ─────────────────────────────────────────────────
  // SUBJECT rungs exist only where there is a scope to relax: a deal rung when
  // the question named a deal, a niche rung when a niche is known or derivable
  // from that deal's attached creators, and the cross-niche ADAPTATION rung
  // above whichever of those exist. A question that narrowed nothing gets the
  // one-rung `["any"]` ladder and behaves exactly as it did before.
  const subjectRungs = buildAskSubjectLadder({
    hasDeal: (filters.campaignIds?.length ?? 0) > 0,
    hasNiche:
      Boolean(filters.nicheId) || (filters.campaignIds?.length ?? 0) > 0,
    // A niche narrows the DEAL rung only when one was actually resolved — from
    // the prose (`matchAskNiche`) or the inspiration page's filter UI. Without
    // it rung 0 is already the bare campaign and there is nothing to relax, so
    // the extra rung is not built and the probe count is unchanged.
    nicheNarrowsDeal: Boolean(filters.nicheId),
  });
  // TIME rungs are only plural when the question NAMED a window; an untimed
  // ask has a one-rung `[null]` ladder. Multiplied out, this is how many probes
  // the ask could possibly spend — and the ONLY case worth paying one shared
  // embedding for up front (see SearchFilters#embedding).
  const laddered =
    wantVideos &&
    (subjectRungs.length > 1 ||
      buildAskTimeLadder(timeWindow, { now: filters.now }).length > 1);
  const sharedEmbedding = laddered ? await askQueryEmbedding(question) : null;

  // Run the enabled retrieval paths in parallel — they share no state.
  const [videoOutcome, creatorOutcome, formatOutcome] = await Promise.all([
    wantVideos
      ? retrieveVideosWithRelaxations(
          question,
          filters,
          intent,
          { timeWindow, requireTranscript: scriptMode },
          videoLimit,
          {
            // Partial fill is driven by a count the CREATOR stated. See
            // VideoLadderPlan#target for why RETRIEVAL_K is not a target.
            target: requestedCount?.resolved ?? null,
            subjectRungs,
            nicheScope: campaignNicheScope,
            embedding: sharedEmbedding,
          },
        )
      : Promise.resolve({
          ...EMPTY_VIDEO_RETRIEVAL,
          appliedTimeWindow: null,
          widenedTimeWindow: null,
          widenedScripts: false,
          fallback: null,
        }),
    wantCreators
      ? searchCreators(question, filters, creatorLimit)
      : Promise.resolve(emptyOutcome),
    wantFormats
      ? searchFormats(
          question,
          {
            ...filters,
            nicheIds:
              formatNicheScope && formatNicheScope.nicheIds.length > 0
                ? formatNicheScope.nicheIds
                : filters.nicheIds,
          },
          formatLimit,
        )
      : Promise.resolve(emptyOutcome),
  ]);
  const creators = creatorOutcome.items;
  const formats = formatOutcome.items;

  // Video citations come from `retrieveVideosWithRelaxations` above: the
  // pgvector path, its similarity floor, the keyword fallback, and the
  // time/transcript relaxation ladder, all already resolved.
  const rankedVideos = videoOutcome.rankedVideos;
  const videoWidenedTokens = videoOutcome.widenedTokens;
  const videoWeakMatchTokens = videoOutcome.weakMatchTokens;
  const videosBelowSimilarityFloor = videoOutcome.belowSimilarityFloor;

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
  //
  // A dropped TIME WINDOW and a dropped TRANSCRIPT requirement join the same
  // channel, for the same reason: in both cases the retrieved rows are not the
  // thing that was asked for. A window that HELD is not padding — it is the
  // filter working — so it deliberately does not set this.
  //
  // ⛳ A PARTIAL FALLBACK FILL DELIBERATELY DOES NOT SET THIS EITHER. When 3 of
  // 7 videos came from the deal in the week that was asked for, the corpus
  // genuinely answered — it just did not answer ENOUGH. Marking that widened
  // would hand the question back to the web tier and let outside content crowd
  // out citations that are exactly right, which is the failure #1208 removed.
  // `fallback` is the honesty channel for a mixed set; `widened` stays the
  // channel for "these items are not an answer at all".
  const widened =
    widenedTokens.length > 0 ||
    videosBelowSimilarityFloor ||
    (videoWeakMatchTokens?.length ?? 0) > 0 ||
    videoOutcome.widenedTimeWindow !== null ||
    videoOutcome.widenedScripts;

  // ─── TOTAL MISS vs PARTIAL MISS (owner report 2026-08-16) ─────────────────
  // Widen-on-miss (#1208) is right when the subject matched and the corpus was
  // thin — the items are the right subject, just older, and the window label
  // says so. It is WRONG when the subject matched nothing, because then the
  // widened set is the top of the unfiltered corpus and the two cases look
  // identical on screen: eight unrelated videos, each honestly badged "Outside
  // this week", answering neither half of the question.
  //
  // The distinguisher, and it is true by construction rather than guessed: the
  // question carried subject words, NONE of them resolved to a campaign, a
  // niche or a creator handle, and no other honesty channel fired. A question
  // with no subject words at all ("what's trending this week?") is genuinely
  // answered by the corpus top, so it must stay silent here.
  // A format-pattern ask already named its subject (the hook / listicle).
  // Leftover words like "three" / "website" are format descriptors, not an
  // unmatched niche/campaign/creator — treating them as a total miss is
  // what made the agent say the corpus had no matching items.
  const formatPattern = detectAskFormatPattern(question);
  const unmatchedSubjectTokens =
    !filters.nicheName &&
    !filters.campaignName &&
    !widened &&
    !formatPattern &&
    extractAskCreatorHandles(question).length === 0
      ? tokenizeAskQuestionForNames(question)
      : [];

  // The window is "satisfied" only when every ENABLED path that returned
  // anything returned it from INSIDE the window. A path that had to drop the
  // window makes the whole retrieval out-of-window as far as the answer is
  // concerned: the user asked one question about one period.
  const timeWindowSatisfied = !(
    videoOutcome.widenedTimeWindow !== null ||
    creatorOutcome.outsideWindow === true ||
    formatOutcome.outsideWindow === true
  );

  const scopeNote = describeAskScope(intent, {
    campaignName: filters.campaignName,
    nicheName: filters.nicheName,
    formatPattern,
    widenedTokens: widenedTokens.length > 0 ? widenedTokens : null,
    videosBelowSimilarityFloor,
    weakMatchTokens: videoWeakMatchTokens,
    unmatchedSubjectTokens:
      unmatchedSubjectTokens.length > 0 ? unmatchedSubjectTokens : null,
    // Exactly one of these two is ever non-null: the window held and is
    // announced as an applied filter, or it emptied the corpus and is
    // announced as a widening the answer must open by admitting.
    // ⛳ THE VIDEO PATH FIRST, THEN THE WHOLE RETRIEVAL. `appliedTimeWindow` /
    // `widenedTimeWindow` are the VIDEO ladder's own verdict and stay
    // authoritative when it returned something. A creator- or format-only ask
    // never touches that ladder, so without the fallback the scope note said
    // nothing about the window at all — and a format answer rendered under a
    // "this week" question with two-month-old material is exactly the lie this
    // section exists to stop.
    timeWindow:
      videoOutcome.appliedTimeWindow ??
      (timeWindow && timeWindowSatisfied ? timeWindow : null),
    widenedTimeWindow:
      videoOutcome.widenedTimeWindow ??
      (timeWindow && !timeWindowSatisfied ? timeWindow : null),
    requestedCount,
    scriptMode: scriptMode && !videoOutcome.widenedScripts,
    widenedScripts: videoOutcome.widenedScripts,
    // The prose form of `fallback` below — threaded into the SAME scope note
    // that already declares the entity narrowing, the deal, the applied time
    // filter and the count ceiling, rather than emitted as a second, competing
    // declaration.
    fallback: videoOutcome.fallback,
    formatNicheSource:
      formatNicheScope && filters.campaignName
        ? {
            campaignName: filters.campaignName,
            nicheNames: formatNicheScope.nicheNames,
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
      campaignName: filters.campaignName ?? null,
      // Nothing was retrieved, so no rung contributed anything to report.
      fallback: null,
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
        // The video ladder dropped the window for EVERYTHING it returned, so
        // every one of these items is older than the question asked for. Badge
        // it on the citation (the card) and on the block (the prompt).
        const cite: AskVideoCitation = {
          ...rv.citation,
          index: n,
          ...(videoOutcome.widenedTimeWindow
            ? {
                outsideRequestedWindow: true,
                requestedWindowLabel: videoOutcome.widenedTimeWindow.label,
              }
            : {}),
        };
        citations.push(cite);
        blocks.push(
          formatVideoBlock(rv.rendered, n, {
            includeTranscript: scriptMode,
            marker: cite,
          }),
        );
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
    campaignName: filters.campaignName ?? null,
    fallback: videoOutcome.fallback,
    timeWindow: timeWindow
      ? {
          label: timeWindow.label,
          kind: timeWindow.kind,
          start: timeWindow.start.toISOString(),
          end: timeWindow.end.toISOString(),
          vague: timeWindow.vague,
          satisfied: timeWindowSatisfied,
        }
      : null,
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
    sections.push(ASK_LINKED_VIDEO_NOTE);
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
 * Threaded in whenever at least one pasted link resolved — see
 * {@link buildAskUserPrompt}.
 *
 * ⚠️ THIS IS DELIBERATELY NOT A CLASSIFIER, AND MUST NOT BECOME ONE AGAIN.
 *
 * Owner 2026-08-14: "for the scraping transcript thing it should understand
 * any wording and the context."
 *
 * The first five attempts at this decided verbatim-vs-author in TypeScript,
 * with regex over the question. Every round, review found real requests it
 * got backwards, because the distinction is semantic and unbounded:
 *
 *   · "write me a script"            -> author
 *   · "write OUT the script"         -> dictate  (same verb)
 *   · "generate a transcript"        -> retrieve (creation verb, existing thing)
 *   · "from the transcript write a caption" -> author (retrieval noun, new target)
 *   · "take the transcript and turn it into a script" -> author (no listed verb)
 *
 * Each fix was correct and each left a new class wrong. A word list cannot
 * cover "any wording", and the model reading this prompt already resolves
 * exactly this kind of ambiguity from context — which is what it is for.
 *
 * So the note states BOTH behaviours and the model picks. The transcript is
 * always present either way, so the only thing the old classifier ever
 * controlled was which instruction got attached — never whether the words
 * were available.
 */
export const ASK_LINKED_VIDEO_NOTE = [
  "The video(s) the user linked have ALREADY been transcribed — the spoken",
  "words are in the `transcript:` field of each User-provided video above.",
  "MOST questions about a linked video are ordinary questions: answer them",
  "normally, using the transcript as evidence for what was actually said.",
  "Two cases need specific handling:",
  "(a) If they want the script/transcript/voiceover/captions THEMSELVES —",
  "what was said, in any wording — return that text VERBATIM as the body of",
  "your answer. Do not summarise, do not paraphrase, and do not write a new",
  "one in its style.",
  "(b) If they want you to WRITE something — a script, hook, caption,",
  "voiceover, or a version for their own niche — treat the transcript as",
  "source material and write it, drawing on what was actually said rather",
  "than inventing what the video contained.",
  "Anything else — why it worked, what the hook is, how it compares, what to",
  "learn from it — is neither: answer the question that was asked. Do NOT",
  "paste the transcript as the answer, and do NOT write a script, when the",
  "user asked for analysis.",
  "Judge which from the whole question, not from single keywords: asking to",
  "\"write out the script\" is (a), asking to \"write a script from this\" is (b),",
  "and \"why did this blow up\" is neither.",
  "If a transcript is empty or missing, say so plainly for that video rather",
  "than inventing one.",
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

/**
 * Context note threaded into the prompt when the route SKIPPED retrieval
 * because the ask was about the pasted links and nothing else — see
 * lib/queue.ts#InspirationAskJobData's `linkOnly` and
 * lib/agent/ripple-agent-route.ts#referencesSpecificVideos.
 *
 * It exists because `buildAskUserPrompt` renders an empty context as
 * "(no items were retrieved for this question)", which on this path is TRUE
 * but misleading: nothing was retrieved because nothing was asked for, not
 * because the corpus came up empty. Without this note the model reads a bare
 * miss and starts apologising for thin data, or pads the answer with general
 * trend commentary it has no grounding for — the exact contamination skipping
 * retrieval was meant to remove.
 *
 * The opposite of ASK_EMPTY_CORPUS_NOTE in one respect worth stating plainly:
 * that note INVITES outside knowledge because there was no evidence; this one
 * FENCES it off because the evidence is complete.
 */
export const ASK_LINK_ONLY_NOTE =
  "This question REFERENCES specific videos, so those videos are the only " +
  "sources: no corpus retrieval was performed and there are no [N] citations " +
  "to make. Answer only from the provided transcripts. Do not compare against " +
  "trends or other creators, do not name or describe any video that is not " +
  "provided below, and do not pad the answer with general advice the " +
  "transcripts do not support. If the ask is for a transcript, give the " +
  "transcript. If the question asks for a comparison the provided videos " +
  "cannot support, say plainly that the answer is scoped to the videos the " +
  "user referenced. If a note below says a referenced link could not be " +
  "processed, SAY SO in the answer and do not answer as if you had read it.";

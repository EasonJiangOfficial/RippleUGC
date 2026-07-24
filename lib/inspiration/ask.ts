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
import { searchTrendVideos, type TrendVideoSearchResult } from "./search";

/** Top-K entities retrieved as grounding context. */
export const RETRIEVAL_K = 8;
/** Cap on creator citations added to the context. */
export const CREATOR_RETRIEVAL_K = 5;
/** Cap on format citations added to the context. */
export const FORMAT_RETRIEVAL_K = 5;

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
 * tier → tools mapping.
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
 * worker/inspiration-ask.ts grants this tier zero built-in tools, identical
 * to LOOKUP — only the model id and this prompt differ. Exists for exactly
 * the ask shape that drove the latency regression: "write me hooks",
 * "adapt this script for my niche", "how do I turn this into a video" — real
 * creative-writing asks the retrieved corpus context can already ground,
 * which never needed a WebSearch/WebFetch round-trip. `classifyAskModelTier`
 * routes here instead of GENERATIVE unless the question also carries an
 * explicit freshness/current-events/research signal (see that function's
 * docs for the exact priority order).
 */
export const ASK_SYSTEM_PROMPT_CREATIVE = `${ASK_PROMPT_CORE}

${ASK_REASONING_AND_DELIVERABLES}`;

/**
 * System prompt for the GENERATIVE model tier — CREATIVE's prompt (shared
 * reasoning + deliverables) plus:
 *
 * - Web access rules: the worker grants WebSearch/WebFetch to this tier only
 *   (worker/inspiration-ask.ts#ASK_WEB_ALLOWED_TOOLS); reserved for when the
 *   corpus/trained knowledge genuinely can't answer or the question needs
 *   current information (2026-07-24 ask-latency fix — softened from "use
 *   them PROACTIVELY ... BEFORE concluding": that wording, combined with the
 *   classifier's old defaults, is what made the CLI run real web searches on
 *   routine creative asks; see ASK_REASONING_AND_DELIVERABLES's docstring for
 *   the production numbers). Web facts must be cited inline by URL while
 *   corpus items keep their [N] citations.
 *
 * `classifyAskModelTier` now routes here only on an explicit freshness/
 * current-events/research signal, or when retrieval came back empty (no
 * corpus, no pasted link) — never on creative-verb wording alone.
 */
export const ASK_SYSTEM_PROMPT_GENERATIVE = `${ASK_PROMPT_CORE}

${ASK_REASONING_AND_DELIVERABLES}

Web access:
- You have web tools (WebSearch, WebFetch) available — use them only when the corpus lacks the answer or the question needs current information, not as a first resort on every question. Prefer the corpus and provided videos for UGC performance facts; reach for the web when the question turns on something current (a recent platform change, a fast-moving campaign) or specific enough that neither the corpus nor your trained knowledge can answer confidently.
- Web-sourced facts MUST be cited inline with the source URL in parentheses. Only cite pages you actually fetched or search results you actually saw — never invent a URL. Corpus items keep their [1]/[2] citations exactly as above; never renumber them and never use [N] numbers for web sources.`;

// ─── Model routing (2026-07-23, revised 2026-07-24 — ask-latency fix) ──────

/**
 * Which model tier an Ask question routes to — see worker/inspiration-ask.ts
 * (`resolveAskModel`) for the actual model ids each tag maps to (kept out of
 * this module so the classifier stays a pure text function with zero
 * knowledge of billing/model-id specifics).
 *
 * Three tiers, not two (2026-07-24 ask-latency fix): "generative" and
 * "creative" both get Sonnet-quality reasoning/writing; only "generative"
 * gets the web-tool grant (WebSearch/WebFetch), which is the actual cost —
 * a headless CLI run that goes out to the web takes ~20-50s in prod vs ~2s
 * for a tool-less run. Splitting "creative reasoning" from "needs the web"
 * lets routine hook/script/adaptation asks keep the better model without
 * paying the web round-trip they never needed.
 */
export type AskModelTier = "generative" | "creative" | "lookup";

/**
 * WEB signals — the question needs information fresher than the corpus, or
 * explicitly asks for research/verification. This is the ONLY thing that
 * routes to the tools-granted GENERATIVE tier; deliberately narrow because
 * that tier is the expensive one (see `AskModelTier`'s docstring for the
 * observed prod latency).
 */
const WEB_SIGNAL_PATTERNS: readonly RegExp[] = [
  /\blatest\b/i,
  /\bright now\b/i,
  /\bcurrent(ly)?\b/i,
  /\brecent(ly)?\b/i,
  /\bthis week\b/i,
  /\btoday\b/i,
  // Genuine year/date cues only — NOT a bare 1900-2099 number. A bare
  // `/\b(19|20)\d{2}\b/` (pre-2026-07-24 fix-round-1 shape) also matched
  // ordinary view/like/follower COUNTS ("2000 views", "1999 followers",
  // "2024 likes", "2005 views"), forcing generative (web tools + the 5-minute
  // timeout) on exactly the routine count-lookup asks this branch exists to
  // keep fast — a reproduced regression (verifier B1). Require either a
  // preposition immediately before the year ("in/since/from/before/after/
  // by/until/during 2026") or a trailing year-topic word ("2024 trends" /
  // "2025 meta" / "2026 content") so a bare count never matches.
  /\b(in|since|from|before|after|by|until|during)\s+(19|20)\d{2}\b/i,
  /\b(19|20)\d{2}\s+(trends?|meta|content)\b/i,
  /\bsearch the web\b/i,
  /\blook (it |this )?up online\b/i,
  /\bgoogle (it|this)\b/i,
  /\bresearch (this|that|it|for me)\b/i,
  /\bcheck online\b/i,
  /\bfind out online\b/i,
  /\bjust (launched|released|dropped|announced)\b/i,
  /\bnewly (launched|released)\b/i,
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
  options: { hasVideoLinks?: boolean; emptyCorpus?: boolean } = {},
): AskModelTier {
  if (options.emptyCorpus) return "generative";
  if (WEB_SIGNAL_PATTERNS.some((re) => re.test(question))) return "generative";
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

/** Citation for a single retrieved video. */
export interface AskVideoCitation {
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
export interface AskCreatorCitation {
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
}

/** Citation for a single trending format. */
export interface AskFormatCitation {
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
}

/** Format one retrieved video as a numbered context block for the prompt. */
export function formatVideoBlock(
  v: TrendVideoSearchResult,
  index: number,
): string {
  const stats = `${v.viewCount.toLocaleString()} views, ${v.likeCount.toLocaleString()} likes`;
  return [
    `[${index}] Video — platform=${v.platform} creator=@${v.creatorHandle}`,
    `    format: ${v.format ?? "unknown"}`,
    `    hook: ${v.hook ?? "(none)"}`,
    `    caption: ${(v.caption ?? "(none)").slice(0, 300)}`,
    `    stats: ${stats}`,
  ].join("\n");
}

/** Format one retrieved creator as a numbered context block for the prompt. */
export function formatCreatorBlock(c: AskCreatorCitation): string {
  const handle = `@${c.username}`;
  const followers =
    c.followerCount != null
      ? `${c.followerCount.toLocaleString()} followers`
      : "follower count unknown";
  const niche = c.nicheName ? ` in ${c.nicheName} niche` : "";
  return [
    `[${c.index}] Creator ${handle} (${c.platform})`,
    `    name: ${c.displayName ?? handle}`,
    `    stats: ${followers}, ${c.videoCount} videos${niche}`,
  ].join("\n");
}

/** Format one retrieved trending format as a numbered context block. */
export function formatFormatBlock(f: AskFormatCitation): string {
  const niches = f.nicheNames.length > 0 ? f.nicheNames.join(", ") : "any niche";
  const desc = (f.description ?? "").trim().slice(0, 300) || "(no description)";
  return [
    `[${f.index}] Format "${f.name}"`,
    `    description: ${desc}`,
    `    niches: ${niches}`,
    `    examples: ${f.exampleCount}`,
  ].join("\n");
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

/**
 * English stop-words skipped during fallback tokenization so a question
 * like "show me trending unboxing videos" matches on "unboxing" / "videos"
 * rather than every caption containing "me" or "trending".
 */
const FALLBACK_STOP_WORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "do", "for", "from",
  "has", "have", "how", "i", "if", "in", "is", "it", "its", "me", "my",
  "of", "on", "or", "show", "that", "the", "this", "to", "trending",
  "video", "videos", "viral", "was", "what", "where", "which", "why",
  "with", "you", "your",
]);

/** Tokenize a free-form question into keyword search terms. */
function tokenizeQuestion(question: string): string[] {
  const raw = question
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !FALLBACK_STOP_WORDS.has(t));
  // Dedupe + cap so a verbose user can't blow up the WHERE clause.
  return Array.from(new Set(raw)).slice(0, 8);
}

/** Tokens that signal the user is asking about FORMATS. */
const FORMAT_INTENT_TOKENS: ReadonlySet<string> = new Set([
  "format", "formats", "structure", "structures", "template", "templates",
]);

/** Tokens that signal the user is asking about CREATORS. */
const CREATOR_INTENT_TOKENS: ReadonlySet<string> = new Set([
  "creator", "creators", "who", "account", "accounts", "influencer", "influencers",
]);

/** Detect whether the question is biased toward a particular entity type. */
function detectEntityBias(question: string): "video" | "creator" | "format" {
  const tokens = new Set(
    question
      .toLowerCase()
      .replace(/[^a-z0-9\s'?-]/g, " ")
      .split(/\s+/)
      .map((t) => t.replace(/[?]+$/g, ""))
      .filter(Boolean),
  );
  for (const t of tokens) {
    if (FORMAT_INTENT_TOKENS.has(t)) return "format";
  }
  for (const t of tokens) {
    if (CREATOR_INTENT_TOKENS.has(t)) return "creator";
  }
  return "video";
}

async function fallbackTextSearch(
  question: string,
  filters: { nicheId?: string },
  limit: number,
): Promise<FallbackVideo[]> {
  const q = question.trim();
  if (!q) return [];

  // Tokenize → OR ILIKE per token across caption / username / format name.
  const tokens = tokenizeQuestion(q);
  const captionOr =
    tokens.length > 0
      ? tokens.map((t) => ({ caption: { contains: t, mode: "insensitive" as const } }))
      : [];
  const usernameOr =
    tokens.length > 0
      ? tokens.map((t) => ({
          creator: { username: { contains: t, mode: "insensitive" as const } },
        }))
      : [];
  const formatNameOr =
    tokens.length > 0
      ? tokens.map((t) => ({
          format: { name: { contains: t, mode: "insensitive" as const } },
        }))
      : [];

  const [publicVideos, exampleVideos] = await Promise.all([
    prisma.publicCreatorVideo.findMany({
      where: {
        ...(tokens.length > 0
          ? { OR: [...captionOr, ...usernameOr] }
          : {}),
        creator: {
          isPopular: true,
          ...(filters.nicheId ? { popularNicheId: filters.nicheId } : {}),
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
    }),
    prisma.trendingFormatExampleVideo.findMany({
      where: {
        fetchStatus: "OK",
        ...(tokens.length > 0
          ? { OR: [...captionOr, ...formatNameOr] }
          : {}),
        format: {
          isPublished: true,
          ...(filters.nicheId
            ? { niches: { some: { nicheId: filters.nicheId } } }
            : {}),
        },
      },
      include: {
        format: { select: { name: true } },
      },
      orderBy: [{ viewCount: "desc" }, { sortOrder: "asc" }],
      take: limit,
    }),
  ]);

  // ─── TFEV → PCV enrichment lift ───────────────────────────────────────────
  // TrendingFormatExampleVideo doesn't store `hook` / `format` enrichment
  // directly. But many TFEV rows happen to share `(platform, platformVideoId)`
  // with a PublicCreatorVideo that DOES have enrichment populated. Pull a
  // single batched lookup of any such PCV rows so the mapper can lift the
  // hook/format into the citation.
  //
  // Platform scoping is critical: `platformVideoId` is NOT globally unique
  // across platforms (see docs/maps/platform-video-id-scoping.md). We scope
  // the lookup by `creator.platform` to match TFEV's `platform` on each side.
  const exampleIdsByPlatform: Record<string, string[]> = {};
  for (const ex of exampleVideos) {
    if (!ex.platformVideoId) continue; // platformVideoId is nullable on TFEV
    (exampleIdsByPlatform[ex.platform] ??= []).push(ex.platformVideoId);
  }
  type EnrichmentLift = {
    hook: string | null;
    format: string | null;
    transcript: string | null;
  };
  const enrichmentByKey = new Map<string, EnrichmentLift>();
  const platformEntries = Object.entries(exampleIdsByPlatform);
  if (platformEntries.length > 0) {
    const pcvRows = await prisma.publicCreatorVideo.findMany({
      where: {
        OR: platformEntries.map(([p, ids]) => ({
          platformVideoId: { in: ids },
          creator: { platform: p as "INSTAGRAM" | "TIKTOK" | "YOUTUBE" },
        })),
      },
      select: {
        platformVideoId: true,
        hook: true,
        format: true,
        transcript: true,
        creator: { select: { platform: true } },
      },
    });
    for (const r of pcvRows) {
      enrichmentByKey.set(`${r.creator.platform}:${r.platformVideoId}`, {
        hook: r.hook,
        format: r.format,
        transcript: r.transcript,
      });
    }
  }

  const mapped: FallbackVideo[] = [
    ...publicVideos.map<FallbackVideo>((r) => ({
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
    })),
    ...exampleVideos.map<FallbackVideo>((r) => {
      // Lift any PCV-side enrichment for this (platform, platformVideoId)
      // tuple. Falls back gracefully (null hook, format name) when no PCV
      // mirror exists.
      const match = r.platformVideoId
        ? enrichmentByKey.get(`${r.platform}:${r.platformVideoId}`)
        : undefined;
      return {
        id: r.id,
        platform: r.platform,
        // Example videos are admin-curated and not tied to a creator handle.
        creatorHandle: "trending-format",
        caption: r.caption,
        hook: match?.hook ?? null,
        // Prefer the PCV-side format label when available; otherwise use the
        // admin-curated format name attached via the TFEV → TrendingFormat
        // relation.
        format: match?.format ?? r.format.name,
        thumbnailUrl: r.thumbnailUrl,
        postUrl: r.postUrl,
        viewCount: r.viewCount,
        likeCount: r.likeCount,
        commentCount: r.commentCount,
        // `postedAt` is nullable on the example model — fall back to epoch so
        // missing dates sink to the bottom of the recency tiebreak.
        postedAt: r.postedAt ?? new Date(0),
        source: "TRENDING_FORMAT_EXAMPLE",
      };
    }),
  ];

  // Rank by viewCount desc, then recency. Trim to limit.
  mapped.sort((a, b) => {
    if (b.viewCount !== a.viewCount) return b.viewCount - a.viewCount;
    return b.postedAt.getTime() - a.postedAt.getTime();
  });

  return mapped.slice(0, limit);
}

/**
 * Plain-text ILIKE search across `PublicCreator` rows for popular creators
 * whose username/displayName match any token from the question. Scoped by
 * `popularNicheId` when a niche filter is provided.
 */
export async function searchCreators(
  question: string,
  filters: { nicheId?: string } = {},
): Promise<AskCreatorCitation[]> {
  const tokens = tokenizeQuestion(question);
  // No usable tokens — don't surface every popular creator; return empty.
  if (tokens.length === 0) return [];

  const usernameOr = tokens.map((t) => ({
    username: { contains: t, mode: "insensitive" as const },
  }));
  const displayOr = tokens.map((t) => ({
    displayName: { contains: t, mode: "insensitive" as const },
  }));

  const rows = await prisma.publicCreator.findMany({
    where: {
      isPopular: true,
      ...(filters.nicheId ? { popularNicheId: filters.nicheId } : {}),
      OR: [...usernameOr, ...displayOr],
    },
    include: {
      popularNiche: { select: { name: true } },
      _count: { select: { videos: true } },
    },
    orderBy: [{ followerCount: "desc" }, { popularRank: "asc" }],
    take: CREATOR_RETRIEVAL_K,
  });

  return rows.map((r, i) => ({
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
  }));
}

/**
 * Plain-text ILIKE search across `TrendingFormat` rows whose name/description
 * match any token from the question. Scoped to formats tagged to the provided
 * niche (CURRENT or EXPERIMENTAL) when a niche filter is given.
 */
export async function searchFormats(
  question: string,
  filters: { nicheId?: string } = {},
): Promise<AskFormatCitation[]> {
  const tokens = tokenizeQuestion(question);
  if (tokens.length === 0) return [];

  const nameOr = tokens.map((t) => ({
    name: { contains: t, mode: "insensitive" as const },
  }));
  const descOr = tokens.map((t) => ({
    description: { contains: t, mode: "insensitive" as const },
  }));

  const rows = await prisma.trendingFormat.findMany({
    where: {
      isPublished: true,
      ...(filters.nicheId
        ? { niches: { some: { nicheId: filters.nicheId } } }
        : {}),
      OR: [...nameOr, ...descOr],
    },
    include: {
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
    },
    orderBy: [{ sortOrder: "asc" }],
    take: FORMAT_RETRIEVAL_K,
  });

  return rows.map((r, i) => ({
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
  }));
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
  filters: { nicheId?: string } = {},
): Promise<AskRetrievalContext> {
  // Run the three retrieval paths in parallel — they share no state.
  const [videoSearchResults, creators, formats] = await Promise.all([
    searchTrendVideos(question, {
      nicheId: filters.nicheId,
      limit: RETRIEVAL_K,
    }),
    searchCreators(question, filters),
    searchFormats(question, filters),
  ]);

  // Video citations: primary pgvector path, with PublicCreatorVideo +
  // TrendingFormatExampleVideo fallback when the corpus is empty. Track the
  // matching ranked source row so we can re-render the prompt block once the
  // final 1-based index is decided.
  type RankedVideo = {
    citation: AskVideoCitation;
    rendered: TrendVideoSearchResult;
  };
  let rankedVideos: RankedVideo[] = [];

  if (videoSearchResults.length > 0) {
    rankedVideos = videoSearchResults.map((v) => ({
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
      },
      rendered: v,
    }));
  } else {
    const fallback = await fallbackTextSearch(question, filters, RETRIEVAL_K);
    rankedVideos = fallback.map((v) => ({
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
    }));
  }

  // All three sources empty — caller treats this as the "no data" case.
  if (rankedVideos.length === 0 && creators.length === 0 && formats.length === 0) {
    return { citations: [], videoBlocks: [], contextBlocks: [] };
  }

  // Bias by intent — push the most relevant entity type first.
  const bias = detectEntityBias(question);
  const order: Array<"video" | "creator" | "format"> =
    bias === "format"
      ? ["format", "creator", "video"]
      : bias === "creator"
        ? ["creator", "format", "video"]
        : ["video", "creator", "format"];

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
        blocks.push(formatVideoBlock(rv.rendered, n));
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

  return { citations, videoBlocks: blocks, contextBlocks: blocks };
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
  }
  sections.push(`Question: ${question}`);
  return sections.join("\n\n");
}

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
 */
export const ASK_EMPTY_CORPUS_NOTE =
  "The internal trend corpus returned no matches for this question/scope — " +
  "answer from trained knowledge and web research; do not cite corpus items.";

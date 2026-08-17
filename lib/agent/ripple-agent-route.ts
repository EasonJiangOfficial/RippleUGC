/**
 * lib/agent/ripple-agent-route.ts — WHICH BRAIN ANSWERS THIS QUESTION.
 *
 * ═══ ONE BOT TO THE USER, TWO PATHS UNDERNEATH ══════════════════════════════
 * The help bot and the inspiration research bot are now a single "Ripple
 * agent" in the UI. They are NOT a single engine, and merging them into one
 * would be a regression, not a simplification:
 *
 *   HELP path      POST /api/help/chat. A static ~94-line product description
 *                  (lib/help/system-prompt.ts) through Groq, streamed. No
 *                  retrieval, no database, no queue. Answers in about a
 *                  second and costs almost nothing.
 *
 *   RESEARCH path  POST /api/inspiration/ask. Real pgvector retrieval over the
 *                  trend corpus, citations, and a QUEUED job on the Railway
 *                  worker with a budget of up to 18 minutes
 *                  (lib/inspiration/ask-budgets.ts), rate limited to 10/hour.
 *
 * Routing "how do I connect TikTok?" to the research path would turn a
 * one-second answer into a multi-minute metered background job and burn one of
 * ten hourly slots. That is the whole reason this module exists.
 *
 * ═══ THE RULE: RESEARCH NEEDS A POSITIVE SIGNAL, EVERYTHING ELSE IS HELP ════
 * The default is the FAST path, deliberately. A wrong fast answer costs the
 * user a second and one click to escalate; a wrong slow answer costs minutes,
 * money, and an hourly slot. So this is an ALLOWLIST for research rather than
 * a blocklist for help — a blocklist of product vocabulary would have to
 * enumerate the whole product, and every word it forgot would silently become
 * an expensive queued job.
 *
 * It reuses `classifyAskEntityIntent` (lib/inspiration/ask-intent.ts) rather
 * than re-deriving entity vocabulary: that classifier already knows which
 * nouns name a corpus entity, and its `ambiguous` flag is exactly "the user
 * named no corpus entity at all".
 *
 * PURE — no React, no Prisma, no network — so the panel can route BEFORE it
 * posts anything, and so every rule below is unit-testable directly.
 */
import { classifyAskEntityIntent } from "@/lib/inspiration/ask-intent";
// TYPE ONLY, and that matters: lib/inspiration/ask.ts imports @/lib/prisma, so
// a value import would drag Prisma into the browser bundle (this module is
// imported by the agent panel, a client component). `import type` is fully
// erased.
import type { AskRetrievalContext } from "@/lib/inspiration/ask";

/**
 * A pasted video link, detected by HOST only.
 *
 * ⚠️ Deliberately NOT `extractVideoUrls` from lib/inspiration/ask-links.ts.
 * That module imports `@/lib/prisma`, `@/lib/transcription` and the ASR budget,
 * so importing it here would drag Prisma into the browser bundle — this module
 * is imported by the agent panel, a client component. The route decision only
 * needs "did they paste a link to a platform we can transcribe", which is a
 * host test; the authoritative parse still happens server-side in the ask
 * route, which is the only place that decides what actually gets fetched.
 *
 * Hosts match the platforms `parseVideoUrl` supports. A link to anything else
 * is not a research signal on its own.
 */
const PASTED_VIDEO_LINK =
  /https?:\/\/(?:[\w-]+\.)*(?:tiktok\.com|instagram\.com|instagr\.am|youtube\.com|youtu\.be)\//i;

/** Which of the two paths answers a question. */
export type RippleAgentRoute = "help" | "research";

/**
 * How-to / troubleshooting / account-admin frames. These WIN over every
 * research signal below except a pasted link, because the corpus-entity nouns
 * collide badly with ordinary product questions: "how do I schedule a post?"
 * contains "post", which `classifyAskEntityIntent` reads as a VIDEO entity and
 * would otherwise route to an 18-minute research job.
 *
 * Frames only — verbs and question shapes, not product nouns. Enumerating the
 * product's nouns is the blocklist this module refuses to maintain.
 */
const HELP_FRAME_PATTERNS: readonly RegExp[] = [
  /\bhow (do|can|does|would|should|long|much|many)\b/i,
  /\bhow to\b/i,
  /\bwhere (do|can|is|are|should)\b/i,
  // ⚠️ EVERY CONTRACTION IS SPELLED WITH AN OPTIONAL APOSTROPHE. "Why isn't my
  // post publishing?" was routed to RESEARCH before this: `\bwhy (is)\b` does
  // not match "isn't" (the `t` is a word character, so the boundary after "is"
  // fails), the frame check missed, and "post" then read as a VIDEO entity. A
  // creator reporting a broken post would have waited eighteen minutes for a
  // trend essay. `ask-intent.ts#isAskStopWord` solves the same problem the same
  // way, for the same reason.
  /\bwhy (is|isn'?t|are|aren'?t|do|don'?t|does|doesn'?t|did|didn'?t|can|can'?t|cant|won'?t|wont)\b/i,
  /\b(can|could|should) (i|we|you)\b/i,
  /\bdo i (need|have to)\b/i,
  /\bis there a way\b/i,
  /\b(best|easiest|fastest|right) way\b/i,
  /\bway to\b/i,
  /\bwhat happens (if|when)\b/i,
  /\b(not|isn'?t|aren'?t|won'?t|doesn'?t|didn'?t|can'?t|isnt|arent|wont|doesnt|didnt|cant) (work|working|post|posting|publish|publishing|load|loading|show|showing|save|saving)\b/i,
  /\b(broken|troubleshoot|error|errors|failed|failing|stuck|refund|invoice|billing|unsubscribe|password|reset my)\b/i,
];

/**
 * Vocabulary that only ever means the trend corpus. A question carrying one of
 * these is asking what is working out there, not how the product works.
 *
 * Kept separate from the entity check below because these are the words a
 * creator actually uses ("what's trending", "gone viral", "my niche") and they
 * frequently appear with NO entity noun at all.
 */
const RESEARCH_VOCAB_PATTERNS: readonly RegExp[] = [
  /\b(trend|trends|trending)\b/i,
  /\bviral\b/i,
  // NOTE: "popular" / "top" / "best" are deliberately ABSENT. They read as
  // research in "the most popular vids" but as help in "the best way to
  // connect my account", and the research readings are already caught by the
  // entity check in step 4 ("vids", "creators", "formats"). A superlative on
  // its own is not a corpus signal.
  /\b(hook|hooks|opener|openers)\b/i,
  /\b(script|scripts|transcript|transcripts|voiceover|caption|captions)\b/i,
  /\b(niche|niches)\b/i,
  /\b(competitor|competitors)\b/i,
  /\b(inspiration|inspo)\b/i,
  /\bwhat'?s working\b/i,
  /\bblowing up\b/i,
];

/**
 * Route one question to the fast help path or the heavy research path.
 *
 * Order is load-bearing:
 *  1. A pasted video link is a transcript/analysis request and nothing else.
 *     Only the research path can fetch and transcribe it (the worker owns
 *     yt-dlp), so a link wins even inside a "how do I" sentence.
 *  2. A how-to / troubleshooting frame is help, even when it happens to
 *     contain a corpus noun. See HELP_FRAME_PATTERNS.
 *  3. Explicit trend vocabulary is research.
 *  4. A named corpus entity (video / creator / format, or the hook / script
 *     aspect) is research. `ambiguous` true means no entity was named.
 *  5. Anything left over is help. This is the ambiguous case, and preferring
 *     the fast path here is the documented choice.
 */
export function classifyRippleAgentRoute(question: string): RippleAgentRoute {
  if (PASTED_VIDEO_LINK.test(question)) return "research";
  if (HELP_FRAME_PATTERNS.some((re) => re.test(question))) return "help";
  if (RESEARCH_VOCAB_PATTERNS.some((re) => re.test(question))) return "research";
  if (!classifyAskEntityIntent(question).ambiguous) return "research";
  return "help";
}

/**
 * The three access levels the one agent renders, resolved from
 * GET /api/user/plan. Never re-derived on the client — the two booleans it
 * reads are `isProTierFeatureEligible` and `isSoftwareFeatureEligible`
 * computed server-side (lib/plan-entitlement.ts).
 *
 *   "full"     PRO / MAX / ADMIN. Help + full research + the propose-and-
 *              confirm actions.
 *   "limited"  A PAYING LITE subscriber. Help + research that can LOOK but not
 *              ACT: a lower citation cap, no script/transcript retrieval, no
 *              planner writes.
 *   "help"     FREE, and any trial-funded account. The help agent only, which
 *              every signed-in user has always had.
 */
export type RippleAgentAccess = "full" | "limited" | "help";

/**
 * ⚠️ THE TRIAL GETS "help", AND THAT IS DELIBERATE.
 *
 * `effectivePlan` resolves an active trial to "MAX", so a plan-name check
 * would hand a free trial the full research agent. Both predicates fed in here
 * already exclude a trial-funded account (`isTrialFunded`), because the
 * trial's entitlement is three capabilities — auto-posting, auto-warmup,
 * auto-editing over five videos (owner, 2026-08-14) — and the research agent
 * is not among them. This function does not re-decide that; it just names the
 * result. A trial user still gets the help agent, exactly like every other
 * signed-in account.
 */
export function rippleAgentAccess(plan: {
  proFeaturesAvailable?: boolean | null;
  softwareFeaturesAvailable?: boolean | null;
}): RippleAgentAccess {
  if (plan.proFeaturesAvailable) return "full";
  if (plan.softwareFeaturesAvailable) return "limited";
  return "help";
}

/**
 * How many citations a LIMITED (paying LITE) research answer may retrieve.
 *
 * "LITE can look, PRO/MAX can act" is the line, and the depth of the look is
 * the second half of it. Applied by slicing the retrieval context AFTER
 * retrieval (see `capAskContext` in lib/inspiration/ask.ts) rather than by
 * narrowing the queries, so the citation numbering stays 1..N and the LITE
 * answer is a genuine prefix of the PRO answer instead of a differently-ranked
 * one.
 */
export const LIMITED_ASK_CITATION_CAP = 3;

/**
 * Trim a retrieval context to its first `max` citations — the LOOK-BUT-DO-NOT-
 * ACT half of the LIMITED tier.
 *
 * ═══ WHY A SLICE, AND NOT NARROWER QUERIES ═════════════════════════════════
 * `retrieveAskContext` stitches `citations` and `videoBlocks`/`contextBlocks`
 * together in ONE pass with a single 1-based numbering (the loop at the end of
 * that function), so index `i` of one array is always index `i` of the other.
 * Slicing both to the same length therefore leaves the numbering a contiguous
 * 1..max and the `[n]` markers in the answer still resolve. Passing a per-tier
 * K down into the three retrieval paths instead would have changed which rows
 * RANK, so a LIMITED answer would be a differently-ordered answer rather than
 * a shorter one, and every widen/floor/weak-match flag in the scope note would
 * have to be re-derived for the smaller set.
 *
 * `scopeNote`, `widened`, `timeWindow` and `intent` are carried through
 * untouched on purpose: they describe how the retrieval was PERFORMED, and it
 * was performed identically. A LIMITED answer must still say "nothing matched
 * those words" when nothing did.
 *
 * A context already at or under the cap is returned as-is, so the full-agent
 * path costs nothing.
 *
 * It lives HERE rather than beside `retrieveAskContext` because it is pure and
 * that module is not: keeping it out of `lib/inspiration/ask.ts` is what lets
 * the route's own tests exercise the real cap while still stubbing retrieval.
 */
export function capAskContext(
  context: AskRetrievalContext,
  max: number,
): AskRetrievalContext {
  if (max < 0 || context.citations.length <= max) return context;
  const blocks = context.videoBlocks.slice(0, max);
  return {
    ...context,
    citations: context.citations.slice(0, max),
    videoBlocks: blocks,
    contextBlocks: blocks,
  };
}

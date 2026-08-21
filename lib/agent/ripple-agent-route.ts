/**
 * lib/agent/ripple-agent-route.ts — WHICH BRAIN ANSWERS THIS QUESTION.
 *
 * ═══ ONE BOT TO THE USER, TWO PATHS UNDERNEATH ══════════════════════════════
 * The help bot and the inspiration research bot are now a single "Ripple
 * agent" in the UI. They are NOT a single engine, and merging them into one
 * would be a regression, not a simplification:
 *
 *   HELP path      POST /api/help/chat. A static product description
 *                  (lib/help/system-prompt.ts) through Groq, streamed. No
 *                  retrieval, no database, no queue. Answers in about a
 *                  second and costs almost nothing.
 *
 *   RESEARCH path  POST /api/inspiration/ask. Real pgvector retrieval over the
 *                  trend corpus, citations, and a QUEUED job on the Railway
 *                  worker with a budget of up to 18 minutes
 *                  (lib/inspiration/ask-budgets.ts), rate limited per hour.
 *
 * Routing "how do I connect TikTok?" to the research path would turn a
 * one-second answer into a multi-minute background job and burn one of the
 * hourly slots. That is the whole reason this module exists.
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

/**
 * A pasted video link, detected by HOST only.
 *
 * ⚠️ Deliberately NOT `extractVideoUrls` from lib/inspiration/ask-links.ts.
 * That module imports `@/lib/prisma`, `@/lib/transcription` and the ASR budget,
 * so importing it here would drag Prisma into the browser bundle — this module
 * is imported by the agent panel, a client component. The route decision only
 * needs "did they paste a link to a platform we can transcribe", which is a
 * host test; the authoritative parse still happens server-side in the ask
 * route, and the fetch plus transcription still happens on the Railway worker,
 * which is the only place that owns yt-dlp.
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
 * would otherwise route to a multi-minute research job.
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
  // creator reporting a broken post would have waited minutes for a trend
  // essay. `ask-intent.ts#isAskStopWord` solves the same problem the same way,
  // for the same reason.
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
 * The two access levels the one agent renders, resolved from
 * GET /api/user/plan.
 *
 *   "full"   The creator may use BOTH paths: help plus corpus research with
 *            citations and pasted-link transcripts.
 *   "help"   The help agent only, which every signed-in user has always had.
 *
 * ═══ WHY TWO LEVELS AND NOT V2'S THREE ═════════════════════════════════════
 * V2 had a third "limited" tier for a paying LITE subscriber, gated through
 * `lib/plan-entitlement.ts`. Neither the LITE plan nor that module exists here:
 * this codebase's plan enum is exactly FREE / PRO / MAX / ADMIN
 * (lib/plan.ts#Plan). There is nothing for a middle tier to mean, so there
 * isn't one, and no credit or per-message cost concept came across either —
 * the research path is metered by an hourly rate limit, not by a balance.
 */
export type RippleAgentAccess = "full" | "help";

/**
 * ⚠️ THE PREDICATE IS `isMax`, AND THAT IS NOT A TYPO FOR `isPro`.
 *
 * `app/api/inspiration/ask/route.ts` guards BOTH its GET and its POST with
 * `requireMaxUser()`. So MAX and ADMIN are the only plans whose research
 * request the server will actually serve; a PRO account posting a research
 * question gets a 403. Resolving access from anything wider than the server's
 * own gate would put a live composer in front of a creator whose every
 * research question is refused — the dead end this whole merge exists to
 * avoid. The client mirrors the server here; it never re-decides.
 *
 * `plan.isMax` comes straight from `getPlanStatus` (lib/plan.ts), which
 * derives it from `effectivePlan` — so an ACTIVE TRIAL, which `effectivePlan`
 * collapses to MAX, gets the full agent exactly as it gets every other
 * MAX-tier feature today. That is the existing behaviour of the inspiration
 * page's own gate (`InspirationCreatorsPage`), not a new grant.
 *
 * Fails to "help" on a missing or unreadable field: a working help agent beats
 * a wrongly-unlocked research composer.
 */
export function rippleAgentAccess(plan: { isMax?: boolean | null }): RippleAgentAccess {
  return plan.isMax ? "full" : "help";
}

/**
 * lib/agent/ripple-agent-route.ts — WHICH BRAIN ANSWERS THIS QUESTION.
 *
 * ═══ THIS IS NOW THE FALLBACK, NOT THE DECISION-MAKER ══════════════════════
 * `classifyRippleAgentRoute` below is a hand-maintained keyword allowlist, and
 * the owner ruled that shape out on 2026-08-20: *"there shoudlnt be a specific
 * wording, it should just understand what I want in any wording"*. The live
 * decision is made by a model — POST /api/agent/route-intent, prompt and
 * parser in ./ripple-agent-llm-route.ts — and this function runs only when
 * that call is unavailable, too slow, or unsure.
 *
 * It is kept, rather than deleted, precisely BECAUSE of the cost asymmetry
 * spelled out below: something must decide when the classifier cannot, and
 * that something has to be deterministic, synchronous, and biased to the cheap
 * path. Every rule here still earns its place on those terms. What must NOT
 * happen is new patterns being bolted on to cover phrasings the model already
 * reads — that is the design the owner rejected, re-entering through the
 * fallback.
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
import type { AskRetrievalContext } from "@/lib/inspiration/ask";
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
  // ⚠️ `i|we` ONLY — "can YOU" is deliberately absent, and that asymmetry is
  // the whole point. "Can I schedule a post?" is a capability question about
  // the product: genuine help. "Can you find 7 viral videos and add them to my
  // planner?" is addressed to the AGENT — it is an imperative wearing a
  // question mark, the politest possible way to give an instruction. Reading
  // the second as a how-to is how the owner's request for seven videos came
  // back as an essay telling them to go and click through the Inspiration page
  // themselves (2026-08-20), while the tool that does exactly that
  // (`propose_planner_rows`) sat one routing step away, unreached.
  //
  // Genuine support phrased at the agent ("can you tell me why my post
  // failed?", "can you help me reset my password?") is still caught — by the
  // troubleshooting and account-admin frames below, which match on `failed`
  // and `password`/`reset my` rather than on the polite opener. Those frames,
  // not this one, are what keeps a broken-post report on the fast path.
  /\b(can|could|should) (i|we)\b/i,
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
export function classifyRippleAgentRoute(
  question: string,
  priorRoute?: RippleAgentRoute | null,
): RippleAgentRoute {
  if (PASTED_VIDEO_LINK.test(question)) return "research";
  if (HELP_FRAME_PATTERNS.some((re) => re.test(question))) return "help";
  if (RESEARCH_VOCAB_PATTERNS.some((re) => re.test(question)))
    return "research";
  if (!classifyAskEntityIntent(question).ambiguous) return "research";
  // A follow-up in a research thread is still research. "similar start, not
  // the exact words" names no corpus noun, so without this it fell through
  // to the help bot, which cannot look at videos and answers with the
  // Feedback-tab dead end. A how-to frame above still steals it back.
  if (priorRoute === "research") return "research";
  return "help";
}

/**
 * The three access levels the one agent renders, resolved from
 * GET /api/user/plan.
 *
 *   "full"    Help plus UNCAPPED corpus research: all retrieved citations,
 *             pasted-link transcription, script retrieval, and the propose
 *             tools. MAX / ADMIN / an active trial.
 *   "limited" Help plus corpus research CAPPED to
 *             `LIMITED_ASK_CITATION_CAP` (3) citations, with no pasted-link
 *             transcription, no script retrieval and no proposals.
 *             ⚠️ NO TIER RESOLVES HERE SINCE 2026-08-31 — see the resolver.
 *   "help"    The help agent only, which every signed-in user has always had.
 *             LITE and PRO, plus anyone the ask route would refuse.
 *
 * ═══ CORRECTED 2026-08-29 — THIS SAID "WHY TWO LEVELS AND NOT V2'S THREE" ══
 * The old text claimed *"Neither the LITE plan nor `lib/plan-entitlement.ts`
 * exists here: this codebase's plan enum is exactly FREE / PRO / MAX / ADMIN"*.
 * BOTH HALVES ARE FALSE and have been since the V2 catch-up merge:
 * `prisma/schema.prisma` carries `LITE` in the `Plan` enum, and
 * `lib/plan-entitlement.ts` is a real module holding
 * `SOFTWARE_FEATURE_PLANS = ["LITE","PRO","MAX","ADMIN"]`.
 */
export type RippleAgentAccess = "full" | "limited" | "help";

/**
 * ⚠️ NARROWED 2026-08-31 — THE RESEARCH AGENT IS A MAX FEATURE NOW.
 *
 * Owner, 2026-08-31: *"Allow the new pro plan to have the inspiration page but
 * don't allow them to have the ripple agent"*, and *"For submitting help and
 * asking for help, they should just be like a general. They just do it on the
 * support page and also have the help or help agent or whatever help support
 * bot in the corner"*. So PRO resolves to `"help"` — this widget IS the corner
 * bot the owner asked for (`components/help/HelpWidget.tsx`, mounted app-wide
 * by `components/layout/AppLayout.tsx`), with `/support` beside it.
 *
 * ⚠️ AND LITE COMES WITH IT. LITE used to resolve to `"limited"` (a capped
 * research agent). Leaving that would have sold the CHEAPER tier a feature the
 * tier above it is explicitly denied, so the agent stops at MAX for both and
 * `"limited"` is currently unreachable. The level, `LIMITED_ASK_CITATION_CAP`
 * and `capAskContext` are kept — the cap machinery is pure, tested, and one
 * ruling away from returning — but nothing resolves to it today.
 *
 * ═══ WHY THIS IS NOT A REPEAT OF THE BUG THE 2026-08-29 NOTE DESCRIBES ═════
 * That correction reverted a resolver that had been hard-coded to
 * `plan.isMax ? "full" : "help"` while the SERVER served PRO and LITE — a
 * CLIENT-ONLY narrowing, which locked paying creators out of a feature they
 * were entitled to. This change moves the SERVER first: all three Ask routes
 * (`/api/inspiration/ask`, `/ask/[id]`, `/ask/proposal/[id]`) now call
 * `requireResearchAgentUser()` (lib/plan.ts), i.e. `RESEARCH_AGENT_PLANS`.
 *
 * THE CLIENT STILL MIRRORS THE SERVER AND NEVER RE-DECIDES IT. Every field
 * read below is computed BY a server predicate in `getPlanStatus`
 * (lib/plan.ts) and shipped on `/api/user/plan`:
 * `inspirationAvailable = isInspirationEligible(...)` and
 * `researchAgentAvailable = isResearchAgentEligible(...)` — the SAME functions
 * behind the two route guards. Reading those booleans rather than a plan name is
 * what stops the two halves drifting again, and it is preserved here: no plan
 * name appears in this function.
 *
 * ⚠️ `isMax` AND `proFeaturesAvailable` ARE BOTH DELIBERATELY UNREAD.
 * `isMax` is a TIER-MEMBERSHIP boolean, and `proFeaturesAvailable` admits PRO,
 * whom the ask route now refuses — reading either would put the client back
 * ahead of the server, in the opposite direction to 2026-08-29 but by the same
 * mistake.
 *
 * Fails to "help" on a missing or unreadable payload: a working help agent
 * beats a wrongly-unlocked research composer.
 *
 * Guarded by `lib/agent/__tests__/ripple-agent-access-mirrors-server.test.ts`,
 * which reads the ask route's SOURCE so the two cannot drift apart silently.
 */
export function rippleAgentAccess(plan: {
  researchAgentAvailable?: boolean | null;
  inspirationAvailable?: boolean | null;
}): RippleAgentAccess {
  // ADMISSION FIRST, then the depth split — the route's own order. Checking
  // LIBRARY admission first is what makes the client structurally incapable of
  // being WIDER than the server: nothing the app would refuse at the door can
  // reach "full" here, whatever `researchAgentAvailable` says.
  //
  // ⬅️ THE ADMISSION FIELD IS `inspirationAvailable`, NOT
  // `softwareFeaturesAvailable` (2026-09-03). The door this line models is the
  // inspiration library's, and the library left the software set today (owner:
  // *"limit the inspiration page to pro and max plan no lite"*). Reading the
  // old field would have kept LITE admitted at a door the server now closes —
  // the client running ahead of the server, which is the whole failure mode
  // this function's header exists to prevent.
  if (!plan.inspirationAvailable) return "help";
  return plan.researchAgentAvailable ? "full" : "help";
}

/**
 * ═══ A REFERENCED VIDEO IS THE SCOPE: ANSWER FROM IT, SKIP THE CORPUS ══════
 *
 * Owner report (2026-08-20): pasting one Instagram link and asking *"can you
 * give me the transcript of this video"* returned SOURCES 8 — eight unrelated
 * creator videos (three from one account, a couch, a smoothie). Nothing was
 * wrong with retrieval; the question text was embedded and pgvector-searched
 * exactly as designed, and a transcript request carries no topical signal, so
 * it matched generic talking-head videos on nothing at all.
 *
 * The first fix (2026-08-20) scoped retrieval only when an ALLOWLIST of
 * read-the-clip verbs matched AND no comparative/freshness word vetoed it,
 * reasoning that a silently corpus-blind answer was the worse bug.
 *
 * Owner report (2026-08-23), on the same behaviour, after that shipped:
 * *"i dont think the issue of referncing a specific video in the ripple agent
 * and the corpus still sourcing from other videos is fixed — if I refernce one
 * or a few videos only those videos should load, it shouldnt use and show
 * other videos as sources"*.
 *
 * ═══ THE RULE, AS RULED ════════════════════════════════════════════════════
 * A reference IS the scope. If the question references specific videos, those
 * videos are the only sources — whatever else the prose says, comparative
 * words included. The allowlist and the veto list are both gone: every
 * phrasing the allowlist failed to anticipate ("make me a script based on
 * this", "thoughts on this?", a bare link) came back with eight strangers in
 * the citation strip, which is exactly what was reported twice.
 *
 * ⚠️ Do not reintroduce a phrasing heuristic here. If a scoped answer needs
 * corpus context to be useful, the honest move is to SAY the answer is scoped
 * to the referenced videos (worker/inspiration-ask.ts threads
 * `ASK_LINK_ONLY_NOTE` for exactly that) — never to quietly widen the sources.
 *
 * This host test is the CLIENT-side approximation, used by the agent panel to
 * pick its wait copy. The server decides for real off `extractVideoUrls`
 * (lib/inspiration/ask-links.ts), which is the same parser that produces the
 * videos being scoped to — see `POST /api/inspiration/ask` step 1b. Pure — no
 * I/O, no Prisma — so a client component can call it.
 */
export function referencesSpecificVideos(question: string): boolean {
  return PASTED_VIDEO_LINK.test(question);
}

/**
 * How many citations a LIMITED research answer may retrieve.
 *
 * ⛔ NOTHING RESOLVES TO "limited" TODAY, AND THE TIER THIS WAS WRITTEN FOR NO
 * LONGER REACHES THE LIBRARY AT ALL. The docblock read *"How many citations a
 * LIMITED (paying LITE) research answer may retrieve. 'LITE can look, PRO/MAX
 * can act' is the line"* — both halves are now dead. LITE lost the capped agent
 * on 2026-08-31 (the agent stops at MAX for every tier below it) and lost the
 * library itself on 2026-09-03 (owner: *"limit the inspiration page to pro and
 * max plan no lite"*), so LITE cannot even look.
 *
 * ⚠️ KEPT, NOT DELETED, and the reason is unchanged: the cap machinery is pure,
 * tested, and one ruling away from returning — a future "PRO gets a shallow
 * agent" would land exactly here. What must NOT survive is the sentence, which
 * described a live product rule and would now mislead the person who revives
 * this.
 *
 * Applied by slicing the retrieval context AFTER retrieval (see `capAskContext`
 * in lib/inspiration/ask.ts) rather than by narrowing the queries, so the
 * citation numbering stays 1..N and a capped answer is a genuine prefix of the
 * full answer instead of a differently-ranked one.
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

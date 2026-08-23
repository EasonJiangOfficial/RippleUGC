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
export function classifyRippleAgentRoute(question: string): RippleAgentRoute {
  if (PASTED_VIDEO_LINK.test(question)) return "research";
  if (HELP_FRAME_PATTERNS.some((re) => re.test(question))) return "help";
  if (RESEARCH_VOCAB_PATTERNS.some((re) => re.test(question)))
    return "research";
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
export function rippleAgentAccess(plan: {
  isMax?: boolean | null;
}): RippleAgentAccess {
  return plan.isMax ? "full" : "help";
}

/**
 * ═══ LINK-ONLY ASKS: ANSWER FROM THE PASTED VIDEO, SKIP THE CORPUS ═════════
 *
 * Owner report (2026-08-20): pasting one Instagram link and asking *"can you
 * give me the transcript of this video"* returned SOURCES 8 — eight unrelated
 * creator videos (three from one account, a couch, a smoothie). Nothing was
 * wrong with retrieval; the question text was embedded and pgvector-searched
 * exactly as designed, and a transcript request carries no topical signal, so
 * it matched generic talking-head videos on nothing at all.
 *
 * `lib/inspiration/ask-links.ts` says so in its own docblock: a pasted link is
 * formatted as prompt context "alongside the normal corpus retrieval". Links
 * ADD grounding, they never replace it. Three costs followed — a 23 second
 * wait for a lookup that was already on the row, a prompt padded with
 * irrelevant transcripts that can pull the answer off-target, and a citation
 * strip that made a correct transcript look like it came from strangers.
 *
 * So there is a third outcome: the question is about the pasted videos AND
 * NOTHING ELSE. The route then skips retrieval entirely (no embedding, no
 * pgvector query, no citations) and the answer is grounded on the transcripts
 * alone.
 *
 * ═══ THE TRIGGER IS NARROW ON PURPOSE, AND THE DEFAULT IS RETRIEVAL ════════
 * Withholding the corpus from a question that wanted comparison is a WORSE
 * bug than the one this fixes, and far harder to notice: the answer comes
 * back fast, confident, and complete-looking, with no visible sign that the
 * agent never looked at what else is out there. A slow answer with extra
 * sources is a cheap mistake; a silently corpus-blind answer is not.
 *
 * Hence: a POSITIVE about-this-video signal is REQUIRED (an allowlist —
 * {@link LINK_ONLY_INTENT_PATTERNS}), and ANY corpus/comparative/freshness
 * word VETOES it ({@link CORPUS_REFERENCE_PATTERNS}), even when an allowlist
 * pattern also fired. Everything else — including every genuinely ambiguous
 * question — keeps retrieval. Same asymmetry, same reasoning, as
 * `classifyRippleAgentRoute` preferring the fast path when in doubt; only the
 * direction of "cheap mistake" is reversed, so the default flips with it.
 */

/**
 * Any reference to something OUTSIDE the pasted videos. A single match forces
 * full retrieval, whatever else the question says.
 *
 * Freshness vocabulary ("right now", "currently", "latest") is here because
 * "is this format working right now" is a corpus question wearing a
 * this-video costume — the subject is the pasted clip, but the ANSWER lives
 * in what else is performing. Same list, same words, as
 * `SOFT_FRESHNESS_PATTERNS` in lib/inspiration/ask.ts guards for the web tier.
 */
const CORPUS_REFERENCE_PATTERNS: readonly RegExp[] = [
  /\b(compare|compares|compared|comparison|versus|vs\.?)\b/i,
  /\b(other|others|another|similar|similarly|else)\b/i,
  /\b(trend|trends|trending|viral|blowing up)\b/i,
  /\bwhat'?s working\b/i,
  /\b(working|work|perform|performs|performing|performance|popular|best)\b/i,
  /\b(right now|currently|latest|these days|this week|this month|lately|nowadays)\b/i,
  /\b(corpus|library|database|index|feed|my (videos|niche|campaign|account))\b/i,
  /\b(competitor|competitors|benchmark|benchmarks)\b/i,
  /\b(everyone|anyone|who is|who'?s doing)\b/i,
];

/**
 * A positive "tell me about THIS video" signal. Required — no match means
 * retrieval stays on.
 *
 * These are read-the-clip verbs (transcript, summary, what it says, its hook)
 * rather than product nouns. A noun list would have to enumerate every way a
 * creator can name a video, and every word it forgot would silently keep the
 * eight-stranger citation strip.
 */
const LINK_ONLY_INTENT_PATTERNS: readonly RegExp[] = [
  /\b(transcript|transcripts|transcribe|transcription)\b/i,
  /\b(summar(y|ise|ize|ising|izing)|recap|tl;?dr|sum (this|it) up)\b/i,
  /\bwhat (does|do|did) (this|these|it|they|the video|the vid)\b/i,
  /\bwhat (is|are|'?s|'?re) (this|these|it|they|the video|the vid)\b/i,
  /\bwhat'?s (the|its|their) (hook|script|caption|cta|copy|structure|angle|message|point)\b/i,
  /\b(the|its|their) (hook|script|caption|cta|copy|structure|angle) (in|of|for) (this|these|it|them|the video|the vid)\b/i,
  /\bwhat happens (in|during) (this|these|it|the video|the vid)\b/i,
  /\b(break|breaks|breaking) (this|these|it|them) down\b/i,
  /\b(explain|describe|analyse|analyze|read|watch) (this|these|it|them|the video|the vid)\b/i,
  /\bword for word\b/i,
];

/**
 * Is this ask answerable from the pasted videos alone, so corpus retrieval can
 * be skipped?
 *
 * TRUE — link-only:
 *   "can you give me the transcript of this video <url>"   (the owner's ask)
 *   "what does this say <url>"
 *   "summarise this video <url>"
 *   "what's the hook in this one <url>"
 *   "break this down for me <url>"
 *
 * FALSE — keep retrieval:
 *   "how does this compare to what's trending <url>"       (comparative)
 *   "is this format working right now <url>"               (freshness + corpus)
 *   "what niche is this and who else is doing it <url>"    (no allow match, and "else")
 *   "what hooks are trending?"                             (no link at all)
 *   "<url>"                                                (bare link, ambiguous)
 *
 * Pure — no I/O, no Prisma — so the client panel can call it to pick its wait
 * copy while the server calls it to decide the actual retrieval.
 */
export function isLinkOnlyAsk(question: string): boolean {
  if (!PASTED_VIDEO_LINK.test(question)) return false;
  // Both pattern sets read the PROSE only. A URL is a bag of path segments and
  // query keys that no author chose ("/explore/", "?feed=", "vs" inside a
  // slug), and letting those land in a word-boundary match would veto or
  // trigger link-only on characters the creator never typed.
  const prose = question.replace(/https?:\/\/[^\s<>"')\]]+/gi, " ");
  if (CORPUS_REFERENCE_PATTERNS.some((re) => re.test(prose))) return false;
  return LINK_ONLY_INTENT_PATTERNS.some((re) => re.test(prose));
}

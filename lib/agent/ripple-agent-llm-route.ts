/**
 * lib/agent/ripple-agent-llm-route.ts — UNDERSTAND THE SENTENCE, DON'T MATCH IT.
 *
 * ═══ WHY THIS EXISTS (owner ruling, 2026-08-20) ═════════════════════════════
 * The owner typed *"can you find 7 viral videos from phrasly creators and add
 * them to my post planner"* and got a help essay telling them to open the
 * Inspiration page and click "Add to Planner" seven times — while
 * `propose_planner_rows`, the tool that does precisely that, sat one routing
 * step away. The immediate cause was one regex (`can|could|should` +
 * `i|we|you`) reading a polite imperative as a how-to question. That single
 * pattern is fixed in ./ripple-agent-route.ts.
 *
 * The owner rejected the fix's whole shape, not just the pattern:
 *
 *   "there shoudlnt be a specific wording, it should just understand what I
 *    want in any wording"
 *
 * `HELP_FRAME_PATTERNS` and `RESEARCH_VOCAB_PATTERNS` are hand-maintained
 * allowlists. Every phrasing nobody thought of falls through to the help
 * essay, and the agent's command menu exists largely to teach creators the
 * magic words. Adding patterns does not fix that; adding patterns IS that.
 *
 * So the DECISION now comes from a model — the same cheap, fast Groq call the
 * help path already runs (`lib/groq-models.ts#GROQ_CHAT_MODEL`, about a
 * second) — and the regex list is demoted to the deterministic fallback.
 *
 * ═══ WHY THIS MODULE IS PURE AND THE NETWORK CALL IS NOT IN IT ══════════════
 * ./ripple-agent-route.ts is pure — no React, no Prisma, no network — which is
 * why the panel can route before it posts anything and why every rule is
 * unit-testable directly. An async provider call would destroy that property
 * for both modules if it lived beside them.
 *
 * The split kept here:
 *   • THIS module owns the PROMPT and the PARSER, and is still pure and
 *     synchronous. Every phrasing-independence claim below is testable with no
 *     network and no mock server.
 *   • `app/api/agent/route-intent/route.ts` owns the fetch, the auth, the
 *     rate limit, the timeout and the metering.
 *   • ./ripple-agent-route.ts stays exactly as pure as it was, and remains
 *     independently testable as the fallback it now is.
 *
 * ═══ THE COST ASYMMETRY SURVIVES THE REWRITE ════════════════════════════════
 * Help answers in ~1s for almost nothing. Research queues a Railway worker job
 * with an up-to-18-minute budget and burns one of the user's hourly slots. A
 * wrong fast answer costs a second and one click to escalate; a wrong slow
 * answer costs minutes, money and a slot the user cannot get back.
 *
 * Therefore every uncertain outcome resolves toward the CHEAP path:
 *   • unparseable output, a missing field, a bad enum  → null → fallback
 *   • confidence below {@link ROUTE_CONFIDENCE_FLOOR}  → null → fallback
 *   • provider down, 429, or slower than the timeout   → null → fallback
 * and the fallback is the existing regex classifier, whose own documented
 * default is likewise help. The model can only ever be a REFINEMENT over that
 * floor, never a new way to reach the expensive path by accident.
 */
import { z } from "zod";
import type { RippleAgentRoute } from "./ripple-agent-route";

/**
 * Below this the model's own answer is discarded and the regex fallback
 * decides instead.
 *
 * 0.6 rather than something stricter because the fallback is not neutral — it
 * is a keyword list that misses whole families of phrasing, which is the bug
 * being fixed. Setting the floor too high would hand most real sentences back
 * to the thing that could not read them. Setting it at zero would let a coin
 * flip queue an 18-minute job. A model that says "probably research, 0.55"
 * about a sentence the keywords cannot read is exactly the case where the
 * cheap path is the right guess.
 */
export const ROUTE_CONFIDENCE_FLOOR = 0.6;

/**
 * What the router recovers from one sentence: WHICH ENGINE, and how sure.
 *
 * ═══ IT USED TO CARRY FIVE MORE FIELDS. THEY WERE NEVER READ ════════════════
 * `action`, `quantity`, `campaign`, `niche` and `timeWindow` shipped with the
 * classifier because the owner named those parameters:
 *
 *   "it should understnad, campaigns, niches, videos within a certain time
 *    period, quantitiy, ect"
 *
 * They were computed by the model, validated here, metered, serialised over
 * HTTP — and then dropped on the floor. `components/inspiration/AskPanel.tsx`
 * types the response as `{ decision?: { route?: RippleAgentRoute } }` and reads
 * nothing else; it then posts the RAW QUESTION to `/api/inspiration/ask`. No
 * other caller exists. Five of seven fields were dead weight.
 *
 * Deleted rather than wired, because wiring them would have made the client the
 * source of truth for query scope — and the server already does this work, from
 * the same sentence, against the caller's own rows, where it is safe:
 *
 *   campaign   `matchAskCampaign`   app/api/inspiration/ask/route.ts:143
 *   niche      `matchAskNiche`      app/api/inspiration/ask/route.ts:313
 *   timeWindow `parseAskTimeWindow` lib/inspiration/ask.ts:1742
 *
 * Verified against the real functions, not assumed: the owner's own sentence
 * ("...7 viral videos from phrasly creators...") yields campaign "Phrasly" with
 * its id, and "could you pull 5 trending hooks from my finance niche" yields
 * niche "finance". The server was never the weak link.
 *
 * `timeWindow` deserves its own note, because "the server sometimes misses one"
 * looks like an argument for keeping it. `parseAskTimeWindow` does miss some
 * phrasings — "since july", "from august", "over the last two weeks" all return
 * no window. But the classifier only ever returned the user's VERBATIM PROSE,
 * never a date range, and the server already holds the entire question. Handing
 * a parser the substring "since july" when it could not parse "since july" out
 * of the full sentence changes precisely nothing. The field was not merely
 * redundant there; it was inert. Those parser gaps are real and worth fixing in
 * `lib/inspiration/ask-time.ts` — that is a different change, on the side that
 * can actually produce a range.
 *
 * `quantity` has no server-side equivalent at all — nothing anywhere parses the
 * "7". It reaches the answering model regardless, because the worker puts the
 * question verbatim into that model's prompt and it emits that many refs. The
 * real ceiling on "find 12 videos" is `RETRIEVAL_K = 8` (lib/inspiration/ask.ts:59),
 * which caps the candidate set before any count is considered. No value this
 * router could have passed would lift it.
 *
 * The rule this leaves behind: this endpoint ROUTES. Anything that scopes a
 * query belongs on the server, derived from the sentence the server already
 * has.
 */
export interface AgentRouteDecision {
  /** Which engine answers. */
  readonly route: RippleAgentRoute;
  /** 0..1. Below {@link ROUTE_CONFIDENCE_FLOOR} the decision is discarded. */
  readonly confidence: number;
}

/**
 * The model's contract.
 *
 * `route` is the only field allowed to fail the parse: a decision with no route
 * is not a decision, and must reach the fallback. `confidence` is `.catch()`-
 * guarded because a junk number should cost the model its answer (it lands
 * below the floor), never crash the parse.
 *
 * `.strip()` is zod's default, so any EXTRA key the model emits is discarded
 * rather than rejected. That matters here: the prompt no longer asks for
 * action/quantity/campaign/niche/timeWindow, but a model that volunteers them
 * anyway must still produce a usable routing decision instead of a fallback.
 */
const decisionSchema = z.object({
  route: z.enum(["help", "research"]),
  confidence: z.number().catch(0).default(0),
});

/**
 * The classifier's system prompt.
 *
 * ═══ IT DESCRIBES THE TWO ENGINES, IT DOES NOT LIST PHRASINGS ═══════════════
 * Listing example sentences would rebuild the allowlist inside the prompt and
 * reproduce the bug one abstraction layer up. What the model needs is what a
 * new teammate would need: what each path COSTS, what each one can DO, and
 * which way to lean when unsure. Phrasing, misspelling, word order and
 * politeness are then the model's problem, which is the entire reason a model
 * is here instead of a regex.
 *
 * The misspelling instruction is explicit because the owner's real message
 * contained two ("understnad", "quantitiy") and they type fast. A classifier
 * that needs correct spelling is a classifier that needs magic words.
 */
export const AGENT_ROUTE_SYSTEM_PROMPT = `You route one message from a short-form video creator to one of two engines inside their content tool, and pull out any structured details it carries. Reply with JSON only.

THE TWO ENGINES

"help" — a fast product-support bot. It knows how the product works and can explain any of it, but it cannot look anything up and cannot change anything. It answers in about one second and costs almost nothing. Anything about how to use the product, why something broke, an account, a plan, a password, billing, a connection that failed, or a post that did not go out, is help.

What "help" does NOT know is video content. It has never seen a video. It cannot say what is trending, what hooks or formats are working, what any creator is posting, or how anything performed, because it has no access to a single video or a single number. Answering such a question from general knowledge would be making it up.

"research" — a heavy background agent over the creator's own library of trending videos, creators and formats. It can search that library, compare, summarise, pull hooks and scripts, read a pasted video link, and it is the ONLY engine that can write to the planner: add new rows with a reference attached, take a reference video off an EXISTING row, or clear EMPTY planner rows that have no footage. Add is not the only planner write. It takes minutes and the creator only gets a few runs per hour.

CHOOSING

Ask what the message WANTS, never how it is worded. A polite question aimed at the assistant ("can you...", "could you...", "would you mind...") is an instruction, not a how-to question. A blunt fragment ("7 viral vids phrasly, planner") is the same instruction. "How do I add videos to my planner?" is asking to be TAUGHT: that is help. "Add some videos to my planner" is asking for it to be DONE: that is research.

Anything that needs looking at real videos, real creators, real numbers, or that asks for something to be put on, taken off, detached from, or cleared on the planner, is research. "Clear my empty planner rows" and "take the reference videos off my upcoming Phrasly rows" are research (do it), not help (teach me). Everything else is help.

The mirror of that: a creator asking whether THEY can do something, or whether the product supports something at all, is asking what is possible — they want to know, not to have it happen. That is help, even when the thing they are asking about is the planner, scheduling, or posting. Wanting to know a capability exists is not asking to use it.

A QUESTION CAN BE RESEARCH. It does not have to contain a request, a command or a verb aimed at you. Asking what is working, what is trending, what is performing, what creators are doing, or for content ideas in some subject area is a question ABOUT REAL VIDEOS, and research is the only engine that can see them — so it is research however plainly or lazily it is asked. Route on what answering it would REQUIRE, not on whether it was phrased as a request.

WHEN UNSURE, ANSWER "help" AND LOWER THE CONFIDENCE. A wrong help answer costs the creator one second and one click to escalate. A wrong research answer costs them minutes and one of their few hourly runs.

If the user content starts with "Previous engine: research", this message is a follow-up in a research thread. A refinement, constraint, or continuation of that request ("similar start not exact words", "different creators", "more like those") is research even when it names no video, creator, or format. A product how-to is still help.

READING THE MESSAGE

Creators type fast and misspell things. Read through typos, missing apostrophes, missing punctuation and odd word order. Never require a keyword.

Reply with exactly this JSON object and nothing else:
{"route":"help"|"research","confidence":<number>}`;

/**
 * Pull the decision out of whatever the model actually emitted.
 *
 * Returns null — meaning "use the fallback" — on anything it cannot read with
 * confidence. See the cost-asymmetry note at the top of this file: null is the
 * safe answer here, and it is deliberately easy to reach.
 *
 * Tolerant about SHAPE (fenced code blocks, a sentence of preamble, trailing
 * commentary) because those are formatting noise every chat model produces
 * sometimes, and refusing them would hand a correct decision back to the
 * keyword list. Strict about CONTENT: an unknown route enum or a
 * below-floor confidence is discarded, never coerced.
 *
 * Pure — no network, no clock, no randomness — so the phrasing-independence
 * tests exercise the real parser against recorded model output.
 */
export function parseAgentRouteDecision(
  raw: string | null | undefined,
): AgentRouteDecision | null {
  if (!raw) return null;
  // The FIRST balanced-looking object wins. A model that narrates before its
  // JSON puts the prose first; one that narrates after leaves trailing text.
  // Slicing between the first "{" and the last "}" survives both without a
  // parser, and JSON.parse rejects anything that slice got wrong.
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = decisionSchema.safeParse(candidate);
  if (!parsed.success) return null;
  if (!(parsed.data.confidence >= ROUTE_CONFIDENCE_FLOOR)) return null;
  return parsed.data;
}

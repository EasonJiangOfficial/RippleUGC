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

/** Actions the agent can take on the planner, beyond just answering. */
export type AgentPlannerAction =
  | "propose_rows"
  | "attach_references"
  | "remove_rows"
  | "detach_references";

/**
 * Everything one sentence can say, recovered in ONE call.
 *
 * The parameters are the ones the owner named:
 *   "it should understnad, campaigns, niches, videos within a certain time
 *    period, quantitiy, ect"
 *
 * They are carried as the user's own WORDS, never as ids. Resolving a name to
 * a row needs the caller's campaign and niche tables, which are Prisma reads —
 * they happen server-side in the ask route, which already does exactly this
 * for campaigns (`lib/inspiration/ask-intent.ts#matchAskCampaign`). Letting a
 * model invent an id would be a tenancy hole; letting it read a name off the
 * sentence is just parsing.
 */
export interface AgentRouteDecision {
  /** Which engine answers. */
  readonly route: RippleAgentRoute;
  /** What the user wants done, if anything beyond an answer. */
  readonly action: AgentPlannerAction | null;
  /** "7 viral videos" → 7. Null when no count was asked for. */
  readonly quantity: number | null;
  /** A campaign named in the prose, verbatim ("phrasly"). */
  readonly campaign: string | null;
  /** A niche named in the prose, verbatim ("finance"). */
  readonly niche: string | null;
  /** A time period named in the prose, verbatim ("this week", "since July"). */
  readonly timeWindow: string | null;
  /** 0..1. Below {@link ROUTE_CONFIDENCE_FLOOR} the decision is discarded. */
  readonly confidence: number;
}

/**
 * ⚠️ The cap is NOT cosmetic. `lib/inspiration/ask-proposal.ts` refuses a
 * proposal over `MAX_ASK_PROPOSAL_ROWS` (20), so a model reading "add 500
 * videos" and echoing 500 would produce a request the worker rejects outright.
 * Clamping here means an absurd count degrades to a large-but-servable one
 * instead of failing the whole ask. A count of zero or below is not a count.
 */
const MAX_PARSED_QUANTITY = 20;

/**
 * A short free-text field the model may fill from the sentence. Capped hard:
 * these strings become SQL `ILIKE` needles and prompt text downstream, and a
 * model that decides to narrate into a "niche" field must not be able to push
 * a paragraph through. Blank and whitespace collapse to null so callers get
 * one absent-value shape rather than two.
 */
const shortText = z
  .string()
  .trim()
  .max(80)
  .transform((s) => (s.length === 0 ? null : s))
  .nullable()
  .catch(null)
  .default(null);

/**
 * The model's contract. Every field is `.catch()`-guarded EXCEPT `route`,
 * because a decision with no route is not a decision — that one must fail the
 * parse and reach the fallback. A junk `quantity` alongside a clear route is a
 * different matter: dropping the number is better than dropping the routing
 * fix the whole change exists for.
 */
const decisionSchema = z.object({
  route: z.enum(["help", "research"]),
  action: z
    .enum(["propose_rows", "attach_references", "remove_rows", "detach_references"])
    .nullable()
    .catch(null)
    .default(null),
  quantity: z
    .number()
    .nullable()
    .catch(null)
    .default(null)
    .transform((n) =>
      n === null || !Number.isFinite(n) || n < 1
        ? null
        : Math.min(Math.floor(n), MAX_PARSED_QUANTITY),
    ),
  campaign: shortText,
  niche: shortText,
  timeWindow: shortText,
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

"research" — a heavy background agent over the creator's own library of trending videos, creators and formats. It can search that library, compare, summarise, pull hooks and scripts, read a pasted video link, and it is the ONLY engine that can put rows on the creator's post planner, attach a reference video to a row, or take a row back off. It takes minutes and the creator only gets a few runs per hour.

CHOOSING

Ask what the message WANTS, never how it is worded. A polite question aimed at the assistant ("can you...", "could you...", "would you mind...") is an instruction, not a how-to question. A blunt fragment ("7 viral vids phrasly, planner") is the same instruction. "How do I add videos to my planner?" is asking to be TAUGHT: that is help. "Add some videos to my planner" is asking for it to be DONE: that is research.

Anything that needs looking at real videos, real creators, real numbers, or that asks for something to be put on or taken off the planner, is research. Everything else is help.

The mirror of that: a creator asking whether THEY can do something, or whether the product supports something at all, is asking what is possible — they want to know, not to have it happen. That is help, even when the thing they are asking about is the planner, scheduling, or posting. Wanting to know a capability exists is not asking to use it.

A QUESTION CAN BE RESEARCH. It does not have to contain a request, a command or a verb aimed at you. Asking what is working, what is trending, what is performing, what creators are doing, or for content ideas in some subject area is a question ABOUT REAL VIDEOS, and research is the only engine that can see them — so it is research however plainly or lazily it is asked. Route on what answering it would REQUIRE, not on whether it was phrased as a request.

WHEN UNSURE, ANSWER "help" AND LOWER THE CONFIDENCE. A wrong help answer costs the creator one second and one click to escalate. A wrong research answer costs them minutes and one of their few hourly runs.

DETAILS TO EXTRACT

Creators type fast and misspell things. Read through typos, missing apostrophes, missing punctuation and odd word order. Never require a keyword.

action — what they want done to the planner, or null if they only want an answer. Null unless they actually asked for their planner or schedule to change; wanting information about videos is not wanting rows added.
  "propose_rows"        put new rows on the planner
  "attach_references"   attach a reference video to a row that already exists
  "remove_rows"         take rows off the planner
  "detach_references"   remove a reference video, keeping the row
quantity — a whole number if they asked for a specific count ("7 viral videos", "a couple more" is not a number, so null), else null.
campaign — the specific campaign, brand or client they scoped the request to, copied from their own words. A proper noun that only means something inside this creator's own account is a campaign, not a niche, even when they hang a word like "creators", "videos" or "clips" off it — copy just the name. Else null.
niche — the broad subject area the content is about: its topic or vertical, the kind of category anyone outside this account would recognise. Copy it from their own words. Else null.
timeWindow — a time period they scoped to, copied from their own words ("this week", "last 30 days", "since July"), else null.
confidence — 0 to 1, how sure you are of "route".

Reply with exactly this JSON object and nothing else:
{"route":"help"|"research","action":<string|null>,"quantity":<number|null>,"campaign":<string|null>,"niche":<string|null>,"timeWindow":<string|null>,"confidence":<number>}`;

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

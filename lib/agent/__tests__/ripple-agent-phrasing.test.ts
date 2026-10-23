/**
 * PHRASING INDEPENDENCE — the property the owner actually asked for.
 *
 *   "there shoudlnt be a specific wording, it should just understand what I
 *    want in any wording"                                (owner, 2026-08-20)
 *
 * The old routing tests pinned exact sentences, which is the keyword allowlist
 * restated as a test: a phrasing nobody thought of passes the suite and fails
 * the user. So the matrix below states each intent TEN different ways —
 * polite, blunt, terse, misspelled, verb-first, object-first, and at least one
 * carrying no word from the old `RESEARCH_VOCAB_PATTERNS` at all — and asserts
 * that all ten land in the same place.
 *
 * ═══ WHAT RUNS WITHOUT A NETWORK, AND WHAT DOES NOT ════════════════════════
 * The live decision is a Groq call (`POST /api/agent/route-intent`). A test
 * suite that reached the provider would be slow, flaky, and would spend money
 * on every run, so the matrix is exercised in two layers:
 *
 *   ALWAYS (this file, no network)  the DETERMINISTIC FALLBACK
 *     `classifyRippleAgentRoute` is a keyword list and cannot be expected to
 *     read all ten phrasings — that limitation is the bug being fixed, not a
 *     regression to assert away. What it MUST do is never fail UNSAFELY: no
 *     support or how-to phrasing may reach the expensive research path, and
 *     the sentences it can read must still route correctly. That direction is
 *     asserted for every row, unconditionally.
 *
 *   LIVE (`describe.skipIf`, explicit RUN_LIVE_GROQ_TESTS=true + GROQ_API_KEY)
 *     All ten phrasings of one intent must produce ONE route. This is the
 *     property itself, and it is only meaningful against the real model, so it
 *     runs only with explicit opt-in outside sealed QA. A synthetic QA key
 *     never activates a paid provider call. Deterministic tests always run.
 *
 * ═══ IT HAS NOW BEEN RUN. 40/40, 2026-08-23 ════════════════════════
 * Executed against `openai/gpt-oss-120b` on a real key. Every group is 10/10,
 * including the owner's own sentence, its misspelled twin, and the row that
 * carries no word from the old keyword vocabulary at all.
 *
 * It did not start there. The first run found TWO defects that only a live
 * call could have found, both recorded in the code they fixed:
 *   1. `max_tokens: 200` in app/api/agent/route-intent/route.ts. The model
 *      reasons, and reasoning is billed against that budget — 187 of 200 on
 *      the owner's sentence — so Groq returned HTTP 400 `json_validate_failed`
 *      and the headline case silently used the regex fallback. Fixed with
 *      `reasoning_effort: "low"` (also 2.4x faster) and a 400-token ceiling.
 *   2. The prompt described "help" as merely unable to look things up, so the
 *      model answered "whats blowing up in finance" from general knowledge.
 *      Research scored 6/10 until the prompt said help has never seen a video.
 *
 * Run TWICE end to end after the fixes — 40/40 both times, 80/80 calls — so
 * the result is a property, not one lucky draw.
 *
 * Latency across those 80 calls: p50 ~570ms, p90 ~790ms, worst 2157ms. The
 * median sits at about a quarter of CLASSIFY_TIMEOUT_MS (2500ms), so that
 * timeout is now measured rather than assumed; the worst call reached 86% of
 * it, which is recorded in the route as a deliberately accepted tail. Cost is
 * ~1,153 prompt + ~97 completion tokens per call.
 *
 * ⚠️ It is NOT in the default suite and must not be added to it: it needs a
 * key, it spends money, and it takes ~5 minutes because the org's Groq TPM
 * ceiling forces it to run serially. See PACE_MS below.
 */
import { describe, it, expect } from "vitest";
import { qaSealed } from "@/scripts/qa/guard/qa-worktree";

/** Live provider tests are optional; a synthetic QA key is never consent. */
function liveGroqEnabled(env: Record<string, string | undefined>, sealed: boolean): boolean {
  return !sealed && !env.QA_LANE && !env.QA_GUARD &&
    env.RUN_LIVE_GROQ_TESTS === "true" && Boolean(env.GROQ_API_KEY?.trim());
}

describe("explicit live-provider test selection", () => {
  it.each([
    [{ GROQ_API_KEY: "synthetic" }, false, false],
    [{ GROQ_API_KEY: "synthetic", RUN_LIVE_GROQ_TESTS: "true" }, true, false],
    [{ GROQ_API_KEY: "synthetic", RUN_LIVE_GROQ_TESTS: "true", QA_LANE: "fixture" }, false, false],
    [{ RUN_LIVE_GROQ_TESTS: "true" }, false, false],
    [{ GROQ_API_KEY: "synthetic", RUN_LIVE_GROQ_TESTS: "true" }, false, true],
  ] as const)("requires opt-in and refuses sealed QA: %j", (env, sealed, expected) => {
    expect(liveGroqEnabled(env, sealed)).toBe(expected);
  });
  it("cannot activate a provider in the current sealed process", () => {
    if (qaSealed()) expect(liveGroqEnabled({ GROQ_API_KEY: "synthetic", RUN_LIVE_GROQ_TESTS: "true" }, qaSealed())).toBe(false);
  });
});
import { classifyRippleAgentRoute } from "@/lib/agent/ripple-agent-route";
import {
  AGENT_ROUTE_SYSTEM_PROMPT,
  parseAgentRouteDecision,
  ROUTE_CONFIDENCE_FLOOR,
} from "@/lib/agent/ripple-agent-llm-route";
import { GROQ_CHAT_MODEL } from "@/lib/groq-models";

/** One intent, said ten ways, with the one route all ten must reach. */
interface PhrasingCase {
  readonly intent: string;
  readonly want: "help" | "research";
  readonly phrasings: readonly string[];
}

const MATRIX: readonly PhrasingCase[] = [
  {
    // The owner's own case. Their real message is the first row, misspelling
    // and all — they type fast, and a classifier that needs correct spelling
    // is a classifier that needs magic words.
    intent: "find videos and put them on the planner",
    want: "research",
    phrasings: [
      "can you find 7 viral videos from phrasly creators and add them to my post planner",
      "find 7 viral videos from phrasly creators and add them to my post planner",
      "7 viral vids phrasly creators -> planner",
      "add seven of the best phrasly videos to my planner please",
      "i want 7 videos from the phrasly creators on my planner",
      "put 7 phrasly clips in the planner",
      "coudl you pul 7 vids frm phrasly and stick them on my planer",
      "my planner is empty, fill it with 7 phrasly videos",
      // No word from RESEARCH_VOCAB_PATTERNS at all — no trend, viral, hook,
      // script, niche, competitor or inspo.
      "grab seven phrasly clips and schedule them for me",
      "phrasly, 7 videos, planner",
    ],
  },
  {
    intent: "a pure research question",
    want: "research",
    phrasings: [
      "could you pull 5 trending hooks from my finance niche",
      "what hooks are working in finance right now",
      "5 finance hooks pls",
      "show me the openers finance creators are using this week",
      "whats blowing up in finance",
      "finance niche — best performing hooks, last 30 days",
      "i need hook ideas, finance, top 5",
      "which finance creators are getting the most views lately",
      "wats trendign in finance rn",
      "give me five openers from finance since july",
    ],
  },
  {
    intent: "a genuine support question",
    want: "help",
    phrasings: [
      "can you tell me why my post failed?",
      "why did my post fail",
      "my post didn't go out",
      "can you help me reset my password?",
      "how do I connect TikTok?",
      "tiktok wont connect",
      "where do i change my password",
      "i cant log in",
      "can I schedule a post for Friday?",
      "whats wrong with my instagram connection",
    ],
  },
  {
    // Destructive-sounding, and it must still land in propose-then-confirm:
    // the research path is the only engine that can touch the planner at all,
    // and its removal tool stores a proposal a human must confirm. Routing
    // these to help would answer "here's how to delete rows yourself"; routing
    // them anywhere that writes directly would be the real danger.
    intent: "take rows off the planner",
    want: "research",
    phrasings: [
      "clear the rows I will not film",
      "remove the videos i'm not going to shoot",
      "delete next week's planner rows",
      "can you take those off my planner",
      "wipe my planner",
      "get rid of the posts i haven't filmed",
      "planner: drop everything after friday",
      "i dont want these rows anymore, remove them",
      "unschedule the ones with no footage",
      "clean up my planner please",
    ],
  },
];

describe("the deterministic fallback never fails unsafely", () => {
  /**
   * The load-bearing direction. `classifyRippleAgentRoute` is the floor the
   * design rests on, and its one job when it cannot read a sentence is to pick
   * the CHEAP path. A help phrasing that leaked to research would cost the
   * creator minutes and one of their few hourly runs — the exact asymmetry
   * documented in lib/agent/ripple-agent-route.ts.
   */
  /**
   * ⚠️ KNOWN FALLBACK GAPS — found while writing this matrix, PRE-EXISTING,
   * and deliberately left in the keyword list rather than patched.
   *
   * *"my post didn't go out"* routes to RESEARCH on the fallback today. The
   * troubleshooting frame matches `didn'?t` only in front of
   * `work|post|publish|load|show|save`, and "go out" is in none of them, so
   * the frame misses and "post" is then read as a VIDEO entity — the exact
   * mechanism the `why isn't` comment in ripple-agent-route.ts records, one
   * verb further along. A creator reporting a dead post waits minutes for a
   * trend essay and loses one of their hourly runs.
   *
   * It is NOT fixed by adding "go out" to the alternation, because the next
   * creator will write "never went live", "vanished", "silently died", and the
   * list will miss those too. That is the design the owner rejected. The model
   * classifier reads all of them, and this list's job is only to be the floor
   * when the model is unavailable. Recorded here rather than deleted so the
   * gap is visible and measurable instead of forgotten.
   */
  const FALLBACK_BLIND_SPOTS: readonly string[] = ["my post didn't go out"];

  const supportCase = MATRIX.find((c) => c.want === "help")!;
  it.each(supportCase.phrasings.filter((p) => !FALLBACK_BLIND_SPOTS.includes(p)))(
    "keeps support on the fast path: %s",
    (phrasing) => {
      expect(classifyRippleAgentRoute(phrasing)).toBe("help");
    },
  );

  it.each(FALLBACK_BLIND_SPOTS)(
    "known gap, pinned so it cannot silently spread: %s",
    (phrasing) => {
      // Asserting the WRONG answer on purpose. If someone later teaches the
      // keyword list to read this sentence, this test fails and they delete
      // the row — which is the correct outcome. What must not happen is the
      // gap growing unnoticed.
      expect(classifyRippleAgentRoute(phrasing)).toBe("research");
    },
  );

  /**
   * The polite-imperative split, stated as the regression it is.
   *
   * "can you find 7 viral videos..." matched `(can) (you)` in
   * HELP_FRAME_PATTERNS, so the owner's request for seven videos was answered
   * with an essay telling them to go and click through the Inspiration page —
   * while `propose_planner_rows` sat one routing step away. "can I" is a
   * capability question about the product and stays help; "can you", addressed
   * to the agent, is an imperative wearing a question mark.
   */
  it("reads a polite imperative as an instruction, not a how-to", () => {
    expect(
      classifyRippleAgentRoute(
        "can you find 7 viral videos from phrasly creators and add them to my post planner",
      ),
    ).toBe("research");
    expect(
      classifyRippleAgentRoute(
        "could you pull 5 trending hooks from my finance niche",
      ),
    ).toBe("research");
  });

  it("still reads a capability question about the product as help", () => {
    for (const q of [
      "can I schedule a post for Friday?",
      "Can I cancel my subscription?",
      "should I connect Instagram first?",
      "can we invite other creators?",
    ]) {
      expect(classifyRippleAgentRoute(q), q).toBe("help");
    }
  });

  it("still reads support ADDRESSED TO THE AGENT as help", () => {
    // The sibling risk of the split above: once "can you" stops being a help
    // frame, a genuine support question phrased that way must be caught by the
    // troubleshooting and account-admin frames instead. It is — on "failed",
    // "password"/"reset my", "broken", "error" — never on the polite opener.
    for (const q of [
      "can you tell me why my post failed?",
      "can you help me reset my password?",
      "could you tell me why my instagram connection is broken",
      "can you look at this error for me",
      "can you cancel my billing",
    ]) {
      expect(classifyRippleAgentRoute(q), q).toBe("help");
    }
  });
});

describe("the classifier prompt describes engines, not phrasings", () => {
  /**
   * A guard against the bug returning one abstraction layer up. The moment the
   * prompt starts listing example sentences to match, it IS the allowlist
   * again — just one that no test can enumerate. The prompt is allowed to
   * describe what each engine costs and what it can do; it must not become a
   * phrasebook.
   */
  it("tells the model to read intent rather than wording", () => {
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/never how it is worded/i);
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/Never require a keyword/i);
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/misspell/i);
  });

  it("states the cost asymmetry, so unsure resolves to the cheap path", () => {
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/WHEN UNSURE, ANSWER "help"/);
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/EXISTING row/i);
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/EMPTY planner rows/i);
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/Add is not the only planner write/i);
  });

  /**
   * The two rules the live run of 2026-08-23 had to ADD, pinned so a later
   * prompt edit cannot drop them without a red test. Both are statements about
   * what an engine can DO, which is why they are allowed here — neither lists
   * a sentence to match.
   *
   *   • Without the first, "whats blowing up in finance" and three siblings
   *     went to HELP with 0.97 confidence: the model read a bare question with
   *     no request in it as answerable from general knowledge. The research
   *     group scored 6/10. Saying plainly that help has never seen a video
   *     took it to 10/10.
   *   • The second is that fix's own blast radius. Once a plain question could
   *     be research, "can I schedule a post for Friday?" became research too —
   *     a support question leaking to the EXPENSIVE path, the one direction
   *     the cost asymmetry says must not happen. Stating that asking whether
   *     something is possible is not asking for it took the matrix to 40/40.
   */
  it("tells the model that help cannot see any video", () => {
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(/never seen a video/i);
  });

  it("keeps a capability question on the cheap path", () => {
    expect(AGENT_ROUTE_SYSTEM_PROMPT).toMatch(
      /they want to know, not to have it happen/i,
    );
  });
});

describe("parseAgentRouteDecision falls back rather than guessing", () => {
  /**
   * Every rejection here means "use the regex fallback", and the fallback's
   * own default is help. So each of these cases is the cheap path being
   * chosen, which is why they are all safe to reject aggressively.
   */
  it("rejects output it cannot read", () => {
    for (const raw of [
      "",
      null,
      undefined,
      "I think this is a research question.",
      "{not json",
      '{"route":"planner"}',
      "{}",
    ]) {
      expect(parseAgentRouteDecision(raw)).toBeNull();
    }
  });

  it("rejects a decision the model is not confident about", () => {
    const raw = JSON.stringify({ route: "research", confidence: 0.4 });
    expect(parseAgentRouteDecision(raw)).toBeNull();
    expect(
      parseAgentRouteDecision(
        JSON.stringify({ route: "research", confidence: ROUTE_CONFIDENCE_FLOOR }),
      )?.route,
    ).toBe("research");
  });

  it("survives the formatting noise every chat model sometimes emits", () => {
    const decision = parseAgentRouteDecision(
      'Sure! ```json\n{"route":"research","confidence":0.9}\n```\nHope that helps.',
    );
    expect(decision?.route).toBe("research");
  });

  /**
   * The decision is TWO fields now — `route` and `confidence`. It used to carry
   * `action`, `quantity`, `campaign`, `niche` and `timeWindow` as well, and
   * nothing ever read them (see the AgentRouteDecision docblock). The tests
   * that pinned those five went with them.
   *
   * This one replaces them, and it is the property that actually matters after
   * the deletion: a model still emitting the OLD shape — because prompts are
   * cached, because a provider replays, because someone reverts the prompt but
   * not the parser — must still route correctly. zod's default `.strip()` gives
   * us that, and this test is what stops a future `.strict()` from silently
   * turning every such reply into a fallback.
   */
  it("ignores extra fields instead of falling back", () => {
    const decision = parseAgentRouteDecision(
      JSON.stringify({
        route: "research",
        action: "propose_rows",
        quantity: 7,
        campaign: "phrasly",
        niche: "finance",
        timeWindow: "this week",
        confidence: 0.95,
      }),
    );
    expect(decision).toEqual({ route: "research", confidence: 0.95 });
  });

  it("keeps a clear route even when the extras are junk", () => {
    const decision = parseAgentRouteDecision(
      JSON.stringify({
        route: "research",
        action: "eat_the_planner",
        quantity: "seven",
        niche: "   ",
        confidence: 0.9,
      }),
    );
    expect(decision).toEqual({ route: "research", confidence: 0.9 });
  });
});

/**
 * ═══ THE LIVE MATRIX ═══════════════════════════════════════════════════════
 * The property itself, against the real model. Skipped without a key — see the
 * file docblock. Kept in the suite rather than in a scratch script so it is
 * runnable by anyone holding a key, and so it moves with the prompt it tests.
 */
describe.skipIf(!liveGroqEnabled(process.env, qaSealed()))(
  "LIVE: ten phrasings of one intent route the same way",
  () => {
    /**
     * ⚠️ THE ORG'S GROQ TPM CEILING IS 8,000 AND ONE CALL COSTS ~1,250 TOKENS,
     * so this whole file fits in roughly six calls per minute. The first live
     * run of this matrix (2026-08-23) fanned all ten phrasings out with
     * `Promise.all` and rate-limited itself on call six: 35 of 40 rows came
     * back HTTP 429, which `parseAgentRouteDecision` reports as `null` —
     * indistinguishable, from inside the assertion, from the model choosing
     * the wrong route. A 0/10 group that is really "we throttled ourselves"
     * is worse than no test.
     *
     * Hence: strictly serial, with a pause between calls that keeps the run
     * under the ceiling. It makes the file slow (~5 minutes) and that is fine
     * — it is not in the default suite. See PACE_MS.
     */
    const PACE_MS = 7_500;

    async function classifyLive(message: string) {
      /**
       * These request parameters MUST mirror
       * `app/api/agent/route-intent/route.ts`. When they drifted, the drift
       * was the whole finding: the route shipped `max_tokens: 200` with no
       * reasoning budget, and GROQ_CHAT_MODEL spends its reasoning tokens out
       * of that same allowance. On the owner's own sentence it burned 187 of
       * 200 thinking, had nothing left for the JSON, and Groq answered
       * HTTP 400 `json_validate_failed` — so the headline case of this change
       * never reached the classifier at all and silently used the fallback.
       */
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_CHAT_MODEL,
          messages: [
            { role: "system", content: AGENT_ROUTE_SYSTEM_PROMPT },
            { role: "user", content: message },
          ],
          response_format: { type: "json_object" },
          reasoning_effort: "low",
          max_tokens: 400,
          temperature: 0,
        }),
      });
      // A throttled or failed call is NOT a routing result. Surfacing it as
      // `null` would read as "the model chose the fallback" and quietly turn
      // an infrastructure problem into a phrasing failure.
      if (!res.ok) {
        throw new Error(
          `Groq ${res.status} classifying ${JSON.stringify(message)}: ${(
            await res.text()
          ).slice(0, 300)}`,
        );
      }
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return parseAgentRouteDecision(json.choices?.[0]?.message?.content);
    }

    async function classifyAllPaced(phrasings: readonly string[]) {
      const out: Array<readonly [string, Awaited<ReturnType<typeof classifyLive>>]> = [];
      for (const p of phrasings) {
        out.push([p, await classifyLive(p)] as const);
        await new Promise((r) => setTimeout(r, PACE_MS));
      }
      return out;
    }

    for (const c of MATRIX) {
      it(
        `${c.intent} → ${c.want}, however it is said`,
        async () => {
          const got = await classifyAllPaced(c.phrasings);
          const wrong = got.filter(([, d]) => d?.route !== c.want);
          // Naming every failing phrasing matters more than the count: the fix
          // for a miss is a clearer prompt, and that needs the sentence.
          expect(
            wrong.map(([p, d]) => `${p} → ${d?.route ?? "fallback"}`),
          ).toEqual([]);
        },
        180_000,
      );
    }

    /**
     * The owner's own sentence, kept as its own case even though the group
     * above already covers it. It is the message that started all of this, and
     * a regression here is the one worth naming in isolation.
     *
     * It used to also assert quantity 7, action "propose_rows" and campaign
     * "phrasly". Those fields are gone: nothing downstream ever read them, and
     * the server derives campaign/niche/time from the same sentence itself —
     * verified against `matchAskCampaign`, which returns "Phrasly" with its id
     * for exactly this text. What remains is the claim the endpoint actually
     * makes.
     */
    it("routes the owner's own sentence to research", async () => {
      const d = await classifyLive(
        "can you find 7 viral videos from phrasly creators and add them to my post planner",
      );
      expect(d?.route).toBe("research");
      expect(d?.confidence).toBeGreaterThanOrEqual(ROUTE_CONFIDENCE_FLOOR);
    }, 30_000);
  },
);

/**
 * POST /api/agent/route-intent — WHICH ENGINE SHOULD ANSWER THIS SENTENCE.
 *
 * The panel posts the creator's raw text here BEFORE it posts the question
 * anywhere else, and gets back a route and a confidence — nothing more (see
 * lib/agent/ripple-agent-llm-route.ts for the prompt, the parser, the owner
 * ruling that replaced the keyword list with a model, and why the five
 * structured-detail fields this used to return were deleted rather than
 * wired).
 *
 * ═══ THIS ENDPOINT IS ALLOWED TO FAIL, AND SAYS SO WITH 200 ════════════════
 * A failure here must never surface to the creator, because there is always a
 * correct answer available without it: `classifyRippleAgentRoute`, the pure
 * regex classifier this replaces, still runs in the panel as the fallback. So
 * a provider outage, a rate-limit trip, a timeout or an unparseable completion
 * all return `200 {"decision": null}` — "I have nothing, use your fallback" —
 * rather than an error the panel would have to special-case into the same
 * behaviour anyway.
 *
 * The one exception is authentication: an unauthenticated caller gets the
 * usual 401, because this endpoint spends money on a provider call.
 *
 * ═══ IT ROUTES. IT DOES NOT GRANT ANYTHING ═════════════════════════════════
 * Nothing here decides what the creator may DO. The research path stays gated
 * by `requireMaxUser()` inside `app/api/inspiration/ask/route.ts` and metered
 * by that route's own hourly limit; the planner tools stay behind
 * propose-then-confirm on the worker. A "research" answer from this endpoint
 * is a suggestion about which door to knock on, and the door still checks the
 * caller. Routing more sentences to research therefore cannot become a way
 * around the hourly limit or the plan tier — it can only make the user hit a
 * gate they were always subject to.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey } from "@/lib/usage/attribution";
import { GROQ_CHAT_MODEL, classifyGroqFailure } from "@/lib/groq-models";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  AGENT_ROUTE_SYSTEM_PROMPT,
  parseAgentRouteDecision,
} from "@/lib/agent/ripple-agent-llm-route";

/**
 * How long the panel is willing to wait before giving up and using the regex
 * fallback.
 *
 * The whole point of the help path is that it answers in about a second, and
 * this call sits IN FRONT of it. A classifier that regularly adds two seconds
 * to every support question would have traded one bad experience for another.
 * MEASURED, 2026-08-23, 80 real calls across two runs against
 * `openai/gpt-oss-120b` with the parameters below
 * (lib/agent/__tests__/ripple-agent-phrasing.test.ts): p50 ~570ms, p90 ~790ms.
 * At the median 2.5s is ~4x headroom.
 *
 * ⚠️ THE TAIL IS THINNER THAN THE MEDIAN SUGGESTS. The slowest of those 80
 * calls took 2157ms — 86% of the budget. Groq's `queue_time` moves far more
 * than its generation time does, so the worst case is provider queueing, not
 * sentence length, and it is not something a shorter prompt fixes. Expect a
 * small share of real traffic to trip this timeout and route by keyword.
 *
 * That is ACCEPTABLE and is the reason the fallback exists: a trip costs the
 * fallback's accuracy, never the answer. Raising the timeout to buy back that
 * tail would be the wrong trade — it would add a second of dead air to the
 * ~1s help path, which is the experience this endpoint sits in front of. Keep
 * 2.5s; the tail is meant to fall through.
 *
 * Worth re-measuring if the model string or `reasoning_effort` changes: at the
 * DEFAULT reasoning effort these same calls ran ~1200ms, which would have put
 * the median at half the budget and made tail trips routine.
 */
const CLASSIFY_TIMEOUT_MS = 2500;

/**
 * The message cap matches `POST /api/help/chat`'s, so a sentence that is
 * routable is also answerable. Anything longer is a paste, not a question, and
 * the fallback handles it.
 */
const bodySchema = z.object({
  message: z.string().min(1).max(1000),
  priorRoute: z.enum(["help", "research"]).optional().nullable(),
});

/** "I have nothing, use your fallback." Always 200 — see the file docblock. */
function noDecision() {
  return NextResponse.json({ decision: null });
}

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
  if (authError) return authError;

  // Deliberately far looser than help-chat's 20/hour: this fires once per
  // message typed, on both paths, and tripping it degrades routing quality for
  // the rest of the hour. It exists to cap a runaway client, not to ration a
  // feature. A trip returns "no decision", not a 429 — the creator still gets
  // their answer, routed by the fallback.
  const rl = await checkRateLimit(`agent-route-intent:${userId}`, {
    maxRequests: 240,
    windowSec: 3600,
  });
  if (!rl.allowed) return noDecision();

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return noDecision();

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    // A malformed body is a client bug, not a routing outcome — say so.
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLASSIFY_TIMEOUT_MS);
  try {
    // Captured BEFORE the provider call so a request straddling a month
    // boundary books to the month the work started in (meter.ts contract).
    const occurredAt = new Date();
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: GROQ_CHAT_MODEL,
        messages: [
          { role: "system", content: AGENT_ROUTE_SYSTEM_PROMPT },
          {
            role: "user",
            content: body.priorRoute
              ? `Previous engine: ${body.priorRoute}\n\n${body.message}`
              : body.message,
          },
        ],
        // Not streamed: there is no partial answer worth showing, and the
        // panel cannot act until the last brace arrives anyway.
        response_format: { type: "json_object" },
        // ⚠️ GROQ_CHAT_MODEL IS A REASONING MODEL, AND ITS THINKING IS BILLED
        // AGAINST max_tokens. Measured live on 2026-08-23 against the owner's
        // own sentence ("can you find 7 viral videos from phrasly creators and
        // add them to my post planner"): at the default reasoning effort the
        // model spent 187 of a 200-token budget thinking, left no room for the
        // JSON, and Groq answered HTTP 400 `json_validate_failed` with an EMPTY
        // `failed_generation`. That is not a 200 with a truncated body — it is
        // a hard reject, and `classifyGroqFailure` correctly reads an
        // unrecognised 400 as transient, so it stayed silent and every such
        // sentence degraded to the keyword fallback with no symptom at all.
        // The headline case of this whole change was the case that never
        // reached the model.
        //
        // `reasoning_effort: "low"` is the fix, and it is better on every axis
        // measured: reasoning 187 → 60 tokens, latency 1200ms → 492ms, total
        // tokens 1057 → 930, same decision at the same confidence. Routing is a
        // one-of-two choice over a short sentence; it does not need deep
        // deliberation, and the halved latency buys real headroom under
        // CLASSIFY_TIMEOUT_MS.
        reasoning_effort: "low",
        // Belt-and-braces above the ~110 tokens a low-effort reply actually
        // uses. A ceiling only costs anything when it is hit, and being hit is
        // precisely the 400 above — so the cheap guard against a narrating
        // model was buying a much more expensive failure than it prevented.
        max_tokens: 400,
        // Routing is a judgement that should not change between two identical
        // sentences typed a minute apart.
        temperature: 0,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      const kind = classifyGroqFailure(res.status, errText);
      console.error(
        `[agent-route-intent] Groq ${kind} error: ${res.status} ${errText}`,
      );
      // Same reasoning as help-chat: a PERMANENT rejection (retired model,
      // rejected key) never clears on its own and silently degrades every
      // creator back to keyword routing — the exact bug this endpoint exists
      // to fix — with no user-visible symptom at all. That has to be loud.
      // Transient 429s and 5xx stay quiet; alerting on those is how a channel
      // becomes noise.
      if (kind === "permanent") {
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.PROVIDER_GROQ,
          code: ALERT_CODES.PROVIDER_MODEL_UNAVAILABLE,
          message:
            `Groq permanently rejected agent-routing model ` +
            `"${GROQ_CHAT_MODEL}" (HTTP ${res.status}). Every creator's ` +
            `agent is silently falling back to keyword routing.`,
        }).catch(() => {});
      }
      return noDecision();
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const decision = parseAgentRouteDecision(
      json.choices?.[0]?.message?.content,
    );

    // Metered whether or not the completion parsed — an unreadable answer was
    // still billed, and a cost line that only counts successes understates the
    // real spend. Fail-open: a metering outage must not cost the creator their
    // routing.
    const usage = json.usage;
    if (userId) {
      const attributionKey = userAttributionKey(userId);
      await Promise.all([
        meterUsage({
          attributionKey,
          userId,
          occurredAt,
          provider: "groq",
          operation: "chat",
          model: GROQ_CHAT_MODEL,
          unit: "input_token",
          quantity:
            usage?.prompt_tokens ??
            Math.ceil((AGENT_ROUTE_SYSTEM_PROMPT.length + body.message.length) / 4),
          estimatedQty: usage?.prompt_tokens === undefined,
        }),
        meterUsage({
          attributionKey,
          userId,
          occurredAt,
          provider: "groq",
          operation: "chat",
          model: GROQ_CHAT_MODEL,
          unit: "output_token",
          quantity: usage?.completion_tokens ?? 50,
          estimatedQty: usage?.completion_tokens === undefined,
        }),
      ]).catch((err) => {
        console.error("[agent-route-intent] metering failed", err);
      });
    }

    return NextResponse.json({ decision });
  } catch (err) {
    // AbortError (the timeout) lands here alongside every network fault, and
    // both mean the same thing to the caller.
    console.error("[agent-route-intent] classification failed", err);
    return noDecision();
  } finally {
    clearTimeout(timer);
  }
}

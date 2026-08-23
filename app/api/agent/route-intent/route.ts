/**
 * POST /api/agent/route-intent — WHICH ENGINE SHOULD ANSWER THIS SENTENCE.
 *
 * The panel posts the creator's raw text here BEFORE it posts the question
 * anywhere else, and gets back a route plus whatever structured detail the
 * sentence carried (see lib/agent/ripple-agent-llm-route.ts for the prompt,
 * the parser, and the owner ruling that replaced the keyword list with a
 * model).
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
 * Groq returns this ~120-token completion in a few hundred milliseconds; 2.5s
 * is generous headroom, and blowing through it costs only the fallback's
 * accuracy, never the answer.
 */
const CLASSIFY_TIMEOUT_MS = 2500;

/**
 * The message cap matches `POST /api/help/chat`'s, so a sentence that is
 * routable is also answerable. Anything longer is a paste, not a question, and
 * the fallback handles it.
 */
const bodySchema = z.object({
  message: z.string().min(1).max(1000),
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
          { role: "user", content: body.message },
        ],
        // Not streamed: there is no partial answer worth showing, and the
        // panel cannot act until the last brace arrives anyway.
        response_format: { type: "json_object" },
        // ~120 tokens of JSON is the whole reply. A low ceiling is also the
        // cheapest possible guard against a model that starts narrating.
        max_tokens: 200,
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

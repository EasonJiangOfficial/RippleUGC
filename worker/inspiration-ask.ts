/**
 * Inspiration Ask worker — Inspiration Creators v2, layer 5.
 *
 * Ask RAG chat is answered here, on the Railway worker (yt-dlp for pasted
 * video links cannot run in a Vercel serverless function). Each job carries
 * the user's question, the pgvector-retrieved grounding context the API route
 * already gathered, and any pasted TikTok/Instagram/YouTube video links.
 *
 * Flow:
 *   1. Resolve + transcribe any user-provided video links (needs yt-dlp —
 *      MUST run here, never in the Vercel route; see
 *      lib/inspiration/ask-links.ts). Per-link failures are collected, never
 *      fatal to the ask.
 *   2. Build the RAG prompt (system + retrieved corpus + provided videos +
 *      question), and classify the question's model tier — generative
 *      (web search), creative (no web), or lookup (no web) — with no extra
 *      LLM call. See lib/inspiration/ask.ts#classifyAskModelTier.
 *   3. Call OpenAI Responses API (`gpt-5.6-luna` @ `reasoning: { effort:
 *      "high" }` as of 2026-07-31) with `OPENAI_API_KEY`. The GENERATIVE tier
 *      alone gets `tools: [{ type: "web_search" }]` so asks that need
 *      outside information stay grounded; CREATIVE and LOOKUP get no tools.
 *      Auth is metered API billing — never the Claude Code CLI /
 *      `CLAUDE_CODE_OAUTH_TOKEN` subscription path.
 *   4. Append a deterministic note for any failed/excess video links, then
 *      write the answer back to the TrendAskQuery row, status `done`. On any
 *      failure, status `failed` with a user-friendly message.
 *
 * Runs on the Railway worker via a side-effect import from worker/index.ts.
 *
 * This module ALSO owns the terminal state of every TrendAskQuery row, because
 * nothing else in the repo writes one: a 10-minute cron (see
 * {@link sweepOrphanedAskRows}) fails rows left `pending` with no BullMQ job
 * able to answer them, and the kill-switch branch below no longer returns
 * without writing the row. Without those, three real paths — a Redis failure
 * after the route committed the row, a job lost outright, and a scheduled
 * retry whose worker died mid-backoff — leave an eternal `pending` badge in
 * the history UI that a user cannot tell apart from a slow ask.
 *
 * F6 fix (cost-control, 2026-07-29): step 1 (link resolution) runs BEFORE
 * step 3 (the metered LLM call) with no wall-clock budget of its own, and
 * the BullMQ `lockDuration` below used to be bit-for-bit equal to the
 * GENERATIVE LLM timeout — zero slack for step 1's time. A slow/stuck link
 * resolution could therefore push total job time past lockDuration, get the
 * job marked stalled, and have BullMQ redeliver it — paying for a SECOND
 * OpenAI call for the same ask (a third on redelivery, at
 * `attempts: 2` — lib/queue.ts's inspirationAskQueue). Fixed two ways at
 * once: step 1 is now bounded by {@link LINK_RESOLUTION_BUDGET_MS} via
 * {@link resolveUserVideoLinksWithBudget}, and lockDuration is a value
 * DERIVED from that budget plus the LLM timeout plus explicit slack (see
 * {@link INSPIRATION_ASK_LOCK_DURATION_MS}) rather than a hand-copied
 * literal that can silently drift back to equality.
 */
import { Worker, Job } from "bullmq";
import cron from "node-cron";
import { prisma } from "@/lib/prisma";
import { withCronLock } from "@/lib/cron-lock";
import { inspirationAskQueue, type InspirationAskJobData } from "@/lib/queue";
import {
  buildAskSystemPrompt,
  buildAskUserPrompt,
  classifyAskModelTier,
  ASK_EMPTY_CORPUS_NOTE,
  type AskModelTier,
} from "@/lib/inspiration/ask";
// TYPE ONLY — the runtime shape of a citation is never re-derived here, and a
// value import would defeat the ask.ts stub the worker's suite installs.
import type { AskCitation, AskCitationSource } from "@/lib/inspiration/ask";
import {
  createAskProposal,
  normalizeProposalSchedule,
  normalizeProposalPhase,
  MAX_ASK_PROPOSAL_ROWS,
  MAX_ASK_PROPOSAL_PER_DAY,
  type AskProposalSchedule,
} from "@/lib/inspiration/ask-proposal";
// The enum mirror, so the tool's `enum` list and the coercion cannot drift.
import { CREATIVE_PHASES, type CreativePhase } from "@/lib/planner/creative-phase";
import { formatAskProposalMarker } from "@/lib/inspiration/ask-intent";
import {
  resolveUserVideoLinks,
  formatUserVideoBlock,
  buildLinkNote,
  type UserVideoResolution,
} from "@/lib/inspiration/ask-links";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { INSPIRATION_ASK_DISABLED } from "@/lib/feature-flags";
import { meterUsage } from "@/lib/usage/meter";
import {
  systemAttributionKey,
  userAttributionKey,
} from "@/lib/usage/attribution";

/**
 * Hard timeout for LOOKUP / CREATIVE — no web round-trips.
 *
 * 2026-07-31 gpt-5.6-luna resize. The 3-minute budget this replaced was sized
 * for gpt-4o-mini, a non-reasoning model with near-instant time-to-first-
 * token. A reasoning model is a different regime: published third-party
 * benchmarks (artificialanalysis.ai/models/gpt-5-6-luna, 2026-07) measure
 * gpt-5.6-luna at MAX effort emitting nothing for ~117-119s — that's reasoning
 * time alone — and OpenAI frames effort as varying further with prompt
 * complexity, i.e. that figure is an average, not a worst case. This was sized
 * at ~4x that measured average TTFT (480s).
 *
 * DELIBERATELY NOT LOWERED when effort dropped max -> high later the same day
 * (owner: "For Luna maybe don't use max. Use high or something"). `high` is
 * certainly faster than `max`, but no published TTFT measurement for luna at
 * `high` exists, so any reduced number here would be invented precision. A
 * budget sized for `max` remains a valid upper bound for `high`; it is a
 * BACKSTOP against a wedged call, not a latency target, and the asymmetry is
 * lopsided — over-holding the queue lock costs some throughput, while cutting
 * off a legitimately-slow answer destroys a metered, already-paid-for result.
 * Re-derive both budgets from production p95s once `high` has real traffic.
 */
const LLM_TIMEOUT_MS = 8 * 60 * 1000;
/**
 * Hard timeout for GENERATIVE — longer because web_search may round-trip,
 * but still hard-bounded so a wedged call can never hold the queue.
 *
 * 2026-07-31 gpt-5.6-luna resize (see LLM_TIMEOUT_MS docstring for the TTFT
 * data this is based on, and for why neither budget dropped when effort went
 * max -> high). GENERATIVE pays the same reasoning latency as
 * LOOKUP/CREATIVE PLUS one or more `web_search` tool round-trips before the
 * model can finish reasoning about what it found, so it keeps a larger
 * multiple of the measured average TTFT than the non-web tiers: ~6x (720s)
 * vs LLM_TIMEOUT_MS's ~4x, preserving a comparable non-web/web ratio to the
 * original 3min/5min budget (1.67x → 1.5x here).
 */
const LLM_TIMEOUT_WEB_MS = 12 * 60 * 1000;

/**
 * F6 fix (cost-control) — hard wall-clock ceiling on the user-video-link
 * resolution phase (lib/inspiration/ask-links.ts#resolveUserVideoLinks),
 * which runs BEFORE runAskLlm below and previously had NO timeout budget of
 * its own. Some of what it calls carries no fixed timeout at all — Groq
 * transcription and the raw CDN fetch in lib/transcription.ts's
 * downloadMediaBytes — so deriving this number by summing every nested
 * per-strategy timeout would either be unbounded or falsely precise. This is
 * a backstop instead: {@link resolveUserVideoLinksWithBudget} races
 * resolveUserVideoLinks against this deadline; if it hasn't finished in
 * time, the ask proceeds WITHOUT the pasted links (same shape as if every
 * link had failed — see buildLinkNote) instead of letting one slow/stuck
 * download hold the BullMQ job open indefinitely. Chosen generously above
 * the yt-dlp download path's own worst case (two sequential 120s
 * execFile attempts in lib/transcription.ts's downloadViaYtDlp = 240s) so a
 * healthy-but-slow resolution is not routinely cut off.
 */
const LINK_RESOLUTION_BUDGET_MS = 4 * 60 * 1000;

/**
 * Slack held in reserve, on top of the worst-case total job time below,
 * before BullMQ would consider the job stalled and redeliver it — paying for
 * a second OpenAI call (and, at `attempts: 2` on inspirationAskQueue —
 * lib/queue.ts — potentially a THIRD if the redelivered attempt also
 * stalls). This is the exact number that was silently zero before this fix:
 * lockDuration was bit-for-bit equal to LLM_TIMEOUT_WEB_MS, leaving no room
 * at all for the link-resolution phase that runs first.
 */
const LOCK_SLACK_MS = 2 * 60 * 1000;

/**
 * The most LLM HTTP round trips ONE ask may cost — 2026-08-16, the
 * `propose_planner_rows` tool loop.
 *
 * ⚠️ THIS CONSTANT IS THE F6 BUG CLASS AGAIN, AND IT NEARLY LANDED SILENTLY.
 * Until this change every budget below was derived from ONE `fetch`. A tool
 * loop makes it two: the model answers with a function call, we execute it,
 * and it is called a SECOND time to write the final answer. Each call carries
 * its own `AbortSignal.timeout`, so the job's hard ceiling doubled while
 * `lockDuration` did not — which is exactly the shape of the original bug: the
 * job outlives the lock, BullMQ marks it stalled and REDELIVERS it, and we pay
 * for the whole conversation twice (a third time at `attempts: 2` —
 * lib/queue.ts).
 *
 * ═══ WHY 2 IS A CEILING AND NOT A HOPE ══════════════════════════════════════
 * It is enforced STRUCTURALLY, not by a counter that a future edit can forget
 * to increment: the propose tool is offered on round 1 and NOT on round 2 (see
 * {@link runAskConversation}), so the model cannot emit a second one. There is
 * no code path that calls the API a third time. The hosted `web_search` tool
 * is not a round trip of ours at all — OpenAI resolves it inside a single
 * response — so granting it on both rounds costs calls, not calls-per-call.
 */
const ASK_MAX_LLM_ROUNDS = 2;

/**
 * DERIVED, not a hand-copied literal: lockDuration must exceed the
 * worst-case total job time — the bounded link-resolution phase PLUS EVERY
 * LLM round the job may spend (GENERATIVE's web_search budget covers every
 * tier, since the tier is only known after resolution completes) — by at
 * least LOCK_SLACK_MS. Keeping it as a sum of named constants means the
 * lockDuration/timeout relationship can't silently drift back to equality
 * the way it did before this fix; see the "timeout budgets" test suite for
 * the assertion that guards this invariant going forward.
 *
 * 2026-08-16: `* ASK_MAX_LLM_ROUNDS` added with the tool loop. 18 min → 30
 * min (4 + 2×12 + 2). The per-round timeouts are deliberately NOT reduced to
 * hold the old total: both were sized against a MEASURED TTFT figure and their
 * docstrings refuse invented precision, so halving them to protect a number
 * would be exactly the false precision they warn about. The hard ceiling on
 * real work is 4 + 24 = 28 min; 30 keeps the same 2-minute proven slack over
 * it. The cost is throughput and a longer client poll deadline
 * (lib/inspiration/ask-budgets.ts mirrors this), never a second metered call.
 */
const INSPIRATION_ASK_LOCK_DURATION_MS =
  LINK_RESOLUTION_BUDGET_MS +
  ASK_MAX_LLM_ROUNDS * LLM_TIMEOUT_WEB_MS +
  LOCK_SLACK_MS;

/** Friendly message persisted when the answer cannot be produced. */
const FAILED_ANSWER =
  "The research assistant ran into a problem answering this question. Please try again.";

/**
 * Friendly message persisted when the owner kill-switch
 * ({@link INSPIRATION_ASK_DISABLED}) swallows a job that was already sitting
 * in Redis when the switch shipped. Distinct from {@link FAILED_ANSWER}
 * because nothing went wrong — the feature is off — and the user should be
 * told to come back rather than to retry immediately.
 */
const DISABLED_ANSWER =
  "The research assistant is temporarily unavailable. Please try this question again later.";

/**
 * INTEGRATION SEAM — branch-local widening of the job payload's retrieval
 * context (2026-07-31).
 *
 * A parallel change adds a REQUIRED `widened: boolean` to
 * `AskRetrievalContext` (lib/inspiration/ask.ts) and threads it through
 * `InspirationAskJobData` (lib/queue.ts). That change is not merged into this
 * branch, and both files are owned by that unit, so this module declares the
 * field locally — as OPTIONAL — instead of editing them.
 *
 * Optional is the correct shape here even AFTER both land: intersecting a
 * required `widened: boolean` with `widened?: boolean` still yields
 * `boolean`, so this alias becomes a no-op rather than a conflict, and a job
 * enqueued BEFORE that deploy genuinely carries no `widened` key. `undefined`
 * therefore reads as "retrieval was not widened", which is the pre-#1208
 * behaviour and the safe default.
 */
type AskContextWithWidenFlag = InspirationAskJobData["context"] & {
  /** True when retrieval fell back to a widened (out-of-scope) corpus sweep. */
  widened?: boolean;
  /**
   * PRO/MAX only — may the agent offer `propose_planner_rows`? Set by the
   * route from `isProTierFeatureEligible` (the SAME boolean that drops pasted
   * links for a LITE ask), never re-derived here. Undefined on a job enqueued
   * before this shipped, which is falsy and reads as "no proposals" — the safe
   * default for a grant that writes planner rows.
   */
  canPropose?: boolean;
  /**
   * Script/transcript prompt section, PRO/MAX only, built by the route from
   * `findScripts`. Joins the `contextNote` slot rather than `videoBlocks`
   * because scripts are NOT citations and must not shift the `[n]` numbering
   * the answer and the propose tool's `refs` both resolve against.
   */
  scriptNote?: string;
};

/**
 * How stale a `pending` TrendAskQuery row must be before the orphan sweep
 * will terminate it.
 *
 * Derived, not guessed: a job may burn a FULL {@link
 * INSPIRATION_ASK_LOCK_DURATION_MS} per attempt, and inspirationAskQueue
 * (lib/queue.ts) grants `attempts` of them with an exponential backoff
 * between. {@link ASK_ORPHAN_BACKOFF_MARGIN_MS} covers that backoff plus
 * clock skew between the app and the worker. The attempt count is READ from
 * the queue's own defaultJobOptions rather than hand-copied, so raising
 * `attempts` in lib/queue.ts widens this window automatically instead of
 * silently arming the sweep to kill live retries.
 *
 * This threshold is only the SECOND of two conditions — see
 * {@link askJobMayStillRun}. Age alone is not sufficient, because the worker
 * runs at `concurrency: 1`: a burst of asks makes a perfectly healthy row sit
 * `pending` in the queue for far longer than one job's worst case.
 */
const ASK_ORPHAN_BACKOFF_MARGIN_MS = 5 * 60 * 1000;
const ASK_JOB_ATTEMPTS = inspirationAskQueue.defaultJobOptions?.attempts ?? 1;
const ASK_ORPHAN_AFTER_MS =
  ASK_JOB_ATTEMPTS * INSPIRATION_ASK_LOCK_DURATION_MS +
  ASK_ORPHAN_BACKOFF_MARGIN_MS;

/**
 * Cron expression for the orphan sweep. Ten minutes is well under the
 * {@link ASK_ORPHAN_AFTER_MS} window, so a stranded row is terminated within
 * roughly one tick of becoming eligible, while the tick itself is two cheap
 * indexed reads (`TrendAskQuery.@@index([status])`) on an almost always empty
 * result set.
 */
const ASK_ORPHAN_SWEEP_CRON = "*/10 * * * *";

/** Redis lock name — one replica per tick (lib/cron-lock.ts). */
const ASK_ORPHAN_SWEEP_LOCK = "inspiration-ask-orphan-sweep";

/**
 * Lock TTL, comfortably under the tick interval so a replica that dies
 * mid-sweep cannot hold the lock past the next tick.
 */
const ASK_ORPHAN_SWEEP_LOCK_TTL_MS = 5 * 60 * 1000;

/** Upper bound on rows terminated per tick — a runaway can never stampede. */
const ASK_ORPHAN_SWEEP_BATCH = 200;

/**
 * OpenAI model for every Ask tier — owner instruction 2026-07-31, verbatim:
 * "for the research agent use gpt 5.6 luna on max" (superseding the prior
 * 2026-07-27 "cheap non claude model maybe gpt" choice of gpt-4o-mini).
 * Tiers differ only in the web_search tool grant and the shared
 * `reasoning` request field below — not the model id.
 *
 * EFFORT, revised the same day: "For Luna maybe don't use max. Use high or
 * something." The model id is unchanged; only the effort dropped to `high`.
 *
 * COST: luna is the EFFICIENT member of the gpt-5.6 family, not the flagship
 * — $0.20/1M input and $1.20/1M output (developers.openai.com/api/docs/
 * pricing, 2026-07-31), against gpt-4o-mini's $0.15/$0.60. So per token this
 * is only ~1.33x input and 2x output. The cost of this swap is NOT the
 * per-token price; it is TOKEN VOLUME: reasoning tokens bill as OUTPUT
 * tokens, and a reasoning model emits far more of them than gpt-4o-mini ever
 * did — which is exactly why the effort step-down to `high` is a cost lever
 * and not just a latency one. Watch the metered output-token counts, not the
 * rate card. See lib/usage/cost-model.ts for the rate rows this swap
 * requires — without them every ask meters at $0.
 *
 * (For the record, because it nearly shipped wrong: a third-party model
 * index reports luna at $1.00/$6.00. That is 5x OpenAI's own published
 * price. Price this path from OpenAI's pricing page only.)
 */
const ASK_MODEL = "gpt-5.6-luna";
const LLM_BASE = "https://api.openai.com/v1";

/**
 * Max answer text retained from one LLM response — mirrors the old Claude
 * CLI stdout cap. The response body HERE *is* the answer returned to the
 * end user.
 */
const MAX_ANSWER_CHARS = 16 * 1024 * 1024;

/** Detect an OpenAI rate-limit signal in an HTTP body or error message. */
function isRateLimited(output: string): boolean {
  return /rate.?limit|429|usage limit|too many requests/i.test(output);
}

type ResponsesOutputContent = {
  type?: string;
  text?: string;
};

type ResponsesOutputItem = {
  type?: string;
  content?: ResponsesOutputContent[];
  /** Present on `function_call` items — see {@link collectFunctionCalls}. */
  call_id?: string;
  name?: string;
  arguments?: string;
};

type ResponsesApiJson = {
  output_text?: string;
  output?: ResponsesOutputItem[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
  error?: { message?: string };
};

/**
 * Pull the final assistant text out of a Responses API payload. Prefer the
 * SDK-style `output_text` convenience field; fall back to walking message
 * content items when the field is absent (raw REST responses).
 */
function extractOutputText(json: ResponsesApiJson): string {
  if (typeof json.output_text === "string" && json.output_text.trim()) {
    return json.output_text.trim();
  }
  const parts: string[] = [];
  for (const item of json.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (
        (part.type === "output_text" || part.type === "text") &&
        typeof part.text === "string" &&
        part.text.trim()
      ) {
        parts.push(part.text.trim());
      }
    }
  }
  return parts.join("\n\n").trim();
}

/** Every `function_call` item in a response, in emission order. */
function collectFunctionCalls(
  json: ResponsesApiJson,
): Array<{ callId: string; name: string; args: string }> {
  const calls: Array<{ callId: string; name: string; args: string }> = [];
  for (const item of json.output ?? []) {
    if (item.type !== "function_call") continue;
    if (!item.call_id || !item.name) continue;
    calls.push({
      callId: item.call_id,
      name: item.name,
      args: typeof item.arguments === "string" ? item.arguments : "{}",
    });
  }
  return calls;
}

/** One completed LLM round: whatever text it produced, plus any tool calls. */
interface AskLlmRound {
  text: string;
  functionCalls: Array<{ callId: string; name: string; args: string }>;
}

/**
 * ONE call to the OpenAI Responses API — one HTTP round trip, METERED HERE.
 *
 * ⚠️ METERING IS PER ROUND, and this is the function that makes that true.
 * It used to be the whole ask (there was only ever one call), and leaving it
 * there while the caller looped would have billed a two-round conversation as
 * one — a silently wrong cost line that reads as a 50% discount on every ask
 * the agent proposed from. The `occurredAt` is taken per call too, so the two
 * rounds are two rows on the cost dashboard rather than one fat one.
 *
 * `input` is `string | unknown[]`: a plain prompt on round 1, and the
 * Responses conversation array (prompt + the model's function_call + our
 * function_call_output) on round 2.
 *
 * Does NOT throw on empty text — a round that emits only a tool call is normal.
 * The caller decides when an empty ANSWER is a failure.
 *
 * @throws when OPENAI_API_KEY is missing, on HTTP/network failure, timeout,
 * or a rate-limit signal.
 */
async function callAskLlm(
  systemPrompt: string,
  input: string | unknown[],
  tier: AskModelTier,
  /** Tools granted for THIS round. `web_search` presence drives F7 metering. */
  tools: Array<Record<string, unknown>>,
  /**
   * The Max user who asked — cost-dashboard attribution. Undefined falls
   * back to a system key rather than inventing a user.
   */
  userId: string | undefined,
  /** Chars sent, for the estimated-token fallback when `usage` is absent. */
  promptChars: number,
): Promise<AskLlmRound> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured — cannot answer Ask");
  }

  const timeoutMs = tier === "generative" ? LLM_TIMEOUT_WEB_MS : LLM_TIMEOUT_MS;
  const body: Record<string, unknown> = {
    model: ASK_MODEL,
    instructions: systemPrompt,
    input,
    // Owner instruction 2026-07-31 (SUPERSEDING the same day's "on max"):
    // "For Luna maybe don't use max. Use high or something." Applies to every
    // tier, not just generative. Effort bills its reasoning tokens as OUTPUT
    // tokens (see ASK_MODEL docstring), so stepping down from `max` is a real
    // cost reduction, not a free quality dial in reverse.
    //
    // 2026-08-10 `cfbb0a65` stepped this to `low` for cost. That is below
    // what the owner asked for. Thin / irrelevant research answers were the
    // complaint; `low` is a quality trade, not just a cheaper ceiling.
    // Raised back to `high` 2026-08-17 so the value matches the instruction
    // and the docblock above. Measure latency and tokens before stepping
    // down again — do not leave `low` here while comments claim `high`.
    //
    // The latency budgets above stay sized for `max`. They are ceilings.
    reasoning: { effort: "high" },
  };
  // The caller decides the grant per round — `web_search` for the generative
  // tier (freshness/current-events/research asks, or an empty corpus), and
  // `propose_planner_rows` on round 1 only. See runAskConversation.
  if (tools.length > 0) body.tools = tools;
  const grantedWebSearch = tools.some((t) => t.type === "web_search");

  const occurredAt = new Date();
  let res: Response;
  try {
    res = await fetch(`${LLM_BASE}/responses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      /aborted|timeout|TimeoutError/i.test(msg) ||
      (err as { name?: string })?.name === "TimeoutError"
    ) {
      throw new Error(`OpenAI Ask timed out after ${timeoutMs}ms`);
    }
    throw new Error(`OpenAI Ask request failed: ${msg}`);
  }

  const detail = await res.text().catch(() => "");
  if (!res.ok) {
    if (res.status === 429 || isRateLimited(detail)) {
      throw new Error("OpenAI Ask rate-limited — job will back off and retry");
    }
    throw new Error(
      `OpenAI Ask failed (${res.status}): ${detail.slice(-1000)}`,
    );
  }

  let json: ResponsesApiJson;
  try {
    json = JSON.parse(detail) as ResponsesApiJson;
  } catch {
    throw new Error("OpenAI Ask returned non-JSON response");
  }

  // Meter right after a successful HTTP response — the provider was charged
  // the moment it returned 2xx, independent of whether content extraction
  // below finds usable text.
  const attributionKey = userId
    ? userAttributionKey(userId)
    : systemAttributionKey("inspiration-ask");
  const promptTokens = json.usage?.input_tokens;
  const completionTokens = json.usage?.output_tokens;
  await meterUsage({
    attributionKey,
    userId: userId ?? null,
    occurredAt,
    provider: "openai",
    operation: "chat",
    model: ASK_MODEL,
    unit: "input_token",
    quantity: promptTokens ?? Math.ceil((systemPrompt.length + promptChars) / 4),
    estimatedQty: promptTokens === undefined,
  });
  if (completionTokens !== undefined) {
    await meterUsage({
      attributionKey,
      userId: userId ?? null,
      occurredAt,
      provider: "openai",
      operation: "chat",
      model: ASK_MODEL,
      unit: "output_token",
      quantity: completionTokens,
      estimatedQty: false,
    });
  }

  // F7 fix (cost-control): OpenAI's Responses API bills each `web_search`
  // hosted-tool invocation SEPARATELY from token usage. Only the generative
  // tier is ever granted the tool (see `tools` above), and on a `corpusEmpty`
  // ask it's forced — that invocation typically dominates the request's
  // real cost, yet nothing above meters it. Prefer a REAL per-call count
  // straight from the response's own tool-call info: `json.output[]` items
  // of type "web_search_call" sit alongside the "message" item(s)
  // extractOutputText already walks — this repo's own test fixtures shape
  // both. When `output` isn't present/usable (some responses only ever
  // surface the `output_text` convenience field, with no `output[]` array
  // at all), a real count can't be recovered — meter the GRANT itself (one
  // search-enabled ask) as an explicit, flagged estimate rather than
  // silently metering nothing.
  //
  // 2026-08-16: keyed off the ROUND'S OWN grant (`grantedWebSearch`) rather
  // than `tier === "generative"`. With a tool loop the two are no longer the
  // same statement, and metering a round for a tool it was never handed would
  // be the mirror image of the F7 bug.
  if (grantedWebSearch) {
    if (Array.isArray(json.output)) {
      const webSearchCalls = json.output.filter(
        (item) => item.type === "web_search_call",
      ).length;
      await meterUsage({
        attributionKey,
        userId: userId ?? null,
        occurredAt,
        provider: "openai",
        operation: "chat",
        model: ASK_MODEL,
        unit: "web_search_call",
        quantity: webSearchCalls,
        estimatedQty: false,
      });
    } else {
      // No output[] to count real invocations from — meter the grant
      // (quantity 1 = "a search-enabled ask happened"), not a guessed count.
      await meterUsage({
        attributionKey,
        userId: userId ?? null,
        occurredAt,
        provider: "openai",
        operation: "chat",
        model: ASK_MODEL,
        unit: "web_search_call",
        quantity: 1,
        estimatedQty: true,
      });
    }
  }

  let text = extractOutputText(json);
  if (text.length > MAX_ANSWER_CHARS) {
    text = text.slice(0, MAX_ANSWER_CHARS);
  }
  return { text, functionCalls: collectFunctionCalls(json) };
}

// ═══════════════════════════════════════════════════════════════════════════
// propose_planner_rows — the agent's ONE write-shaped tool
// ═══════════════════════════════════════════════════════════════════════════

const PROPOSE_TOOL_NAME = "propose_planner_rows";

/**
 * ⛳ THE ARGUMENTS ARE CITATION INDICES, NOT ROW IDS, AND THAT IS THE WHOLE
 * SAFETY ARGUMENT.
 *
 * `refs` are the `[n]` markers already printed in the prompt. The model can
 * therefore only ever name evidence it was HANDED, which makes a proposal
 * TIER 1 (cited evidence) BY CONSTRUCTION: it cannot propose a video it did
 * not cite, and there is no id-shaped field for it to hallucinate into. An
 * index that is not in the cited set is not "a video we can't find" — it is
 * proof the model went outside its evidence, and it is REFUSED WHOLE rather
 * than dropped (see {@link executeProposeTool}).
 *
 * The model does not choose what to RETRIEVE either — the route does that,
 * deterministically, before the prompt is built. It chooses only what to
 * propose from what it was given, which is what caps the loop at one extra
 * round trip.
 */
const PROPOSE_PLANNER_ROWS_TOOL: Record<string, unknown> = {
  type: "function",
  name: PROPOSE_TOOL_NAME,
  description:
    "Propose that specific videos from the numbered [n] list above be added " +
    "to the creator's content planner. Call this ONCE, only when the creator " +
    "asked to plan/schedule/add videos. Nothing is written: the creator sees " +
    "a card and presses confirm. Reference videos ONLY by their [n] number " +
    "from the list — you cannot propose anything that is not in it.",
  parameters: {
    type: "object",
    properties: {
      refs: {
        type: "array",
        items: { type: "integer" },
        description:
          "The [n] citation numbers to plan, e.g. [1, 3, 4]. Must all appear " +
          "in the numbered list above.",
      },
      campaignName: {
        type: "string",
        description:
          "Optional UGC deal name to plan these under, exactly as the creator " +
          "wrote it. Matched against the creator's own deals server-side.",
      },
      startDate: {
        type: "string",
        description:
          "Optional first posting date, YYYY-MM-DD, in US Eastern. Must be " +
          "TOMORROW OR LATER — today and any past date are rejected and the " +
          "rows then simply start about an hour after the creator confirms. " +
          "Omit it unless the creator named a day.",
      },
      perDay: {
        type: "integer",
        description:
          `Optional posts per day, 1 to ${MAX_ASK_PROPOSAL_PER_DAY}. Defaults ` +
          "to 1, and is capped rather than rejected. Sent without a startDate " +
          "it starts the run tomorrow.",
      },
      phase: {
        type: "string",
        enum: [...CREATIVE_PHASES],
        description:
          "Optional planner stage for every row, when the creator named one. " +
          "NOT_STARTED (the default, an idea nobody has begun), FILMING (they " +
          "are shooting it), EDITING (footage exists and is being cut), " +
          "FEEDBACK (a cut is waiting on review), ERROR (a publish went wrong), " +
          "POSTED (THE CREATOR ALREADY PUBLISHED THIS SOMEWHERE ELSE, off " +
          "Ripple). Use POSTED only when they say the video is already live: " +
          "those rows are recorded as already published, so Ripple will never " +
          "post them for them. One stage applies to the whole list. Omit it " +
          "unless the creator said which stage they are at.",
      },
    },
    required: ["refs"],
    additionalProperties: false,
  },
};

/** What the tool hands back to the model, verbatim, as its function output. */
type ProposeToolResult =
  | {
      ok: true;
      proposalId: string;
      plannedRefs: number[];
      campaignName: string | null;
      campaignMatched: boolean;
      /**
       * Whether the `startDate` / `perDay` the model sent were actually stored
       * and will be honoured by the confirm button. FALSE is not a failure —
       * see `normalizeProposalSchedule`, which refuses a past date (and today)
       * rather than clamping it. When false, `schedule` is null and `note`
       * carries the reason for the model to relay.
       */
      scheduleApplied: boolean;
      /** Exactly what the card shows and the confirm door will write. */
      schedule: AskProposalSchedule | null;
      /**
       * The planner stage stored, ALWAYS a real one — the model's `phase` when
       * it was readable, `NOT_STARTED` when it was not. Echoed back rather than
       * assumed so a clamped label is visible to the model that sent it, which
       * is what stops the answer promising "Editing" over a NOT_STARTED card.
       */
      phase: CreativePhase;
      note: string;
    }
  | { ok: false; error: string; detail: string };

/** Everything {@link executeProposeTool} needs that is not model input. */
interface ProposeToolContext {
  userId: string;
  /** The citations the prompt printed as [1..N] — the ONLY proposable set. */
  citations: AskCitation[];
}

/**
 * Read `refs` off untrusted model JSON.
 *
 * Everything here is a refusal, never a coercion: `"3"` is not 3, `3.5` is not
 * 3, and a missing/empty array is not "propose everything". A tool call this
 * function cannot read is a tool call that proposes nothing.
 */
function parseProposeRefs(
  value: unknown,
): { ok: true; refs: number[] } | { ok: false; detail: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, detail: "`refs` must be a non-empty array of numbers." };
  }
  const refs: number[] = [];
  for (const r of value) {
    if (typeof r !== "number" || !Number.isInteger(r)) {
      return { ok: false, detail: `\`refs\` contains a non-integer: ${JSON.stringify(r)}.` };
    }
    // Dedupe, preserving the model's order — a repeated [n] is a typo, not a
    // request for two planner rows pointing at one video.
    if (!refs.includes(r)) refs.push(r);
  }
  return { ok: true, refs };
}

/**
 * Fill in the two `AskProposalItem` fields a citation does not carry.
 *
 * `AskVideoCitation` has no `postedAt` and no transcript flag, and the card
 * renders both. Reading them back from the source rows costs one indexed query
 * per corpus over at most `MAX_ASK_PROPOSAL_ROWS` ids — cheaper than the
 * alternative, which is a card that says "no script" about every video in the
 * corpus and a date column that is always blank.
 *
 * A row that has vanished between retrieval and here simply keeps the
 * defaults; the confirm door already plans it and records a `referenceFailure`
 * rather than failing the batch.
 */
async function hydrateProposalRows(
  refs: Array<{ source: AskCitationSource; videoId: string }>,
): Promise<Map<string, { postedAt: string | null; hasScript: boolean }>> {
  const byId = new Map<string, { postedAt: string | null; hasScript: boolean }>();
  const trendIds = refs.filter((r) => r.source === "TREND_VIDEO").map((r) => r.videoId);
  const pcvIds = refs
    .filter((r) => r.source === "PUBLIC_CREATOR_VIDEO")
    .map((r) => r.videoId);
  const select = { id: true, postedAt: true, transcript: true } as const;
  const [trendRows, pcvRows] = await Promise.all([
    trendIds.length > 0
      ? prisma.trendVideo.findMany({ where: { id: { in: trendIds } }, select })
      : Promise.resolve([]),
    pcvIds.length > 0
      ? prisma.publicCreatorVideo.findMany({ where: { id: { in: pcvIds } }, select })
      : Promise.resolve([]),
  ]);
  for (const row of [...trendRows, ...pcvRows]) {
    byId.set(row.id, {
      postedAt: row.postedAt ? new Date(row.postedAt).toISOString() : null,
      hasScript: (row.transcript ?? "").trim().length > 0,
    });
  }
  return byId;
}

/**
 * Turn one `propose_planner_rows` call into a stored proposal.
 *
 * ⛔ REFUSES, NEVER SILENTLY DROPS. An unknown ref, a non-video ref, an
 * over-cap list — each returns `{ok:false}` and stores NOTHING. Dropping the
 * bad entries and proposing the rest is the failure mode this whole design
 * exists to prevent: the model would then have named something outside its
 * evidence and still got a card, and the creator would confirm a list that
 * does not match what the answer said.
 *
 * The refusal is a TOOL OUTPUT, not an exception, so the model gets told and
 * writes an honest answer — inside the same second round trip it was going to
 * spend anyway. Refusing costs nothing extra.
 */
async function executeProposeTool(
  rawArgs: string,
  ctx: ProposeToolContext,
): Promise<ProposeToolResult> {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArgs) as Record<string, unknown>;
  } catch {
    return { ok: false, error: "bad_arguments", detail: "Arguments were not valid JSON." };
  }

  const parsed = parseProposeRefs(args.refs);
  if (!parsed.ok) return { ok: false, error: "bad_refs", detail: parsed.detail };
  const { refs } = parsed;

  // ⛳ THE CITED SET, AND NOTHING ELSE. Only `kind === "video"` citations are
  // proposable: a creator or format citation is not a row a `ScheduledPost`
  // can point at, so an [n] naming one is as much outside the proposable set
  // as an [n] naming nothing.
  const proposable = new Map<number, { source: AskCitationSource; videoId: string; handle: string | null; thumbnailUrl: string | null }>();
  for (const c of ctx.citations) {
    if (c.kind !== "video") continue;
    proposable.set(c.index, {
      source: c.source,
      videoId: c.trendVideoId,
      handle: c.creatorHandle,
      thumbnailUrl: c.thumbnailUrl,
    });
  }

  const unknown = refs.filter((r) => !proposable.has(r));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: "unknown_refs",
      detail:
        `${unknown.join(", ")} ${unknown.length === 1 ? "is not" : "are not"} a ` +
        `video in the numbered list you were given. Nothing was proposed. You may ` +
        `only propose videos that appear in that list — say so plainly rather ` +
        `than claiming anything was added.`,
    };
  }
  if (refs.length > MAX_ASK_PROPOSAL_ROWS) {
    return {
      ok: false,
      error: "too_many",
      detail: `At most ${MAX_ASK_PROPOSAL_ROWS} videos may be proposed at once; you named ${refs.length}. Nothing was proposed.`,
    };
  }

  // `campaignName` is matched against the CALLER'S OWN deals, exactly as
  // `resolveAskCampaign` re-verifies a client-supplied campaign id — the query
  // is scoped by `userId`, so a name the model invented (or one belonging to
  // somebody else) resolves to nothing rather than to a foreign row. It is
  // never trusted, and it is never echoed back unless it matched.
  const requestedCampaign =
    typeof args.campaignName === "string" && args.campaignName.trim().length > 0
      ? args.campaignName.trim()
      : null;
  let campaignId: string | null = null;
  if (requestedCampaign) {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const owned = await prisma.campaign.findMany({
      where: { userId: ctx.userId, archivedAt: null },
      select: { id: true, name: true },
    });
    campaignId = owned.find((c) => norm(c.name) === norm(requestedCampaign))?.id ?? null;
  }

  // ⛳ NORMALISED HERE, STORED ON THE BLOB, APPLIED BY THE CONFIRM DOOR. The
  // arguments are untrusted model JSON, so nothing below reads them again: a
  // refused date yields `schedule: null` plus a sentence this function hands
  // straight to the model, and a `perDay` outside the bounds is clamped to the
  // value the card renders and the door writes. See `normalizeProposalSchedule`
  // for why a past date (and today) is refused rather than clamped forward.
  const { schedule, refusal } = normalizeProposalSchedule({
    startDate: args.startDate,
    perDay: args.perDay,
  });

  // ⛳ CLAMPED, NOT REFUSED, and case-insensitively — see
  // `normalizeProposalPhase`. An unreadable label costs the creator one click
  // in the planner dropdown; refusing the proposal would cost them the list.
  const phase = normalizeProposalPhase(args.phase);

  const picked = refs.map((r) => ({ ref: r, ...proposable.get(r)! }));
  const hydrated = await hydrateProposalRows(picked);

  const created = await createAskProposal({
    userId: ctx.userId,
    campaignId,
    schedule,
    phase,
    items: picked.map((p) => ({
      source: p.source,
      videoId: p.videoId,
      handle: p.handle,
      thumbnailUrl: p.thumbnailUrl,
      postedAt: hydrated.get(p.videoId)?.postedAt ?? null,
      hasScript: hydrated.get(p.videoId)?.hasScript ?? false,
    })),
  });
  if (!created.ok) {
    return {
      ok: false,
      error: created.reason,
      detail: "The proposal could not be stored. Tell the creator to try again.",
    };
  }

  return {
    ok: true,
    proposalId: created.proposalId,
    plannedRefs: refs,
    campaignName: campaignId ? requestedCampaign : null,
    campaignMatched: campaignId !== null,
    // ⛳ THE ANSWER MAY NOW NAME THE SCHEDULE — BUT ONLY WHEN THIS IS TRUE.
    // `schedule` is stored on the proposal and read by `expandProposalItems`
    // (app/api/posts/batch-plan/route.ts), so when it is non-null the date and
    // rate below are what the button will actually write. When it is null the
    // door falls back to now+1h, and `note` carries a sentence forbidding any
    // promise — the honest reporting this field has always existed to give.
    scheduleApplied: schedule !== null,
    schedule,
    phase,
    note:
      (requestedCampaign && !campaignId
        ? `No deal of theirs is called "${requestedCampaign}" — the rows were proposed with no deal attached. Say so. `
        : "") +
      (refusal ? `${refusal} ` : "") +
      // ⛳ REPORTED ONLY WHEN IT DIFFERS FROM THE DEFAULT, so the ordinary
      // proposal's note is byte-for-byte what it was before this field existed.
      // A clamped label reads as the stage that was actually stored, which is
      // what stops the answer promising "Editing" over a Not-started card.
      (phase !== "NOT_STARTED"
        ? `The rows will be added at the ${phase} stage. ` +
          (phase === "POSTED"
            ? "That records them as already published, so Ripple will never post " +
              "them. Tell the creator that plainly. "
            : "")
        : "") +
      "Nothing has been added yet: the creator now sees a card and must press " +
      "confirm. " +
      (schedule
        ? `Once they confirm, the rows start on ${schedule.startDate} (US Eastern) ` +
          `at ${schedule.perDay} per day. You may state that.`
        : "Scheduling starts about an hour after they confirm and could not be " +
          "set here, so do not promise specific dates or a per-day rate."),
  };
}

/**
 * The whole model conversation for one ask — AT MOST {@link ASK_MAX_LLM_ROUNDS}
 * HTTP calls, each independently metered by {@link callAskLlm}.
 *
 * Round 1 gets the tools. If it comes back with a `propose_planner_rows` call
 * we execute it and run round 2 with the tool output — and WITHOUT the propose
 * tool, which is what makes "one extra round trip" a structural property
 * rather than a promise. A round-1 answer with no tool call returns
 * immediately and costs exactly what an ask cost before this existed.
 *
 * @returns the answer text and the stored proposal id, if any. The id is NOT
 * pasted into the text here — the caller appends the marker LAST, after the
 * failed-link note, because `extractAskProposalMarker` anchors to the end of
 * the answer.
 * @throws when neither round produced any answer text.
 */
async function runAskConversation(
  systemPrompt: string,
  userPrompt: string,
  tier: AskModelTier,
  userId: string | undefined,
  /** Null when the caller may not propose (LITE) or has nothing to propose. */
  propose: ProposeToolContext | null,
): Promise<{ answer: string; proposalId: string | null }> {
  const webSearch: Array<Record<string, unknown>> =
    tier === "generative" ? [{ type: "web_search" }] : [];
  const round1 = await callAskLlm(
    systemPrompt,
    userPrompt,
    tier,
    propose ? [...webSearch, PROPOSE_PLANNER_ROWS_TOOL] : webSearch,
    userId,
    userPrompt.length,
  );

  const call = round1.functionCalls.find((c) => c.name === PROPOSE_TOOL_NAME);
  if (!propose || !call) {
    if (!round1.text) throw new Error("OpenAI Ask returned an empty answer");
    return { answer: round1.text, proposalId: null };
  }

  const result = await executeProposeTool(call.args, propose);
  const output = JSON.stringify(result);
  const followUp: unknown[] = [
    { role: "user", content: userPrompt },
    { type: "function_call", call_id: call.callId, name: call.name, arguments: call.args },
    { type: "function_call_output", call_id: call.callId, output },
  ];

  const round2 = await callAskLlm(
    systemPrompt,
    followUp,
    tier,
    // ⛳ NO PROPOSE TOOL. The cap on the loop is that the tool is not on the
    // table a second time — not a counter someone can forget to check.
    webSearch,
    userId,
    userPrompt.length + output.length,
  );

  // Round 1's text is kept as a fallback: a model that wrote a paragraph AND
  // called the tool, then returned nothing usable on round 2, still has a real
  // answer to show. Failing the whole ask there would throw away two paid calls.
  const answer = round2.text || round1.text;
  if (!answer) throw new Error("OpenAI Ask returned an empty answer");
  return { answer, proposalId: result.ok ? result.proposalId : null };
}

/**
 * F6 fix (cost-control) — races {@link resolveUserVideoLinks} against
 * {@link LINK_RESOLUTION_BUDGET_MS}. On a timeout, every requested URL is
 * reported as a failure (the same shape `buildLinkNote` already renders for
 * an ordinary per-link failure) so the ask still answers — grounded in the
 * corpus alone — instead of blocking the job indefinitely. The abandoned
 * resolveUserVideoLinks call is left to run to completion in the background
 * (its underlying yt-dlp/Groq work isn't cancellable) but nothing in this
 * job awaits it any further, so it can no longer hold the BullMQ lock.
 */
function resolveUserVideoLinksWithBudget(
  urls: readonly string[],
  askQueryId: string,
): Promise<UserVideoResolution> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      console.warn(
        `[inspiration-ask] query ${askQueryId}: video-link resolution exceeded ` +
          `the ${LINK_RESOLUTION_BUDGET_MS}ms budget — answering without pasted-link context`,
      );
      resolve({
        items: [],
        failures: urls.map((url) => ({
          url,
          reason: "timed out resolving/transcribing this link",
        })),
      });
    }, LINK_RESOLUTION_BUDGET_MS);

    resolveUserVideoLinks(urls).then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      // resolveUserVideoLinks is documented never to throw (per-link
      // failures are caught internally — lib/inspiration/ask-links.ts), but
      // guard anyway so an unexpected rejection can never surface as an
      // unhandled promise rejection once this phase has already timed out
      // and moved on.
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const reason = err instanceof Error ? err.message : String(err);
        resolve({
          items: [],
          failures: urls.map((url) => ({ url, reason })),
        });
      },
    );
  });
}

/**
 * Terminally mark a still-`pending` row failed with `answer`.
 *
 * `updateMany` with a `status: "pending"` predicate rather than `update`, so
 * a row that raced to `done` — a retry that landed, or a concurrent replica —
 * is never overwritten with a canned failure. Returns the number of rows
 * actually transitioned (0 or 1).
 */
async function markPendingAskFailed(
  askQueryId: string,
  answer: string,
): Promise<number> {
  const { count } = await prisma.trendAskQuery.updateMany({
    where: { id: askQueryId, status: "pending" },
    data: { status: "failed", answer },
  });
  return count;
}

const inspirationAskWorker = new Worker<InspirationAskJobData>(
  "inspiration-ask",
  withWorkerAlerts<InspirationAskJobData, void>(
    {
      source: ALERT_SOURCES.INSPIRATION_ASK,
      buildContext: (job) => ({ askQueryId: job.data.askQueryId }),
      mapError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/rate.?limit|usage limit|429|too many requests/i.test(msg)) {
          return { code: ALERT_CODES.PROVIDER_RATE_LIMITED, severity: "WARN" };
        }
        return;
      },
    },
    async (job: Job<InspirationAskJobData>) => {
    if (INSPIRATION_ASK_DISABLED) {
      console.log(
        "[inspiration-ask] disabled by owner kill-switch (INSPIRATION_ASK_DISABLED)",
      );
      // ORPHAN FIX (2026-07-31). This branch used to `return` without touching
      // the row, so the job completed "successfully" and its TrendAskQuery row
      // stayed `pending` forever — the history UI renders an eternal pending
      // badge indistinguishable from a slow ask, and nothing else in the repo
      // ever writes this table (grep: 8 call sites, none of them a reaper).
      //
      // Scope, precisely: the ROUTE path already fails fast — its 503 precedes
      // row creation (app/api/inspiration/ask/route.ts), so a disabled feature
      // never MINTS an orphan. And INSPIRATION_ASK_DISABLED is a hardcoded
      // module constant (lib/feature-flags.ts), so "flipping" it is a code
      // deploy, not a runtime toggle. The rows this covers are therefore the
      // ones already sitting in Redis when that deploy shipped — a bounded but
      // real set, and the only way they can otherwise resolve is the sweep
      // below, ~40 minutes later.
      await markPendingAskFailed(job.data.askQueryId, DISABLED_ANSWER);
      return;
    }

    const {
      askQueryId,
      question,
      context,
      videoUrls,
      excessVideoLinkCount,
      corpusEmpty,
    } = job.data;
    console.log(`[inspiration-ask] answering query ${askQueryId}`);

    // Guard: the row must still exist (the user could have been deleted).
    const row = await prisma.trendAskQuery.findUnique({
      where: { id: askQueryId },
      select: { id: true, status: true, userId: true },
    });
    if (!row) {
      console.log(`[inspiration-ask] query ${askQueryId} not found — skipping`);
      return;
    }
    if (row.status === "done") {
      console.log(`[inspiration-ask] query ${askQueryId} already done — skipping`);
      return;
    }

    // User-provided video links (owner: "shouldn't be limited to the
    // corpus — if I give it links it should be able to transcribe it").
    // MUST run here, on the worker (yt-dlp availability) — never in the
    // Vercel route. Per-link failures never abort the ask; they're
    // collected and appended as a deterministic note below.
    const linkUrls = videoUrls ?? [];
    const videoResolution =
      linkUrls.length > 0
        ? await (async () => {
            console.log(
              `[inspiration-ask] transcribing ${linkUrls.length} user-provided video link(s) for query ${askQueryId}`,
            );
            // F6 fix: bounded by LINK_RESOLUTION_BUDGET_MS so this phase can
            // never silently run past the BullMQ lock — see
            // resolveUserVideoLinksWithBudget's doc comment.
            return resolveUserVideoLinksWithBudget(linkUrls, askQueryId);
          })()
        : { items: [], failures: [] };

    const userVideoBlocks = videoResolution.items.map((item, i) =>
      formatUserVideoBlock(item, i + 1),
    );

    // Model routing — cheap heuristic classification, no extra LLM call.
    // See lib/inspiration/ask.ts#classifyAskModelTier. All tiers use
    // gpt-5.6-luna @ high reasoning (2026-07-31); only generative gets
    // web_search.
    const modelTier = classifyAskModelTier(question, {
      hasVideoLinks: linkUrls.length > 0,
      emptyCorpus: Boolean(corpusEmpty),
      // Retrieval actually produced corpus citations RELEVANT TO THE SCOPE
      // asked about — a soft-freshness cue ("right now") must not buy a web
      // grant that would let web content substitute for data the corpus
      // already answered with.
      //
      // `!widened` is load-bearing (2026-07-31). #1208's widen-on-miss makes
      // retrieval return SOMETHING whenever the corpus has any rows at all,
      // so `videoBlocks.length > 0` on its own is now ~always true and would
      // cancel the soft-freshness web grant unconditionally. A widened result
      // is padding, not an answer: "what's working for Duolingo currently?"
      // would get 8-18 out-of-scope citations and a stale corpus-only answer.
      // Widened retrieval therefore counts as NO corpus context for routing
      // purposes — the blocks are still sent to the model as context, they
      // just no longer veto the web.
      hasCorpusContext:
        context.videoBlocks.length > 0 &&
        !(context as AskContextWithWidenFlag).widened,
    });
    console.log(
      `[inspiration-ask] query ${askQueryId} routed to ${modelTier} tier (${ASK_MODEL})`,
    );

    const systemPrompt = buildAskSystemPrompt(modelTier);
    // Two independent notes can occupy the prompt's contextNote slot:
    //  - `context.scopeNote` (2026-07-29) — which entity type this retrieval
    //    was narrowed to, and which campaign/niche it was scoped by, so the
    //    answer states its scope instead of silently answering about
    //    everything. See lib/inspiration/ask-intent.ts#describeAskScope.
    //  - ASK_EMPTY_CORPUS_NOTE — zero corpus hits AND no pasted link.
    // Both can apply at once (an intent-narrowed retrieval that found nothing),
    // so they are joined rather than one shadowing the other. `scopeNote` is
    // optional on the payload: a job enqueued before this shipped has none.
    //  - `scriptNote` (2026-08-16) — the retrieved script/transcript blocks
    //    for a script-shaped PRO/MAX ask (route-side `findScripts`). It rides
    //    this slot because it is prose-framed evidence, not a citation.
    const agentContext = context as AskContextWithWidenFlag;
    const contextNote =
      [
        context.scopeNote ?? undefined,
        agentContext.scriptNote ?? undefined,
        corpusEmpty ? ASK_EMPTY_CORPUS_NOTE : undefined,
      ]
        .filter(Boolean)
        .join("\n\n") || undefined;
    const userPrompt = buildAskUserPrompt(
      question,
      context.videoBlocks,
      userVideoBlocks,
      contextNote,
    );

    // The propose tool is offered only when the caller may ACT (PRO/MAX — see
    // `canPropose`) AND there is something cited to propose FROM. No citations
    // means no legal `refs`, so offering it could only ever produce a refusal
    // and a second metered round trip.
    const citations = (context.citations ?? []) as AskCitation[];
    const propose: ProposeToolContext | null =
      agentContext.canPropose && citations.length > 0
        ? { userId: row.userId, citations }
        : null;

    const conversation = await runAskConversation(
      systemPrompt,
      userPrompt,
      modelTier,
      row.userId,
      propose,
    );
    let answer = conversation.answer;

    const linkNote = buildLinkNote(
      videoResolution.failures,
      excessVideoLinkCount ?? 0,
    );
    if (linkNote) {
      answer = `${answer}\n\n${linkNote}`;
    }
    // LAST, and it has to be: `extractAskProposalMarker` anchors to the end of
    // the answer, so a note appended after it would orphan the confirm card.
    if (conversation.proposalId) {
      answer = `${answer}${formatAskProposalMarker(conversation.proposalId)}`;
    }

    await prisma.trendAskQuery.update({
      where: { id: askQueryId },
      data: { answer, status: "done" },
    });
    console.log(`[inspiration-ask] query ${askQueryId} answered ✓`);
  },
  ),
  {
    connection: getRedisConnection(),
    concurrency: 1, // serial — one Ask at a time keeps quota pressure low
    // F6 fix (cost-control): was a bare `5 * 60 * 1000` — bit-for-bit equal
    // to LLM_TIMEOUT_WEB_MS, i.e. zero slack for the link-resolution phase
    // that runs BEFORE the LLM call. See INSPIRATION_ASK_LOCK_DURATION_MS's
    // doc comment for the derivation.
    lockDuration: INSPIRATION_ASK_LOCK_DURATION_MS,
  },
);

attachWorkerEventAlerts(inspirationAskWorker, ALERT_SOURCES.INSPIRATION_ASK);

inspirationAskWorker.on("completed", (job) => {
  console.log(`[inspiration-ask] Job ${job.id} completed`);
});

inspirationAskWorker.on("failed", (job, err) => {
  console.error(`[inspiration-ask] Job ${job?.id} failed:`, err.message);

  // On the FINAL attempt, mark the row failed so the client stops polling.
  //
  // OFF-BY-ONE FIX (2026-07-31). This read `job.attemptsMade + 1 >= attempts`,
  // which is the predicate BullMQ itself uses to decide whether to retry —
  // but BullMQ evaluates it BEFORE the increment and we are reading it AFTER.
  // Verified against the installed bullmq 5.81.2:
  //   - Job#moveToFailed does `this.attemptsMade += 1` as its LAST act
  //     (classes/job.js).
  //   - Worker awaits moveToFailed and THEN emits 'failed' (classes/worker.js)
  //     — on EVERY attempt, not only the last.
  //   - Job#shouldRetryJob's `attemptsMade + 1 < attempts` therefore runs
  //     against the PRE-increment value; the same expression here runs against
  //     the POST-increment one.
  //   - moveToActive increments `ats` (attemptsStarted), not `atm`, so
  //     attemptsMade is genuinely 0 entering attempt 1.
  // At `attempts: 2` (lib/queue.ts) the first transient 429/5xx/timeout thus
  // arrived here with attemptsMade already 1, made `1 + 1 >= 2` true, and
  // wrote status:'failed' + FAILED_ANSWER WHILE the 15s-backoff retry was
  // still scheduled. The user saw the canned failure, the retry then paid for
  // a full LLM call whose answer landed on a row nobody was polling, and the
  // user re-asked — a third metered call. Dropping the `+ 1` aligns the two
  // reads: the handler now fires only once BullMQ has exhausted `attempts`.
  const askQueryId = job?.data?.askQueryId;
  const isFinalAttempt =
    job != null && job.attemptsMade >= (job.opts.attempts ?? 1);
  if (askQueryId && isFinalAttempt) {
    prisma.trendAskQuery
      .update({
        where: { id: askQueryId },
        data: { status: "failed", answer: FAILED_ANSWER },
      })
      .catch((e) =>
        console.error("[inspiration-ask] failed to mark row failed:", e),
      );
  }
});

/**
 * Is the BullMQ job backing `askQueryId` still capable of writing that row?
 *
 * The route enqueues with a DETERMINISTIC `jobId` of `ask-<rowId>`
 * (app/api/inspiration/ask/route.ts), which is what makes this probe possible
 * at all: the sweep can ask Redis directly instead of inferring liveness from
 * wall-clock age. `waiting`/`active`/`delayed`/`waiting-children`/`prioritized`
 * all mean "will run, or is running" — hands off. `completed`/`failed` are
 * terminal, and a missing job means it was never enqueued (the route's Redis
 * failure path commits the row BEFORE `.add()`) or has aged out of
 * `removeOnComplete`/`removeOnFail`.
 *
 * FAILS SAFE toward inaction: any error — Redis down, an unexpected job shape
 * — returns `true` so the row is left alone. Leaving a row pending reproduces
 * today's bug; wrongly failing one destroys a metered, already-paid-for answer
 * that is still in flight. Those are not symmetric.
 */
async function askJobMayStillRun(askQueryId: string): Promise<boolean> {
  try {
    const job = await inspirationAskQueue.getJob(`ask-${askQueryId}`);
    if (!job) return false;
    const state = await job.getState();
    return state !== "completed" && state !== "failed" && state !== "unknown";
  } catch (err) {
    console.warn(
      `[inspiration-ask] orphan sweep could not read job state for ${askQueryId} ` +
        `— leaving the row alone: ${err instanceof Error ? err.message : String(err)}`,
    );
    return true;
  }
}

/**
 * Terminate TrendAskQuery rows stuck in `pending` with no job left to answer
 * them.
 *
 * Nothing else in this repo ever converts a stalled/lost ask back to a row
 * state — a repo-wide search for `prisma.trendAskQuery` finds 8 sites and not
 * one of them is a reaper — so the following all strand a row forever, and the
 * history UI renders each as a pending badge indistinguishable from a slow ask:
 *
 *   1. The route commits the `pending` row BEFORE `inspirationAskQueue.add`;
 *      a Redis failure returns 500 with the row already written and no job.
 *   2. A job lost outright (replica killed, Redis eviction, queue drained).
 *   3. A scheduled retry that never runs because the worker died during the
 *      15s backoff — a case the pre-fix over-eager `failed` handler used to
 *      paper over by writing a terminal state early, and which the off-by-one
 *      fix above deliberately stops doing.
 *   4. An `UnrecoverableError`/`job.discard()` first attempt, which BullMQ does
 *      not retry. Not reachable today (this processor throws plain Errors), but
 *      the sweep means it does not have to stay that way.
 *
 * TWO conditions, both required: the row is older than
 * {@link ASK_ORPHAN_AFTER_MS}, AND {@link askJobMayStillRun} says no job can
 * still write it. The age test alone is not safe at `concurrency: 1`, where a
 * queue burst legitimately parks a healthy row for hours; the job probe alone
 * is not safe either, since a row is briefly job-less in the window between
 * `create` and `add`.
 *
 * @returns how many rows were transitioned to `failed`.
 */
export async function sweepOrphanedAskRows(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ASK_ORPHAN_AFTER_MS);
  const stale = await prisma.trendAskQuery.findMany({
    where: { status: "pending", createdAt: { lt: cutoff } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: ASK_ORPHAN_SWEEP_BATCH,
  });
  if (stale.length === 0) return 0;

  let terminated = 0;
  for (const { id } of stale) {
    if (await askJobMayStillRun(id)) continue;
    terminated += await markPendingAskFailed(id, FAILED_ANSWER);
  }
  if (terminated > 0) {
    console.warn(
      `[inspiration-ask] orphan sweep terminated ${terminated} pending ask row(s) ` +
        `older than ${Math.round(ASK_ORPHAN_AFTER_MS / 60_000)}m with no live job`,
    );
  }
  return terminated;
}

cron.schedule(ASK_ORPHAN_SWEEP_CRON, () => {
  void withCronLock(ASK_ORPHAN_SWEEP_LOCK, ASK_ORPHAN_SWEEP_LOCK_TTL_MS, () =>
    sweepOrphanedAskRows(),
  ).catch((e) =>
    console.error("[inspiration-ask] orphan sweep error:", e),
  );
});

console.log("[inspiration-ask] Ready — listening for inspiration-ask jobs");

// Timeout/lock constants are exported for the test suite's "timeout
// budgets" and F6 lock-duration invariant assertions — so those tests
// import the real, current values instead of hand-copying a literal that
// can silently drift out of sync with the module (see
// worker/__tests__/inspiration-ask.test.ts).
export {
  inspirationAskWorker,
  inspirationAskQueue,
  LLM_TIMEOUT_MS,
  LLM_TIMEOUT_WEB_MS,
  LINK_RESOLUTION_BUDGET_MS,
  LOCK_SLACK_MS,
  ASK_MAX_LLM_ROUNDS,
  INSPIRATION_ASK_LOCK_DURATION_MS,
  PROPOSE_PLANNER_ROWS_TOOL,
  PROPOSE_TOOL_NAME,
  ASK_ORPHAN_AFTER_MS,
  ASK_ORPHAN_BACKOFF_MARGIN_MS,
  ASK_ORPHAN_SWEEP_CRON,
  ASK_ORPHAN_SWEEP_LOCK,
  ASK_ORPHAN_SWEEP_LOCK_TTL_MS,
  ASK_ORPHAN_SWEEP_BATCH,
  DISABLED_ANSWER,
  FAILED_ANSWER,
};

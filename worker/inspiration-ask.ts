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
import { Prisma } from "@prisma/client";
import { monitoredCron as cron } from "@/lib/worker/monitored-cron";
import { prisma } from "@/lib/prisma";
import { withCronLock } from "@/lib/cron-lock";
import { inspirationAskQueue, type InspirationAskJobData } from "@/lib/queue";
import {
  buildAskSystemPrompt,
  buildAskUserPrompt,
  classifyAskModelTier,
  ASK_EMPTY_CORPUS_NOTE,
  ASK_LINK_ONLY_NOTE,
  type AskModelTier,
  type AskCitation,
} from "@/lib/inspiration/ask";
// TYPE ONLY — the runtime shape of a citation is never re-derived here, and a
// value import would defeat the ask.ts stub the worker's suite installs.
import type { AskCitationSource } from "@/lib/inspiration/ask";
// ⚠️ MERGE RESIDUE REMOVED 2026-08-26. This import block used to also pull in
// `CREATIVE_PHASES` / `CreativePhase` and `normalizeProposalSchedule` /
// `normalizeProposalPhase` / `AskProposalSchedule` — V2's `startDate` and
// `phase` tool arms. The merge kept those imports while taking THIS file's
// body from production, where the tool has neither argument (instants are
// computed once at mint time; see PROPOSAL_LEAD_HOURS in ask-proposal.ts), so
// every one of them was unreferenced. They are gone rather than left as a
// false advertisement that the arms exist. The normalisers themselves still
// live in lib/inspiration/ask-proposal.ts with their own suite and no caller.
import {
  createAskProposal,
  createAskRemovalProposal,
  MAX_ASK_PROPOSAL_ROWS,
  MAX_ASK_PROPOSAL_PER_DAY,
  type AskProposalReferenceType,
  type AskRemovalItem,
} from "@/lib/inspiration/ask-proposal";
import {
  listRemovableRows,
  formatPlannerRowsNote,
  hasStagedFootage,
  type RemovablePlannerRow,
} from "@/lib/inspiration/ask-planner-rows";
import {
  formatAskProposalMarker,
  matchAskCampaign,
} from "@/lib/inspiration/ask-intent";
import {
  isDefaultOpenAiBase,
  openAiBaseUrl,
  openAiChatModel,
  openAiHost,
} from "@/lib/inspiration/openai";
import {
  resolveUserVideoLinks,
  formatUserVideoBlock,
  buildLinkNote,
  userVideoCitations,
  type UserVideoResolution,
  type UserVideoItem,
} from "@/lib/inspiration/ask-links";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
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
const ASK_MODEL_DEFAULT = "gpt-5.6-luna";

/**
 * The model actually sent. `OPENAI_CHAT_MODEL` overrides the default so a
 * machine pointed at an OpenAI-compatible gateway (`OPENAI_BASE_URL`) can name
 * that gateway's own model id. Unset = gpt-5.6-luna, unchanged.
 *
 * ⚠️ The Ask uses the RESPONSES API with function tools, which most
 * OpenAI-compatible gateways do NOT implement for every model they list. A
 * gateway model that only speaks /chat/completions answers this path with an
 * HTTP 400 naming the endpoint — the error below prints the host and the model
 * so that reads as an endpoint mismatch and not a dead credential.
 */
function askModel(): string {
  return openAiChatModel(ASK_MODEL_DEFAULT);
}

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
  /** Present only on `function_call` items — see {@link collectFunctionCalls}. */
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
 * ⚠️ METERING IS PER ROUND, and this function is what makes that true. It used
 * to be the whole ask (there was only ever one call), and leaving it there
 * while the caller looped would bill a two-round conversation as one — a
 * silently wrong cost line reading as a 50% discount on every ask the agent
 * proposed from. `occurredAt` is taken per call too, so two rounds are two rows
 * on the cost dashboard rather than one fat one.
 *
 * Does NOT throw on empty text — a round that emits only a tool call is normal.
 * The CALLER decides when an empty ANSWER is a failure.
 *
 * @throws when OPENAI_API_KEY is missing, on HTTP/network failure, timeout, or
 * a rate-limit signal.
 */
async function callAskLlm(
  systemPrompt: string,
  /**
   * A plain prompt on round 1; the Responses conversation array (prompt + the
   * model's `function_call` + our `function_call_output`) on round 2.
   */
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
    model: askModel(),
    instructions: systemPrompt,
    input,
    // Owner instruction 2026-07-31 (SUPERSEDING the same day's "on max"):
    // "For Luna maybe don't use max. Use high or something." Applies to every
    // tier, not just generative. Effort bills its reasoning tokens as OUTPUT
    // tokens (see ASK_MODEL_DEFAULT docstring), so stepping down from `max`
    // is a real cost reduction, not a free quality dial in reverse.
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
  // The CALLER decides the grant per round — `web_search` for the generative
  // tier (freshness/current-events/research asks, or an empty corpus), and
  // `propose_planner_rows` on round 1 only. See runAskConversation.
  if (tools.length > 0) body.tools = tools;
  const grantedWebSearch = tools.some((t) => t.type === "web_search");

  const occurredAt = new Date();
  let res: Response;
  try {
    res = await fetch(`${openAiBaseUrl()}/responses`, {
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
      throw new Error(
        `OpenAI Ask timed out after ${timeoutMs}ms at ${openAiHost()}`,
      );
    }
    throw new Error(`OpenAI Ask request failed at ${openAiHost()}: ${msg}`);
  }

  const detail = await res.text().catch(() => "");
  if (!res.ok) {
    if (res.status === 429 || isRateLimited(detail)) {
      throw new Error("OpenAI Ask rate-limited — job will back off and retry");
    }
    // Name the HOST and the MODEL, never the key. A gateway key rejected by
    // real OpenAI reads as `invalid_api_key` and sends the next person hunting
    // a credential that was fine — the endpoint was the answer.
    throw new Error(
      `OpenAI Ask failed (${res.status}) at ${openAiHost()} [model=${askModel()}]: ${detail.slice(-1000)}`,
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
    model: askModel(),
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
      model: askModel(),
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
  // 2026-08-22: keyed off the ROUND'S OWN grant (`grantedWebSearch`) rather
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
        model: askModel(),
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
        model: askModel(),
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
 * ⛳ THE ARGUMENTS ARE INDICES INTO THE PROMPT, NOT ROW IDS, AND THAT IS THE
 * WHOLE SAFETY ARGUMENT.
 *
 * `refs` are the `[n]` citation markers already printed in the prompt, and
 * `linkRefs` are the `[Provided video n]` blocks built from links the CREATOR
 * pasted. The model can therefore only ever name evidence it was HANDED: there
 * is no id-shaped field for it to hallucinate into, and an index outside the
 * given set is not "a video we can't find" — it is proof the model went outside
 * its evidence, and it is REFUSED WHOLE rather than quietly dropped.
 *
 * The model does not choose what to RETRIEVE either; the route does that,
 * deterministically, before the prompt is built. It chooses only what to
 * propose from what it was given, which is what caps the loop at one extra
 * round trip.
 *
 * ⚠️ NO `startDate` ARGUMENT, unlike V2. Instants are computed and stored when
 * the proposal is minted (lib/inspiration/ask-proposal.ts), so the card prints
 * the real dates and cannot contradict the answer. The description below tells
 * the model not to promise a start day for that reason.
 */
const PROPOSE_PLANNER_ROWS_TOOL: Record<string, unknown> = {
  type: "function",
  name: PROPOSE_TOOL_NAME,
  description:
    "Propose that specific videos be added to the creator's content planner " +
    "as new rows, each with that video attached as its reference. Call this " +
    "ONCE, and only when the creator asked you to add, plan or schedule rows. " +
    "NOTHING IS WRITTEN by calling it: the creator sees a card listing the " +
    "rows and must press Confirm. Reference videos ONLY by their number — " +
    "`refs` for the numbered [n] list of retrieved videos, `linkRefs` for the " +
    "[Provided video n] blocks built from links the creator pasted. You " +
    "cannot propose anything that is not in one of those lists. Do not " +
    "promise a specific start day: the rows are scheduled from about an hour " +
    "after they confirm.",
  parameters: {
    type: "object",
    properties: {
      refs: {
        type: "array",
        items: { type: "integer" },
        description:
          "The [n] citation numbers of retrieved videos to plan, e.g. [1, 3, 4].",
      },
      linkRefs: {
        type: "array",
        items: { type: "integer" },
        description:
          "The numbers of any [Provided video n] blocks to plan — videos the " +
          "creator pasted a link to in the question.",
      },
      campaignName: {
        type: "string",
        description:
          "Optional UGC deal name to plan these rows under, exactly as the " +
          "creator wrote it. Matched against the creator's own deals " +
          "server-side; a name they do not have attaches no deal.",
      },
      perDay: {
        type: "integer",
        description:
          `Optional rows per day, 1 to ${MAX_ASK_PROPOSAL_PER_DAY}. Defaults ` +
          "to 1, and is capped rather than rejected.",
      },
    },
    required: [],
    additionalProperties: false,
  },
};

/** What the tool hands back to the model, verbatim, as its function output. */
type ProposeToolResult =
  | {
      ok: true;
      proposalId: string;
      rowCount: number;
      campaignName: string | null;
      campaignMatched: boolean;
      note: string;
    }
  | { ok: false; error: string; detail: string };

/** Everything {@link executeProposeTool} needs that is not model input. */
interface ProposeToolContext {
  userId: string;
  /** The citations the prompt printed as [1..N] — proposable by `refs`. */
  citations: AskCitation[];
  /** The pasted videos printed as [Provided video 1..N] — by `linkRefs`. */
  links: UserVideoItem[];
  /**
   * The creator's own removable planner rows, printed as [Planner row 1..N] —
   * addressed by `removeRefs` / `detachRefs`. Built by
   * {@link listRemovableRows}, which is the ONLY place the removal line lives.
   */
  plannerRows: RemovablePlannerRow[];
  /**
   * The deal the ROUTE already resolved from the question (`resolveAskCampaign`
   * → `matchAskCampaign`), carried here on `AskRetrievalContext.campaignName`.
   * Null when the question named none.
   *
   * ⛳ THIS IS THE DEFAULT, NOT AN OVERRIDE — the model's own `campaignName`
   * still wins when it sends one. It exists because the answer and the write
   * used to disagree: retrieval narrowed to "Phrasly", the model told the
   * creator so, and then omitted `campaignName` from its tool call, so the six
   * rows landed with no deal. Both now read the same value.
   *
   * It is still resolved to an id by the SAME owner-scoped name lookup below,
   * so this cannot attach a deal the caller does not own.
   */
  campaignName: string | null;
  /**
   * `AskRetrievalContext.widened` — TRUE when retrieval PADDED rather than
   * matched (see lib/inspiration/ask-proposal.ts#AskAddProposal.widened).
   * Stamped onto the proposal so the confirm card can say so; the model was
   * already told, but the card is what the creator presses.
   */
  widened: boolean;
}

/**
 * Read one index array off untrusted model JSON.
 *
 * Everything here is a refusal, never a coercion: `"3"` is not 3, `3.5` is not
 * 3. An absent array is an empty one (the model may send only `refs`, or only
 * `linkRefs`); the CALLER refuses when both come back empty, because that is
 * the only place the two are known together.
 */
function parseProposeRefs(
  value: unknown,
  field: string,
): { ok: true; refs: number[] } | { ok: false; detail: string } {
  if (value === undefined || value === null) return { ok: true, refs: [] };
  if (!Array.isArray(value)) {
    return { ok: false, detail: `\`${field}\` must be an array of numbers.` };
  }
  const refs: number[] = [];
  for (const r of value) {
    if (typeof r !== "number" || !Number.isInteger(r)) {
      return {
        ok: false,
        detail: `\`${field}\` contains a non-integer: ${JSON.stringify(r)}.`,
      };
    }
    // Dedupe, preserving the model's order — a repeated number is a typo, not
    // a request for two planner rows pointing at one video.
    if (!refs.includes(r)) refs.push(r);
  }
  return { ok: true, refs };
}

/**
 * Fill in the two card fields a citation does not carry.
 *
 * `AskVideoCitation` has no `postedAt` and no transcript flag, and the card
 * renders both ("posted 3 days ago", "script ready"). Reading them back costs
 * one indexed query per corpus over at most {@link MAX_ASK_PROPOSAL_ROWS} ids —
 * cheaper than the alternative, which is a card claiming "no script" about
 * every video in the corpus and a date column that is always blank.
 *
 * A row that vanished between retrieval and here simply keeps the defaults.
 */
async function hydrateProposalRows(
  refs: Array<{ referenceType: AskProposalReferenceType; referenceId: string }>,
): Promise<Map<string, { postedAt: string | null; hasScript: boolean }>> {
  const byId = new Map<string, { postedAt: string | null; hasScript: boolean }>();
  const trendIds = refs
    .filter((r) => r.referenceType === "TREND_VIDEO")
    .map((r) => r.referenceId);
  const pcvIds = refs
    .filter((r) => r.referenceType === "PUBLIC_CREATOR_VIDEO")
    .map((r) => r.referenceId);
  const select = { id: true, postedAt: true, transcript: true } as const;
  const [trendRows, pcvRows] = await Promise.all([
    trendIds.length > 0
      ? prisma.trendVideo.findMany({ where: { id: { in: trendIds } }, select })
      : Promise.resolve([]),
    pcvIds.length > 0
      ? prisma.publicCreatorVideo.findMany({
          where: { id: { in: pcvIds } },
          select,
        })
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
 * ⛔ REFUSES, NEVER SILENTLY DROPS. An unknown index, a citation that is not a
 * video, an over-cap list — each returns `{ok:false}` and stores NOTHING.
 * Dropping the bad entries and proposing the rest is the failure mode this
 * design exists to prevent: the model would have named something outside its
 * evidence and still got a card, and the creator would confirm a list that does
 * not match what the answer said.
 *
 * The refusal is a TOOL OUTPUT, not an exception, so the model is told and
 * writes an honest answer — inside the same second round trip it was going to
 * spend anyway. Refusing costs nothing extra.
 */
export async function executeProposeTool(
  rawArgs: string,
  ctx: ProposeToolContext,
): Promise<ProposeToolResult> {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArgs) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      error: "bad_arguments",
      detail: "Arguments were not valid JSON.",
    };
  }

  const parsedRefs = parseProposeRefs(args.refs, "refs");
  if (!parsedRefs.ok) {
    return { ok: false, error: "bad_refs", detail: parsedRefs.detail };
  }
  const parsedLinks = parseProposeRefs(args.linkRefs, "linkRefs");
  if (!parsedLinks.ok) {
    return { ok: false, error: "bad_refs", detail: parsedLinks.detail };
  }
  const { refs } = parsedRefs;
  const linkRefs = parsedLinks.refs;

  if (refs.length + linkRefs.length === 0) {
    return {
      ok: false,
      error: "bad_refs",
      detail:
        "You named no videos. Give `refs` (numbers from the [n] list) or " +
        "`linkRefs` (numbers from the [Provided video n] blocks). Nothing was proposed.",
    };
  }

  // ⛳ THE CITED SET, AND NOTHING ELSE. Only `kind === "video"` citations are
  // proposable — a creator or format citation is not a row a `ScheduledPost`
  // can point at. `TRENDING_FORMAT_EXAMPLE` is excluded for a harder reason:
  // it is a valid `AskCitationSource` but NOT a `ReferenceVideoType`, so a row
  // pointing at one could never be attached at all.
  const proposable = new Map<
    number,
    {
      referenceType: AskProposalReferenceType;
      referenceId: string;
      handle: string | null;
      thumbnailUrl: string | null;
      postUrl: string | null;
      rungLabel: string | null;
    }
  >();
  for (const c of ctx.citations) {
    if (c.kind !== "video") continue;
    if (c.source !== "TREND_VIDEO" && c.source !== "PUBLIC_CREATOR_VIDEO") {
      continue;
    }
    proposable.set(c.index, {
      referenceType: c.source,
      referenceId: c.trendVideoId,
      handle: c.creatorHandle,
      thumbnailUrl: c.thumbnailUrl,
      postUrl: c.postUrl,
      // Provenance, carried straight through from retrieval — see
      // lib/inspiration/ask-proposal.ts#AskProposalItem.rungLabel. Undefined on
      // every citation when retrieval never had to fall back, which is the
      // common case and renders no chip.
      rungLabel: c.rungLabel ?? null,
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
        `only propose videos from that list — say so plainly rather than claiming ` +
        `anything was added.`,
    };
  }

  const badLinks = linkRefs.filter((r) => r < 1 || r > ctx.links.length);
  if (badLinks.length > 0) {
    return {
      ok: false,
      error: "unknown_refs",
      detail:
        `${badLinks.join(", ")} ${badLinks.length === 1 ? "is not" : "are not"} a ` +
        `[Provided video n] block. There ${ctx.links.length === 1 ? "is" : "are"} ` +
        `${ctx.links.length}. Nothing was proposed.`,
    };
  }

  if (refs.length + linkRefs.length > MAX_ASK_PROPOSAL_ROWS) {
    return {
      ok: false,
      error: "too_many",
      detail:
        `At most ${MAX_ASK_PROPOSAL_ROWS} videos may be proposed at once; you named ` +
        `${refs.length + linkRefs.length}. Nothing was proposed — name fewer and try again.`,
    };
  }

  // `campaignName` is matched against the CALLER'S OWN deals, exactly as
  // `resolveAskCampaign` re-verifies a client-supplied campaign id: the query
  // is scoped by `userId`, so a name the model invented (or one belonging to
  // somebody else) resolves to nothing rather than to a foreign row. It is
  // never trusted, and never echoed back unless it matched.
  //
  // ⛳ TWO CANDIDATES, IN ORDER, AND THE FALLBACK IS THE WHOLE POINT.
  //
  // ⚠️ FIXED 2026-08-23, SECOND REPORT OF THE SAME SYMPTOM. #1442 made
  // `ctx.campaignName` the default when the model OMITTED its optional argument.
  // The model does not always omit it: asked *"Add 7 videos to Phrasly"* it sent
  // its own wording — "Phrasly campaign" — which matches no deal the creator
  // owns, so the override resolved to NOTHING and took the deal the SERVER had
  // already resolved down with it. Seven rows landed with no deal while the
  // answer above them named Phrasly.
  //
  // So a model name that fails to resolve is not a decision to plan without a
  // deal; it is a name that did not match, and the server-resolved deal behind
  // it still stands. `ctx.campaignName` is null unless the QUESTION named a deal
  // the caller owns, so a question naming none still plans rows with none —
  // this can only ever recover a deal the creator asked for by name, never
  // invent one.
  const candidates = [
    typeof args.campaignName === "string" && args.campaignName.trim().length > 0
      ? args.campaignName.trim()
      : null,
    ctx.campaignName,
  ].filter((n): n is string => typeof n === "string" && n.length > 0);

  let requestedCampaign: string | null = candidates[0] ?? null;
  let campaignId: string | null = null;
  if (candidates.length > 0) {
    // ⛳ `isMaster: false` — THE FOURTH REPORT, AND THE FIRST ONE THAT WAS NOT
    // ABOUT THE MATCHER.
    //
    // Read out of production on 2026-08-23: the owner holds a MASTER "Phrasly"
    // (`cmr5dy6bd…`, an admin-owned group TEMPLATE) AND their own replica
    // "Phrasly" (`cmpcvm2q…`). This query listed both, `matchAskCampaign`
    // returned the whole same-named group, and `ids[0]` was whichever the
    // database handed back first — the MASTER. The live proposal blob for the
    // owner's own ask carried exactly that id. The rows were NOT deal-less;
    // they carried a deal the planner deliberately never lists.
    //
    // `GET /api/campaigns` excludes masters (`isMaster: false`), and the
    // planner builds BOTH its grouping map and its "UGC Deal" <select> options
    // from that list — so a master id groups as "uncategorized"
    // (lib/planner/grouping.ts#brandGroupKey) and renders a select whose value
    // is not among its own options. lib/posts/ensure-daily-rows.ts states the
    // same rule for the rows IT mints; this seam was the one write path that
    // never applied it.
    //
    // ⚠️ THE ROUTE MUST KEEP SEEING MASTERS AND DOES. `resolveAskCampaign`
    // (app/api/inspiration/ask/route.ts) narrows RETRIEVAL, where the master is
    // the row the popular creators are actually attached to — copying this
    // filter there would make the agent report no Phrasly data at all, which
    // its docblock records as a worse failure already fixed once. Two callers,
    // two different questions: "which corpus do I search" keeps the master,
    // "which deal may I attach" cannot have it. The filter belongs here, at
    // the one call site that ATTACHES.
    //
    // A creator whose only same-named row IS a master now resolves to nothing
    // and the rows land deal-less — correct, because there is no deal of
    // theirs the planner could show, and the tool's `note` tells the model to
    // say so plainly instead of claiming a deal was set.
    const owned = await prisma.campaign.findMany({
      where: { userId: ctx.userId, isMaster: false, archivedAt: null },
      select: { id: true, name: true },
    });
    for (const candidate of candidates) {
      // ⛳ ONE MATCHER FOR "FREE TEXT → DEAL", AND THIS IS THE THIRD REPORT
      // THAT SAYS SO. This used to be its own exact-equality test
      // (`norm(c.name) === norm(candidate)`) while the ROUTE resolved the very
      // same kind of free text — a sentence a human or a model wrote — with
      // `matchAskCampaign`'s whole-token containment. Two matchers for one
      // question is why "Phrasly campaign" resolved in the route and resolved
      // to NOTHING here: #1442 gave the tool a default and #1449 gave it a
      // fallback, but both still ran through a matcher that only ever
      // recognised the deal name typed bare and alone.
      //
      // `owned` is the caller's own, un-archived deals and nothing else, so
      // this can only ever resolve to a deal they hold. `matchNamedRow`'s
      // rules come with it unchanged: longest name first, whole tokens only,
      // and names under ASK_NAME_TOKEN_MIN_LENGTH skipped — so a two-letter
      // deal still cannot be matched out of ordinary prose, and a candidate
      // naming no deal of theirs still attaches none.
      //
      // `ids` holds only ids from `owned` (these rows carry no
      // `masterCampaignId`, so the master leg contributes nothing), which
      // matters: `POST /api/posts/batch-plan` re-checks ownership and refuses
      // the WHOLE batch on an id the caller does not own.
      const hit = matchAskCampaign(candidate, owned);
      if (hit) {
        campaignId = hit.ids[0]!;
        requestedCampaign = hit.name;
        break;
      }
    }
  }

  const picked = [
    ...refs.map((r) => proposable.get(r)!),
    // A pasted link already resolved to a library row while it was being
    // transcribed, so it needs no second lookup and no second attach door.
    ...linkRefs.map((r) => {
      const link = ctx.links[r - 1]!;
      return {
        referenceType: link.source,
        referenceId: link.id,
        handle: link.creatorHandle,
        thumbnailUrl: link.thumbUrl,
        postUrl: link.postUrl,
        // A pasted link came from the creator, not from a fallback rung. There
        // is no scope it fell back FROM, so it carries no provenance chip.
        rungLabel: null,
      };
    }),
  ];
  const hydrated = await hydrateProposalRows(picked);

  const created = await createAskProposal({
    userId: ctx.userId,
    campaignId,
    perDay: typeof args.perDay === "number" ? args.perDay : undefined,
    widened: ctx.widened,
    items: picked.map((p) => ({
      referenceType: p.referenceType,
      referenceId: p.referenceId,
      handle: p.handle,
      thumbnailUrl: p.thumbnailUrl,
      postUrl: p.postUrl,
      postedAt: hydrated.get(p.referenceId)?.postedAt ?? null,
      hasScript: hydrated.get(p.referenceId)?.hasScript ?? false,
      rungLabel: p.rungLabel,
    })),
  });
  if (!created.ok) {
    return {
      ok: false,
      error: created.reason,
      detail:
        "The suggestion could not be stored. Tell the creator to try again in a moment.",
    };
  }

  return {
    ok: true,
    proposalId: created.proposalId,
    rowCount: picked.length,
    campaignName: campaignId ? requestedCampaign : null,
    campaignMatched: campaignId !== null,
    note:
      (requestedCampaign && !campaignId
        ? `No deal of theirs is called "${requestedCampaign}", so the rows carry no deal. Say so. `
        : "") +
      `Nothing has been added yet: the creator now sees a card listing ${picked.length} ` +
      `${picked.length === 1 ? "row" : "rows"} and must press Confirm. Tell them that ` +
      `plainly. Do not promise a start day — the rows are scheduled from about an hour ` +
      `after they confirm.`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// unplan_planner_rows — the agent's SECOND write-shaped tool: "get rid of some"
// ═══════════════════════════════════════════════════════════════════════════

const UNPLAN_TOOL_NAME = "unplan_planner_rows";

/**
 * ⛳ SAME SAFETY ARGUMENT AS `propose_planner_rows`, AIMED THE OTHER WAY.
 *
 * `removeRefs` and `detachRefs` are INDICES into the `[Planner row n]` block
 * the worker printed from its OWN query (lib/inspiration/ask-planner-rows.ts).
 * The model never sees a `ScheduledPost.id` and has no field to put one in. An
 * index outside the printed set is not "a row we cannot find" — it is proof the
 * model went outside its evidence, and the whole call is REFUSED.
 *
 * The printed set includes empty rows AND existing rows that still have a
 * reference (so detach can reach them). Footage rows are never deleted:
 * `removeRefs` on a row with videoId is refused, and the round-trip re-check
 * drops a delete if footage appeared since the list was printed. Published,
 * in-flight, and editor-held rows stay out. The worst a perfectly-adversarial
 * model can do is offer a confirm card, which the creator then has to press.
 */
const UNPLAN_PLANNER_ROWS_TOOL: Record<string, unknown> = {
  type: "function",
  name: UNPLAN_TOOL_NAME,
  description:
    "Propose removing empty planner rows, or taking the reference video off " +
    "an EXISTING row while keeping the row. Call this ONCE when the creator " +
    "asked you to remove, clear, delete, detach, or tidy planner rows. This " +
    "is a real planner write, equal to propose_planner_rows: ADD IS NOT THE " +
    "ONLY PLANNER ACTION. NEVER say you can only propose new rows, and NEVER " +
    "say the available planner action only proposes new rows. NOTHING IS " +
    "DELETED by calling it: the creator sees a confirm card listing the rows " +
    "(same visual language as add) and must press Confirm. Name rows ONLY by " +
    "their number from the [Planner row n] list. removeRefs deletes an empty " +
    "row (no footage). detachRefs takes the reference off an existing row. " +
    "If that list is empty, say you found no matching rows. You cannot " +
    "delete a row that has footage.",
  parameters: {
    type: "object",
    properties: {
      removeRefs: {
        type: "array",
        items: { type: "integer" },
        description:
          "The [Planner row n] numbers to remove entirely, e.g. [1, 3]. " +
          "Only empty rows with no footage. Rows with a video attached cannot " +
          "be deleted this way.",
      },
      detachRefs: {
        type: "array",
        items: { type: "integer" },
        description:
          "The [Planner row n] numbers to take the reference video off. " +
          "Keeps the row. Use this for EXISTING rows that already have a " +
          "reference attached, including a named UGC Deal like Phrasly.",
      },
    },
    required: [],
    additionalProperties: false,
  },
};

/** What the unplan tool hands back to the model, verbatim. */
type UnplanToolResult =
  | { ok: true; proposalId: string; rowCount: number; note: string }
  | { ok: false; error: string; detail: string };

/**
 * Turn one `unplan_planner_rows` call into a stored removal proposal.
 *
 * ⛔ REFUSES WHOLE, NEVER DROPS — the same rule `executeProposeTool` follows,
 * for the same reason: a card that does not match what the answer said is worse
 * than no card. The ONE exception is the re-check at the bottom, where a row
 * that stopped being removable DURING the round trip is dropped rather than
 * refusing the other nineteen; that window is a full LLM call wide and the
 * creator did nothing wrong.
 */
export async function executeUnplanTool(
  rawArgs: string,
  ctx: ProposeToolContext,
): Promise<UnplanToolResult> {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArgs) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      error: "bad_arguments",
      detail: "Arguments were not valid JSON.",
    };
  }

  // `parseProposeRefs` is REUSED, not re-written: "3" is not 3 and 3.5 is not 3
  // on this path for exactly the same reason it is not on the add path.
  const parsedRemove = parseProposeRefs(args.removeRefs, "removeRefs");
  if (!parsedRemove.ok) {
    return { ok: false, error: "bad_refs", detail: parsedRemove.detail };
  }
  const parsedDetach = parseProposeRefs(args.detachRefs, "detachRefs");
  if (!parsedDetach.ok) {
    return { ok: false, error: "bad_refs", detail: parsedDetach.detail };
  }
  const removeRefs = parsedRemove.refs;
  const detachRefs = parsedDetach.refs;

  if (removeRefs.length + detachRefs.length === 0) {
    return {
      ok: false,
      error: "bad_refs",
      detail:
        "You named no rows. Give `removeRefs` or `detachRefs` (numbers from " +
        "the [Planner row n] list). Nothing was proposed.",
    };
  }

  const total = ctx.plannerRows.length;
  const bad = [...removeRefs, ...detachRefs].filter((r) => r < 1 || r > total);
  if (bad.length > 0) {
    return {
      ok: false,
      error: "unknown_refs",
      detail:
        `${bad.join(", ")} ${bad.length === 1 ? "is not" : "are not"} a ` +
        `[Planner row n] you were given. There ${total === 1 ? "is" : "are"} ` +
        `${total}. Nothing was proposed — you may only name rows from that list.`,
    };
  }

  // A row cannot be both removed and stripped of its reference. Refused rather
  // than resolved, because either resolution is a guess about what was meant.
  const overlap = removeRefs.filter((r) => detachRefs.includes(r));
  if (overlap.length > 0) {
    return {
      ok: false,
      error: "bad_refs",
      detail:
        `Row ${overlap.join(", ")} is in both \`removeRefs\` and ` +
        "`detachRefs`. A row cannot be removed and kept. Nothing was proposed.",
    };
  }

  // ⛳ NO SEPARATE CAP CHECK, AND NONE IS POSSIBLE TO NEED. `listRemovableRows`
  // never prints more than `MAX_ASK_PROPOSAL_ROWS` rows, `parseProposeRefs`
  // dedupes, and every index must be inside that printed set — so naming a
  // 21st row is already `unknown_refs` above. `createAskRemovalProposal`
  // re-asserts the cap at the store, which is where a future caller would meet
  // it. A third copy here would be a branch no input can reach.

  const picked: Array<{ row: RemovablePlannerRow; action: "delete" | "detach" }> = [
    ...removeRefs.map((r) => ({
      row: ctx.plannerRows[r - 1]!,
      action: "delete" as const,
    })),
    ...detachRefs.map((r) => ({
      row: ctx.plannerRows[r - 1]!,
      action: "detach" as const,
    })),
  ];

  // ⛳ FOOTAGE IS NEVER DELETED. The query may list a row with videoId set
  // so detachRefs can take its reference off. removeRefs on that row would
  // hit DELETE /api/posts/[id] and destroy the storage object. Refuse whole.
  const deleteWithFootage = picked.filter(
    (p) => p.action === "delete" && hasStagedFootage(p.row),
  );
  if (deleteWithFootage.length > 0) {
    return {
      ok: false,
      error: "has_footage",
      detail:
        "One or more rows you named in removeRefs already have footage. " +
        "You cannot delete those rows. Use detachRefs to take the reference " +
        "video off, or name only empty rows in removeRefs. Nothing was proposed.",
    };
  }

  // ⛳ RE-ASKED AFTER THE ROUND TRIP, AND THE FRESH ROW IS WHAT GETS STORED.
  // The list was built before an LLM call that can take a minute. A row that
  // gained footage since then must not land on a delete card: Confirm DELETEs
  // through /api/posts/[id], which destroys the storage object. Presence in
  // the broadened list is not enough — that list now includes filmed rows so
  // detach still works. Delete requires a fresh videoId of null.
  //
  // Re-read the PICKED rows BY ID. Asking for another top-N here was a
  // different query from the one that produced the list the model saw (that
  // one carried the named deal's `campaignIds` and a limit), so a legitimately
  // picked row could be missing from the answer — and the filter below drops
  // any pick it cannot find. The creator's request then silently did nothing,
  // or less than it claimed, with no error to explain it.
  const pickedIds = picked.map((p) => p.row.id);
  const freshById = new Map(
    (
      await listRemovableRows(
        ctx.userId,
        pickedIds.length,
        new Date(),
        undefined,
        pickedIds,
      )
    ).map((r) => [r.id, r]),
  );
  const survivors = picked.flatMap((p) => {
    const fresh = freshById.get(p.row.id);
    if (!fresh) return [];
    if (p.action === "delete" && hasStagedFootage(fresh)) return [];
    if (p.action === "detach" && fresh.referenceVideoId == null) return [];
    return [{ row: fresh, action: p.action }];
  });
  if (survivors.length === 0) {
    return {
      ok: false,
      error: "gone",
      detail:
        "Those rows are no longer removable — they were filmed, published or " +
        "sent to an editor since you were shown them. Nothing was proposed.",
    };
  }

  const items: AskRemovalItem[] = survivors.map((p) => ({
    postId: p.row.id,
    scheduledAt: p.row.scheduledAt.toISOString(),
    label: p.row.description.trim().replace(/\s+/g, " ").slice(0, 80),
    hasReference: p.row.referenceVideoId !== null,
    action: p.action,
  }));

  const created = await createAskRemovalProposal({ userId: ctx.userId, items });
  if (!created.ok) {
    return {
      ok: false,
      error: created.reason,
      detail:
        "The suggestion could not be stored. Tell the creator to try again in a moment.",
    };
  }

  const dropped = picked.length - survivors.length;
  return {
    ok: true,
    proposalId: created.proposalId,
    rowCount: items.length,
    note:
      (dropped > 0
        ? `${dropped} of the rows you named is no longer removable and was left out. Say so. `
        : "") +
      `Nothing has been removed yet: the creator now sees a card listing ${items.length} ` +
      `${items.length === 1 ? "row" : "rows"} and must press the button. Tell them that plainly.`,
  };
}

/**
 * The whole model conversation for one ask — AT MOST TWO HTTP calls, each
 * independently metered by {@link callAskLlm}.
 *
 * Round 1 gets the tools. If it comes back with a write-shaped call —
 * `propose_planner_rows` or `unplan_planner_rows` — we execute THE FIRST ONE
 * and run round 2 with NEITHER on the table, which is what makes "one extra
 * round trip" and "one write-shaped action per ask" structural properties
 * rather than promises someone has to keep. A round-1 answer with no tool call
 * returns immediately and costs exactly what an ask cost before this existed.
 *
 * @returns the answer text and the stored proposal id, if any. The id is NOT
 * pasted into the text here — the caller appends the marker LAST, after the
 * failed-link note, because `extractAskProposalMarker` anchors to the END of
 * the answer.
 * @throws when neither round produced any answer text.
 */
async function runAskConversation(
  systemPrompt: string,
  userPrompt: string,
  tier: AskModelTier,
  userId: string | undefined,
  /** Null when this ask may not propose — see `canPropose` on the job. */
  propose: ProposeToolContext | null,
): Promise<{ answer: string; proposalId: string | null }> {
  // `web_search` is a HOSTED OpenAI tool, not part of the OpenAI-compatible
  // wire format an `OPENAI_BASE_URL` gateway implements. Granting it to a
  // gateway is an HTTP 400 on the WHOLE request, so the generative tier would
  // not answer at all — worse than answering from the corpus alone. Withheld
  // only when a gateway is configured; the real OpenAI path is untouched.
  const webSearch: Array<Record<string, unknown>> =
    tier === "generative" && isDefaultOpenAiBase()
      ? [{ type: "web_search" }]
      : [];
  // Each write-shaped tool is granted only when it has something to act ON.
  // Handing the model a tool whose every call would be refused buys nothing but
  // a wasted round trip — the rule `canPropose` already followed for the add
  // tool, now applied per tool.
  // ⛳ UNPLAN IS ALWAYS GRANTED when this ask may write. Withholding it
  // whenever the printed list is empty is how the model learned to say
  // "I can only propose new rows" on a clear/detach question that still
  // retrieved videos (add tool on, unplan tool off). An empty list is a
  // honest "no matching rows" tool result, not a missing capability.
  const writeTools: Array<Record<string, unknown>> = propose
    ? [
        ...(propose.citations.some((c) => c.kind === "video") ||
        propose.links.length > 0
          ? [PROPOSE_PLANNER_ROWS_TOOL]
          : []),
        UNPLAN_PLANNER_ROWS_TOOL,
      ]
    : [];
  const round1 = await callAskLlm(
    systemPrompt,
    userPrompt,
    tier,
    [...webSearch, ...writeTools],
    userId,
    userPrompt.length,
  );

  // ⛳ ONE WRITE-SHAPED CALL PER ASK. A model that emits both tools in one round
  // gets the FIRST executed and the other ignored; round 2 is offered neither,
  // so there is no second chance to run the one that was dropped.
  const call = round1.functionCalls.find(
    (c) => c.name === PROPOSE_TOOL_NAME || c.name === UNPLAN_TOOL_NAME,
  );
  if (!propose || !call) {
    if (!round1.text) throw new Error("OpenAI Ask returned an empty answer");
    return { answer: round1.text, proposalId: null };
  }

  const result =
    call.name === UNPLAN_TOOL_NAME
      ? await executeUnplanTool(call.args, propose)
      : await executeProposeTool(call.args, propose);
  const output = JSON.stringify(result);
  const followUp: unknown[] = [
    { role: "user", content: userPrompt },
    {
      type: "function_call",
      call_id: call.callId,
      name: call.name,
      arguments: call.args,
    },
    { type: "function_call_output", call_id: call.callId, output },
  ];

  const round2 = await callAskLlm(
    systemPrompt,
    followUp,
    tier,
    // ⛳ NO WRITE TOOLS. The cap on the loop is that neither is on the table a
    // second time — not a counter someone can forget to check.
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
      linkOnly,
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
      // A LINK-ONLY ask has complete evidence in hand (the transcripts), so a
      // soft-freshness word must not buy it a web round-trip it does not
      // need. `hasCorpusContext` is the existing lever for exactly that veto;
      // this is the second thing that legitimately trips it.
      ...(linkOnly ? { hasCorpusContext: true } : {}),
    });
    console.log(
      `[inspiration-ask] query ${askQueryId} routed to ${modelTier} tier (${askModel()})`,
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
    //  - ASK_LINK_ONLY_NOTE — retrieval was SKIPPED on purpose because the
    //    question was about the pasted links and nothing else. Mutually
    //    exclusive with the empty-corpus note by construction (the route only
    //    sets `corpusEmpty` when there are no links, and only sets `linkOnly`
    //    when there are), and it carries no `scopeNote` because there was no
    //    retrieval to scope.
    /**
     * ⛳ THE CREATOR'S OWN REMOVABLE PLANNER ROWS, fetched only when this ask is
     * allowed to act. `canPropose` is set by `POST /api/inspiration/ask` from
     * `isProTierFeatureEligible` (see the note below), so a question that may
     * not act never runs this query at all.
     *
     * Threaded through `contextNote` rather than a new `buildAskUserPrompt`
     * parameter: the note slot already exists, already renders as its own
     * section, and every existing caller keeps its exact prompt shape.
     */
    let scopedCampaignIds: string[] | undefined;
    if (job.data.canPropose === true && context.campaignName) {
      const owned = await prisma.campaign.findMany({
        where: { userId: row.userId, isMaster: false, archivedAt: null },
        select: { id: true, name: true },
      });
      const hit = matchAskCampaign(context.campaignName, owned);
      if (hit) scopedCampaignIds = [...hit.ids];
    }
    const plannerRows =
      job.data.canPropose === true
        ? await listRemovableRows(
            row.userId,
            MAX_ASK_PROPOSAL_ROWS,
            new Date(),
            scopedCampaignIds,
          )
        : [];

    /**
     * ⛳ WHICH REFERENCED LINKS COULD NOT BE READ — IN THE PROMPT, not only
     * appended to the finished answer.
     *
     * A referenced ask has no corpus behind it by design (`linkOnly`), so a
     * link that failed to fetch or transcribe leaves the model with less
     * evidence than the creator thinks it has. Told nothing, it writes a
     * confident answer from whatever else is in the prompt and the failure
     * shows up as a footnote underneath — which reads as the agent quietly
     * substituting something else, the exact feel the owner reported. Built
     * here (it needs only `failures` + `excessVideoLinkCount`, both known
     * before the LLM call) so the model can say so in its own words, and
     * STILL appended to the answer below as the deterministic receipt.
     */
    const linkNote = buildLinkNote(
      videoResolution.failures,
      excessVideoLinkCount ?? 0,
    );

    const contextNote =
      [
        context.scopeNote ?? undefined,
        linkOnly ? ASK_LINK_ONLY_NOTE : undefined,
        corpusEmpty ? ASK_EMPTY_CORPUS_NOTE : undefined,
        linkNote ?? undefined,
        job.data.canPropose === true
          ? formatPlannerRowsNote(plannerRows)
          : undefined,
      ]
        .filter(Boolean)
        .join("\n\n") || undefined;
    const userPrompt = buildAskUserPrompt(
      question,
      context.videoBlocks,
      userVideoBlocks,
      contextNote,
    );

    /**
     * ⛳ MAY THIS ASK OFFER THE PROPOSE TOOL?
     *
     * `canPropose` is set by `POST /api/inspiration/ask` from
     * `isProTierFeatureEligible` — the SAME boolean that drops pasted links
     * for a LITE ask. So the gate here is the SERVER'S OWN entitlement
     * decision, RE-USED rather than re-decided, and a job enqueued by an older
     * deploy carries no flag, reads falsy, and gets no tool.
     *
     * ⚠️ THAT RE-USE IS THE RULING, not an oversight. The payload is written
     * by our own route, never by the caller, so there is nothing here for a
     * creator to forge; the only gap it leaves is a plan that CHANGES between
     * the accepted request and the worker running it (attempts 2, 15 s
     * backoff, plus queue depth). An ask admitted while entitled is finished
     * with the capability it was admitted with — the same way every other
     * accepted-then-queued job in this worker behaves. Re-deriving the plan
     * here would silently downgrade an in-flight answer instead, which is a
     * product call and not this file's to make.
     *
     * Unplan is always offered on a canPropose ask. Add still needs a video
     * to attach (citations or pasted links). That split is applied inside
     * `runAskConversation`.
     */
    // `?? []` is not defensive noise: a LINK-ONLY ask skips retrieval outright
    // and a job enqueued by an older deploy can arrive without the key, and
    // neither is a reason to crash the whole ask on a `.filter` of undefined.
    const askCitations = context.citations ?? [];
    // Grant the write context whenever this ask may act. Unplan must be on
    // the table even with zero removable rows and zero citations, or the
    // model falls back to describing add as the only planner action.
    const propose =
      job.data.canPropose === true
        ? {
            userId: row.userId,
            citations: askCitations,
            links: videoResolution.items,
            plannerRows,
            campaignName: context.campaignName ?? null,
            widened: (context as AskContextWithWidenFlag).widened === true,
          }
        : null;

    const conversation = await runAskConversation(
      systemPrompt,
      userPrompt,
      modelTier,
      row.userId,
      propose,
    );
    let answer = conversation.answer;

    if (linkNote) {
      answer = `${answer}\n\n${linkNote}`;
    }
    // ⚠️ THE MARKER GOES LAST, AFTER the failed-link note, and it has to:
    // `extractAskProposalMarker` anchors to the END of the answer, so anything
    // appended after it would hide the confirm card.
    if (conversation.proposalId) {
      answer = `${answer}${formatAskProposalMarker(conversation.proposalId)}`;
    }

    // The route persists citations for every RETRIEVED ask and the worker
    // never touches that column — except here. A link-only ask skipped
    // retrieval, so the route had nothing to write; the sources are the pasted
    // videos, and they are not resolved to rows until the lines above have
    // run. Writing them makes the Sources strip show the creator's own pasted
    // video instead of vanishing. Links that FAILED to resolve are absent by
    // construction (they are in `failures`, and `buildLinkNote` reports them),
    // so the strip can never cite a video the answer could not read.
    const citationUpdate = linkOnly
      ? {
          citations: userVideoCitations(
            videoResolution.items,
          ) as unknown as Prisma.InputJsonValue,
        }
      : {};

    await prisma.trendAskQuery.update({
      where: { id: askQueryId },
      data: { answer, status: "done", ...citationUpdate },
    });
    console.log(`[inspiration-ask] query ${askQueryId} answered ✓`);
  },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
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
}, { name: "inspiration-ask-orphan-sweep" });

// Say WHERE the LLM lives, once, at boot. `OPENAI_BASE_URL` is the difference
// between "the key is dead" and "we are talking to a gateway" when the first
// job fails — host only, never the key.
console.log(`[inspiration-ask] LLM at ${openAiHost()} [model=${askModel()}]`);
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

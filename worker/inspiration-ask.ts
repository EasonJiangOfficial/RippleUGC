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
 *   3. Call OpenAI Responses API (`gpt-4o-mini`) with `OPENAI_API_KEY`. The
 *      GENERATIVE tier alone gets `tools: [{ type: "web_search" }]` so asks
 *      that need outside information stay grounded; CREATIVE and LOOKUP get
 *      no tools. Auth is metered API billing — never the Claude Code CLI /
 *      `CLAUDE_CODE_OAUTH_TOKEN` subscription path.
 *   4. Append a deterministic note for any failed/excess video links, then
 *      write the answer back to the TrendAskQuery row, status `done`. On any
 *      failure, status `failed` with a user-friendly message.
 *
 * Runs on the Railway worker via a side-effect import from worker/index.ts.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { inspirationAskQueue, type InspirationAskJobData } from "@/lib/queue";
import {
  buildAskSystemPrompt,
  buildAskUserPrompt,
  classifyAskModelTier,
  ASK_EMPTY_CORPUS_NOTE,
  type AskModelTier,
} from "@/lib/inspiration/ask";
import {
  resolveUserVideoLinks,
  formatUserVideoBlock,
  buildLinkNote,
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

/** Hard timeout for LOOKUP / CREATIVE — no web round-trips. */
const LLM_TIMEOUT_MS = 3 * 60 * 1000;
/**
 * Hard timeout for GENERATIVE — longer because web_search may round-trip,
 * but still hard-bounded so a wedged call can never hold the queue.
 */
const LLM_TIMEOUT_WEB_MS = 5 * 60 * 1000;

/** Friendly message persisted when the answer cannot be produced. */
const FAILED_ANSWER =
  "The research assistant ran into a problem answering this question. Please try again.";

/**
 * Cheap OpenAI model for every Ask tier (owner: "choose a cheap non claude
 * model maybe gpt"). Tiers differ only in the web_search tool grant — not
 * the model id.
 */
const ASK_MODEL = "gpt-4o-mini";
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

/**
 * Call OpenAI Responses API to answer the RAG prompt. GENERATIVE gets the
 * hosted `web_search` tool; CREATIVE and LOOKUP get none. Resolves with the
 * trimmed answer text.
 *
 * @throws when OPENAI_API_KEY is missing, on HTTP/network failure, timeout,
 * empty answer, or a rate-limit signal.
 */
async function runAskLlm(
  systemPrompt: string,
  userPrompt: string,
  tier: AskModelTier,
  /**
   * The Max user who asked — cost-dashboard attribution. Undefined falls
   * back to a system key rather than inventing a user.
   */
  userId?: string,
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured — cannot answer Ask");
  }

  const timeoutMs = tier === "generative" ? LLM_TIMEOUT_WEB_MS : LLM_TIMEOUT_MS;
  const body: Record<string, unknown> = {
    model: ASK_MODEL,
    instructions: systemPrompt,
    input: userPrompt,
  };
  if (tier === "generative") {
    // Web access for the generative tier only — freshness/current-events/
    // research asks (classifyAskModelTier), or an empty corpus.
    body.tools = [{ type: "web_search" }];
  }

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
    quantity:
      promptTokens ??
      Math.ceil((systemPrompt.length + userPrompt.length) / 4),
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

  let answer = extractOutputText(json);
  if (!answer) {
    throw new Error("OpenAI Ask returned an empty answer");
  }
  if (answer.length > MAX_ANSWER_CHARS) {
    answer = answer.slice(0, MAX_ANSWER_CHARS);
  }
  return answer;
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
            return resolveUserVideoLinks(linkUrls);
          })()
        : { items: [], failures: [] };

    const userVideoBlocks = videoResolution.items.map((item, i) =>
      formatUserVideoBlock(item, i + 1),
    );

    // Model routing — cheap heuristic classification, no extra LLM call.
    // See lib/inspiration/ask.ts#classifyAskModelTier. All tiers use
    // gpt-4o-mini; only generative gets web_search.
    const modelTier = classifyAskModelTier(question, {
      hasVideoLinks: linkUrls.length > 0,
      emptyCorpus: Boolean(corpusEmpty),
    });
    console.log(
      `[inspiration-ask] query ${askQueryId} routed to ${modelTier} tier (${ASK_MODEL})`,
    );

    const systemPrompt = buildAskSystemPrompt(modelTier);
    // corpusEmpty (route: zero corpus hits AND no pasted link) threads the
    // empty-corpus note into the prompt — see ASK_EMPTY_CORPUS_NOTE's doc.
    const userPrompt = buildAskUserPrompt(
      question,
      context.videoBlocks,
      userVideoBlocks,
      corpusEmpty ? ASK_EMPTY_CORPUS_NOTE : undefined,
    );

    let answer = await runAskLlm(
      systemPrompt,
      userPrompt,
      modelTier,
      row.userId,
    );

    const linkNote = buildLinkNote(
      videoResolution.failures,
      excessVideoLinkCount ?? 0,
    );
    if (linkNote) {
      answer = `${answer}\n\n${linkNote}`;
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
    lockDuration: 5 * 60 * 1000, // covers the generative timeout with slack
  },
);

attachWorkerEventAlerts(inspirationAskWorker, ALERT_SOURCES.INSPIRATION_ASK);

inspirationAskWorker.on("completed", (job) => {
  console.log(`[inspiration-ask] Job ${job.id} completed`);
});

inspirationAskWorker.on("failed", (job, err) => {
  console.error(`[inspiration-ask] Job ${job?.id} failed:`, err.message);

  // On the FINAL attempt, mark the row failed so the client stops polling.
  const askQueryId = job?.data?.askQueryId;
  const isFinalAttempt =
    job != null && job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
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

console.log("[inspiration-ask] Ready — listening for inspiration-ask jobs");

export { inspirationAskWorker, inspirationAskQueue };

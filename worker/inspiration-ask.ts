/**
 * Inspiration Ask worker — Inspiration Creators v2, layer 5.
 *
 * The Claude Code CLI cannot run inside a Vercel serverless function, so the
 * Ask RAG chat is answered here, on the Railway worker. Each job carries the
 * user's question plus the pgvector-retrieved grounding context (top-K trend
 * videos) that the API route already gathered.
 *
 * Flow:
 *   1. Build the RAG prompt (system + retrieved videos + question).
 *   2. Shell out to `claude -p` headlessly — subscription auth via
 *      CLAUDE_CODE_OAUTH_TOKEN, NOT ANTHROPIC_API_KEY (no metered API spend).
 *      Mirrors how worker/portfolio.ts invokes the CLI.
 *   3. Write the grounded answer back to the TrendAskQuery row, status `done`.
 *      On any failure, status `failed` with a user-friendly message.
 *
 * Runs on the Railway worker via a side-effect import from worker/index.ts.
 */
import { execSync, spawnSync } from "child_process";
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { inspirationAskQueue, type InspirationAskJobData } from "@/lib/queue";
import { buildAskSystemPrompt, buildAskUserPrompt } from "@/lib/inspiration/ask";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import { buildClaudeChildEnv } from "@/lib/claude/child-env";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";


/** Hard timeout for one Claude CLI run — a grounded RAG answer is quick. */
const CLI_TIMEOUT_MS = 3 * 60 * 1000;
/** Friendly message persisted when the answer cannot be produced. */
const FAILED_ANSWER =
  "The research assistant ran into a problem answering this question. Please try again.";

/**
 * Disabled by owner 2026-07-11: the Claude CLI weekly subscription quota is
 * exhausted in prod (`worker/inspiration-ask: Claude CLI failed (1): You've
 * hit your weekly limit · resets Jul 8`, seen ×10 in the logs) and will keep
 * recurring on every job until the quota/billing story is sorted. Gates BOTH
 * the CLI self-install at boot (`ensureClaudeCli`) and the per-job Claude
 * invocation below. The BullMQ Worker itself stays registered so jobs still
 * drain off the "inspiration-ask" queue (marked completed, not failed/
 * retried) instead of piling up unprocessed in Redis. Nothing else in the
 * inspiration channel (scraping, trend ingest, transcription) is touched by
 * this flag. Flip back to `false` once the CLI quota/billing story is
 * resolved — the rest of the pipeline below is untouched and ready to go.
 */
const INSPIRATION_ASK_DISABLED = true;

/** Ensure the `claude` CLI is on PATH — best-effort install if missing. */
function ensureClaudeCli(): void {
  try {
    execSync("which claude", { stdio: "ignore" });
    console.log("[inspiration-ask] claude CLI found");
  } catch {
    console.log("[inspiration-ask] Installing @anthropic-ai/claude-code...");
    try {
      execSync("npm install -g @anthropic-ai/claude-code", { stdio: "inherit" });
      console.log("[inspiration-ask] claude CLI installed ✓");
    } catch (e) {
      console.warn("[inspiration-ask] Failed to install claude CLI:", e);
    }
  }
}

/** Detect a Claude-CLI rate-limit signal in its output. */
function isRateLimited(output: string): boolean {
  return /rate.?limit|429|usage limit|too many requests/i.test(output);
}

/**
 * Run the Claude Code CLI headlessly to answer the RAG prompt. Auth comes from
 * CLAUDE_CODE_OAUTH_TOKEN (subscription) inherited from the worker env — the
 * metered ANTHROPIC_API_KEY is explicitly stripped so the run never bills the
 * API. Returns the trimmed answer text.
 *
 * @throws on a non-zero exit, an empty answer, or a rate-limit signal.
 */
function runClaude(systemPrompt: string, userPrompt: string): string {
  // Force subscription auth: DELETE `ANTHROPIC_API_KEY` from the child env
  // so the SDK falls through to `CLAUDE_CODE_OAUTH_TOKEN`. (The similarly
  // worded `"Resolved credential object is not valid"` AWS SDK error is
  // unrelated and originates in lib/storage.ts when AWS_* env vars are
  // missing — see lib/claude/child-env.ts for context.)
  const cli = spawnSync(
    "claude",
    ["-p", userPrompt, "--append-system-prompt", systemPrompt],
    {
      timeout: CLI_TIMEOUT_MS,
      encoding: "utf8",
      env: buildClaudeChildEnv(process.env, false),
      maxBuffer: 16 * 1024 * 1024,
    },
  );

  const stdout = (cli.stdout ?? "").trim();
  const combined = `${cli.stdout ?? ""}\n${cli.stderr ?? ""}`;

  if (cli.error || cli.status !== 0) {
    if (isRateLimited(combined)) {
      throw new Error("Claude CLI rate-limited — job will back off and retry");
    }
    throw new Error(
      `Claude CLI failed (${cli.status}): ${combined.slice(-1000)}`,
    );
  }

  if (!stdout) {
    throw new Error("Claude CLI returned an empty answer");
  }
  return stdout;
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
        "[inspiration-ask] disabled by owner 2026-07-11 (Claude CLI quota)",
      );
      return;
    }

    const { askQueryId, question, context } = job.data;
    console.log(`[inspiration-ask] answering query ${askQueryId}`);

    // Guard: the row must still exist (the user could have been deleted).
    const row = await prisma.trendAskQuery.findUnique({
      where: { id: askQueryId },
      select: { id: true, status: true },
    });
    if (!row) {
      console.log(`[inspiration-ask] query ${askQueryId} not found — skipping`);
      return;
    }
    if (row.status === "done") {
      console.log(`[inspiration-ask] query ${askQueryId} already done — skipping`);
      return;
    }

    const systemPrompt = buildAskSystemPrompt();
    const userPrompt = buildAskUserPrompt(question, context.videoBlocks);

    const answer = runClaude(systemPrompt, userPrompt);

    await prisma.trendAskQuery.update({
      where: { id: askQueryId },
      data: { answer, status: "done" },
    });
    console.log(`[inspiration-ask] query ${askQueryId} answered ✓`);
  },
  ),
  {
    connection: getRedisConnection(),
    concurrency: 1, // serial — one CLI run at a time keeps quota pressure low
    lockDuration: 5 * 60 * 1000, // covers the CLI timeout with slack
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

if (!INSPIRATION_ASK_DISABLED) {
  ensureClaudeCli();
}

console.log("[inspiration-ask] Ready — listening for inspiration-ask jobs");

export { inspirationAskWorker, inspirationAskQueue };

/**
 * Inspiration Ask worker — Inspiration Creators v2, layer 5.
 *
 * The Claude Code CLI cannot run inside a Vercel serverless function, so the
 * Ask RAG chat is answered here, on the Railway worker. Each job carries the
 * user's question, the pgvector-retrieved grounding context (top-K trend
 * videos/creators/formats) the API route already gathered, and any pasted
 * TikTok/Instagram/YouTube video links detected in the question.
 *
 * Flow:
 *   1. Resolve + transcribe any user-provided video links (needs yt-dlp —
 *      MUST run here, never in the Vercel route; see
 *      lib/inspiration/ask-links.ts). Per-link failures are collected, never
 *      fatal to the ask.
 *   2. Build the RAG prompt (system + retrieved corpus + provided videos +
 *      question), and classify the question's model tier — generative
 *      (Sonnet 5) vs. lookup (Haiku 4.5) — with no extra LLM call.
 *   3. Shell out to `claude -p` headlessly with that model pinned. Auth: the
 *      subscription token (CLAUDE_CODE_OAUTH_TOKEN) by default, or a metered
 *      ANTHROPIC_API_KEY isolated to just this invocation when
 *      RESEARCH_AGENT_ANTHROPIC_API_KEY is configured — see
 *      lib/claude/child-env.ts#buildInspirationAskChildEnv. Every other
 *      spawned `claude` process (worker/portfolio.ts, etc.) is unaffected.
 *
 *      SECURITY (2026-07-24 — reproduced blocker, see `runClaude`): the
 *      `userPrompt` is end-user free text, so this spawn is a live
 *      prompt-injection surface. `--tools` (NOT `--allowedTools`, which is
 *      only an auto-approve list and does not restrict what's reachable) is
 *      the actual availability allowlist — empirically verified against the
 *      pinned CLI version (see `CLAUDE_CLI_VERSION` below) to deny every
 *      unlisted tool. Combined with `--strict-mcp-config` (excludes any
 *      globally-configured MCP tools), `--permission-mode dontAsk` (defense
 *      in depth), and a dedicated empty scratch cwd (never the worker
 *      checkout — see `runClaude`).
 *   4. Append a deterministic note for any failed/excess video links, then
 *      write the answer back to the TrendAskQuery row, status `done`. On any
 *      failure, status `failed` with a user-friendly message.
 *
 * Runs on the Railway worker via a side-effect import from worker/index.ts.
 */
import {
  execSync,
  spawnSync,
  type SpawnSyncReturns,
} from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { inspirationAskQueue, type InspirationAskJobData } from "@/lib/queue";
import {
  buildAskSystemPrompt,
  buildAskUserPrompt,
  classifyAskModelTier,
  ASK_EMPTY_CORPUS_NOTE,
} from "@/lib/inspiration/ask";
import {
  resolveUserVideoLinks,
  formatUserVideoBlock,
  buildLinkNote,
} from "@/lib/inspiration/ask-links";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import { buildInspirationAskChildEnv } from "@/lib/claude/child-env";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { INSPIRATION_ASK_DISABLED } from "@/lib/feature-flags";


/** Hard timeout for one LOOKUP-tier Claude CLI run — a grounded RAG answer is quick. */
const CLI_TIMEOUT_MS = 3 * 60 * 1000;
/**
 * Hard timeout for one GENERATIVE-tier run — longer than lookup because this
 * tier may make WebSearch/WebFetch round-trips before answering, but still
 * hard-bounded so a wedged CLI can never hold the queue.
 */
const CLI_TIMEOUT_WEB_MS = 5 * 60 * 1000;
/**
 * Web tools granted to the GENERATIVE tier only (owner: "you should have
 * access to outside information"). Passed to BOTH `--tools` (the actual
 * built-in-tool AVAILABILITY allowlist — anything not named here is not
 * reachable at all, regardless of permission prompts) and `--allowedTools`
 * (pre-approves these two specific calls so the headless run doesn't stall
 * waiting on a permission prompt that can never be answered in `-p` mode).
 * One comma-separated value for each — the CLI accepts comma- or
 * space-separated tool names; a single argv entry keeps the spawn args
 * unambiguous. The LOOKUP tier passes `--tools ""` instead (see `runClaude`):
 * zero built-in tools available, full stop.
 *
 * (2026-07-24 fix: `--allowedTools` alone, the pre-fix behavior, is ONLY an
 * auto-approve list — it does not restrict what the CLI can reach; unlisted
 * tools stay accessible via the default permission flow. Empirically
 * reproduced against the pinned CLI below: `--allowedTools` alone let a
 * headless run execute an arbitrary Bash command and read an arbitrary file.
 * `--tools` is the mechanism that actually restricts availability.)
 */
const ASK_WEB_ALLOWED_TOOLS = "WebSearch,WebFetch";
/**
 * Exact `@anthropic-ai/claude-code` version this permission-restriction
 * scheme (`--tools` + `--strict-mcp-config` + `--permission-mode dontAsk` +
 * scratch cwd, see `runClaude`) was empirically verified against — both
 * tiers' exact flag sets were run in a scratch dir with a harness prompt
 * asking the CLI to run a Bash command and read a planted file, confirming
 * neither executed (2026-07-24). Pinned (not "latest") so a future CLI
 * upgrade can't silently change permission-flag semantics under this code —
 * bumping this version requires re-running that same empirical check.
 */
const CLAUDE_CLI_VERSION = "2.1.218";
/** Friendly message persisted when the answer cannot be produced. */
const FAILED_ANSWER =
  "The research assistant ran into a problem answering this question. Please try again.";

/**
 * Pin the generation model explicitly per ask (2026-07-23, owner directive) —
 * mirrors worker/portfolio.ts's own `--model` pin
 * (lib/portfolio/cli-runtime.ts). Without `--model` the headless CLI resolves
 * whatever its own default is, which can silently drift across CLI upgrades.
 *
 * Two-tier routing (owner: "I want thinking capabilities like adapting
 * formats to different niches, writing hooks and adapting scripts" — a flat
 * Haiku pin under-powers that). `classifyAskModelTier`
 * (lib/inspiration/ask.ts) cheaply classifies each question — no extra LLM
 * call — and this maps the classification to a model id:
 *   - GENERATIVE → Sonnet 5 — real reasoning/creative-writing quality for
 *     adapt/rewrite/write/hook/script asks (and any ask with a user-provided
 *     video link).
 *   - LOOKUP     → Haiku 4.5 — cheap (~1¢/ask), no reasoning depth needed for
 *     a simple "show/find/what's trending/stats" retrieval.
 * Both route through the SAME per-invocation metered-API env isolation (see
 * buildInspirationAskChildEnv) — only the model id differs between tiers.
 *
 * Model ids are pinned deliberately: Sonnet 5 for the generative tier,
 * Haiku 4.5 for lookup. Do not change without an explicit owner decision.
 */
const ASK_MODEL_GENERATIVE = "claude-sonnet-5";
const ASK_MODEL_LOOKUP = "claude-haiku-4-5-20251001";

/** Resolve `classifyAskModelTier`'s tag to the actual model id to pin. */
function resolveAskModel(tier: ReturnType<typeof classifyAskModelTier>): string {
  return tier === "lookup" ? ASK_MODEL_LOOKUP : ASK_MODEL_GENERATIVE;
}

// INSPIRATION_ASK_DISABLED (imported above from lib/feature-flags.ts, the
// shared owner-decision kill switch — see that file for the full rationale)
// gates BOTH the CLI self-install at boot (`ensureClaudeCli`) and the
// per-job Claude invocation below. The BullMQ Worker itself stays registered
// so jobs still drain off the "inspiration-ask" queue (marked completed, not
// failed/retried) instead of piling up unprocessed in Redis — this is the
// second guard behind the API route's 503 (POST /api/inspiration/ask), in
// case a job was already queued before the flag flipped on. Nothing else in
// the inspiration channel (scraping, trend ingest, transcription) is
// touched by this flag.

/**
 * Install the pinned `@anthropic-ai/claude-code` version. Shared by both
 * `ensureClaudeCli` branches that need it — the missing-CLI case and the
 * found-but-wrong-version case (2026-07-24 security review finding, see
 * `ensureClaudeCli`) — so the install command string lives in exactly one
 * place instead of being duplicated across branches.
 */
function installPinnedClaudeCli(): void {
  console.log(
    `[inspiration-ask] Installing @anthropic-ai/claude-code@${CLAUDE_CLI_VERSION}...`,
  );
  try {
    execSync(`npm install -g @anthropic-ai/claude-code@${CLAUDE_CLI_VERSION}`, {
      stdio: "inherit",
    });
    console.log("[inspiration-ask] claude CLI installed ✓");
  } catch (e) {
    console.warn("[inspiration-ask] Failed to install claude CLI:", e);
  }
}

/**
 * Ensure the `claude` CLI is on PATH — best-effort install if missing — AND
 * is exactly `CLAUDE_CLI_VERSION`, reinstalling the pinned
 * version otherwise. Pinned (not "latest"): the permission-restriction
 * scheme in `runClaude` was empirically verified against this exact version;
 * an unpinned install could silently pick up a later CLI whose `--tools` /
 * `--permission-mode` semantics changed. Bumping this requires re-verifying.
 *
 * (2026-07-24 security review finding: a claude binary can already be
 * present for reasons other than this function's own install — a future
 * base-image bake-in, a persistent volume, or any co-located process
 * installing its own copy — and there is no guarantee it's the pinned
 * version. The pre-fix behavior only checked "is `claude` on PATH at all"
 * and trusted whatever version that was. Now the found binary's own
 * `claude --version` is checked against `CLAUDE_CLI_VERSION`; anything other
 * than an exact match — a different version, or a version-check command
 * that itself throws or prints something unparseable — fails toward the
 * pin: reinstall the exact verified version rather than trust the unknown
 * binary.)
 */
function ensureClaudeCli(): void {
  try {
    execSync("which claude", { stdio: "ignore" });
  } catch {
    installPinnedClaudeCli();
    return;
  }

  let versionOutput: string;
  try {
    versionOutput = execSync("claude --version", { encoding: "utf8" }).toString();
  } catch (e) {
    console.warn(
      `[inspiration-ask] claude --version check failed (pinned ${CLAUDE_CLI_VERSION}) — reinstalling pinned version:`,
      e,
    );
    installPinnedClaudeCli();
    return;
  }

  const match = versionOutput.match(/(\d+\.\d+\.\d+)/);
  const foundVersion = match ? match[1] : null;
  if (foundVersion === CLAUDE_CLI_VERSION) {
    console.log("[inspiration-ask] claude CLI found");
    return;
  }

  console.warn(
    `[inspiration-ask] claude CLI version mismatch — found ${
      foundVersion ?? `unparseable output: ${JSON.stringify(versionOutput.trim())}`
    }, pinned ${CLAUDE_CLI_VERSION} — reinstalling pinned version`,
  );
  installPinnedClaudeCli();
}

/** Detect a Claude-CLI rate-limit signal in its output. */
function isRateLimited(output: string): boolean {
  return /rate.?limit|429|usage limit|too many requests/i.test(output);
}

/**
 * Run the Claude Code CLI headlessly to answer the RAG prompt with the given
 * `model` id pinned explicitly (see `resolveAskModel` for the generative/
 * lookup routing that picks it). Returns the trimmed answer text.
 *
 * Tool lockdown (2026-07-24 fix — reproduced blocker: `--allowedTools` alone
 * is only an auto-approve list, NOT a restriction; unlisted tools stayed
 * reachable via the CLI's default permission flow, and `userPrompt` is
 * end-user free text — a live prompt-injection surface):
 *   - `--tools` is the actual built-in-tool AVAILABILITY allowlist, verified
 *     empirically against `CLAUDE_CLI_VERSION` to deny every unlisted tool
 *     outright (the model can't even attempt the call). LOOKUP tier gets
 *     `--tools ""` — zero built-in tools. GENERATIVE tier gets
 *     `--tools ${ASK_WEB_ALLOWED_TOOLS}` (WebSearch + WebFetch only), plus
 *     `--allowedTools` with the same value so the two auto-approve (a
 *     headless `-p` run can never answer an interactive permission prompt —
 *     without this it would stall or fail, not "deny").
 *   - `--strict-mcp-config` (no `--mcp-config` passed) excludes every
 *     globally/project-configured MCP server too — `--tools` only governs
 *     BUILT-IN tools, so this closes the separate MCP surface.
 *   - `--permission-mode dontAsk` denies anything not in `--allowedTools`
 *     outright (defense in depth on top of `--tools`, in case of a future
 *     CLI regression in the tool-availability restriction itself).
 *   - Spawned in a dedicated empty scratch directory (`mkdtempSync`), never
 *     the worker checkout — so even a permission-engine regression exposes
 *     an empty directory instead of the app's real source tree. Removed in
 *     a `finally` regardless of outcome.
 *
 * The GENERATIVE tier additionally gets the longer `CLI_TIMEOUT_WEB_MS`
 * budget (WebSearch/WebFetch round-trips); the lookup tier uses the shorter
 * `CLI_TIMEOUT_MS`.
 *
 * @throws on a non-zero exit, an empty answer, or a rate-limit signal.
 */
function runClaude(
  systemPrompt: string,
  userPrompt: string,
  model: string,
  tier: ReturnType<typeof classifyAskModelTier>,
): string {
  // Auth: RESEARCH_AGENT_ANTHROPIC_API_KEY, when configured, moves ONLY this
  // invocation to metered API billing (isolated per-call env — process.env
  // itself is never touched, so portfolio generation and every other spawned
  // `claude` process keep using the subscription OAuth token exactly as
  // before). Unset → unchanged subscription-auth fallback. See
  // lib/claude/child-env.ts#buildInspirationAskChildEnv. (The similarly
  // worded `"Resolved credential object is not valid"` AWS SDK error is
  // unrelated and originates in lib/storage.ts when AWS_* env vars are
  // missing.)
  const args = [
    "-p",
    userPrompt,
    "--append-system-prompt",
    systemPrompt,
    "--model",
    model,
    "--strict-mcp-config",
    "--permission-mode",
    "dontAsk",
  ];
  if (tier === "generative") {
    // Web access for the generative tier only (owner: "you should have
    // access to outside information"). `--tools` makes exactly these two
    // built-in tools reachable; `--allowedTools` auto-approves them so the
    // headless run doesn't stall on an unanswerable permission prompt.
    args.push(
      "--tools",
      ASK_WEB_ALLOWED_TOOLS,
      "--allowedTools",
      ASK_WEB_ALLOWED_TOOLS,
    );
  } else {
    // Lookup tier: zero built-in tools, full stop. `""` is the CLI's
    // documented "disable all tools" value for `--tools` — distinct from
    // omitting the flag, which would fall back to the CLI's own default set.
    args.push("--tools", "");
  }

  // Defense in depth: never spawn in the worker's real checkout (full app
  // source). Even if the tool-availability restriction above regressed, the
  // child would see only this empty directory.
  const scratchDir = mkdtempSync(join(tmpdir(), "ask-"));
  // Explicit `SpawnSyncReturns<string>` (not the bare `ReturnType<typeof
  // spawnSync>`, which resolves to the ambiguous overload and loses the
  // `encoding: "utf8"` string-vs-Buffer narrowing) — matches the `stdout`/
  // `stderr` string usage below.
  let cli: SpawnSyncReturns<string>;
  try {
    cli = spawnSync("claude", args, {
      cwd: scratchDir,
      timeout: tier === "generative" ? CLI_TIMEOUT_WEB_MS : CLI_TIMEOUT_MS,
      encoding: "utf8",
      env: buildInspirationAskChildEnv(process.env),
      maxBuffer: 16 * 1024 * 1024,
    });
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }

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

    // Model routing (owner: "I want thinking capabilities like adapting
    // formats to different niches, writing hooks and adapting scripts") —
    // cheap heuristic classification, no extra LLM call. See
    // lib/inspiration/ask.ts#classifyAskModelTier. Classified BEFORE the
    // system prompt is built: each tier has its own prompt (the generative
    // one adds web-access + markdown + deliverable rules).
    const modelTier = classifyAskModelTier(question, {
      hasVideoLinks: linkUrls.length > 0,
      emptyCorpus: Boolean(corpusEmpty),
    });
    const model = resolveAskModel(modelTier);
    console.log(
      `[inspiration-ask] query ${askQueryId} routed to ${modelTier} tier (${model})`,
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

    let answer = runClaude(systemPrompt, userPrompt, model, modelTier);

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

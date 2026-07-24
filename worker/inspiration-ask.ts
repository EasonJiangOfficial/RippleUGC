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
 *      (Sonnet 5 + web tools), creative (Sonnet 5, no web tools), or lookup
 *      (Haiku 4.5, no tools) — with no extra LLM call. See
 *      lib/inspiration/ask.ts#classifyAskModelTier for the routing rules
 *      (2026-07-24 ask-latency fix: only an explicit freshness/current-events/
 *      research signal routes generative now — routine creative-writing asks
 *      route creative, keeping the reasoning quality without the web
 *      round-trip that was regressing Ask latency).
 *   3. Shell out to `claude -p` headlessly (async `spawn`, not `spawnSync` —
 *      see `runClaude`'s docstring: this queue shares its worker process with
 *      scrape/enrich, so a synchronous CLI call blocked the whole process,
 *      not just this queue) with that model pinned. Auth: the subscription
 *      token (CLAUDE_CODE_OAUTH_TOKEN) by default, or a metered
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
import { execSync, spawn } from "child_process";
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


/** Hard timeout for one LOOKUP- or CREATIVE-tier Claude CLI run — neither uses web tools, so a grounded RAG answer is quick. */
const CLI_TIMEOUT_MS = 3 * 60 * 1000;
/**
 * Hard timeout for one GENERATIVE-tier run — longer than lookup/creative
 * because this is the only tier that may make WebSearch/WebFetch round-trips
 * before answering, but still hard-bounded so a wedged CLI can never hold the
 * queue.
 */
const CLI_TIMEOUT_WEB_MS = 5 * 60 * 1000;
/**
 * Web tools granted to the GENERATIVE tier only (owner: "you should have
 * access to outside information" — narrowed 2026-07-24, see
 * lib/inspiration/ask.ts#classifyAskModelTier, to only the asks that
 * genuinely need it: a freshness/current-events/research signal, or an empty
 * corpus). Passed to BOTH `--tools` (the actual built-in-tool AVAILABILITY
 * allowlist — anything not named here is not reachable at all, regardless of
 * permission prompts) and `--allowedTools` (pre-approves these two specific
 * calls so the headless run doesn't stall waiting on a permission prompt that
 * can never be answered in `-p` mode). One comma-separated value for each —
 * the CLI accepts comma- or space-separated tool names; a single argv entry
 * keeps the spawn args unambiguous. The LOOKUP and CREATIVE tiers pass
 * `--tools ""` instead (see `runClaude`): zero built-in tools available, full
 * stop — CREATIVE gets Sonnet-quality reasoning/writing but no web
 * round-trip, which is exactly the split this fix introduced (2026-07-24
 * ask-latency fix: routine creative asks no longer pay for a web search they
 * never needed).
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
 * Three-tier routing (owner: "I want thinking capabilities like adapting
 * formats to different niches, writing hooks and adapting scripts" — a flat
 * Haiku pin under-powers that; revised 2026-07-24 to split "needs Sonnet
 * quality" from "needs the web", see lib/inspiration/ask.ts#AskModelTier's
 * docstring for why). `classifyAskModelTier` (lib/inspiration/ask.ts) cheaply
 * classifies each question — no extra LLM call — and this maps the
 * classification to a model id:
 *   - GENERATIVE → Sonnet 5, WITH web tools (see `ASK_WEB_ALLOWED_TOOLS`) —
 *     only when the question carries an explicit freshness/current-events/
 *     research signal, or the corpus came back empty.
 *   - CREATIVE   → Sonnet 5, NO web tools — real reasoning/creative-writing
 *     quality for adapt/rewrite/write/hook/script asks (and any ask with a
 *     user-provided video link) that don't also need the web.
 *   - LOOKUP     → Haiku 4.5, no tools — cheap (~1¢/ask), no reasoning depth
 *     needed for a simple "show/find/what's trending/stats" retrieval.
 * All three route through the SAME per-invocation metered-API env isolation
 * (see buildInspirationAskChildEnv) — only the model id differs.
 *
 * Model ids are pinned deliberately: Sonnet 5 for the generative and creative
 * tiers, Haiku 4.5 for lookup. Do not change without an explicit owner
 * decision.
 */
const ASK_MODEL_GENERATIVE = "claude-sonnet-5";
const ASK_MODEL_LOOKUP = "claude-haiku-4-5-20251001";

/**
 * Resolve `classifyAskModelTier`'s tag to the actual model id to pin.
 * "creative" falls through to the same Sonnet 5 id as "generative" — the two
 * tiers differ only in the tool grant (`runClaude`), never the model.
 */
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
 * Max stdout retained from one CLI run — matches the old `spawnSync`
 * invocation's `maxBuffer: 16 * 1024 * 1024`. Unlike worker/portfolio.ts's
 * `runInStream`/`runClaudeCli` (which only need a 64 KB diagnostic *tail*
 * because the actual output lands on disk in `./out`), the CLI's stdout HERE
 * *is* the answer returned to the end user — so the full text up to this cap
 * must be retained, not just a tail.
 */
const MAX_STDOUT_BYTES = 16 * 1024 * 1024;
/** Stderr is diagnostics-only (never returned to the user) — capped like portfolio.ts's `tail`. */
const MAX_STDERR_TAIL_BYTES = 64 * 1024;

/**
 * Kill an entire process group on timeout — a local duplicate of
 * worker/portfolio.ts's `killTree` (not imported: that helper isn't exported,
 * and reaching into another worker entry file's internals for a 10-line
 * helper isn't a boundary worth crossing here). Same rationale: `spawn` below
 * is called with `detached: true`, which promotes the child to a process
 * group leader, so `process.kill(-pid)` reaches the `claude` CLI's own
 * subprocesses too (POSIX semantics), not just the immediate child.
 */
function killClaudeTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    // Negative pid → signal the whole process group on POSIX.
    process.kill(-pid, "SIGKILL");
  } catch {
    // Fallback — at least try the immediate child.
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* nothing more we can do */
    }
  }
}

/**
 * Run the Claude Code CLI headlessly to answer the RAG prompt with the given
 * `model` id pinned explicitly (see `resolveAskModel` for the generative/
 * creative/lookup routing that picks it). Resolves with the trimmed answer
 * text.
 *
 * ASYNC `spawn`, not `spawnSync` (2026-07-24 ask-latency fix — PR #1006
 * postmortem): this worker process shares its Node event loop with the
 * scrape/enrich BullMQ queues (`WORKER_ROLES=scrape,enrich`, same process).
 * The old `spawnSync` blocked that ENTIRE process — including scrape/enrich
 * job processing — for the full duration of every Claude CLI call, not just
 * this queue's own `concurrency: 1` slot. Mirrors the async
 * spawn+stream+manual-timeout+process-group-kill pattern already used by
 * worker/portfolio.ts's `runInStream`/`runClaudeCli` (see `killClaudeTree`
 * above), adapted so the full stdout is retained (see `MAX_STDOUT_BYTES`)
 * rather than only a diagnostic tail.
 *
 * Tool lockdown (2026-07-24 fix — reproduced blocker: `--allowedTools` alone
 * is only an auto-approve list, NOT a restriction; unlisted tools stayed
 * reachable via the CLI's default permission flow, and `userPrompt` is
 * end-user free text — a live prompt-injection surface):
 *   - `--tools` is the actual built-in-tool AVAILABILITY allowlist, verified
 *     empirically against `CLAUDE_CLI_VERSION` to deny every unlisted tool
 *     outright (the model can't even attempt the call). LOOKUP and CREATIVE
 *     tiers get `--tools ""` — zero built-in tools. GENERATIVE tier gets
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
 *     an empty directory instead of the app's real source tree. Removed
 *     exactly once, whichever way the run settles (resolve, reject, spawn
 *     error, or timeout) — see the `finish()` guard below.
 *
 * The GENERATIVE tier additionally gets the longer `CLI_TIMEOUT_WEB_MS`
 * budget (WebSearch/WebFetch round-trips); LOOKUP and CREATIVE use the
 * shorter `CLI_TIMEOUT_MS` — same tier→budget mapping as before this fix,
 * only the mechanism (manual `setTimeout` + process-group kill, vs.
 * `spawnSync`'s built-in `timeout` option) changed.
 *
 * @throws on a spawn error, a timeout, a non-zero exit, an empty answer, or a
 * rate-limit signal.
 */
function runClaude(
  systemPrompt: string,
  userPrompt: string,
  model: string,
  tier: ReturnType<typeof classifyAskModelTier>,
): Promise<string> {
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
    // Web access for the generative tier only — the only tier that gets a
    // freshness/current-events/research signal (classifyAskModelTier).
    // `--tools` makes exactly these two built-in tools reachable;
    // `--allowedTools` auto-approves them so the headless run doesn't stall
    // on an unanswerable permission prompt.
    args.push(
      "--tools",
      ASK_WEB_ALLOWED_TOOLS,
      "--allowedTools",
      ASK_WEB_ALLOWED_TOOLS,
    );
  } else {
    // Lookup and creative tiers: zero built-in tools, full stop. `""` is the
    // CLI's documented "disable all tools" value for `--tools` — distinct
    // from omitting the flag, which would fall back to the CLI's own default
    // set.
    args.push("--tools", "");
  }

  // Defense in depth: never spawn in the worker's real checkout (full app
  // source). Even if the tool-availability restriction above regressed, the
  // child would see only this empty directory.
  const scratchDir = mkdtempSync(join(tmpdir(), "ask-"));
  const timeoutMs = tier === "generative" ? CLI_TIMEOUT_WEB_MS : CLI_TIMEOUT_MS;

  return new Promise<string>((resolve, reject) => {
    // Guard against the scratch dir being removed twice, or a resolve/reject
    // racing a later event on the same child (e.g. a stray 'close' after
    // 'error') — mirrors the settle-once discipline `runInStream`/
    // `runClaudeCli` get for free from their single `child.on("close", ...)`
    // path, made explicit here because this function also has a synchronous
    // spawn-throw path.
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      rmSync(scratchDir, { recursive: true, force: true });
      fn();
    };

    let stdoutBuf = "";
    let stdoutOverflowed = false;
    let stderrTail = "";

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("claude", args, {
        cwd: scratchDir,
        env: buildInspirationAskChildEnv(process.env),
        // See killClaudeTree above: detached so the timeout kill reaches the
        // CLI's own subprocesses too, not just this immediate child.
        detached: true,
      });
    } catch (err) {
      finish(() =>
        reject(
          new Error(
            `Claude CLI failed to spawn: ${(err as Error).message ?? String(err)}`,
          ),
        ),
      );
      // `child` is never assigned on this path — return before touching it.
      return;
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutOverflowed) return;
      stdoutBuf += chunk.toString("utf8");
      if (stdoutBuf.length > MAX_STDOUT_BYTES) {
        stdoutBuf = stdoutBuf.slice(0, MAX_STDOUT_BYTES);
        stdoutOverflowed = true;
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail += chunk.toString("utf8");
      if (stderrTail.length > MAX_STDERR_TAIL_BYTES) {
        stderrTail = stderrTail.slice(-MAX_STDERR_TAIL_BYTES);
      }
    });

    let timedOut = false;
    const killTimer = setTimeout(() => {
      timedOut = true;
      killClaudeTree(child.pid);
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(killTimer);
      finish(() =>
        reject(new Error(`Claude CLI failed to spawn: ${err.message}`)),
      );
    });

    child.on("close", (code) => {
      clearTimeout(killTimer);
      const stdout = stdoutBuf.trim();
      const combined = `${stdoutBuf}\n${stderrTail}`;

      if (timedOut) {
        finish(() =>
          reject(new Error(`Claude CLI timed out after ${timeoutMs}ms`)),
        );
        return;
      }
      if (code !== 0) {
        finish(() => {
          if (isRateLimited(combined)) {
            reject(
              new Error("Claude CLI rate-limited — job will back off and retry"),
            );
            return;
          }
          reject(new Error(`Claude CLI failed (${code}): ${combined.slice(-1000)}`));
        });
        return;
      }
      if (!stdout) {
        finish(() => reject(new Error("Claude CLI returned an empty answer")));
        return;
      }
      finish(() => resolve(stdout));
    });
  });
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
    // lib/inspiration/ask.ts#classifyAskModelTier (2026-07-24 ask-latency
    // fix: three tiers now, not two — generative only fires on an explicit
    // freshness/current-events/research signal or an empty corpus; routine
    // creative asks route to the tool-less "creative" tier instead of
    // launching a real web search). Classified BEFORE the system prompt is
    // built: each tier has its own prompt (only the generative one adds
    // web-access rules; creative and generative share the same reasoning +
    // deliverables guidance — see ASK_REASONING_AND_DELIVERABLES).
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

    let answer = await runClaude(systemPrompt, userPrompt, model, modelTier);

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

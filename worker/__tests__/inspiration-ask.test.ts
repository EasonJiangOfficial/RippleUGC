/**
 * Tests for worker/inspiration-ask.ts — owner-directed disable, 2026-07-11.
 *
 * The Claude CLI weekly subscription quota is exhausted in prod (recurring
 * `Claude CLI failed (1): You've hit your weekly limit` ×10 in logs), so the
 * "ask agent" job processor is gated off via `INSPIRATION_ASK_DISABLED` in
 * worker/inspiration-ask.ts. This suite proves the disabled behavior:
 *   - The BullMQ Worker is still registered (queue hygiene — jobs still
 *     drain/complete instead of piling up unprocessed in Redis).
 *   - The job processor, when invoked, logs the disabled message and returns
 *     WITHOUT touching Prisma or spawning the Claude CLI.
 *   - `ensureClaudeCli` (the CLI self-install at boot) is also skipped.
 *
 * Mocking follows the pattern in popular-creator-metric-refresh.test.ts: stub
 * bullmq/redis-connection/alerts so importing the worker module doesn't try
 * to connect to anything, and capture the processor function passed to
 * `new Worker(...)` so it can be invoked directly in the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync } from "fs";
import { tmpdir } from "os";

// The disable flag now lives in lib/feature-flags.ts (shared with
// app/api/inspiration/ask/route.ts, which must NOT import worker code — see
// app/api/inspiration/ask/__tests__/route.test.ts for the route-side half of
// this same flag's coverage). Mocked here (mutable) so this suite controls
// it directly instead of depending on the real hardcoded value.
const featureFlags = vi.hoisted(() => ({ INSPIRATION_ASK_DISABLED: true }));
vi.mock("@/lib/feature-flags", () => featureFlags);

// ─── Capture the processor fn passed to `new Worker(name, processor, opts)` ─
const capturedWorkerArgs = vi.hoisted(() => ({
  name: undefined as string | undefined,
  processor: undefined as ((job: unknown) => unknown) | undefined,
}));

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(name: string, processor: (job: unknown) => unknown) {
      capturedWorkerArgs.name = name;
      capturedWorkerArgs.processor = processor;
    }
    on() {
      return this;
    }
  },
  Queue: class {
    add = vi.fn();
  },
}));

vi.mock("@/lib/redis-connection", () => ({
  getWorkerConnection: () => ({}),
  getRedisConnection: () => ({}),
}));

vi.mock("@/lib/alerts/wrappers", () => ({
  // withWorkerAlerts wraps the processor in real code — pass the inner fn
  // straight through so the capture above sees the *actual* processor.
  withWorkerAlerts: (_cfg: unknown, fn: unknown) => fn,
  attachWorkerEventAlerts: vi.fn(),
}));

vi.mock("@/lib/alerts/registry", () => ({
  ALERT_SOURCES: { INSPIRATION_ASK: "worker/inspiration-ask" },
  ALERT_CODES: { PROVIDER_RATE_LIMITED: "PROVIDER_RATE_LIMITED" },
}));

const prismaMock = vi.hoisted(() => ({
  trendAskQuery: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: { add: vi.fn() },
}));

const buildAskUserPromptMock = vi.hoisted(() => vi.fn(() => "user prompt"));
const buildAskSystemPromptMock = vi.hoisted(() =>
  vi.fn(() => "system prompt"),
);
const classifyAskModelTierMock = vi.hoisted(() =>
  vi.fn(() => "generative" as "generative" | "lookup"),
);
const askEmptyCorpusNoteMock = vi.hoisted(() => ({
  value: "MOCK_EMPTY_CORPUS_NOTE",
}));
vi.mock("@/lib/inspiration/ask", () => ({
  buildAskSystemPrompt: buildAskSystemPromptMock,
  buildAskUserPrompt: buildAskUserPromptMock,
  classifyAskModelTier: classifyAskModelTierMock,
  ASK_EMPTY_CORPUS_NOTE: askEmptyCorpusNoteMock.value,
}));

interface FakeUserVideoItem {
  url: string;
  cached: boolean;
}
interface FakeUserVideoFailure {
  url: string;
  reason: string;
}
const askLinksMock = vi.hoisted(() => ({
  resolveUserVideoLinks: vi.fn(
    async (): Promise<{
      items: FakeUserVideoItem[];
      failures: FakeUserVideoFailure[];
    }> => ({ items: [], failures: [] }),
  ),
  formatUserVideoBlock: vi.fn(
    (item: { url: string }, i: number) => `[Provided video ${i}] ${item.url}`,
  ),
  buildLinkNote: vi.fn(() => null as string | null),
}));
vi.mock("@/lib/inspiration/ask-links", () => askLinksMock);

const buildInspirationAskChildEnvMock = vi.hoisted(() =>
  vi.fn((sourceEnv: NodeJS.ProcessEnv) => ({ ...sourceEnv })),
);
vi.mock("@/lib/claude/child-env", () => ({
  buildClaudeChildEnv: vi.fn(() => ({})),
  buildInspirationAskChildEnv: buildInspirationAskChildEnvMock,
}));

// child_process — the actual Claude CLI spawn + the `ensureClaudeCli`
// self-install both go through here. Mocked so we can assert neither ever
// fires while the ask agent is disabled.
const execSyncMock = vi.hoisted(() => vi.fn());
const spawnSyncMock = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({
  execSync: execSyncMock,
  spawnSync: spawnSyncMock,
}));

describe("worker/inspiration-ask — disabled by owner (Claude CLI quota)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    featureFlags.INSPIRATION_ASK_DISABLED = true;
    // Sane default for every test that doesn't care about ensureClaudeCli's
    // own branching: CLI found, version matches the pin, so ensureClaudeCli
    // is a silent no-op (no install, no warnings) and doesn't pollute
    // unrelated tests. The dedicated "ensureClaudeCli — pinned install
    // version" describe below overrides this per-test with its own
    // mockImplementation to exercise the other branches.
    execSyncMock.mockImplementation((cmd: string) => {
      if (cmd === "claude --version") return "2.1.218\n";
      return "";
    });
  });

  it("registers the BullMQ worker (queue hygiene preserved)", async () => {
    await import("@/worker/inspiration-ask");
    expect(capturedWorkerArgs.name).toBe("inspiration-ask");
    expect(capturedWorkerArgs.processor).toBeTypeOf("function");
  });

  it("does not call ensureClaudeCli's self-install at boot", async () => {
    await import("@/worker/inspiration-ask");
    // ensureClaudeCli's only real side effect is execSync("which claude" /
    // npm install). Neither should ever run while disabled.
    expect(execSyncMock).not.toHaveBeenCalled();
  });

  it("logs the disabled message and returns without touching Prisma or spawning the Claude CLI when a job is processed", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await import("@/worker/inspiration-ask");

    const fakeJob = {
      id: "job-1",
      data: {
        askQueryId: "ask-1",
        question: "What formats are trending?",
        context: { videoBlocks: [] },
      },
    };

    const result = await capturedWorkerArgs.processor!(fakeJob);

    expect(result).toBeUndefined();
    expect(logSpy).toHaveBeenCalledWith(
      "[inspiration-ask] disabled by owner 2026-07-11 (Claude CLI quota)",
    );
    // The real ask path — DB lookup then Claude CLI spawn then DB write —
    // must never run.
    expect(prismaMock.trendAskQuery.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.trendAskQuery.update).not.toHaveBeenCalled();
    expect(spawnSyncMock).not.toHaveBeenCalled();

    logSpy.mockRestore();
  });

  it("processes the real ask path once the flag flips back to false", async () => {
    // Automated mutation check: the same fake job that short-circuits above
    // must reach Prisma once disabled flips off.
    featureFlags.INSPIRATION_ASK_DISABLED = false;
    prismaMock.trendAskQuery.findUnique.mockResolvedValue(null);
    await import("@/worker/inspiration-ask");

    const fakeJob = {
      id: "job-2",
      data: {
        askQueryId: "ask-2",
        question: "What formats are trending?",
        context: { videoBlocks: [] },
      },
    };

    await capturedWorkerArgs.processor!(fakeJob);

    // Real path reached: the row lookup fires (and, per the real code, the
    // job returns early because the row is null — but the point is it got
    // past the disabled guard this time).
    expect(prismaMock.trendAskQuery.findUnique).toHaveBeenCalledWith({
      where: { id: "ask-2" },
      select: { id: true, status: true },
    });
  });

  it("writes back only {answer, status} — the update can never clobber the citations persisted at creation time", async () => {
    // Regression guard for the Ask-citations persistence fix: citations are
    // written ONCE, by the POST route's create() call, at row-creation time.
    // This worker update must never include a `citations` key — Prisma
    // leaves unspecified columns untouched, so simulating
    // create-with-citations -> this update -> citations must still read back
    // exactly what was created. We can't spin up a real DB in this unit
    // suite, so the guard here is: assert the exact update payload shape has
    // no `citations` key at all (a mutation that added `citations: null` or
    // `citations: undefined` to the update call would go RED against this
    // assertion, since toHaveBeenCalledWith requires an exact key match).
    featureFlags.INSPIRATION_ASK_DISABLED = false;
    const persistedCitations = [
      {
        kind: "video",
        index: 1,
        trendVideoId: "v1",
        postUrl: "https://t/1",
        platform: "TIKTOK",
        creatorHandle: "alice",
        hook: "hook",
        format: null,
        thumbnailUrl: null,
        viewCount: 1,
        likeCount: 1,
        source: "TREND_VIDEO",
      },
    ];
    // Simulates the row as created by POST /api/inspiration/ask with
    // citations already persisted (findUnique's select in the real code only
    // reads {id, status}, but the row conceptually carries citations set at
    // create time — this asserts the worker's update never re-touches it).
    prismaMock.trendAskQuery.findUnique.mockResolvedValue({
      id: "ask-3",
      status: "pending",
    });
    prismaMock.trendAskQuery.update.mockResolvedValue({
      id: "ask-3",
      status: "done",
      citations: persistedCitations, // Prisma would return the untouched column
    });
    spawnSyncMock.mockReturnValue({
      stdout: "Grounded answer citing [1].",
      stderr: "",
      status: 0,
      error: undefined,
    });
    await import("@/worker/inspiration-ask");

    const fakeJob = {
      id: "job-3",
      data: {
        askQueryId: "ask-3",
        question: "What hooks work?",
        context: { videoBlocks: ["[1] a video"] },
      },
    };

    await capturedWorkerArgs.processor!(fakeJob);

    expect(prismaMock.trendAskQuery.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.trendAskQuery.update).toHaveBeenCalledWith({
      where: { id: "ask-3" },
      data: { answer: "Grounded answer citing [1].", status: "done" },
    });
    // Explicit negative assertion: no citations key anywhere in the call.
    const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
    expect(Object.keys(updateCall.data)).not.toContain("citations");
  });

  describe("ensureClaudeCli — pinned install version (2026-07-24 security fix)", () => {
    afterEach(() => {
      // vi.clearAllMocks() (outer beforeEach) does NOT reset a custom
      // mockImplementation — only calls/results. Reset explicitly so a
      // throwing "which claude" stub from one test never bleeds into the
      // next test in this suite.
      execSyncMock.mockReset();
    });

    const PINNED_INSTALL_CMD = "npm install -g @anthropic-ai/claude-code@2.1.218";
    const PINNED_INSTALL_OPTS = { stdio: "inherit" };

    function expectNoInstall() {
      expect(execSyncMock).not.toHaveBeenCalledWith(
        PINNED_INSTALL_CMD,
        expect.anything(),
      );
    }
    function expectPinnedInstall() {
      expect(execSyncMock).toHaveBeenCalledWith(
        PINNED_INSTALL_CMD,
        PINNED_INSTALL_OPTS,
      );
    }

    it("(a) found + matching version → no install command executed", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      execSyncMock.mockImplementation((cmd: string) => {
        if (cmd === "which claude") return "";
        if (cmd === "claude --version") return "2.1.218\n";
        return "";
      });
      await import("@/worker/inspiration-ask");

      expect(execSyncMock).toHaveBeenCalledWith("which claude", {
        stdio: "ignore",
      });
      expect(execSyncMock).toHaveBeenCalledWith("claude --version", {
        encoding: "utf8",
      });
      expectNoInstall();
    });

    it("(b) found + mismatched version → pinned install executed (fail toward the pin)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      execSyncMock.mockImplementation((cmd: string) => {
        if (cmd === "which claude") return "";
        if (cmd === "claude --version") return "1.0.0\n";
        return "";
      });
      await import("@/worker/inspiration-ask");

      expectPinnedInstall();
    });

    it("(c) found + garbage/unparseable --version output → pinned install executed", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      execSyncMock.mockImplementation((cmd: string) => {
        if (cmd === "which claude") return "";
        if (cmd === "claude --version") return "not a version string at all";
        return "";
      });
      await import("@/worker/inspiration-ask");

      expectPinnedInstall();
    });

    it("(c') the version-check command itself throwing → pinned install executed (fail toward the pin)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      execSyncMock.mockImplementation((cmd: string) => {
        if (cmd === "which claude") return "";
        if (cmd === "claude --version") throw new Error("ENOENT");
        return "";
      });
      await import("@/worker/inspiration-ask");

      expectPinnedInstall();
    });

    it("(d) missing CLI → pinned install executed (existing behavior)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      execSyncMock.mockImplementation((cmd: string) => {
        if (cmd === "which claude") {
          throw new Error("not found");
        }
        return "";
      });
      await import("@/worker/inspiration-ask");

      expectPinnedInstall();
      // The missing-CLI branch never runs a version check at all.
      expect(execSyncMock).not.toHaveBeenCalledWith(
        "claude --version",
        expect.anything(),
      );
    });
  });

  describe("corpusEmpty routing — answers from the agent instead of a canned refusal (2026-07-24, verifier M1)", () => {
    async function runWithCorpusEmpty(corpusEmpty: boolean | undefined) {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-empty",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnSyncMock.mockReturnValue({
        stdout: "Answer.",
        stderr: "",
        status: 0,
        error: undefined,
      });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-empty",
        data: {
          askQueryId: "ask-empty",
          question: "What's trending in this niche?",
          context: { videoBlocks: [] },
          ...(corpusEmpty === undefined ? {} : { corpusEmpty }),
        },
      });
    }

    it("forces the generative tier by passing emptyCorpus: true to classifyAskModelTier", async () => {
      await runWithCorpusEmpty(true);
      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        { hasVideoLinks: false, emptyCorpus: true },
      );
    });

    it("threads ASK_EMPTY_CORPUS_NOTE into buildAskUserPrompt's 4th argument when corpusEmpty is set", async () => {
      await runWithCorpusEmpty(true);
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        [],
        [],
        askEmptyCorpusNoteMock.value,
      );
    });

    it("passes emptyCorpus: false and no context note when corpusEmpty is absent from the job", async () => {
      await runWithCorpusEmpty(undefined);
      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        { hasVideoLinks: false, emptyCorpus: false },
      );
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        [],
        [],
        undefined,
      );
    });
  });

  describe("model pin + routing (2026-07-23 owner directive)", () => {
    async function runOnce(
      question: string,
      tier: "generative" | "lookup",
      askQueryId = "ask-4",
    ) {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce(tier);
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: askQueryId,
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnSyncMock.mockReturnValue({
        stdout: "Answer.",
        stderr: "",
        status: 0,
        error: undefined,
      });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: `job-${askQueryId}`,
        data: { askQueryId, question, context: { videoBlocks: [] } },
      });
    }

    it("pins the CLI invocation with an explicit --model flag", async () => {
      await runOnce("What hooks work?", "generative");

      expect(spawnSyncMock).toHaveBeenCalledTimes(1);
      const [bin, args] = spawnSyncMock.mock.calls[0];
      expect(bin).toBe("claude");
      const modelFlagIndex = args.indexOf("--model");
      expect(modelFlagIndex).toBeGreaterThan(-1);
      // A real, resolvable model value — never left to the CLI's own default.
      expect(typeof args[modelFlagIndex + 1]).toBe("string");
      expect(args[modelFlagIndex + 1].length).toBeGreaterThan(0);
    });

    it("routes a GENERATIVE-tier ask to the Sonnet model id", async () => {
      await runOnce("How can I adapt this hook for my niche?", "generative");
      const args = spawnSyncMock.mock.calls[0][1];
      expect(args[args.indexOf("--model") + 1]).toBe("claude-sonnet-5");
    });

    it("routes a LOOKUP-tier ask to the Haiku model id", async () => {
      await runOnce("What's trending this week?", "lookup");
      const args = spawnSyncMock.mock.calls[0][1];
      expect(args[args.indexOf("--model") + 1]).toBe(
        "claude-haiku-4-5-20251001",
      );
    });

    it("builds the system prompt for the classified tier (per-tier prompts)", async () => {
      await runOnce("What's trending this week?", "lookup");
      expect(buildAskSystemPromptMock).toHaveBeenCalledWith("lookup");

      vi.clearAllMocks();
      await runOnce("Write me 5 hooks", "generative", "ask-4b");
      expect(buildAskSystemPromptMock).toHaveBeenCalledWith("generative");
    });

    it("classifies with hasVideoLinks derived from the job's videoUrls", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-5b",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnSyncMock.mockReturnValue({
        stdout: "Answer.",
        stderr: "",
        status: 0,
        error: undefined,
      });
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-5b",
        data: {
          askQueryId: "ask-5b",
          question: "What's trending?",
          context: { videoBlocks: [] },
          videoUrls: ["https://www.tiktok.com/@a/video/1"],
        },
      });

      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "What's trending?",
        { hasVideoLinks: true, emptyCorpus: false },
      );
    });
  });

  describe("web access — generative tier only (owner: outside information)", () => {
    async function runTier(
      tier: "generative" | "lookup",
      askQueryId: string,
    ): Promise<{
      args: string[];
      opts: { timeout: number; cwd?: string };
    }> {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce(tier);
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: askQueryId,
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnSyncMock.mockReturnValue({
        stdout: "Answer.",
        stderr: "",
        status: 0,
        error: undefined,
      });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: `job-${askQueryId}`,
        data: {
          askQueryId,
          question: "irrelevant — tier is forced by the mock",
          context: { videoBlocks: [] },
        },
      });
      const call = spawnSyncMock.mock.calls[0];
      return { args: call[1], opts: call[2] };
    }

    // 2026-07-24 security fix (verified blocker): `--allowedTools` is only an
    // AUTO-APPROVE list — it never restricted what the CLI could reach.
    // `--tools` is the actual built-in-tool availability allowlist; these
    // tests pin the NEW exact flag sets per tier, empirically verified
    // against the locally installed CLI (see worker/inspiration-ask.ts's
    // CLAUDE_CLI_VERSION / runClaude docs).

    it("generative runs get --tools WebSearch,WebFetch (restricts availability) AND --allowedTools WebSearch,WebFetch (auto-approves so the headless run doesn't stall)", async () => {
      const { args } = await runTier("generative", "ask-web-1");
      const toolsIdx = args.indexOf("--tools");
      expect(toolsIdx).toBeGreaterThan(-1);
      expect(args[toolsIdx + 1]).toBe("WebSearch,WebFetch");
      const allowedIdx = args.indexOf("--allowedTools");
      expect(allowedIdx).toBeGreaterThan(-1);
      expect(args[allowedIdx + 1]).toBe("WebSearch,WebFetch");
    });

    it('lookup runs get --tools "" (zero built-in tools available) — no --allowedTools, no web tool names anywhere', async () => {
      const { args } = await runTier("lookup", "ask-web-2");
      const toolsIdx = args.indexOf("--tools");
      expect(toolsIdx).toBeGreaterThan(-1);
      expect(args[toolsIdx + 1]).toBe("");
      expect(args).not.toContain("--allowedTools");
      expect(args.join(" ")).not.toMatch(/WebSearch|WebFetch/);
    });

    it("both tiers pass --strict-mcp-config (excludes any globally-configured MCP tools) and --permission-mode dontAsk (defense in depth)", async () => {
      const { args: genArgs } = await runTier("generative", "ask-web-mcp-1");
      expect(genArgs).toContain("--strict-mcp-config");
      const genModeIdx = genArgs.indexOf("--permission-mode");
      expect(genModeIdx).toBeGreaterThan(-1);
      expect(genArgs[genModeIdx + 1]).toBe("dontAsk");

      vi.clearAllMocks();
      const { args: lookupArgs } = await runTier("lookup", "ask-web-mcp-2");
      expect(lookupArgs).toContain("--strict-mcp-config");
      const lookupModeIdx = lookupArgs.indexOf("--permission-mode");
      expect(lookupModeIdx).toBeGreaterThan(-1);
      expect(lookupArgs[lookupModeIdx + 1]).toBe("dontAsk");
    });

    it("generative runs get the longer bounded web timeout; lookup keeps the short one", async () => {
      const { opts: genOpts } = await runTier("generative", "ask-web-3");
      expect(genOpts.timeout).toBe(5 * 60 * 1000);

      vi.clearAllMocks();
      const { opts: lookupOpts } = await runTier("lookup", "ask-web-4");
      expect(lookupOpts.timeout).toBe(3 * 60 * 1000);
    });

    it("spawns the CLI in a dedicated scratch directory — never the worker's own cwd — and cleans it up afterward", async () => {
      const { opts } = await runTier("lookup", "ask-scratch-1");
      expect(typeof opts.cwd).toBe("string");
      expect(opts.cwd).not.toBe(process.cwd());
      expect(opts.cwd).toContain(tmpdir());
      // Removed synchronously in a `finally` right after the (mocked) spawn
      // returns — a permission-engine regression would only ever expose this
      // now-deleted empty directory, never the real app source tree.
      expect(existsSync(opts.cwd!)).toBe(false);
    });
  });

  describe("metered API billing isolation (2026-07-23 owner directive)", () => {
    it("builds the spawn env via buildInspirationAskChildEnv(process.env) — never touches process.env itself", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-6",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnSyncMock.mockReturnValue({
        stdout: "Answer.",
        stderr: "",
        status: 0,
        error: undefined,
      });
      const processEnvSnapshot = { ...process.env };
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-6",
        data: {
          askQueryId: "ask-6",
          question: "What hooks work?",
          context: { videoBlocks: [] },
        },
      });

      expect(buildInspirationAskChildEnvMock).toHaveBeenCalledWith(process.env);
      const spawnOpts = spawnSyncMock.mock.calls[0][2];
      expect(spawnOpts.env).toBe(
        buildInspirationAskChildEnvMock.mock.results[0].value,
      );
      // The real global process.env is never mutated by this call.
      expect(process.env).toEqual(processEnvSnapshot);
    });
  });

  describe("user-provided video links (owner: not limited to the corpus)", () => {
    beforeEach(() => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-5",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnSyncMock.mockReturnValue({
        stdout: "Answer grounded in the pasted video.",
        stderr: "",
        status: 0,
        error: undefined,
      });
    });

    it("does not call resolveUserVideoLinks when no links were detected", async () => {
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-5",
        data: {
          askQueryId: "ask-5",
          question: "What hooks work?",
          context: { videoBlocks: ["[1] a video"] },
        },
      });
      expect(askLinksMock.resolveUserVideoLinks).not.toHaveBeenCalled();
    });

    it("resolves video links, threads their blocks into the prompt, and appends the link note", async () => {
      askLinksMock.resolveUserVideoLinks.mockResolvedValueOnce({
        items: [{ url: "https://www.tiktok.com/@a/video/1", cached: false }],
        failures: [{ url: "https://youtu.be/bad", reason: "private video" }],
      });
      askLinksMock.buildLinkNote.mockReturnValueOnce(
        "Note: 1 provided link could not be processed:\n- https://youtu.be/bad — private video",
      );
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-5",
        data: {
          askQueryId: "ask-5",
          question: "What do you make of https://www.tiktok.com/@a/video/1 ?",
          context: { videoBlocks: [] },
          videoUrls: [
            "https://www.tiktok.com/@a/video/1",
            "https://youtu.be/bad",
          ],
          excessVideoLinkCount: 2,
        },
      });

      expect(askLinksMock.resolveUserVideoLinks).toHaveBeenCalledWith([
        "https://www.tiktok.com/@a/video/1",
        "https://youtu.be/bad",
      ]);
      // The resolved item's formatted block is threaded through as the 3rd
      // (user-video) arg to buildAskUserPrompt, alongside the corpus blocks.
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What do you make of https://www.tiktok.com/@a/video/1 ?",
        [],
        ["[Provided video 1] https://www.tiktok.com/@a/video/1"],
        undefined, // no corpusEmpty flag on this job — no context note threaded in
      );
      expect(askLinksMock.buildLinkNote).toHaveBeenCalledWith(
        [{ url: "https://youtu.be/bad", reason: "private video" }],
        2,
      );
      // Deterministic note appended to the persisted answer — never relies on
      // the model to accurately restate a failure.
      const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(updateCall.data.answer).toBe(
        "Answer grounded in the pasted video.\n\nNote: 1 provided link could not be processed:\n- https://youtu.be/bad — private video",
      );
    });

    it("persists the raw CLI answer unchanged when there is nothing to note", async () => {
      askLinksMock.resolveUserVideoLinks.mockResolvedValueOnce({
        items: [{ url: "https://www.tiktok.com/@a/video/1", cached: true }],
        failures: [],
      });
      askLinksMock.buildLinkNote.mockReturnValueOnce(null);
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-5",
        data: {
          askQueryId: "ask-5",
          question: "What do you make of this?",
          context: { videoBlocks: [] },
          videoUrls: ["https://www.tiktok.com/@a/video/1"],
        },
      });

      const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(updateCall.data.answer).toBe(
        "Answer grounded in the pasted video.",
      );
    });
  });
});

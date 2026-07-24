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
 *
 * 2026-07-24 ask-latency fix: `runClaude` moved from synchronous `spawnSync`
 * to async `spawn` (this queue shares its Node process with scrape/enrich —
 * a blocking synchronous CLI call froze the whole process, not just this
 * queue's own slot). `child_process` is mocked here with a fake
 * EventEmitter-based child process (`makeFakeChild`/`mockSpawnDefault`/
 * `mockSpawnOnce`) instead of a plain return value, since the real code now
 * subscribes to `stdout`/`stderr`/`close`/`error` events rather than reading
 * a synchronous return value.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync } from "fs";
import { tmpdir } from "os";
import { EventEmitter } from "events";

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
  vi.fn(() => "generative" as "generative" | "creative" | "lookup"),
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
//
// `spawn` (not `spawnSync` — 2026-07-24 ask-latency fix) is mocked as a fake
// EventEmitter-based child process: real `child_process.spawn` returns
// immediately with `.stdout`/`.stderr`/`.on("close"/"error")` event streams,
// so the fake must too. Events are emitted via `queueMicrotask` so they fire
// *after* `runClaude` has synchronously attached its listeners (mirrors the
// real ordering — `spawn()` returns before any data/close events can occur).
const execSyncMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({
  execSync: execSyncMock,
  spawn: spawnMock,
}));

interface FakeChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
  pid: number;
}

function makeFakeChild(pid = 4242): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = pid;
  return child;
}

/**
 * Configure `spawn(...)` (persistently, like the old `spawnSyncMock
 * .mockReturnValue`) to simulate one successful CLI run: emits stdout/stderr
 * then closes with `code` (default 0), deferred to a microtask so it fires
 * after the real code's listeners are attached.
 */
function mockSpawnDefault(
  opts: { stdout?: string; stderr?: string; code?: number } = {},
): void {
  spawnMock.mockImplementation(() => {
    const child = makeFakeChild();
    queueMicrotask(() => {
      if (opts.stdout) child.stdout.emit("data", Buffer.from(opts.stdout));
      if (opts.stderr) child.stderr.emit("data", Buffer.from(opts.stderr));
      child.emit("close", opts.code ?? 0);
    });
    return child;
  });
}

/** One-shot version of `mockSpawnDefault` — like `mockReturnValueOnce`. */
function mockSpawnOnce(
  opts: { stdout?: string; stderr?: string; code?: number } = {},
): void {
  spawnMock.mockImplementationOnce(() => {
    const child = makeFakeChild();
    queueMicrotask(() => {
      if (opts.stdout) child.stdout.emit("data", Buffer.from(opts.stdout));
      if (opts.stderr) child.stderr.emit("data", Buffer.from(opts.stderr));
      child.emit("close", opts.code ?? 0);
    });
    return child;
  });
}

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
    // Sane default so any test that reaches runClaude without configuring
    // its own spawn behavior still gets a well-formed successful response
    // instead of hanging forever waiting for a 'close' event.
    mockSpawnDefault({ stdout: "Answer." });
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
    expect(spawnMock).not.toHaveBeenCalled();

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
    mockSpawnDefault({ stdout: "Grounded answer citing [1]." });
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
      mockSpawnDefault({ stdout: "Answer." });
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

  describe("model pin + routing (2026-07-23 owner directive, extended 2026-07-24 for the creative tier)", () => {
    async function runOnce(
      question: string,
      tier: "generative" | "creative" | "lookup",
      askQueryId = "ask-4",
    ) {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce(tier);
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: askQueryId,
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnDefault({ stdout: "Answer." });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: `job-${askQueryId}`,
        data: { askQueryId, question, context: { videoBlocks: [] } },
      });
    }

    it("pins the CLI invocation with an explicit --model flag", async () => {
      await runOnce("What hooks work?", "generative");

      expect(spawnMock).toHaveBeenCalledTimes(1);
      const [bin, args] = spawnMock.mock.calls[0];
      expect(bin).toBe("claude");
      const modelFlagIndex = args.indexOf("--model");
      expect(modelFlagIndex).toBeGreaterThan(-1);
      // A real, resolvable model value — never left to the CLI's own default.
      expect(typeof args[modelFlagIndex + 1]).toBe("string");
      expect(args[modelFlagIndex + 1].length).toBeGreaterThan(0);
    });

    it("routes a GENERATIVE-tier ask to the Sonnet model id", async () => {
      await runOnce("How can I adapt this hook for my niche?", "generative");
      const args = spawnMock.mock.calls[0][1];
      expect(args[args.indexOf("--model") + 1]).toBe("claude-sonnet-5");
    });

    it("routes a CREATIVE-tier ask to the Sonnet model id too (only the tool grant differs from generative)", async () => {
      await runOnce("Write me 5 hooks", "creative");
      const args = spawnMock.mock.calls[0][1];
      expect(args[args.indexOf("--model") + 1]).toBe("claude-sonnet-5");
    });

    it("routes a LOOKUP-tier ask to the Haiku model id", async () => {
      await runOnce("What's trending this week?", "lookup");
      const args = spawnMock.mock.calls[0][1];
      expect(args[args.indexOf("--model") + 1]).toBe(
        "claude-haiku-4-5-20251001",
      );
    });

    it("builds the system prompt for the classified tier (per-tier prompts)", async () => {
      await runOnce("What's trending this week?", "lookup");
      expect(buildAskSystemPromptMock).toHaveBeenCalledWith("lookup");

      vi.clearAllMocks();
      mockSpawnDefault({ stdout: "Answer." });
      await runOnce("Write me 5 hooks", "creative", "ask-4b");
      expect(buildAskSystemPromptMock).toHaveBeenCalledWith("creative");

      vi.clearAllMocks();
      mockSpawnDefault({ stdout: "Answer." });
      await runOnce("What's the latest trend?", "generative", "ask-4c");
      expect(buildAskSystemPromptMock).toHaveBeenCalledWith("generative");
    });

    it("classifies with hasVideoLinks derived from the job's videoUrls", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-5b",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnDefault({ stdout: "Answer." });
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
      tier: "generative" | "creative" | "lookup",
      askQueryId: string,
    ): Promise<{
      args: string[];
      opts: { cwd?: string; env?: unknown; detached?: boolean };
    }> {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce(tier);
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: askQueryId,
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnDefault({ stdout: "Answer." });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: `job-${askQueryId}`,
        data: {
          askQueryId,
          question: "irrelevant — tier is forced by the mock",
          context: { videoBlocks: [] },
        },
      });
      const call = spawnMock.mock.calls[0];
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

    it('creative runs ALSO get --tools "" — same as lookup, no web grant despite the better model (2026-07-24 ask-latency fix)', async () => {
      const { args } = await runTier("creative", "ask-web-creative");
      const toolsIdx = args.indexOf("--tools");
      expect(toolsIdx).toBeGreaterThan(-1);
      expect(args[toolsIdx + 1]).toBe("");
      expect(args).not.toContain("--allowedTools");
      expect(args.join(" ")).not.toMatch(/WebSearch|WebFetch/);
    });

    it("all three tiers pass --strict-mcp-config (excludes any globally-configured MCP tools) and --permission-mode dontAsk (defense in depth)", async () => {
      for (const [tier, id] of [
        ["generative", "ask-web-mcp-1"],
        ["lookup", "ask-web-mcp-2"],
        ["creative", "ask-web-mcp-3"],
      ] as const) {
        vi.clearAllMocks();
        mockSpawnDefault({ stdout: "Answer." });
        const { args } = await runTier(tier, id);
        expect(args).toContain("--strict-mcp-config");
        const modeIdx = args.indexOf("--permission-mode");
        expect(modeIdx).toBeGreaterThan(-1);
        expect(args[modeIdx + 1]).toBe("dontAsk");
      }
    });

    it("spawns the CLI in a dedicated scratch directory — never the worker's own cwd — and cleans it up afterward", async () => {
      const { opts } = await runTier("lookup", "ask-scratch-1");
      expect(typeof opts.cwd).toBe("string");
      expect(opts.cwd).not.toBe(process.cwd());
      expect(opts.cwd).toContain(tmpdir());
      // Removed synchronously once the (mocked) spawn settles — a
      // permission-engine regression would only ever expose this
      // now-deleted empty directory, never the real app source tree.
      expect(existsSync(opts.cwd!)).toBe(false);
    });

    it("spawns detached: true (process-group leader, so a timeout kill can reach the CLI's own subprocesses too)", async () => {
      const { opts } = await runTier("lookup", "ask-detached-1");
      expect(opts.detached).toBe(true);
    });
  });

  describe("runClaude timeout budgets and process-group kill (2026-07-24 ask-latency fix — async spawn + manual setTimeout, replacing spawnSync's built-in `timeout` option)", () => {
    it("schedules the LOOKUP/CREATIVE tier's kill timer at CLI_TIMEOUT_MS (3 minutes)", async () => {
      const setTimeoutSpy = vi.spyOn(global, "setTimeout");
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-timeout-budget-1",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnDefault({ stdout: "Answer." });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-timeout-budget-1",
        data: {
          askQueryId: "ask-timeout-budget-1",
          question: "irrelevant",
          context: { videoBlocks: [] },
        },
      });

      const killTimerCall = setTimeoutSpy.mock.calls.find(
        (call) => call[1] === 3 * 60 * 1000,
      );
      expect(killTimerCall).toBeDefined();
      setTimeoutSpy.mockRestore();
    });

    it("schedules the GENERATIVE tier's kill timer at CLI_TIMEOUT_WEB_MS (5 minutes) — longer, for WebSearch/WebFetch round-trips", async () => {
      const setTimeoutSpy = vi.spyOn(global, "setTimeout");
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("generative");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-timeout-budget-2",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnDefault({ stdout: "Answer." });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-timeout-budget-2",
        data: {
          askQueryId: "ask-timeout-budget-2",
          question: "irrelevant",
          context: { videoBlocks: [] },
        },
      });

      const killTimerCall = setTimeoutSpy.mock.calls.find(
        (call) => call[1] === 5 * 60 * 1000,
      );
      expect(killTimerCall).toBeDefined();
      setTimeoutSpy.mockRestore();
    });

    it("kills the whole process group (negative pid, SIGKILL) — not just the immediate child — when the CLI wedges past its tier's timeout budget", async () => {
      // Deliberately NOT vi.useFakeTimers(): advancing fake time only fires
      // timers that already exist at the moment of the advance call, but the
      // kill timer here is only scheduled after several *real* microtask-
      // chained awaits (findUnique, resolveUserVideoLinks, ...) resolve —
      // which raced the single advance call and hung the test out to its
      // real 30s wall-clock timeout. Instead: intercept the specific
      // setTimeout(fn, CLI_TIMEOUT_MS) call, capture its callback without
      // ever scheduling a real 3-minute timer, and invoke it directly once
      // the processor has reached that point (polled via real microtasks/
      // macrotasks, which run at normal speed since nothing here is faked).
      const realSetTimeout = global.setTimeout;
      let killTimerCallback: (() => void) | undefined;
      const setTimeoutSpy = vi
        .spyOn(global, "setTimeout")
        .mockImplementation(((
          cb: (...cbArgs: unknown[]) => void,
          ms?: number,
          ...rest: unknown[]
        ) => {
          if (ms === 3 * 60 * 1000) {
            killTimerCallback = cb as () => void;
            return 0 as unknown as ReturnType<typeof setTimeout>;
          }
          return realSetTimeout(cb as never, ms, ...rest);
        }) as typeof setTimeout);

      let fakeChild: FakeChild | undefined;
      const killSpy = vi
        .spyOn(process, "kill")
        .mockImplementation(((pid: number) => {
          // Simulate the OS actually terminating the process group: the
          // real child_process object still emits 'close' once the killed
          // process exits, which is what lets runClaude's `close` handler
          // see `timedOut === true` and reject with the timeout message.
          queueMicrotask(() => fakeChild?.emit("close", null));
          return true;
        }) as typeof process.kill);

      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-wedged",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      // A child that never emits 'close' on its own — simulates a wedged CLI
      // call, until the process.kill mock above forces one.
      spawnMock.mockImplementationOnce(() => {
        fakeChild = makeFakeChild(9999);
        return fakeChild;
      });
      await import("@/worker/inspiration-ask");

      const processorPromise = capturedWorkerArgs.processor!({
        id: "job-wedged",
        data: {
          askQueryId: "ask-wedged",
          question: "irrelevant",
          context: { videoBlocks: [] },
        },
      });

      for (let i = 0; i < 50 && !killTimerCallback; i++) {
        await new Promise((r) => realSetTimeout(r, 0));
      }
      expect(killTimerCallback).toBeDefined();
      killTimerCallback!();

      await expect(processorPromise).rejects.toThrow(
        /Claude CLI timed out after/,
      );
      expect(killSpy).toHaveBeenCalledWith(-9999, "SIGKILL");

      setTimeoutSpy.mockRestore();
      killSpy.mockRestore();
    });
  });

  describe("runClaude error semantics (2026-07-24 ask-latency fix — preserved across the spawnSync→spawn port)", () => {
    it("throws with the exit code and a tail of combined stdout/stderr on a non-zero exit", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-nonzero",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnOnce({ stderr: "boom", code: 1 });
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-nonzero",
          data: {
            askQueryId: "ask-nonzero",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/Claude CLI failed \(1\)[\s\S]*boom/);
    });

    it("throws a rate-limited-specific message when the combined output looks rate-limited, even on a non-zero exit", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-ratelimit",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnOnce({
        stderr: "You've hit your weekly usage limit",
        code: 1,
      });
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-ratelimit",
          data: {
            askQueryId: "ask-ratelimit",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/rate-limited/i);
    });

    it("throws when the CLI exits 0 but stdout is empty", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-empty-answer",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockSpawnOnce({ stdout: "", code: 0 });
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-empty-answer",
          data: {
            askQueryId: "ask-empty-answer",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/empty answer/i);
    });

    // 2026-07-24 fix round 1 (verifier M1): neither of these two spawn-error
    // paths had any coverage before — the child.on("error", ...) handler
    // (async spawn error, e.g. the CLI binary is gone/ENOENT after spawn()
    // already returned a child handle) and the synchronous try/catch around
    // spawn() itself (e.g. EMFILE — spawn() throws before ever returning a
    // child). Both must surface the same "Claude CLI failed to spawn: ..."
    // message so callers don't need to distinguish which path fired.

    it("throws 'Claude CLI failed to spawn: ...' when the child emits an async spawn error (e.g. ENOENT)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-spawn-error-event",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnMock.mockImplementationOnce(() => {
        const child = makeFakeChild();
        queueMicrotask(() => {
          child.emit("error", new Error("spawn claude ENOENT"));
        });
        return child;
      });
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-spawn-error-event",
          data: {
            askQueryId: "ask-spawn-error-event",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/Claude CLI failed to spawn: spawn claude ENOENT/);
    });

    it("throws 'Claude CLI failed to spawn: ...' when spawn() itself throws synchronously (e.g. EMFILE, before any child handle exists)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-spawn-sync-throw",
        status: "pending",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      spawnMock.mockImplementationOnce(() => {
        throw new Error("EMFILE: too many open files");
      });
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-spawn-sync-throw",
          data: {
            askQueryId: "ask-spawn-sync-throw",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(
        /Claude CLI failed to spawn: EMFILE: too many open files/,
      );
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
      mockSpawnDefault({ stdout: "Answer." });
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
      const spawnOpts = spawnMock.mock.calls[0][2];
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
      mockSpawnDefault({ stdout: "Answer grounded in the pasted video." });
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

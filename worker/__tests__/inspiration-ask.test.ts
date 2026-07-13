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
import { describe, it, expect, vi, beforeEach } from "vitest";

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

vi.mock("@/lib/inspiration/ask", () => ({
  buildAskSystemPrompt: vi.fn(() => "system prompt"),
  buildAskUserPrompt: vi.fn(() => "user prompt"),
}));

vi.mock("@/lib/claude/child-env", () => ({
  buildClaudeChildEnv: vi.fn(() => ({})),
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
});

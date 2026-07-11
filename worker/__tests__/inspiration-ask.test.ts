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
});

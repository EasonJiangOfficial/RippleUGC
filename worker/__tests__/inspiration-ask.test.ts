/**
 * Tests for worker/inspiration-ask.ts — OpenAI Responses Ask path
 * (2026-07-27: swapped off the Claude Code CLI / subscription billing).
 *
 * Covers:
 *   - INSPIRATION_ASK_DISABLED kill-switch (queue hygiene preserved, row
 *     terminated rather than orphaned)
 *   - Successful answer write-back (citations column never clobbered)
 *   - Tier → web_search tool grant (generative only)
 *   - Timeout budgets via AbortSignal.timeout
 *   - Error semantics (missing key, HTTP failure, rate limit, empty answer)
 *   - corpusEmpty routing + user-provided video links
 *   - The 'failed' event handler's final-attempt predicate (BullMQ increments
 *     attemptsMade BEFORE emitting 'failed')
 *   - The orphaned-pending-row sweep cron
 *
 * Mocking: stub bullmq/redis/alerts/node-cron/cron-lock so importing the
 * worker module doesn't connect to anything or arm a real timer; capture the
 * processor AND the event handlers passed to `new Worker(...)`. `fetch` is
 * mocked for the OpenAI Responses call.
 *
 * Gate facts: existing test file for worker/inspiration-ask.ts (vitest only).
 * No data files. User instruction: "keep web".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const featureFlags = vi.hoisted(() => ({ INSPIRATION_ASK_DISABLED: true }));
vi.mock("@/lib/feature-flags", () => featureFlags);

const capturedWorkerArgs = vi.hoisted(() => ({
  name: undefined as string | undefined,
  processor: undefined as ((job: unknown) => unknown) | undefined,
  opts: undefined as Record<string, unknown> | undefined,
  // Event handlers registered via worker.on(...) — the 'failed' one owns the
  // row's terminal state, so it needs to be reachable from a test.
  events: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(
      name: string,
      processor: (job: unknown) => unknown,
      opts?: Record<string, unknown>,
    ) {
      capturedWorkerArgs.name = name;
      capturedWorkerArgs.processor = processor;
      capturedWorkerArgs.opts = opts;
      capturedWorkerArgs.events.clear();
    }
    on(event: string, handler: (...args: unknown[]) => unknown) {
      capturedWorkerArgs.events.set(event, handler);
      return this;
    }
  },
  Queue: class {
    add = vi.fn();
  },
}));

// node-cron: the orphan sweep registers a schedule at module load. Capture it
// instead of arming a real timer in the test process.
const cronMock = vi.hoisted(() => ({
  schedule: vi.fn((_expr: string, _fn: () => void) => ({ stop: vi.fn() })),
}));
vi.mock("node-cron", () => ({ default: cronMock, ...cronMock }));

// Redis distributed cron lock — run the body inline so a test can drive the
// sweep through exactly the path production uses.
const withCronLockMock = vi.hoisted(() =>
  vi.fn(
    async (
      _name: string,
      _ttlMs: number,
      fn: () => Promise<unknown>,
    ): Promise<{ ran: boolean; result?: unknown }> => ({
      ran: true,
      result: await fn(),
    }),
  ),
);
vi.mock("@/lib/cron-lock", () => ({ withCronLock: withCronLockMock }));

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getWorkerConnection: () => ({}),
  getRedisConnection: () => ({}),
}));

vi.mock("@/lib/alerts/wrappers", () => ({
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
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  // The agent's removal candidates. Empty here: this suite is not about the
  // unplan tool, and a creator with no removable rows is the ordinary case.
  scheduledPost: { findMany: vi.fn(async () => []) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

interface FakeQueuedJob {
  getState: () => Promise<string>;
}
const queueMock = vi.hoisted(() => ({
  inspirationAskQueue: {
    add: vi.fn(),
    getJob: vi.fn(),
    // Mirrors lib/queue.ts's inspirationAskQueue defaultJobOptions. The worker
    // DERIVES its orphan window from this rather than hand-copying `2`, so the
    // mock has to carry it or the derivation silently collapses to 1 attempt.
    defaultJobOptions: { attempts: 2 },
  },
}));
vi.mock("@/lib/queue", () => queueMock);

const buildAskUserPromptMock = vi.hoisted(() => vi.fn(() => "user prompt"));
const buildAskSystemPromptMock = vi.hoisted(() =>
  vi.fn(() => "system prompt"),
);
const classifyAskModelTierMock = vi.hoisted(() =>
  vi.fn(() => "generative" as "generative" | "creative" | "lookup"),
);
const askLinkOnlyNoteMock = vi.hoisted(() => ({
  value: "LINK_ONLY_NOTE",
}));
const askEmptyCorpusNoteMock = vi.hoisted(() => ({
  value: "MOCK_EMPTY_CORPUS_NOTE",
}));
vi.mock("@/lib/inspiration/ask", () => ({
  buildAskSystemPrompt: buildAskSystemPromptMock,
  buildAskUserPrompt: buildAskUserPromptMock,
  classifyAskModelTier: classifyAskModelTierMock,
  ASK_EMPTY_CORPUS_NOTE: askEmptyCorpusNoteMock.value,
  ASK_LINK_ONLY_NOTE: askLinkOnlyNoteMock.value,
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
  userVideoCitations: vi.fn((items: Array<{ url: string }>) =>
    items.map((item, i) => ({ kind: "video", index: i + 1, postUrl: item.url })),
  ),
}));
vi.mock("@/lib/inspiration/ask-links", () => askLinksMock);

const meterUsageMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ ok: true }),
);
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));
vi.mock("@/lib/usage/attribution", () => ({
  systemAttributionKey: (reason: string) => `system:${reason}`,
  userAttributionKey: (id: string) => `user:${id}`,
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal("fetch", fetchMock);

function mockOpenAiSuccess(
  answer = "Answer.",
  opts?: { input?: number; output?: number },
) {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        output_text: answer,
        usage: {
          input_tokens: opts?.input ?? 100,
          output_tokens: opts?.output ?? 50,
        },
      }),
  });
}

function mockOpenAiHttpError(status: number, body: string) {
  fetchMock.mockResolvedValue({
    ok: false,
    status,
    text: async () => body,
  });
}

describe("worker/inspiration-ask — OpenAI Responses path", () => {
  const prevKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    featureFlags.INSPIRATION_ASK_DISABLED = true;
    process.env.OPENAI_API_KEY = "sk-test-ask";
    mockOpenAiSuccess("Answer.");
    classifyAskModelTierMock.mockReturnValue("generative");
    prismaMock.trendAskQuery.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.trendAskQuery.findMany.mockResolvedValue([]);
    queueMock.inspirationAskQueue.getJob.mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
  });

  it("registers the BullMQ worker (queue hygiene preserved)", async () => {
    await import("@/worker/inspiration-ask");
    expect(capturedWorkerArgs.name).toBe("inspiration-ask");
    expect(capturedWorkerArgs.processor).toBeTypeOf("function");
  });

  it("logs the disabled message and returns without retrieving or calling OpenAI when a job is processed", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await import("@/worker/inspiration-ask");

    const result = await capturedWorkerArgs.processor!({
      id: "job-1",
      data: {
        askQueryId: "ask-1",
        question: "What formats are trending?",
        context: { videoBlocks: [] },
      },
    });

    expect(result).toBeUndefined();
    expect(logSpy).toHaveBeenCalledWith(
      "[inspiration-ask] disabled by owner kill-switch (INSPIRATION_ASK_DISABLED)",
    );
    expect(prismaMock.trendAskQuery.findUnique).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    logSpy.mockRestore();
  });

  // ORPHAN FIX (2026-07-31). This branch used to return WITHOUT writing the
  // row, so the job completed "successfully" and the row stayed `pending`
  // forever — nothing else in the repo ever writes this table. The assertion
  // that Prisma was untouched has been deliberately narrowed (above) to "no
  // retrieval read", because terminating the row is now the point.
  it("terminates the row instead of orphaning it in `pending` when the kill-switch swallows a job", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const mod = await import("@/worker/inspiration-ask");

    await capturedWorkerArgs.processor!({
      id: "job-disabled",
      data: {
        askQueryId: "ask-disabled",
        question: "What formats are trending?",
        context: { videoBlocks: [] },
      },
    });

    expect(prismaMock.trendAskQuery.updateMany).toHaveBeenCalledWith({
      // Guarded on `pending` so a row that raced to `done` is never
      // overwritten with a canned message.
      where: { id: "ask-disabled", status: "pending" },
      data: { status: "failed", answer: mod.DISABLED_ANSWER },
    });
    // "Temporarily unavailable", not "ran into a problem" — nothing failed.
    expect(mod.DISABLED_ANSWER).not.toBe(mod.FAILED_ANSWER);
    expect(mod.DISABLED_ANSWER).toMatch(/temporarily unavailable/i);

    logSpy.mockRestore();
  });

  it("processes the real ask path once the flag flips back to false", async () => {
    featureFlags.INSPIRATION_ASK_DISABLED = false;
    prismaMock.trendAskQuery.findUnique.mockResolvedValue(null);
    await import("@/worker/inspiration-ask");

    await capturedWorkerArgs.processor!({
      id: "job-2",
      data: {
        askQueryId: "ask-2",
        question: "What formats are trending?",
        context: { videoBlocks: [] },
      },
    });

    expect(prismaMock.trendAskQuery.findUnique).toHaveBeenCalledWith({
      where: { id: "ask-2" },
      select: { id: true, status: true, userId: true },
    });
  });

  it("writes back only {answer, status} — never clobbers citations", async () => {
    featureFlags.INSPIRATION_ASK_DISABLED = false;
    prismaMock.trendAskQuery.findUnique.mockResolvedValue({
      id: "ask-3",
      status: "pending",
      userId: "user-3",
    });
    prismaMock.trendAskQuery.update.mockResolvedValue({});
    mockOpenAiSuccess("Grounded answer citing [1].");
    await import("@/worker/inspiration-ask");

    await capturedWorkerArgs.processor!({
      id: "job-3",
      data: {
        askQueryId: "ask-3",
        question: "What hooks work?",
        context: { videoBlocks: ["[1] a video"] },
      },
    });

    expect(prismaMock.trendAskQuery.update).toHaveBeenCalledWith({
      where: { id: "ask-3" },
      data: { answer: "Grounded answer citing [1].", status: "done" },
    });
    const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
    expect(Object.keys(updateCall.data)).not.toContain("citations");
  });

  it("extracts answer from output[] message parts when output_text is absent (raw REST shape)", async () => {
    featureFlags.INSPIRATION_ASK_DISABLED = false;
    prismaMock.trendAskQuery.findUnique.mockResolvedValue({
      id: "ask-walk",
      status: "pending",
      userId: "user-walk",
    });
    prismaMock.trendAskQuery.update.mockResolvedValue({});
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          output: [
            { type: "web_search_call", id: "ws_1", status: "completed" },
            {
              type: "message",
              content: [
                { type: "output_text", text: "Walked answer from output[]." },
              ],
            },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
    });
    await import("@/worker/inspiration-ask");

    await capturedWorkerArgs.processor!({
      id: "job-walk",
      data: {
        askQueryId: "ask-walk",
        question: "What's new?",
        context: { videoBlocks: [] },
      },
    });

    expect(prismaMock.trendAskQuery.update).toHaveBeenCalledWith({
      where: { id: "ask-walk" },
      data: { answer: "Walked answer from output[].", status: "done" },
    });
  });

  describe("corpusEmpty routing", () => {
    async function runWithCorpusEmpty(corpusEmpty: boolean | undefined) {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-empty",
        status: "pending",
        userId: "user-empty",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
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
        { hasVideoLinks: false, emptyCorpus: true, hasCorpusContext: false },
      );
    });

    it("threads ASK_EMPTY_CORPUS_NOTE into buildAskUserPrompt when corpusEmpty is set", async () => {
      await runWithCorpusEmpty(true);
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        [],
        [],
        askEmptyCorpusNoteMock.value,
      );
    });

    it("passes emptyCorpus: false and no context note when corpusEmpty is absent", async () => {
      await runWithCorpusEmpty(undefined);
      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        { hasVideoLinks: false, emptyCorpus: false, hasCorpusContext: false },
      );
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What's trending in this niche?",
        [],
        [],
        undefined,
      );
    });
  });

  describe("model + web_search routing", () => {
    async function runOnce(
      tier: "generative" | "creative" | "lookup",
      askQueryId = "ask-4",
    ) {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce(tier);
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: askQueryId,
        status: "pending",
        userId: `user-${askQueryId}`,
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: `job-${askQueryId}`,
        data: {
          askQueryId,
          question: "irrelevant — tier is forced by the mock",
          context: { videoBlocks: [] },
        },
      });
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      return JSON.parse(String(init.body)) as {
        model: string;
        instructions: string;
        input: string;
        tools?: Array<{ type: string }>;
        reasoning?: { effort: string };
      };
    }

    it("pins every tier to gpt-5.6-luna", async () => {
      for (const tier of ["generative", "creative", "lookup"] as const) {
        vi.clearAllMocks();
        mockOpenAiSuccess("Answer.");
        const body = await runOnce(tier, `ask-model-${tier}`);
        expect(body.model).toBe("gpt-5.6-luna");
      }
    });

    // Owner instruction 2026-07-31, SECOND revision the same day: "For Luna
    // maybe don't use max. Use high or something." The first revision ("use
    // gpt 5.6 luna on max", #1209) is what this test originally pinned; that
    // pin is deliberately being reversed here, not accidentally dropped.
    //
    // The assertion stays because the ORIGINAL reason for it still holds: the
    // effort is as much the instruction as the model id, and without a pin a
    // future edit could drop the reasoning block entirely and silently fall
    // back to the API default. Only the pinned VALUE changed.
    // 2026-08-10 `cfbb0a65` pinned `low`. Raised back to `high` 2026-08-17
    // to match the owner instruction above. The pin stays so a dropped
    // reasoning block cannot silently fall back to the API default.
    it("sends reasoning: { effort: 'high' } on every tier", async () => {
      for (const tier of ["generative", "creative", "lookup"] as const) {
        vi.clearAllMocks();
        mockOpenAiSuccess("Answer.");
        const body = await runOnce(tier, `ask-effort-${tier}`);
        expect(body.reasoning).toEqual({ effort: "high" });
      }
    });

    it("generative requests include tools: [{ type: 'web_search' }]", async () => {
      const body = await runOnce("generative", "ask-web-1");
      expect(body.tools).toEqual([{ type: "web_search" }]);
    });

    it("creative and lookup requests omit tools entirely", async () => {
      for (const tier of ["creative", "lookup"] as const) {
        vi.clearAllMocks();
        mockOpenAiSuccess("Answer.");
        const body = await runOnce(tier, `ask-noweb-${tier}`);
        expect(body.tools).toBeUndefined();
      }
    });

    it("sends system prompt as instructions and user prompt as input", async () => {
      const body = await runOnce("lookup", "ask-prompts");
      expect(body.instructions).toBe("system prompt");
      expect(body.input).toBe("user prompt");
      expect(buildAskSystemPromptMock).toHaveBeenCalledWith("lookup");
    });

    it("POSTs to the OpenAI Responses endpoint with Bearer auth", async () => {
      await runOnce("lookup", "ask-auth");
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://api.openai.com/v1/responses");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>).Authorization).toBe(
        "Bearer sk-test-ask",
      );
    });

    it("meters usage after a successful response", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-meter",
        status: "pending",
        userId: "user-ask-meter",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.", { input: 111, output: 22 });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-ask-meter",
        data: {
          askQueryId: "ask-meter",
          question: "irrelevant",
          context: { videoBlocks: [] },
        },
      });
      expect(meterUsageMock).toHaveBeenCalledWith(
        expect.objectContaining({
          attributionKey: "user:user-ask-meter",
          userId: "user-ask-meter",
          provider: "openai",
          operation: "chat",
          model: "gpt-5.6-luna",
          unit: "input_token",
          quantity: 111,
        }),
      );
      expect(meterUsageMock).toHaveBeenCalledWith(
        expect.objectContaining({
          unit: "output_token",
          quantity: 22,
        }),
      );
    });

    describe("F7: web_search tool-call metering", () => {
      async function runGenerativeWithBody(
        body: Record<string, unknown>,
        askQueryId = "ask-f7",
      ) {
        featureFlags.INSPIRATION_ASK_DISABLED = false;
        classifyAskModelTierMock.mockReturnValueOnce("generative");
        prismaMock.trendAskQuery.findUnique.mockResolvedValue({
          id: askQueryId,
          status: "pending",
          userId: `user-${askQueryId}`,
        });
        prismaMock.trendAskQuery.update.mockResolvedValue({});
        fetchMock.mockResolvedValue({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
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
      }

      it("meters the REAL web_search_call count when output[] is usable", async () => {
        await runGenerativeWithBody({
          output_text: "Answer.",
          usage: { input_tokens: 10, output_tokens: 5 },
          output: [
            { type: "web_search_call" },
            { type: "web_search_call" },
            { type: "message", content: [{ type: "output_text", text: "Answer." }] },
          ],
        });

        expect(meterUsageMock).toHaveBeenCalledWith(
          expect.objectContaining({
            provider: "openai",
            operation: "chat",
            model: "gpt-5.6-luna",
            unit: "web_search_call",
            quantity: 2,
            estimatedQty: false,
          }),
        );
      });

      it("meters a REAL zero count when output[] is usable but contains no web_search_call items", async () => {
        await runGenerativeWithBody({
          output_text: "Answer.",
          usage: { input_tokens: 10, output_tokens: 5 },
          output: [
            { type: "message", content: [{ type: "output_text", text: "Answer." }] },
          ],
        });

        expect(meterUsageMock).toHaveBeenCalledWith(
          expect.objectContaining({
            unit: "web_search_call",
            quantity: 0,
            estimatedQty: false,
          }),
        );
      });

      it("falls back to metering the GRANT (quantity 1, estimated) when output[] is absent", async () => {
        // mockOpenAiSuccess's default shape (output_text only, no output[])
        // is exactly the real-world case that can't yield a per-call count.
        await runGenerativeWithBody({
          output_text: "Answer.",
          usage: { input_tokens: 10, output_tokens: 5 },
        });

        expect(meterUsageMock).toHaveBeenCalledWith(
          expect.objectContaining({
            unit: "web_search_call",
            quantity: 1,
            estimatedQty: true,
          }),
        );
      });

      it("never meters web_search_call for creative or lookup tiers (no tool was ever granted)", async () => {
        for (const tier of ["creative", "lookup"] as const) {
          vi.clearAllMocks();
          featureFlags.INSPIRATION_ASK_DISABLED = false;
          classifyAskModelTierMock.mockReturnValueOnce(tier);
          const askQueryId = `ask-f7-${tier}`;
          prismaMock.trendAskQuery.findUnique.mockResolvedValue({
            id: askQueryId,
            status: "pending",
            userId: `user-${askQueryId}`,
          });
          prismaMock.trendAskQuery.update.mockResolvedValue({});
          mockOpenAiSuccess("Answer.");
          await import("@/worker/inspiration-ask");
          await capturedWorkerArgs.processor!({
            id: `job-${askQueryId}`,
            data: {
              askQueryId,
              question: "irrelevant — tier is forced by the mock",
              context: { videoBlocks: [] },
            },
          });

          const webSearchCalls = meterUsageMock.mock.calls.filter(
            ([arg]) => (arg as { unit?: string }).unit === "web_search_call",
          );
          expect(webSearchCalls).toHaveLength(0);
        }
      });
    });

    it("classifies with hasVideoLinks derived from the job's videoUrls", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-5b",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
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
        { hasVideoLinks: true, emptyCorpus: false, hasCorpusContext: false },
      );
    });

    // 2026-07-31 corpus-first fix: when retrieval produced citations, the
    // worker says so, and a soft-freshness cue can no longer buy a web grant
    // for a question the corpus already answered (see
    // lib/inspiration/ask.ts#classifyAskModelTier's hasCorpusContext).
    it("classifies with hasCorpusContext: true when the job carries corpus blocks", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-5c",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-5c",
        data: {
          askQueryId: "ask-5c",
          question: "most popular formats right now?",
          context: { videoBlocks: ['[1] Format "DM Challenge"'] },
        },
      });

      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "most popular formats right now?",
        { hasVideoLinks: false, emptyCorpus: false, hasCorpusContext: true },
      );
    });

    // 2026-07-31, follow-up to #1208. widen-on-miss guarantees NON-EMPTY
    // retrieval whenever the scoped corpus holds any rows at all, so
    // `videoBlocks.length > 0` alone became ~always true and silently
    // cancelled the soft-freshness web grant for every ask. A widened result
    // is out-of-scope padding, not an answer, so it must NOT count as corpus
    // context for routing — otherwise "what's working for Duolingo
    // currently?" is answered from stale corpus items plus 8-18 irrelevant
    // citations.
    it("classifies with hasCorpusContext: false when the blocks came from a WIDENED retrieval", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-widened",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-widened",
        data: {
          askQueryId: "ask-widened",
          question: "what's working for Duolingo currently?",
          context: {
            videoBlocks: ['[1] Format "DM Challenge"', "[2] some other video"],
            widened: true,
          },
        },
      });

      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "what's working for Duolingo currently?",
        { hasVideoLinks: false, emptyCorpus: false, hasCorpusContext: false },
      );
    });

    // A job enqueued BEFORE the widened flag shipped carries no such key.
    // `undefined` must read as "not widened" — i.e. identical to the
    // pre-#1208 behaviour — not as "widened".
    it("treats a payload with no `widened` key as NOT widened (back-compat)", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-nowiden",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-nowiden",
        data: {
          askQueryId: "ask-nowiden",
          question: "most popular formats right now?",
          context: { videoBlocks: ['[1] Format "DM Challenge"'] },
        },
      });

      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "most popular formats right now?",
        { hasVideoLinks: false, emptyCorpus: false, hasCorpusContext: true },
      );
    });

    // An explicitly non-widened retrieval keeps the corpus-first veto.
    it("keeps hasCorpusContext: true when blocks came from a NON-widened retrieval", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-scoped",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-scoped",
        data: {
          askQueryId: "ask-scoped",
          question: "most popular formats right now?",
          context: {
            videoBlocks: ['[1] Format "DM Challenge"'],
            widened: false,
          },
        },
      });

      expect(classifyAskModelTierMock).toHaveBeenCalledWith(
        "most popular formats right now?",
        { hasVideoLinks: false, emptyCorpus: false, hasCorpusContext: true },
      );
    });

    // Widening cannot manufacture context out of nothing: zero blocks stays
    // false either way.
    it("stays hasCorpusContext: false when a widened retrieval still found nothing", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-widened-empty",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      await import("@/worker/inspiration-ask");

      await capturedWorkerArgs.processor!({
        id: "job-widened-empty",
        data: {
          askQueryId: "ask-widened-empty",
          question: "anything?",
          context: { videoBlocks: [], widened: true },
        },
      });

      expect(classifyAskModelTierMock).toHaveBeenCalledWith("anything?", {
        hasVideoLinks: false,
        emptyCorpus: false,
        hasCorpusContext: false,
      });
    });
  });

  describe("timeout budgets", () => {
    // 2026-07-31 gpt-5.6-luna resize: import the module's real constants
    // rather than hand-copying a literal — a hardcoded number here would
    // silently assert against a stale value the moment the module's sizing
    // changes again (see worker/inspiration-ask.ts's LLM_TIMEOUT_MS/
    // LLM_TIMEOUT_WEB_MS docstrings for the sizing rationale).
    //
    // "sized for max reasoning" in the names below is still literally true
    // after the effort dropped max -> high: the budgets were deliberately NOT
    // lowered, because no published TTFT figure for luna at `high` exists and
    // a max-sized budget remains a valid upper bound. They are backstops
    // against a wedged call, not latency targets.
    it("LOOKUP/CREATIVE use the non-web AbortSignal timeout (8 min, sized for gpt-5.6-luna max reasoning)", async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-timeout-1",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      const mod = await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-timeout-1",
        data: {
          askQueryId: "ask-timeout-1",
          question: "irrelevant",
          context: { videoBlocks: [] },
        },
      });
      expect(mod.LLM_TIMEOUT_MS).toBe(8 * 60 * 1000);
      expect(timeoutSpy).toHaveBeenCalledWith(mod.LLM_TIMEOUT_MS);
      timeoutSpy.mockRestore();
    });

    it("GENERATIVE uses the web AbortSignal timeout (12 min, sized for gpt-5.6-luna max reasoning + web_search round-trips)", async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("generative");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-timeout-2",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer.");
      const mod = await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-timeout-2",
        data: {
          askQueryId: "ask-timeout-2",
          question: "irrelevant",
          context: { videoBlocks: [] },
        },
      });
      expect(mod.LLM_TIMEOUT_WEB_MS).toBe(12 * 60 * 1000);
      expect(timeoutSpy).toHaveBeenCalledWith(mod.LLM_TIMEOUT_WEB_MS);
      timeoutSpy.mockRestore();
    });

    // F6 fix (cost-control): lockDuration used to be bit-for-bit equal to
    // the GENERATIVE LLM timeout — zero slack for the link-resolution phase
    // that runs BEFORE the LLM call, so a slow resolution could get a
    // healthy job marked stalled and redelivered, paying for a duplicate
    // OpenAI call. lockDuration must now exceed the worst-case TOTAL job
    // time (bounded link resolution + the longest LLM timeout).
    it("F6: BullMQ lockDuration exceeds worst-case link-resolution + LLM time, with real slack", async () => {
      const mod = await import("@/worker/inspiration-ask");
      const lockDuration = capturedWorkerArgs.opts?.lockDuration as number;

      // Whatever wall-clock budget the module bounds link resolution to, the
      // lock must cover MORE than the LLM timeout alone — the old, broken
      // relationship this fix closes was lockDuration === LLM_TIMEOUT_WEB_MS
      // (zero slack for the link-resolution phase that runs first).
      expect(lockDuration).toBeGreaterThan(mod.LLM_TIMEOUT_WEB_MS);
      const impliedLinkBudgetPlusSlack = lockDuration - mod.LLM_TIMEOUT_WEB_MS;
      // At least a real link-resolution budget (some positive minutes) PLUS
      // at least a minute of pure slack on top of that — not just a single
      // token millisecond bumped onto the old literal.
      expect(impliedLinkBudgetPlusSlack).toBeGreaterThanOrEqual(60_000 + 60_000);
      // Pin the exact derivation so a future edit can't silently shrink it
      // back toward equality without this test failing — imported from the
      // module, not hand-copied, so this can never assert against a stale
      // number.
      expect(lockDuration).toBe(
        mod.LINK_RESOLUTION_BUDGET_MS +
          mod.ASK_MAX_LLM_ROUNDS * mod.LLM_TIMEOUT_WEB_MS +
          mod.LOCK_SLACK_MS,
      );
      expect(lockDuration).toBe(mod.INSPIRATION_ASK_LOCK_DURATION_MS);
      // 2026-07-31 resize: 4 (link budget) + 12 (LLM, gpt-5.6-luna max) + 2
      // (slack) min = 18 min. Pinned as an absolute number too, so a change
      // to the derivation's inputs is a visible, deliberate test edit.
      //
      // 2026-08-16, and this IS that deliberate edit: the
      // `propose_planner_rows` tool loop makes one ask cost up to
      // ASK_MAX_LLM_ROUNDS (2) metered calls, each carrying its own
      // AbortSignal.timeout. A lock derived from ONE re-arms the exact F6 bug
      // this test guards — the job outlives its lock, BullMQ marks it stalled
      // and redelivers it, and the whole conversation is paid for twice.
      // 4 + 2x12 + 2 = 30 min.
      expect(lockDuration).toBe(30 * 60 * 1000);
    });
  });

  describe("F6: link-resolution wall-clock budget", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("answers WITHOUT the pasted link, reporting a timeout failure, when resolution exceeds the budget", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-link-timeout",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer without the pasted video.");
      askLinksMock.buildLinkNote.mockReturnValueOnce(
        "Note: 1 provided link could not be processed:\n" +
          "- https://www.tiktok.com/@a/video/1 — timed out resolving/transcribing this link",
      );
      // Simulate a link resolution that never settles within the budget —
      // e.g. a wedged yt-dlp download / Groq call with no timeout of its own.
      askLinksMock.resolveUserVideoLinks.mockReturnValueOnce(
        new Promise(() => {}),
      );
      await import("@/worker/inspiration-ask");

      const runPromise = capturedWorkerArgs.processor!({
        id: "job-link-timeout",
        data: {
          askQueryId: "ask-link-timeout",
          question: "What do you make of this?",
          context: { videoBlocks: [] },
          videoUrls: ["https://www.tiktok.com/@a/video/1"],
        },
      });

      // Advance past the link-resolution budget (well under lockDuration).
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      await runPromise;

      expect(askLinksMock.buildLinkNote).toHaveBeenCalledWith(
        [
          {
            url: "https://www.tiktok.com/@a/video/1",
            reason: "timed out resolving/transcribing this link",
          },
        ],
        0,
      );
      const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(updateCall.data.status).toBe("done");
      expect(updateCall.data.answer).toContain(
        "Answer without the pasted video.",
      );
    });

    it("does not wait for a slow resolveUserVideoLinks once it settles under the budget", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-link-fast",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer grounded in the pasted video.");
      askLinksMock.buildLinkNote.mockReturnValueOnce(null);
      askLinksMock.resolveUserVideoLinks.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  items: [
                    { url: "https://www.tiktok.com/@a/video/1", cached: false },
                  ],
                  failures: [],
                }),
              30_000,
            );
          }),
      );
      await import("@/worker/inspiration-ask");

      const runPromise = capturedWorkerArgs.processor!({
        id: "job-link-fast",
        data: {
          askQueryId: "ask-link-fast",
          question: "What do you make of this?",
          context: { videoBlocks: [] },
          videoUrls: ["https://www.tiktok.com/@a/video/1"],
        },
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await runPromise;

      const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(updateCall.data.answer).toBe(
        "Answer grounded in the pasted video.",
      );
    });
  });

  describe("error semantics", () => {
    it("throws when OPENAI_API_KEY is missing", async () => {
      delete process.env.OPENAI_API_KEY;
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-nokey",
        status: "pending",
        userId: "user-test",
      });
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-nokey",
          data: {
            askQueryId: "ask-nokey",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/OPENAI_API_KEY is not configured/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("throws with status + body tail on a non-OK HTTP response", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-http",
        status: "pending",
        userId: "user-test",
      });
      mockOpenAiHttpError(500, "boom internal");
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-http",
          data: {
            askQueryId: "ask-http",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/OpenAI Ask failed \(500\)[\s\S]*boom internal/);
    });

    it("throws a rate-limited-specific message on HTTP 429", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-ratelimit",
        status: "pending",
        userId: "user-test",
      });
      mockOpenAiHttpError(429, "rate limit exceeded");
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

    it("throws when the response has no usable output text", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-empty-answer",
        status: "pending",
        userId: "user-test",
      });
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ output: [], usage: {} }),
      });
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

    it("throws a timeout message when fetch aborts", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      classifyAskModelTierMock.mockReturnValueOnce("lookup");
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-timeout-err",
        status: "pending",
        userId: "user-test",
      });
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      fetchMock.mockRejectedValue(err);
      await import("@/worker/inspiration-ask");

      await expect(
        capturedWorkerArgs.processor!({
          id: "job-timeout-err",
          data: {
            askQueryId: "ask-timeout-err",
            question: "irrelevant",
            context: { videoBlocks: [] },
          },
        }),
      ).rejects.toThrow(/OpenAI Ask timed out after/);
    });
  });

  describe("user-provided video links", () => {
    beforeEach(() => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-5",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Answer grounded in the pasted video.");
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
      // The failed-link note reaches the MODEL, not only the finished answer.
      // A referenced ask has no corpus behind it, so a link that could not be
      // read leaves the model with less evidence than the creator thinks it
      // has; told nothing, it writes confidently around the gap and the
      // failure appears as a footnote underneath — which is what "it silently
      // used something else" feels like. (2026-08-23 owner report.)
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What do you make of https://www.tiktok.com/@a/video/1 ?",
        [],
        ["[Provided video 1] https://www.tiktok.com/@a/video/1"],
        "Note: 1 provided link could not be processed:\n- https://youtu.be/bad — private video",
      );
      expect(askLinksMock.buildLinkNote).toHaveBeenCalledWith(
        [{ url: "https://youtu.be/bad", reason: "private video" }],
        2,
      );
      const updateCall = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(updateCall.data.answer).toBe(
        "Answer grounded in the pasted video.\n\nNote: 1 provided link could not be processed:\n- https://youtu.be/bad — private video",
      );
    });

    it("persists the raw answer unchanged when there is nothing to note", async () => {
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

  /**
   * The 'failed' event handler owns the row's terminal state, and its
   * final-attempt predicate was off by one against the INSTALLED bullmq
   * (5.81.2):
   *
   *   - Job#moveToFailed does `this.attemptsMade += 1` as its LAST act.
   *   - Worker awaits moveToFailed and THEN emits 'failed' — on EVERY
   *     attempt, not just the final one.
   *   - Job#shouldRetryJob's own `attemptsMade + 1 < attempts` therefore reads
   *     the PRE-increment value, while this handler reads the POST-increment
   *     one.
   *
   * So `attemptsMade + 1 >= attempts` fired on the FIRST transient failure at
   * `attempts: 2` (lib/queue.ts) and wrote status:'failed' while the
   * 15s-backoff retry was still scheduled: the user saw a canned failure, the
   * retry then paid for a full LLM call nobody was polling for, and the
   * re-ask paid for a third.
   *
   * These tests drive the handler exactly as bullmq does — with the
   * post-increment attemptsMade.
   */
  describe("'failed' event handler — final-attempt predicate", () => {
    let errSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      prismaMock.trendAskQuery.update.mockResolvedValue({});
    });

    afterEach(() => {
      errSpy.mockRestore();
    });

    async function emitFailed(job: unknown) {
      await import("@/worker/inspiration-ask");
      const handler = capturedWorkerArgs.events.get("failed");
      expect(handler).toBeTypeOf("function");
      handler!(
        job,
        new Error("OpenAI Ask rate-limited — job will back off and retry"),
      );
    }

    it("does NOT mark the row failed on a first-attempt failure that BullMQ will still retry", async () => {
      await emitFailed({
        id: "job-retry-1",
        data: { askQueryId: "ask-retry-1" },
        // Post-increment value bullmq hands us for attempt 1 of 2.
        attemptsMade: 1,
        opts: { attempts: 2 },
      });

      expect(prismaMock.trendAskQuery.update).not.toHaveBeenCalled();
    });

    it("DOES mark the row failed once BullMQ has exhausted every attempt", async () => {
      await emitFailed({
        id: "job-retry-2",
        data: { askQueryId: "ask-retry-2" },
        // Post-increment value for attempt 2 of 2 — no retry is scheduled.
        attemptsMade: 2,
        opts: { attempts: 2 },
      });

      expect(prismaMock.trendAskQuery.update).toHaveBeenCalledWith({
        where: { id: "ask-retry-2" },
        data: {
          status: "failed",
          answer:
            "The research assistant ran into a problem answering this question. Please try again.",
        },
      });
    });

    it("marks the row failed on the only attempt when attempts is 1", async () => {
      await emitFailed({
        id: "job-single",
        data: { askQueryId: "ask-single" },
        attemptsMade: 1,
        opts: { attempts: 1 },
      });

      const call = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(call.where).toEqual({ id: "ask-single" });
      expect(call.data.status).toBe("failed");
    });

    it("treats a missing opts.attempts as a single attempt", async () => {
      await emitFailed({
        id: "job-noopts",
        data: { askQueryId: "ask-noopts" },
        attemptsMade: 1,
        opts: {},
      });

      expect(prismaMock.trendAskQuery.update).toHaveBeenCalled();
    });

    it("does nothing when the job itself is undefined", async () => {
      await emitFailed(undefined);
      expect(prismaMock.trendAskQuery.update).not.toHaveBeenCalled();
    });
  });

  /**
   * Orphaned-pending-row sweep. Nothing else in this repo converts a
   * stalled/lost ask back to a row state — a repo-wide search for
   * `prisma.trendAskQuery` finds 8 call sites and not one is a reaper — so
   * without this a row stranded by a Redis failure (the route commits the row
   * BEFORE `.add()`), a lost job, or a retry whose worker died mid-backoff
   * renders an eternal `pending` badge the user cannot distinguish from a slow
   * ask. Shipping it alongside the off-by-one fix above is deliberate: that
   * fix stops the over-eager handler from papering over case 3.
   */
  describe("orphaned pending-row sweep", () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    it("registers a cron under a Redis lock so only one replica sweeps per tick", async () => {
      const mod = await import("@/worker/inspiration-ask");

      expect(cronMock.schedule).toHaveBeenCalledWith(
        mod.ASK_ORPHAN_SWEEP_CRON,
        expect.any(Function),
      );
      expect(mod.ASK_ORPHAN_SWEEP_CRON).toBe("*/10 * * * *");

      // Drive the registered tick and assert it went through withCronLock.
      const tick = cronMock.schedule.mock.calls.at(-1)![1] as () => void;
      tick();
      await Promise.resolve();
      expect(withCronLockMock).toHaveBeenCalledWith(
        mod.ASK_ORPHAN_SWEEP_LOCK,
        mod.ASK_ORPHAN_SWEEP_LOCK_TTL_MS,
        expect.any(Function),
      );
      // The lock must expire well inside the tick interval, so a replica that
      // dies mid-sweep cannot hold it past the next tick.
      expect(mod.ASK_ORPHAN_SWEEP_LOCK_TTL_MS).toBeLessThan(10 * 60 * 1000);
    });

    // DERIVED, not hand-copied: `attempts` comes from the queue's own
    // defaultJobOptions, so raising it in lib/queue.ts widens this window
    // instead of arming the sweep to kill live retries.
    it("derives its staleness window from attempts x lockDuration + backoff margin", async () => {
      const mod = await import("@/worker/inspiration-ask");
      expect(mod.ASK_ORPHAN_AFTER_MS).toBe(
        2 * mod.INSPIRATION_ASK_LOCK_DURATION_MS +
          mod.ASK_ORPHAN_BACKOFF_MARGIN_MS,
      );
      // 2 x 18 min + 5 min = 41 min. Pinned absolutely too, so a change to the
      // derivation's inputs is a visible, deliberate test edit.
      //
      // 2026-08-16: 2 x 30 + 5 = 65 min, following the tool-loop lock resize
      // above. This window WIDENING is the safe direction and the reason it is
      // derived: the sweep must never terminate a row a live job can still
      // write, and a two-round job legitimately runs longer. The cost is that a
      // genuinely stranded row shows `pending` for up to 65 min rather than 41.
      expect(mod.ASK_ORPHAN_AFTER_MS).toBe(65 * 60 * 1000);
      // It must strictly exceed a single job's worst-case wall clock.
      expect(mod.ASK_ORPHAN_AFTER_MS).toBeGreaterThan(
        mod.INSPIRATION_ASK_LOCK_DURATION_MS,
      );
    });

    it("queries only pending rows older than the staleness window, bounded per tick", async () => {
      const mod = await import("@/worker/inspiration-ask");
      const now = new Date("2026-07-31T12:00:00.000Z");

      await mod.sweepOrphanedAskRows(now);

      expect(prismaMock.trendAskQuery.findMany).toHaveBeenCalledWith({
        where: {
          status: "pending",
          createdAt: {
            lt: new Date(now.getTime() - mod.ASK_ORPHAN_AFTER_MS),
          },
        },
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: mod.ASK_ORPHAN_SWEEP_BATCH,
      });
    });

    it("does nothing when no row is stale", async () => {
      const mod = await import("@/worker/inspiration-ask");
      prismaMock.trendAskQuery.findMany.mockResolvedValue([]);

      expect(await mod.sweepOrphanedAskRows(new Date())).toBe(0);
      expect(queueMock.inspirationAskQueue.getJob).not.toHaveBeenCalled();
      expect(prismaMock.trendAskQuery.updateMany).not.toHaveBeenCalled();
    });

    it("terminates a stale row whose job is gone (never enqueued, or aged out)", async () => {
      const mod = await import("@/worker/inspiration-ask");
      prismaMock.trendAskQuery.findMany.mockResolvedValue([{ id: "orphan-1" }]);
      queueMock.inspirationAskQueue.getJob.mockResolvedValue(undefined);

      expect(await mod.sweepOrphanedAskRows(new Date())).toBe(1);

      // Probed by the route's DETERMINISTIC jobId — that is what makes a
      // liveness probe possible instead of guessing from wall-clock age.
      expect(queueMock.inspirationAskQueue.getJob).toHaveBeenCalledWith(
        "ask-orphan-1",
      );
      expect(prismaMock.trendAskQuery.updateMany).toHaveBeenCalledWith({
        // Guarded on `pending` — a row that raced to `done` between the read
        // and the write is never clobbered with a canned failure.
        where: { id: "orphan-1", status: "pending" },
        data: {
          status: "failed",
          answer:
            "The research assistant ran into a problem answering this question. Please try again.",
        },
      });
    });

    it.each(["completed", "failed", "unknown"])(
      "terminates a stale row whose job is in the terminal state %s",
      async (state) => {
        const mod = await import("@/worker/inspiration-ask");
        prismaMock.trendAskQuery.findMany.mockResolvedValue([{ id: "term-1" }]);
        queueMock.inspirationAskQueue.getJob.mockResolvedValue({
          getState: async () => state,
        } satisfies FakeQueuedJob);

        expect(await mod.sweepOrphanedAskRows(new Date())).toBe(1);
        expect(prismaMock.trendAskQuery.updateMany).toHaveBeenCalled();
      },
    );

    // The age test ALONE is not safe: the worker runs at concurrency 1, so a
    // burst of asks legitimately parks a healthy row far past one job's
    // worst case. The job probe is what makes the sweep precise.
    it.each(["waiting", "active", "delayed", "prioritized", "waiting-children"])(
      "leaves a stale row alone while its job is still %s",
      async (state) => {
        const mod = await import("@/worker/inspiration-ask");
        prismaMock.trendAskQuery.findMany.mockResolvedValue([{ id: "live-1" }]);
        queueMock.inspirationAskQueue.getJob.mockResolvedValue({
          getState: async () => state,
        } satisfies FakeQueuedJob);

        expect(await mod.sweepOrphanedAskRows(new Date())).toBe(0);
        expect(prismaMock.trendAskQuery.updateMany).not.toHaveBeenCalled();
      },
    );

    // Fails SAFE toward inaction. Leaving a row pending reproduces today's
    // bug; wrongly failing one destroys a metered, already-paid-for answer
    // that is still in flight. Those are not symmetric.
    it("leaves the row alone when the queue probe throws (Redis unavailable)", async () => {
      const mod = await import("@/worker/inspiration-ask");
      prismaMock.trendAskQuery.findMany.mockResolvedValue([{ id: "redis-down" }]);
      queueMock.inspirationAskQueue.getJob.mockRejectedValue(
        new Error("ECONNREFUSED"),
      );

      expect(await mod.sweepOrphanedAskRows(new Date())).toBe(0);
      expect(prismaMock.trendAskQuery.updateMany).not.toHaveBeenCalled();
    });

    it("counts only rows the guarded update actually transitioned", async () => {
      const mod = await import("@/worker/inspiration-ask");
      prismaMock.trendAskQuery.findMany.mockResolvedValue([
        { id: "raced" },
        { id: "orphan" },
      ]);
      queueMock.inspirationAskQueue.getJob.mockResolvedValue(undefined);
      // "raced" flipped to `done` between the findMany and the updateMany —
      // the status predicate matches nothing, so it is not counted.
      prismaMock.trendAskQuery.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });

      expect(await mod.sweepOrphanedAskRows(new Date())).toBe(1);
      expect(prismaMock.trendAskQuery.updateMany).toHaveBeenCalledTimes(2);
    });
  });
  // ─── LINK-ONLY (owner report 2026-08-20) ──────────────────────────────────
  //
  // The route skipped retrieval because the question was about the pasted
  // video and nothing else, so the job arrives with an EMPTY context and
  // `linkOnly: true`. Two things then belong to the worker, and only to the
  // worker: telling the model the empty context is deliberate, and filling in
  // the Sources strip — the pasted video is not resolved to a row until the
  // lines above have run, so the route had nothing to persist.
  describe("link-only asks", () => {
    const LINK = "https://www.instagram.com/p/DcUI7_MSZJ0/";

    async function runLinkOnly(data: Record<string, unknown> = {}) {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-link-only",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("Here is the transcript.");
      askLinksMock.resolveUserVideoLinks.mockResolvedValueOnce({
        items: [{ url: LINK, cached: true }],
        failures: [],
      });
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-link-only",
        data: {
          askQueryId: "ask-link-only",
          question: "can you give me the transcript of this video " + LINK,
          context: { citations: [], videoBlocks: [], contextBlocks: [] },
          videoUrls: [LINK],
          linkOnly: true,
          ...data,
        },
      });
      return prismaMock.trendAskQuery.update.mock.calls[0][0];
    }

    it("writes citations for the resolved links, so the Sources strip shows the pasted video", async () => {
      const update = await runLinkOnly();

      expect(askLinksMock.userVideoCitations).toHaveBeenCalledWith([
        { url: LINK, cached: true },
      ]);
      expect(update.data.status).toBe("done");
      expect(update.data.citations).toEqual([
        { kind: "video", index: 1, postUrl: LINK },
      ]);
    });

    it("tells the model the empty context was deliberate, not an empty corpus", async () => {
      await runLinkOnly();

      // The context note is the prompt's fourth argument.
      const [, videoBlocks, userVideoBlocks, contextNote] =
        buildAskUserPromptMock.mock.calls[0] as unknown as [
          string,
          string[],
          string[],
          string | undefined,
        ];
      expect(contextNote).toBe(askLinkOnlyNoteMock.value);
      // The opposite note would invite the web back in — the exact unrelated
      // grounding that skipping retrieval removed.
      expect(contextNote).not.toContain(askEmptyCorpusNoteMock.value);
      // Zero corpus blocks, but the pasted transcript still reaches the model.
      expect(videoBlocks).toEqual([]);
      expect(userVideoBlocks).toHaveLength(1);
    });

    it("still runs link resolution HERE, on the worker — never on the Vercel route", async () => {
      // transcribeFromMedia's heavy path needs yt-dlp, which only Railway has.
      // Skipping retrieval changed WHERE grounding comes from, not WHERE the
      // pasted link is fetched.
      await runLinkOnly();
      expect(askLinksMock.resolveUserVideoLinks).toHaveBeenCalledWith([LINK]);
    });

    it("a per-link failure still surfaces as a deterministic note, not a dead ask", async () => {
      askLinksMock.buildLinkNote.mockReturnValueOnce("Note: 1 provided link…");
      const update = await runLinkOnly();

      expect(update.data.status).toBe("done");
      expect(update.data.answer).toContain("Note: 1 provided link…");
    });

    // ─── The un-fetchable reference (2026-08-23) ─────────────────────────
    // *"A silent fallback is what makes this feel broken."* When the ONLY
    // referenced video cannot be read, the honest outcome is an answer that
    // says so and a Sources strip that stays empty — never a quiet slide back
    // onto the corpus.
    it("a referenced video that cannot be fetched is REPORTED, never swapped for corpus videos", async () => {
      featureFlags.INSPIRATION_ASK_DISABLED = false;
      prismaMock.trendAskQuery.findUnique.mockResolvedValue({
        id: "ask-dead-link",
        status: "pending",
        userId: "user-test",
      });
      prismaMock.trendAskQuery.update.mockResolvedValue({});
      mockOpenAiSuccess("I could not read that video.");
      askLinksMock.resolveUserVideoLinks.mockResolvedValueOnce({
        items: [],
        failures: [{ url: LINK, reason: "private video" }],
      });
      askLinksMock.buildLinkNote.mockReturnValueOnce(
        "Note: 1 provided link could not be processed:\n- " +
          LINK +
          " — private video",
      );
      askLinksMock.userVideoCitations.mockReturnValueOnce([]);
      await import("@/worker/inspiration-ask");
      await capturedWorkerArgs.processor!({
        id: "job-dead-link",
        data: {
          askQueryId: "ask-dead-link",
          question: "make me a script based on this video " + LINK,
          context: { citations: [], videoBlocks: [], contextBlocks: [] },
          videoUrls: [LINK],
          linkOnly: true,
        },
      });

      const [, videoBlocks, userVideoBlocks, contextNote] =
        buildAskUserPromptMock.mock.calls[0] as unknown as [
          string,
          string[],
          string[],
          string | undefined,
        ];
      // Nothing was read, and nothing was substituted for it.
      expect(userVideoBlocks).toEqual([]);
      expect(videoBlocks).toEqual([]);
      // The model is TOLD, before it writes, that the link failed.
      expect(contextNote).toContain("could not be processed");
      expect(contextNote).toContain(askLinkOnlyNoteMock.value);

      const update = prismaMock.trendAskQuery.update.mock.calls[0][0];
      expect(update.data.status).toBe("done");
      expect(update.data.answer).toContain("could not be processed");
      // An empty Sources strip is the truth here. A citation would claim a
      // source the answer never read.
      expect(update.data.citations).toEqual([]);
    });

    it("a NORMAL retrieved ask never has its citations touched by the worker", async () => {
      // The route owns that column everywhere except the link-only path.
      // Overwriting it here would erase the pgvector citations, which are
      // ephemeral and cannot be re-derived.
      const update = await runLinkOnly({
        linkOnly: undefined,
        context: {
          citations: [{ kind: "video", index: 1 }],
          videoBlocks: ["[1] …"],
          contextBlocks: ["[1] …"],
        },
      });

      expect(update.data).not.toHaveProperty("citations");
      expect(askLinksMock.userVideoCitations).not.toHaveBeenCalled();
    });
  });

});

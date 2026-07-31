/**
 * Tests for worker/inspiration-ask.ts — OpenAI Responses Ask path
 * (2026-07-27: swapped off the Claude Code CLI / subscription billing).
 *
 * Covers:
 *   - INSPIRATION_ASK_DISABLED kill-switch (queue hygiene preserved)
 *   - Successful answer write-back (citations column never clobbered)
 *   - Tier → web_search tool grant (generative only)
 *   - Timeout budgets via AbortSignal.timeout
 *   - Error semantics (missing key, HTTP failure, rate limit, empty answer)
 *   - corpusEmpty routing + user-provided video links
 *
 * Mocking: stub bullmq/redis/alerts so importing the worker module doesn't
 * connect to anything; capture the processor passed to `new Worker(...)`.
 * `fetch` is mocked for the OpenAI Responses call.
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

  it("logs the disabled message and returns without touching Prisma or OpenAI when a job is processed", async () => {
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
    expect(prismaMock.trendAskQuery.update).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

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
        mod.LINK_RESOLUTION_BUDGET_MS + mod.LLM_TIMEOUT_WEB_MS + mod.LOCK_SLACK_MS,
      );
      expect(lockDuration).toBe(mod.INSPIRATION_ASK_LOCK_DURATION_MS);
      // 2026-07-31 resize: 4 (link budget) + 12 (LLM, gpt-5.6-luna max) + 2
      // (slack) min = 18 min. Pinned as an absolute number too, so a change
      // to the derivation's inputs is a visible, deliberate test edit.
      expect(lockDuration).toBe(18 * 60 * 1000);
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
      expect(buildAskUserPromptMock).toHaveBeenCalledWith(
        "What do you make of https://www.tiktok.com/@a/video/1 ?",
        [],
        ["[Provided video 1] https://www.tiktok.com/@a/video/1"],
        undefined,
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
});

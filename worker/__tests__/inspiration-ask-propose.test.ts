/**
 * `propose_planner_rows` — the research agent's ONE write-shaped tool.
 *
 * Two properties, both reproduced RED before the tool existed:
 *
 *   ① THE AGENT CAN PROPOSE AT ALL. A PRO/MAX ask that cites videos is handed
 *      the tool, its call is executed, and a real proposal lands in the store
 *      with the store's OWN refs. Before this shipped the worker made one
 *      single-shot call with no `tools` at all, so there was no channel for a
 *      proposal to come back through and this suite failed on "no tool
 *      offered".
 *
 *   ② A REF OUTSIDE THE CITED SET IS REFUSED, NEVER DROPPED. The safety
 *      argument for indices-not-ids is only true if an index the prompt never
 *      printed is a REFUSAL. Reproduced by making the executor filter unknown
 *      refs and keep the rest: the proposal is then stored with a subset the
 *      answer did not describe, and this suite catches it.
 *
 * ⚠️ THE REAL `lib/inspiration/ask-proposal.ts` RUNS HERE, against an in-memory
 * Redis. Stubbing the store would stub out the ref minting, which is the thing
 * the model is not allowed to control.
 *
 * ⚠️ NO REAL LLM AND NO DATABASE. `fetch` is mocked per round; Prisma is an
 * in-memory stub. The worker's own module-load side effects (BullMQ Worker,
 * node-cron) are stubbed exactly as worker/__tests__/inspiration-ask.test.ts
 * does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const featureFlags = vi.hoisted(() => ({ INSPIRATION_ASK_DISABLED: false }));
vi.mock("@/lib/feature-flags", () => featureFlags);

const capturedWorkerArgs = vi.hoisted(() => ({
  processor: undefined as ((job: unknown) => unknown) | undefined,
  opts: undefined as Record<string, unknown> | undefined,
}));

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(
      _name: string,
      processor: (job: unknown) => unknown,
      opts?: Record<string, unknown>,
    ) {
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

vi.mock("node-cron", () => {
  const m = { schedule: vi.fn(() => ({ stop: vi.fn() })) };
  return { default: m, ...m };
});
vi.mock("@/lib/cron-lock", () => ({ withCronLock: vi.fn() }));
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

/** The in-memory Redis the REAL proposal store writes into. */
const kv = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
  }),
}));

const db = vi.hoisted(() => ({
  /** Rows the hydration read can see, keyed by id. */
  trendVideos: [] as Array<{ id: string; postedAt: Date | null; transcript: string | null }>,
  campaigns: [] as Array<{ id: string; name: string }>,
  /** Every `campaign.findMany` where-clause, so tenancy scoping is provable. */
  campaignQueries: [] as unknown[],
  answer: null as string | null,
}));
const prismaMock = vi.hoisted(() => ({
  trendAskQuery: {
    findUnique: vi.fn(async () => ({
      id: "ask-1",
      status: "pending",
      userId: "creator-1",
    })),
    findMany: vi.fn(async () => []),
    update: vi.fn(async ({ data }: { data: { answer: string } }) => {
      db.answer = data.answer;
      return { id: "ask-1" };
    }),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  trendVideo: {
    findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      db.trendVideos.filter((v) => where.id.in.includes(v.id)),
    ),
  },
  publicCreatorVideo: { findMany: vi.fn(async () => []) },
  campaign: {
    findMany: vi.fn(async (args: { where: unknown }) => {
      db.campaignQueries.push(args.where);
      return db.campaigns;
    }),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: {
    add: vi.fn(),
    getJob: vi.fn(),
    defaultJobOptions: { attempts: 2 },
  },
}));

const classifyAskModelTierMock = vi.hoisted(() =>
  vi.fn(() => "lookup" as "generative" | "creative" | "lookup"),
);
vi.mock("@/lib/inspiration/ask", () => ({
  buildAskSystemPrompt: () => "system prompt",
  buildAskUserPrompt: (q: string) => `user prompt: ${q}`,
  classifyAskModelTier: classifyAskModelTierMock,
  ASK_EMPTY_CORPUS_NOTE: "EMPTY",
}));

vi.mock("@/lib/inspiration/ask-links", () => ({
  resolveUserVideoLinks: vi.fn(async () => ({ items: [], failures: [] })),
  formatUserVideoBlock: vi.fn(() => "block"),
  buildLinkNote: vi.fn(() => null as string | null),
}));

const meterUsageMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));
vi.mock("@/lib/usage/attribution", () => ({
  systemAttributionKey: (r: string) => `system:${r}`,
  userAttributionKey: (id: string) => `user:${id}`,
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal("fetch", fetchMock);

// The REAL store runs in this suite (`@/lib/inspiration/ask-proposal` is not
// mocked), so this is the same ceiling the tool clamps against — asserted, not
// re-typed as a literal that could drift.
const { MAX_ASK_PROPOSAL_PER_DAY } = await import("@/lib/inspiration/ask-proposal");

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** Three VIDEO citations, numbered exactly as the prompt prints them. */
function citations() {
  return [1, 2, 3].map((index) => ({
    kind: "video" as const,
    index,
    trendVideoId: `trend-${index}`,
    postUrl: `https://tiktok.com/v/${index}`,
    platform: "TIKTOK",
    creatorHandle: `c${index}`,
    hook: null,
    format: null,
    thumbnailUrl: `https://cdn/${index}.jpg`,
    viewCount: 100,
    likeCount: 1,
    source: "TREND_VIDEO" as const,
  }));
}

function job(
  overrides: { context?: Record<string, unknown> } & Record<string, unknown> = {},
) {
  const { context, ...rest } = overrides;
  return {
    id: "job-1",
    data: {
      askQueryId: "ask-1",
      question: "plan these for me",
      ...rest,
      context: {
        citations: citations(),
        videoBlocks: ["[1] a", "[2] b", "[3] c"],
        contextBlocks: ["[1] a", "[2] b", "[3] c"],
        widened: false,
        canPropose: true,
        ...context,
      },
    },
  };
}

/** Round 1 emits the tool call; round 2 writes the prose. */
function mockToolThenAnswer(args: unknown, answer = "Here are the videos.") {
  fetchMock
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          output: [
            {
              type: "function_call",
              call_id: "call_1",
              name: "propose_planner_rows",
              arguments: JSON.stringify(args),
            },
          ],
          usage: { input_tokens: 100, output_tokens: 40 },
        }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          output_text: answer,
          usage: { input_tokens: 200, output_tokens: 60 },
        }),
    });
}

/** The body of the Nth `fetch` the worker made. */
function requestBody(n: number): Record<string, unknown> {
  return JSON.parse(fetchMock.mock.calls[n]![1].body as string);
}

/** The single proposal the real store wrote, parsed back out of Redis. */
function storedProposal() {
  const entry = [...kv.entries()].find(
    ([k]) => k.startsWith("ask-proposal:") && !k.endsWith(":applied"),
  );
  return entry ? JSON.parse(entry[1]) : null;
}

async function runJob(j: unknown) {
  const mod = await import("@/worker/inspiration-ask");
  await capturedWorkerArgs.processor!(j);
  return mod;
}

describe("propose_planner_rows", () => {
  const prevKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    // `clearAllMocks` does NOT drain a `mockResolvedValueOnce` queue, so a
    // test that throws before consuming its rounds would hand them to the NEXT
    // test and make round counts meaningless. Reset the transport outright.
    fetchMock.mockReset();
    kv.clear();
    db.trendVideos = [
      { id: "trend-1", postedAt: new Date("2026-08-01T00:00:00Z"), transcript: "hello there" },
      { id: "trend-2", postedAt: null, transcript: "   " },
      { id: "trend-3", postedAt: new Date("2026-08-02T00:00:00Z"), transcript: null },
    ];
    db.campaigns = [];
    db.campaignQueries = [];
    db.answer = null;
    process.env.OPENAI_API_KEY = "sk-test";
    classifyAskModelTierMock.mockReturnValue("lookup");
    prismaMock.trendAskQuery.findUnique.mockResolvedValue({
      id: "ask-1",
      status: "pending",
      userId: "creator-1",
    } as never);
  });

  afterEach(() => {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
  });

  // ═════════════════════════════════════════════════════════════════════════
  // ① THE AGENT CAN PROPOSE
  // ═════════════════════════════════════════════════════════════════════════

  it("offers the tool to a PRO/MAX ask that has citations", async () => {
    mockToolThenAnswer({ refs: [1, 3] });
    await runJob(job());

    const tools = requestBody(0).tools as Array<{ name?: string }>;
    expect(tools.map((t) => t.name)).toContain("propose_planner_rows");
  });

  it("executes the call and stores a real proposal, with the STORE's refs", async () => {
    mockToolThenAnswer({ refs: [1, 3] });
    await runJob(job());

    const proposal = storedProposal();
    expect(proposal).not.toBeNull();
    expect(proposal.userId).toBe("creator-1");
    expect(proposal.items).toHaveLength(2);
    expect(proposal.items.map((i: { videoId: string }) => i.videoId)).toEqual([
      "trend-1",
      "trend-3",
    ]);
    // Refs are minted `${proposalId}:${i}` BY THE STORE — the model never
    // supplies one, which is why a client cannot re-point a confirmation.
    expect(proposal.items.map((i: { ref: string }) => i.ref)).toEqual([
      `${proposal.id}:0`,
      `${proposal.id}:1`,
    ]);
  });

  it("hands the proposal id to the browser on the answer, as a marker", async () => {
    mockToolThenAnswer({ refs: [2] }, "Two looks strong.");
    await runJob(job());

    const { extractAskProposalMarker } = await import(
      "@/lib/inspiration/ask-intent"
    );
    const parsed = extractAskProposalMarker(db.answer);
    expect(parsed.proposalId).toBe(storedProposal().id);
    // …and the marker never reaches the reader.
    expect(parsed.text).toBe("Two looks strong.");
  });

  it("reads postedAt and hasScript back from the source rows, not from the model", async () => {
    mockToolThenAnswer({ refs: [1, 2, 3] });
    await runJob(job());

    const items = storedProposal().items as Array<{
      postedAt: string | null;
      hasScript: boolean;
    }>;
    expect(items[0]).toMatchObject({
      postedAt: "2026-08-01T00:00:00.000Z",
      hasScript: true,
    });
    // A whitespace-only transcript is not a script.
    expect(items[1]).toMatchObject({ postedAt: null, hasScript: false });
    expect(items[2]).toMatchObject({ hasScript: false });
  });

  // ═════════════════════════════════════════════════════════════════════════
  // ② A REF OUTSIDE THE CITED SET IS REFUSED, NOT DROPPED
  // ═════════════════════════════════════════════════════════════════════════

  it("refuses a ref the prompt never printed, and stores NOTHING", async () => {
    mockToolThenAnswer({ refs: [1, 99] });
    await runJob(job());

    // ⛳ Not "1 was planned and 99 ignored" — nothing at all.
    expect(storedProposal()).toBeNull();
    expect(db.answer).not.toMatch(/ripple-proposal/);

    // …and the model is TOLD, inside the round trip it was going to spend
    // anyway, so it can write an honest answer instead of claiming a plan.
    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = followUp.find((i) => i.type === "function_call_output")!;
    expect(JSON.parse(output.output)).toMatchObject({
      ok: false,
      error: "unknown_refs",
    });
    expect(output.output).toContain("99");
  });

  it("refuses a ref that cites a CREATOR — not every citation is plannable", async () => {
    mockToolThenAnswer({ refs: [1, 2] });
    await runJob(
      job({
        context: {
          citations: [
            citations()[0],
            {
              kind: "creator",
              index: 2,
              creatorId: "pc-1",
              platform: "TIKTOK",
              username: "someone",
              displayName: null,
              profilePicUrl: null,
              followerCount: null,
              videoCount: 3,
              nicheName: null,
            },
          ],
          videoBlocks: ["[1] a", "[2] b"],
          contextBlocks: ["[1] a", "[2] b"],
          widened: false,
          canPropose: true,
        },
      }),
    );

    expect(storedProposal()).toBeNull();
  });

  it("refuses a non-integer ref rather than coercing it", async () => {
    mockToolThenAnswer({ refs: ["1"] });
    await runJob(job());

    expect(storedProposal()).toBeNull();
    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = followUp.find((i) => i.type === "function_call_output")!;
    expect(JSON.parse(output.output).error).toBe("bad_refs");
  });

  it("still answers when the proposal is refused — a bad tool call is not a failed ask", async () => {
    mockToolThenAnswer({ refs: [42] }, "I could not add those.");
    await runJob(job());

    expect(db.answer).toBe("I could not add those.");
    expect(prismaMock.trendAskQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "done" }) }),
    );
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE GRANT — LITE CAN LOOK, PRO/MAX CAN ACT
  // ═════════════════════════════════════════════════════════════════════════

  it("does NOT offer the tool when the caller may not act (LITE)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ output_text: "Answer.", usage: {} }),
    });
    await runJob(job({ context: { canPropose: false } }));

    expect(requestBody(0).tools).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1); // and no second round trip
  });

  it("does NOT offer the tool when there is nothing cited to propose from", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ output_text: "Answer.", usage: {} }),
    });
    await runJob(
      job({
        context: {
          citations: [],
          videoBlocks: [],
          contextBlocks: [],
          widened: false,
          canPropose: true,
        },
      }),
    );

    expect(requestBody(0).tools).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE LOOP IS CAPPED AT ONE EXTRA ROUND TRIP
  // ═════════════════════════════════════════════════════════════════════════

  it("spends exactly two calls, and the second cannot be offered the tool again", async () => {
    mockToolThenAnswer({ refs: [1] });
    await runJob(job());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Structural cap: round 2 has no propose tool to call, so there is no
    // round 3 to bound with a counter.
    expect(requestBody(1).tools).toBeUndefined();
  });

  it("costs ONE call when the model just answers", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({ output_text: "Answer.", usage: { input_tokens: 5 } }),
    });
    await runJob(job());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.answer).toBe("Answer.");
  });

  // ═════════════════════════════════════════════════════════════════════════
  // METERING IS PER ROUND
  // ═════════════════════════════════════════════════════════════════════════

  it("meters BOTH rounds — two rounds billed as one is a wrong cost line", async () => {
    mockToolThenAnswer({ refs: [1] });
    await runJob(job());

    const outputs = meterUsageMock.mock.calls
      .map((c) => c[0])
      .filter((u) => u.unit === "output_token");
    expect(outputs.map((u) => u.quantity)).toEqual([40, 60]);

    const inputs = meterUsageMock.mock.calls
      .map((c) => c[0])
      .filter((u) => u.unit === "input_token");
    expect(inputs.map((u) => u.quantity)).toEqual([100, 200]);
    expect(inputs.every((u) => u.userId === "creator-1")).toBe(true);
  });

  it("meters web_search per round it was actually granted, not per tier", async () => {
    classifyAskModelTierMock.mockReturnValue("generative");
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            output: [
              { type: "web_search_call" },
              {
                type: "function_call",
                call_id: "call_1",
                name: "propose_planner_rows",
                arguments: JSON.stringify({ refs: [1] }),
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            output: [
              { type: "web_search_call" },
              { type: "web_search_call" },
              { type: "message", content: [{ type: "output_text", text: "Done." }] },
            ],
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
      });
    await runJob(job());

    const searches = meterUsageMock.mock.calls
      .map((c) => c[0])
      .filter((u) => u.unit === "web_search_call");
    expect(searches.map((u) => u.quantity)).toEqual([1, 2]);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // campaignName IS MATCHED SERVER-SIDE, AGAINST THE CALLER'S OWN DEALS
  // ═════════════════════════════════════════════════════════════════════════

  it("resolves a named deal only from deals the CALLER owns", async () => {
    db.campaigns = [{ id: "camp-mine", name: "Phrasly" }];
    mockToolThenAnswer({ refs: [1], campaignName: "  phrasly " });
    await runJob(job());

    expect(storedProposal().campaignId).toBe("camp-mine");
    // Tenancy is enforced by the QUERY, not by trusting the name.
    expect(db.campaignQueries[0]).toMatchObject({
      userId: "creator-1",
      archivedAt: null,
    });
  });

  it("plans with NO deal when the model names one the caller does not own", async () => {
    db.campaigns = [{ id: "camp-mine", name: "Phrasly" }];
    mockToolThenAnswer({ refs: [1], campaignName: "Somebody Else's Deal" });
    await runJob(job());

    // The rows are still proposed — but attached to nothing, and the model is
    // told to say so rather than the wrong deal being guessed at.
    expect(storedProposal().campaignId).toBeNull();
    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = JSON.parse(
      followUp.find((i) => i.type === "function_call_output")!.output,
    );
    expect(output.campaignMatched).toBe(false);
    expect(output.note).toMatch(/no deal of theirs is called/i);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE SCHEDULE — REPORTED HONESTLY IN BOTH DIRECTIONS
  //
  // ⚠️ THIS BLOCK REPLACED A TEST THAT PINNED `scheduleApplied: false`
  // UNCONDITIONALLY. That was never a property worth keeping — it WAS the gap:
  // the tool took a start date and a per-day rate and applied neither, and the
  // assertion existed only to stop the ANSWER promising what the button would
  // not do. The proposal now carries the schedule and `expandProposalItems`
  // writes it, so the property that matters is the one below — `scheduleApplied`
  // is true exactly when the confirm door will really honour it, and the
  // refusal branch is still pinned, immediately after.
  //
  // ⛳ DATES ARE COMPUTED, NEVER LITERALS. The test this replaced said
  // "2026-09-01", which silently becomes a PAST date on 2026-09-02 and would
  // have flipped the suite onto the other branch without anyone touching it.
  // ═════════════════════════════════════════════════════════════════════════

  /** A `YYYY-MM-DD` `n` days from now. Negative is in the past. */
  function daysOut(n: number): string {
    const d = new Date(Date.now() + n * 86_400_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }

  it("stores a usable start date and rate, and tells the model it may say so", async () => {
    const startDate = daysOut(7);
    mockToolThenAnswer({ refs: [1], startDate, perDay: 3 });
    await runJob(job());

    // On the BLOB — the only copy the confirm door reads.
    expect(storedProposal().schedule).toEqual({ startDate, perDay: 3 });

    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = JSON.parse(
      followUp.find((i) => i.type === "function_call_output")!.output,
    );
    expect(output.scheduleApplied).toBe(true);
    expect(output.schedule).toEqual({ startDate, perDay: 3 });
    expect(output.note).toContain(startDate);
  });

  it("refuses a PAST start date, stores none, and forbids the promise", async () => {
    mockToolThenAnswer({ refs: [1], startDate: daysOut(-1), perDay: 3 });
    await runJob(job());

    // ⛔ The rows are still proposed. Only the SCHEDULE is refused, and it is
    // refused rather than clamped forward onto a day nobody asked for.
    expect(storedProposal().items).toHaveLength(1);
    expect(storedProposal().schedule).toBeNull();

    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = JSON.parse(
      followUp.find((i) => i.type === "function_call_output")!.output,
    );
    expect(output.scheduleApplied).toBe(false);
    expect(output.schedule).toBeNull();
    expect(output.note).toMatch(/not a future date/i);
    expect(output.note).toMatch(/do not promise/i);
  });

  it("clamps an absurd perDay rather than refusing the whole schedule", async () => {
    const startDate = daysOut(7);
    mockToolThenAnswer({ refs: [1], startDate, perDay: 999 });
    await runJob(job());

    // A rate is not a promise about a named day, so it is capped, not refused —
    // and the capped value is what is stored, shown and scheduled.
    expect(storedProposal().schedule).toEqual({
      startDate,
      perDay: MAX_ASK_PROPOSAL_PER_DAY,
    });
  });

  it("stores a named phase and tells the model the stage that was actually kept", async () => {
    mockToolThenAnswer({ refs: [1], phase: "POSTED" });
    await runJob(job());

    expect(storedProposal().phase).toBe("POSTED");
    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = JSON.parse(
      followUp.find((i) => i.type === "function_call_output")!.output,
    );
    expect(output.phase).toBe("POSTED");
    expect(output.note).toMatch(/POSTED/i);
    expect(output.note).toMatch(/already published/i);
  });

  it("clamps garbage phase to NOT_STARTED and still stores the rows", async () => {
    mockToolThenAnswer({ refs: [1], phase: "SHIPPED" });
    await runJob(job());

    expect(storedProposal().items).toHaveLength(1);
    expect(storedProposal().phase).toBe("NOT_STARTED");
    const followUp = requestBody(1).input as Array<Record<string, string>>;
    const output = JSON.parse(
      followUp.find((i) => i.type === "function_call_output")!.output,
    );
    expect(output.ok).toBe(true);
    expect(output.phase).toBe("NOT_STARTED");
    expect(output.note).not.toMatch(/SHIPPED/);
  });

  it("omitting phase stores NOT_STARTED", async () => {
    mockToolThenAnswer({ refs: [1] });
    await runJob(job());
    expect(storedProposal().phase).toBe("NOT_STARTED");
  });

  // ═════════════════════════════════════════════════════════════════════════
  // THE LOCK COVERS THE LOOP
  // ═════════════════════════════════════════════════════════════════════════

  it("holds the BullMQ lock past every round it may spend", async () => {
    const mod = await import("@/worker/inspiration-ask");

    expect(capturedWorkerArgs.opts!.lockDuration).toBe(
      mod.INSPIRATION_ASK_LOCK_DURATION_MS,
    );
    expect(mod.INSPIRATION_ASK_LOCK_DURATION_MS).toBeGreaterThan(
      mod.LINK_RESOLUTION_BUDGET_MS +
        mod.ASK_MAX_LLM_ROUNDS * mod.LLM_TIMEOUT_WEB_MS,
    );
  });
});

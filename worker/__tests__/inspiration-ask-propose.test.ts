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
  // The unplan tool's removal candidates. Empty: this suite is the ADD path,
  // and `listRemovableRows` runs on every canPropose ask now.
  scheduledPost: { findMany: vi.fn(async () => []) },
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
  ASK_LINK_ONLY_NOTE: "LINK_ONLY",
}));

vi.mock("@/lib/inspiration/ask-links", () => ({
  resolveUserVideoLinks: vi.fn(async () => ({ items: [], failures: [] })),
  formatUserVideoBlock: vi.fn(() => "block"),
  buildLinkNote: vi.fn(() => null as string | null),
  userVideoCitations: vi.fn(() => []),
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
const { MAX_ASK_PROPOSAL_PER_DAY, proposalSchedule } = await import(
  "@/lib/inspiration/ask-proposal"
);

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
      /**
       * ⛳ THE GRANT LIVES ON THE JOB, NOT ON THE RETRIEVAL CONTEXT.
       *
       * `canPropose` is set by `POST /api/inspiration/ask` behind
       * `requireMaxUser()` and rides on `InspirationAskJobData` itself
       * (lib/queue.ts) — it is an ENTITLEMENT, not a property of what
       * retrieval found, and the worker reads `job.data.canPropose`. This
       * suite used to nest it inside `context`, where the worker never looks,
       * so every case here silently ran as an un-granted ask.
       */
      canPropose: true,
      ...rest,
      context: {
        citations: citations(),
        videoBlocks: ["[1] a", "[2] b", "[3] c"],
        contextBlocks: ["[1] a", "[2] b", "[3] c"],
        widened: false,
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

/** The tool result the worker handed back to the model on round 2. */
function toolOutput(): Record<string, unknown> {
  const followUp = requestBody(1).input as Array<Record<string, string>>;
  return JSON.parse(
    followUp.find((i) => i.type === "function_call_output")!.output,
  ) as Record<string, unknown>;
}

/** `propose_planner_rows` exactly as it was offered on round 1, if it was. */
function proposeToolOffered() {
  const tools = requestBody(0).tools as
    | Array<{
        name?: string;
        description?: string;
        parameters?: { properties?: Record<string, unknown> };
      }>
    | undefined;
  return tools?.find((t) => t.name === "propose_planner_rows");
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
    // ⛳ `referenceType` + `referenceId`, not V2's bare `videoId`: ONE shape
    // now covers both corpora (TrendVideo and PublicCreatorVideo) and a
    // pasted link, so there is no second attach door. The IDS are still the
    // ones the citations carried — the model named positions, never ids.
    expect(
      proposal.items.map((i: { referenceId: string }) => i.referenceId),
    ).toEqual(["trend-1", "trend-3"]);
    expect(
      proposal.items.map((i: { referenceType: string }) => i.referenceType),
    ).toEqual(["TREND_VIDEO", "TREND_VIDEO"]);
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
    await runJob(job({ canPropose: false }));

    expect(requestBody(0).tools).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1); // and no second round trip
  });

  it("does NOT offer the ADD tool when there is nothing cited to propose from — but unplan stays on the table", async () => {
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
        },
      }),
    );

    // ⛳ THE GRANT IS NOW PER TOOL, NOT PER ASK. `propose_planner_rows` still
    // needs something to attach — handing the model a tool whose every call
    // would be refused buys nothing but a wasted round trip, which is the
    // property this case has always pinned.
    const names = (requestBody(0).tools as Array<{ name?: string }>).map(
      (t) => t.name,
    );
    expect(names).not.toContain("propose_planner_rows");
    // …and `unplan_planner_rows` is granted anyway, deliberately: withholding
    // it on an empty printed list is how the model learned to answer "I can
    // only propose new rows" to a clear/detach question. An empty list is an
    // honest tool RESULT, not a missing capability.
    expect(names).toContain("unplan_planner_rows");
    expect(fetchMock).toHaveBeenCalledTimes(1); // and still no second round trip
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
      // ⛳ AND NOT A MASTER. An admin-owned group TEMPLATE with the same name
      // is not a deal of theirs: the planner builds its deal <select> from
      // `GET /api/campaigns`, which excludes masters, so a master id renders
      // as a value that is not among its own options and groups as
      // uncategorized. This is the one write path that used to miss the rule.
      isMaster: false,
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
  // THE CADENCE — AND THE START DAY THAT IS NO LONGER THE MODEL'S TO PROMISE
  //
  // ⚠️ RE-EXPRESSED AGAINST THE MERGED FLOW (2026-08-26), NOT WEAKENED.
  //
  // V2 gave the tool a `startDate` and a `phase` argument, normalised them out
  // of untrusted model JSON (`normalizeProposalSchedule` /
  // `normalizeProposalPhase`) and stored them on the blob for the confirm door
  // to expand. Production went the other way and won the merge: the INSTANTS
  // are computed once when the proposal is minted (`proposalSchedule`,
  // lib/inspiration/ask-proposal.ts) and stored per item, so the card prints
  // the real dates and the confirm door sends exactly those — there is no
  // second expansion left to disagree with what the creator was shown.
  //
  // ⛳ THE GUARANTEE THOSE CASES HELD IS UNCHANGED AND IS STILL PINNED BELOW:
  // the answer must never promise a schedule the Confirm button will not
  // honour. It is now a STRUCTURAL property instead of a refusal sentence —
  // there is no `startDate` field for the model to put a day-promise in, and
  // no `phase` field for it to stamp a stage on the creator's rows with. What
  // survives as a real dial is `perDay`, still clamped and never refused, and
  // the clamp is now observable where it actually matters: in the instants the
  // door will schedule.
  //
  // ⛳ DATES ARE STILL COMPUTED, NEVER LITERALS — see `daysOut`. A pinned
  // "2026-09-01" silently becomes a PAST date on 2026-09-02.
  // ═════════════════════════════════════════════════════════════════════════

  /** A `YYYY-MM-DD` `n` days from now. Negative is in the past. */
  function daysOut(n: number): string {
    const d = new Date(Date.now() + n * 86_400_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }

  it("gives the model NO start day to promise, and schedules real future instants instead", async () => {
    // A model that tries anyway — this is the V2 argument, sent at the merged
    // tool. It must not become a stored promise.
    mockToolThenAnswer({ refs: [1], startDate: daysOut(7), perDay: 3 });
    await runJob(job());

    const tool = proposeToolOffered()!;
    expect(Object.keys(tool.parameters!.properties!)).not.toContain("startDate");
    expect(tool.description).toMatch(/do not promise a specific start day/i);

    // ⛔ The undeclared argument is IGNORED, never stored — and the rows still
    // carry real instants, all of them in the future, which is the only copy
    // the card prints and the confirm door sends.
    const proposal = storedProposal();
    expect(proposal.schedule ?? null).toBeNull();
    expect(proposal.items).toHaveLength(1);
    expect(
      new Date(proposal.items[0].scheduledAt).getTime(),
    ).toBeGreaterThan(Date.now());

    // …and the model is told the same thing inside the round trip it was
    // going to spend anyway, so its prose cannot contradict the card.
    const output = toolOutput();
    expect(output.ok).toBe(true);
    expect(output.note).toMatch(/do not promise a start day/i);
  });

  it("carries perDay through to the real instants, and clamps an absurd one rather than refusing the schedule", async () => {
    /** Run the tool with `perDay` and report the gap between the two rows. */
    async function storedGap(perDay: number): Promise<number> {
      kv.clear();
      fetchMock.mockReset();
      mockToolThenAnswer({ refs: [1, 2], perDay });
      await runJob(job());
      const times = (
        storedProposal().items as Array<{ scheduledAt: string }>
      ).map((i) => new Date(i.scheduledAt).getTime());
      expect(times).toHaveLength(2);
      return times[1]! - times[0]!;
    }
    /** What the REAL scheduler produces for that rate — never a literal. */
    function expectedGap(perDay: number): number {
      const t = proposalSchedule(2, perDay).map((iso) =>
        new Date(iso).getTime(),
      );
      return t[1]! - t[0]!;
    }

    expect(await storedGap(1)).toBe(expectedGap(1));
    expect(await storedGap(4)).toBe(expectedGap(4));
    // A faster cadence is a genuinely tighter spacing, not a rounding.
    expect(expectedGap(4)).toBeLessThan(expectedGap(1));

    // ⛳ CLAMPED, NOT REFUSED. A rate is not a promise about a named day, so
    // 999 becomes the cap and the whole schedule still stands — the rows are
    // stored, spaced at the cap, and never stacked onto one instant.
    expect(await storedGap(999)).toBe(expectedGap(MAX_ASK_PROPOSAL_PER_DAY));
    expect(expectedGap(MAX_ASK_PROPOSAL_PER_DAY)).toBeGreaterThan(0);
    expect(expectedGap(MAX_ASK_PROPOSAL_PER_DAY)).toBeLessThan(expectedGap(1));
  });

  it("gives the model NO stage to stamp on the creator's rows", async () => {
    // Covers all three V2 phase cases at once, because the merged tool has no
    // `phase` arm for them to differ on: a named stage, a garbage stage and an
    // omitted stage now all land the same way — as no stage at all.
    mockToolThenAnswer({ refs: [1], phase: "POSTED" });
    await runJob(job());

    expect(Object.keys(proposeToolOffered()!.parameters!.properties!)).not.toContain(
      "phase",
    );

    // The rows are still proposed — an undeclared argument is ignored, not a
    // refusal — and the blob carries NO stage, so the planner shows its own
    // default rather than one the model wrote.
    const proposal = storedProposal();
    expect(proposal.items).toHaveLength(1);
    expect(proposal.phase ?? null).toBeNull();

    const output = toolOutput();
    expect(output.ok).toBe(true);
    // ⛔ And the model is never told a stage was kept, so it cannot tell the
    // creator their rows were marked as already published.
    expect(output.note).not.toMatch(/POSTED/i);
    expect(output.phase).toBeUndefined();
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

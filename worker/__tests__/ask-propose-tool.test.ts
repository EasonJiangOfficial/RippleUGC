/**
 * worker/inspiration-ask.ts — THE `propose_planner_rows` TOOL.
 *
 * The agent's ONE write-shaped action. What is pinned here:
 *
 *   1. THE GATE. The tool is offered only when the job carries `canPropose`,
 *      which `POST /api/inspiration/ask` sets behind `requireMaxUser()`. A job
 *      without it — an older deploy's, or any path that did not clear that gate
 *      — gets NO tool at all.
 *   2. IT REFUSES, IT DOES NOT DROP. An index outside the evidence, or a list
 *      over the cap, stores NOTHING and is reported to the model as ONE
 *      refusal.
 *   3. THE LOOP IS CAPPED STRUCTURALLY. Round 2 is not handed the tool, so
 *      "one extra round trip" is a property, not a promise.
 *   4. THE MARKER GOES LAST, after the failed-link note, or the card is lost.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const featureFlags = vi.hoisted(() => ({ INSPIRATION_ASK_DISABLED: false }));
vi.mock("@/lib/feature-flags", () => featureFlags);

const capturedWorkerArgs = vi.hoisted(() => ({
  processor: undefined as ((job: unknown) => unknown) | undefined,
}));

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(_name: string, processor: (job: unknown) => unknown) {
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

vi.mock("node-cron", () => {
  const m = { schedule: vi.fn(() => ({ stop: vi.fn() })) };
  return { default: m, ...m };
});
vi.mock("@/lib/cron-lock", () => ({
  withCronLock: vi.fn(async () => ({ ran: false })),
}));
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
  trendVideo: { findMany: vi.fn() },
  publicCreatorVideo: { findMany: vi.fn() },
  // The agent's removal candidates. Empty here: this suite is not about the
  // unplan tool, and a creator with no removable rows is the ordinary case.
  scheduledPost: { findMany: vi.fn(async () => []) },
  campaign: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: {
    add: vi.fn(),
    getJob: vi.fn(async () => undefined),
    defaultJobOptions: { attempts: 2 },
  },
}));

vi.mock("@/lib/inspiration/ask", () => ({
  buildAskSystemPrompt: () => "system prompt",
  buildAskUserPrompt: () => "user prompt",
  classifyAskModelTier: () => "lookup",
  ASK_EMPTY_CORPUS_NOTE: "EMPTY",
  ASK_LINK_ONLY_NOTE: "LINK_ONLY",
}));

const linkNote = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("@/lib/inspiration/ask-links", () => ({
  resolveUserVideoLinks: vi.fn(async () => ({ items: [], failures: [] })),
  formatUserVideoBlock: vi.fn(
    (item: { url: string }, i: number) => `[Provided video ${i}] ${item.url}`,
  ),
  buildLinkNote: vi.fn(() => linkNote.value),
  userVideoCitations: vi.fn(() => []),
}));

const createAskProposalMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/ask-proposal", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/ask-proposal")
  >("@/lib/inspiration/ask-proposal");
  return { ...actual, createAskProposal: createAskProposalMock };
});

vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn(async () => ({})) }));
vi.mock("@/lib/usage/attribution", () => ({
  systemAttributionKey: (r: string) => `system:${r}`,
  userAttributionKey: (id: string) => `user:${id}`,
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal("fetch", fetchMock);

const PROPOSAL_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

/** A video citation the prompt printed as `[n]`. */
function citation(index: number, over: Record<string, unknown> = {}) {
  return {
    kind: "video",
    index,
    trendVideoId: `v${index}`,
    postUrl: `https://tiktok.com/${index}`,
    platform: "TIKTOK",
    creatorHandle: `creator${index}`,
    hook: null,
    format: null,
    thumbnailUrl: null,
    viewCount: 1,
    likeCount: 1,
    source: "TREND_VIDEO",
    ...over,
  };
}

function jobData(over: Record<string, unknown> = {}) {
  return {
    askQueryId: "q1",
    question: "add these to my planner",
    context: {
      citations: [citation(1), citation(2)],
      videoBlocks: ["[1] …", "[2] …"],
      contextBlocks: ["[1] …", "[2] …"],
      widened: false,
    },
    ...over,
  };
}

/** Queue one OpenAI response: plain text, or a function call. */
function respond(
  ...rounds: Array<{ text?: string; call?: { name: string; args: string } }>
) {
  fetchMock.mockReset();
  for (const round of rounds) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          output: [
            ...(round.call
              ? [
                  {
                    type: "function_call",
                    call_id: "call-1",
                    name: round.call.name,
                    arguments: round.call.args,
                  },
                ]
              : []),
            ...(round.text
              ? [
                  {
                    type: "message",
                    content: [{ type: "output_text", text: round.text }],
                  },
                ]
              : []),
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
    });
  }
}

/** The `tools` array sent on the Nth OpenAI request (1-based). */
function toolsOnRound(n: number): Array<{ type?: string; name?: string }> {
  const body = JSON.parse(fetchMock.mock.calls[n - 1]![1]!.body as string);
  return body.tools ?? [];
}

/** The answer text written back to the row. */
function writtenAnswer(): string {
  const call = prismaMock.trendAskQuery.update.mock.calls.at(-1);
  return call?.[0]?.data?.answer ?? "";
}

async function run(data: Record<string, unknown>) {
  await import("@/worker/inspiration-ask");
  return capturedWorkerArgs.processor!({ id: "job-1", data });
}

describe("worker/inspiration-ask — propose_planner_rows", () => {
  const prevKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.OPENAI_API_KEY = "sk-test";
    linkNote.value = null;
    featureFlags.INSPIRATION_ASK_DISABLED = false;
    prismaMock.trendAskQuery.findUnique.mockResolvedValue({
      id: "q1",
      status: "pending",
      userId: "u1",
    });
    prismaMock.trendAskQuery.update.mockResolvedValue({});
    prismaMock.trendVideo.findMany.mockResolvedValue([]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
    prismaMock.campaign.findMany.mockResolvedValue([]);
    createAskProposalMock.mockResolvedValue({
      ok: true,
      proposalId: PROPOSAL_ID,
    });
  });

  afterEach(() => {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
  });

  describe("the gate", () => {
    it("a job WITHOUT canPropose gets no propose tool — the non-MAX and old-deploy case", async () => {
      respond({ text: "Answer." });
      await run(jobData());
      expect(
        toolsOnRound(1).some((t) => t.name === "propose_planner_rows"),
      ).toBe(false);
      // Nothing to confirm, so nothing to mark.
      expect(writtenAnswer()).toBe("Answer.");
      expect(writtenAnswer()).not.toContain("ripple-proposal");
    });

    it("a job WITH canPropose gets it", async () => {
      respond({ text: "Answer." });
      await run(jobData({ canPropose: true }));
      expect(
        toolsOnRound(1).some((t) => t.name === "propose_planner_rows"),
      ).toBe(true);
    });

    it("canPropose with NOTHING proposable gets no tool — a grant whose every call is refused is a wasted round trip", async () => {
      respond({ text: "Answer." });
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [],
            videoBlocks: [],
            contextBlocks: [],
            widened: false,
          },
        }),
      );
      expect(
        toolsOnRound(1).some((t) => t.name === "propose_planner_rows"),
      ).toBe(false);
    });
  });

  describe("the happy path", () => {
    it("stores the proposal and appends the marker to the answer", async () => {
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1,2]}' } },
        { text: "Here are two rows. Press confirm." },
      );
      await run(jobData({ canPropose: true }));

      expect(createAskProposalMock).toHaveBeenCalledTimes(1);
      const arg = createAskProposalMock.mock.calls[0]![0];
      expect(arg.userId).toBe("u1");
      expect(arg.items).toHaveLength(2);
      expect(arg.items[0]).toMatchObject({
        referenceType: "TREND_VIDEO",
        referenceId: "v1",
      });
      expect(writtenAnswer()).toBe(
        `Here are two rows. Press confirm.\n\n[[ripple-proposal:${PROPOSAL_ID}]]`,
      );
    });

    it("puts the marker AFTER the failed-link note — anything after it would hide the card", async () => {
      linkNote.value = "One link could not be read.";
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "Done." },
      );
      await run(jobData({ canPropose: true }));
      expect(writtenAnswer()).toBe(
        `Done.\n\nOne link could not be read.\n\n[[ripple-proposal:${PROPOSAL_ID}]]`,
      );
    });

    it("does NOT hand round 2 the tool again — the loop is capped structurally", async () => {
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "Done." },
      );
      await run(jobData({ canPropose: true }));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        toolsOnRound(2).some((t) => t.name === "propose_planner_rows"),
      ).toBe(false);
    });

    it("a pasted link is proposed as an ordinary corpus reference — no second attach door", async () => {
      const links = await import("@/lib/inspiration/ask-links");
      vi.mocked(links.resolveUserVideoLinks).mockResolvedValue({
        items: [
          {
            url: "https://www.instagram.com/reel/abc/",
            id: "pcv-9",
            source: "PUBLIC_CREATOR_VIDEO",
            platform: "INSTAGRAM",
            postUrl: "https://www.instagram.com/reel/abc/",
            creatorHandle: "someone",
            caption: null,
            thumbUrl: null,
            transcript: "hi",
            viewCount: 0,
            likeCount: 0,
            cached: false,
          },
        ],
        failures: [],
      } as never);
      respond(
        { call: { name: "propose_planner_rows", args: '{"linkRefs":[1]}' } },
        { text: "Done." },
      );
      await run(
        jobData({
          canPropose: true,
          videoUrls: ["https://www.instagram.com/reel/abc/"],
        }),
      );
      expect(createAskProposalMock.mock.calls[0]![0].items[0]).toMatchObject({
        referenceType: "PUBLIC_CREATOR_VIDEO",
        referenceId: "pcv-9",
      });
    });
  });

  describe("it refuses, it never silently drops", () => {
    it("an index outside the evidence refuses the WHOLE call and stores nothing", async () => {
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1,9]}' } },
        { text: "I can only plan videos from the list." },
      );
      await run(jobData({ canPropose: true }));

      expect(createAskProposalMock).not.toHaveBeenCalled();
      // ⛔ NOT "proposed ref 1 and dropped ref 9".
      const round2 = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string);
      const output = round2.input.find(
        (i: { type?: string }) => i.type === "function_call_output",
      ).output;
      expect(JSON.parse(output)).toMatchObject({
        ok: false,
        error: "unknown_refs",
      });
      expect(writtenAnswer()).not.toContain("ripple-proposal");
    });

    it("a citation that is not a video is outside the proposable set", async () => {
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "No." },
      );
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [
              { kind: "creator", index: 1, creatorId: "c1" },
              citation(2),
            ],
            videoBlocks: ["[1]", "[2]"],
            contextBlocks: ["[1]", "[2]"],
            widened: false,
          },
        }),
      );
      expect(createAskProposalMock).not.toHaveBeenCalled();
    });

    it("a TRENDING_FORMAT_EXAMPLE video is refused — it is not a ReferenceVideoType and could never attach", async () => {
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "No." },
      );
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [citation(1, { source: "TRENDING_FORMAT_EXAMPLE" })],
            videoBlocks: ["[1]"],
            contextBlocks: ["[1]"],
            widened: false,
          },
        }),
      );
      expect(createAskProposalMock).not.toHaveBeenCalled();
    });

    it("over the cap is ONE refusal naming the cap, not twenty-one errors", async () => {
      const many = Array.from({ length: 21 }, (_, i) => citation(i + 1));
      respond(
        {
          call: {
            name: "propose_planner_rows",
            args: JSON.stringify({ refs: many.map((c) => c.index) }),
          },
        },
        { text: "That is too many." },
      );
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: many,
            videoBlocks: many.map((c) => `[${c.index}]`),
            contextBlocks: many.map((c) => `[${c.index}]`),
            widened: false,
          },
        }),
      );
      expect(createAskProposalMock).not.toHaveBeenCalled();
      const round2 = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string);
      const result = JSON.parse(
        round2.input.find(
          (i: { type?: string }) => i.type === "function_call_output",
        ).output,
      );
      expect(result.ok).toBe(false);
      expect(result.error).toBe("too_many");
      expect(typeof result.detail).toBe("string");
      expect(result.detail).toContain("20");
    });

    it("naming no videos at all is refused rather than read as 'propose everything'", async () => {
      respond(
        { call: { name: "propose_planner_rows", args: "{}" } },
        { text: "Which ones?" },
      );
      await run(jobData({ canPropose: true }));
      expect(createAskProposalMock).not.toHaveBeenCalled();
    });

    it("a store failure is reported to the model rather than faking a card", async () => {
      createAskProposalMock.mockResolvedValue({
        ok: false,
        reason: "unavailable",
      });
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "Try again in a moment." },
      );
      await run(jobData({ canPropose: true }));
      expect(writtenAnswer()).not.toContain("ripple-proposal");
    });
  });

  describe("the UGC deal is matched against the creator's OWN deals", () => {
    it("a name they do not have attaches no deal", async () => {
      prismaMock.campaign.findMany.mockResolvedValue([
        { id: "c-real", name: "Phrasly" },
      ]);
      respond(
        {
          call: {
            name: "propose_planner_rows",
            args: '{"refs":[1],"campaignName":"Someone Else Co"}',
          },
        },
        { text: "Done." },
      );
      await run(jobData({ canPropose: true }));
      expect(createAskProposalMock.mock.calls[0]![0].campaignId).toBeNull();
    });

    it("a name they do have matches case- and space-insensitively", async () => {
      prismaMock.campaign.findMany.mockResolvedValue([
        { id: "c-real", name: "Phrasly" },
      ]);
      respond(
        {
          call: {
            name: "propose_planner_rows",
            args: '{"refs":[1],"campaignName":"  phrasly "}',
          },
        },
        { text: "Done." },
      );
      await run(jobData({ canPropose: true }));
      expect(createAskProposalMock.mock.calls[0]![0].campaignId).toBe("c-real");
      // Scoped to the caller — never a foreign row.
      expect(prismaMock.campaign.findMany.mock.calls[0]![0].where).toMatchObject({
        userId: "u1",
        archivedAt: null,
      });
    });

    /**
     * ⛳ THE OWNER'S BUG, 2026-08-23. "add 6 trending videos to my phrasly
     * campaign" — the route resolved Phrasly, the answer SAID "your Phrasly
     * campaign", and the six rows landed with no deal, because the resolved
     * campaign died inside the route and the model had simply not repeated the
     * name back in `campaignName`. The answer and the write now read the SAME
     * value: `AskRetrievalContext.campaignName`.
     */
    it("the campaign the ROUTE resolved is used when the model names none", async () => {
      prismaMock.campaign.findMany.mockResolvedValue([
        { id: "c-real", name: "Phrasly" },
      ]);
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "Done." },
      );
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [citation(1), citation(2)],
            videoBlocks: ["[1] …", "[2] …"],
            contextBlocks: ["[1] …", "[2] …"],
            widened: false,
            campaignName: "Phrasly",
          },
        }),
      );
      expect(createAskProposalMock.mock.calls[0]![0].campaignId).toBe("c-real");
    });

    it("a question that named NO campaign still attaches none", async () => {
      prismaMock.campaign.findMany.mockResolvedValue([
        { id: "c-real", name: "Phrasly" },
      ]);
      respond(
        { call: { name: "propose_planner_rows", args: '{"refs":[1]}' } },
        { text: "Done." },
      );
      await run(jobData({ canPropose: true }));
      expect(createAskProposalMock.mock.calls[0]![0].campaignId).toBeNull();
      // Never even asked — there was no name to resolve.
      expect(prismaMock.campaign.findMany).not.toHaveBeenCalled();
    });

    it("the model's own campaignName still wins over the resolved one", async () => {
      prismaMock.campaign.findMany.mockResolvedValue([
        { id: "c-real", name: "Phrasly" },
        { id: "c-other", name: "Other Deal" },
      ]);
      respond(
        {
          call: {
            name: "propose_planner_rows",
            args: '{"refs":[1],"campaignName":"Other Deal"}',
          },
        },
        { text: "Done." },
      );
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [citation(1), citation(2)],
            videoBlocks: ["[1] …", "[2] …"],
            contextBlocks: ["[1] …", "[2] …"],
            widened: false,
            campaignName: "Phrasly",
          },
        }),
      );
      expect(createAskProposalMock.mock.calls[0]![0].campaignId).toBe("c-other");
    });
  });
});

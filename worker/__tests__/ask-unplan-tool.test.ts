/**
 * worker/inspiration-ask.ts — THE `unplan_planner_rows` TOOL ("get rid of some").
 *
 * The agent's second write-shaped action, and the rules that make it survivable:
 *
 *   1. THE TOOL IS OFFERED ONLY WHEN THERE IS SOMETHING TO ACT ON. A job
 *      without `canPropose` — a non-MAX creator's, or an older deploy's —
 *      never sees it, and neither does a creator with an empty planner.
 *   2. ⛔ THE MODEL NAMES POSITIONS, NEVER IDS. What is stored is the postIds
 *      the WORKER resolved from its own query. There is no id-shaped field.
 *   3. IT REFUSES WHOLE, IT DOES NOT DROP. An index outside the printed set,
 *      a non-integer, an empty call, an over-cap list: nothing is stored.
 *   4. ONE WRITE-SHAPED CALL PER ASK, STRUCTURALLY. Both tools in round 1 gets
 *      exactly one executed; round 2 is offered neither.
 *   5. A ROW THAT STOPPED BEING REMOVABLE DURING THE ROUND TRIP IS DROPPED.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { MAX_ASK_PROPOSAL_ROWS } from "@/lib/inspiration/ask-proposal";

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
  campaign: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("@/lib/queue", () => ({
  inspirationAskQueue: {
    add: vi.fn(),
    getJob: vi.fn(async () => undefined),
    defaultJobOptions: { attempts: 2 },
  },
}));

/**
 * The prompt builder is a passthrough EXCEPT for the context note, which is
 * captured: the `[Planner row n]` block reaches the model through that slot,
 * and a block the model never sees is a tool it cannot use correctly.
 */
const capturedNote = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("@/lib/inspiration/ask", () => ({
  buildAskSystemPrompt: () => "system prompt",
  buildAskUserPrompt: (
    _q: string,
    _v: string[],
    _u: string[],
    note?: string,
  ) => {
    capturedNote.value = note;
    return "user prompt";
  },
  classifyAskModelTier: () => "lookup",
  ASK_EMPTY_CORPUS_NOTE: "EMPTY",
  ASK_LINK_ONLY_NOTE: "LINK_ONLY",
}));

vi.mock("@/lib/inspiration/ask-links", () => ({
  resolveUserVideoLinks: vi.fn(async () => ({ items: [], failures: [] })),
  formatUserVideoBlock: vi.fn(
    (item: { url: string }, i: number) => `[Provided video ${i}] ${item.url}`,
  ),
  buildLinkNote: vi.fn(() => null),
  userVideoCitations: vi.fn(() => []),
}));

const createAskRemovalProposalMock = vi.hoisted(() => vi.fn());
const createAskProposalMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inspiration/ask-proposal", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/ask-proposal")
  >("@/lib/inspiration/ask-proposal");
  return {
    ...actual,
    createAskProposal: createAskProposalMock,
    createAskRemovalProposal: createAskRemovalProposalMock,
  };
});

vi.mock("@/lib/usage/meter", () => ({ meterUsage: vi.fn(async () => ({})) }));
vi.mock("@/lib/usage/attribution", () => ({
  systemAttributionKey: (r: string) => `system:${r}`,
  userAttributionKey: (id: string) => `user:${id}`,
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal("fetch", fetchMock);

const PROPOSAL_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const UNPLAN = "unplan_planner_rows";
const PROPOSE = "propose_planner_rows";

/** A removable planner row, exactly as `listRemovableRows` selects it. */
function plannerRow(n: number, over: Record<string, unknown> = {}) {
  return {
    id: `post-${n}`,
    scheduledAt: new Date(`2026-09-0${n}T09:00:00.000Z`),
    description: `row ${n}`,
    referenceVideoId: n % 2 === 0 ? `trend-${n}` : null,
    creativePhase: "NOT_STARTED",
    videoId: null,
    editedVideoId: null,
    // listRemovableRows selects this and reads it without a fallback, so the
    // staged-clip count that gates deletion can never silently become 0.
    _count: { editAssets: 0 },
    ...over,
  };
}

function citation(index: number) {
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
  };
}

function jobData(over: Record<string, unknown> = {}) {
  return {
    askQueryId: "q1",
    question: "clear the empty rows off my planner",
    context: {
      citations: [],
      videoBlocks: [],
      contextBlocks: [],
      widened: false,
    },
    ...over,
  };
}

/** Queue OpenAI responses: plain text, or one/many function calls. */
function respond(
  ...rounds: Array<{
    text?: string;
    call?: { name: string; args: string };
    calls?: Array<{ name: string; args: string }>;
  }>
) {
  fetchMock.mockReset();
  for (const round of rounds) {
    const calls = round.calls ?? (round.call ? [round.call] : []);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          output: [
            ...calls.map((c, i) => ({
              type: "function_call",
              call_id: `call-${i + 1}`,
              name: c.name,
              arguments: c.args,
            })),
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

function toolsOnRound(n: number): Array<{ type?: string; name?: string }> {
  const body = JSON.parse(fetchMock.mock.calls[n - 1]![1]!.body as string);
  return body.tools ?? [];
}

function writtenAnswer(): string {
  const call = prismaMock.trendAskQuery.update.mock.calls.at(-1);
  return call?.[0]?.data?.answer ?? "";
}

/** The `items` the removal store was asked to persist. */
function storedItems(): Array<Record<string, unknown>> {
  return createAskRemovalProposalMock.mock.calls.at(-1)?.[0]?.items ?? [];
}

/** The refusal the model was handed back, if any. */
function toolOutput(): Record<string, unknown> {
  const body = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string);
  const out = (body.input as Array<Record<string, unknown>>).find(
    (i) => i.type === "function_call_output",
  );
  return JSON.parse(out!.output as string);
}

async function run(data: Record<string, unknown>) {
  await import("@/worker/inspiration-ask");
  return capturedWorkerArgs.processor!({ id: "job-1", data });
}

describe("worker/inspiration-ask — unplan_planner_rows", () => {
  const prevKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.OPENAI_API_KEY = "sk-test";
    capturedNote.value = undefined;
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
    // Applies the query's OWN `where.id` for real. A mock that returned every
    // row regardless could not tell a re-read scoped to specific ids from an
    // unscoped top-N — which is precisely the confusion that let the post-LLM
    // re-check drop legitimately picked rows.
    prismaMock.scheduledPost.findMany.mockImplementation(
      async (args?: { where?: { id?: { in: string[] } } }) => {
        const all = [plannerRow(1), plannerRow(2), plannerRow(3)];
        const ids = args?.where?.id?.in;
        return ids ? all.filter((r) => ids.includes(r.id)) : all;
      },
    );
    createAskRemovalProposalMock.mockResolvedValue({
      ok: true,
      proposalId: PROPOSAL_ID,
    });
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
    it("a job WITHOUT canPropose gets no unplan tool, and never even asks for rows", async () => {
      respond({ text: "Answer." });
      await run(jobData());
      expect(toolsOnRound(1).some((t) => t.name === UNPLAN)).toBe(false);
      // The candidate query is not run for an ask that may not act.
      expect(prismaMock.scheduledPost.findMany).not.toHaveBeenCalled();
    });

    it("a job WITH canPropose and removable rows gets it", async () => {
      respond({ text: "Answer." });
      await run(jobData({ canPropose: true }));
      expect(toolsOnRound(1).some((t) => t.name === UNPLAN)).toBe(true);
    });

    it("NO removable rows STILL offers unplan, so the model cannot claim add-only", async () => {
      prismaMock.scheduledPost.findMany.mockResolvedValue([]);
      respond({ text: "Answer." });
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [citation(1)],
            videoBlocks: ["[1] …"],
            contextBlocks: ["[1] …"],
            widened: false,
          },
        }),
      );
      const names = toolsOnRound(1).map((t) => t.name);
      expect(names).toContain(UNPLAN);
      expect(names).toContain(PROPOSE);
      expect(String(capturedNote.value)).toContain("unplan_planner_rows");
      expect(String(capturedNote.value)).toMatch(/only propose new rows/i);
    });

    it("removable rows but NOTHING cited still gets the unplan tool and NOT the add tool", async () => {
      respond({ text: "Answer." });
      await run(jobData({ canPropose: true }));
      const names = toolsOnRound(1).map((t) => t.name);
      expect(names).toContain(UNPLAN);
      expect(names).not.toContain(PROPOSE);
    });

    it("the planner rows reach the MODEL as a [Planner row n] block", async () => {
      respond({ text: "Answer." });
      await run(jobData({ canPropose: true }));
      expect(String(capturedNote.value)).toContain("[Planner row 1]");
      expect(String(capturedNote.value)).toContain("[Planner row 3]");
      // ⛔ and never an id.
      expect(String(capturedNote.value)).not.toContain("post-1");
    });
  });

  describe("⛔ what gets stored is what the WORKER resolved", () => {
    it("stores the postIds behind the named positions, and the marker is appended", async () => {
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1, 3] }) } },
        { text: "Cleared those two." },
      );
      await run(jobData({ canPropose: true }));
      expect(storedItems().map((i) => i.postId)).toEqual(["post-1", "post-3"]);
      expect(storedItems()[0]).toMatchObject({
        action: "delete",
        label: "row 1",
        hasReference: false,
        scheduledAt: "2026-09-01T09:00:00.000Z",
      });
      expect(writtenAnswer()).toContain(`[[ripple-proposal:${PROPOSAL_ID}]]`);
    });

    it("a detachRef is stored as a detach, and keeps the reference flag", async () => {
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ detachRefs: [2] }) } },
        { text: "Took it off." },
      );
      await run(jobData({ canPropose: true }));
      expect(storedItems()).toEqual([
        expect.objectContaining({
          postId: "post-2",
          action: "detach",
          hasReference: true,
        }),
      ]);
    });

    it("detaches a reference on an EXISTING row that already has footage", async () => {
      prismaMock.scheduledPost.findMany.mockResolvedValue([
        plannerRow(1, { videoId: "vid-1", referenceVideoId: "trend-1" }),
      ]);
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ detachRefs: [1] }) } },
        { text: "Took the reference off." },
      );
      await run(jobData({ canPropose: true }));
      expect(storedItems()).toEqual([
        expect.objectContaining({
          postId: "post-1",
          action: "detach",
          hasReference: true,
        }),
      ]);
    });

    it("deletes an EMPTY row with no footage and no reference", async () => {
      prismaMock.scheduledPost.findMany.mockResolvedValue([
        plannerRow(1, { referenceVideoId: null, videoId: null }),
      ]);
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1] }) } },
        { text: "Cleared it." },
      );
      await run(jobData({ canPropose: true }));
      expect(storedItems()).toEqual([
        expect.objectContaining({
          postId: "post-1",
          action: "delete",
          hasReference: false,
        }),
      ]);
    });
  });

  describe("⛔ it refuses whole, it does not drop", () => {
    async function refuse(args: Record<string, unknown>) {
      respond(
        { call: { name: UNPLAN, args: JSON.stringify(args) } },
        { text: "I could not do that." },
      );
      await run(jobData({ canPropose: true }));
      return toolOutput();
    }

    it("an index OUTSIDE the printed set refuses the whole call and stores nothing", async () => {
      const out = await refuse({ removeRefs: [1, 99] });
      expect(out.ok).toBe(false);
      expect(out.error).toBe("unknown_refs");
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
      // The model still answers — the refusal is a tool output, not a crash.
      expect(writtenAnswer()).toBe("I could not do that.");
      expect(writtenAnswer()).not.toContain("ripple-proposal");
    });

    it("a STRING index is a refusal, never a coercion", async () => {
      const out = await refuse({ removeRefs: ["3"] });
      expect(out.ok).toBe(false);
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
    });

    it("a FRACTIONAL index is a refusal, never a rounding", async () => {
      const out = await refuse({ detachRefs: [3.5] });
      expect(out.ok).toBe(false);
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
    });

    it("both arrays empty is a refusal", async () => {
      const out = await refuse({ removeRefs: [], detachRefs: [] });
      expect(out.ok).toBe(false);
      expect(out.error).toBe("bad_refs");
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
    });

    it("a row named in BOTH arrays is a refusal — it cannot be removed and kept", async () => {
      const out = await refuse({ removeRefs: [1], detachRefs: [1] });
      expect(out.ok).toBe(false);
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
    });

    it("removeRefs on a row WITH footage is a refusal, never a delete", async () => {
      prismaMock.scheduledPost.findMany.mockResolvedValue([
        plannerRow(1, { videoId: "vid-1", referenceVideoId: "trend-1" }),
      ]);
      const out = await refuse({ removeRefs: [1] });
      expect(out.ok).toBe(false);
      expect(out.error).toBe("has_footage");
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
    });

    it("⛳ naming MORE rows than the list holds is REFUSED, never truncated — the list IS the cap", async () => {
      // 40 rows exist; `listRemovableRows` prints at most MAX_ASK_PROPOSAL_ROWS
      // of them, so a 21st position is outside the evidence and the whole call
      // is refused. This is why the tool needs no separate cap branch.
      prismaMock.scheduledPost.findMany.mockResolvedValue(
        Array.from({ length: 40 }, (_, i) =>
          plannerRow(1, { id: `p${i}`, description: `row ${i}` }),
        ),
      );
      const out = await refuse({
        removeRefs: Array.from({ length: 21 }, (_, i) => i + 1),
      });
      expect(out.ok).toBe(false);
      expect(out.error).toBe("unknown_refs");
      expect(String(out.detail)).toContain(String(MAX_ASK_PROPOSAL_ROWS));
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
    });
  });

  describe("the loop is capped structurally", () => {
    it("BOTH tools called in round 1 ⇒ exactly ONE executes and ONE marker is appended", async () => {
      respond(
        {
          calls: [
            { name: UNPLAN, args: JSON.stringify({ removeRefs: [1] }) },
            { name: PROPOSE, args: JSON.stringify({ refs: [1] }) },
          ],
        },
        { text: "Done." },
      );
      await run(
        jobData({
          canPropose: true,
          context: {
            citations: [citation(1)],
            videoBlocks: ["[1] …"],
            contextBlocks: ["[1] …"],
            widened: false,
          },
        }),
      );
      expect(createAskRemovalProposalMock).toHaveBeenCalledTimes(1);
      expect(createAskProposalMock).not.toHaveBeenCalled();
      expect(writtenAnswer().match(/ripple-proposal/g)).toHaveLength(1);
    });

    it("round 2 is offered NEITHER write tool", async () => {
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1] }) } },
        { text: "Done." },
      );
      await run(jobData({ canPropose: true }));
      const round2 = toolsOnRound(2).map((t) => t.name);
      expect(round2).not.toContain(UNPLAN);
      expect(round2).not.toContain(PROPOSE);
    });
  });

  describe("the world moves during the round trip", () => {
    it("a row that stopped being removable is DROPPED at store time, and the model is told", async () => {
      // The prompt saw three rows; by the time the tool ran, only post-1 is
      // still removable (post-3 was filmed, published or sent to an editor).
      prismaMock.scheduledPost.findMany
        .mockResolvedValueOnce([plannerRow(1), plannerRow(2), plannerRow(3)])
        .mockResolvedValueOnce([plannerRow(1)]);
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1, 3] }) } },
        { text: "Cleared one." },
      );
      await run(jobData({ canPropose: true }));
      expect(storedItems().map((i) => i.postId)).toEqual(["post-1"]);
      expect(String(toolOutput().note)).toContain("no longer removable");
    });

    it("a row that GAINED footage during the round trip is DROPPED from a delete even if it still has a reference", async () => {
      // The broadened list keeps filmed rows that still have a reference, so
      // detach still works. Delete must not ride that: Confirm DELETEs the
      // storage object. Fresh videoId is what decides.
      prismaMock.scheduledPost.findMany
        .mockResolvedValueOnce([
          plannerRow(1, { referenceVideoId: "trend-1" }),
        ])
        .mockResolvedValueOnce([
          plannerRow(1, {
            videoId: "vid-1",
            referenceVideoId: "trend-1",
          }),
        ]);
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1] }) } },
        { text: "Nothing to do." },
      );
      await run(jobData({ canPropose: true }));
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
      expect(toolOutput().error).toBe("gone");
    });

    it("the same filmed+referenced row CAN still be detached", async () => {
      const filmed = plannerRow(1, {
        videoId: "vid-1",
        referenceVideoId: "trend-1",
      });
      prismaMock.scheduledPost.findMany
        .mockResolvedValueOnce([filmed])
        .mockResolvedValueOnce([filmed]);
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ detachRefs: [1] }) } },
        { text: "Took it off." },
      );
      await run(jobData({ canPropose: true }));
      expect(storedItems()).toEqual([
        expect.objectContaining({ postId: "post-1", action: "detach" }),
      ]);
    });

    it("EVERY row gone ⇒ refusal, nothing stored", async () => {
      prismaMock.scheduledPost.findMany
        .mockResolvedValueOnce([plannerRow(1)])
        .mockResolvedValueOnce([]);
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1] }) } },
        { text: "Nothing to do." },
      );
      await run(jobData({ canPropose: true }));
      expect(createAskRemovalProposalMock).not.toHaveBeenCalled();
      expect(toolOutput().error).toBe("gone");
      expect(writtenAnswer()).not.toContain("ripple-proposal");
    });
  });

  // ─── the re-check asks about the rows the model actually picked ───────────────
  //
  // It used to take a SECOND top-N with no campaign scope, while the list the
  // model saw was built WITH the named deal's campaignIds and a limit. Two
  // different queries, so a legitimately picked row could be absent from the
  // re-read — and the caller drops any pick it cannot find. The creator's
  // "clear the empty rows on this deal" then silently did nothing.

  describe("⛔ the post-LLM re-check re-reads BY ID", () => {
    it("asks for exactly the picked rows, not another top-N", async () => {
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1, 3] }) } },
        { text: "Cleared those two." },
      );

      await run(jobData({ canPropose: true }));

      // The last findMany is the re-check; it must name the picked ids.
      const calls = prismaMock.scheduledPost.findMany.mock.calls;
      const recheck = calls[calls.length - 1][0] as {
        where: { id?: { in: string[] } };
      };
      expect(recheck.where.id?.in.sort()).toEqual(["post-1", "post-3"]);
      // And both survive — neither is dropped for being outside a second top-N.
      expect(storedItems().map((i) => i.postId)).toEqual(["post-1", "post-3"]);
    });

    it("still drops a picked row that gained footage since the model saw it", async () => {
      respond(
        { call: { name: UNPLAN, args: JSON.stringify({ removeRefs: [1, 3] }) } },
        { text: "Cleared those two." },
      );
      let seen = 0;
      prismaMock.scheduledPost.findMany.mockImplementation(
        async (args?: { where?: { id?: { in: string[] } } }) => {
          seen += 1;
          // First call builds the list the model sees; the re-check comes after
          // and finds post-3 filmed in the meantime.
          const filmed = seen > 1;
          const all = [
            plannerRow(1),
            plannerRow(2),
            plannerRow(3, filmed ? { videoId: "vid-now" } : {}),
          ];
          const ids = args?.where?.id?.in;
          return ids ? all.filter((r) => ids.includes(r.id)) : all;
        },
      );

      await run(jobData({ canPropose: true }));

      // Re-reading by id did NOT weaken the staleness guard.
      expect(storedItems().map((i) => i.postId)).toEqual(["post-1"]);
    });
  });
});

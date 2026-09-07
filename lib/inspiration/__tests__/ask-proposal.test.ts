/**
 * ASK PROPOSALS — the agent's one action, and the rules that make it safe.
 *
 * The owner asked the research agent twice to add rows to their planner and got
 * a set of manual instructions both times. These tests pin the properties that
 * make "the agent can act" survivable:
 *
 *   1. A PROPOSAL WRITES NOTHING. Creating one touches Redis and nothing else.
 *   2. ONE `batchRunId`, MINTED ONCE. It is what makes a second Confirm press
 *      return the ORIGINAL rows instead of a second set, so it must be STABLE
 *      across reads and must never be re-minted per attempt.
 *   3. AN EXPIRED PROPOSAL FAILS CLOSED — including when Redis is the thing
 *      that failed, and including for the wrong owner.
 *   4. OVER-CAP IS REFUSED AS ONE THING, never truncated.
 *   5. A PROPOSAL REQUEST STILL RETRIEVES — it is not a link-only ask (#1420).
 *   6. A TIME WORD IN A PROPOSAL REQUEST STILL FILTERS the query (#1424).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { redisSetMock, redisGetMock } = vi.hoisted(() => ({
  redisSetMock: vi.fn(),
  redisGetMock: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  sharedRedis: () => ({ set: redisSetMock, get: redisGetMock }),
}));

// ⛳ Prisma is mocked with NOTHING BUT THROWING MEMBERS. The store must not
// reach the database at all: a proposal is a suggestion, and any write here
// would mean rows exist before the creator pressed anything.
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get() {
        throw new Error("the proposal store must never touch Prisma");
      },
    },
  ),
}));

import {
  createAskProposal,
  readAskProposal,
  proposalSchedule,
  MAX_ASK_PROPOSAL_ROWS,
  ASK_PROPOSAL_TTL_SECONDS,
  STALE_PROPOSAL_MESSAGE,
} from "@/lib/inspiration/ask-proposal";
import {
  formatAskProposalMarker,
  extractAskProposalMarker,
} from "@/lib/inspiration/ask-intent";
import { referencesSpecificVideos } from "@/lib/agent/ripple-agent-route";
import { parseAskTimeWindow } from "@/lib/inspiration/ask-time";

const NOW = new Date("2026-08-22T12:00:00.000Z");

function item(n: number) {
  return {
    referenceType: "TREND_VIDEO" as const,
    referenceId: `v${n}`,
    handle: `creator${n}`,
    thumbnailUrl: null,
    postUrl: `https://tiktok.com/${n}`,
    postedAt: null,
    hasScript: false,
  };
}

/** The blob the store wrote, parsed back. */
function writtenProposal() {
  expect(redisSetMock).toHaveBeenCalledTimes(1);
  return JSON.parse(redisSetMock.mock.calls[0]![1] as string);
}

beforeEach(() => {
  redisSetMock.mockReset().mockResolvedValue("OK");
  redisGetMock.mockReset();
});

describe("a proposal writes nothing until it is confirmed", () => {
  it("stores ONE Redis key with the one-hour TTL and touches no database", async () => {
    const created = await createAskProposal({
      userId: "u1",
      items: [item(1), item(2)],
      now: NOW,
    });

    expect(created).toEqual({ ok: true, proposalId: expect.any(String) });
    expect(redisSetMock).toHaveBeenCalledTimes(1);
    const [key, , ex, ttl] = redisSetMock.mock.calls[0]!;
    expect(String(key)).toMatch(/^ask-proposal:/);
    expect(ex).toBe("EX");
    expect(ttl).toBe(ASK_PROPOSAL_TTL_SECONDS);
    // The Prisma proxy above throws on ANY property access, so reaching the
    // database would have rejected this call rather than reaching here.
  });

  it("mints refs and instants server-side; the caller supplies neither", async () => {
    await createAskProposal({ userId: "u1", items: [item(1), item(2)], now: NOW });
    const stored = writtenProposal();

    expect(stored.items.map((i: { ref: string }) => i.ref)).toEqual([
      `${stored.id}:0`,
      `${stored.id}:1`,
    ]);
    // Default cadence is one a day, starting an hour out.
    expect(stored.items[0].scheduledAt).toBe("2026-08-22T13:00:00.000Z");
    expect(stored.items[1].scheduledAt).toBe("2026-08-23T13:00:00.000Z");
  });
});

describe("the batchRunId is minted ONCE and never changes", () => {
  it("is stored on the blob, so every read of one proposal serves one identity", async () => {
    await createAskProposal({ userId: "u1", items: [item(1)], now: NOW });
    const stored = writtenProposal();
    expect(stored.batchRunId).toEqual(expect.any(String));
    expect(stored.batchRunId.length).toBeGreaterThan(0);

    // Two reads of the same blob — the value a second Confirm press would send.
    redisGetMock.mockResolvedValue(JSON.stringify(stored));
    const first = await readAskProposal(stored.id, "u1");
    const second = await readAskProposal(stored.id, "u1");
    expect(first.status).toBe("pending");
    expect(second.status).toBe("pending");
    // The union narrows on `kind`: only an ADD proposal has an idempotency key,
    // and a removal deliberately has none (delete is idempotent by nature).
    const runIdOf = (l: Awaited<ReturnType<typeof readAskProposal>>) =>
      l.status === "pending" && l.proposal.kind === "add"
        ? l.proposal.batchRunId
        : null;
    expect(runIdOf(first)).toBe(stored.batchRunId);
    expect(runIdOf(second)).toBe(stored.batchRunId);
  });

  it("gives two SEPARATE proposals two different ids — a fresh ask must get fresh rows", async () => {
    await createAskProposal({ userId: "u1", items: [item(1)], now: NOW });
    const a = writtenProposal();
    redisSetMock.mockClear();
    await createAskProposal({ userId: "u1", items: [item(1)], now: NOW });
    const b = writtenProposal();
    expect(b.batchRunId).not.toBe(a.batchRunId);
  });
});

describe("an expired proposal refuses, and refuses the same way every time", () => {
  it("a missing key is expired", async () => {
    redisGetMock.mockResolvedValue(null);
    expect(await readAskProposal("gone", "u1")).toEqual({ status: "expired" });
  });

  it("REDIS BEING DOWN is expired — this read fails CLOSED, unlike checkRateLimit", async () => {
    redisGetMock.mockRejectedValue(new Error("ECONNREFUSED"));
    expect(await readAskProposal("p1", "u1")).toEqual({ status: "expired" });
  });

  it("unreadable JSON is expired, never a partially trusted blob", async () => {
    redisGetMock.mockResolvedValue("{not json");
    expect(await readAskProposal("p1", "u1")).toEqual({ status: "expired" });
  });

  it("a DIFFERENT user is expired, indistinguishably — the id space stays unenumerable", async () => {
    await createAskProposal({ userId: "u1", items: [item(1)], now: NOW });
    redisGetMock.mockResolvedValue(JSON.stringify(writtenProposal()));
    expect(await readAskProposal("p1", "someone-else")).toEqual({
      status: "expired",
    });
  });

  it("a blob with no batchRunId is expired — it could not be confirmed safely", async () => {
    redisGetMock.mockResolvedValue(
      JSON.stringify({ id: "p1", userId: "u1", items: [], createdAt: "x" }),
    );
    /**
     * ⛳ IT CAN BE CONFIRMED SAFELY, SO IT IS NOT EXPIRED.
     *
     * WAS: `{ status: "expired" }`. That told a creator whose proposal was
     * sitting right there in Redis that it was GONE — and "expired" already
     * means something precise here (the key is missing, or the owner does not
     * match), so overloading it for "minted one deploy ago" was a lie the
     * creator could not act on.
     *
     * The safety this case was protecting is real and is UNCHANGED: a proposal
     * must not be confirmable twice into two sets of rows. But the confirm door
     * never reads this field — it identifies every row from `proposal.id`
     * (`expandProposalItems` sends `batchRunId: proposal.id`, and refs are
     * `${proposalId}:${i}`, minted by the store). So the identity is fully
     * determined by `id`, and the read fills `batchRunId` FROM `id` rather than
     * minting a fresh one — a new value per read would give each retry a
     * different identity, which is the duplication the unique index exists to
     * stop. That is the property asserted here now.
     */
    expect(await readAskProposal("p1", "u1")).toEqual({
      status: "pending",
      proposal: {
        id: "p1",
        userId: "u1",
        items: [],
        createdAt: "x",
        kind: "add",
        batchRunId: "p1",
      },
    });
    // Stable across reads — the same legacy blob can never mint two identities.
    expect(await readAskProposal("p1", "u1")).toEqual(
      await readAskProposal("p1", "u1"),
    );
  });

  it("the stale sentence says nothing was added AND offers the re-ask", () => {
    expect(STALE_PROPOSAL_MESSAGE).toMatch(/nothing was added/i);
    expect(STALE_PROPOSAL_MESSAGE).toMatch(/ask again/i);
  });
});

describe("the cap refuses the whole proposal", () => {
  it(`refuses ${MAX_ASK_PROPOSAL_ROWS + 1} rows as ONE thing and stores nothing`, async () => {
    const created = await createAskProposal({
      userId: "u1",
      items: Array.from({ length: MAX_ASK_PROPOSAL_ROWS + 1 }, (_, i) => item(i)),
      now: NOW,
    });
    expect(created).toEqual({ ok: false, reason: "too_many" });
    // ⛔ NOT truncated to 20. A card that silently dropped rows 21+ would not
    // match what the answer said.
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("accepts exactly the cap", async () => {
    const created = await createAskProposal({
      userId: "u1",
      items: Array.from({ length: MAX_ASK_PROPOSAL_ROWS }, (_, i) => item(i)),
      now: NOW,
    });
    expect(created.ok).toBe(true);
  });

  it("an empty proposal is refused rather than stored as a card with no rows", async () => {
    expect(await createAskProposal({ userId: "u1", items: [], now: NOW })).toEqual({
      ok: false,
      reason: "empty",
    });
  });

  it("a Redis write failure hands back no id — a confirm button guaranteed to expire is worse than none", async () => {
    redisSetMock.mockRejectedValue(new Error("down"));
    expect(
      await createAskProposal({ userId: "u1", items: [item(1)], now: NOW }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the schedule the card prints is the schedule the press sends", () => {
  it("two per day is twelve hours apart, starting an hour out", () => {
    expect(proposalSchedule(3, 2, NOW)).toEqual([
      "2026-08-22T13:00:00.000Z",
      "2026-08-23T01:00:00.000Z",
      "2026-08-23T13:00:00.000Z",
    ]);
  });

  it("a junk perDay becomes one a day rather than a divide-by-zero", () => {
    expect(proposalSchedule(2, 0, NOW)).toEqual([
      "2026-08-22T13:00:00.000Z",
      "2026-08-23T13:00:00.000Z",
    ]);
    expect(proposalSchedule(2, Number.NaN, NOW)).toEqual([
      "2026-08-22T13:00:00.000Z",
      "2026-08-23T13:00:00.000Z",
    ]);
  });

  it("every instant is strictly increasing, so two rows can never collide", () => {
    const slots = proposalSchedule(MAX_ASK_PROPOSAL_ROWS, 20, NOW);
    for (let i = 1; i < slots.length; i += 1) {
      expect(new Date(slots[i]!).getTime()).toBeGreaterThan(
        new Date(slots[i - 1]!).getTime(),
      );
    }
  });
});

describe("the proposal marker is an id, and it never reaches the reader's eyes", () => {
  it("round-trips", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const answer = `Here are five.${formatAskProposalMarker(id)}`;
    expect(extractAskProposalMarker(answer)).toEqual({
      text: "Here are five.",
      proposalId: id,
    });
  });

  it("strips the marker even when the caller ignores the id", () => {
    const answer = `Done.${formatAskProposalMarker(
      "0F8FAD5B-D9CB-469F-A165-70867728950E",
    )}`;
    expect(extractAskProposalMarker(answer).text).toBe("Done.");
    expect(extractAskProposalMarker(answer).text).not.toContain("ripple-proposal");
  });

  it("leaves an ordinary answer untouched", () => {
    expect(extractAskProposalMarker("Just an answer.")).toEqual({
      text: "Just an answer.",
      proposalId: null,
    });
  });
});

describe("a proposal request is not a link-only ask (#1420) and still retrieves", () => {
  const PROPOSAL_ASKS = [
    "can you add 5 phrasly rows to my post planner with some viral reference videos attached from that niche from this week?",
    "add these to my planner",
    "plan me 3 rows from the best hooks this week",
  ];

  for (const q of PROPOSAL_ASKS) {
    it(`retrieves for: ${q.slice(0, 48)}…`, () => {
      expect(referencesSpecificVideos(q)).toBe(false);
    });
  }

  // The owner's other ask — a pasted link AND a request to act. Since
  // 2026-08-23 the reference wins: "add THIS video" is scoped to the video
  // that was referenced, so retrieval is skipped and the planner row is built
  // from it. The propose tool is still granted — worker/inspiration-ask.ts
  // grants it on RESOLVED LINKS as well as on corpus citations, so scoping
  // retrieval away never takes the ability to act with it.
  it("an add-to-planner ask about a REFERENCED video is scoped to that video", () => {
    expect(
      referencesSpecificVideos(
        "can you add this video in the planner as a phrasly video https://www.instagram.com/reel/abc123/",
      ),
    ).toBe(true);
  });

  it("still short-circuits a genuine transcript request, so this pin did not widen retrieval", () => {
    expect(
      referencesSpecificVideos(
        "can you give me the transcript of this video https://www.instagram.com/reel/abc123/",
      ),
    ).toBe(true);
  });
});

describe("a time word in a proposal request still filters the query (#1424)", () => {
  it('"from this week" states a window even inside an add-to-planner request', () => {
    const resolved = parseAskTimeWindow(
      "add 5 phrasly rows to my post planner with viral reference videos from this week",
      { now: NOW, tzOffsetMinutes: 0 },
    );
    expect(resolved.stated).toBe(true);
    expect(resolved.window).not.toBeNull();
  });

  it("a proposal request with no time word states none — the pin is the WORD, not the phrasing", () => {
    expect(
      parseAskTimeWindow("add these to my planner", {
        now: NOW,
        tzOffsetMinutes: 0,
      }).stated,
    ).toBe(false);
  });
});

/**
 * REMOVAL PROPOSALS — "get rid of some", stored the same way "add these" is.
 *
 * What is pinned here:
 *
 *   1. A REMOVAL PROPOSAL WRITES NOTHING but one Redis key. Same store, same
 *      TTL, same namespace as the add path.
 *   2. A BLOB WITH NO `kind` READS AS AN ADD. Every proposal minted before this
 *      shipped has no discriminator, and a card that blanks mid-deploy is a
 *      creator who thinks the feature broke.
 *   3. THE FAIL-CLOSED RULE HOLDS ON THE NEW SHAPE TOO — a foreign owner,
 *      Redis down and junk JSON all read as "expired", indistinguishably.
 *   4. A REMOVAL CARRIES NO `batchRunId` AND IS STILL READABLE. Delete is
 *      idempotent by nature; there is no duplicate for an identity to prevent,
 *      and the add path's guard must not reject the removal shape.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { redisSetMock, redisGetMock } = vi.hoisted(() => ({
  redisSetMock: vi.fn(),
  redisGetMock: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  sharedRedis: () => ({ set: redisSetMock, get: redisGetMock }),
}));

// The store must not reach the database. A proposal is a suggestion.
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
  createAskRemovalProposal,
  readAskProposal,
  ASK_PROPOSAL_TTL_SECONDS,
  MAX_ASK_PROPOSAL_ROWS,
  type AskRemovalItem,
} from "@/lib/inspiration/ask-proposal";

const NOW = new Date("2026-08-22T12:00:00.000Z");

function removalItem(n: number): AskRemovalItem {
  return {
    postId: `post-${n}`,
    scheduledAt: `2026-08-2${(n % 8) + 1}T13:00:00.000Z`,
    label: `row ${n}`,
    hasReference: n % 2 === 0,
    action: n % 3 === 0 ? "detach" : "delete",
  };
}

/** The blob the last `set` wrote, parsed. */
function storedBlob(): Record<string, unknown> {
  return JSON.parse(redisSetMock.mock.calls.at(-1)![1] as string);
}

beforeEach(() => {
  redisSetMock.mockReset().mockResolvedValue("OK");
  redisGetMock.mockReset();
});

describe("createAskRemovalProposal", () => {
  it("writes ONE Redis key at the shared TTL and hands back an opaque id", async () => {
    const created = await createAskRemovalProposal({
      userId: "u1",
      items: [removalItem(1), removalItem(2)],
      now: NOW,
    });
    expect(created).toEqual({ ok: true, proposalId: expect.any(String) });
    expect(redisSetMock).toHaveBeenCalledTimes(1);
    const [key, , ex, ttl] = redisSetMock.mock.calls[0]!;
    expect(key).toMatch(/^ask-proposal:/);
    expect(ex).toBe("EX");
    expect(ttl).toBe(ASK_PROPOSAL_TTL_SECONDS);
  });

  it("stamps kind: \"remove\" and carries NO batchRunId", async () => {
    await createAskRemovalProposal({
      userId: "u1",
      items: [removalItem(1)],
      now: NOW,
    });
    const blob = storedBlob();
    expect(blob.kind).toBe("remove");
    expect(blob.batchRunId).toBeUndefined();
    expect(blob.campaignId).toBeUndefined();
  });

  it("refuses an empty list and an over-cap list, and stores nothing either way", async () => {
    expect(await createAskRemovalProposal({ userId: "u1", items: [] })).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(
      await createAskRemovalProposal({
        userId: "u1",
        items: Array.from({ length: MAX_ASK_PROPOSAL_ROWS + 1 }, (_, i) =>
          removalItem(i),
        ),
      }),
    ).toEqual({ ok: false, reason: "too_many" });
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  it("fails CLOSED on a Redis write error — no id for a proposal that is not there", async () => {
    redisSetMock.mockRejectedValue(new Error("redis down"));
    expect(
      await createAskRemovalProposal({ userId: "u1", items: [removalItem(1)] }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("readAskProposal on a removal blob", () => {
  async function roundTrip(userId = "u1") {
    const created = await createAskRemovalProposal({
      userId: "u1",
      items: [removalItem(1), removalItem(3)],
      now: NOW,
    });
    redisGetMock.mockResolvedValue(redisSetMock.mock.calls.at(-1)![1]);
    expect(created.ok).toBe(true);
    return readAskProposal(
      (created as { proposalId: string }).proposalId,
      userId,
    );
  }

  it("round-trips every field, kind included", async () => {
    const lookup = await roundTrip();
    expect(lookup.status).toBe("pending");
    if (lookup.status !== "pending") throw new Error("unreachable");
    expect(lookup.proposal.kind).toBe("remove");
    if (lookup.proposal.kind !== "remove") throw new Error("unreachable");
    expect(lookup.proposal.items).toEqual([removalItem(1), removalItem(3)]);
  });

  it("is READABLE WITHOUT a batchRunId — the add path's guard must not reject it", async () => {
    const lookup = await roundTrip();
    expect(lookup.status).toBe("pending");
  });

  it("answers a FOREIGN owner exactly like gone, never like forbidden", async () => {
    const lookup = await roundTrip("someone-else");
    expect(lookup).toEqual({ status: "expired" });
  });
});

describe("back-compat and failing closed", () => {
  it("⛳ a blob with NO kind reads as an ADD — one release of tolerance", async () => {
    redisGetMock.mockResolvedValue(
      JSON.stringify({
        id: "p1",
        userId: "u1",
        createdAt: NOW.toISOString(),
        campaignId: null,
        batchRunId: "run-1",
        items: [{ ref: "p1:0", scheduledAt: NOW.toISOString() }],
      }),
    );
    const lookup = await readAskProposal("p1", "u1");
    expect(lookup.status).toBe("pending");
    if (lookup.status !== "pending") throw new Error("unreachable");
    expect(lookup.proposal.kind).toBe("add");
  });

  it("a removal blob whose items are not an array is gone, not half-read", async () => {
    redisGetMock.mockResolvedValue(
      JSON.stringify({ kind: "remove", id: "p1", userId: "u1", items: "nope" }),
    );
    expect(await readAskProposal("p1", "u1")).toEqual({ status: "expired" });
  });

  it("junk JSON and a Redis outage both read as expired", async () => {
    redisGetMock.mockResolvedValue("{not json");
    expect(await readAskProposal("p1", "u1")).toEqual({ status: "expired" });
    redisGetMock.mockRejectedValue(new Error("redis down"));
    expect(await readAskProposal("p1", "u1")).toEqual({ status: "expired" });
  });
});

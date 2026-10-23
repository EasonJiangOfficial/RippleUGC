/**
 * THE EDITING QUEUE IS A VIEW, AND THIS FILE IS THE PROOF.
 *
 * Owner, 2026-08-14: *"posts in post planner that are using auto editing should
 * sync with stuff in here, it should just be kinda a different view"*.
 *
 * ═══ WHAT "CANNOT DISAGREE" HAS TO MEAN TO BE WORTH ASSERTING ══════════════
 * It is not enough to test the two surfaces separately and observe that they
 * happen to agree on a fixture — that is two implementations passing the same
 * exam, and it keeps passing right up until one of them is changed. So the
 * tests below drive BOTH readers off ONE mutable row store:
 *
 *   THE PAGE     `listCreatorEditRequests(creatorId)`  (lib/editor/creator-requests.ts)
 *   THE PLANNER  `evaluateEditGates(post, planned)`    (lib/posts/edit-gates.ts)
 *
 * The planner reader here reproduces what `GET /api/posts/[id]` does: it takes
 * the post's `plannedEditRequests` — the reverse of `EditRequest.scheduledPostId`
 * — and evaluates the gates on them. Mutating one row therefore has to move
 * both answers or a test fails, and no amount of updating a cache could hide a
 * divergence, because there is no cache to update.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// ═══════════════════════════════════════════════════════════════════════════
// ONE ROW STORE, SHARED BY BOTH READERS
// ═══════════════════════════════════════════════════════════════════════════

interface Row {
  id: string;
  creatorUserId: string;
  status: string;
  cancelReason: string | null;
  autoEdit: boolean;
  scheduledPostId: string | null;
  title: string | null;
  caption: string | null;
  notes: string | null;
  campaignId: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  creditsCharged: number;
  refundedAt: Date | null;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  claimedAt: Date | null;
  deliveredAt: Date | null;
  deliveredAssetPath: string | null;
  videoCount: number;
  deliveries: Array<{ index: number; assetPath: string }>;
  plannedPostIds: string[] | null;
  deliveryNote: string | null;
  reclaimCount: number;
  createdAt: Date;
  batchGroupId: string | null;
  editor: { id: string; name: string | null } | null;
  assets: Array<{ id: string; kind: string; filename: string; sizeBytes: number }>;
  revisions: Array<{ id: string; revisionNumber: number; note: string; createdAt: Date }>;
  _count: { revisions: number };
}

const editRequests: Row[] = [];
let seq = 0;

function add(over: Partial<Row> = {}): Row {
  seq += 1;
  const row: Row = {
    id: `req_${seq}`,
    creatorUserId: "creator_me",
    status: "AVAILABLE",
    cancelReason: null,
    autoEdit: false,
    scheduledPostId: null,
    title: `Job ${seq}`,
    caption: null,
    notes: null,
    campaignId: null,
    referenceVideoId: `ref_${seq}`,
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: null,
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: new Date("2026-08-20T00:00:00Z"),
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveredAssetPath: null,
    videoCount: 1,
    deliveries: [],
    plannedPostIds: null,
    deliveryNote: null,
    reclaimCount: 0,
    createdAt: new Date(2026, 7, Math.min(seq, 28)),
    batchGroupId: null,
    editor: null,
    assets: [],
    revisions: [],
    _count: { revisions: 0 },
    ...over,
  };
  editRequests.push(row);
  return row;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: {
      findMany: vi.fn(async ({ where }: { where: { creatorUserId: string } }) =>
        // The `where` is honoured rather than ignored — the cross-creator
        // isolation test is only meaningful if this filters for real.
        editRequests
          .filter((r) => r.creatorUserId === where.creatorUserId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      ),
    },
    // `plannerRowsForDeliveries` only reaches these when a row carries a
    // delivered asset path; no test here needs a real planner attachment.
    video: { findMany: vi.fn(async () => []) },
    scheduledPost: { findMany: vi.fn(async () => []) },
  },
}));

import { listCreatorEditRequests } from "@/lib/editor/creator-requests";
import {
  EDIT_GATE_REQUEST_SELECT,
  evaluateEditGates,
  isLiveAutoEditRequest,
} from "@/lib/posts/edit-gates";
import {
  creatorRequestAttention,
  holdsPlannerRow,
  orderCreatorQueue,
  toRequestStatus,
} from "@/lib/editor/creator-request-queue";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";

/**
 * THE PLANNER'S READER. Exactly `GET /api/posts/[id]`'s shape: the post's
 * `plannedEditRequests` are the rows whose `scheduledPostId` is this post,
 * projected through `EDIT_GATE_REQUEST_SELECT`, then run through the gates.
 */
function plannerHoldsPost(postId: string) {
  const planned = editRequests
    .filter((r) => r.scheduledPostId === postId)
    .map((r) => ({ autoEdit: r.autoEdit, status: r.status }));
  return evaluateEditGates(
    { status: "SCHEDULED", videoId: null, scheduledAt: null, reviewDecidedVideoId: null },
    planned,
  );
}

/** THE PAGE'S READER, narrowed to one request id. */
async function pageRowFor(creatorId: string, requestId: string) {
  const rows = await listCreatorEditRequests(creatorId);
  return rows.find((r) => r.id === requestId) ?? null;
}

/** The wire shape the queue components actually receive. */
function toDto(row: Awaited<ReturnType<typeof listCreatorEditRequests>>[number]): CreatorRequestDto {
  return {
    ...row,
    refundedAt: row.refundedAt ? row.refundedAt.toISOString() : null,
    claimDeadlineAt: row.claimDeadlineAt.toISOString(),
    deliveryDeadlineAt: row.deliveryDeadlineAt
      ? row.deliveryDeadlineAt.toISOString()
      : null,
    claimedAt: row.claimedAt ? row.claimedAt.toISOString() : null,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    revisions: row.revisions.map((v) => ({
      ...v,
      createdAt: v.createdAt.toISOString(),
    })),
    referenceVideoType: row.referenceVideoType,
    referenceVideoSnapshot: row.referenceVideoSnapshot,
  } as CreatorRequestDto;
}

beforeEach(() => {
  editRequests.length = 0;
  seq = 0;
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
// THE SYNC PROOF
// ═══════════════════════════════════════════════════════════════════════════

describe("the planner and the editing queue read one row and cannot disagree", () => {
  it("one mutation moves BOTH surfaces: toggling autoEdit on a planner-linked row", async () => {
    const row = add({ scheduledPostId: "post_1", autoEdit: false, status: "AVAILABLE" });

    // ── Before: the toggle is off, so nothing is an auto-edit job. ──
    expect(plannerHoldsPost("post_1").applies).toBe(false);
    let dto = toDto((await pageRowFor("creator_me", row.id))!);
    expect(dto.autoEdit).toBe(false);
    expect(holdsPlannerRow(dto, isLiveAutoEditRequest)).toBe(false);

    // ── ONE mutation, to the ONE row. ──
    row.autoEdit = true;

    // ── After: both surfaces moved, without either being told. ──
    expect(plannerHoldsPost("post_1").applies).toBe(true);
    dto = toDto((await pageRowFor("creator_me", row.id))!);
    expect(dto.autoEdit).toBe(true);
    expect(holdsPlannerRow(dto, isLiveAutoEditRequest)).toBe(true);
  });

  it("cancelling the request releases the planner hold AND the queue's badge together", async () => {
    const row = add({ scheduledPostId: "post_2", autoEdit: true, status: "CLAIMED" });

    expect(plannerHoldsPost("post_2").applies).toBe(true);
    expect(
      holdsPlannerRow(toDto((await pageRowFor("creator_me", row.id))!), isLiveAutoEditRequest),
    ).toBe(true);

    // The Q14 delivery-timeout sweep cancels and refunds.
    row.status = "CANCELLED";
    row.cancelReason = "DELIVERY_TIMEOUT";

    // The gate releases (anti-stranding), and so does the queue's "On your
    // planner" mark — from the same two columns.
    expect(plannerHoldsPost("post_2").applies).toBe(false);
    const dto = toDto((await pageRowFor("creator_me", row.id))!);
    expect(dto.state).toBe("TIMED_OUT_UNDELIVERED");
    expect(holdsPlannerRow(dto, isLiveAutoEditRequest)).toBe(false);
  });

  it("a request with no planner row never claims to hold one, however live it is", async () => {
    const row = add({ scheduledPostId: null, autoEdit: true, status: "CLAIMED" });
    const dto = toDto((await pageRowFor("creator_me", row.id))!);
    // Live by the gate's own predicate...
    expect(isLiveAutoEditRequest({ autoEdit: dto.autoEdit, status: "CLAIMED" })).toBe(true);
    // ...but there is no post for it to hold.
    expect(holdsPlannerRow(dto, isLiveAutoEditRequest)).toBe(false);
  });

  it("the page's projection is a SUPERSET of the gate's, so it can always answer the gate's question", () => {
    // Structural, not behavioural: if `CREATOR_SELECT` ever stopped selecting a
    // column `EDIT_GATE_REQUEST_SELECT` needs, the queue would silently start
    // guessing. This catches that at the projection rather than at a symptom.
    const gateColumns = Object.keys(EDIT_GATE_REQUEST_SELECT);
    expect(gateColumns).toContain("autoEdit");
    expect(gateColumns).toContain("status");
    const row = add({ autoEdit: true, status: "CLAIMED", scheduledPostId: "post_9" });
    return listCreatorEditRequests("creator_me").then((rows) => {
      const got = rows.find((r) => r.id === row.id)!;
      expect(got).toHaveProperty("autoEdit");
      expect(got).toHaveProperty("scheduledPostId");
      // `status` reaches the page as the WIDER creator-facing state; the fold
      // back to the column is asserted below.
      expect(got.state).toBe("CLAIMED");
    });
  });

  it("toRequestStatus is the exact inverse of the creator-facing state fold", async () => {
    const cases: Array<[string, string | null, string]> = [
      ["AVAILABLE", null, "AVAILABLE"],
      ["CLAIMED", null, "CLAIMED"],
      ["DELIVERED", null, "DELIVERED"],
      ["CANCELLED", "CLAIM_TIMEOUT", "CANCELLED"],
      ["CANCELLED", "DELIVERY_TIMEOUT", "CANCELLED"],
      ["CANCELLED", "CREATOR", "CANCELLED"],
      ["CANCELLED", null, "CANCELLED"],
    ];
    for (const [status, cancelReason, expected] of cases) {
      editRequests.length = 0;
      const row = add({ status, cancelReason });
      const dto = toDto((await pageRowFor("creator_me", row.id))!);
      // The widened state folds back to the column the gate reads.
      expect(toRequestStatus(dto.state)).toBe(expected);
      // And that fold agrees with the gate run on the RAW row.
      expect(isLiveAutoEditRequest({ autoEdit: true, status: toRequestStatus(dto.state) })).toBe(
        isLiveAutoEditRequest({ autoEdit: true, status: row.status }),
      );
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SCOPING — never another creator's work
// ═══════════════════════════════════════════════════════════════════════════

describe("scoping", () => {
  it("never returns another creator's jobs", async () => {
    add({ creatorUserId: "creator_me", title: "Mine" });
    add({ creatorUserId: "creator_other", title: "Theirs" });
    add({ creatorUserId: "creator_other", title: "Also theirs" });

    const mine = await listCreatorEditRequests("creator_me");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.title).toBe("Mine");
  });

  it("scopes in the WHERE, not by filtering afterwards", async () => {
    add({ creatorUserId: "creator_other" });
    const { prisma } = await import("@/lib/prisma");
    await listCreatorEditRequests("creator_me");
    const call = (prisma.editRequest.findMany as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(call.where).toMatchObject({ creatorUserId: "creator_me" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ORDER AND ATTENTION
// ═══════════════════════════════════════════════════════════════════════════

function dto(over: Partial<CreatorRequestDto>): CreatorRequestDto {
  return {
    id: "x",
    state: "AVAILABLE",
    title: null,
    caption: null,
    notes: null,
    campaignId: null,
    referenceVideoId: "r",
    assets: [],
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: "2026-08-20T00:00:00.000Z",
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    addedScheduledPostId: null,
    reclaimCount: 0,
    createdAt: "2026-08-01T00:00:00.000Z",
    batchGroupId: null,
    editor: null,
    ...over,
  } as CreatorRequestDto;
}

describe("creatorRequestAttention", () => {
  it("a delivered cut the creator has not filed is the most actionable row", () => {
    expect(
      creatorRequestAttention(
        dto({ state: "DELIVERED", hasDelivery: true, addedScheduledPostId: null }),
      ),
    ).toBe("NEEDS_YOU");
  });

  it("the same cut, once on the planner, is finished work", () => {
    expect(
      creatorRequestAttention(
        dto({ state: "DELIVERED", hasDelivery: true, addedScheduledPostId: "post_1" }),
      ),
    ).toBe("CLOSED");
  });

  it("a DELIVERED row with no asset is not actionable (there is nothing to open)", () => {
    expect(
      creatorRequestAttention(
        dto({ state: "DELIVERED", hasDelivery: false, addedScheduledPostId: null }),
      ),
    ).toBe("CLOSED");
  });

  it("both refund outcomes want the creator back", () => {
    expect(creatorRequestAttention(dto({ state: "TIMED_OUT_UNCLAIMED" }))).toBe("NEEDS_YOU");
    expect(creatorRequestAttention(dto({ state: "TIMED_OUT_UNDELIVERED" }))).toBe("NEEDS_YOU");
  });

  it("work in flight and work the creator ended are not calls to action", () => {
    expect(creatorRequestAttention(dto({ state: "AVAILABLE" }))).toBe("IN_FLIGHT");
    expect(creatorRequestAttention(dto({ state: "CLAIMED" }))).toBe("IN_FLIGHT");
    expect(creatorRequestAttention(dto({ state: "WITHDRAWN" }))).toBe("CLOSED");
    expect(creatorRequestAttention(dto({ state: "CANCELLED" }))).toBe("CLOSED");
  });
});

describe("orderCreatorQueue", () => {
  it("puts what needs the creator first, then work in flight, then closed", () => {
    const rows = orderCreatorQueue([
      dto({ id: "closed", state: "WITHDRAWN" }),
      dto({ id: "flight", state: "CLAIMED" }),
      dto({ id: "needs", state: "DELIVERED", hasDelivery: true }),
    ]);
    expect(rows.map((r) => r.request.id)).toEqual(["needs", "flight", "closed"]);
  });

  it("orders newest first inside a bucket", () => {
    const rows = orderCreatorQueue([
      dto({ id: "older", state: "CLAIMED", createdAt: "2026-08-01T00:00:00.000Z" }),
      dto({ id: "newer", state: "CLAIMED", createdAt: "2026-08-09T00:00:00.000Z" }),
    ]);
    expect(rows.map((r) => r.request.id)).toEqual(["newer", "older"]);
  });

  it("is total and stable when a date is unparseable (never a random reshuffle)", () => {
    const input = [
      dto({ id: "b", state: "CLAIMED", createdAt: "not-a-date" }),
      dto({ id: "a", state: "CLAIMED", createdAt: "not-a-date" }),
    ];
    expect(orderCreatorQueue(input).map((r) => r.request.id)).toEqual(["a", "b"]);
    expect(orderCreatorQueue(input).map((r) => r.request.id)).toEqual(["a", "b"]);
  });

  it("never mutates the caller's array", () => {
    const input = [dto({ id: "one", state: "WITHDRAWN" }), dto({ id: "two", state: "DELIVERED", hasDelivery: true })];
    const before = input.map((r) => r.id);
    orderCreatorQueue(input);
    expect(input.map((r) => r.id)).toEqual(before);
  });
});

/**
 * The pure half of `/editing`: ordering, attention, lateness and the folders.
 *
 * ⚠️ ONE OF THESE IS A CROSS-BRANCH GUARD, NOT A UNIT TEST. `no credit, refund
 * or plan wording` pins rule 3 of this port: credits and balances stay off
 * main. The wording is what a creator actually reads, so a field quietly
 * re-copied from V2 would surface here first.
 */
import { describe, it, expect } from "vitest";
import {
  attentionOf,
  EDITING_STATE_META,
  groupDeliveriesByDay,
  holdsPlannerRow,
  isEditingRequestLate,
  orderEditingQueue,
  type EditingRequestDto,
  type EditingRequestState,
} from "@/components/editing/editing-contract";

const NOW = new Date("2026-08-19T12:00:00.000Z");

function request(over: Partial<EditingRequestDto> = {}): EditingRequestDto {
  return {
    id: "r1",
    state: "AVAILABLE",
    title: "A clip",
    caption: null,
    notes: null,
    campaignId: null,
    referenceVideoId: "ref-1",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: null,
    assets: [],
    claimDeadlineAt: "2026-08-20T12:00:00.000Z",
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    scheduledPostId: null,
    reclaimCount: 0,
    createdAt: "2026-08-18T12:00:00.000Z",
    editor: null,
    ...over,
  };
}

describe("attention", () => {
  it("a delivered cut nobody filed is waiting on the creator", () => {
    const r = request({ state: "DELIVERED", hasDelivery: true });
    expect(attentionOf(r, NOW)).toBe("NEEDS_YOU");
  });

  it("a delivered cut already on the planner is done", () => {
    const r = request({
      state: "DELIVERED",
      hasDelivery: true,
      scheduledPostId: "post-1",
    });
    expect(attentionOf(r, NOW)).toBe("DONE");
  });

  it("an unclaimed job is in flight", () => {
    expect(attentionOf(request({ state: "AVAILABLE" }), NOW)).toBe("IN_FLIGHT");
  });

  it("a claimed job in time is in flight, past its deadline it needs you", () => {
    const inTime = request({
      state: "CLAIMED",
      deliveryDeadlineAt: "2026-08-19T18:00:00.000Z",
    });
    const overdue = request({
      state: "CLAIMED",
      deliveryDeadlineAt: "2026-08-19T06:00:00.000Z",
    });
    expect(attentionOf(inTime, NOW)).toBe("IN_FLIGHT");
    expect(attentionOf(overdue, NOW)).toBe("NEEDS_YOU");
  });

  it.each<EditingRequestState>([
    "WITHDRAWN",
    "CANCELLED",
    "TIMED_OUT_UNCLAIMED",
    "TIMED_OUT_UNDELIVERED",
  ])("a closed job (%s) is done", (state) => {
    expect(attentionOf(request({ state }), NOW)).toBe("DONE");
  });
});

describe("isEditingRequestLate", () => {
  it("only a CLAIMED job with a passed deadline is late", () => {
    expect(
      isEditingRequestLate(
        request({ state: "CLAIMED", deliveryDeadlineAt: "2026-08-19T06:00:00.000Z" }),
        NOW,
      ),
    ).toBe(true);
    expect(
      isEditingRequestLate(
        request({ state: "AVAILABLE", deliveryDeadlineAt: "2026-08-19T06:00:00.000Z" }),
        NOW,
      ),
    ).toBe(false);
  });

  /** Failing closed: a bad stamp must never libel an editor who had time. */
  it("a malformed deadline is not late", () => {
    expect(
      isEditingRequestLate(
        request({ state: "CLAIMED", deliveryDeadlineAt: "not a date" }),
        NOW,
      ),
    ).toBe(false);
  });
});

describe("orderEditingQueue", () => {
  it("puts needs-you first, then in flight, then finished", () => {
    const rows = orderEditingQueue(
      [
        request({ id: "done", state: "WITHDRAWN" }),
        request({ id: "flight", state: "AVAILABLE" }),
        request({ id: "needs", state: "DELIVERED", hasDelivery: true }),
      ],
      NOW,
    );
    expect(rows.map((r) => r.request.id)).toEqual(["needs", "flight", "done"]);
  });

  it("orders newest first inside one band", () => {
    const rows = orderEditingQueue(
      [
        request({ id: "old", createdAt: "2026-08-01T00:00:00.000Z" }),
        request({ id: "new", createdAt: "2026-08-18T00:00:00.000Z" }),
      ],
      NOW,
    );
    expect(rows.map((r) => r.request.id)).toEqual(["new", "old"]);
  });
});

describe("holdsPlannerRow", () => {
  it("is true only while an attached job has not landed", () => {
    expect(holdsPlannerRow(request({ scheduledPostId: "p1", state: "CLAIMED" }))).toBe(true);
    expect(holdsPlannerRow(request({ scheduledPostId: "p1", state: "DELIVERED" }))).toBe(false);
    expect(holdsPlannerRow(request({ scheduledPostId: null, state: "CLAIMED" }))).toBe(false);
  });
});

describe("groupDeliveriesByDay", () => {
  const monday = request({
    id: "m1",
    state: "DELIVERED",
    hasDelivery: true,
    deliveredAt: "2026-08-17T09:00:00.000Z",
  });
  const mondayLate = request({
    id: "m2",
    state: "DELIVERED",
    hasDelivery: true,
    deliveredAt: "2026-08-17T22:00:00.000Z",
  });
  const tuesday = request({
    id: "t1",
    state: "DELIVERED",
    hasDelivery: true,
    deliveredAt: "2026-08-18T09:00:00.000Z",
  });

  it("folds one day into one folder, newest day first", () => {
    const folders = groupDeliveriesByDay([monday, tuesday, mondayLate]);
    expect(folders.map((f) => f.key)).toEqual(["2026-08-18", "2026-08-17"]);
    expect(folders[1].items.map((r) => r.id)).toEqual(["m1", "m2"]);
  });

  it("shows only what actually came back", () => {
    const folders = groupDeliveriesByDay([
      monday,
      request({ id: "waiting", state: "AVAILABLE" }),
      request({ id: "claimed", state: "CLAIMED" }),
      // DELIVERED but with no stored file: there is nothing to download.
      request({ id: "empty", state: "DELIVERED", hasDelivery: false }),
    ]);
    expect(folders).toHaveLength(1);
    expect(folders[0].items.map((r) => r.id)).toEqual(["m1"]);
  });

  it("keeps a delivery with no stamp rather than dropping it", () => {
    const folders = groupDeliveriesByDay([
      request({ id: "nostamp", state: "DELIVERED", hasDelivery: true, deliveredAt: null }),
    ]);
    expect(folders[0].key).toBe("undated");
    expect(folders[0].label).toBe("Delivered");
  });
});

describe("state wording", () => {
  it("covers all seven states", () => {
    expect(Object.keys(EDITING_STATE_META)).toHaveLength(7);
  });

  /**
   * RULE 3 GUARD. Credits and balances stay off main, and the copy is where a
   * re-copied V2 field would show up first.
   */
  it("carries no credit, refund or plan wording", () => {
    const prose = Object.values(EDITING_STATE_META)
      .flatMap((meta) => [meta.label, meta.note(request())])
      .join(" ")
      .toLowerCase();
    for (const banned of ["credit", "refund", "balance", "lite", "upgrade"]) {
      expect(prose).not.toContain(banned);
    }
  });

  it("distinguishes the two timeouts from a withdrawal", () => {
    const labels = new Set([
      EDITING_STATE_META.TIMED_OUT_UNCLAIMED.label,
      EDITING_STATE_META.TIMED_OUT_UNDELIVERED.label,
      EDITING_STATE_META.WITHDRAWN.label,
    ]);
    expect(labels.size).toBe(3);
  });
});

/**
 * Edge/stress/boundary tests for the roadmap day-RANGE feature, exercising the
 * real POST / PATCH route handlers (not just the pure helpers).
 *
 * What's covered here that `roadmap-day-range.test.ts` (pure helpers) does NOT:
 *  - POST validation: start > end → 400; start == end stores null; a real range
 *    stores the start; omitted start stores null.
 *  - PATCH partial-window validation against the STORED counterpart: start-only
 *    edit vs stored end (and end-only vs stored start); moving the end earlier
 *    than an existing start → 400; moving the end so start == end collapses the
 *    persisted start to null.
 *  - PATCH reminder-stamp clearing: a deadline change clears
 *    dueReminderSentAt/overdueSentAt; a start-only change does NOT.
 *  - Boundary/stress: offset 0 ("Day 1"), the schema max (3650), formatDayRange
 *    + canonicalStartOffset across those, and week-bucketing at the 7-day
 *    boundary for ranges that straddle a week.
 *
 * Mocking pattern follows app/api/community/courses/__tests__/ownership.test.ts:
 * hoisted vi.fn() mocks for @/lib/prisma + @/lib/community/auth +
 * @/lib/community/courses. The POST route's getOrCreateRoadmap/nextStepSortOrder
 * (from @/lib/community/roadmap) are left UNMOCKED so they run for real against
 * the prisma mock — and canonicalStartOffset (a pure re-export) runs for real,
 * which is exactly the persistence logic under test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  formatDayRange,
  canonicalStartOffset,
  weekIndexFor,
  startOffsetOf,
} from "@/lib/community/roadmap-dates";

const { requireLeaderMock, findOwnedLessonMock, prismaMock } = vi.hoisted(
  () => ({
    requireLeaderMock: vi.fn(),
    findOwnedLessonMock: vi.fn(),
    prismaMock: {
      roadmap: { findUnique: vi.fn(), create: vi.fn() },
      roadmapStep: {
        create: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
      },
      roadmapStepProgress: { updateMany: vi.fn() },
    },
  }),
);

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: requireLeaderMock,
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/community/courses", () => ({
  findOwnedLesson: findOwnedLessonMock,
}));

import { POST as createStep } from "@/app/api/community/roadmap/steps/route";
import { PATCH as patchStep } from "@/app/api/community/roadmap/steps/[id]/route";

function jsonReq(body: unknown, method = "POST"): NextRequest {
  return new NextRequest("http://localhost/x", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** Make the POST route's getOrCreateRoadmap + nextStepSortOrder resolve. */
function primeCreatePath() {
  // getOrCreateRoadmap → existing roadmap
  prismaMock.roadmap.findUnique.mockResolvedValue({ id: "rm-1", brandId: "comm-1" });
  // nextStepSortOrder → last sortOrder lookup
  prismaMock.roadmapStep.findFirst.mockResolvedValue({ sortOrder: 2 });
  // echo back the create payload so we can assert the persisted startDayOffset
  prismaMock.roadmapStep.create.mockImplementation(({ data }: { data: unknown }) =>
    Promise.resolve({ id: "step-new", ...(data as object) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireLeaderMock.mockResolvedValue({ communityId: "comm-1", error: null });
});

// ───────────────────────────── POST ─────────────────────────────
describe("POST /roadmap/steps — day-range validation + persistence", () => {
  it("rejects start > end with 400 and never writes", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 2, startDayOffset: 5 }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Start day can't be after the due day",
    });
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("accepts start == end and persists startDayOffset as null (single day)", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 4, startDayOffset: 4 }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBeNull();
    expect(arg.data.dueDayOffset).toBe(4);
  });

  it("persists a genuine range's start verbatim", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 6, startDayOffset: 1 }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBe(1);
    expect(arg.data.dueDayOffset).toBe(6);
  });

  it("omitted start → persists null", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 3 }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBeNull();
  });

  it("boundary: offset 0 (Day 1) is accepted and stored", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 0, startDayOffset: 0 }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.dueDayOffset).toBe(0);
    // start == end (0) canonicalizes to null.
    expect(arg.data.startDayOffset).toBeNull();
  });

  it("boundary: max offset 3650 range is accepted", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({
        kind: "TODO",
        title: "x",
        dueDayOffset: 3650,
        startDayOffset: 3640,
      }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBe(3640);
    expect(arg.data.dueDayOffset).toBe(3650);
  });

  it("boundary: offset 3651 is rejected by the schema (max 3650)", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 3651 }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });
});

// ───────────────────────────── PATCH ─────────────────────────────
describe("PATCH /roadmap/steps/[id] — partial-window validation vs STORED end/start", () => {
  function params(id = "step-1") {
    return { params: Promise.resolve({ id }) };
  }
  function echoUpdate() {
    prismaMock.roadmapStep.update.mockImplementation(
      ({ data }: { data: unknown }) =>
        Promise.resolve({ id: "step-1", ...(data as object) }),
    );
  }

  it("start-only edit validated against the STORED end → 400 when start > stored end", async () => {
    // stored window: single day at end=3 (start null)
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 3,
      startDayOffset: null,
    });
    const res = await patchStep(
      jsonReq({ startDayOffset: 5 }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });

  it("end-only edit validated against the STORED start → 400 when new end < stored start (moving end EARLIER than start)", async () => {
    // stored range days start=4, end=8
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: 4,
    });
    const res = await patchStep(
      jsonReq({ dueDayOffset: 2 }, "PATCH"), // 2 < stored start 4
      params(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
    // and the reminder stamps must NOT be cleared on a rejected edit.
    expect(prismaMock.roadmapStepProgress.updateMany).not.toHaveBeenCalled();
  });

  it("start-only edit that stays within the stored end persists the start", async () => {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: null,
    });
    echoUpdate();
    const res = await patchStep(
      jsonReq({ startDayOffset: 3 }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(200);
    const arg = prismaMock.roadmapStep.update.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBe(3);
  });

  it("moving the end so it equals the stored start collapses the persisted start to null", async () => {
    // stored range start=4, end=8 → move end down to 4 ⇒ single day ⇒ start null
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: 4,
    });
    echoUpdate();
    const res = await patchStep(
      jsonReq({ dueDayOffset: 4 }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(200);
    const arg = prismaMock.roadmapStep.update.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBeNull();
    expect(arg.data.dueDayOffset).toBe(4);
  });

  it("a deadline (end) change CLEARS the reminder stamps", async () => {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: null,
    });
    echoUpdate();
    const res = await patchStep(
      jsonReq({ dueDayOffset: 10 }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStepProgress.updateMany).toHaveBeenCalledTimes(1);
    const arg = prismaMock.roadmapStepProgress.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ stepId: "step-1" });
    expect(arg.data).toEqual({ dueReminderSentAt: null, overdueSentAt: null });
  });

  it("a start-only change does NOT clear the reminder stamps", async () => {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: null,
    });
    echoUpdate();
    const res = await patchStep(
      jsonReq({ startDayOffset: 2 }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.roadmapStepProgress.updateMany).not.toHaveBeenCalled();
  });

  it("clearing the start with null (single day) without touching the end leaves stamps alone", async () => {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: 4,
    });
    echoUpdate();
    const res = await patchStep(
      jsonReq({ startDayOffset: null }, "PATCH"),
      params(),
    );
    expect(res.status).toBe(200);
    const arg = prismaMock.roadmapStep.update.mock.calls[0][0];
    expect(arg.data.startDayOffset).toBeNull();
    expect(prismaMock.roadmapStepProgress.updateMany).not.toHaveBeenCalled();
  });

  it("404s (and never validates) when the step isn't owned by this community", async () => {
    prismaMock.roadmapStep.findFirst.mockResolvedValue(null);
    const res = await patchStep(
      jsonReq({ startDayOffset: 1 }, "PATCH"),
      params("other-community-step"),
    );
    expect(res.status).toBe(404);
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });

  it("an empty PATCH body is rejected 400 (no fields to update)", async () => {
    prismaMock.roadmapStep.findFirst.mockResolvedValue({
      id: "step-1",
      dueDayOffset: 8,
      startDayOffset: null,
    });
    const res = await patchStep(jsonReq({}, "PATCH"), params());
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });
});

// ──────────────────── boundary/stress: pure label + week math ────────────────────
describe("boundary/stress: label + week-bucketing for ranges that straddle a week", () => {
  it("formatDayRange at offset 0 and the max offset", () => {
    expect(formatDayRange(null, 0)).toBe("Day 1");
    expect(formatDayRange(0, 0)).toBe("Day 1"); // start==end collapses
    expect(formatDayRange(null, 3650)).toBe("Day 3651");
    expect(formatDayRange(3640, 3650)).toBe("Days 3641–3651");
  });

  it("canonicalStartOffset at the boundaries", () => {
    expect(canonicalStartOffset(0, 0)).toBeNull(); // single Day 1
    expect(canonicalStartOffset(0, 1)).toBe(0); // genuine 2-day range from Day 1
    expect(canonicalStartOffset(3640, 3650)).toBe(3640);
    expect(canonicalStartOffset(3650, 3650)).toBeNull();
  });

  it("a range straddling the 7-day boundary is bucketed by its START week", () => {
    // window days 6–9 (offsets 5..8): starts in Week 1, ends in Week 2.
    const step = { startDayOffset: 5, dueDayOffset: 8 };
    // The member view + builder bucket by the START offset.
    expect(startOffsetOf(step)).toBe(5);
    expect(weekIndexFor(startOffsetOf(step))).toBe(1); // start (offset 5) → Week 1
    expect(weekIndexFor(step.dueDayOffset)).toBe(2); // end (offset 8) → Week 2
  });

  it("a single-day step on the week boundary (offset 7) is Week 2", () => {
    expect(weekIndexFor(startOffsetOf({ startDayOffset: null, dueDayOffset: 7 }))).toBe(2);
    expect(weekIndexFor(startOffsetOf({ startDayOffset: null, dueDayOffset: 6 }))).toBe(1);
  });

  it("formatDayRange labels a week-straddling range across the boundary", () => {
    // offsets 5..8 → Days 6–9
    expect(formatDayRange(5, 8)).toBe("Days 6–9");
  });
});

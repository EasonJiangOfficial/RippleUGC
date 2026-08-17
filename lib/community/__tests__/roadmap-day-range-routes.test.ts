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
  absDayOffset,
  stepAbsDueOffset,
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
      // PATCH steps/[id] bundles the scalar update (+ reminder-clear + field
      // reconcile, when present) into ONE $transaction (fix round 1: all-or-
      // nothing). No test here sends `fields`, so this just runs the array through.
      $transaction: vi.fn((arr: unknown[]) => Promise.all(arr)),
    },
  }),
);

vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: requireLeaderMock,
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/org/staff-nav-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org/staff-nav-access")>()),
  // These suites cover roadmap CRUD, not the per-role staff gate (that has
  // its own tests in lib/org/__tests__). Their prisma mocks do not carry the
  // user/brandTeamMember reads the real guard makes. Same pattern as
  // app/api/community/team/__tests__/route.test.ts uses for refuseHiddenStaffNav.
  refuseHiddenStaffRoadmap: vi.fn().mockResolvedValue(null),
}));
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
  // roadmapEnabled: true — Roadmap master toggle (Settings → Features) is ON
  // by default so every existing test keeps its current behavior.
  requireLeaderMock.mockResolvedValue({
    orgId: "comm-1",
    roadmapEnabled: true,
    error: null,
  });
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

  it("boundary: the full within-week range (day 1–7, offsets 0–6) is accepted", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({
        kind: "TODO",
        title: "x",
        week: 3,
        dueDayOffset: 6, // day 7 of the week = the deadline
        startDayOffset: 0, // day 1 of the week
      }),
    );
    expect(res.status).toBe(201);
    const arg = prismaMock.roadmapStep.create.mock.calls[0][0];
    expect(arg.data.week).toBe(3);
    expect(arg.data.startDayOffset).toBe(0);
    expect(arg.data.dueDayOffset).toBe(6);
  });

  it("boundary: a within-week day offset of 7 (> day 7) is rejected by the schema", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 7 }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.create).not.toHaveBeenCalled();
  });

  it("defaults the week to 1 when omitted", async () => {
    primeCreatePath();
    const res = await createStep(
      jsonReq({ kind: "TODO", title: "x", dueDayOffset: 2 }),
    );
    expect(res.status).toBe(201);
    expect(prismaMock.roadmapStep.create.mock.calls[0][0].data.week).toBe(1);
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
      dueDayOffset: 6,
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
      dueDayOffset: 6,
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
      dueDayOffset: 6,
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
      dueDayOffset: 6,
      startDayOffset: null,
    });
    echoUpdate();
    const res = await patchStep(
      jsonReq({ dueDayOffset: 5 }, "PATCH"),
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
      dueDayOffset: 6,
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
      dueDayOffset: 6,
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
      dueDayOffset: 6,
      startDayOffset: null,
    });
    const res = await patchStep(jsonReq({}, "PATCH"), params());
    expect(res.status).toBe(400);
    expect(prismaMock.roadmapStep.update).not.toHaveBeenCalled();
  });
});

// ──────────────────── week + within-week day math ────────────────────
describe("week + within-week day math (weeks are the primary organizer)", () => {
  it("formatDayRange labels within-week days, 1-indexed", () => {
    expect(formatDayRange(null, 0)).toBe("Day 1");
    expect(formatDayRange(0, 0)).toBe("Day 1"); // start==end collapses
    expect(formatDayRange(0, 6)).toBe("Days 1–7"); // a full week
    expect(formatDayRange(2, 4)).toBe("Days 3–5");
  });

  it("canonicalStartOffset within the week", () => {
    expect(canonicalStartOffset(0, 0)).toBeNull(); // single Day 1
    expect(canonicalStartOffset(0, 1)).toBe(0); // 2-day range from Day 1
    expect(canonicalStartOffset(0, 6)).toBe(0); // Days 1–7
    expect(canonicalStartOffset(6, 6)).toBeNull(); // single Day 7
  });

  it("absDayOffset derives the absolute offset from join: (week-1)*7 + day", () => {
    expect(absDayOffset(1, 0)).toBe(0); // Week 1 day 1
    expect(absDayOffset(1, 6)).toBe(6); // Week 1 day 7
    expect(absDayOffset(2, 0)).toBe(7); // Week 2 day 1 = day 8 absolute
    expect(absDayOffset(2, 2)).toBe(9); // Week 2 day 3
    expect(absDayOffset(3, 6)).toBe(20); // Week 3 day 7
  });

  it("the SAME within-week day in different weeks yields DIFFERENT deadlines (owner's example)", () => {
    const w1 = { week: 1, dueDayOffset: 2 }; // Week 1, day 3
    const w2 = { week: 2, dueDayOffset: 2 }; // Week 2, day 3
    expect(stepAbsDueOffset(w1)).toBe(2); // join + 2 days
    expect(stepAbsDueOffset(w2)).toBe(9); // join + 9 days
    expect(stepAbsDueOffset(w1)).not.toBe(stepAbsDueOffset(w2));
  });
});

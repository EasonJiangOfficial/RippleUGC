/**
 * editing-assignment-12 / -13 — the named rail's deadline clocks outlive the
 * event that should stop them, so `runEditDeadlineSweep` later escalates and
 * tells the creator "Your editor missed a deadline" about a post that is
 * either already delivered or that the creator pulled back themselves.
 *
 * Black-box on the lane (scratchpad qa-hunt/editing-assignment/b12-named-rail.mts,
 * b12c-crossover.mts): (12) pool request first, named HAND_OFF second, pool
 * editor delivers → the row is FEEDBACK/DONE with the cut attached but
 * editClaimDueAt still set; sweep at +25h escalates CLAIM_TIMEOUT and notifies
 * "Your editor has not started "B12 post 5" within 24 hours"; the creator's
 * /editing card shows DELIVERED beside "23H 58M LEFT TO CLAIM".
 * (13) HAND_OFF then POST /api/creator/editing-queue/[id]/withdraw → FILMING
 * but editClaimDueAt untouched; sweep at +25h escalates and notifies.
 *
 * Suspected causes: lib/editor/requests.ts attachDeliveredCutInTx (~:1447-1459)
 * never applies finishDeadlinePatch(); app/api/creator/editing-queue/[id]/withdraw/route.ts:72-86
 * never clears the clocks. Both are asserted here against the exact `data`
 * each path writes.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const scheduledPostWrites: Array<Record<string, unknown>> = [];

vi.mock("@/lib/prisma", () => {
  const tx = {
    editRequest: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ creatorUserId: "u_creator", scheduledPostId: "p1" })),
      findFirst: vi.fn(async () => null),
    },
    video: {
      createMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ id: "v_cut" })),
    },
    scheduledPost: {
      updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => {
        scheduledPostWrites.push(args.data);
        return { count: 1 };
      }),
      findFirst: vi.fn(async () => ({ id: "p1", creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z"), editorState: "NOT_STARTED", editedVideoId: null })),
    },
    editorEarning: {
      createMany: vi.fn(async () => ({ count: 0 })),
      findFirstOrThrow: vi.fn(async () => ({ id: "e1" })),
    },
  };
  return {
    prisma: {
      ...tx,
      editorProfile: { findUnique: vi.fn(async () => ({ globalScope: true, active: true, approvedAt: new Date() })) },
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    },
  };
});
vi.mock("@/lib/editor/notifications", () => ({
  notifyCreatorRequestDelivered: vi.fn(async () => true),
  notifyCreatorRequestCancelled: vi.fn(async () => true),
  notifyCreatorRequestClaimed: vi.fn(async () => true),
  notifyCreatorRequestReturnedToPool: vi.fn(async () => true),
  notifyEditorClaimConfirmed: vi.fn(async () => true),
  notifyEditorClaimReturned: vi.fn(async () => true),
  notifyEditorsRequestAvailable: vi.fn(async () => ({ delivered: 0 })),
  notifyEditorRevisionRequested: vi.fn(async () => true),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "u_creator", error: null })),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

import { deliverEditRequest, editDeliveryPrefix } from "@/lib/editor/requests";
import { finishDeadlinePatch } from "@/lib/editor/deadlines";
import { POST as withdraw } from "@/app/api/creator/editing-queue/[id]/withdraw/route";

describe("editing-assignment-12: a pool delivery attaches the cut but leaves the named rail's clocks running", () => {
  it("the planner-row write of a delivery carries finishDeadlinePatch()", async () => {
    scheduledPostWrites.length = 0;
    const res = await deliverEditRequest("er1", "ed_1", null, { assetPath: `${editDeliveryPrefix("er1")}x/cut.mp4` });
    expect(res.ok).toBe(true);
    const write = scheduledPostWrites.find((d) => "editedVideoId" in d);
    expect(write).toBeDefined();
    // FAILS TODAY: the write sets creativePhase/editorState/editDoneAt only.
    expect(write).toMatchObject(finishDeadlinePatch());
  });
});

describe("editing-assignment-13: the creator's pull-back leaves the claim clock running", () => {
  it("POST /api/creator/editing-queue/[id]/withdraw clears editClaimDueAt / editDeliveryDueAt", async () => {
    scheduledPostWrites.length = 0;
    const res = await withdraw(new NextRequest("http://localhost/api/creator/editing-queue/p1/withdraw", { method: "POST" }), { params: Promise.resolve({ id: "p1" }) });
    expect(res.status).toBe(200);
    const write = scheduledPostWrites.find((d) => d.creativePhase === "FILMING");
    expect(write).toBeDefined();
    // FAILS TODAY: neither clock is in the patch, so the 10-minute sweep escalates a post nobody holds.
    expect(write).toMatchObject({ editClaimDueAt: null, editDeliveryDueAt: null });
  });
});

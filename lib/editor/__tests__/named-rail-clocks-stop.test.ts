/**
 * THE NAMED RAIL'S CLOCKS STOP ON BOTH EXITS — editing-assignment-12 / -13.
 *
 * `editClaimDueAt` / `editDeliveryDueAt` are NAMED-rail columns on
 * `ScheduledPost`, armed by the composer's named HAND_OFF
 * (`handOffDeadlinePatch`). `runEditDeadlineSweep`'s `overdueDeadlineWhere`
 * reads ONLY those clocks and the missed marker — not the phase, not
 * `editedVideoId` — so stopping the clock is the only thing that can stop an
 * escalation. Two exits were not stopping it:
 *
 *   -12 a POOL delivery. One post can carry both rails (a pool request first,
 *       which leaves the row FILMING, then a named hand-off). When the POOL
 *       editor delivered, `attachDeliveredCutInTx` moved the row to
 *       FEEDBACK/DONE with the cut attached and left `editClaimDueAt` running.
 *       24h later the sweep opened a CLAIM_TIMEOUT escalation and told the
 *       creator "Your editor has not started X within 24 hours" — while their
 *       /editing card read DELIVERED beside "23H 58M LEFT TO CLAIM".
 *   -13 the creator's pull-back. `POST /api/creator/editing-queue/[id]/withdraw`
 *       reverses the hand-off but left the clock the hand-off armed, so the
 *       sweep escalated and blamed an editor for a post nobody held.
 *
 * Both assert the exact `data` each path writes, against `finishDeadlinePatch()`
 * itself rather than against a copy of its keys — the ONE function that clears
 * both clocks, so the two paths cannot drift apart from it or from each other.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const scheduledPostWrites: Array<Record<string, unknown>> = [];

vi.mock("@/lib/prisma", () => {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    editRequest: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({
        creatorUserId: "u_creator",
        scheduledPostId: "p1",
        plannedPostIds: null,
      })),
      findFirst: vi.fn(async () => ({ creatorUserId: "u_creator", scheduledPostId: "p1", plannedPostIds: null, videoCount: 1 })),
    },
    editRequestDelivery: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 1 })),
    },
    video: {
      createMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ id: "v_cut" })),
    },
    scheduledPost: {
      findUnique: vi.fn(async () => ({ userId: "u_creator", publishTransport: null })),
      updateMany: vi.fn(async (args: { data: Record<string, unknown> }) => {
        scheduledPostWrites.push(args.data);
        return { count: 1 };
      }),
      findFirst: vi.fn(async () => ({
        id: "p1",
        publishTransport: null,
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editedVideoId: null,
        // The running claim clock IS the named job (2026-10-13); the column
        // alone would be a plain label with nothing to pull back.
        editClaimDueAt: new Date("2099-01-01T00:00:00Z"),
        editDeliveryDueAt: null,
        // This fixture is the named-editor rail. An AVAILABLE pool request is
        // routed through cancelEditRequestByCreator instead (covered by the
        // withdraw route tests), while no linked pool request must fall
        // through to the named hand-off CAS below and clear its clocks.
        plannedEditRequests: [],
        batchEditRequest: null,
      })),
    },
    editorEarning: {
      createMany: vi.fn(async () => ({ count: 0 })),
      findFirstOrThrow: vi.fn(async () => ({ id: "e1" })),
    },
  };
  return {
    prisma: {
      ...tx,
      editorProfile: {
        findUnique: vi.fn(async () => ({
          globalScope: true,
          active: true,
          approvedAt: new Date(),
        })),
      },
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
import { prisma } from "@/lib/prisma";
import { finishDeadlinePatch } from "@/lib/editor/deadlines";
import { POST as withdraw } from "@/app/api/creator/editing-queue/[id]/withdraw/route";

beforeEach(() => {
  scheduledPostWrites.length = 0;
  vi.clearAllMocks();
});

describe("editing-assignment-12 — a pool delivery stops the named rail's clocks", () => {
  it("the planner-row write of a delivery carries finishDeadlinePatch()", async () => {
    const res = await deliverEditRequest("er1", "ed_1", null, {
      assetPath: `${editDeliveryPrefix("er1")}x/cut.mp4`,
    });
    expect(res.ok).toBe(true);

    const write = scheduledPostWrites.find((d) => "editedVideoId" in d);
    expect(write).toBeDefined();
    expect(write).toMatchObject(finishDeadlinePatch());
    // The rest of the write is unchanged — this ADDS the clocks, it replaces
    // nothing. `editedByUserId` in particular is what credits the POOL editor.
    expect(write).toMatchObject({
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editedByUserId: "ed_1",
    });
  });
});

describe("editing-assignment-13 — the creator's pull-back stops them too", () => {
  it("refuses provider-owned withdrawal before clearing clocks", async () => {
    vi.mocked(prisma.scheduledPost.findFirst).mockResolvedValueOnce({ id: "p1", publishTransport: "SWELLO" } as never);
    const res = await withdraw(new NextRequest("http://localhost/api/creator/editing-queue/p1/withdraw", { method: "POST" }), { params: Promise.resolve({ id: "p1" }) });
    expect(res.status).toBe(409);
    expect(scheduledPostWrites).toEqual([]);
  });

  it("losing the transport CAS reports conflict and requires null ownership", async () => {
    vi.mocked(prisma.scheduledPost.updateMany).mockResolvedValueOnce({ count: 0 });
    const res = await withdraw(new NextRequest("http://localhost/api/creator/editing-queue/p1/withdraw", { method: "POST" }), { params: Promise.resolve({ id: "p1" }) });
    expect(res.status).toBe(409);
    expect(prisma.scheduledPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ publishTransport: null }) }));
    expect(scheduledPostWrites).toEqual([]);
  });

  it("POST /api/creator/editing-queue/[id]/withdraw clears both clocks", async () => {
    const res = await withdraw(
      new NextRequest("http://localhost/api/creator/editing-queue/p1/withdraw", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "p1" }) },
    );
    expect(res.status).toBe(200);

    const write = scheduledPostWrites.find((d) => d.creativePhase === "FILMING");
    expect(write).toBeDefined();
    expect(write).toMatchObject(finishDeadlinePatch());
    // The pull-back's own reversal is untouched.
    expect(write).toMatchObject({
      editorState: "NOT_STARTED",
      editedByUserId: null,
    });
  });
});

describe("the two paths clear the SAME clocks", () => {
  it("neither path spells the patch out for itself", async () => {
    // If one path grew a hand-written `{ editClaimDueAt: null }` it would keep
    // passing above while silently forgetting `editDeliveryDueAt`, which the
    // sweep also reads. Asserting both writes against the shared function is
    // what makes that impossible.
    await deliverEditRequest("er1", "ed_1", null, {
      assetPath: `${editDeliveryPrefix("er1")}x/cut.mp4`,
    });
    await withdraw(
      new NextRequest("http://localhost/api/creator/editing-queue/p1/withdraw", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "p1" }) },
    );

    const patch = finishDeadlinePatch();
    const delivery = scheduledPostWrites.find((d) => "editedVideoId" in d)!;
    const pullBack = scheduledPostWrites.find((d) => d.creativePhase === "FILMING")!;
    for (const key of Object.keys(patch)) {
      expect(delivery[key]).toEqual(patch[key as keyof typeof patch]);
      expect(pullBack[key]).toEqual(patch[key as keyof typeof patch]);
    }
  });
});

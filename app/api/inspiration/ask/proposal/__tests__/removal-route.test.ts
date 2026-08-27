/**
 * GET /api/inspiration/ask/proposal/[id] — THE REMOVAL CARD'S READ DOOR.
 *
 * What is pinned here:
 *
 *   1. IT STILL PLANS NOTHING, and now it also DELETES nothing. A removal
 *      proposal is read; the per-row doors do the work when a human presses.
 *   2. THE LINE IS RE-ASKED AT READ TIME. A row that stopped being removable
 *      since the proposal was minted is DROPPED from the card, not offered and
 *      then refused by the delete door.
 *   3. A REMOVAL IS NOT A BATCH PLAN. `evaluateBatchPlan` and
 *      `remainingPostsToday` measure rows about to be CREATED and are not asked.
 *   4. THE GATE IS RE-ASKED TOO — `requireMaxUser`, now plus
 *      `guardAdminImpersonation`: an admin in "Log in as" cannot even LOAD the
 *      card, because the button IS the creator's assent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const {
  requireSoftwareFeatureUserMock,
  remainingPostsTodayMock,
  readAskProposalMock,
  listRemovableRowsMock,
  guardAdminImpersonationMock,
  evaluateBatchPlanSpy,
} = vi.hoisted(() => ({
  requireSoftwareFeatureUserMock: vi.fn(),
  remainingPostsTodayMock: vi.fn(),
  readAskProposalMock: vi.fn(),
  listRemovableRowsMock: vi.fn(),
  guardAdminImpersonationMock: vi.fn(),
  evaluateBatchPlanSpy: vi.fn(),
}));

vi.mock("@/lib/plan", () => ({
  // ⛔ NOT `requireMaxUser` — that guard is a tombstone (lib/plan.ts) and the
  // research agent is a LITE feature. Pinned by
  // lib/__tests__/plan-pro-max-feature-parity.test.ts.
  requireSoftwareFeatureUser: requireSoftwareFeatureUserMock,
  remainingPostsToday: remainingPostsTodayMock,
  // Identity: these cases feed `evaluateBatchPlan` the remaining-count directly,
  // which is what `remainingPostsTodayMock` already returns.
  batchGateRemaining: (v: number | null) => v,
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: guardAdminImpersonationMock,
}));
vi.mock("@/lib/inspiration/ask-proposal", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/ask-proposal")
  >("@/lib/inspiration/ask-proposal");
  return { ...actual, readAskProposal: readAskProposalMock };
});
vi.mock("@/lib/inspiration/ask-planner-rows", () => ({
  listRemovableRows: listRemovableRowsMock,
}));
// The real `evaluateBatchPlan`, wrapped so the test can prove it is NOT asked
// about a removal.
vi.mock("@/lib/planner/batch-plan", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/planner/batch-plan")
  >("@/lib/planner/batch-plan");
  return {
    ...actual,
    evaluateBatchPlan: (...args: Parameters<typeof actual.evaluateBatchPlan>) => {
      evaluateBatchPlanSpy(...args);
      return actual.evaluateBatchPlan(...args);
    },
  };
});

import { GET } from "@/app/api/inspiration/ask/proposal/[id]/route";
import { STALE_PROPOSAL_MESSAGE } from "@/lib/inspiration/ask-proposal";

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function removalProposal(postIds: string[]) {
  return {
    kind: "remove" as const,
    id: "p1",
    userId: "u1",
    createdAt: "2026-08-22T12:00:00.000Z",
    items: postIds.map((postId, i) => ({
      postId,
      scheduledAt: `2026-09-0${i + 1}T09:00:00.000Z`,
      label: `row ${i}`,
      hasReference: false,
      action: "delete" as const,
    })),
  };
}

/** What `listRemovableRows` would return for these ids. */
function stillRemovable(postIds: string[]) {
  return postIds.map((id) => ({ id }));
}

beforeEach(() => {
  requireSoftwareFeatureUserMock.mockReset().mockResolvedValue({ userId: "u1", error: null });
  remainingPostsTodayMock.mockReset().mockResolvedValue(null);
  readAskProposalMock.mockReset();
  listRemovableRowsMock.mockReset().mockResolvedValue([]);
  guardAdminImpersonationMock.mockReset().mockResolvedValue(null);
  evaluateBatchPlanSpy.mockReset();
});

describe("a live removal proposal", () => {
  it("serves the stored rows with kind: \"remove\"", async () => {
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: removalProposal(["post-1", "post-2"]),
    });
    listRemovableRowsMock.mockResolvedValue(
      stillRemovable(["post-1", "post-2"]),
    );
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kind).toBe("remove");
    expect(body.items.map((i: { postId: string }) => i.postId)).toEqual([
      "post-1",
      "post-2",
    ]);
    // No write door to refuse in advance, and no owner echoed back.
    expect(body.blocked).toBeNull();
    expect(body.userId).toBeUndefined();
    expect(body.batchRunId).toBeUndefined();
  });

  it("⛳ DROPS a row that stopped being removable since the proposal was minted", async () => {
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: removalProposal(["post-1", "post-2", "post-3"]),
    });
    // post-2 was filmed, published or handed to an editor in the meantime.
    listRemovableRowsMock.mockResolvedValue(
      stillRemovable(["post-1", "post-3"]),
    );
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items.map((i: { postId: string }) => i.postId)).toEqual([
      "post-1",
      "post-3",
    ]);
  });

  it("EVERY row dropped ⇒ 410 with the sentence that offers the re-ask", async () => {
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: removalProposal(["post-1"]),
    });
    listRemovableRowsMock.mockResolvedValue([]);
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({
      status: "expired",
      error: STALE_PROPOSAL_MESSAGE,
    });
  });

  it("⛳ never asks the day cap — a removal creates nothing", async () => {
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: removalProposal(["post-1"]),
    });
    listRemovableRowsMock.mockResolvedValue(stillRemovable(["post-1"]));
    await GET(new Request("http://x"), params("p1"));
    expect(evaluateBatchPlanSpy).not.toHaveBeenCalled();
    expect(remainingPostsTodayMock).not.toHaveBeenCalled();
  });
});

describe("the gate, re-asked at read time", () => {
  it("a lapsed paid plan 403s before the store is touched", async () => {
    requireSoftwareFeatureUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Paid plan required" }, { status: 403 }),
    });
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(403);
    expect(readAskProposalMock).not.toHaveBeenCalled();
  });

  it("⛔ an admin under Log-in-as cannot even LOAD the card", async () => {
    guardAdminImpersonationMock.mockResolvedValue(
      NextResponse.json({ error: "disabled while logged in as" }, { status: 403 }),
    );
    const res = await GET(new Request("http://x"), params("p1"));
    expect(res.status).toBe(403);
    // Refused BEFORE the store and BEFORE the planner query.
    expect(readAskProposalMock).not.toHaveBeenCalled();
    expect(listRemovableRowsMock).not.toHaveBeenCalled();
  });
});

describe("the add path is unchanged by the branch", () => {
  it("still answers kind: \"add\" with its batchRunId and its gate sentence", async () => {
    readAskProposalMock.mockResolvedValue({
      status: "pending",
      proposal: {
        kind: "add",
        id: "p1",
        userId: "u1",
        createdAt: "2026-08-22T12:00:00.000Z",
        campaignId: null,
        batchRunId: "run-abc",
        items: [
          {
            ref: "p1:0",
            scheduledAt: "2026-09-01T09:00:00.000Z",
            referenceType: "TREND_VIDEO",
            referenceId: "v1",
            handle: "alice",
            thumbnailUrl: null,
            postUrl: null,
            postedAt: null,
            hasScript: false,
          },
        ],
      },
    });
    const res = await GET(new Request("http://x"), params("p1"));
    const body = await res.json();
    expect(body.kind).toBe("add");
    expect(body.batchRunId).toBe("run-abc");
    expect(evaluateBatchPlanSpy).toHaveBeenCalledTimes(1);
    // The removal query is not run for an add proposal.
    expect(listRemovableRowsMock).not.toHaveBeenCalled();
  });
});

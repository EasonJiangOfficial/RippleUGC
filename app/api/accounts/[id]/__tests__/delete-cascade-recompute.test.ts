/**
 * DELETE /api/accounts/[id] — the cascade must RE-SETTLE the posts it mutilates.
 *
 * THE DEFECT THIS PINS (production, 2026-08-02): deleting a ConnectedAccount
 * hard-deletes its PostTargets (`PostTarget.connectedAccount onDelete: Cascade`)
 * and the transaction only handled `remaining === 0` — delete the now-empty
 * shell. When targets SURVIVED, `ScheduledPost.status` / `creativePhase` were
 * left describing a target set that no longer exists, and NOTHING downstream
 * can repair that: the worker's recovery only settles targets FROM PUBLISHING,
 * `retryPublishTarget` only recomputes when a retry publishes a target, and the
 * row either would have acted on has just been deleted. 156 production
 * ScheduledPosts sit at PARTIALLY_PUBLISHED (155 of them creativePhase ERROR)
 * with EVERY surviving target PUBLISHED — unrepairable through the UI too
 * (PATCH 409s: PARTIALLY_PUBLISHED is not editable; DELETE 409s on the
 * live-parent guard).
 *
 * SIM-VS-LIVE: Prisma is mocked. This proves the delete transaction now calls
 * the recompute for surviving-target posts and writes the settled status —
 * not Postgres' cascade itself.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  publishPostEvent: vi.fn(),
  runPublishOutcomeEffects: vi.fn(),
  prisma: {
    connectedAccount: { findFirst: vi.fn(), delete: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), count: vi.fn() },
    unifiedVideo: { delete: vi.fn() },
    postTarget: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    scheduledPost: { delete: vi.fn(), update: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: (...a: unknown[]) => mocks.requireSession(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => mocks.publishPostEvent(...a),
}));
// The creator-facing settlement effects (auto-link + email + notification) that
// the WORKER's recompute runs. This route deliberately opts out — see the
// `runOutcomeEffects: false` assertion at the bottom of this file.
vi.mock("@/lib/posts/publish-outcome-effects", () => ({
  runPublishOutcomeEffects: (...a: unknown[]) =>
    mocks.runPublishOutcomeEffects(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  removeCreatorFromBrandInspiration: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));

import { DELETE } from "@/app/api/accounts/[id]/route";

const USER = "user-1";
const ACCOUNT = "acct-1";
const POST_SURVIVING = "post-surviving";
const POST_EMPTIED = "post-emptied";

/** Target rows that remain AFTER the cascade, keyed by scheduledPostId. */
let survivingTargets: Record<string, Array<{ status: string }>> = {};

function params() {
  return { params: Promise.resolve({ id: ACCOUNT }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER, error: null });
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue({
    id: ACCOUNT,
    platform: "INSTAGRAM",
    username: "ig_user",
    provider: "META_DIRECT",
    providerAccountId: null,
  });
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);

  // The transaction handle: every call reads `survivingTargets`, i.e. the
  // world as it looks after Postgres has cascaded the account's targets away.
  const tx = {
    unifiedVideoLink: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    unifiedVideo: { delete: vi.fn().mockResolvedValue({}) },
    connectedAccount: { delete: vi.fn().mockResolvedValue({}) },
    postTarget: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { scheduledPostId: POST_SURVIVING },
          { scheduledPostId: POST_EMPTIED },
        ]),
      count: vi.fn(async (args: { where: { scheduledPostId: string } }) =>
        (survivingTargets[args.where.scheduledPostId] ?? []).length,
      ),
      groupBy: vi.fn(async (args: { where: { scheduledPostId: string } }) => {
        const rows = survivingTargets[args.where.scheduledPostId] ?? [];
        const byStatus = new Map<string, number>();
        for (const r of rows) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
        return [...byStatus].map(([status, n]) => ({ status, _count: { _all: n } }));
      }),
    },
    scheduledPost: {
      delete: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  );
  // Expose the handle for assertions.
  (mocks.prisma as unknown as { __tx: typeof tx }).__tx = tx;
});

function tx() {
  return (mocks.prisma as unknown as {
    __tx: {
      scheduledPost: { update: ReturnType<typeof vi.fn>; updateMany: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
    };
  }).__tx;
}

describe("DELETE /api/accounts/[id] — post status after the target cascade", () => {
  it("settles a post whose ONLY remaining targets are all PUBLISHED (the 156-row shape)", async () => {
    survivingTargets = {
      // Was PARTIALLY_PUBLISHED because THIS account's target failed; that
      // target is now gone and every survivor is live.
      [POST_SURVIVING]: [{ status: "PUBLISHED" }, { status: "PUBLISHED" }],
      [POST_EMPTIED]: [],
    };

    const res = await DELETE(new NextRequest(`http://localhost/api/accounts/${ACCOUNT}`, { method: "DELETE" }), params());
    expect(res.status).toBe(200);

    // The phase moves only on the transition (owner, 2026-10-17: "dont force").
    expect(tx().scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: POST_SURVIVING, status: { not: "PUBLISHED" } },
      data: { status: "PUBLISHED", creativePhase: "POSTED" },
    });
    // The zero-target shell is still deleted (unchanged behaviour).
    expect(tx().scheduledPost.delete).toHaveBeenCalledWith({ where: { id: POST_EMPTIED } });
    // …and the realtime event fires only AFTER the transaction commits.
    expect(mocks.publishPostEvent).toHaveBeenCalledWith(POST_SURVIVING, {
      status: "PUBLISHED",
      creativePhase: "POSTED",
    });
  });

  it("still reports PARTIALLY_PUBLISHED when a survivor genuinely failed", async () => {
    survivingTargets = {
      [POST_SURVIVING]: [{ status: "PUBLISHED" }, { status: "FAILED" }],
      [POST_EMPTIED]: [],
    };

    await DELETE(new NextRequest(`http://localhost/api/accounts/${ACCOUNT}`, { method: "DELETE" }), params());

    // The phase moves only on the transition (owner, 2026-10-17: "dont force").
    expect(tx().scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: POST_SURVIVING, status: { not: "PARTIALLY_PUBLISHED" } },
      data: { status: "PARTIALLY_PUBLISHED", creativePhase: "ERROR" },
    });
  });

  it("leaves a post alone while a surviving target is still in flight", async () => {
    survivingTargets = {
      [POST_SURVIVING]: [{ status: "PUBLISHED" }, { status: "PUBLISHING" }],
      [POST_EMPTIED]: [],
    };

    await DELETE(new NextRequest(`http://localhost/api/accounts/${ACCOUNT}`, { method: "DELETE" }), params());

    expect(tx().scheduledPost.update).not.toHaveBeenCalled();
    expect(tx().scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.publishPostEvent).not.toHaveBeenCalled();
  });

  it("does NOT run the creator-facing settlement effects from inside the transaction", async () => {
    // `runPublishOutcomeEffects` is the recompute's DEFAULT-ON tail (bug C8)
    // and it talks to the SHARED prisma client — from inside this open
    // transaction it would read uncommitted rows and could email about a
    // settlement that still rolls back. It is also the wrong message: the
    // surviving targets went live long ago and one account delete can settle
    // many posts, so "your post published successfully" x N would be noise
    // about an action the user just performed by hand.
    survivingTargets = {
      [POST_SURVIVING]: [{ status: "PUBLISHED" }, { status: "PUBLISHED" }],
      [POST_EMPTIED]: [],
    };

    await DELETE(new NextRequest(`http://localhost/api/accounts/${ACCOUNT}`, { method: "DELETE" }), params());

    expect(tx().scheduledPost.updateMany).toHaveBeenCalled();
    expect(mocks.runPublishOutcomeEffects).not.toHaveBeenCalled();
  });
});

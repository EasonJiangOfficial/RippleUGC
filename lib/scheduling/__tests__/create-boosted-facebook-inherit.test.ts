/**
 * createScheduledPostRow on a (pre-migration) boosted deal.
 *
 * SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
 * the board for everyone, swello is disconinuiign services". This file used to
 * pin that the real Swello selection marked the post SWELLO_PENDING and left
 * the Instagram cross-post NULL. Creation no longer selects Swello at all: the
 * row keeps a NULL transport, nothing is written to its targets, nothing
 * throws, and the (inert) creation hook runs once.
 */
import { beforeEach, expect, it, vi } from "vitest";
const hooks = vi.hoisted(() => ({ check: vi.fn(), charge: vi.fn() }));
vi.mock("../hooks", () => ({ assertSchedulingAllowed: hooks.check, recordScheduledPostsCreated: hooks.charge }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { createScheduledPostRow } from "../create";

function fakeTx(callerCrosspost: boolean | null) {
  const post = { id: "p1", publishTransport: null as string | null };
  const targets = [{ id: "t1", igFacebookCrosspost: callerCrosspost }];
  const tx = {
    $queryRaw: vi.fn(async () => []),
    scheduledPost: { findUnique: vi.fn(async () => post), update: vi.fn() },
    postTarget: { findMany: vi.fn(async () => targets), updateMany: vi.fn(), findFirst: vi.fn(async () => targets[0]) },
  };
  return { tx, post, targets };
}
const intent = (tx: unknown) => ({ origin: "CREATOR_API" as const, userId: "u1", campaignId: "c1", hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, tx: tx as never });

beforeEach(() => vi.clearAllMocks());

it.each([null, false, true])("caller cross-post %s: no selection, no target write, no throw", async (callerCrosspost) => {
  const { tx, post, targets } = fakeTx(callerCrosspost);
  await expect(createScheduledPostRow(intent(tx), async () => ({ id: "p1" }))).resolves.toEqual({ id: "p1" });
  expect(post.publishTransport).toBeNull();
  expect(tx.scheduledPost.update).not.toHaveBeenCalled();
  expect(tx.postTarget.updateMany).not.toHaveBeenCalled();
  expect(targets[0].igFacebookCrosspost).toBe(callerCrosspost);
  expect(hooks.charge).toHaveBeenCalledOnce();
});

/**
 * ⛳ OWNER 2026-10-19: "u cant post more vids unless u switch it back to normal
 * campaign". When the snapshot refuses a claim because the plan no longer
 * covers Boosted posting on the deal, the claim must say so. It used to fold it
 * into SOURCE_CHANGED, which the dispatcher leaves as an intent holding the
 * post's credits until it fails on lead time with the wrong sentence.
 */
import { expect, it, vi } from "vitest";

const snap = vi.hoisted(() => {
  class SwelloScheduleRefusal extends Error {
    constructor(readonly reason: string) { super(reason); }
  }
  return { SwelloScheduleRefusal, build: vi.fn() };
});
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: snap.build, SwelloScheduleRefusal: snap.SwelloScheduleRefusal }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({}) }));
vi.mock("@/lib/prisma", () => {
  const tx = { swelloOperation: { findUnique: async () => ({ scheduledPostId: "post" }) } };
  return { prisma: { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } };
});
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));

import { claimAuthorizedSwelloSchedule } from "../authorized-claim";

it.each([
  ["PLAN_INELIGIBLE", "BOOSTED_DEAL_UNCOVERED"],
  ["BOOSTED_DEAL_UNPAID", "BOOSTED_DEAL_UNPAID"],
  ["VIDEO_NOT_READY", "SOURCE_CHANGED"],
])("a snapshot refusal %s reaches the dispatcher as %s", async (snapshotReason, claimReason) => {
  snap.build.mockRejectedValue(new snap.SwelloScheduleRefusal(snapshotReason));
  await expect(claimAuthorizedSwelloSchedule("op", "owner")).rejects.toMatchObject({ reason: claimReason });
});

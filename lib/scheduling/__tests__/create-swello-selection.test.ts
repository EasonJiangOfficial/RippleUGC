import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ select: vi.fn(), charge: vi.fn(), check: vi.fn(), inherit: vi.fn() }));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: mocks.inherit }));
vi.mock("../hooks", () => ({ assertSchedulingAllowed: mocks.check, recordScheduledPostsCreated: mocks.charge }));
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: mocks.select }));
import { createScheduledPostRow } from "../create";
const tx = { postTarget: { findFirst: vi.fn(), findMany: vi.fn() } };
const intent = { origin: "CREATOR_API" as const, userId: "u1", hasVideo: true, hasTargets: true, willPublish: true, tx: tx as never };
beforeEach(() => { vi.resetAllMocks(); tx.postTarget.findMany.mockResolvedValue([{ id: "new-target" }]); });
it("defers the debit when the inserted Boosted post selects Swello", async () => {
  mocks.select.mockResolvedValue(true);
  const insert = vi.fn(async () => ({ id: "p1" }));
  expect(await createScheduledPostRow(intent, insert)).toEqual({ id: "p1" });
  expect(insert).toHaveBeenCalledOnce();
  expect(mocks.select).toHaveBeenCalledWith(tx, { scheduledPostId: "p1", userId: "u1" });
  expect(mocks.charge).not.toHaveBeenCalled();
  // Creation never stamps the cross-post: Swello authorization resolves NULL.
  expect(mocks.inherit).not.toHaveBeenCalled();
});
it("preserves the normal creation hook when no Swello transport is selected", async () => {
  mocks.select.mockResolvedValue(false);
  tx.postTarget.findFirst.mockResolvedValue(null);
  await createScheduledPostRow(intent, async () => ({ id: "p1" }));
  expect(mocks.charge).toHaveBeenCalledWith(intent, ["p1"]);
});
it("does not select a held row that is not on the Boosted rail", async () => {
  await createScheduledPostRow({ ...intent, willPublish: false }, async () => ({ id: "p1" }));
  expect(mocks.select).not.toHaveBeenCalled();
});
// Owner, 2026-10-16: "Even without approval, it should still schedule it with
// Swello". A held Boosted row is selected at creation, not at approval.
it("selects a held Boosted row at creation so it is scheduled with Swello while held", async () => {
  mocks.select.mockResolvedValue(true);
  expect(await createScheduledPostRow({ ...intent, willPublish: false, premiumRail: true }, async () => ({ id: "p1" }))).toEqual({ id: "p1" });
  expect(mocks.select).toHaveBeenCalledWith(tx, { scheduledPostId: "p1", userId: "u1" });
  expect(mocks.charge).not.toHaveBeenCalled();
});
it("a held Boosted row that cannot select keeps the free creation hook and never throws on consent", async () => {
  mocks.select.mockResolvedValue(false);
  tx.postTarget.findFirst.mockResolvedValue({ id: "explicit" });
  const held = { ...intent, willPublish: false, premiumRail: true };
  await createScheduledPostRow(held, async () => ({ id: "p1" }));
  expect(mocks.charge).toHaveBeenCalledWith(held, ["p1"]);
});

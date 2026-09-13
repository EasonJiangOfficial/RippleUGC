import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ select: vi.fn(), charge: vi.fn(), check: vi.fn() }));
vi.mock("../hooks", () => ({ assertSchedulingAllowed: mocks.check, recordScheduledPostsCreated: mocks.charge }));
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: mocks.select }));
import { createScheduledPostRow } from "../create";
const tx = { postTarget: { findFirst: vi.fn() } };
const intent = { origin: "CREATOR_API" as const, userId: "u1", hasVideo: true, hasTargets: true, willPublish: true, tx: tx as never };
beforeEach(() => vi.resetAllMocks());
it("defers the debit when the inserted Boosted post selects Swello", async () => {
  mocks.select.mockResolvedValue(true);
  const insert = vi.fn(async () => ({ id: "p1" }));
  expect(await createScheduledPostRow(intent, insert)).toEqual({ id: "p1" });
  expect(insert).toHaveBeenCalledOnce();
  expect(mocks.select).toHaveBeenCalledWith(tx, { scheduledPostId: "p1", userId: "u1" });
  expect(mocks.charge).not.toHaveBeenCalled();
});
it("preserves the normal creation hook when no Swello transport is selected", async () => {
  mocks.select.mockResolvedValue(false);
  tx.postTarget.findFirst.mockResolvedValue(null);
  await createScheduledPostRow(intent, async () => ({ id: "p1" }));
  expect(mocks.charge).toHaveBeenCalledWith(intent, ["p1"]);
});
it("does not select held rows before release", async () => {
  await createScheduledPostRow({ ...intent, willPublish: false }, async () => ({ id: "p1" }));
  expect(mocks.select).not.toHaveBeenCalled();
});

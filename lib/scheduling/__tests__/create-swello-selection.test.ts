// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". Creation used to
// select Swello for a Boosted post (held or not) and defer its charge. Now no
// row is ever selected for Swello at creation; the creation hook always runs.
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ select: vi.fn(), charge: vi.fn(), check: vi.fn() }));
vi.mock("../hooks", () => ({ assertSchedulingAllowed: mocks.check, recordScheduledPostsCreated: mocks.charge }));
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: mocks.select }));
import { createScheduledPostRow } from "../create";
const tx = { postTarget: { findFirst: vi.fn(), findMany: vi.fn() } };
const intent = { origin: "CREATOR_API" as const, userId: "u1", hasVideo: true, hasTargets: true, willPublish: true, tx: tx as never };
beforeEach(() => { vi.resetAllMocks(); mocks.select.mockResolvedValue(true); });
it.each([
  ["a publishable post", intent],
  ["a held Boosted-shaped post", { ...intent, willPublish: false, premiumRail: true }],
  ["a publishable Boosted-shaped post", { ...intent, premiumRail: true }],
] as const)("%s is never selected for Swello and runs the creation hook once", async (_label, i) => {
  const insert = vi.fn(async () => ({ id: "p1" }));
  expect(await createScheduledPostRow(i, insert)).toEqual({ id: "p1" });
  expect(insert).toHaveBeenCalledOnce();
  expect(mocks.select).not.toHaveBeenCalled();
  expect(mocks.charge).toHaveBeenCalledWith(i, ["p1"]);
});
it("never throws on caller Swello consent at creation", async () => {
  tx.postTarget.findFirst.mockResolvedValue({ id: "explicit" });
  await expect(createScheduledPostRow(intent, async () => ({ id: "p1" }))).resolves.toEqual({ id: "p1" });
});
